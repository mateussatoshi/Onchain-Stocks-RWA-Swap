/* =============================================================================
   Painel "Melhor rota entre emissores" <-> formulário de swap.
   Lê o ativo e o valor digitado no swap ativo (Robinhood ou BNB Chain), converte o valor pago para US$
   (stablecoin = 1:1; ETH e BNB cotados on-chain) e manda para window.rcSync, que preenche ticker + valor
   e recota as redes. Só observa o formulário: não altera nem envia nada do swap.
   ========================================================================= */
(function () {
  'use strict';
  const STABLE = { USDT: 1, USDG: 1, USDC: 1, DAI: 1, BUSD: 1, FDUSD: 1 };
  let seq = 0, lastSig = '', timer = 0, failedAt = 0, retries = 0, picking = false, lastKind = null;

  const box = () => document.getElementById('routeCompare');
  const visible = () => { const b = box(); return !!(b && b.offsetParent !== null); };

  function tickerOf(addr, fallback) {
    const R = window.RWA;
    if (R && R.tokens && addr) {
      const a = String(addr).toLowerCase();
      const t = R.tokens.filter(x => x.chain === 'robinhood' && x.address && x.address.toLowerCase() === a)[0];
      if (t) return t.ticker;
    }
    return fallback || null;
  }

  function readState() {
    const net = window.__swapNet && window.__swapNet.key;
    if (net === 'solana' && typeof window.__solSwapState === 'function') { const s = window.__solSwapState(); return { net: 'solana', isBuy: s.isBuy, ticker: s.ticker, paySym: s.paySym, native: s.paySym === 'SOL', amount: s.amount }; }
    if ((net === 'bnb' || net === 'ethereum' || net === 'base' || net === 'rhx') && typeof window.__bscSwapState === 'function') {
      const b = window.__bscSwapState();
      const nat = net === 'bnb' ? 'BNB' : 'ETH'; // rhx, ethereum e base pagam em ETH
      const tk = b.ticker && typeof window.rcUnderlying === 'function' ? window.rcUnderlying(b.ticker) : b.ticker;
      return { net: net, isBuy: b.isBuy, ticker: tk, paySym: b.ccy, native: b.ccy === nat, amount: b.amount };
    }
    if (typeof window.__rhSwapState === 'function') {
      const r = window.__rhSwapState();
      return { net: 'robinhood', isBuy: r.isBuy, ticker: tickerOf(r.address, r.symbol), paySym: r.paySym, native: r.payNative, amount: r.amount };
    }
    return null;
  }

  // devolve { usd, approx } ou { usd: null } quando não há referência em dólar; lança erro em falha transitória
  async function toUsd(s, a) {
    if (STABLE[String(s.paySym).toUpperCase()]) return { usd: a, approx: false };
    if (s.native && (s.net === 'bnb' || s.net === 'ethereum' || s.net === 'base')) {
      if (typeof window.rcNativeToUsd !== 'function') throw new Error('cotação ainda carregando');
      return { usd: await window.rcNativeToUsd(s.net, a), approx: true };
    }
    if (s.native && s.net === 'solana') { if (typeof window.__solToUsd !== 'function') throw new Error('Solana ainda carregando'); return { usd: await window.__solToUsd(a), approx: true }; }
    if (s.native && (s.net === 'robinhood' || s.net === 'rhx')) {
      if (typeof window.__rcEthToUsd !== 'function') throw new Error('swap da Robinhood ainda carregando');
      return { usd: await window.__rcEthToUsd(a), approx: true };
    }
    return { usd: null };
  }

  async function sync(force) {
    if (picking || !visible() || typeof window.rcSync !== 'function') return;
    const s = readState();
    if (!s || !s.ticker) return;
    lastKind = STABLE[String(s.paySym).toUpperCase()] ? 'stable' : (s.native ? 'native' : lastKind);
    const sig = [s.net, s.isBuy, s.ticker, s.paySym, s.amount].join('|');
    if (!force && sig === lastSig) return;
    lastSig = sig; retries = 0; failedAt = 0;
    const my = ++seq, a = Number(s.amount);
    if (!s.isBuy) { window.rcSync({ ticker: s.ticker, sell: true }); return; }
    if (!(a > 0)) { window.rcSync({ ticker: s.ticker, pay: 0, paySym: s.paySym }); return; }
    let r = { usd: null };
    try { r = await toUsd(s, a); } catch (e) { failedAt = Date.now(); console.warn('[rc-auto]', e && e.message ? e.message : e); }
    if (my !== seq) return;
    window.rcSync({ ticker: s.ticker, usd: r.usd, approx: r.approx, pay: a, paySym: s.paySym });
  }

  // ---- clique numa rota do painel: aplica rede + ativo + valor equivalente no swap ----
  async function usdToAmount(net, kind, usd) {
    if (kind === 'stable') return usd;                         // stablecoin: o próprio valor em dólar
    const v3 = net === 'bnb' || net === 'ethereum' || net === 'base';
    const solConv = async x => { if (typeof window.__solToUsd === 'function') return window.__solToUsd(x); if (window.SOL && SOL.usdOf) return x * await SOL.usdOf(SOL.MINT.SOL); throw new Error('Solana ainda carregando'); };
    const conv = net === 'solana' ? solConv : v3 ? (x => typeof window.rcNativeToUsd === 'function' ? window.rcNativeToUsd(net, x) : Promise.reject(new Error('x'))) : window.__rcEthToUsd;
    if (typeof conv !== 'function' || (v3 && typeof window.rcNativeToUsd !== 'function')) throw new Error('cotação ainda carregando, tente de novo');
    const probe = (net === 'bnb' || net === 'solana') ? 0.1 : 0.01;
    let amt = usd / ((await conv(probe)) / probe);             // 1ª estimativa com valor pequeno
    const back = await conv(amt);                              // refina: corrige o impacto de preço do pool
    if (back > 0) amt = amt * usd / back;
    return amt;
  }
  const trim = (n, d) => Number(n).toFixed(d).replace(/0+$/, '').replace(/\.$/, '');
  window.rcPick = async function (o) {
    if (picking) return;
    const usd = Number(o.usd);
    if (!(usd > 0)) { window.rcFlash((I18N.t("js.enter_an_amount_to_apply"))); return; }
    picking = true;
    const kind = lastKind || 'stable';   // espelha a moeda que o usuário vinha usando (nativa ou stable)
    try {
      window.rcFlash((I18N.t("js.adjusting_the_swap")));
      const amt = trim(await usdToAmount(o.net, kind, usd), kind === 'stable' ? 2 : 6);
      if (!(Number(amt) > 0)) throw new Error('valor muito pequeno');
      if (o.net === 'bnb' || o.net === 'ethereum' || o.net === 'base' || o.net === 'rhx' || o.net === 'solana') {
        if (typeof window.__bscApply !== 'function') throw new Error('módulo de swap indisponível');
        window.__bscApply({ net: o.net, ticker: o.ticker, addr: o.addr, kind: kind, amount: amt });
      } else if (o.net === 'robinhood') {
        if (typeof window.__rhApply !== 'function') throw new Error('módulo da Robinhood ainda carregando');
        if (typeof window.__swapGoNet === 'function') window.__swapGoNet('robinhood');
        await window.__rhApply({ address: o.addr, kind: kind, amount: amt });
      } else {
        throw new Error('rede "' + o.net + '" sem swap integrado');
      }
      const card = document.querySelector('#viewSwapMock .swap-card-wrap');
      if (card && card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch (e) {
      picking = false;
      window.rcFlash((I18N.t("js.couldn_t_adjust_the_swap")+" ") + String((e && e.message) || e).slice(0, 140));
      return;
    }
    picking = false; lastSig = '';
    setTimeout(() => sync(true), 450);
  };

  function soon(ms) { clearTimeout(timer); timer = setTimeout(() => sync(false), ms || 300); }
  window.__rcBridgeSync = sync;

  ['swapFromInput', 'bscFromInput'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', () => soon(400));
  });
  document.addEventListener('click', () => soon(250));
  document.addEventListener('swappaychange', () => soon(250));

  // rede de segurança: troca de ativo/rede/aba/moeda por qualquer caminho; também refaz 3x se a conversão falhou
  setInterval(() => {
    if (!visible()) return;
    if (failedAt && retries < 3 && Date.now() - failedAt > 4000) { retries++; sync(true); return; }
    sync(false);
  }, 2000);
})();
