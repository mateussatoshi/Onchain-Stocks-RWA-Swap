/* Teste LOCAL contra o bytecode OFICIAL da Uniswap (SwapRouter02 + V2 Router02 + QuoterV2), numa EVM em memória (ganache).
   Prova que a calldata gerada por swap-evm.js é aceita pelos routers reais e entrega o resultado esperado.
   NÃO prova nada sobre o PancakeSwap (outro código, mesma interface; ver README). */
const path = require('path');
const SITE = process.env.SITE_DIR || path.join(__dirname, '..', '..');
const ganache = require('ganache');
const { Web3 } = require('web3');
const ProjWeb3 = require(path.join(SITE, 'js/vendor/web3.min.js'));      // o MESMO web3 que o navegador usa
const E = require(path.join(SITE, 'js/swap/swap-evm.js'));
const U = (p) => require(path.join(__dirname, 'node_modules/@uniswap', p));
const abiEnc = new ProjWeb3().eth.abi;                           // encoder do projeto

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS', m); } else { fail++; console.log('  FAIL', m); } };
const bc = (j) => { const b = j.bytecode && j.bytecode.object ? j.bytecode.object : (j.evm && j.evm.bytecode ? j.evm.bytecode.object : j.bytecode); return b.startsWith('0x') ? b : '0x' + b; };

const provider = ganache.provider({ logging: { quiet: true }, wallet: { totalAccounts: 4, defaultBalance: 1000000 }, chain: { allowUnlimitedContractSize: true, vmErrorsOnRPCResponse: true }, miner: { blockGasLimit: 60000000, defaultGasPrice: 1 } });
const w3 = new Web3(provider);
const bi = (x) => BigInt(x);
const sqrt = (n) => { if (n < 2n) return n; let x = n, y = (x + 1n) / 2n; while (y < x) { x = y; y = (x + n / x) / 2n; } return x; };

async function deploy(art, args, from, extra) {
  const c = new w3.eth.Contract(art.abi);
  const inst = await c.deploy({ data: bc(art), arguments: args || [] }).send({ from, gas: 15000000 });
  return inst;
}
async function send(from, to, data, value) {
  const r = await w3.eth.sendTransaction({ from, to, data, value: value ? '0x' + BigInt(value).toString(16) : undefined, gas: 8000000 });
  return r;
}
async function simulate(from, tx) {
  return w3.eth.call({ from, to: tx.to, data: tx.data, value: tx.value && BigInt(tx.value) > 0n ? '0x' + BigInt(tx.value).toString(16) : undefined, gas: 8000000 });
}
const E18 = 10n ** 18n;

