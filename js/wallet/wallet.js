/* =====================================================================
   ARC NATION — conexão de carteira  (js/wallet/wallet.js, módulo ES)

   Aproveita do antigo presale.js só a BASE de conexão: carteira injetada
   (MetaMask etc.) + WalletConnect via `WalletConnectModalSign` do bundle.js.
   Todo o resto (contratos, compra/venda, dashboard...) ficou de fora.

   Em vez de duplicar cada chamada de contrato com "if MetaMask / else
   WalletConnect" (como no sistema antigo), a sessão WalletConnect é embrulhada
   num provider EIP-1193. Assim `new Web3(provider)` funciona igual nos dois
   casos e o resto do app não precisa saber qual carteira está ativa:
     - leituras (eth_call, eth_getBalance, eth_getLogs...) vão direto pros RPCs
       públicos de CONFIG.READ_RPC_URLS (com failover);
     - só o que exige assinatura (eth_sendTransaction, personal_sign...) vai
       pela sessão WalletConnect de verdade.

   API exposta em window.ArcWallet (o script principal do HTML consome):
     connect('auto'|'injected'|'walletconnect') -> { accounts, type }
     autoReconnect()  -> { accounts, type } | null     (sem popup)
     disconnect()
     getProvider() / getType() / getAccounts()
     on(evento, fn) / off(evento, fn)   eventos: accountsChanged, chainChanged, disconnect
   ===================================================================== */

const LS_TYPE = 'arc.wallet.type';         // 'injected' | 'walletconnect' (última conexão)
const LS_OFF  = 'arc.wallet.disconnected'; // '1' se o usuário clicou em Disconnect
const WC_METHODS = ['eth_sendTransaction', 'personal_sign'];
const WC_EVENTS  = ['chainChanged', 'accountsChanged'];

const cfg   = () => window.ARC_CONFIG || {};
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* modo privado: só não persiste */ } };
const lsDel = (k) => { try { localStorage.removeItem(k); } catch (e) { /* idem */ } };
const toHex = (n) => '0x' + Number(n).toString(16);
const lower = (a) => String(a).toLowerCase();
const uniq  = (arr) => [...new Set(arr)];

/* i18n: inglês é o padrão. O lang.js (script clássico) define window.I18N antes deste módulo rodar;
   se faltar, ou se a chave não existir, vale o texto em inglês passado em `en`. Chaves: wal.* em lang.js.
   Só o TEXTO muda por idioma — quem trata erros deve olhar `e.code`, nunca a mensagem. */
const tr = (key, en, vars) => {
  let s = en;
  try { if (window.I18N && typeof window.I18N.t === 'function') s = window.I18N.t(key, en); } catch (e) { /* mantém EN */ }
  return vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m)) : s;
};

function walletError(code, message, extra) {
  return Object.assign(new Error(message), { code }, extra || {});
}

/* ---------------------------------------------------------------------
   eventos do módulo (o script principal se inscreve aqui, 1 vez só)
   --------------------------------------------------------------------- */
const listeners = {};
function on(evt, fn)  { (listeners[evt] = listeners[evt] || new Set()).add(fn); }
function off(evt, fn) { if (listeners[evt]) listeners[evt].delete(fn); }
function emit(evt, ...args) {
  (listeners[evt] ? [...listeners[evt]] : []).forEach((fn) => {
    try { fn(...args); } catch (e) { console.error('[wallet] listener error:', e); }
  });
}

/* ---------------------------------------------------------------------
   conexão ativa: { type, provider, accounts, detach, st? }
   --------------------------------------------------------------------- */
let active = null;

function deactivate() {
  if (active && active.detach) { try { active.detach(); } catch (e) { /* ignore */ } }
  active = null;
}

/* =====================================================================
   1) CARTEIRA INJETADA (MetaMask & cia.)
   ===================================================================== */
// EIP-6963: cada extensão se anuncia; é o jeito confiável de achar a MetaMask
// quando a Phantom (ou outra) ocupa o window.ethereum
let mm6963 = null;
window.addEventListener('eip6963:announceProvider', (e) => {
  const d = e.detail;
  if (d && d.info && d.info.rdns === 'io.metamask') mm6963 = d.provider;
});
window.dispatchEvent(new Event('eip6963:requestProvider'));

