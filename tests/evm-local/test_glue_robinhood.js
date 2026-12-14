/* Teste do swap-bnb.js REAL (a ponte da UI) dentro do index.html real (jsdom), apontado para uma EVM local
   com o bytecode oficial da Uniswap. Fluxo completo: descoberta de pools -> cotação V2+V3 -> melhor rota ->
   approve exato -> simulação -> envio pela "carteira" -> recibo no RPC da rede. */
const fs = require('fs'), path = require('path'), vm = require('vm');
const SITE = process.env.SITE_DIR || path.join(__dirname, '..', '..');
const ganache = require('ganache');
const { Web3 } = require('web3');
const { JSDOM } = require('jsdom');
const U = (p) => require(path.join(__dirname, 'node_modules/@uniswap', p));
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS', m); } else { fail++; console.log('  FAIL', m); } };
const E18 = 10n ** 18n, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bc = (j) => { const b = j.bytecode && j.bytecode.object ? j.bytecode.object : (j.evm && j.evm.bytecode ? j.evm.bytecode.object : j.bytecode); return b.startsWith('0x') ? b : '0x' + b; };
const sqrt = (n) => { if (n < 2n) return n; let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };

(async () => {
  const PORT = 18545 + Math.floor(Math.random() * 500);
  const server = ganache.server({ logging: { quiet: true }, wallet: { totalAccounts: 3, defaultBalance: 1000000 }, chain: { chainId: 4663, allowUnlimitedContractSize: true, vmErrorsOnRPCResponse: true }, miner: { blockGasLimit: 60000000, defaultGasPrice: 1, defaultTransactionGasLimit: 'estimate' } });
  await server.listen(PORT);
  const prov = server.provider, w3 = new Web3(prov);
  const [me, other] = await w3.eth.getAccounts();
  const deploy = async (art, args) => new w3.eth.Contract(art.abi).deploy({ data: bc(art), arguments: args || [] }).send({ from: me, gas: 15000000 });

  const WETH = await deploy(U('v2-periphery/build/WETH9.json'));
  const f2 = await deploy(U('v2-core/build/UniswapV2Factory.json'), [me]);
  const f3 = await deploy(U('v3-core/artifacts/contracts/UniswapV3Factory.sol/UniswapV3Factory.json'));
  const pm = await deploy(U('v3-periphery/artifacts/contracts/NonfungiblePositionManager.sol/NonfungiblePositionManager.json'), [f3.options.address, WETH.options.address, other]);
  const r02 = await deploy(U('swap-router-contracts/artifacts/contracts/SwapRouter02.sol/SwapRouter02.json'), [f2.options.address, f3.options.address, pm.options.address, WETH.options.address]);
  const v2r = await deploy(U('v2-periphery/build/UniswapV2Router02.json'), [f2.options.address, WETH.options.address]);
  const quoter = await deploy(U('v3-periphery/artifacts/contracts/lens/QuoterV2.sol/QuoterV2.json'), [f3.options.address, WETH.options.address]);
  const ERC20 = U('v2-core/build/ERC20.json');
  const USDC = await deploy(ERC20, [(10n ** 30n).toString()]);
  const STK = await deploy(ERC20, [(10n ** 30n).toString()]);
  const A = { usdc: USDC.options.address, stk: STK.options.address, weth: WETH.options.address };
  await WETH.methods.deposit().send({ from: me, value: (5000n * E18).toString() });

  async function v3pool(tA, tB, fee, price, amtA) {
    const aIs0 = tA.toLowerCase() < tB.toLowerCase(); const t0 = aIs0 ? tA : tB, t1 = aIs0 ? tB : tA;
    const scaled = BigInt(Math.round(price * 1e6));
    const num = aIs0 ? scaled : 10n ** 12n / scaled, den = 1000000n;
    await pm.methods.createAndInitializePoolIfNecessary(t0, t1, fee, sqrt((num * (1n << 192n)) / den).toString()).send({ from: me, gas: 8000000 });
    const sp = { 100: 1, 500: 10, 3000: 60, 10000: 200 }[fee], max = Math.floor(887272 / sp) * sp;
    for (const t of [t0, t1]) await new w3.eth.Contract(ERC20.abi, t).methods.approve(pm.options.address, (10n ** 40n).toString()).send({ from: me });
    const amtB = BigInt(Math.round(Number(amtA) * price)); const [a0, a1] = aIs0 ? [amtA, amtB] : [amtB, amtA];
    await pm.methods.mint({ token0: t0, token1: t1, fee, tickLower: -max, tickUpper: max, amount0Desired: a0.toString(), amount1Desired: a1.toString(), amount0Min: 0, amount1Min: 0, recipient: me, deadline: Math.floor(Date.now() / 1000) + 3600 }).send({ from: me, gas: 8000000 });
  }
  await v3pool(A.stk, A.usdc, 500, 100, 20000n * E18);
  await v3pool(A.stk, A.usdc, 3000, 100, 20000n * E18);
  await v3pool(A.weth, A.usdc, 500, 2000, 500n * E18);
  await f2.methods.createPair(A.stk, A.usdc).send({ from: me, gas: 8000000 });
  await USDC.methods.approve(v2r.options.address, (10n ** 30n).toString()).send({ from: me });
  await STK.methods.approve(v2r.options.address, (10n ** 30n).toString()).send({ from: me });
  await v2r.methods.addLiquidity(A.stk, A.usdc, (30000n * E18).toString(), (2700000n * E18).toString(), 0, 0, me, Math.floor(Date.now() / 1000) + 3600).send({ from: me, gas: 8000000 }); // 90 USDC/STK (mais barato)
  console.log('infra local ok, RPC http://127.0.0.1:' + PORT);

  // ---------------- página real ----------------
  const dom = new JSDOM(fs.readFileSync(path.join(SITE, 'index.html'), 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
  const w = dom.window, ctx = dom.getInternalVMContext();
  w.fetch = fetch; w.Headers = Headers; w.Request = Request; w.Response = Response; w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder;
  w.AbortController = AbortController; w.URL = URL; w.structuredClone = structuredClone; w.crypto = w.crypto || require('crypto').webcrypto;
  w.console = console;
  const run = (code, name) => new vm.Script(code, { filename: name }).runInContext(ctx);
  const load = (f) => run(fs.readFileSync(path.join(SITE, f), 'utf8'), f);
  load('js/vendor/web3.min.js'); load('js/data/tokens3.js'); load('js/core/lang.js');
  // aponta a config REAL da Ethereum para a EVM local (mesma estrutura; só os endereços mudam)
  run(`
    (function(){
      var c = window.RWA.chains.robinhood;
      c.quoteTokens = { USDG: '${A.usdc}', WETH: '${A.weth}' };
      c.venues.uniswapV3.factory = '${f3.options.address}';
      c.venues.uniswapV3.quoter = '${quoter.options.address}';
      c.rpcs = ['http://127.0.0.1:${PORT}'];
      c.swapLive = true;
      window.RWA.tokens = [{ id:'robinhood:STK', ticker:'STK', name:'Test Stock', symbol:'STK', issuer:'robinhood', chain:'robinhood', address:'${A.stk}', logoUrl:'' }];
    })();`, 'cfg');
  // globais que o script.js entregaria (a ponte só os usa; a lógica testada é a do swap-bnb.js)
  run(`
    let web3, accounts = [];
    function setStatus(el, text, kind) { el.className = 'status' + (kind ? ' ' + kind : ''); el.textContent = text; }
    function decodeRevert(e) { return String((e && e.message) || e).slice(0, 160); }
    async function connectWallet() {}
    async function checkNetwork() {}
    async function switchToArcNetwork() {}
    var CONFIG = { CHAIN_ID: 5042002 };
    window.I18N = window.I18N || I18N;
  `, 'stubs');
  // OnshareEvm com os routers locais (mesmo encoding de produção)
  load('js/swap/swap-evm.js');
  run(`
    OnshareEvm.CHAINS.robinhood.v3.router = '${r02.options.address}';
  `, 'routers-locais');
  // "carteira": assina pela conta desbloqueada do ganache e registra o que foi enviado
  const sent = [];
  w.ArcWallet = { getProvider: () => ({ request: async (a) => { if (a.method === 'eth_sendTransaction') { sent.push(a.params[0]); try { return await prov.request(a); } catch (e) { console.log('   [wallet] eth_sendTransaction ERRO:', String(e.message||e).slice(0,200), '| sel', a.params[0].data.slice(0,10), 'gas', a.params[0].gas); throw e; } } return prov.request(a); } }) };
  w.__setAcct = (a) => run(`accounts = ['${a}']; web3 = new Web3(window.__prov);`, 'acct');
  w.__prov = prov;
  load('js/swap/swap-bnb.js');
  run(`accounts = ['${me}']; web3 = new Web3(window.__prov);`, 'acct');

  const doc = w.document, $ = (id) => doc.getElementById(id);
  const type = (v) => { const el = $('bscFromInput'); el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); };
  async function waitFor(fn, ms, what) { const t0 = Date.now(); while (Date.now() - t0 < ms) { try { if (await fn()) return true; } catch (e) {} await sleep(150); } console.log('   (timeout esperando ' + what + ')'); return false; }
  const bal = async (t) => BigInt(await t.methods.balanceOf(me).call());
  const status = () => ($('bscStatus').textContent || '').trim();

  w.__swapGoNet('rhx');
  ok(w.__swapNet && w.__swapNet.key === 'rhx' && w.__swapNet.chainId === 4663, 'Robinhood V3 (rhx) ativa na UI, chainId 4663');
  ok(!w.OnshareEvm.CHAINS.robinhood.v2, 'Robinhood sem V2 configurado (endereço não conferido)');
  await waitFor(() => $('bscSlotTo') && /STK/.test(doc.body.textContent), 3000, 'render');

  console.log('\n[A] cotação V3 pagando com USDG (sem V2 na Robinhood)');
  $('bscCcySel').value = 'USDG'; $('bscCcySel').dispatchEvent(new w.Event('change'));
  type('500');
  const got = await waitFor(() => $('bscToInput').value && $('bscToInput').value !== '', 25000, 'cotação');
  ok(got, 'campo "você recebe" preenchido: ' + $('bscToInput').value);
  const note = ($('bscNote').textContent || '');
  console.log('   nota:', note);
  ok(/Uniswap V3/.test(note.split('·')[0]) && !/Uniswap V2/.test(note), 'melhor rota exibida = Uniswap V3, sem V2');
  ok(/alternatives/.test(note), 'alternativas (outros fee tiers) listadas com a diferença de preço');
  ok(Number($('bscToInput').value.replace(/,/g, '')) > 4.9 && Number($('bscToInput').value.replace(/,/g, '')) < 5.1, 'recebe ~4.99 STK (preço 100)');

  console.log('\n[B] swap de ponta a ponta com USDC (approve exato + swap no Router02 oficial)');
  await USDC.methods.approve(v2r.options.address, 0).send({ from: me });
  await USDC.methods.approve(r02.options.address, 0).send({ from: me });
  const s0 = await bal(STK), u0 = await bal(USDC);
  sent.length = 0;
  $('bscStatus').textContent = ''; $('bscSubmit').click();
  const done = await waitFor(() => /Swap confirmed/.test(status()), 60000, 'confirmação');
  console.log('   status:', status());
  console.log('   txs enviadas:', JSON.stringify(sent.map((t) => ({ to: t.to, sel: t.data.slice(0, 10), value: t.value }))));
  ok(done, 'status final = Swap confirmed.');
  ok(sent.length === 2, 'carteira assinou 2 transações (approve + swap): ' + sent.length);
  ok(sent[0] && sent[0].data.startsWith('0x095ea7b3'), '1ª tx = approve');
  ok(sent[0] && BigInt('0x' + sent[0].data.slice(-64)) === 500n * E18, 'approve de valor EXATO (500 USDG), não infinito');
  ok(sent[1] && sent[1].to.toLowerCase() === r02.options.address.toLowerCase(), '2ª tx vai direto ao SwapRouter02 (V3)');
  ok((await bal(STK)) - s0 > 49n * E18 / 10n, 'STK recebido na carteira: ' + ((await bal(STK)) - s0));
  ok(u0 - (await bal(USDC)) === 500n * E18, 'USDC debitado = 500 exatos');

  console.log('\n[C] compra com ETH nativo (sem approve, value na tx)');
  $('bscCcySel').value = 'ETH'; $('bscCcySel').dispatchEvent(new w.Event('change'));
  type('1');
  await waitFor(() => $('bscToInput').value, 25000, 'cotação ETH');
  console.log('   nota:', $('bscNote').textContent);
  const s1 = await bal(STK); sent.length = 0;
  $('bscStatus').textContent = ''; $('bscSubmit').click();
  ok(await waitFor(() => /Swap confirmed|falhou|failed|revert/i.test(status()), 60000, 'confirmação ETH') && /Swap confirmed/.test(status()), 'swap com ETH confirmado'); console.log('   status ETH:', status());
  ok(sent.length === 1 && BigInt(sent[0].value) === E18, 'uma única tx, com value = 1 ETH');
  ok((await bal(STK)) > s1, 'STK recebido');

  console.log('\n[D] venda STK → ETH nativo');
  $('bscTabs').querySelector('[data-ptab="sell"]').click();
  await sleep(300);
  type('50');
  await waitFor(() => $('bscToInput').value, 25000, 'cotação venda');
  console.log('   nota:', $('bscNote').textContent);
  const e0 = BigInt(await w3.eth.getBalance(me)); sent.length = 0;
  $('bscStatus').textContent = ''; $('bscSubmit').click();
  ok(await waitFor(() => /Swap confirmed/.test(status()), 60000, 'confirmação venda'), 'venda confirmada');
  ok(BigInt(await w3.eth.getBalance(me)) > e0 - 10n ** 16n, 'ETH nativo recebido');
  ok(BigInt(await WETH.methods.balanceOf(r02.options.address).call()) === 0n && BigInt(await WETH.methods.balanceOf(v2r.options.address).call()) === 0n, 'nenhum WETH preso nos routers');

  console.log('\n[E] proteções');
  $('bscTabs').querySelector('[data-ptab="buy"]').click(); await sleep(300);
  $('bscCcySel').value = 'USDG'; $('bscCcySel').dispatchEvent(new w.Event('change'));
  // 1) impacto de preço absurdo (999.999.999 USDC num pool de ~2,7 milhões): bloqueia antes de qualquer tx
  type('999999999'); await sleep(1500); sent.length = 0;
  $('bscStatus').textContent = ''; $('bscSubmit').click();
  await waitFor(() => /blocked|Saldo|falhou/i.test(status()), 20000, 'bloqueio por impacto');
  console.log('   status:', status());
  ok(/blocked/i.test(status()) && sent.length === 0, 'impacto > 15% bloqueia ANTES de qualquer tx');
  // 2) mais do que o saldo
  type('99999999999999'); await sleep(1500); sent.length = 0;
  $('bscStatus').textContent = ''; $('bscSubmit').click();
  await waitFor(() => /Saldo|blocked|falhou/i.test(status()), 20000, 'saldo insuficiente');
  console.log('   status:', status());
  ok(/Saldo insuficiente/.test(status()) && sent.length === 0, 'saldo insuficiente bloqueia ANTES de qualquer tx');
  // 3) carteira rejeita: nada pode ficar "pendente" e o botão volta
  w.ArcWallet = { getProvider: () => ({ request: async (a) => { if (a.method === 'eth_sendTransaction') { const e = new Error('User rejected the request.'); e.code = 4001; throw e; } return prov.request(a); } }) };
  type('10'); await sleep(1500);
  $('bscStatus').textContent = ''; $('bscSubmit').click();
  await waitFor(() => /cancel|reject|cancelad/i.test(status()), 30000, 'rejeição');
  console.log('   status:', status());
  ok(/cancel|cancelad/i.test(status()) && !$('bscSubmit').disabled, 'rejeição na carteira: mensagem clara e botão liberado');

  console.log('\n' + pass + ' PASS · ' + fail + ' FAIL');
  await server.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERRO NO TESTE:', e && e.stack || e); process.exit(2); });