(async () => {
  const [me, other] = await w3.eth.getAccounts();
  // ---- infraestrutura oficial ----
  const WETH = await deploy(U('v2-periphery/build/WETH9.json'), [], me);
  const f2 = await deploy(U('v2-core/build/UniswapV2Factory.json'), [me], me);
  const f3 = await deploy(U('v3-core/artifacts/contracts/UniswapV3Factory.sol/UniswapV3Factory.json'), [], me);
  const pm = await deploy(U('v3-periphery/artifacts/contracts/NonfungiblePositionManager.sol/NonfungiblePositionManager.json'), [f3.options.address, WETH.options.address, other], me);
  const r02 = await deploy(U('swap-router-contracts/artifacts/contracts/SwapRouter02.sol/SwapRouter02.json'), [f2.options.address, f3.options.address, pm.options.address, WETH.options.address], me);
  const v2r = await deploy(U('v2-periphery/build/UniswapV2Router02.json'), [f2.options.address, WETH.options.address], me);
  const quoter = await deploy(U('v3-periphery/artifacts/contracts/lens/QuoterV2.sol/QuoterV2.json'), [f3.options.address, WETH.options.address], me);
  const ERC20 = U('v2-core/build/ERC20.json');
  const USDC = await deploy(ERC20, [(10n ** 30n).toString()], me);   // 18 decimais no mock: não importa para a calldata
  const STK = await deploy(ERC20, [(10n ** 30n).toString()], me);
  const A = { usdc: USDC.options.address, stk: STK.options.address, weth: WETH.options.address };
  console.log('infra ok · SwapRouter02', r02.options.address);

  // IMPORTANTE: troca os endereços de produção pelos locais, mantendo TODA a lógica de encoding igual
  const LOCAL = 'ethereum';
  E.CHAINS[LOCAL].v3.router = r02.options.address;
  E.CHAINS[LOCAL].v2.router = v2r.options.address;
  E.CHAINS[LOCAL].v2.factory = f2.options.address;

  const approve = async (tok, spender, amt) => tok.methods.approve(spender, amt.toString()).send({ from: me });
  await WETH.methods.deposit().send({ from: me, value: (5000n * E18).toString() });

  // ---- pools V3 ----
  async function v3pool(tA, tB, fee, priceBperA, amtA) {
    // priceBperA: quantos B por 1 A (unidades inteiras); ambos 18 dec
    let [t0, t1, p] = [tA, tB, priceBperA];
    const aIs0 = tA.toLowerCase() < tB.toLowerCase();
    if (!aIs0) { [t0, t1] = [tB, tA]; }
    // price1/price0 em unidades brutas
    const num = aIs0 ? BigInt(Math.round(priceBperA * 1e6)) : 1000000n * 1000000n / BigInt(Math.round(priceBperA * 1e6));
    const den = aIs0 ? 1000000n : 1000000n;
    const sqrtP = sqrt((num * (1n << 192n)) / den);
    await pm.methods.createAndInitializePoolIfNecessary(t0, t1, fee, sqrtP.toString()).send({ from: me, gas: 8000000 });
    const spacing = { 100: 1, 500: 10, 3000: 60, 10000: 200 }[fee];
    const max = Math.floor(887272 / spacing) * spacing;
    for (const t of [t0, t1]) await (new w3.eth.Contract(ERC20.abi, t)).methods.approve(pm.options.address, (10n ** 40n).toString()).send({ from: me });
    const amtB = BigInt(Math.round(Number(amtA) * priceBperA));
    const [a0, a1] = aIs0 ? [amtA, amtB] : [amtB, amtA];
    await pm.methods.mint({ token0: t0, token1: t1, fee, tickLower: -max, tickUpper: max, amount0Desired: a0.toString(), amount1Desired: a1.toString(), amount0Min: 0, amount1Min: 0, recipient: me, deadline: Math.floor(Date.now() / 1000) + 3600 }).send({ from: me, gas: 8000000 });
  }
  await v3pool(A.stk, A.usdc, 500, 100, 20000n * E18);      // 1 STK = 100 USDC, fee 0,05%
  await v3pool(A.stk, A.usdc, 3000, 100, 20000n * E18);     // mesmo preço, fee 0,3% (pior)
  await v3pool(A.weth, A.usdc, 500, 2000, 500n * E18);      // ponte WETH/USDC: 1 ETH = 2000 USDC
  await v3pool(A.stk, A.weth, 3000, 0.05, 20000n * E18);    // 1 STK = 0,05 WETH (= 100 USDC)

  // ---- par V2 mais barato (STK = 90 USDC) ----
  await f2.methods.createPair(A.stk, A.usdc).send({ from: me, gas: 8000000 });
  await approve(STK, v2r.options.address, 10n ** 30n); await approve(USDC, v2r.options.address, 10n ** 30n);
  await v2r.methods.addLiquidity(A.stk, A.usdc, (30000n * E18).toString(), (2700000n * E18).toString(), 0, 0, me, Math.floor(Date.now() / 1000) + 3600).send({ from: me, gas: 8000000 });

  // tokens para o usuário
  await approve(USDC, r02.options.address, 10n ** 30n); await approve(STK, r02.options.address, 10n ** 30n);
  await approve(USDC, v2r.options.address, 10n ** 30n); await approve(STK, v2r.options.address, 10n ** 30n);

  const deadline = () => Math.floor(Date.now() / 1000) + 600;
  const bal = async (t) => BigInt(await t.methods.balanceOf(me).call());
  const ethBal = async () => BigInt(await w3.eth.getBalance(me));
  const cfgQT = { USDC: A.usdc, WETH: A.weth };
  const quoteV3 = async (c, amt) => {
    if (c.kind === 'single') { const r = await quoter.methods.quoteExactInputSingle({ tokenIn: c.rIn, tokenOut: c.rOut, amountIn: amt.toString(), fee: c.fee, sqrtPriceLimitX96: 0 }).call(); return BigInt(r.amountOut ?? r[0]); }
    const r = await quoter.methods.quoteExactInput(c.path, amt.toString()).call(); return BigInt(r.amountOut ?? r[0]);
  };
  async function run(name, p, expectKind) {
    const spec = E.buildTx(abiEnc, Object.assign({ chain: LOCAL, user: me, deadline: deadline() }, p));
    let used = null;
    for (const v of spec.variants) { try { await simulate(me, v); used = v; break; } catch (e) { /* próxima variante */ } }
    ok(!!used, name + ': simulação passa no router oficial (' + (used ? used.tag : 'nenhuma variante') + ')');
    return { spec, used };
  }

  console.log('\n[1] V3 ERC20→ERC20 (USDC→STK), tier 0,05% direto');
  {
    const all = E.candidates({ chain: LOCAL, token: A.stk, quoteTokens: cfgQT, ccyIsNative: false, buy: true, bridgeFee: 500 });
    const c = all.find((x) => x.ver === 'v3' && x.kind === 'single' && x.fee === 500 && x.side === 'USDC');
    const amt = 1000n * E18, out = await quoteV3(c, amt), minOut = out * 99n / 100n;
    const b0 = await bal(STK);
    const { used } = await run('V3 single', { cand: c, amountIn: amt, minOut, inNative: false, outNative: false });
    await send(me, used.to, used.data, used.value);
    const got = (await bal(STK)) - b0;
    ok(got === out, 'recebeu exatamente a cotação do QuoterV2 (' + got + ' == ' + out + ')');
  }

  console.log('\n[2] V3 minOut acima do possível reverte (proteção de slippage)');
  {
    const c = E.candidates({ chain: LOCAL, token: A.stk, quoteTokens: cfgQT, ccyIsNative: false, buy: true, bridgeFee: 500 }).find((x) => x.ver === 'v3' && x.fee === 500 && x.side === 'USDC');
    const amt = 1000n * E18, out = await quoteV3(c, amt);
    const spec = E.buildTx(abiEnc, { chain: LOCAL, user: me, deadline: deadline(), cand: c, amountIn: amt, minOut: out + 1n, inNative: false, outNative: false });
    let reverted = 0; for (const v of spec.variants) { try { await simulate(me, v); } catch (e) { reverted++; } }
    ok(reverted === spec.variants.length, 'todas as variantes revertem com minOut = cotação + 1');
  }

  console.log('\n[3] deadline vencido reverte');
  {
    const c = E.candidates({ chain: LOCAL, token: A.stk, quoteTokens: cfgQT, ccyIsNative: false, buy: true, bridgeFee: 500 }).find((x) => x.ver === 'v3' && x.fee === 500 && x.side === 'USDC');
    const spec = E.buildTx(abiEnc, { chain: LOCAL, user: me, deadline: 1000, cand: c, amountIn: 10n * E18, minOut: 1n, inNative: false, outNative: false });
    let err = null; try { await simulate(me, spec.variants[0]); } catch (e) { err = e; }
    ok(!!err, 'multicall(deadline) com prazo no passado reverte' + (err ? ' (' + String(err.message).slice(0, 60) + ')' : ''));
  }

  console.log('\n[4] V3 moeda nativa → token via ponte (ETH→WETH→USDC→STK), multi-hop com value');
  {
    const c = E.candidates({ chain: LOCAL, token: A.stk, quoteTokens: cfgQT, ccyIsNative: true, buy: true, bridgeFee: 500 }).find((x) => x.ver === 'v3' && x.kind === 'multi' && x.side === 'USDC' && x.fee === 500);
    ok(!!c, 'candidato multi-hop gerado');
    const amt = 1n * E18, out = await quoteV3(c, amt), minOut = out * 99n / 100n;
    const b0 = await bal(STK), e0 = await ethBal();
    const { used } = await run('V3 multi nativo→token', { cand: c, amountIn: amt, minOut, inNative: true, outNative: false });
    await send(me, used.to, used.data, used.value);
    const got = (await bal(STK)) - b0;
    ok(got === out, 'recebeu a cotação do QuoterV2 (' + got + ')');
    ok(e0 - (await ethBal()) >= amt, 'ETH nativo foi debitado');
  }

  console.log('\n[5] V3 token → moeda nativa via ponte (STK→USDC→WETH→ETH), unwrap pelo próprio router');
  {
    const c = E.candidates({ chain: LOCAL, token: A.stk, quoteTokens: cfgQT, ccyIsNative: true, buy: false, bridgeFee: 500 }).find((x) => x.ver === 'v3' && x.kind === 'multi' && x.side === 'USDC' && x.fee === 500);
    const amt = 10n * E18, out = await quoteV3(c, amt), minOut = out * 99n / 100n;
    const e0 = await ethBal(), wb0 = BigInt(await WETH.methods.balanceOf(me).call());
    const { used } = await run('V3 multi token→nativo', { cand: c, amountIn: amt, minOut, inNative: false, outNative: true });
    const rc = await send(me, used.to, used.data, used.value);
    const gasCost = BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice ?? 1);
    const gotEth = (await ethBal()) - e0 + gasCost;
    ok(gotEth === out, 'ETH nativo recebido = cotação (' + gotEth + ')');
    ok(BigInt(await WETH.methods.balanceOf(me).call()) === wb0, 'nenhum WETH ficou preso (no router nem na carteira)');
    ok(BigInt(await WETH.methods.balanceOf(r02.options.address).call()) === 0n, 'router terminou com 0 WETH');
  }

  console.log('\n[6] V3 single com WETH como lado de cotação (ETH→STK direto no pool STK/WETH)');
  {
    const c = E.candidates({ chain: LOCAL, token: A.stk, quoteTokens: cfgQT, ccyIsNative: true, buy: true, bridgeFee: 500 }).find((x) => x.ver === 'v3' && x.kind === 'single' && x.side === 'WETH' && x.fee === 3000);
    const amt = 1n * E18, out = await quoteV3(c, amt), minOut = out * 99n / 100n;
    const b0 = await bal(STK);
    const { used } = await run('V3 single ETH→STK', { cand: c, amountIn: amt, minOut, inNative: true, outNative: false });
    await send(me, used.to, used.data, used.value);
    ok((await bal(STK)) - b0 === out, 'recebeu a cotação do QuoterV2');
  }

  console.log('\n[7] V2 (Router02 oficial): USDC→STK, ETH→STK e STK→ETH');
  {
    const cs = E.candidates({ chain: LOCAL, token: A.stk, quoteTokens: cfgQT, ccyIsNative: false, buy: true, bridgeFee: 500 });
    const c = cs.find((x) => x.ver === 'v2' && x.side === 'USDC');
    const pair = await f2.methods.getPair(A.stk, A.usdc).call();
    const P = new w3.eth.Contract(U('v2-core/build/UniswapV2Pair.json').abi, pair);
    const rs = await P.methods.getReserves().call(), t0 = await P.methods.token0().call();
    const [rUsdc, rStk] = t0.toLowerCase() === A.usdc.toLowerCase() ? [bi(rs[0]), bi(rs[1])] : [bi(rs[1]), bi(rs[0])];
    const amt = 900n * E18, calc = E.v2PathOut(amt, [{ rIn: rUsdc, rOut: rStk }], E.CHAINS[LOCAL].v2.feeNum, E.CHAINS[LOCAL].v2.feeDen);
    const onchain = BigInt((await v2r.methods.getAmountsOut(amt.toString(), [A.usdc, A.stk]).call())[1]);
    ok(calc === onchain, 'v2PathOut == getAmountsOut do router (' + calc + ')');
    const b0 = await bal(STK);
    const { used } = await run('V2 USDC→STK', { cand: c, amountIn: amt, minOut: calc * 99n / 100n, inNative: false, outNative: false });
    ok(used.to.toLowerCase() === v2r.options.address.toLowerCase(), 'chama o Router02 oficial direto');
    await send(me, used.to, used.data, used.value);
    ok((await bal(STK)) - b0 === calc, 'recebeu exatamente o valor calculado localmente');
  }
  {
    // V2 com nativo: precisa de par STK/WETH
    await f2.methods.createPair(A.stk, A.weth).send({ from: me, gas: 8000000 });
    await v2r.methods.addLiquidityETH(A.stk, (10000n * E18).toString(), 0, 0, me, Math.floor(Date.now() / 1000) + 3600).send({ from: me, value: (500n * E18).toString(), gas: 8000000 });
    const cE = E.candidates({ chain: LOCAL, token: A.stk, quoteTokens: cfgQT, ccyIsNative: true, buy: true, bridgeFee: 500 }).find((x) => x.ver === 'v2' && x.side === 'WETH');
    const amt = 2n * E18; const onchain = BigInt((await v2r.methods.getAmountsOut(amt.toString(), [A.weth, A.stk]).call())[1]);
    const b0 = await bal(STK);
    const { used } = await run('V2 ETH→STK', { cand: cE, amountIn: amt, minOut: onchain * 99n / 100n, inNative: true, outNative: false });
    await send(me, used.to, used.data, used.value);
    ok((await bal(STK)) - b0 === onchain, 'V2 ETH→STK recebeu o esperado');
    const cS = E.candidates({ chain: LOCAL, token: A.stk, quoteTokens: cfgQT, ccyIsNative: true, buy: false, bridgeFee: 500 }).find((x) => x.ver === 'v2' && x.side === 'WETH');
    const amt2 = 100n * E18; const on2 = BigInt((await v2r.methods.getAmountsOut(amt2.toString(), [A.stk, A.weth]).call())[1]);
    const e0 = await ethBal();
    const r2 = await run('V2 STK→ETH', { cand: cS, amountIn: amt2, minOut: on2 * 99n / 100n, inNative: false, outNative: true });
    const rc = await send(me, r2.used.to, r2.used.data, r2.used.value);
    const gas = BigInt(rc.gasUsed) * BigInt(rc.effectiveGasPrice ?? 1);
    ok((await ethBal()) - e0 + gas === on2, 'V2 STK→ETH entregou ETH nativo = esperado');
  }

  console.log('\n[8] melhor preço: V2 (90 USDC/STK) bate os pools V3 (100 USDC/STK) na compra com USDC');
  {
    const cs = E.candidates({ chain: LOCAL, token: A.stk, quoteTokens: cfgQT, ccyIsNative: false, buy: true, bridgeFee: 500 });
    const amt = 500n * E18, res = [];
    for (const c of cs) {
      try {
        let out;
        if (c.ver === 'v3') out = await quoteV3(c, amt);
        else if (c.v2path.length === 2) out = BigInt((await v2r.methods.getAmountsOut(amt.toString(), c.v2path).call())[1]);
        else continue;
        res.push({ cand: c, out });
      } catch (e) { /* rota sem pool */ }
    }
    const { best, ranked } = E.pickBest(res);
    ok(best && best.cand.ver === 'v2', 'melhor rota escolhida = V2 (' + (best && best.cand.label) + ')');
    const v3a = ranked.find((r) => r.cand.ver === 'v3' && r.cand.fee === 500), v3b = ranked.find((r) => r.cand.ver === 'v3' && r.cand.fee === 3000 && r.cand.side === 'USDC');
    ok(v3a && v3b && v3a.out > v3b.out, 'entre os V3, o tier 0,05% rende mais que o de 0,3%');
  }

  console.log('\n[9] approve exato: encoder gera approve(spender, valor) sem infinito');
  {
    const t = E.buildApprove(abiEnc, A.usdc, r02.options.address, 123n);
    await send(me, t.to, t.data, 0);
    ok(BigInt(await USDC.methods.allowance(me, r02.options.address).call()) === 123n, 'allowance = 123 exato');
  }

  console.log('\n' + pass + ' PASS · ' + fail + ' FAIL');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('ERRO NO TESTE:', e && e.stack || e); process.exit(2); });
