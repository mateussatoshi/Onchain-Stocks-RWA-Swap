/* Busca do topo: ao focar, lista "Em alta" (logo, ticker, nome, preço, variação); ao digitar, filtra os ativos */
(function(){
  var inp=document.getElementById('searchInput');if(!inp)return;
  var wrap=inp.closest('.searchWrap');if(!wrap)return;
  var box=document.createElement('div');box.className='sd';box.id='searchDrop';box.hidden=true;box.setAttribute('role','listbox');wrap.appendChild(box);
  var KEY='onshare.px24',H=36e5,hist={},act=-1,items=[],isOpen=false;
  try{hist=JSON.parse(localStorage.getItem(KEY)||'{}')||{}}catch(e){hist={}}
  function assets(){try{return window.__stAssets?(window.__stAssets()||[]):[]}catch(e){return[]}}
  function pxOf(a){try{return window.__stPxUsd?(window.__stPxUsd(a)||0):0}catch(e){return 0}}
  function depthOf(a){try{return window.__stDepth?(window.__stDepth(a)||0):0}catch(e){return 0}}
  /* histórico local de preços (a variação 24h só existe depois que o site acumulou pelo menos ~1h de dados neste navegador) */
  function snap(){var now=Date.now(),n=0;assets().forEach(function(a){if(!a||!a.address||n>250)return;var p=pxOf(a);if(!(p>0))return;n++;var k=a.address.toLowerCase(),h=hist[k]||(hist[k]=[]),l=h[h.length-1];if(!l||now-l[0]>=H/2)h.push([now,+p.toPrecision(6)]);while(h.length&&now-h[0][0]>60*H)h.shift()});try{localStorage.setItem(KEY,JSON.stringify(hist))}catch(e){}}
  function change(a,p){var h=hist[String(a.address).toLowerCase()];if(!h||!h.length||!(p>0))return null;var now=Date.now(),best=null,bd=1e18;h.forEach(function(x){var age=now-x[0];if(age<H)return;var d=Math.abs(age-24*H);if(d<bd){bd=d;best=x}});if(!best||!(best[1]>0))return null;return(p/best[1]-1)*100}
  function money(v){return'$'+(v>=1?v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}):v.toPrecision(3))}
  function norm(s){return String(s||'').toLowerCase()}
  function list(q){
    var seen={},all=[];
    assets().forEach(function(a){if(!a||!a.address)return;var p=pxOf(a);var key=norm(a.symbol);if(seen[key])return;seen[key]=1;all.push({a:a,p:p,d:depthOf(a)})});
    q=norm(q).trim();
    if(!q){return all.filter(function(x){return x.p>0}).sort(function(x,y){return y.d-x.d||y.p-x.p}).slice(0,6)}
    return all.filter(function(x){return norm(x.a.symbol).indexOf(q)>=0||norm(x.a.name).indexOf(q)>=0}).sort(function(x,y){var xs=norm(x.a.symbol).indexOf(q)===0?0:1,ys=norm(y.a.symbol).indexOf(q)===0?0:1;return xs-ys||(y.p>0)-(x.p>0)||y.d-x.d}).slice(0,8)
  }
  function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e}
  function render(){
    var q=inp.value;items=list(q);act=-1;box.textContent='';
    var h=el('div','sd-h');var ic=el('i','fa-solid '+(q.trim()?'fa-magnifying-glass':'fa-arrow-trend-up'));h.appendChild(ic);h.appendChild(document.createTextNode(q.trim()?'Resultados':(I18N.t("js.trending"))));box.appendChild(h);
    if(!items.length){box.appendChild(el('div','sd-empty',q.trim()?(I18N.t("js.no_assets_found")):(I18N.t("js.loading_asset_prices"))));return}
    items.forEach(function(x,i){
      var a=x.a,r=el('button','sd-row');r.type='button';r.setAttribute('role','option');r.dataset.i=i;
      var lg;if(a.logoUrl){lg=document.createElement('img');lg.className='sd-logo';lg.alt='';lg.src=a.logoUrl;lg.onerror=function(){var f=el('span','sd-logo',(a.symbol||'?').charAt(0));if(lg.parentNode)lg.parentNode.replaceChild(f,lg)}}else lg=el('span','sd-logo',(a.symbol||'?').charAt(0));
      var mid=el('span','sd-mid');mid.appendChild(el('span','sd-sym',a.symbol||'?'));mid.appendChild(el('span','sd-name',a.name||''));
      var end=el('span','sd-end');end.appendChild(el('span','sd-px',x.p>0?money(x.p):'—'));
      var c=x.p>0?change(a,x.p):null,ce=el('span','sd-ch');
      if(c==null){ce.textContent='—';ce.title=(I18N.t("js.24h_change_shows_up_after"))}
      else{ce.className='sd-ch '+(c>=0?'up':'dn');ce.textContent=(c>=0?'▲ ':'▼ ')+Math.abs(c).toFixed(2)+'%';ce.title=(I18N.t("js.pool_price_change_over_the"))}
      end.appendChild(ce);r.appendChild(lg);r.appendChild(mid);r.appendChild(end);
      r.onmouseenter=function(){mark(i)};r.onclick=function(){pick(i)};box.appendChild(r)
    })
  }
  function mark(i){act=i;[].forEach.call(box.querySelectorAll('.sd-row'),function(r,k){r.classList.toggle('on',k===i)})}
  function open(){if(isOpen)return;isOpen=true;box.hidden=false;snap();render()}
  function close(){isOpen=false;box.hidden=true;act=-1}
  function pick(i){var x=items[i];if(!x)return;close();inp.value='';inp.dispatchEvent(new Event('input'));inp.blur();if(window.__stOpen)window.__stOpen(x.a.address)}
  inp.addEventListener('focus',open);inp.addEventListener('click',open);
  inp.addEventListener('input',function(){if(isOpen)render()});
  inp.addEventListener('keydown',function(e){
    if(e.key==='Escape'){close();return}
    if(!isOpen)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();if(!items.length)return;var n=act+(e.key==='ArrowDown'?1:-1);mark((n+items.length)%items.length);var r=box.querySelectorAll('.sd-row')[act];if(r&&r.scrollIntoView)r.scrollIntoView({block:'nearest'})}
    else if(e.key==='Enter'&&act>=0){e.preventDefault();e.stopImmediatePropagation();pick(act)}
  },true);
  document.addEventListener('pointerdown',function(e){if(isOpen&&!wrap.contains(e.target))close()});
  /* enquanto aberto e sem seleção, atualiza os preços que chegam depois */
  setInterval(function(){if(isOpen&&act<0&&document.activeElement===inp&&!box.matches(':hover'))render()},4000);
  setTimeout(snap,20000);setInterval(snap,5*60*1000);
})();