function pickMetaMask() {
  if (mm6963) return mm6963;
  const eth = window.ethereum;
  if (!eth) return null;
  const list = Array.isArray(eth.providers) && eth.providers.length ? eth.providers : [eth];
  return list.find((p) => p && p.isMetaMask && !p.isPhantom && !p.isBraveWallet) || null;
}

function pickInjected() {
  if (mm6963) return mm6963;
  const eth = window.ethereum;
  if (!eth) return null;
  // várias extensões brigando pelo window.ethereum: prefere a MetaMask
  if (Array.isArray(eth.providers) && eth.providers.length) {
    return eth.providers.find((p) => p && p.isMetaMask && !p.isBraveWallet) || eth.providers[0];
  }
  return eth;
}

function activateInjected(inj, accounts) {
  deactivate();
  const handlers = {
    accountsChanged: (list) => {
      if (!active || active.provider !== inj) return;
      active.accounts = (list || []).map(lower);
      emit('accountsChanged', active.accounts.slice());
    },
    chainChanged: (id) => { if (active && active.provider === inj) emit('chainChanged', id); }
    // 'disconnect' da MetaMask significa "sem conexão com a rede" (transitório),
    // não "usuário revogou" — revogação chega como accountsChanged([]).
  };
  if (typeof inj.on === 'function') Object.keys(handlers).forEach((k) => inj.on(k, handlers[k]));
  active = {
    type: 'injected',
    provider: inj,
    accounts: accounts.map(lower),
    detach() {
      if (typeof inj.removeListener === 'function') Object.keys(handlers).forEach((k) => inj.removeListener(k, handlers[k]));
    }
  };
  lsSet(LS_TYPE, 'injected');
  lsDel(LS_OFF);
}

async function connectInjected() {
  const inj = pickInjected();
  if (!inj) {
    throw walletError('NO_INJECTED', tr('wal.no_injected', 'No browser wallet found. Install MetaMask (or open this page inside your wallet app\'s browser).'));
  }
  const accts = await inj.request({ method: 'eth_requestAccounts' });
  if (!accts || !accts.length) throw walletError('NO_ACCOUNTS', tr('wal.no_accounts', 'The wallet did not return any account.'));
  activateInjected(inj, accts);
  return { accounts: active.accounts.slice(), type: 'injected' };
}

/* =====================================================================
   2) WALLETCONNECT
   ===================================================================== */
let wcPromise = null; // Promise<WalletConnectModalSign> — criado sob demanda, 1 vez

function wcConfigured() {
  const id = String(cfg().WC_PROJECT_ID || '').trim();
  return !!id && !/COLOQUE|YOUR_|PLACEHOLDER|AQUI/i.test(id);
}

// O bundle é carregado só quando alguém realmente usa WalletConnect. Assim,
// se o js/wallet/bundle.js estiver faltando ou o Project ID vazio, a carteira
// injetada continua funcionando normalmente.
function getWc() {
  if (wcPromise) return wcPromise;
  wcPromise = (async () => {
    if (!wcConfigured()) {
      throw walletError('WC_NOT_CONFIGURED', tr('wal.wc_not_configured', 'WalletConnect is not configured on this site yet (CONFIG.WC_PROJECT_ID is empty).'));
    }
    let mod;
    try {
      mod = await import('./bundle.js');
    } catch (e) {
      console.error('[wallet] import(./bundle.js) failed:', e);
      throw walletError('WC_BUNDLE', tr('wal.wc_bundle_load', 'Could not load js/wallet/bundle.js (the WalletConnect bundle). Check that the file is in the js/wallet/ folder.'));
    }
    const Ctor = mod.WalletConnectModalSign || (mod.default && mod.default.WalletConnectModalSign);
    if (typeof Ctor !== 'function') {
      throw walletError('WC_BUNDLE', tr('wal.wc_bundle_export', 'js/wallet/bundle.js does not export WalletConnectModalSign.'));
    }
    const theme = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    const client = new Ctor({
      projectId: String(cfg().WC_PROJECT_ID).trim(),
      metadata: {
        name: cfg().WC_APP_NAME || 'ARC NATION',
        description: 'ARC NATION — fair-launch bonding curve launchpad on Arc',
        url: window.location.origin,   // o WalletConnect valida que bate com o domínio da página
        icons: [new URL('arc.png', document.baseURI).href]
      },
      modalOptions: { themeMode: theme },
      disableInjectedProvider: false
    });
    bindWcEvents(client);
    return client;
  })().catch((e) => { wcPromise = null; throw e; }); // permite tentar de novo depois de um erro
  return wcPromise;
}

