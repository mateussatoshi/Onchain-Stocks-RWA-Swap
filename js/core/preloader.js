  (function () {
    var MIN_MS = 500;
    var start = Date.now();
    function hide() {
      var el = document.getElementById('preloader');
      if (!el) return;
      var elapsed = Date.now() - start;
      var wait = Math.max(0, MIN_MS - elapsed);
      setTimeout(function () {
        el.classList.add('pl-hidden');
        setTimeout(function () { el.remove(); }, 500);
      }, wait);
    }
    if (document.readyState === 'complete') hide();
    else window.addEventListener('load', hide);
    setTimeout(hide, 6000);
  })();
