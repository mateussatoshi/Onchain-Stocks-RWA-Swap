  /* Fallback de CDN: se o unpkg estiver fora do ar/bloqueado (rede corporativa,
     DNS, bloqueador), tenta o jsDelivr — MESMA versão (4.0.1) — antes de o
     resto da página rodar. document.write é intencional: carrega de forma
     síncrona, garantindo que `Web3` exista quando o script principal executar. */
  if (typeof Web3 === 'undefined') {
    document.write('<script src="https://cdn.jsdelivr.net/npm/web3@4.16.0/dist/web3.min.js"><\/script>'); /* fallback */
  }
