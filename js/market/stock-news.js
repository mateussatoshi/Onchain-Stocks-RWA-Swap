/* ===== Notícias do ativo (detalhe) =====
   Configure window.NEWS_ENDPOINT com a URL do seu proxy (veja news-worker.js),
   ex.: window.NEWS_ENDPOINT = 'https://news.seudominio.workers.dev';
   O proxy deve responder GET ?symbol=NVDA com o JSON da Marketaux ({data:[...]}).
   Sem endpoint, mostra layout ilustrativo com manchetes fictícias. */
/* >>> COLE AQUI o endereço do seu Worker da Cloudflare, entre as aspas: <<< */
window.NEWS_ENDPOINT = 'https://onshare-news.blackblock458.workers.dev';
(function(){
const TTL=6*3600e3,LS='nws.v1.',esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const safe=u=>/^https?:\/\//i.test(u||'')?u:'';
const ago=d=>{const t=Date.parse(d);if(!t)return'';const m=Math.max(1,Math.round((Date.now()-t)/6e4));return m<60?m+(" "+I18N.t("js.min_ago")):m<1440?Math.round(m/60)+(I18N.t("js.h_ago")):Math.round(m/1440)+(I18N.t("js.d_ago"))};
const demo=(sym,name)=>[{title:name+(" "+I18N.t("js.expands_its_infrastructure_strategy")),description:(I18N.t("js.the_company_keeps_developing_its")),source:'Exemplo',published_at:Date.now()-2*3600e3,cat:(I18N.t("js.financial_news"))},{title:(I18N.t("js.markets_react_to_new_economic")),description:(I18N.t("js.investors_follow_economic_indicators_and")),source:'Exemplo',published_at:Date.now()-4*3600e3,cat:'Mercados'}];
async function load(sym,name){
  const ep=window.NEWS_ENDPOINT;if(!ep)return{demo:true,items:demo(sym,name)};
  try{const c=JSON.parse(localStorage.getItem(LS+sym)||'null');if(c&&Date.now()-c.t<TTL)return{items:c.i}}catch(e){}
  const r=await fetch(ep+(ep.includes('?')?'&':'?')+'symbol='+encodeURIComponent(sym));if(!r.ok)throw new Error(r.status);
  const j=await r.json(),items=(j.data||[]).slice(0,3).map(n=>({title:n.title,description:n.description||n.snippet,url:n.url,image:n.image_url,source:n.source,published_at:n.published_at,cat:(n.entities&&n.entities[0]&&n.entities[0].industry)||'Mercados'}));
  try{localStorage.setItem(LS+sym,JSON.stringify({t:Date.now(),i:items}))}catch(e){}
  return{items};
}
window.__nwsFb=function(sym){return '<div class="nws-fb"><span>📰</span><b>'+esc(sym)+'</b></div>'};
function row(n,sym){
  const u=safe(n.url),img=safe(n.image),sy=String(sym||'').replace(/[^A-Za-z0-9.\-]/g,'');
  const inner=`<div class="nws-img">${img?`<img src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.innerHTML=window.__nwsFb('${sy}')" onload="if(this.naturalWidth<40)this.onerror()">`:window.__nwsFb(sy)}</div><div class="nws-b"><h4 class="nws-t">${esc(n.title)}</h4><div class="nws-m">${esc(n.cat||'Mercados')} · ${esc(n.source||'')} · ${ago(n.published_at)}</div><p class="nws-d">${esc(n.description||'')}</p><div class="nws-s">${I18N.t("js.source_2")} <b>${esc(n.source||'—')}</b>${u?(" "+I18N.t("js.read_original_article")):''}</div></div>`;
  return u?`<a class="nws-it" href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${inner}</a>`:`<div class="nws-it">${inner}</div>`;
}
async function fill(card,sym,name){
  const box=card.querySelector('.nws-list');
  try{const r=await load(sym,name);
    box.innerHTML=r.items.length?r.items.map(n=>row(n,sym)).join(''):("<div class=\"nws-empty\">"+I18N.t("js.no_recent_news_for")+" ")+esc(sym)+'.</div>';
    if(r.demo)card.insertAdjacentHTML('beforeend',("<div class=\"nws-note\">"+I18N.t("js.illustrative_layout_with_fictional_headlines")+"</div>"));
  }catch(e){box.innerHTML=("<div class=\"nws-empty\">"+I18N.t("js.couldn_t_load_the_news")+"</div>")}
}
function inject(){
  const main=document.querySelector('#stx .stx-main');if(!main||main.querySelector('#stxNews'))return;
  const hero=document.querySelector('#stx .stx-hero'),sym=(hero&&hero.querySelector('.pfx-badge')||{}).textContent,name=(hero&&hero.querySelector('h2')||{}).textContent||sym;
  if(!sym)return;
  const c=document.createElement('div');c.className='pfx-card';c.id='stxNews';
  c.innerHTML=("<div class=\"pfx-head\">"+"<span class=\"pfx-ico\" style=\"--a:var(--warn)\">"+"<i class=\"fa-regular fa-newspaper\">"+"</i>"+"</span>"+"<div class=\"grow\">"+"<h3>"+I18N.t("js.latest_news")+" ")+esc(sym)+("</h3>"+"<p>"+I18N.t("js.headlines_and_link_to_the")+"</p>"+"</div>"+"</div>"+"<div class=\"nws-list\">"+"<div class=\"nws-empty\">"+I18N.t("js.loading_news")+"</div>"+"</div>");
  main.appendChild(c);fill(c,sym.trim(),name.trim());
}
const st=document.getElementById('stx');if(st)new MutationObserver(inject).observe(st,{childList:true,subtree:true});
})();