/* ---- leitura da sessão (CAIP-10: "eip155:<chainId>:<endereço>") ---- */
function sessionAccounts(session) {
  const ns = session && session.namespaces && session.namespaces.eip155;
  if (!ns || !Array.isArray(ns.accounts)) return [];
  return ns.accounts
    .map((a) => { const p = String(a).split(':'); return { chainId: Number(p[1]), address: lower(p[2] || '') }; })
    .filter((a) => a.address);
}

// Escolhe em qual rede a sessão vai operar. Com CONFIG.CHAIN_ID definido, só
// serve se a carteira aprovou ESSA rede.
function pickChain(session) {
  const list = sessionAccounts(session);
  const want = Number(cfg().CHAIN_ID) || 0;
  const chainId = want || (list[0] && list[0].chainId) || 0;
  const accounts = uniq(list.filter((a) => a.chainId === chainId).map((a) => a.address));
  return chainId && accounts.length ? { chainId, accounts } : null;
}

/* ---- provider EIP-1193 em cima da sessão WalletConnect ---- */
let rpcSeq = 1;
let rpcPref = 0; // índice do último RPC que respondeu (começa por ele na próxima)

function rpcUrls() {
  // o script principal mantém a lista ordenada do mais rápido pro mais lento
  let urls = null;
  try { if (typeof window.ARC_READ_RPC_ORDER === 'function') urls = window.ARC_READ_RPC_ORDER(); } catch (e) { /* usa CONFIG */ }
  if (!urls || !urls.length) urls = cfg().READ_RPC_URLS || [];
  return uniq(urls.filter(Boolean));
}

async function rpcForward(method, params) {
  const urls = rpcUrls();
  if (!urls.length) throw walletError(-32603, tr('wal.no_rpc', 'No RPC configured (CONFIG.READ_RPC_URLS is empty).'));
  let lastErr = null;
  for (let i = 0; i < urls.length; i++) {
    const idx = (rpcPref + i) % urls.length;
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 20000) : null;
    try {
      const res = await fetch(urls[idx], {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: rpcSeq++, method, params: params || [] }),
        signal: ctrl ? ctrl.signal : undefined
      });
      if (!res.ok) throw walletError(res.status, tr('wal.rpc_http', 'RPC HTTP {status}', { status: res.status }), { httpStatus: res.status, status: res.status, transport: true });
      const json = await res.json();
      if (json && json.error) {
        // erro de protocolo (revert, parâmetro inválido...): NÃO adianta trocar de RPC
        throw Object.assign(new Error(json.error.message || tr('wal.rpc_error', 'RPC error')), { code: json.error.code, data: json.error.data, rpcError: true });
      }
      rpcPref = idx;
      return json.result;
    } catch (e) {
      if (e && e.rpcError) throw e;
      lastErr = e && e.name === 'AbortError' ? walletError(-32603, tr('wal.rpc_timeout', 'RPC request timed out')) : e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw lastErr || walletError(-32603, tr('wal.rpc_all_failed', 'All RPC endpoints failed.'));
}

// A carteira recusar vira o código padrão 4001 (é o que o app já espera da MetaMask)
function normalizeWcError(e) {
  const message = (e && e.message) || String(e);
  const code = e && e.code;
  if (code === 5000 || code === 4001 || /user (rejected|denied|cancel)|rejected|denied by user/i.test(message)) {
    return Object.assign(new Error(message || tr('wal.user_rejected', 'User rejected the request.')), { code: 4001 });
  }
  return e instanceof Error ? e : Object.assign(new Error(message), { code, data: e && e.data });
}

