/* Hero carousel (mock): autoplay, setas, bolinhas, arrastar e teclado */
(function(){
  var root=document.getElementById('hc');if(!root)return;
  var track=document.getElementById('hcTrack'),dotsBox=document.getElementById('hcDots');
  var slides=[].slice.call(track.children),n=slides.length,cur=0,timer=null,T=6000;
  root.style.setProperty('--hc-t',T+'ms');
  slides.forEach(function(_,i){var b=document.createElement('button');b.type='button';b.className='hc-dot';b.setAttribute('aria-label','Slide '+(i+1));b.onclick=function(){go(i,true)};dotsBox.appendChild(b)});
  var dots=[].slice.call(dotsBox.children);
  function go(i,user){
    cur=(i+n)%n;track.style.transform='translateX('+(-100*cur)+'%)';
    dots.forEach(function(d,k){d.classList.remove('on');if(k===cur){void d.offsetWidth;d.classList.add('on')}});
    slides.forEach(function(s,k){s.setAttribute('aria-hidden',k===cur?'false':'true')});
    play();
  }
  function play(){clearTimeout(timer);if(root.classList.contains('paused')||root.classList.contains('hc-off')||document.hidden)return;timer=setTimeout(function(){go(cur+1)},T)}
  function pause(){root.classList.add('paused');clearTimeout(timer)}
  function resume(){root.classList.remove('paused');go(cur)}
  root.querySelector('.hc-nav.prev').onclick=function(){go(cur-1,true)};
  root.querySelector('.hc-nav.next').onclick=function(){go(cur+1,true)};
  root.addEventListener('mouseenter',pause);root.addEventListener('mouseleave',resume);
  document.addEventListener('visibilitychange',function(){document.hidden?clearTimeout(timer):play()});
  root.setAttribute('tabindex','0');
  root.addEventListener('keydown',function(e){if(e.key==='ArrowLeft')go(cur-1,true);else if(e.key==='ArrowRight')go(cur+1,true)});
  /* arrastar / swipe */
  var x0=null,dx=0;
  track.addEventListener('pointerdown',function(e){if(e.target.closest('button'))return;x0=e.clientX;dx=0;track.style.transition='none'});
  window.addEventListener('pointermove',function(e){if(x0===null)return;dx=e.clientX-x0;track.style.transform='translateX(calc('+(-100*cur)+'% + '+dx+'px)'+')'});
  window.addEventListener('pointerup',function(){if(x0===null)return;track.style.transition='';var w=root.offsetWidth;x0=null;if(Math.abs(dx)>w*0.15)go(cur+(dx<0?1:-1),true);else go(cur)});
  /* CTAs */
  slides.forEach(function(s){var b=s.querySelector('.hc-btn');if(!b)return;b.onclick=function(){
    if(s.dataset.cta==='mercado'){var t=document.querySelector('.navtab[data-view="mercado"]');if(t)t.click()}
    else{var l=document.getElementById('stx');if(l)l.scrollIntoView({behavior:'smooth',block:'start'})}}});
  /* o carousel só aparece na lista de Stock assets; ao abrir um ativo (detalhe) ele some */
  var stx=document.getElementById('stx');
  function sync(){var inDetail=!!(stx&&stx.querySelector('.stx-bc'));
    if(inDetail){root.classList.add('hc-off');clearTimeout(timer)}
    else if(root.classList.contains('hc-off')){root.classList.remove('hc-off');go(cur)}}
  if(stx){new MutationObserver(sync).observe(stx,{childList:true});sync()}
  go(0);
})();
