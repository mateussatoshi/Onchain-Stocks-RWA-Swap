/* =============================================================================
   Comparador de rotas — cotações ao vivo: BNB Chain (Pancake V3), Ethereum e Base (Uniswap V3) e Robinhood Chain (Uniswap V4/V3).
   Sem oráculo e sem API de terceiros: tudo vem de eth_call nos quoters, em dólar:
     · V3 (BNB/Ethereum/Base): stable -> ativo (pool direto) ou stable -> WBNB/WETH -> ativo (pool-ponte); redes e emissores vêm do campo route em tokens.js
     · Robinhood:  USDG -> ativo (direto) ou USDG -> ETH -> ativo   (window.__rcQuoteRobinhood)
   Só entram ativos com rota vetada em tokens.js em 2+ redes. Nada é estimado:
   sem pool/liquidez, a linha aparece como "—" com o motivo.
   Módulo isolado: web3 próprio pra BSC, não toca no web3 do swap.
   ========================================================================= */
(function () {
  'use strict';
  // Espera Web3 e tokens.js (no 1º carregamento podem demorar); só então monta o módulo.
  let waitN = 0;
  (function wait() {
    if (typeof Web3 !== 'undefined' && window.RWA) return start();
    if (waitN++ < 40) setTimeout(wait, 300);
  })();
  function start() {
  const RWA = window.RWA;
  const QABI = [{ inputs: [{ components: [
    { internalType: 'address', name: 'tokenIn', type: 'address' }, { internalType: 'address', name: 'tokenOut', type: 'address' },
    { internalType: 'uint256', name: 'amountIn', type: 'uint256' }, { internalType: 'uint24', name: 'fee', type: 'uint24' },
    { internalType: 'uint160', name: 'sqrtPriceLimitX96', type: 'uint160' }], internalType: 'struct IQuoterV2.QuoteExactInputSingleParams', name: 'params', type: 'tuple' }],
    name: 'quoteExactInputSingle', outputs: [{ name: 'amountOut', type: 'uint256' }, { name: 'sqrtPriceX96After', type: 'uint160' },
    { name: 'initializedTicksCrossed', type: 'uint32' }, { name: 'gasEstimate', type: 'uint256' }], stateMutability: 'nonpayable', type: 'function' }];
  const DABI = [{ constant: true, inputs: [], name: 'decimals', outputs: [{ name: '', type: 'uint8' }], stateMutability: 'view', type: 'function' }];

  // Redes com cotação V3 (QuoterV2 é igual na Pancake e na Uniswap). RPCs = mesmos do módulo de swap.
  // Para incluir outra rede: ela precisa de swapLive=true e venues.<venue>.quoter em tokens.js, mais uma entrada aqui.
  const NETS = {
    bnb:      { venue: 'pancakeV3', stable: 'USDT', wrap: 'WBNB', bridge: 'bridgeWbnbUsdt', label: 'BNB Chain', dex: 'PancakeSwap V3', col: '#8a8a8a',
                rpcs: ['https://bsc-dataseed.binance.org/', 'https://bsc-dataseed1.defibit.io/', 'https://bsc-dataseed1.ninicoin.io/', 'https://bsc.publicnode.com'] },
    ethereum: { venue: 'uniswapV3', stable: 'USDC', wrap: 'WETH', bridge: 'bridgeWethUsdc', label: 'Ethereum', dex: 'Uniswap V3', col: '#627eea',
                rpcs: ['https://ethereum-rpc.publicnode.com', 'https://eth.llamarpc.com', 'https://0xrpc.io/eth', 'https://eth.merkle.io'] },
    base:     { venue: 'uniswapV3', stable: 'USDC', wrap: 'WETH', bridge: 'bridgeWethUsdc', label: 'Base', dex: 'Uniswap V3', col: '#0052ff',
                rpcs: ['https://mainnet.base.org', 'https://base-rpc.publicnode.com', 'https://base.llamarpc.com'] }
  };
  const ISSUER = { bstocks: 'Binance bStocks', ondo: 'Ondo', xstocks: 'xStocks', coinbase: 'Coinbase', st0x: 'st0x', reality: 'Reality', outros: (I18N.t("js.others")) };
  const cfg = n => RWA.chains && RWA.chains[n];
  const venueOf = n => { const c = cfg(n); return c && c.venues && c.venues[NETS[n].venue]; };
  const live = n => { const c = cfg(n), v = venueOf(n); return !!(c && c.swapLive === true && v && v.quoter); };
  // mesmo critério do swap (underlyingOf): wrapper da Coinbase perde o "C", st0x perde o "WT"
  const under = t => { const tk = String((t && t.ticker) || ''); if (t.issuer === 'coinbase') return tk.replace(/C$/, ''); if (t.issuer === 'st0x') return tk.replace(/^WT/, ''); return tk; };
  const norm = tk => { const t = RWA.tokens.filter(x => x.ticker === tk)[0]; return t ? under(t) : tk; };
  window.rcUnderlying = norm;

  // todo token com rota V3 vetada numa rede com swap ativo, de qualquer emissor
  const routed = () => RWA.tokens.filter(t => NETS[t.chain] && t.address && t.route && t.swap !== false && live(t.chain) && t.route.venue === NETS[t.chain].venue);
  const rhStocks = () => RWA.tokens.filter(t => t.chain === 'robinhood' && t.swap !== false);

  // comparar só faz sentido com 2+ redes para o mesmo ativo
  window.rcTickers = function () {
    const m = {};
    const add = (k, src) => { (m[k] = m[k] || {})[src] = 1; };
    routed().forEach(t => add(under(t), t.chain));
    rhStocks().forEach(t => add(under(t), 'robinhood'));
    return Object.keys(m).filter(k => Object.keys(m[k]).length >= 2).sort();
  };

  const S = {};
  function conn(n) {
    const s = S[n] || (S[n] = { i: 0, w3: null, quoter: null, decs: {} }), r = NETS[n].rpcs;
    if (!s.w3) { s.w3 = new Web3(new Web3.providers.HttpProvider(r[s.i % r.length])); s.quoter = new s.w3.eth.Contract(QABI, venueOf(n).quoter); }
    return s;
  }
  // revert = pool sem liquidez (resposta válida); qualquer outra falha troca para o próximo RPC
  async function rpc(n, fn) {
    let last; const N = NETS[n].rpcs.length;
    for (let k = 0; k < N; k++) {
      const s = conn(n);
      try { return await fn(s); } catch (e) {
        if (/revert/i.test(String((e && e.message) || e))) throw e;
        last = e; s.i = (s.i + 1) % N; s.w3 = null; s.quoter = null;
      }
    }
    throw last;
  }
  async function dec(n, addr) {
    const s = conn(n), k = addr.toLowerCase();
    if (s.decs[k] != null) return s.decs[k];
    const d = await rpc(n, async c => Number(await new c.w3.eth.Contract(DABI, addr).methods.decimals().call()));
    return (s.decs[k] = d);
  }
  const units = (x, d) => { const f = Number(x).toFixed(Math.min(d, 8)); const p = f.split('.'); return BigInt(p[0] + ((p[1] || '') + '0'.repeat(d)).slice(0, d)); };
  async function q1(n, tin, tout, amt, fee) {
    const r = await rpc(n, c => c.quoter.methods.quoteExactInputSingle({ tokenIn: tin, tokenOut: tout, amountIn: amt.toString(), fee: fee, sqrtPriceLimitX96: 0 }).call());
    return BigInt(r.amountOut != null ? r.amountOut : r[0]);
  }

  async function quoteNet(n, tok, usd) {
    const P = NETS[n], v = venueOf(n), qt = (cfg(n).quoteTokens) || {};
    const stable = qt[P.stable];
    if (!v || !v.quoter) return { reason: 'quoter ausente em tokens.js' };
    if (!stable) return { reason: 'moeda ' + P.stable + ' ausente em tokens.js' };
    const ud = await dec(n, stable), sd = await dec(n, tok.address);
    const amt = units(usd, ud);
    const side = tok.route.quoteSide;
    let out, via;
    try {
      if (side === P.stable) {
        out = await q1(n, stable, tok.address, amt, tok.route.fee); via = P.stable + (" "+I18N.t("js.asset_3"));
      } else if (side === P.wrap) {
        const br = v[P.bridge];
        if (!br || !qt[P.wrap]) return { reason: (I18N.t("js.no_bridge_pool")+" ") + P.wrap + '/' + P.stable };
        const mid = await q1(n, stable, qt[P.wrap], amt, br.fee);
        if (mid <= 0n) return { reason: (I18N.t("js.no_bridge_liquidity")+" ") + P.wrap + '/' + P.stable };
        out = await q1(n, qt[P.wrap], tok.address, mid, tok.route.fee); via = P.stable + ' → ' + P.wrap + (" "+I18N.t("js.asset_3"));
      } else return { reason: (I18N.t("js.quote_currency")+" ") + side + (" "+I18N.t("js.no_usd_route")) };
    } catch (e) {
      if (/revert/i.test(String((e && e.message) || e))) return { reason: (I18N.t("js.pool_without_liquidity_for_this")) };
      throw e;
    }
    if (out <= 0n) return { reason: (I18N.t("js.no_liquidity_for_this_amount")) };
    const thin = !!tok.routeThin; /* tokens3.js: rota "no limite"; não depende do idioma do texto */
    return { got: Number(out) / Math.pow(10, sd), note: via + (thin ? (" "+I18N.t("js.low_liquidity")) : '') };
  }

  window.rcLive = async function (ticker, usd, onPartial) {
    const u = norm(ticker);
    const rh = rhStocks().filter(t => under(t) === u)[0];
    const jobs = [];
    // uma cotação lenta não pode travar as outras: cada uma tem 25s e a lista é pintada conforme chegam
    const wrap = (name, chain, p) => Promise.race([p, new Promise(r => setTimeout(() => r({ name: name, chain: chain, col: '#d4d4d4', v: false, net: '', reason: (I18N.t("js.timed_out_slow_rpc_try")) }), 25000))]);
    routed().filter(t => under(t) === u).forEach(tok => {
      const P = NETS[tok.chain], name = tok.chain === 'bnb' && tok.issuer === 'bstocks' ? ISSUER.bstocks : (ISSUER[tok.issuer] || tok.issuer) + ' · ' + P.dex;
      // o swap da BNB Chain só negocia bStocks: outros emissores da BNB entram só como cotação (net vazio = linha não clicável)
      const clickable = !(tok.chain === 'bnb' && tok.issuer !== 'bstocks');
      jobs.push(wrap(name, P.label, (async () => {
        const base = { name: name, chain: P.label, col: P.col, v: !!tok.verified, net: clickable ? tok.chain : '', addr: tok.address };
        try {
          const r = await quoteNet(tok.chain, tok, usd);
          if (!clickable && r.note) r.note += (" "+I18N.t("js.quote_only_the_bnb_chain"));
          return Object.assign(base, r);
        } catch (e) { return Object.assign(base, { reason: (I18N.t("js.quote_error")+" ") + String((e && e.message) || e).slice(0, 90) }); }
      })()));
    });
    if (rh) jobs.push(wrap('Robinhood · Uniswap V3', 'Arbitrum (L2)', (async () => {
      const base = { name: 'Robinhood · Uniswap V3', chain: 'Robinhood Chain', col: '#d4d4d4', v: !!rh.verified, net: 'rhx', addr: rh.address };
      try {
        if (typeof window.__rcQuoteRobinhoodV3 !== 'function') return Object.assign(base, { reason: (I18N.t("js.robinhood_swap_hasn_t_loaded")) });
        const r = await window.__rcQuoteRobinhoodV3(rh.address, usd);
        if (!r.ok) return Object.assign(base, { reason: r.reason });
        return Object.assign(base, { got: r.out, note: r.via });
      } catch (e) { return Object.assign(base, { reason: (I18N.t("js.quote_error")+" ") + String((e && e.message) || e).slice(0, 90) }); }
    })()));
    const partial = [];
    jobs.forEach(j => j.then(r => { partial.push(r); if (typeof onPartial === 'function') { try { onPartial(partial.slice(), jobs.length); } catch (e) { /* ignore */ } } }));
    return Promise.all(jobs);
  };

  // moeda nativa -> dólar pelo pool-ponte da rede (BNB: WBNB/USDT · Ethereum e Base: WETH/USDC).
  // Só converte o valor digitado para o painel de rotas.
  window.rcNativeToUsd = async function (n, amount) {
    const P = NETS[n], v = P && live(n) && venueOf(n), qt = P && cfg(n).quoteTokens;
    if (!v || !v[P.bridge]) throw new Error('sem pool-ponte ' + (P ? P.wrap + '/' + P.stable : n));
    const ud = await dec(n, qt[P.stable]);
    const out = await q1(n, qt[P.wrap], qt[P.stable], units(amount, 18), v[P.bridge].fee);
    if (out <= 0n) throw new Error('sem liquidez ' + P.wrap + '/' + P.stable);
    return Number(out) / Math.pow(10, ud);
  };
  window.rcBnbToUsd = function (amountBnb) { return window.rcNativeToUsd('bnb', amountBnb); };

  if (typeof window.rcRefresh === 'function') window.rcRefresh();
  if (typeof window.__rcBridgeSync === 'function') window.__rcBridgeSync(true);
  }
})();