// Só os campos que o WalletConnect define pra eth_sendTransaction. O web3 v4
// manda também type/maxFeePerGas/nonce...; algumas carteiras mobile recusam
// campos extras, e é a própria carteira quem sabe estimar taxa e nonce.
function sanitizeTx(tx, st) {
  tx = tx || {};
  const out = { from: tx.from || st.accounts[0] };
  if (tx.to) out.to = tx.to;
  const data = tx.data || tx.input;
  if (data) out.data = data;
  if (tx.value !== undefined && tx.value !== null && !/^0x0*$/.test(String(tx.value)) && String(tx.value) !== '0') {
    out.value = tx.value;
  }
  if (tx.gas) out.gas = tx.gas;
  out.chainId = toHex(st.sessionChain);
  return out;
}

function buildWcProvider(st) {
  const ev = new Map();
  const provider = {
    isWalletConnect: true,
    supportsSubscriptions: () => false, // sem WebSocket: o web3 faz polling do receipt
    on(name, fn) { if (!ev.has(name)) ev.set(name, new Set()); ev.get(name).add(fn); return provider; },
    once(name, fn) { const w = (...a) => { provider.removeListener(name, w); fn(...a); }; return provider.on(name, w); },
    removeListener(name, fn) { const s = ev.get(name); if (s) s.delete(fn); return provider; },
    off(name, fn) { return provider.removeListener(name, fn); },
    removeAllListeners(name) { if (name) ev.delete(name); else ev.clear(); return provider; },
    emit(name, ...args) {
      (ev.get(name) ? [...ev.get(name)] : []).forEach((fn) => { try { fn(...args); } catch (e) { console.error(e); } });
    },

    async request(args) {
      const method = args && args.method;
      const params = (args && args.params) || [];
      switch (method) {
        case 'eth_accounts':
        case 'eth_requestAccounts': return st.accounts.slice();
        case 'eth_chainId':         return toHex(st.chainId);
        case 'net_version':         return String(st.chainId);

        case 'eth_sendTransaction': return wcRequest(st, method, [sanitizeTx(params[0], st)]);

        case 'wallet_switchEthereumChain': {
          const want = params[0] && params[0].chainId;
          if (want && Number(want) === st.chainId) return null; // já está nela
          return wcRequest(st, method, params);
        }
        case 'personal_sign':
        case 'eth_sign':
        case 'eth_signTransaction':
        case 'eth_signTypedData':
        case 'eth_signTypedData_v3':
        case 'eth_signTypedData_v4':
        case 'wallet_addEthereumChain':
        case 'wallet_watchAsset':
          return wcRequest(st, method, params);

        default: return rpcForward(method, params); // leitura: RPC público
      }
    }
  };
  return provider;
}

async function wcRequest(st, method, params) {
  if (!st.alive) throw walletError(4900, tr('wal.wc_session_inactive', 'The WalletConnect session is no longer active. Please connect again.'));
  try {
    return await st.client.request({
      topic: st.topic,
      chainId: 'eip155:' + st.sessionChain,
      request: { method, params }
    });
  } catch (e) {
    throw normalizeWcError(e);
  }
}

function activateWalletConnect(client, session, picked) {
  deactivate();
  const st = {
    client,
    topic: session.topic,
    alive: true,
    sessionChain: picked.chainId, // rede aprovada na sessão (onde as requisições são enviadas)
    chainId: picked.chainId,      // rede que a carteira diz estar usando agora
    accounts: picked.accounts.slice()
  };
  const provider = buildWcProvider(st);
  active = { type: 'walletconnect', provider, st, get accounts() { return st.accounts; }, detach() { st.alive = false; } };
  lsSet(LS_TYPE, 'walletconnect');
  lsDel(LS_OFF);
}

function setWcAccounts(list) {
  if (!active || active.type !== 'walletconnect') return;
  const next = uniq(list.map(lower).filter(Boolean));
  const prev = active.st.accounts;
  if (next.length === prev.length && next.every((a, i) => a === prev[i])) return;
  active.st.accounts = next;
  active.provider.emit('accountsChanged', next.slice());
  emit('accountsChanged', next.slice());
}

function handleWcGone() {
  if (!active || active.type !== 'walletconnect') return;
  lsDel(LS_TYPE);
  deactivate();
  emit('disconnect');
}

