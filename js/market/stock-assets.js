(function(){
const Q=s=>document.querySelector(s),LS='st.px.v2';
const fm=n=>n>=1?n.toLocaleString('en-US',{maximumFractionDigits:2}):n.toLocaleString('en-US',{maximumSignificantDigits:4});
let store={};try{store=JSON.parse(localStorage.getItem(LS)||'{}')}catch(e){}
let ethUsd=+(store._eth||0)||null;const cache={},pending={},rcache={},failed={};
const sane=p=>p&&isFinite(p)&&p>1e-9&&p<1e6;
/* ===== Preços via pricecall.php (Uniswap V4 + V3 no servidor). Falhou? cai na sonda on-chain de antes. =====
   PRICE_API: troque aqui se o endereço mudar. Em página https o navegador bloqueia http (conteúdo misto), então usa https.
   O servidor só aceita CORS das origens em allowed_origins (pricescall.config.php). */
const PRICE_API=(window.ONSHARE_API_BASE||'')+'/php/pricescall.php',PRICE_EVERY=30000; /* URL que respondeu no teste manual (https, com "s") */
let apiOk=false,apiBusy=false,apiAt=0;const refPx={};
function ethFallback(){fetch('https://api.coingecko.com/api/v3/simple/price?ids=ethereum&vs_currencies=usd').then(r=>r.json()).then(j=>{if(j&&j.ethereum){ethUsd=j.ethereum.usd;store._eth=ethUsd;save();paintAll()}}).catch(()=>{})}
async function apiRefresh(){if(apiBusy)return;apiBusy=true;
try{const ctl=new AbortController(),to=setTimeout(()=>ctl.abort(),45000);
const r=await fetch(PRICE_API,{cache:'no-store',signal:ctl.signal});clearTimeout(to);const j=await r.json();
if(!j||!j.ok||!j.prices)throw new Error('resposta inválida');
const e=j.prices.ETH;if(e&&e.usd>0&&!e.stale&&isFinite(e.usd)){ethUsd=e.usd;store._eth=ethUsd}else if(!ethUsd)ethFallback();
store._r=store._r||{};let n=0;const seen={};
for(const sym in j.prices){const x=j.prices[sym];
if(x&&x.kind==='stock_token'&&x.address&&x.usd>0&&/^(cgaddr|yahoo|stooq|coingecko)/.test(String(x.source||'')))refPx[String(x.address).toLowerCase()]={p:x.usd,s:String(x.source).split(':')[0]};

/* NOVO: o servidor já reprovou este token (fonte não é pool): não deixa o navegador refazer o teste */
if(x&&x.kind==='stock_token'&&x.address&&!/^v[234]pool:/.test(String(x.source||''))){
  const k0=String(x.address).toLowerCase(),cur=rec(k0);
  if(!(cur&&cur.p>0)){
    rcache[k0]={p:0,d:0,kind:'USD',via:'',src:'api'};
    (store._r=store._r||{})[k0]=[0,0,'USD','',Date.now()];cache[k0]=1;delete failed[k0];seen[k0]=1;
    store._v2=store._v2||{};
    if(!(store._v2[k0]&&store._v2[k0][0]===1))store._v2[k0]=[0,Date.now(),0,''];
  }
}

if(!x||x.kind!=='stock_token'||!x.address||!x.pool||!(x.usd>0)||!/^v[234]pool:/.test(String(x.source||'')))continue;if(!x||x.kind!=='stock_token'||!x.address||!x.pool||!(x.usd>0)||!/^v[234]pool:/.test(String(x.source||'')))continue;
if(!sane(x.usd/(ethUsd||3000)))continue;
const k=String(x.address).toLowerCase(),via='V'+({v2:2,v3:3,v4:4}[x.pool.venue]||4)+' · '+x.pool.quote+(x.pool.fee!=null?' '+(x.pool.fee/10000)+'%':'');
const b={p:x.usd,d:+x.pool.depth_usd||0,kind:'USD',via:via,src:'api'};
rcache[k]=b;store._r[k]=[b.p,b.d,b.kind,b.via,Date.now()];cache[k]=1;seen[k]=1;delete failed[k];n++;
/* o servidor já fez a compra de teste no Quoter (pricescall_qv.php): pool.qv_usd > 0 = passou. Marca como verificado e dispensa o teste do navegador. */
const qv=+x.pool.qv_usd||0;store._v2=store._v2||{};
if(qv>0){store._v2[k]=[1,Date.now(),x.usd,(I18N.t("js.server_real_buy_us")+" ")+qv+(x.pool.qv_ratio>0?' rendeu '+Math.round(x.pool.qv_ratio*100)+'%':'')]}
else if(store._v2[k]&&String(store._v2[k][3]||'').indexOf('servidor')===0)delete store._v2[k]}
for(const k in rcache)if(rcache[k]&&rcache[k].src==='api'&&!seen[k]){delete rcache[k];delete cache[k]} /* saiu da API (pool sumiu/stale): deixa a sonda on-chain assumir */
apiOk=true;apiAt=Date.now();save();paintAll();return n}
catch(err){apiOk=false;console.warn('[price-api] indisponível, usando sonda on-chain:',err&&err.message?err.message:err);if(!ethUsd)ethFallback();return 0}
finally{apiBusy=false}}
apiRefresh();setInterval(()=>{if(!document.hidden)apiRefresh()},PRICE_EVERY);document.addEventListener('visibilitychange',()=>{if(!document.hidden&&Date.now()-apiAt>PRICE_EVERY)apiRefresh()});
function save(){try{localStorage.setItem(LS,JSON.stringify(store))}catch(e){}}
/* --- liquidez: estado por ativo. MIN_USD = profundidade mínima estimada (US$) pra contar como "com liquidez"; ajuste aqui. --- */
const TTL=30*60*1000,MIN_USD=25,sleep=ms=>new Promise(r=>setTimeout(r,ms));
const rec=k=>{if(k in rcache)return rcache[k];const s=store._r&&store._r[k];return s?{p:s[0],d:s[1],kind:s[2],via:s[3]}:undefined};
const fresh=k=>{const s=store._r&&store._r[k];return !!s&&Date.now()-s[4]<(s[0]>0?TTL:TTL*4)}; /* sem pool: re-checa só a cada 2h (a sonda completa custa ~45 leituras) */
const toUsd=(x,kind)=>kind==='USD'?x:x*(ethUsd||3000); /* 3000 só classifica enquanto a CoinGecko não responde */
/* 'liq' com liquidez | 'empty' pool existe mas vazio/poeira | 'none' sem pool | 'err' RPC falhou | 'wait' ainda não buscado */
/* A "profundidade" (2·L/√P) é só uma estimativa do pool no tick atual e subestima pools concentrados: o NOW mostrava "sem liquidez"
   e o swap de US$ 100 cotava normal. Então, antes de aceitar 'empty', o app pede ao Quoter uma compra real de VFY_USD (a mesma rota do swap)
   e promove a 'liq' se ela rende pelo menos VFY_MIN do que o preço spot prometia. Ajuste aqui. */
const VFY_USD=50,VFY_MIN=0.5,vQ=[],vBusy={};let vW=0;
const VTTL_OK=6*60*60*1000; /* quem passou no teste fica 6 h salvo no navegador: não refaz a varredura a cada visita */
const vFresh=k=>{const v=store._v2&&store._v2[k];return !!v&&Date.now()-v[1]<(v[0]===1?VTTL_OK:TTL)};
const vOk=k=>{const v=store._v2&&store._v2[k];return !!v&&v[0]===1&&Date.now()-v[1]<VTTL_OK};
function vNeed(a){const k=a.address.toLowerCase();if(vBusy[k]||vFresh(k))return;vBusy[k]=1;vQ.push(a);setTimeout(vRun,0)}
const vWhy=k=>{const v=store._v2&&store._v2[k];return v&&v[3]?v[3]:(vBusy[k]?(I18N.t("js.checking")):'')};
const vNote=k=>{const w=vWhy(k);return w?(" "+I18N.t("js.small_style_color_var_ink")+" ")+VFY_USD+(" "+I18N.t("js.in_the_robinhood_chain_quoter")+" ")+w+'</small>':''};
const vSet=(k,a,ok,px,ttl,why)=>{(store._v2=store._v2||{})[k]=[ok?1:0,Date.now()+(ttl||0),px||0,why||''];save();try{console.log('[liquidez] '+(a&&a.symbol||k)+': '+why)}catch(e){}};
async function vVerify(a,k){const r=rec(k),RETRY=-TTL+120000;

/* preço de conferência em US$: o do pool, ou (se a sonda não achou pool) o de referência da API */
const pu=r&&r.p>0?(r.kind==='USD'?r.p:r.p*(ethUsd||0)):(refPx[k]?refPx[k].p:0);

if(!(pu>0)){vSet(k,a,0,0,RETRY,(I18N.t("js.no_reference_price_to_check")));return}
if(typeof window.__rcQuoteRobinhood!=='function'){vSet(k,a,0,0,RETRY,(I18N.t("js.robinhood_swap_hasn_t_loaded")));return}
const q=await window.__rcQuoteRobinhood(a.address,VFY_USD);
if(!q||!q.ok||!(q.out>0)){const why=String(q&&q.reason||(I18N.t("js.no_response")));vSet(k,a,0,0,/RPC|timeout|tempo|network|fetch|failed/i.test(why)?RETRY:TTL*3);return} /* sem pool de verdade: re-checa só a cada ~2h */
const net=VFY_USD,ratio=q.out*pu/net,ok=ratio>=VFY_MIN;
vSet(k,a,ok,ok?net/q.out:0,0,ok?'liq ≥ $'+VFY_USD+(" "+I18N.t("js.on_chain_quote")):''+VFY_USD+': '+Math.round(ratio*100)+'')}
const vPick=()=>{const V=window.__stVis||[],d=document.querySelector('#stDetail'),open=d&&d.style.display!=='none'&&d.dataset.a;let i=vQ.findIndex(x=>x.address===open);if(i<0)i=vQ.findIndex(x=>V.includes(x.address));if(i<0)i=0;return vQ.splice(i,1)[0]}; /* primeiro o ativo aberto, depois os da página visível */
async function vRun(){if(vW>=4)return;vW++;try{let a;while(vQ.length&&(a=vPick())){const k=a.address.toLowerCase();let ch=true;
try{await vVerify(a,k)}catch(e){vSet(k,a,0,0,-TTL+120000,'teste falhou: '+String(e&&e.message||e).slice(0,80))} /* falha de RPC: tenta de novo em 2 min */
delete vBusy[k];if(ch)paintAll()}}finally{vW--}}
window.__stWhy=addr=>{const k=String(addr).toLowerCase();return{state:state({address:addr}),rec:rec(k)||null,ref:refPx[k]||null,teste:(store._v2||{})[k]||null,naFila:!!vBusy[k]}};
function state(a){const k=a.address.toLowerCase(),r=rec(k);if(!r)return failed[k]?'err':'wait';
if(vOk(k)){const v=store._v2[k];if(!(r.p>0)&&v[2]>0)rcache[k]={p:v[2],d:VFY_USD,kind:'USD',via:(I18N.t("js.on_chain_quote_2")),src:'vfy'};return 'liq'} /* o Quoter provou que dá pra comprar */
if(!(r.p>0)){vNeed(a);return 'none'}
if(toUsd(r.d,r.kind)>=MIN_USD)return 'liq';vNeed(a);return 'empty'}
function pickBest(ps){let b=null;(ps||[]).forEach(x=>{if(!sane(x.price))return;if(!b||toUsd(x.depth,x.kind)>toUsd(b.d,b.kind))b={p:x.price,d:x.depth,kind:x.kind,via:x.via+(x.qchk?(" "+I18N.t("js.quote_only")):'')}});return b||{p:0,d:0,kind:'ETH',via:''}}
const cmpn=n=>n>=1e6?(n/1e6).toFixed(1)+'M':n>=1e3?(n/1e3).toFixed(1)+'k':n.toFixed(0);
const rowsA=()=>[...document.querySelectorAll('#stockListArea .stock-row[data-stock-addr]')].map(fromRow);
const assets=()=>{const w=window.__stockAssets;if(w&&w.length)return w;const r=rowsA();return r.length?r:(window.__STOCK_STATIC||[])};
function fromRow(r){const ad=r.dataset.stockAddr,f=(window.__stockAssets||[]).find(x=>x.address===ad);if(f)return f;const t=x=>{const e=r.querySelector(x);return e?e.textContent.trim():''},im=r.querySelector('img');return{name:t('.stock-row-name'),symbol:t('.tc-sym'),address:ad,verified:!!r.querySelector('.stock-verified'),description:t('.stock-row-desc'),logoUrl:im?im.getAttribute('src'):'',chain:t('.field-note')}}
function get(a){const k=a.address.toLowerCase();if(k in cache)return Promise.resolve(rec(k));if(pending[k])return pending[k];
return pending[k]=(async()=>{for(let i=0;i<5;i++){try{if(!window.__stockProbe)throw 0;const r=await window.__stockProbe(a.address),b=pickBest(r.pools);
rcache[k]=b;(store._r=store._r||{})[k]=[b.p,b.d,b.kind,b.via,Date.now()];cache[k]=1;save();delete pending[k];paintAll();return b}catch(e){await sleep(1200*(i+1))}}
delete pending[k];failed[k]=Date.now();paintAll();return null})()}
const refHtml=f=>(I18N.t("js.span_title_reference_price"))+f.s+(I18N.t("js.there_is_no_pool_with"))+fm(f.p)+' <small style="color:var(--ink-faint);font-weight:500"></small></span>';
function html(a){const k=a.address.toLowerCase(),st=state(a),r=rec(k);
if(st==='wait')return'<span class="px-sk"></span>';
if(st!=='liq'&&refPx[k])return refHtml(refPx[k])+vNote(k);
if(st==='err')return("<span style=\"color:var(--ink-faint)\" title=\""+I18N.t("js.the_rpc_failed_use_the")+"\">"+I18N.t("js.network_error")+"</span>");
if(st==='none')return(("<span style=\"color:var(--ink-faint)\" title=\""+I18N.t("js.no_uniswap_v4_v3_v2")+"\">")+I18N.t("js.no_pool")+"</span>")+vNote(k);
if(st==='empty')return(("<span style=\"color:var(--ink-faint)\" title=\""+I18N.t("js.the_pool_exists_but_doesn")+"\">")+I18N.t("js.no_liquidity")+"</span>")+vNote(k);
const usd=r.kind==='USD'?r.p:(ethUsd?r.p*ethUsd:null),eth=r.kind==='USD'?(ethUsd?r.p/ethUsd:null):r.p,dU=r.kind==='USD'?r.d:(ethUsd?r.d*ethUsd:null);
const dt=(vOk(k)&&!(toUsd(r.d,r.kind)>=MIN_USD))?` ${I18N.t("js.small_title_the_depth_estimate")} ${VFY_USD} ${I18N.t("js.quoted_normally_in_the_quoter")}${VFY_USD} ${I18N.t("js.quote")} ${r.via}</small>`:r.d>0?` ${I18N.t("js.small_title_estimated_pool_depth")} ${r.via}" style="color:var(--ink-faint);font-weight:500">· liq ${dU!=null?'$'+cmpn(dU):fm(r.d)+' '+r.via} · ${r.via}</small>`:'';
const stale=!(k in cache)?' style="opacity:.6"':'';
const main=usd!=null?`$${fm(usd)}${eth!=null?` <small style="color:var(--ink-faint);font-weight:500">${fm(eth)} ETH</small>`:''}`:`${fm(eth)} ETH`;
return`<span${stale}>${main}${dt}</span>`}
function paintAll(){document.querySelectorAll('.stock-row-price').forEach(el=>{const a=assets().find(x=>x.address===el.dataset.a);if(a)el.innerHTML=html(a)});
const d=Q('#stDetail');if(d&&d.dataset.a){const a=assets().find(x=>x.address===d.dataset.a),el=d.querySelector('.st-price');if(a&&el)el.innerHTML=html(a)}}
/* pré-carrega tudo ao abrir a página, 4 por vez */
/* varre a lista INTEIRA (não só a página visível): visíveis primeiro, fila única, 3 em paralelo; resultado fica em cache 30 min */
let workers=0;const WMAX=3;
const need=a=>{const k=a.address.toLowerCase();return !(k in cache)&&!pending[k]&&!failed[k]&&!fresh(k)};
function nextItem(){const A0=assets(),V=window.__stVis||[];for(const ad of V){const a=A0.find(x=>x.address===ad);if(a&&need(a))return a}for(const a of A0)if(need(a))return a;return null}
async function worker(){workers++;try{let a;while(a=nextItem()){if(window.__swapFocusWait)await window.__swapFocusWait();a=nextItem();if(!a)break;await get(a)}}finally{workers--}}
function prefetch(){if(!window.__stockSpot)return;let n=WMAX-workers;while(n-->0)worker()}
let tries=0;const iv=setInterval(()=>{tries++;if(window.__stockSpot&&assets().length){clearInterval(iv);prefetch()}else if(tries>60)clearInterval(iv)},500);window.addEventListener('arcwallet:ready',()=>{for(const k in failed)delete failed[k];prefetch()});
function enhance(){document.querySelectorAll('#stockListArea .stock-row[data-stock-addr]').forEach(row=>{if(row.querySelector('.stock-row-price'))return;const a=fromRow(row);
const s=document.createElement('div');s.className='stock-row-price';s.dataset.a=a.address;s.innerHTML=html(a);row.insertBefore(s,row.querySelector('.stock-row-meta'))})}
Q('#stockListArea').addEventListener('click',e=>{const row=e.target.closest('.stock-row[data-stock-addr]');if(!row||e.target.closest('.stock-copy-btn,a'))return;e.stopImmediatePropagation();open(fromRow(row))},true);
window.__stPx=a=>{const r=rec(a.address.toLowerCase());if(!r)return null;if(!(r.p>0))return 0;return r.kind==='USD'?(ethUsd?r.p/ethUsd:null):r.p};window.__stRetry=()=>{apiRefresh();for(const k in cache)if(!(rcache[k]&&rcache[k].src==='api'))delete cache[k];for(const k in rcache)if(!(rcache[k]&&rcache[k].src==='api'))delete rcache[k];for(const k in failed)delete failed[k];if(store._r)for(const k in store._r)store._r[k][4]=0;save();prefetch()};window.__stState=state;window.__stDepth=a=>{const r=rec(a.address.toLowerCase());return r?toUsd(r.d,r.kind):0};window.__stProg=()=>{const A0=assets();let d=0;A0.forEach(a=>{const t=state(a);if(t!=='wait'&&t!=='err')d++});return{done:d,total:A0.length}};window.__stEth=()=>ethUsd;window.__stPxUsd=a=>{try{const r=rec(String(a.address).toLowerCase());if(!r||!(r.p>0))return 0;return r.kind==='USD'?r.p:(ethUsd?r.p*ethUsd:0)}catch(e){return 0}};window.__stRef=a=>{const r=refPx[String(a).toLowerCase()];return r&&r.p>0?r.p:null};window.__stFetch=()=>{if(window.__stockSpot)prefetch()};window.__stHtml=html;window.__stAssets=assets;window.__stChart=a=>mountChart(a);
const TVMAP={SPY:'AMEX:SPY',IWM:'AMEX:IWM',DIA:'AMEX:DIA'};
function mountChart(a){const h=Q('#stChart');if(!h)return;h.innerHTML='';const sym=TVMAP[(a.symbol||'').toUpperCase()]||(a.symbol||'').toUpperCase();
const w=document.createElement('div');w.className='tradingview-widget-container';w.style.cssText='height:100%;width:100%';const i=document.createElement('div');i.className='tradingview-widget-container__widget';i.style.cssText='height:100%;width:100%';w.appendChild(i);
const cs=getComputedStyle(document.documentElement),v=n=>cs.getPropertyValue(n).trim();
const isLight=document.documentElement.getAttribute('data-theme')==='light'||(!document.documentElement.getAttribute('data-theme')&&matchMedia('(prefers-color-scheme: light)').matches);
const panel=v('--panel')||'#121212',panel3=v('--panel-3')||'#1c1c1c',border=v('--border')||'#262626',ink=v('--ink')||'#f2f2f2',inkDim=v('--ink-dim')||'#8a8a8a',up=v('--ok')||'#3ddc97',dn=v('--danger')||'#f36c6c',accent=v('--lime')||'#f2f2f2';
const sc=document.createElement('script');sc.src='https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';sc.async=true;
sc.text=JSON.stringify({autosize:true,symbol:sym,interval:'D',timezone:'America/Sao_Paulo',theme:isLight?'light':'dark',style:'1',locale:'br',allow_symbol_change:false,hide_side_toolbar:true,save_image:false,calendar:false,support_host:'https://www.tradingview.com',
backgroundColor:panel,gridColor:border,
overrides:{"paneProperties.background":panel,"paneProperties.backgroundType":"solid","paneProperties.vertGridProperties.color":border,"paneProperties.horzGridProperties.color":border,"scalesProperties.textColor":inkDim,"scalesProperties.lineColor":border,"mainSeriesProperties.candleStyle.upColor":up,"mainSeriesProperties.candleStyle.downColor":dn,"mainSeriesProperties.candleStyle.borderUpColor":up,"mainSeriesProperties.candleStyle.borderDownColor":dn,"mainSeriesProperties.candleStyle.wickUpColor":up,"mainSeriesProperties.candleStyle.wickDownColor":dn}});
w.appendChild(sc);h.appendChild(w)}
function open(a){window.swapUndock&&window.swapUndock();const list=Q('#stockListArea');list.style.display='none';const f=Q('#stockFilters');if(f)f.style.display='none';let d=Q('#stDetail');if(!d){d=document.createElement('div');d.id='stDetail';list.parentNode.insertBefore(d,list.nextSibling)}
d.dataset.a=a.address;d.style.display='block';const ex=window.__explorer?window.__explorer+'/address/'+a.address:'';
d.innerHTML=`<button class="project-back" id="stBack">${I18N.t("js.back")}</button><div class="mk-panel"><div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">${a.logoUrl?`<img src="${a.logoUrl}" alt="" style="width:52px;height:52px;border-radius:12px;object-fit:cover">`:''}<div style="flex:1;min-width:180px"><b style="font-size:20px">${a.name}</b> <span class="mk-pill">${a.symbol}</span> ${a.verified?("<span class=\"mk-pill ok\">"+I18N.t("js.verified_on_coingecko_2")+"</span>"):("<span class=\"mk-pill bad\">"+I18N.t("js.not_verified")+"</span>")}</div><div style="text-align:right"><div style="color:var(--ink-dim);font-size:12px">${I18N.t("js.pool_price_spot")}</div><div class="st-price" style="font:700 26px var(--mono)">${html(a)}</div></div></div></div><div class="mk-panel"><div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px"><b>${I18N.t("js.chart")} ${a.symbol}</b><span style="color:var(--ink-faint);font-size:12px">${I18N.t("js.underlying_stock_wall_street_via_2")}</span></div><div id="stChart" style="height:480px;border-radius:12px;overflow:hidden"></div></div><div class="mk-two"><div class="mk-panel"><b>${I18N.t("js.details")}</b><dl class="mk-kv" style="margin-top:12px"><dt>${I18N.t("js.network")}</dt><dd>${a.chain||'—'}</dd><dt>${I18N.t("js.class")}</dt><dd>${a.assetClass||'—'}</dd><dt>${I18N.t("js.contract")}</dt><dd>${a.address.slice(0,8)}…${a.address.slice(-6)}</dd></dl>${ex?`<p style="margin:12px 0 0"><a class="social-pill" href="${ex}${I18N.t("js.target_blank_rel_noopener_view")}</a></p>`:''}</div><div class="mk-panel"><b>${I18N.t("js.about_the_token")}</b><p style="color:var(--ink-dim);font-size:13.5px">${a.description||(I18N.t("js.no_description"))}</p></div></div><div class="mk-trade"><div class="mk-trade-h"><b>${I18N.t("js.buy_sell")} ${a.symbol}</b><span>${I18N.t("js.swap_directly_on_this_page")}</span></div><div id="stSlot" class="mk-slot"></div></div>`;
mountChart(a);Q('#stBack').onclick=()=>{window.swapUndock&&window.swapUndock();d.style.display='none';list.style.display='block';if(f)f.style.display='flex'};
window.swapDock&&window.swapDock(Q('#stSlot'),()=>{const c=Q('.swap-token-chip[data-addr="'+a.address+'"]');if(c)c.click()});scrollTo({top:0});get(a)}
new MutationObserver(enhance).observe(Q('#stockListArea'),{childList:true,subtree:true});enhance();const cb=Q('#stockCountBadge');if(cb&&!Q('#buildTag')){const t=document.createElement('span');t.id='buildTag';t.className='count-badge';t.textContent='build 5';cb.after(t)}
})();
/* ===== Stock assets v2 ===== */
(function(){
const E=id=>document.getElementById(id),S={tries:0,last:0,f:'liq',q:'',v:'grid',o:'liq',sel:null,sig:'',p:0,rsig:''};
const A=()=>{let l=window.__stAssets?window.__stAssets():[];if((!l||!l.length)&&window.__getStockAssets)l=window.__getStockAssets();if(!l||!l.length)l=window.__STOCK_STATIC||[];return l||[]};
const esc=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const stt=a=>window.__stState?window.__stState(a):'wait',dp=a=>window.__stDepth?(window.__stDepth(a)||0):0,RK={liq:0,wait:1,empty:2,none:3,err:4},rk=a=>RK[stt(a)];
const PS=24;const px=a=>window.__stPx?window.__stPx(a):null,usdv=a=>{const p=px(a),e=window.__stEth&&window.__stEth();return p?(e?p*e:p*1e-3):0};
const sh=a=>a.address?a.address.slice(0,6)+'…'+a.address.slice(-4):'—';
/* ticker do ativo subjacente: forSwap() não envia o campo, então busca no tokens.js pelo endereço (EVM em minúsculas); se não achar, usa o símbolo */
const nver=a=>{try{return window.RWA?RWA.byTicker(tkr(a)).length:0}catch(_){return 0}};
const cmpChip=a=>{const n=nver(a);return n>1?`<button type="button" class="pfx-chip2" data-a="cmp" data-v="${esc(tkr(a))}${I18N.t("js.title_view_all_versions_of")} ${esc(tkr(a))} ${I18N.t("js.on_other_issuers_and_networks")}<i class="fa-solid fa-scale-balanced"></i> ${n} ${I18N.t("js.versions")}</button>`:''};
const tkr=a=>{const l=String(a.address||'').toLowerCase();try{const f=(window.RWA&&RWA.tokens||[]).find(x=>String(x.address).toLowerCase()===l&&x.chain===a.chain);if(f&&f.ticker)return f.ticker}catch(_){}return String(a.symbol||'').toUpperCase()};
const logo=a=>a.logoUrl?`<img class="stx-logo" src="${esc(a.logoUrl)}" alt="">`:`<span class="stx-logo">${esc((a.symbol||'?')[0])}</span>`;
const ver=a=>a.verified?("<span class=\"pfx-badge ok\">"+"<i class=\"fa-solid fa-circle-check\">"+"</i>"+" "+I18N.t("js.verified_on_coingecko")+"</span>"):("<span class=\"pfx-badge warn\">"+"<i class=\"fa-solid fa-triangle-exclamation\">"+"</i>"+" "+I18N.t("js.not_verified_2")+"</span>");
const pxh=a=>`<span class="stx-px" data-a="${a.address}">${window.__stHtml?window.__stHtml(a):''}</span>`;
function filt(){const t=S.q.toLowerCase();return A().filter(a=>{const f=S.f;const ok=f==='all'||(f==='ver'&&a.verified)||(f==='liq'&&stt(a)==='liq')||(f==='sem'&&['empty','none'].includes(stt(a)))||(f.startsWith('c:')&&a.assetClass===f.slice(2))||(f.startsWith('n:')&&a.chain===f.slice(2));return ok&&(!t||((a.name||'')+' '+(a.symbol||'')).toLowerCase().includes(t))}).sort((a,b)=>S.o==='liq'?(rk(a)-rk(b))||(dp(b)-dp(a))||(a.name||'').localeCompare(b.name||''):S.o==='price'?usdv(b)-usdv(a):S.o==='ver'?(b.verified-a.verified)||(a.name||'').localeCompare(b.name||''):(a.name||'').localeCompare(b.name||''))}
function kpiUp(){const L=A();const v=[L.length,L.filter(a=>a.verified).length+'/'+L.length,5,L.filter(a=>stt(a)==='liq').length+'/'+L.filter(a=>{const t=stt(a);return t!=='wait'&&t!=='err'}).length];v.forEach((x,i)=>{const e=E('stxk'+i);if(e&&e.textContent!=String(x))e.textContent=x});const e3=E('stxk3'),ft=e3&&e3.closest('.pfx-kpi')&&e3.closest('.pfx-kpi').querySelector('.pfx-kpi-ft span');if(ft){const pr=window.__stProg?window.__stProg():null,tx=pr&&pr.done<pr.total?(I18N.t("js.scanning")+" ")+pr.done+' / '+pr.total+(" "+I18N.t("js.verified_assets")):(I18N.t("js.full_scan")+" ")+L.length+' ativos';if(ft.textContent!==tx)ft.textContent=tx}}
function pg(n,N){const e=E('stxPg');if(!e)return;const b=(v,t,on)=>`<button class="pfx-btn" data-a="pg" data-v="${v}" ${on?'':'disabled'}>${t}</button>`;e.innerHTML=N>1?`<div style="display:flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap;padding:18px 0">${b('first','«',S.p>0)}${b('prev',(I18N.t("js.previous")),S.p>0)}<span style="color:var(--ink-dim);font-size:13px">${I18N.t("js.page")} ${S.p+1} de ${N} · ${n} ativos</span>${b('next',(I18N.t("js.next")),S.p<N-1)}${b('last','»',S.p<N-1)}</div>`:''}
function results(){const F0=filt(),r=E('stxRes');if(!r)return;const N=Math.max(1,Math.ceil(F0.length/PS));if(S.p>=N)S.p=N-1;if(S.p<0)S.p=0;const F=F0.slice(S.p*PS,(S.p+1)*PS);S.rsig=F0.map(a=>a.address).join();const pg0=window.__stProg?window.__stProg():null;E('stxCnt').textContent=F0.length+' de '+A().length+' ativos'+(N>1?(" "+I18N.t("js.page_2")+" ")+(S.p+1)+'/'+N:'')+(pg0&&pg0.done<pg0.total?(" "+I18N.t("js.checking_liquidity")+" ")+pg0.done+'/'+pg0.total+'…':'');pg(F0.length,N);window.__stVis=F.map(a=>a.address);window.__stFetch&&window.__stFetch();
r.className='stx-res '+S.v;
if(!F.length){r.innerHTML='<div class="pfx-card pfx-empty"><i class="fa-regular fa-folder-open"></i>'+(S.f==='liq'&&window.__stProg&&window.__stProg().done<window.__stProg().total?(I18N.t("js.checking_asset_liquidity_those_with")):(I18N.t("js.no_assets_found_with_these")))+'</div>';return}
r.innerHTML=S.v==='grid'?F.map((a,i)=>`<div class="pfx-card stx-a" data-a="open" data-ad="${a.address}" style="--d:${i%9}"><div class="stx-a-top">${logo(a)}<div class="grow"><b>${esc(a.name)}</b><span class="pfx-badge blue">${esc(a.symbol)}</span></div></div><p class="stx-desc">${esc(a.description)||(I18N.t("js.no_description"))}</p>${pxh(a)}<div class="stx-a-ft"><span class="stx-pill"><i class="fa-solid fa-link"></i> ${esc(a.chain)||'—'}</span>${ver(a)}${cmpChip(a)}</div><button class="pfx-btn pri stx-go" data-a="open" data-ad="${a.address}">${I18N.t("js.trade_2")} <i class="fa-solid fa-arrow-right"></i></button></div>`).join('')
:`<div class="pfx-card"><div class="pfx-tw"><table class="pfx-t"><thead><tr><th>${I18N.t("js.asset")}</th><th>${I18N.t("js.network")}</th><th class="r">${I18N.t("js.price")}</th><th>${I18N.t("js.contract")}</th><th>${I18N.t("js.status")}</th><th class="r">${I18N.t("js.stock_2")}</th></tr></thead><tbody>${F.map(a=>`<tr class="stx-row" data-a="open" data-ad="${a.address}" style="cursor:pointer"><td><div class="pfx-as">${logo(a)}<div><b>${esc(a.name)}</b><small>${esc(a.symbol)}</small></div></div></td><td>${esc(a.chain)||'—'}</td><td class="r m">${pxh(a)}</td><td class="m">${sh(a)} <button class="pfx-dots" data-a="copy" data-v="${a.address}${I18N.t("js.title_copy")}<i class="fa-regular fa-copy"></i></button></td><td>${ver(a)}</td><td class="r">${cmpChip(a)} <button class="pfx-btn pri" data-a="open" data-ad="${a.address}">${I18N.t("js.trade_2")}</button></td></tr>`).join('')}</tbody></table></div></div>`;kpiUp()}
function chips(){const L=A(),cl=[...new Set(L.map(a=>a.assetClass).filter(Boolean))],ch=[...new Set(L.map(a=>a.chain).filter(Boolean))];
const c=[['liq',(I18N.t("js.high_demand"))],['all',(I18N.t("js.all_2"))],['ver',(I18N.t("js.verified_2"))],['sem',(I18N.t("js.others"))],...cl.map(x=>['c:'+x,x]),...(ch.length>1?ch.map(x=>['n:'+x,x]):[])];
E('stxChips').innerHTML=c.map(x=>`<button class="pfx-chip2 ${S.f===x[0]?'on':''}" data-a="f" data-v="${esc(x[0])}">${esc(x[1])}</button>`).join('')}
function list(){const r=E('stx');if(!r)return;S.sel=null;S.sig=A().map(a=>a.address).join();
if(!A().length){r.innerHTML=("<div class=\"pfx-card pfx-empty\">"+"<i class=\"fa-solid fa-cubes\">"+"</i>"+I18N.t("js.loading_assets_if_it_takes")+"</div>");return}
const K=[['fa-cubes','--lime',(I18N.t("js.tokenized_assets")),(I18N.t("js.total_on_the_platform"))],['fa-circle-check','--ok',(I18N.t("js.verified_2")),(I18N.t("js.contract_verified"))],['fa-network-wired','--pink',(I18N.t("js.networks")),(I18N.t("js.supported_chains"))],['fa-tower-broadcast','--warn',(I18N.t("js.high_demand")),(I18N.t("js.among_those_already_verified"))]];
r.innerHTML=`<div class="pfx-kpis stx-k">${K.map((k,i)=>`<div class="pfx-card pfx-kpi" style="--a:var(${k[1]});--d:${i}"><div class="pfx-kpi-top"><span class="pfx-ico" style="--a:var(${k[1]})"><i class="fa-solid ${k[0]}"></i></span></div><div class="pfx-kpi-lbl">${k[2]}</div><div class="pfx-kpi-mid"><span class="pfx-num" id="stxk${i}">—</span></div><div class="pfx-kpi-ft"><span>${k[3]}</span></div></div>`).join('')}</div>
<div class="pfx-card" style="--d:4"><div class="pfx-head"><span class="pfx-ico"><i class="fa-solid fa-layer-group"></i></span><div class="grow"><h3>${I18N.t("js.explore_assets")}</h3><p id="stxCnt"></p></div><label class="stx-search"><i class="fa-solid fa-magnifying-glass"></i>${I18N.t("js.input_id_stxq_placeholder_search")}${esc(S.q)}"></label><select id="stxO" class="stx-sel"><option value="liq">${I18N.t("js.highest_liquidity")}</option><option value="name">${I18N.t("js.name")}</option><option value="price">${I18N.t("js.highest_price")}</option><option value="ver">${I18N.t("js.verified_2")}</option></select><button class="pfx-btn" data-a="rp" title="${I18N.t("js.fetch_prices_again")}"><i class="fa-solid fa-rotate"></i></button><div class="pfx-seg"><button data-a="v" data-v="grid" class="${S.v==='grid'?'on':''}" title="Cards"><i class="fa-solid fa-table-cells-large"></i></button><button data-a="v" data-v="table" class="${S.v==='table'?'on':''}" title="Tabela"><i class="fa-solid fa-list"></i></button></div></div><div class="pfx-tools" id="stxChips" style="padding-bottom:16px"></div></div><div id="stxRes"></div><div id="stxPg"></div>`;
E('stxO').value=S.o;E('stxQ').oninput=e=>{S.q=e.target.value;S.p=0;results()};E('stxO').onchange=e=>{S.o=e.target.value;S.p=0;results()};chips();results()}
function detail(ad){const r=E('stx'),a=A().find(x=>x.address===ad);if(!a)return list();S.sel=ad;const ex=window.__explorer?window.__explorer+'/address/'+a.address:'';
const M=[['fa-link',(I18N.t("js.network")),esc(a.chain)||'—'],['fa-tag',(I18N.t("js.class")),esc(a.assetClass)||'—'],['fa-file-contract',(I18N.t("js.contract")),sh(a)+` <button class="pfx-dots" data-a="copy" data-v="${a.address}${I18N.t("js.title_copy")}<i class="fa-regular fa-copy"></i></button>`],['fa-shield-halved',(I18N.t("js.verification")),a.verified?(I18N.t("js.official")):(I18N.t("js.pending"))]].concat(window.__stMultCard?window.__stMultCard(a.address):[]);
r.innerHTML=`<div class="stx-bc"><button class="pfx-btn" data-a="back"><i class="fa-solid fa-arrow-left"></i> Stock assets</button><span>/ ${esc(a.symbol)}</span></div>
<div class="pfx-card stx-hero"><span class="stx-big">${logo(a)}</span><div class="grow"><h2>${esc(a.name)}</h2><div class="stx-tags"><span class="pfx-badge blue">${esc(a.symbol)}</span>${ver(a)}</div></div><div class="stx-price"><small>${I18N.t("js.pool_price_spot")}</small>${pxh(a)}</div>${ex?`<a class="pfx-btn" href="${ex}" target="_blank" rel="noopener"><i class="fa-solid fa-arrow-up-right-from-square"></i> Explorer</a>`:''}<button type="button" class="pfx-btn" data-a="cmp" data-v="${esc(tkr(a))}${I18N.t("js.title_compare_this_asset_across")}<i class="fa-solid fa-scale-balanced"></i> ${I18N.t("js.view_all_versions_of_2")} ${esc(tkr(a))}</button></div>
<div class="stx-mini">${M.map(m=>`<div class="pfx-card stx-m"><span class="pfx-ico"><i class="fa-solid ${m[0]}"></i></span><div><small>${m[1]}</small><b>${m[2]}</b></div></div>`).join('')}</div>
<div class="stx-det"><div class="stx-main"><div class="pfx-card"><div class="pfx-head"><span class="pfx-ico" style="--a:var(--ok)"><i class="fa-solid fa-chart-line"></i></span><div class="grow"><h3>${I18N.t("js.chart")} ${esc(a.symbol)}</h3><p>${I18N.t("js.underlying_stock_wall_street_via")}</p></div></div><div id="stChart"></div></div>
<div class="pfx-card"><div class="pfx-head"><span class="pfx-ico" style="--a:var(--pink)"><i class="fa-solid fa-circle-info"></i></span><div class="grow"><h3>${I18N.t("js.about_the_token")}</h3></div></div><p class="stx-about">${esc(a.description)||(I18N.t("js.no_description"))}</p><p class="pfx-note">${I18N.t("js.economic_exposure_to_the_asset")}</p>${window.__stMultNote?window.__stMultNote(a.address):''}</div></div>
<aside class="stx-side"><div class="pfx-card"><div class="pfx-head"><span class="pfx-ico" style="--a:var(--ok)"><i class="fa-solid fa-right-left"></i></span><div class="grow"><h3>${I18N.t("js.buy_sell")} ${esc(a.symbol)}</h3><p>${I18N.t("js.swap_directly_without_leaving_this")}</p></div></div><div id="stxSlot" class="stx-slot"></div></div></aside></div>`;
if(window.__stChart)window.__stChart(a);
window.swapDock&&window.swapDock(E('stxSlot'),()=>{const c=document.querySelector('.swap-token-chip[data-addr="'+a.address+'"]');if(c)c.click();

const rc=E('routeCompare');if(rc&&!E('rcRows')&&window.rcRefresh)window.rcRefresh();const sel=E('rcTk'),tk=((window.RWA&&window.RWA.tokens||[]).find(t=>String(t.address).toLowerCase()===String(a.address).toLowerCase())||{}).ticker||a.symbol;if(sel){if(![...sel.options].some(o=>o.value===tk)){const o=document.createElement('option');o.textContent=tk;sel.appendChild(o)}sel.value=tk;sel.onchange&&sel.onchange()}if(rc)rc.style.display=''});
scrollTo({top:0})}

function back(){window.swapUndock&&window.swapUndock();list()}
document.addEventListener('click',e=>{const r=E('stx');if(!r||!r.contains(e.target))return;const t=e.target.closest('[data-a]');if(!t)return;const a=t.dataset.a,v=t.dataset.v;
if(a==='copy'){e.stopPropagation();try{navigator.clipboard.writeText(v)}catch(_){}t.innerHTML='<i class="fa-solid fa-check"></i>';setTimeout(()=>t.innerHTML='<i class="fa-regular fa-copy"></i>',1200)}
else if(a==='rp'){S.tries=0;S.last=Date.now();t.classList.add('spin');setTimeout(()=>t.classList.remove('spin'),1500);window.__stRetry&&window.__stRetry()}else if(a==='open')detail(t.dataset.ad);else if(a==='back')back();else if(a==='cmp'){if(window.cmpOpen)window.cmpOpen(v)}
else if(a==='pg'){const N=Math.max(1,Math.ceil(filt().length/PS));S.p=v==='first'?0:v==='prev'?Math.max(0,S.p-1):v==='next'?Math.min(N-1,S.p+1):N-1;results();E('stx').scrollIntoView({behavior:'smooth',block:'start'})}else if(a==='f'){S.f=v;S.p=0;chips();results()}else if(a==='v'){S.v=v;S.p=0;r.querySelectorAll('[data-a=v]').forEach(b=>b.classList.toggle('on',b===t));results()}});
document.addEventListener('click',e=>{const t=e.target.closest&&e.target.closest('.navtab[data-view=stock]');if(t&&S.sel)back()},true);window.__stOpen=function(ad){var t=document.querySelector('.navtab[data-view=stock]');if(t&&!E('viewStock').classList.contains('active'))t.click();setTimeout(function(){detail(ad)},30)};
const gs=E('searchInput');if(gs)gs.addEventListener('input',e=>{if(E('viewStock').classList.contains('active')&&!S.sel){S.q=e.target.value.trim();S.p=0;const i=E('stxQ');if(i)i.value=S.q;results()}});
setInterval(()=>{const L=A(),sig=L.map(a=>a.address).join();if(sig!==S.sig&&!S.sel)list();
document.querySelectorAll('#stx .stx-px').forEach(el=>{const a=L.find(x=>x.address===el.dataset.a);if(!a||!window.__stHtml)return;const h=window.__stHtml(a);if(el.dataset.h!==h){el.innerHTML=h;el.dataset.h=h}});if(!S.sel)kpiUp();if(!S.sel&&E('stxRes')&&filt().map(a=>a.address).join()!==S.rsig)results();const V=window.__stVis||[],z=L.filter(a=>V.includes(a.address)&&stt(a)==='err').length;if(!z)S.tries=0;else if(S.tries<6&&Date.now()-S.last>12000&&window.__stRetry){S.last=Date.now();S.tries++;window.__stRetry()}},1200);
window.addEventListener('arcwallet:ready',()=>{S.tries=0});document.addEventListener('click',e=>{if(e.target.closest&&e.target.closest('.navtab[data-view=stock]')&&window.__stRetry)window.__stRetry()},true);
list();
})();
