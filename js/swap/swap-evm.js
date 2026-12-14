/* =====================================================================
   swap-evm.js — execução de swap nas redes EVM (BNB Chain, Ethereum, Base, Arbitrum)

   REGRA DO PROJETO: nenhum contrato criado pelo Onshare. A carteira do usuário chama DIRETO o
   router oficial do protocolo (Uniswap / PancakeSwap). Sem taxa do app.

   Este arquivo é só lógica pura (sem DOM, sem rede): endereços oficiais, encoders de calldata,
   matemática de pool V2 e escolha do melhor preço. O swap-bnb.js faz a ponte com a UI e o RPC.
   Roda no navegador (window.OnshareEvm) e no Node (module.exports), para os testes offline.

   Endereços: TODOS vieram da documentação oficial (fontes abaixo, conferidas em 2026-12-11).
   Conferir de novo no explorer (contrato verificado + nome + rede) antes de gravar o vídeo.
   ===================================================================== */
(function (g) {
  'use strict';

  const ZERO = '0x0000000000000000000000000000000000000000';

  /* ---------------- endereços oficiais ---------------- */
  const CHAINS = {
    bnb: {
      id: 56, wrapKey: 'WBNB', stableKey: 'USDT',
      v3: {
        name: 'PancakeSwap V3', router: '0x13f4EA83D0bd40E75C8222255bc855a974568Dd4', // Smart Router (V3+V2+Stable)
        fees: [100, 500, 2500, 10000], // Pancake tem o tier 0,25%, não tem 0,30%
        src: 'https://developer.pancakeswap.finance/contracts/v3/addresses (Smart Router: BSC, ETH, Robinhood)'
      },
      v2: {
        name: 'PancakeSwap V2', router: '0x10ED43C718714eb63d5aA57B78B54704E256024E', factory: '0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73',
        feeNum: 9975n, feeDen: 10000n, // taxa de 0,25%
        src: 'https://developer.pancakeswap.finance/contracts/v2/addresses'
      }
    },
    ethereum: {
      id: 1, wrapKey: 'WETH', stableKey: 'USDC',
      v3: {
        name: 'Uniswap V3', router: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', // SwapRouter02
        fees: [100, 500, 3000, 10000],
        src: 'https://docs.uniswap.org/contracts/v3/reference/deployments (Mainnet, Arbitrum, Optimism, Polygon)'
      },
      v2: {
        name: 'Uniswap V2', router: '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D', factory: '0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f',
        feeNum: 997n, feeDen: 1000n,
        src: 'https://docs.uniswap.org/contracts/v2/reference/smart-contracts/v2-deployments'
      }
    },
    base: {
      id: 8453, wrapKey: 'WETH', stableKey: 'USDC',
      v3: {
        name: 'Uniswap V3', router: '0x2626664c2603336E57B271c5C0b26F421741e481', // SwapRouter02 (Base)
        fees: [100, 500, 3000, 10000],
        src: 'https://docs.uniswap.org/contracts/v3/reference/deployments/base-deployments e https://docs.base.org/chain/contracts'
      },
      v2: {
        name: 'Uniswap V2', router: '0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24', factory: '0x8909Dc15e40173Ff4699343b6eB8132c65e18eC6',
        feeNum: 997n, feeDen: 1000n,
        src: 'https://docs.uniswap.org/contracts/v2/reference/smart-contracts/v2-deployments'
      }
    },
    robinhood: {
      id: 4663, wrapKey: 'WETH', stableKey: 'USDG',
      v3: {
        name: 'Uniswap V3', router: '0xCaf681a66D020601342297493863E78C959E5cb2', // SwapRouter02 (Robinhood Chain)
        fees: [100, 500, 3000, 10000],
        src: 'https://developers.uniswap.org/docs/protocols/v3/deployments/v3-robinhood-chain-deployments (conferido em 2026-12-12)'
      }
      // sem v2: o endereço do V2 Router da Robinhood Chain ainda não foi conferido em fonte oficial
    },
    arbitrum: {
      id: 42161, wrapKey: 'WETH', stableKey: 'USDC',
      v3: {
        name: 'Uniswap V3', router: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',
        fees: [100, 500, 3000, 10000],
        src: 'https://developers.uniswap.org/contracts/v3/reference/deployments/arbitrum-deployments'
      },
      v2: {
        name: 'Uniswap V2', router: '0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24', factory: '0xf1D7CC64Fb4452F05c498126312eBE29f30Fbcf9',
        feeNum: 997n, feeDen: 1000n,
        src: 'https://docs.uniswap.org/contracts/v2/reference/smart-contracts/v2-deployments'
      }
    }
  };

  /* ---------------- ABIs mínimas (somente o que o app chama) ---------------- */
  const T_SINGLE = { name: 'params', type: 'tuple', components: [
    { name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' }, { name: 'fee', type: 'uint24' },
    { name: 'recipient', type: 'address' }, { name: 'amountIn', type: 'uint256' },
    { name: 'amountOutMinimum', type: 'uint256' }, { name: 'sqrtPriceLimitX96', type: 'uint160' }] };
  const T_MULTI = { name: 'params', type: 'tuple', components: [
    { name: 'path', type: 'bytes' }, { name: 'recipient', type: 'address' },
    { name: 'amountIn', type: 'uint256' }, { name: 'amountOutMinimum', type: 'uint256' }] };
  const fn = (name, inputs, mut) => ({ name, type: 'function', stateMutability: mut || 'nonpayable', inputs, outputs: [] });
  const ABI = {
    // V3: formato do SwapRouter02 / Pancake Smart Router (a struct NÃO tem o campo deadline)
    exactInputSingle: fn('exactInputSingle', [T_SINGLE], 'payable'),
    exactInput: fn('exactInput', [T_MULTI], 'payable'),
    unwrapWETH9: fn('unwrapWETH9', [{ name: 'amountMinimum', type: 'uint256' }, { name: 'recipient', type: 'address' }], 'payable'),
    multicallDl: fn('multicall', [{ name: 'deadline', type: 'uint256' }, { name: 'data', type: 'bytes[]' }], 'payable'),
    multicall: fn('multicall', [{ name: 'data', type: 'bytes[]' }], 'payable'),
    // V2 Router02 (Uniswap e Pancake)
    v2TokensForTokens: fn('swapExactTokensForTokens', [{ name: 'amountIn', type: 'uint256' }, { name: 'amountOutMin', type: 'uint256' }, { name: 'path', type: 'address[]' }, { name: 'to', type: 'address' }, { name: 'deadline', type: 'uint256' }]),
    v2EthForTokens: fn('swapExactETHForTokens', [{ name: 'amountOutMin', type: 'uint256' }, { name: 'path', type: 'address[]' }, { name: 'to', type: 'address' }, { name: 'deadline', type: 'uint256' }], 'payable'),
    v2TokensForEth: fn('swapExactTokensForETH', [{ name: 'amountIn', type: 'uint256' }, { name: 'amountOutMin', type: 'uint256' }, { name: 'path', type: 'address[]' }, { name: 'to', type: 'address' }, { name: 'deadline', type: 'uint256' }]),
    approve: fn('approve', [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }])
  };
  const READ_ABI = {
    factoryV3: [{ inputs: [{ name: 'a', type: 'address' }, { name: 'b', type: 'address' }, { name: 'fee', type: 'uint24' }], name: 'getPool', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' }],
    factoryV2: [{ inputs: [{ name: 'a', type: 'address' }, { name: 'b', type: 'address' }], name: 'getPair', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' }],
    pairV2: [
      { inputs: [], name: 'getReserves', outputs: [{ name: 'r0', type: 'uint112' }, { name: 'r1', type: 'uint112' }, { name: 't', type: 'uint32' }], stateMutability: 'view', type: 'function' },
      { inputs: [], name: 'token0', outputs: [{ name: '', type: 'address' }], stateMutability: 'view', type: 'function' }
    ],
    erc20: [
      { inputs: [{ name: 'o', type: 'address' }, { name: 's', type: 'address' }], name: 'allowance', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' },
      { inputs: [{ name: 'a', type: 'address' }], name: 'balanceOf', outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view', type: 'function' }
    ]
  };

  /* ---------------- util ---------------- */
  const lc = (a) => String(a).toLowerCase();
  const same = (a, b) => lc(a) === lc(b);
  const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ''));
  function encPath(addrs, fees) { // formato do V3: token(20) fee(3) token(20) ...
    if (addrs.length !== fees.length + 1) throw new Error('path inválido');
    let p = '0x';
    addrs.forEach((a, i) => { p += lc(a).replace('0x', ''); if (i < fees.length) p += Number(fees[i]).toString(16).padStart(6, '0'); });
    return p;
  }
  function feeLabel(fee) { return (fee / 10000).toString().replace(/\.?0+$/, '') + '%'; }

  /* ---------------- matemática V2 (constant product, igual ao getAmountOut do router) ---------------- */
  function v2Out(amountIn, reserveIn, reserveOut, feeNum, feeDen) {
    amountIn = BigInt(amountIn); reserveIn = BigInt(reserveIn); reserveOut = BigInt(reserveOut);
    if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n;
    const inFee = amountIn * feeNum;
    return (inFee * reserveOut) / (reserveIn * feeDen + inFee);
  }
  /* hops: [{rIn, rOut}] na ordem do caminho */
  function v2PathOut(amountIn, hops, feeNum, feeDen) {
    let a = BigInt(amountIn);
    for (const h of hops) { a = v2Out(a, h.rIn, h.rOut, feeNum, feeDen); if (a <= 0n) return 0n; }
    return a;
  }

  /* ---------------- candidatos de rota ----------------
     Entrada: tudo que o chamador já sabe. Saída: lista de rotas possíveis (V3 por tier de fee, V3 via ponte,
     V2 direto, V2 via o outro token de cotação). O chamador cota só as que existem de fato on-chain. */
  function candidates(o) {
    // o: { chain, token, quoteTokens:{KEY:addr}, ccyIsNative, buy, bridgeFee (fee do pool WRAP/STABLE no V3) }
    const C = CHAINS[o.chain]; if (!C) return [];
    const QT = o.quoteTokens || {};
    const wrap = QT[C.wrapKey], stable = QT[C.stableKey];
    if (!wrap || !stable) return [];
    const real = o.ccyIsNative ? wrap : stable;           // ativo que de fato entra/sai dos pools
    const out = [];
    const sides = [C.stableKey, C.wrapKey].filter((k) => QT[k]);
    sides.forEach((sk) => {
      const qa = QT[sk];
      const direct = same(qa, real);
      // ---- V3 ----
      (C.v3.fees || []).forEach((fee) => {
        if (direct) {
          out.push({ ver: 'v3', kind: 'single', side: sk, fee, via: null, rIn: o.buy ? real : o.token, rOut: o.buy ? o.token : real, label: C.v3.name + ' ' + feeLabel(fee) });
        } else if (o.bridgeFee) {
          const addrs = o.buy ? [real, qa, o.token] : [o.token, qa, real];
          const fees = o.buy ? [o.bridgeFee, fee] : [fee, o.bridgeFee];
          out.push({ ver: 'v3', kind: 'multi', side: sk, fee, via: sk, rIn: addrs[0], rOut: addrs[2], path: encPath(addrs, fees), label: C.v3.name + ' ' + feeLabel(fee) + ' via ' + sk });
        }
      });
      // ---- V2 ----
      if (C.v2) {
        const path = direct ? (o.buy ? [real, o.token] : [o.token, real]) : (o.buy ? [real, qa, o.token] : [o.token, qa, real]);
        out.push({ ver: 'v2', kind: 'v2', side: sk, fee: null, via: direct ? null : sk, rIn: path[0], rOut: path[path.length - 1], v2path: path, label: C.v2.name + (direct ? '' : ' via ' + sk) });
      }
    });
    return out;
  }

  /* escolhe a melhor cotação (maior saída). results: [{cand, out(BigInt)}] */
  function pickBest(results) {
    const ok = (results || []).filter((r) => r && typeof r.out === 'bigint' && r.out > 0n);
    ok.sort((a, b) => (a.out > b.out ? -1 : a.out < b.out ? 1 : 0));
    return { best: ok[0] || null, ranked: ok };
  }

  /* ---------------- calldata ---------------- */
  /* abi: objeto com encodeFunctionCall(json, params) — web3.eth.abi (v1 e v4) */
  function mustAbi(abi) { if (!abi || typeof abi.encodeFunctionCall !== 'function') throw new Error('encoder ABI indisponível'); return abi; }
  const S = (x) => BigInt(x).toString();

  /* Devolve variantes de transação em ordem de preferência; o chamador simula (eth_call) e usa a 1ª que passar.
     p: { chain, cand, user, amountIn, minOut, deadline, inNative, outNative } */
  function buildTx(abi, p) {
    mustAbi(abi);
    const C = CHAINS[p.chain]; if (!C) throw new Error('rede sem router configurado: ' + p.chain);
    if (!isAddr(p.user)) throw new Error('carteira inválida');
    const amountIn = BigInt(p.amountIn), minOut = BigInt(p.minOut);
    if (amountIn <= 0n) throw new Error('valor zero');
    if (minOut <= 0n) throw new Error('minOut zero: o router rejeita');
    const dl = S(p.deadline);
    const c = p.cand;
    const value = p.inNative ? S(amountIn) : '0';

    if (c.ver === 'v2') {
      const V2 = C.v2; const path = c.v2path.slice();
      if (p.inNative && !same(path[0], c.v2path[0])) throw new Error('caminho V2 inconsistente');
      let data;
      if (p.inNative) data = abi.encodeFunctionCall(ABI.v2EthForTokens, [S(minOut), path, p.user, dl]);
      else if (p.outNative) data = abi.encodeFunctionCall(ABI.v2TokensForEth, [S(amountIn), S(minOut), path, p.user, dl]);
      else data = abi.encodeFunctionCall(ABI.v2TokensForTokens, [S(amountIn), S(minOut), path, p.user, dl]);
      return { router: V2.router, spender: V2.router, variants: [{ to: V2.router, data, value, tag: 'v2' }] };
    }

    // ---- V3 (SwapRouter02 / Pancake Smart Router) ----
    const V3 = C.v3;
    // saída em moeda nativa: o pool paga o WETH/WBNB ao próprio router, que desembrulha e envia ao usuário
    const recipient = p.outNative ? V3.router : p.user;
    let inner;
    if (c.kind === 'single') {
      inner = abi.encodeFunctionCall(ABI.exactInputSingle, [[c.rIn, c.rOut, String(c.fee), recipient, S(amountIn), S(minOut), '0']]);
    } else {
      inner = abi.encodeFunctionCall(ABI.exactInput, [[c.path, recipient, S(amountIn), S(minOut)]]);
    }
    const calls = [inner];
    if (p.outNative) calls.push(abi.encodeFunctionCall(ABI.unwrapWETH9, [S(minOut), p.user]));
    const variants = [
      { to: V3.router, data: abi.encodeFunctionCall(ABI.multicallDl, [dl, calls]), value, tag: 'multicall+deadline' },
      { to: V3.router, data: abi.encodeFunctionCall(ABI.multicall, [calls]), value, tag: 'multicall' }
    ];
    return { router: V3.router, spender: V3.router, variants };
  }

  /* approve: encoder separado (valor exato, nunca infinito) */
  function buildApprove(abi, token, spender, amount) {
    mustAbi(abi);
    return { to: token, data: abi.encodeFunctionCall(ABI.approve, [spender, S(amount)]), value: '0' };
  }

  const api = { ZERO, CHAINS, ABI, READ_ABI, encPath, feeLabel, v2Out, v2PathOut, candidates, pickBest, buildTx, buildApprove, same, isAddr };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  g.OnshareEvm = api;
})(typeof window !== 'undefined' ? window : globalThis);