// Eventos que a carteira empurra pra sessão (troca de conta/rede, sessão encerrada)
function bindWcEvents(client) {
  const mine = (topic) => active && active.type === 'walletconnect' && (!topic || topic === active.st.topic);

  if (typeof client.onSessionEvent === 'function') {
    client.onSessionEvent((e) => {
      if (!e || !mine(e.topic)) return;
      const evt = e.params && e.params.event;
      if (!evt) return;
      if (evt.name === 'accountsChanged') {
        setWcAccounts([].concat(evt.data || []).map((x) => String(x).split(':').pop()));
      } else if (evt.name === 'chainChanged') {
        const id = Number(evt.data);
        if (id && active.st.chainId !== id) {
          active.st.chainId = id;
          active.provider.emit('chainChanged', toHex(id));
          emit('chainChanged', toHex(id));
        }
      }
    });
  }
  if (typeof client.onSessionUpdate === 'function') {
    client.onSessionUpdate((e) => {
      if (!e || !mine(e.topic)) return;
      const ns = e.params && e.params.namespaces;
      if (!ns) return;
      const picked = pickChain({ namespaces: ns });
      if (picked) setWcAccounts(picked.accounts);
    });
  }
  if (typeof client.onSessionDelete === 'function') client.onSessionDelete((e) => { if (mine(e && e.topic)) handleWcGone(); });
  if (typeof client.onSessionExpire === 'function') client.onSessionExpire((e) => { if (mine(e && e.topic)) handleWcGone(); });
}

async function currentWcSession(client, ns) {
  ns = ns || 'eip155';
  let list = [];
  try {
    if (typeof client.getSessions === 'function') {
      const l = await client.getSessions();
      list = Array.isArray(l) ? l : (l ? [l] : []);
    } else if (typeof client.getSession === 'function') {
      const one = await client.getSession();
      list = one ? [one] : [];
    }
  } catch (e) { list = []; } // "sem sessão" pode vir como exceção, dependendo da versão do bundle
  const ok = list.filter((x) => x && x.topic && x.namespaces && x.namespaces[ns] && !(x.expiry && Number(x.expiry) * 1000 < Date.now()));
  return ok.length ? ok[ok.length - 1] : null;
}

async function safeWcDisconnect(client, topic) {
  try {
    await client.disconnect({ topic, reason: { code: 6000, message: 'User disconnected.' } });
  } catch (e) { console.warn('[wallet] WalletConnect disconnect:', e); }
}

// erro do modal fechado / proposta expirada -> mensagens claras
function wcConnectError(e) {
  const msg = (e && e.message) || String(e);
  if (/reset|closed|cancel|rejected|dismiss/i.test(msg)) return walletError('USER_CLOSED', tr('wal.wc_cancelled', 'WalletConnect connection cancelled.'));
  if (/expired/i.test(msg)) return walletError('WC_EXPIRED', tr('wal.wc_expired', 'The WalletConnect request expired. Please try again.'));
  return e instanceof Error ? e : walletError('WC_ERROR', msg);
}

async function connectWalletConnect() {
  const chain = Number(cfg().CHAIN_ID) || 0;
  if (!chain) throw walletError('NO_CHAIN', tr('wal.no_chain', 'CONFIG.CHAIN_ID is not set — WalletConnect needs the network chain id.'));
  console.log('[wallet] loading bundle.js…');
  const client = await getWc();
  console.log('[wallet] bundle loaded, opening modal…');

  // sessão antiga (se houver) é encerrada, pra não acumular sessões órfãs
  const old = await currentWcSession(client);
  if (old) await safeWcDisconnect(client, old.topic);

  let session;
  try {
    session = await client.connect({
      requiredNamespaces: {
        eip155: { methods: WC_METHODS, chains: ['eip155:' + chain], events: WC_EVENTS }
      }
    });
  } catch (e) {
    console.error('[wallet] WalletConnect connect() failed (original error):', e);
    throw wcConnectError(e);
  }

  const picked = pickChain(session);
  if (!picked) {
    await safeWcDisconnect(client, session && session.topic);
    throw walletError('WC_CHAIN_UNSUPPORTED',
      tr('wal.wc_chain_unsupported', 'Your wallet did not approve the {network} network (chain id {chain}) over WalletConnect. Add the network in your wallet or use a wallet that supports it.',
        { network: cfg().NETWORK_NAME || 'ARC', chain: chain }));
  }
  activateWalletConnect(client, session, picked);
  return { accounts: active.accounts.slice(), type: 'walletconnect' };
}

