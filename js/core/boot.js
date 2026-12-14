  /* Aplica o tema salvo ANTES do primeiro paint (evita o "flash" claro).
     Padrão = escuro; só vira claro se o usuário escolheu isso antes. */
  (function () {
    var t = 'dark';
    try { var v = localStorage.getItem('arc.theme'); if (v === 'light' || v === 'dark') t = v; } catch (e) {}
    document.documentElement.setAttribute('data-theme', t);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', t === 'light' ? '#f5f5f4' : '#0a0a0a');
  })();

(function(){var g=document.getElementById.bind(document),d={};document.getElementById=function(i){return g(i)||d[i]||(d[i]=document.createElement("div"))}})();