async function restoreWalletConnect() {
  if (!wcConfigured()) return null;
  const client = await getWc();
  const session = await currentWcSession(client);
  if (!session) return null;
  const picked = pickChain(session);
  if (!picked) return null;
  activateWalletConnect(client, session, picked);
  return { accounts: active.accounts.slice(), type: 'walletconnect' };
}

/* =====================================================================
   3) API PÚBLICA
   ===================================================================== */
async function connect(kind) {
  kind = kind || 'auto';
  console.log('[wallet] connect()', { kind, injected: !!pickInjected(), wcConfigured: wcConfigured(), projectId: String(cfg().WC_PROJECT_ID||'').slice(0,6)+'…', chain: cfg().CHAIN_ID });
  if (kind === 'metamask' && !pickMetaMask()) {
    throw walletError('NO_INJECTED', tr('wal.no_metamask', 'MetaMask not found. Install the extension, or use External Wallet.'));
  }
  if (kind === 'injected' || kind === 'metamask') return connectInjected();
  if (kind === 'walletconnect') return connectWalletConnect();
  // auto: carteira do navegador se existir; senão (típico de celular) WalletConnect
  if (pickInjected()) return connectInjected();
  // sem carteira no navegador: abre o modal do WalletConnect (se não estiver
  // configurado, getWc() lança um erro claro dizendo o que falta)
  return connectWalletConnect();
}

// Reconexão sem popup. Se o usuário clicou em Disconnect, respeita e não reconecta.
async function autoReconnect() {
  if (lsGet(LS_OFF) === '1') return null;
  if (lsGet(LS_TYPE) === 'walletconnect') {
    try {
      const r = await restoreWalletConnect();
      if (r) return r;
    } catch (e) { console.warn('[wallet] could not restore the WalletConnect session:', e); }
  }
  const inj = pickInjected();
  if (!inj) return null;
  // eth_accounts (≠ eth_requestAccounts) NUNCA abre popup: só devolve as contas
  // que o site já está autorizado a ver.
  const accts = await inj.request({ method: 'eth_accounts' });
  if (accts && accts.length) {
    activateInjected(inj, accts);
    return { accounts: active.accounts.slice(), type: 'injected' };
  }
  return null;
}

async function disconnect() {
  const a = active;
  lsSet(LS_OFF, '1');
  lsDel(LS_TYPE);
  if (a && a.type === 'walletconnect') {
    a.st.alive = false;
    try {
      const client = wcPromise ? await wcPromise : null;
      if (client) await safeWcDisconnect(client, a.st.topic);
    } catch (e) { /* já era */ }
  }
  deactivate();
}

/* =====================================================================
   3b) SOLANA via WalletConnect (QR / deeplink) — sessão separada da EVM
   A EVM e a Solana usam o MESMO client (getWc) mas sessões diferentes:
   conectar uma não derruba a outra. Quem usa: solana.js (window.ArcWalletSol).
   ===================================================================== */
const SOL_CHAIN = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'; // mainnet-beta (CAIP-2)
const LS_SOL = 'arc.wallet.sol';
let solSt = null; // { client, topic, pk }
const solListeners = new Set();
let solBound = false;

function solPkOf(session) {
  const ns = session && session.namespaces && session.namespaces.solana;
  const a = ns && Array.isArray(ns.accounts) && ns.accounts[0];
  return a ? String(a).split(':')[2] || '' : '';
}
function solGone() { if (!solSt) return; solSt = null; lsDel(LS_SOL); solListeners.forEach((f) => { try { f(); } catch (e) { /* ignore */ } }); }
function bindSolEvents(client) {
  if (solBound) return; solBound = true;
  const mine = (e) => solSt && e && e.topic === solSt.topic;
  if (typeof client.onSessionDelete === 'function') client.onSessionDelete((e) => { if (mine(e)) solGone(); });
  if (typeof client.onSessionExpire === 'function') client.onSessionExpire((e) => { if (mine(e)) solGone(); });
}
async function solConnect() {
  console.info('[wallet] Solana/WC: loading bundle…');
  const client = await getWc();
  console.info('[wallet] Solana/WC: bundle ok, opening modal…');
  bindSolEvents(client);
  console.info('[wallet] Solana/WC: checking for an old session…');
  const old = await Promise.race([currentWcSession(client, 'solana'), new Promise((r) => setTimeout(() => r(null), 1500))]);
  if (old) safeWcDisconnect(client, old.topic); // limpa a sessão antiga em segundo plano, sem segurar o QR
  // o modal do WalletConnect usa z-index baixo; garante que fica acima de qualquer camada do site
  ['--wcm-z-index', '--w3m-z-index'].forEach((v) => document.documentElement.style.setProperty(v, '2147483000'));
  console.info('[wallet] Solana/WC: calling client.connect()…');
  const dog = setTimeout(() => {
    const m = document.querySelector('wcm-modal, w3m-modal');
    console.warn('[wallet] Solana/WC: no response from connect() after 5 s. Modal in the DOM?', !!m, m ? { z: getComputedStyle(m).zIndex, display: getComputedStyle(m).display, open: m.hasAttribute('open') } : null);
  }, 5000);
  let session;
  try {
    session = await client.connect({
      requiredNamespaces: { solana: { methods: ['solana_signTransaction', 'solana_signMessage'], chains: [SOL_CHAIN], events: [] } }
    });
  } catch (e) {
    clearTimeout(dog);
    console.error('[wallet] WalletConnect (Solana) connect() failed:', e);
    throw wcConnectError(e);
  }
  clearTimeout(dog);
  const pk = solPkOf(session);
  if (!pk) { await safeWcDisconnect(client, session && session.topic); throw walletError('WC_CHAIN_UNSUPPORTED', tr('wal.wc_sol_unsupported', 'Your wallet did not approve the Solana network over WalletConnect.')); }
  solSt = { client, topic: session.topic, pk };
  lsSet(LS_SOL, '1');
  return pk;
}
async function solRestore() {
  if (lsGet(LS_SOL) !== '1' || !wcConfigured()) return null;
  const client = await getWc();
  bindSolEvents(client);
  const session = await currentWcSession(client, 'solana');
  const pk = session && solPkOf(session);
  if (!pk) { lsDel(LS_SOL); return null; }
  solSt = { client, topic: session.topic, pk };
  return pk;
}
async function solSign(txBase64) {
  if (!solSt) throw walletError(4900, tr('wal.wc_sol_session_inactive', 'The Solana WalletConnect session is no longer active. Please connect again.'));
  try {
    return await solSt.client.request({
      topic: solSt.topic, chainId: SOL_CHAIN,
      request: { method: 'solana_signTransaction', params: { transaction: txBase64 } }
    });
  } catch (e) { throw normalizeWcError(e); }
}
async function solDisconnect() {
  const a = solSt; solSt = null; lsDel(LS_SOL);
  if (a) await safeWcDisconnect(a.client, a.topic);
}
// pré-carrega o WalletConnect com a página já pronta, para o primeiro clique não esperar o download e a inicialização
function warmupWc() {
  if (!wcConfigured()) return;
  setTimeout(() => { getWc().then((c) => currentWcSession(c, 'solana')).catch(() => { /* o clique tenta de novo */ }); }, 2500);
}
if (document.readyState === 'complete') warmupWc(); else window.addEventListener('load', warmupWc, { once: true });

window.ArcWalletSol = Object.freeze({
  available: wcConfigured,
  connect: solConnect,
  restore: solRestore,
  disconnect: solDisconnect,
  signTransaction: solSign,
  getAccount: () => (solSt ? solSt.pk : null),
  onDisconnect: (fn) => { solListeners.add(fn); }
});
window.dispatchEvent(new Event('arcwalletsol:ready'));

window.ArcWallet = Object.freeze({
  connect,
  autoReconnect,
  disconnect,
  getProvider: () => (active ? active.provider : null),
  getType: () => (active ? active.type : null),
  getAccounts: () => (active ? active.accounts.slice() : []),
  hasInjected: () => !!pickInjected(),
  isWalletConnectConfigured: wcConfigured,
  on,
  off
});
window.dispatchEvent(new Event('arcwallet:ready'));
console.log('[wallet] wallet.js v2 loaded (opens the WalletConnect modal when there is no MetaMask)');