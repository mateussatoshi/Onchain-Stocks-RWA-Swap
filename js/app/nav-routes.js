(function(){
const $=id=>document.querySelector('#'+id),fm=(n,d=2)=>n.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}),usd=n=>'$'+fm(n),pc=n=>(n>0?'+':'')+fm(n)+'%',cp=n=>n>=1e6?'$'+fm(n/1e6,1)+'M':'$'+fm(n/1e3,0)+'k';
/* Dados 100% reais: nomes de ações e emissores vêm do tokens3.js (RWA). Nada de preço, prêmio, liquidez ou endereço inventado. */
const ST={};
(function(){try{const R=window.RWA;if(R&&Array.isArray(R.tokens))R.tokens.forEach(t=>{if(t.ticker&&!ST[t.ticker])ST[t.ticker]=[t.name||t.ticker,0,0]})}catch(e){}})();
const ISCOL={xstocks:'#a3a3a3',ondo:'#737373',robinhood:'#d4d4d4',dinari:'#525252',bstocks:'#8a8a8a'};
const IS={};
['xstocks|xStocks (Backed)','ondo|Ondo Global Markets','robinhood|Robinhood Chain','dinari|Dinari (dShares)','bstocks|Binance bStocks'].forEach(x=>{const [k,n]=x.split('|');IS[k]=[n,n,'—','—','—',0,0,0,ISCOL[k]]});   /* reserva se o tokens3.js não carregar */
(function(){try{const R=window.RWA;if(!R||!R.issuers)return;const cn=k=>((R.chains||{})[k]||{}).name||k,pal=['#a3a3a3','#8a8a8a','#737373','#d4d4d4','#525252'];let n=0;
Object.keys(R.issuers).forEach(k=>{const m=R.issuers[k]||{},ch=(m.chains&&m.chains.length?m.chains:[...new Set((R.tokens||[]).filter(t=>t.issuer===k).map(t=>t.chain))]).map(cn),lbl=(ch.slice(0,3).join(', ')+(ch.length>3?' +'+(ch.length-3):''))||'—';
IS[k]=[m.name||k,m.entity||m.name||k,lbl,'—','—',0,0,0,ISCOL[k]||pal[n++%pal.length]]})}catch(e){}})();
window.pfIssuerKey=k=>k;
function offers(t){return Object.entries(IS).map(([id,a])=>({id,name:a[0],by:a[1],chain:a[2],st:a[3],dv:a[4],vote:a[5],red:a[6],fee:a[7],col:a[8],prem:0,price:0,liq:0,vol:0,ct:'',ok:false}))}
/* ===================== portfólio v2 ===================== */
const PFP=['#c8c8c8','#9a9a9a','#7a7a7a','#5e5e5e','#b0b0b0','#8a8a8a','#6c6c6c','#a3a3a3'];
const PFI={AAPL:'fa-brands fa-apple',MSFT:'fa-brands fa-microsoft',GOOGL:'fa-brands fa-google',AMZN:'fa-brands fa-amazon',TSLA:'fa-solid fa-bolt',NVDA:'fa-solid fa-microchip',SPY:'fa-solid fa-chart-column',COIN:'fa-solid fa-coins'};
/* Logo do ativo: 1) campo de logo vindo do RWA.tokens, 2) CONFIG.STOCK_ASSETS, 3) FMP image-stock. Se a imagem falhar, volta pro ícone antigo. */
const pfLogoUrl=t=>{try{const k=String(t||'').toUpperCase().replace(/[^A-Z0-9.\-]/g,'');if(!k)return'';const ok=u=>typeof u==='string'&&/^https:\/\/[^"'<>\s]+$/.test(u)?u:'';
const R=window.RWA;if(R&&Array.isArray(R.tokens)){const f=R.tokens.find(x=>x&&x.ticker===t&&ok(x.logo||x.logoUrl||x.icon||x.img));if(f)return ok(f.logo||f.logoUrl||f.icon||f.img)}
try{if(typeof CONFIG!=='undefined'&&CONFIG&&Array.isArray(CONFIG.STOCK_ASSETS)){const a=CONFIG.STOCK_ASSETS.find(x=>x&&String(x.symbol).toUpperCase()===k&&ok(x.logoUrl));if(a)return a.logoUrl}}catch(e){}
return'https://financialmodelingprep.com/image-stock/'+k+'.png'}catch(e){return''}};
const pfAv=t=>{const ic=PFI[t]||'fa-solid fa-chart-line',u=pfLogoUrl(t);return u?`<span class="pfx-av pfx-av-img" style="--c:${pfCol(t)}"><img src="${u}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.parentNode.classList.remove('pfx-av-img');this.outerHTML='<i class=&quot;${ic}&quot;></i>'" onload="if(this.naturalWidth<16)this.onerror()"></span>`:`<span class="pfx-av" style="--c:${pfCol(t)}"><i class="${ic}"></i></span>`};

const pfCol=t=>PFP[Math.max(0,Object.keys(ST).indexOf(t))%PFP.length];
const sg=n=>(n>=0?'+':'−')+usd(Math.abs(n));
const usdc=v=>'$'+(Math.abs(v)>=1e3?fm(v/1e3,1)+'k':fm(v,0));
const PFR={'1D':{n:48,vol:.004,drift:.0002,span:1,lb:(I18N.t("js.today"))},'1S':{n:28,vol:.008,drift:.0012,span:7,lb:(I18N.t("js.this_week"))},'1M':{n:30,vol:.011,drift:.0016,span:30,lb:(I18N.t("js.this_month"))},'3M':{n:45,vol:.013,drift:.0012,span:90,lb:(I18N.t("js.3_months"))},'1A':{n:52,vol:.02,drift:.0009,span:365,lb:(I18N.t("js.12_months"))}};
const PF={rng:'1S',tab:'all',sk:'v',sd:-1,pg:0,per:10,dense:false,flt:'all',grp:'t',bench:true,pos:null,live:0,hover:0,dh:0,menu:null,H:{},seed:0,nid:0,tickAt:Date.now()};
let pfU=0;
/* atualização em place: só troca o que mudou (texto/atributo), sem recriar os elementos */
function pfSync(a,b){const ac=[...a.childNodes],bc=[...b.childNodes];
if(ac.length!==bc.length||ac.some((n,i)=>n.nodeName!==bc[i].nodeName)){a.replaceChildren(...bc.map(n=>n.cloneNode(true)));return}
ac.forEach((n,i)=>{const m=bc[i];if(n.nodeType===3){if(n.nodeValue!==m.nodeValue)n.nodeValue=m.nodeValue;return}if(n.nodeType!==1)return;
for(const at of [...n.attributes])if(!m.hasAttribute(at.name))n.removeAttribute(at.name);
for(const at of [...m.attributes])if(n.getAttribute(at.name)!==at.value)n.setAttribute(at.name,at.value);pfSync(n,m)})}
function pfSet(el,html,anim){if(!el)return;if(anim||!el.firstChild){el.innerHTML=html;return}const t=document.createElement('template');t.innerHTML=html;pfSync(el,t.content)}
function pfH(el,anim){return{set html(v){pfSet(el,v,anim)}}}
/* ===== PORTFOLIO real: posicoes locais (localStorage) + cotacoes on-chain via rcLive + historico proprio ===== */
const PFX={},PFK={v:'onshare.pf.v1',p:'onshare.pf.px',h:'onshare.pf.hist'};
const pfLoad=(k,d)=>{try{return JSON.parse(localStorage.getItem(k))||d}catch(e){return d}};
const pfPut=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}};
const pfSnaps=()=>pfLoad(PFK.h,[]);
function pfSave(){pfPut(PFK.v,(PF.M||[]).map(p=>({u:p.u,t:p.t,i:p.i,n:p.n,c:p.cost,ts:p.ts,a:p.o.ct||''})).concat(PF.tomb||[]));pfSyncPush()}
/* Porta pública (a tabela do Mercado fica fora deste closure): adiciona uma posição manual no Portfólio. */
window.pfAddPosition=function(t,rk,q,c,nm,ch,addr){if(!(q>0))throw new Error('quantidade inválida');const k=window.pfIssuerKey(rk);if(!IS[k])IS[k]=[nm||rk,nm||rk,ch||'—','Token tokenizado','—',0,0,0,'#9a9a9a'];
pfInit();const np=pfMk(t,k,q,c||0);if(ch)np.o.chain=ch;if(addr)np.o.ct=addr;PF.M.push(np);if(PF.view!=='mine'&&PF.view!=='all')PF.view='mine';pfView();pfSave();PF.H={};try{pfQuote()}catch(e){}
const v=$('viewPortfolio');if(v&&v.classList.contains('active')&&$('pfRoot')){try{PF.flt='all';pfAll(true)}catch(e){}}return true};
/* Porta pública SOMENTE LEITURA do portfólio (Fase 0): base para insights, stress test, resumo e multiplicador. */
window.__pfData=function(){return(PF.pos||[]).map(p=>({ticker:p.t,issuer:p.i,issuerName:(IS[p.i]||[p.i])[0],chain:p.o.chain||'',qty:p.n,px:p.px,cost:p.cost,quoted:!!p.q,indicative:!!p.ind,address:p.o.ct||p.addr||'',watched:!!p.src}))};
window.__pfRepaint=function(){const v=$('viewPortfolio');if(v&&v.classList.contains('active')&&$('pfRoot')){try{pfTable()}catch(e){}}};
function pfTk(){const l=(window.rcTickers?window.rcTickers():[]).filter(Boolean),r=(window.RWA&&typeof RWA.tickers==='function'?RWA.tickers():[]).filter(Boolean);return[...new Set(Object.keys(ST).concat(l,r))].sort()}
function pfMk(t,i,n,c,u,ts,a){ST[t]=ST[t]||[t,0,0];const all=offers(t),o=Object.assign({},all.find(x=>x.id===i)||all[0],{prem:0,ok:false,ct:''}),k=PFX[t+'|'+i],px=k?k.px:(c||0);if(k)o.ct=k.addr||'';if(!o.ct&&typeof a==='string'&&/^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(a))o.ct=a;return{id:PF.nid++,u:u||pfUid(),ts:ts||Date.now(),t,i,n,o,px,cost:c||px,ch:0,fl:0,q:!!k}}
function pfInit(){if(PF.pos)return;Object.assign(PFX,pfLoad(PFK.p,{}));const L0=pfLoad(PFK.v,[]);PF.tomb=L0.filter(x=>x.d);PF.M=L0.filter(x=>!x.d).map(x=>pfMk(x.t,x.i,x.n,x.c,x.u,x.ts,x.a));PF.W=[];PF.view=PF.view||'mine';try{pfWpos()}catch(e){pfView()}pf24()}
function pf24(){const sn=pfSnaps(),now=Date.now();PF.pos.forEach(p=>{if(p.src&&!pfMine(p.src)){p.nc=1;p.cost=p.px}let r=null;for(const x of sn){const v=x[3]&&x[3][pfKey(p)];if(v&&now-x[0]>=36e5*20)r=v;else if(v&&!r&&now-x[0]>=36e5)r=v}p.hs=!!r;p.ch=r&&p.px?(p.px/r-1)*100:0;/* posição indicativa: a variação do servidor é a fonte primária (some o 'coletando'); histórico local fica de reserva */p.sv=0;if(p.ind&&p.sc!=null&&p.scr>=1000){p.hs=true;p.ch=p.sc;p.sv=1}})}
function pfApply(t,rs){rs=(Array.isArray(rs)?rs:(rs&&rs.rows)||[rs]).filter(x=>x&&x.got>0);if(!rs.length)return;const px=r=>100/r.got;
/* preço = spot do pool (o mesmo do Mercado, sem slippage); sem spot, cai no preço efetivo da cotação de US$ 100 */
const spot=r=>{try{return r&&r.addr&&window.__stPxUsd?(window.__stPxUsd({address:r.addr})||0):0}catch(e){return 0}},eff=r=>spot(r)||px(r);
if(t==='SPY'){const a=rs.map(px).sort((x,y)=>x-y);PFX.SPY={px:a[a.length>>1],ts:Date.now()}}
PF.pos.filter(p=>p.t===t).forEach(p=>{const k=String(IS[p.i][0]).split(' ')[0].toLowerCase();let c=p.addr?rs.filter(x=>String(x.addr).toLowerCase()===p.addr.toLowerCase()):rs.filter(x=>x.addr&&String(x.name).toLowerCase().includes(k));/* linhas sem token (V3 só cotação) não definem preço */const ref=Math.max(0,...c.map(spot));if(ref>0)c=c.filter(x=>spot(x)>0||Math.abs(px(x)/ref-1)<=.2);/* pool vazio (ex.: V3 a US$ 40.000) não vira preço */const r=c.sort((x,y)=>eff(x)-eff(y))[0];if(!r)return;const old=p.px,np=eff(r);if(p.q&&old>0&&(np>old*3||np<old/3))return;/* salto absurdo: ignora */p.px=np;p.q=true;p.ind=0;p.o.ct=r.addr||p.o.ct;if(!p.cost){p.cost=p.px;if(!p.src){p.ts=Date.now();pfSave()}}p.fl=p.px>old?1:p.px<old?-1:0;PFX[pfKey(p)]={px:p.px,addr:p.o.ct,ts:Date.now()}})}
/* Reserva: se a rota on-chain do portfólio não cota, usa o preço que a aba Mercado já calcula para o mesmo endereço.
   Fica marcado como INDICATIVO (p.ind): não vira p.q, então não entra em 24h, lucro/prejuízo nem melhor posição. */
const PFGT={c:{},API:(window.ONSHARE_API_BASE||'')+'/php/pricescall_multi.php',NETS:{ethereum:1,solana:1,base:1,bnb:1,arbitrum:1,avalanche:1,mantle:1,ton:1,ink:1}};
function pfMktCands(p){const a=String(p.o.ct||p.addr||'').toLowerCase(),T=((window.RWA&&window.RWA.tokens)||[]).filter(x=>x&&x.address&&PFGT.NETS[x.chain]);return a?T.filter(x=>String(x.address).toLowerCase()===a):T.filter(x=>x.ticker===p.t&&x.issuer===p.i)}
async function pfGtLoad(){const need=[];PF.pos.forEach(p=>{if(p.q)return;pfMktCands(p).slice(0,12).forEach(x=>{const k=x.chain+':'+x.address,e=PFGT.c[k];if((!e||Date.now()-e.at>6e4)&&!need.includes(k))need.push(k)})});
for(let i=0;i<need.length;i+=60){const part=need.slice(i,i+60);try{const r=await fetch(PFGT.API+'?i='+encodeURIComponent(part.join(',')),{cache:'no-store',signal:AbortSignal.timeout(15000)}),j=await r.json();if(j&&j.ok&&j.items)part.forEach(k=>{PFGT.c[k]={d:j.items[k]||{usd:null},at:Date.now()}})}catch(e){}}}
function pfMktPx(p){let a=String(p.o.ct||p.addr||'').toLowerCase();/* posição salva antes de o endereço ser guardado: só resolve se ticker+emissor apontam para um único token */if(!a)try{const T=((window.RWA&&window.RWA.tokens)||[]).filter(x=>x&&x.ticker===p.t&&x.issuer===p.i&&x.address);if(T.length===1)a=String(T[0].address).toLowerCase()}catch(e){}if(a){try{const I=window.cmpInfo;if(I)for(const k in I){const j=k.indexOf(':');if(j>0&&k.slice(j+1).toLowerCase()===a){const o=I[k];if(o&&o.px>0&&!o.stale)return{px:o.px,src:String(o.src||(I18N.t("js.market"))).replace(/\s*·\s*on-chain.*$/,'')}}}}catch(e){}
try{const v=window.__stPxUsd?window.__stPxUsd({address:a}):0;if(v>0)return{px:v,src:(I18N.t("js.market"))}}catch(e){}}
let b=null;pfMktCands(p).forEach(x=>{const e=PFGT.c[x.chain+':'+x.address],d=e&&e.d,r=d?+d.reserve_usd||0:0;if(d&&d.usd>0&&!d.stale&&r>=1000&&(!b||r>b.r))b={px:+d.usd,r,ch:x.chain,c:d.chg24_pct,cr:d.chg24_reserve_usd}});
if(b)return{px:b.px,src:'GeckoTerminal · '+b.ch+' · liq. ~US$ '+Math.round(b.r).toLocaleString('pt-BR'),c24:(b.c!=null&&isFinite(+b.c))?+b.c:null,c24r:+b.cr||0};
return null}
function pfMktFallback(){PF.pos.forEach(p=>{if(p.q){p.ind=0;p.sc=null;p.scr=0;return}const m=pfMktPx(p);if(m){p.px=m.px;p.ind=m.src}else if(p.ind){p.ind=0;p.px=p.cost||0}/* variação 24h vinda do servidor (pool mais líquido; só vale com reserva >= US$ 1.000) */p.sc=m&&m.c24!=null?m.c24:null;p.scr=m?m.c24r||0:0;const g=p.t+': '+(m?'indicativo US$ '+m.px+' ('+m.src+')'+(m.c24!=null?' · 24h servidor '+m.c24+'%':''):(I18N.t("js.no_fallback_source_reported_cost")));if(p.lg!==g){p.lg=g;try{console.info('[portfolio] '+g)}catch(e){}}})}
function pfSnapNow(){const q=PF.pos.filter(p=>p.q||p.ind);if(q.length&&PF.view==='mine'){const sn=pfSnaps(),now=Date.now();if(!sn.length||now-sn[sn.length-1][0]>3e5){const m={};q.forEach(p=>m[pfKey(p)]=p.px);sn.push([now,pfStat().tot,PFX.SPY?PFX.SPY.px:0,m]);pfPut(PFK.h,sn.filter(x=>now-x[0]<4e10).slice(-1500))}}}
let pfMktBusy=0,pfMktAgain=0;
async function pfMktRefresh(){if(pfMktBusy){pfMktAgain=1;return}pfMktBusy=1;try{await pfGtLoad();pfMktFallback();pfSnapNow();pf24();PF.H={};const v=$('viewPortfolio');if(v&&v.classList.contains('active')&&$('pfRoot')&&$('pfMd')&&!$('pfMd').classList.contains('on'))pfAll(false)}catch(e){console.warn('[portfolio] reserva de preço falhou:',e&&e.message||e)}finally{pfMktBusy=0;if(pfMktAgain){pfMktAgain=0;setTimeout(pfMktRefresh,0)}}}
try{console.info('[portfolio] reserva de preço indicativo v3 (24h do servidor) carregada')}catch(e){}
async function pfQuote(){pfMktRefresh();if(PF.busy||!window.rcLive)return;PF.busy=1;try{const ts=[...new Set(PF.pos.map(p=>p.t).concat('SPY'))];
await Promise.all(ts.map(async t=>{try{pfApply(t,await window.rcLive(t,100,r=>pfApply(t,r)))}catch(e){}}));
pfPut(PFK.p,PFX);pfMktFallback();pfSnapNow();
pf24();PF.H={};PF.pos.forEach(p=>{if(!PF.menu===null)p.fl=0});
const v=$('viewPortfolio');if(v&&v.classList.contains('active')&&$('pfRoot')&&!$('pfMd').classList.contains('on'))pfAll(false)}finally{PF.busy=0}}
/* ===== Portfolio: saldos da carteira conectada / enderecos observados (somente leitura, so tokens do catalogo RWA) ===== */
const PFW={mc:'0xcA11bde05977b3631167028862bE2a173976CA11',last:0,key:'',busy:0,
rpc:{bnb:['https://bsc-dataseed.bnbchain.org','https://bsc-rpc.publicnode.com'],robinhood:['https://rpc.mainnet.chain.robinhood.com','https://robinhood-rpc.publicnode.com'],solana:['https://solana-rpc.publicnode.com','https://api.mainnet-beta.solana.com']}};
const pfKey=p=>p.addr?'a:'+p.addr.toLowerCase():p.t+'|'+p.i;
const pfWs=m=>{const e=$('pfWs');if(e)e.textContent=m};
const pfRpcs=c=>((window.RWA.chains[c]||{}).rpcs||[]).concat(PFW.rpc[c]||[]);
function pfSrc(){const a=[];try{(window.ArcWallet?ArcWallet.getAccounts():[]).slice(0,1).forEach(x=>a.push(String(x).toLowerCase()))}catch(e){}try{const x=window.ArcWalletSol&&ArcWalletSol.getAccount();if(x)a.push(String(x))}catch(e){}pfLoad('onshare.pf.watch',[]).forEach(x=>a.push(x));return[...new Set(a)]}
async function pfRpc(c,body){for(const u of pfRpcs(c)){try{const r=await fetch(u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)}),j=await r.json();if(Array.isArray(j)||j.result!==undefined)return j}catch(e){}}throw new Error('rpc')}
const h64=h=>String(h).replace(/^0x/,'').toLowerCase().padStart(64,'0');
async function pfMc(c,calls){/* calls:[{to,data}] -> [hex|null]; Multicall3 e, se faltar, batch JSON-RPC */
const out=[];for(let s0=0;s0<calls.length;s0+=250){const ch=calls.slice(s0,s0+250),n=ch.length;let r=null;
try{let d='82ad56cb'+h64('20')+h64(n.toString(16));for(let i=0;i<n;i++)d+=h64((n*32+i*192).toString(16));
ch.forEach(k=>{const dd=k.data.replace(/^0x/,'');d+=h64(k.to)+h64('1')+h64('60')+h64((dd.length/2).toString(16))+dd.padEnd(Math.ceil(dd.length/64)*64,'0')});
const j=await pfRpc(c,{jsonrpc:'2.0',id:1,method:'eth_call',params:[{to:PFW.mc,data:'0x'+d},'latest']}),h=String(j.result||'').slice(2);
if(h.length>128){const a=parseInt(h.slice(0,64),16)*2,L=parseInt(h.slice(a,a+64),16),ar=a+64;r=[];for(let i=0;i<L;i++){const e=ar+parseInt(h.slice(ar+64*i,ar+64*i+64),16)*2,ok=parseInt(h.slice(e,e+64),16),bo=e+parseInt(h.slice(e+64,e+128),16)*2,bl=parseInt(h.slice(bo,bo+64),16);r.push(ok&&bl>=32?h.slice(bo+64,bo+64+bl*2):null)}}}catch(e){r=null}
if(!r||r.length!==n){r=[];for(let b=0;b<n;b+=50){const bt=ch.slice(b,b+50).map((k,i)=>({jsonrpc:'2.0',id:i,method:'eth_call',params:[{to:k.to,data:k.data},'latest']}));try{const j=await pfRpc(c,bt);const m={};j.forEach(x=>m[x.id]=x.result&&x.result.length>=66?x.result.slice(2):null);bt.forEach((_,i)=>r.push(m[i]||null))}catch(e){bt.forEach(()=>r.push(null))}}}
out.push(...r)}return out}
async function pfEvm(owner){const R=window.RWA,res=[],dec=pfLoad('onshare.pf.dec',{});
await Promise.all(Object.keys(R.chains).filter(c=>R.chains[c].type==='evm'&&pfRpcs(c).length).map(async c=>{const T=R.byChain(c);if(!T.length)return;
const b=await pfMc(c,T.map(t=>({to:t.address,data:'0x70a08231'+h64(owner)}))),hit=[];if(!b.some(v=>v!==null))(PFW.fail=PFW.fail||[]).push(c);b.forEach((v,i)=>{if(v&&/[1-9a-f]/.test(v.slice(0,64)))hit.push([T[i],BigInt('0x'+v.slice(0,64))])});if(!hit.length)return;
const need=hit.filter(x=>dec[c+x[0].address.toLowerCase()]==null);if(need.length){const d=await pfMc(c,need.map(x=>({to:x[0].address,data:'0x313ce567'})));need.forEach((x,i)=>{dec[c+x[0].address.toLowerCase()]=d[i]?parseInt(d[i].slice(0,64),16):18})}
hit.forEach(x=>{const dd=dec[c+x[0].address.toLowerCase()];res.push({c,a:x[0].address,n:Number(x[1])/Math.pow(10,dd)})})}));pfPut('onshare.pf.dec',dec);return res}
async function pfSol(owner){const R=window.RWA,m={};R.byChain('solana').forEach(t=>m[t.address]=t);const res={};let bad=0;
for(const pid of ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA','TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']){try{const j=await pfRpc('solana',{jsonrpc:'2.0',id:1,method:'getTokenAccountsByOwner',params:[owner,{programId:pid},{encoding:'jsonParsed'}]});
((j.result||{}).value||[]).forEach(x=>{const i=x.account.data.parsed.info;if(m[i.mint]&&i.tokenAmount.uiAmount>0)res[i.mint]=(res[i.mint]||0)+i.tokenAmount.uiAmount})}catch(e){bad++}}if(bad>=2)(PFW.fail=PFW.fail||[]).push('solana');
return Object.keys(res).map(a=>({c:'solana',a,n:res[a]}))}
function pfWpos(){const R=window.RWA,hide=pfLoad('onshare.pf.hide',[]),c=pfLoad('onshare.pf.w',{}),L=[];
Object.keys(c).filter(o=>pfSrc().includes(o)).forEach(o=>c[o].forEach(x=>{const tk=R.byChain(x.c).find(t=>t.address===x.a);if(!tk||hide.includes(o+x.a)||x.n<=0)return;
if(!IS[tk.issuer]){const m=(R.issuers||{})[tk.issuer]||{};IS[tk.issuer]=[m.name||tk.issuer,m.name||tk.issuer,'—','Token tokenizado','—',0,0,0,'#9a9a9a']}
const p=pfMk(tk.ticker,tk.issuer,x.n,0),k=PFX['a:'+tk.address.toLowerCase()];p.src=o;p.addr=tk.address;p.o.chain=R.chains[x.c].name;p.o.ct=tk.address;p.px=k?k.px:0;p.q=!!k;p.cost=p.px;L.push(p)}));
/* posições do PORTFÓLIO PÚBLICO que a pessoa publicou para esta wallet (só EVM, só carteiras observadas) */
Object.keys(PFW.pub||{}).filter(o=>pfSrc().includes(o)&&!pfMine(o)).forEach(o=>(PFW.pub[o]||[]).forEach(x=>{const ad=String(x.a||'').toLowerCase(),TK=R.tokens||[],tk=ad?TK.find(t=>t&&t.address&&String(t.address).toLowerCase()===ad):(TK.filter(t=>t&&t.ticker===x.t&&t.issuer===x.i).length===1?TK.find(t=>t&&t.ticker===x.t&&t.issuer===x.i):null);
if(!(+x.n>0)||hide.includes(o+(tk?tk.address:ad))||(tk&&(c[o]||[]).some(y=>String(y.a).toLowerCase()===String(tk.address).toLowerCase())))return;
const t=tk?tk.ticker:x.t,i=tk?tk.issuer:x.i;if(!IS[i]){const m=(R.issuers||{})[i]||{};IS[i]=[m.name||i,m.name||i,'—','Token tokenizado','—',0,0,0,'#9a9a9a']}
const p=pfMk(t,i,+x.n,0),k=tk?PFX['a:'+String(tk.address).toLowerCase()]:null;p.src=o;p.pub=1;p.addr=tk?tk.address:'';p.o.ct=tk?tk.address:ad;p.o.chain=((tk&&R.chains[tk.chain]||{}).name||p.o.chain||'')+(" "+I18N.t("js.public"));p.px=k?k.px:0;p.q=!!k;p.cost=p.px;L.push(p)}));
PF.W=L;pfView()}
async function pfScan(force){if(!window.RWA)return;if(PFW.busy){PFW.again=1;return}PFW.fail=[];const src=pfSrc();PFW.key=src.join();PFW.last=Date.now();
if(!src.length){pfPut('onshare.pf.w',{});pfWpos();pfWs((I18N.t("js.no_wallet_connect_or_watch")));return}
PFW.busy=1;pfWs((I18N.t("js.reading_on_chain_balances")));const c=pfLoad('onshare.pf.w',{}),nc={};
try{await Promise.all(src.map(async o=>{const pp=pfPubGet(o);try{nc[o]=/^0x[0-9a-f]{40}$/i.test(o)?await pfEvm(o):await pfSol(o)}catch(e){nc[o]=c[o]||[]}await pp}))}finally{PFW.busy=0}
pfPut('onshare.pf.w',nc);pfWpos();PF.H={};const un=PF.pos.filter(p=>p.src&&!p.q).length;
pfWs(src.map(o=>o.slice(0,6)+'…'+o.slice(-4)).join(' · ')+' · '+Object.values(nc).reduce((s,a)=>s+a.length,0)+(" "+I18N.t("js.tokens_in_the_catalog"))+(pfPubN()?' · '+pfPubN()+(" "+I18N.t("js.in_the_public_portfolio")):'')+((PFW.fail||[]).length?(" "+I18N.t("js.no_rpc_response_on")+" ")+[...new Set(PFW.fail)].join(', ')+(" "+I18N.t("js.balance_on_those_networks_was")):''));
await pfQuote();const nu=PF.pos.filter(p=>!p.q).length;if(nu)pfWs($('pfWs').textContent+' · '+nu+(" "+I18N.t("js.no_on_chain_quote")));if(PFW.again){PFW.again=0;pfScan(1)}}
/* DIAGNÓSTICO: no Console (F12) rode  await pfDiag('0xSEU_ENDERECO')  — mostra, por rede, se cada RPC responde ao navegador e quantos tokens do catálogo o endereço tem */
window.pfDiag=async function(o){const R=window.RWA,rows=[],post=(u,b)=>fetch(u,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b),signal:AbortSignal.timeout(8000)}).then(async r=>({st:r.status,j:await r.json().catch(()=>null)}));
const nets=Object.keys(R.chains).filter(c=>R.chains[c].type==='evm'||c==='solana');
for(const c of nets){const ev=c!=='solana';for(const u of pfRpcs(c)){try{const x=await post(u,ev?{jsonrpc:'2.0',id:1,method:'eth_chainId',params:[]}:{jsonrpc:'2.0',id:1,method:'getHealth'});rows.push({rede:c,rpc:u,http:x.st,ok:!!(x.j&&x.j.result!==undefined),resp:JSON.stringify(x.j).slice(0,70)})}catch(e){rows.push({rede:c,rpc:u,http:0,ok:false,resp:'FALHOU: '+String((e&&e.message)||e)+' (CORS/bloqueio/timeout)'})}}}
console.table(rows);
if(o){const w=/^0x/i.test(o)?await pfEvm(o.toLowerCase()):await pfSol(o);console.log('Tokens do catálogo achados para '+o+':',w.length,w)}
return rows};
/* ===== Portfolio: sincronizacao sem login (criptografada no cliente; servidor guarda so um bloco opaco) ===== */
const PS={rev:0,k:null,id:'',wk:'',url:window.PF_SYNC_URL||'php/pf-sync.php'};let pfSyT=0;
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
const sha=async x=>hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x)));
const b64=u=>{let r='';u.forEach(c=>r+=String.fromCharCode(c));return btoa(r)};
const pfUid=()=>Math.random().toString(36).slice(2,8)+Date.now().toString(36).slice(-4);
async function pfKeys(sec){PS.id=await sha('id:'+sec);PS.wk=await sha('wk:'+sec);PS.k=await crypto.subtle.importKey('raw',Uint8Array.from((await sha('k:'+sec)).match(/../g).map(x=>parseInt(x,16))),'AES-GCM',false,['encrypt','decrypt'])}
async function pfEnc(o){const iv=crypto.getRandomValues(new Uint8Array(12)),ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},PS.k,new TextEncoder().encode(JSON.stringify(o)))),r=new Uint8Array(12+ct.length);r.set(iv);r.set(ct,12);return b64(r)}
async function pfDec(t){const u=Uint8Array.from(atob(t),c=>c.charCodeAt(0));return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:u.slice(0,12)},PS.k,u.slice(12))))}
const pfRaw=()=>pfLoad(PFK.v,[]);
const pfSnap=()=>({v:1,pos:pfRaw(),watch:pfLoad('onshare.pf.watch',[]),hide:pfLoad('onshare.pf.hide',[]),m:pfLoad('onshare.pf.m',{})});
function pfTouch(k){const m=pfLoad('onshare.pf.m',{});m[k]=Date.now();pfPut('onshare.pf.m',m);pfSyncPush()}
function pfMerge(R){const mp={};pfRaw().concat(R.pos||[]).forEach(x=>{if(!x||!x.u)return;const o=mp[x.u];if(!o||x.ts>o.ts||(x.ts===o.ts&&x.d))mp[x.u]=x});
const all=Object.values(mp),m=pfLoad('onshare.pf.m',{}),rm=R.m||{};
if((rm.w||0)>(m.w||0)){pfPut('onshare.pf.watch',R.watch||[]);m.w=rm.w}if((rm.h||0)>(m.h||0)){pfPut('onshare.pf.hide',R.hide||[]);m.h=rm.h}
pfPut('onshare.pf.m',m);pfPut(PFK.v,all);PF.tomb=all.filter(x=>x.d);
PF.M=all.filter(x=>!x.d).map(x=>pfMk(x.t,x.i,x.n,x.c,x.u,x.ts,x.a));pfView();PF.H={}}
async function pfApi(body){const r=await fetch(PS.url+(body?'':'?id='+PS.id),body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});let j={};try{j=await r.json()}catch(e){}j.st=r.status;return j}
async function pfPull(){const j=await pfApi();if(j.st===200&&j.blob){PS.rev=j.rev;pfMerge(await pfDec(j.blob));return 1}if(j.st===404){PS.rev=0;return 0}throw new Error('Servidor de sincronização indisponível ('+j.st+')')}
async function pfPushNow(retry){if(!PS.k)return;const j=await pfApi({id:PS.id,wk:PS.wk,rev:PS.rev,blob:await pfEnc(pfSnap())});if(j.st===200){PS.rev=j.rev;PS.at=Date.now();return}if(j.st===409&&retry){await pfPull();return pfPushNow(0)}throw new Error('Falha ao salvar ('+j.st+')')}
function pfSyncPush(){if(!PS.k)return;clearTimeout(pfSyT);pfSyT=setTimeout(()=>pfPushNow(1).catch(e=>pfWs((I18N.t("js.sync_2")+" ")+(e&&e.message||'erro'))),1500)}
const pfHasW=()=>{try{return!!(window.ArcWallet&&ArcWallet.getAccounts()[0])}catch(e){return false}};
function pfSyLbl(){const e=$('pfSyL');if(e)e.textContent=pfLoad('onshare.pf.sync',null)?'Sincronizado ✓':pfHasW()?(I18N.t("js.save_with_wallet")):(I18N.t("js.sync"))}
function pfRepaint(){const v=$('viewPortfolio');if(v&&v.classList.contains('active')&&$('pfRoot')){pfAll(false)}pfQuote();pfScan()}
async function pfSyEnable(sec,m,code,mustExist){if(!window.crypto||!crypto.subtle)throw new Error('Precisa de HTTPS');await pfKeys(sec);const had=await pfPull();if(mustExist&&!had){PS.k=null;throw new Error('Código não encontrado')}await pfPushNow(1);pfPut('onshare.pf.sync',{s:sec,m,code:code||''});pfSyLbl();pfRepaint()}
async function pfSyBoot(){const c=pfLoad('onshare.pf.sync',null);pfSyLbl();if(!c||!window.crypto||!crypto.subtle)return;try{await pfKeys(c.s);await pfPull();await pfPushNow(1);pfRepaint()}catch(e){pfWs((I18N.t("js.sync_2")+" ")+(e&&e.message||'erro'))}}
async function pfSyWallet(){const pr=window.ArcWallet&&ArcWallet.getProvider(),ac=window.ArcWallet&&ArcWallet.getAccounts()[0];if(!pr||!ac)throw new Error('Conecte a carteira EVM primeiro');
const msg='Onshare Portfolio\nSincronização v1\nAssinar não custa gas e não dá acesso aos seus fundos.';
const sig=await pr.request({method:'personal_sign',params:['0x'+hex(new TextEncoder().encode(msg)),ac]});return 'w:'+await sha('sig:'+String(sig).toLowerCase())}
function pfGenCode(){const A='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',r=crypto.getRandomValues(new Uint8Array(20));return[...r].map(x=>A[x%32]).join('').match(/.{5}/g).join('-')}
const pfNorm=x=>String(x).toUpperCase().replace(/[^A-Z0-9]/g,'');
function pfSyUi(f){if(!pfLoad('onshare.pf.sync',null)&&!f&&pfHasW()){pfWs((I18N.t("js.confirm_the_signature_in_your")));pfSyWallet().then(sec=>pfSyEnable(sec,'w')).then(()=>pfWs((I18N.t("js.synced_with_your_wallet")))).catch(e=>{pfWs('');pfSyUi(1);const m=$('pfSyM');if(m)m.textContent=(e&&e.message)||'Assinatura cancelada'});return}
const b=$('pfBody'),old=$('pfSy');if(old)old.remove();const c=pfLoad('onshare.pf.sync',null);
const bt=(a,t)=>`<button class="pfx-btn" data-s="${a}" style="width:100%;justify-content:center;margin-top:8px">${t}</button>`;
b.insertAdjacentHTML('beforeend',("<div class=\"pfx-ov on\" id=\"pfSy\">"+"<div class=\"pfx-card pfx-md\">"+"<h3>"+"<i class=\"fa-solid fa-cloud\" style=\"color:var(--lime)\">"+"</i>"+" "+I18N.t("js.sync_portfolio")+"</h3>")+(c?`<p>${I18N.t("js.asset_2")}${c.m==='w'?(I18N.t("js.via_wallet")):(I18N.t("js.via_code"))}${I18N.t("js.saved_encrypted_on_the_server")}</p>`+bt('now',(I18N.t("js.sync_now")))+(c.m==='c'?bt('show',(I18N.t("js.show_my_code"))):'')+bt('off',(I18N.t("js.turn_off_on_this_device"))):("<p>"+I18N.t("js.your_positions_stay_only_in")+"</p>")+bt('w',(I18N.t("js.use_my_wallet_sign_no")))+bt('new',(I18N.t("js.generate_recovery_code")))+("<input id=\"pfSyC\" placeholder=\""+I18N.t("js.i_already_have_a_code")+"\" style=\"margin-top:12px;width:100%\">")+bt('use',(I18N.t("js.restore_with_this_code"))))+`<p id="pfSyM" style="margin-top:10px;font-size:12px;word-break:break-all"></p>`+bt('x',(I18N.t("js.close")))+`</div></div>`);
const el=$('pfSy'),say=m=>{$('pfSyM').textContent=m};
el.onclick=async e=>{e.stopPropagation();const k=e.target.closest('[data-s]'),a=k&&k.dataset.s;if(e.target===el||a==='x'){el.remove();return}if(!a)return;
try{if(a==='w'){say((I18N.t("js.confirm_the_signature_in_your_2")));await pfSyEnable(await pfSyWallet(),'w');el.remove()}
else if(a==='new'){const cd=pfGenCode();await pfSyEnable('c:'+pfNorm(cd),'c',cd);try{navigator.clipboard.writeText(cd)}catch(_){}say((I18N.t("js.your_code_2")+" ")+cd+(" "+I18N.t("js.keep_it_somewhere_safe_already")))}
else if(a==='use'){const cd=$('pfSyC').value;if(pfNorm(cd).length<20)throw new Error('Código incompleto');await pfSyEnable('c:'+pfNorm(cd),'c',cd,1);el.remove()}
else if(a==='now'){say('Sincronizando…');await pfPull();await pfPushNow(1);pfRepaint();say('Sincronizado às '+new Date().toLocaleTimeString('pt-BR'))}
else if(a==='show')say((I18N.t("js.your_code")+" ")+c.code);
else if(a==='off'){try{localStorage.removeItem('onshare.pf.sync')}catch(_){}PS.k=null;pfSyLbl();el.remove()}}catch(err){say(err.message||(I18N.t("js.error")))}}}
function pfMine(o){try{const e=(ArcWallet.getAccounts()[0]||'').toLowerCase(),s=window.ArcWalletSol&&ArcWalletSol.getAccount();return o===e||(s&&o===String(s))}catch(x){return false}}
function pfView(){const v=PF.view||'mine',W=(PF.W||[]).filter(p=>v==='all'||(v==='mine'?pfMine(p.src):p.src===v));PF.pos=((v==='all'||v==='mine')?(PF.M||[]):[]).concat(W);PF.H={};PF.pg=0}
function pfBarFill(){const e=$('pfBarX');if(!e)return;const w=pfLoad('onshare.pf.watch',[]),v=PF.view||'mine',sh=o=>o.slice(0,6)+'…'+o.slice(-4),ch=(k,x,on)=>`<button class="pfx-btn${on?' pri':''}" data-a="view" data-v="${k}">${x}</button>`;
e.innerHTML=`<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px">${(PF.M&&PF.M.length)||pfHasW()||w.length?'':("<b>"+I18N.t("js.empty_portfolio")+"</b>"+(" "+I18N.t("js.connect_your_wallet_watch_an")))}<span id="pfWs" style="font-size:12px;opacity:.8"></span><span style="flex:1"></span>${pfPubBtns()}<button class="pfx-btn" data-a="sync"><i class="fa-solid fa-cloud"></i> <span id="pfSyL">${I18N.t("js.sync")}</span></button><button class="pfx-btn" data-a="exp"><i class="fa-solid fa-download"></i> ${I18N.t("js.export")}</button><button class="pfx-btn" data-a="imp"><i class="fa-solid fa-upload"></i> ${I18N.t("js.import")}</button></div><div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px">${ch('mine',(I18N.t("js.my_wallet")),v==='mine')}${w.map(a=>ch(a,sh(a),v===a)+`<button class="pfx-btn" data-a="unwatch" data-v="${a}${I18N.t("js.title_remove")}</button>`).join('')}${w.length?ch('all',(I18N.t("js.all_3")),v==='all'):''}${w.includes(v)?`<button class="pfx-btn" data-a="share" data-v="${v}"><i class="fa-solid fa-link"></i> ${I18N.t("js.copy_link")}</button>`:''}<span style="flex:1"></span><input id="pfWi" placeholder="${I18N.t("js.watch_address_0x_or_solana")}" style="min-width:230px" onkeydown="if(event.key==='Enter')this.nextElementSibling.click()"><button class="pfx-btn" data-a="watch"><i class="fa-regular fa-eye"></i> ${I18N.t("js.watch")}</button></div>`;pfSyLbl()}
/* ── Portfólio PÚBLICO (opcional): quem publica assina com a carteira; qualquer um vê ao buscar a wallet. O custo NÃO é publicado. ── */
const PUBU=window.PF_PUBLIC_URL||'php/pf-public.php';let pfPubBusy=0;
const pfPubSt=()=>pfLoad('onshare.pf.pub',{});
const pfPosj=()=>JSON.stringify((PF.M||[]).filter(p=>p.n>0&&isFinite(p.n)).map(p=>({t:p.t,i:p.i,n:p.n,a:p.o.ct||''})).slice(0,300));
const pfPubN=()=>Object.keys(PFW.pub||{}).filter(o=>pfSrc().includes(o)).reduce((s,o)=>s+(PFW.pub[o]||[]).length,0);
async function pfPubGet(o){if(!/^0x[0-9a-f]{40}$/i.test(o)||pfMine(o))return;try{const r=await fetch(PUBU+'?a='+o.toLowerCase(),{cache:'no-store',signal:AbortSignal.timeout(10000)});PFW.pub=PFW.pub||{};if(r.status===200){const j=await r.json();PFW.pub[o]=Array.isArray(j.pos)?j.pos:[]}else if(r.status===404)delete PFW.pub[o]}catch(e){}}
function pfPubBtns(){let ac='';try{ac=String((window.ArcWallet&&ArcWallet.getAccounts()[0])||'').toLowerCase()}catch(e){}if(!ac)return'';const on=pfPubSt().addr===ac;return on?("<button class=\"pfx-btn\" data-a=\"pub\" title=\""+I18N.t("js.publish_again_with_current_positions")+"\">"+"<i class=\"fa-solid fa-globe\">"+"</i>"+" "+I18N.t("js.update_public")+"</button>"+"<button class=\"pfx-btn\" data-a=\"pubdel\" title=\""+I18N.t("js.stop_showing_your_portfolio_to")+"\">"+"Despublicar"+"</button>"):("<button class=\"pfx-btn\" data-a=\"pub\" title=\""+I18N.t("js.anyone_who_looks_up_your")+"\">"+"<i class=\"fa-solid fa-globe\">"+"</i>"+" "+I18N.t("js.make_public")+"</button>")}
async function pfPubDo(act){if(pfPubBusy)return;pfPubBusy=1;try{const pr=window.ArcWallet&&ArcWallet.getProvider(),ac=String((window.ArcWallet&&ArcWallet.getAccounts()[0])||'').toLowerCase();if(!pr||!ac)throw new Error('Conecte a carteira EVM primeiro');
let posj='[]';if(act==='pub'){posj=pfPosj();const n=JSON.parse(posj).length;if(!n)throw new Error('Adicione posições ao portfólio antes de publicar');if(pfPubSt().addr!==ac&&!confirm((I18N.t("js.publish_your")+" ")+n+(" "+I18N.t("js.positions_ticker_issuer_amount_and")+" ")+ac.slice(0,6)+'…'+ac.slice(-4)+(I18N.t("js.the_purchase_cost_is_not"))))return}
else if(!confirm((I18N.t("js.remove_your_public_portfolio_anyone"))))return;
const ts=Math.floor(Date.now()/1000),bh=a=>[...new Uint8Array(a)].map(b=>b.toString(16).padStart(2,'0')).join(''),enc=new TextEncoder(),h=bh(await crypto.subtle.digest('SHA-256',enc.encode(posj)));
const msg='Onshare - '+(act==='del'?'remover portfolio publico':'publicar portfolio')+'\nCarteira: '+ac+'\nConteudo (sha256): '+h+'\nData (unix): '+ts+'\nEsta assinatura nao envia transacao e nao custa gas.';
pfWs((I18N.t("js.waiting_for_the_signature_in")));const sig=await pr.request({method:'personal_sign',params:['0x'+bh(enc.encode(msg)),ac]});
pfWs((I18N.t("js.sending")));const r=await fetch(PUBU,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({act,addr:ac,ts,posj,sig:String(sig)})});let j={};try{j=await r.json()}catch(e){}
if(r.status!==200)throw new Error(r.status===400&&j.error==='clock'?'O relógio do seu computador está fora de hora. Ajuste e tente de novo.':r.status===409?'Tente de novo em alguns segundos.':r.status===429?'Muitas tentativas. Espere um pouco.':r.status===403?'Assinatura não confere com a carteira conectada.':'Servidor indisponível ('+r.status+')');
pfPut('onshare.pf.pub',act==='pub'?{addr:ac,at:Date.now(),n:JSON.parse(posj).length}:{});pfBarFill();pfWs(act==='pub'?(I18N.t("js.public_portfolio_active_anyone_who")):(I18N.t("js.public_portfolio_removed")))}
catch(e){pfWs(e&&(e.code===4001||/reject|denied|cancel/i.test(String(e.message)))?'Assinatura cancelada.':(e&&e.message)||(I18N.t("js.couldn_t_publish")))}finally{pfPubBusy=0}}
function pfBar(){$('pfBody').insertAdjacentHTML('afterbegin','<div id="pfBarX" class="pfx-note"></div>');pfBarFill()}
(function(){try{const x=new URLSearchParams(location.search).get('watch'),ad=/^0x[0-9a-fA-F]{40}$/.test(x||'')?x.toLowerCase():/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x||'')?x:null;if(!ad)return;const w=pfLoad('onshare.pf.watch',[]);if(!w.includes(ad)){w.push(ad);pfPut('onshare.pf.watch',w);const m=pfLoad('onshare.pf.m',{});m.w=Date.now();pfPut('onshare.pf.m',m)}PF.view=ad;window.addEventListener('load',()=>{try{show('Portfolio')}catch(e){}})}catch(e){}})();
function pfExp(){const u=URL.createObjectURL(new Blob([JSON.stringify({v:1,pos:pfLoad(PFK.v,[]).filter(x=>!x.d)})],{type:'application/json'})),a=document.createElement('a');a.href=u;a.download='onshare-portfolio.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),1e3)}
function pfImp(){const i=document.createElement('input');i.type='file';i.accept='application/json';i.onchange=()=>{const f=i.files[0];if(!f)return;f.text().then(x=>{const d=JSON.parse(x),a=(d.pos||[]).filter(z=>z&&ST&&z.t&&IS[z.i]&&+z.n>0).slice(0,500);PF.tomb=PF.tomb||[];PF.M.forEach(p=>PF.tomb.push({u:p.u,d:1,ts:Date.now()}));PF.M=a.map(z=>pfMk(z.t,z.i,+z.n,+z.c||0,undefined,undefined,z.a));pfView();pfSave();PF.H={};pf()}).catch(()=>alert((I18N.t("js.invalid_file"))))};i.click()}
function pfStat(){const P=PF.pos;let tot=0,cost=0,qc=0,qt=0,d24=0,prem=0,ok=0,best=null;P.forEach(p=>{const v=p.n*p.px;tot+=v;cost+=p.n*p.cost;/* entra em 24h, lucro/prejuízo e melhor posição: posição cotada ou com preço indicativo; sem nenhum dos dois o preço é o custo digitado */if(p.q||p.ind){qc+=p.n*p.cost;qt+=v;d24+=v-v/(1+p.ch/100)}prem+=p.o.prem*v;if(p.o.ok)ok++;const pl=(p.px/p.cost-1)*100;if((p.q||p.ind)&&(!best||pl>best.pl))best={p,pl}});
return{P:P.filter(p=>p.q||p.ind).length,tot,cost,pnl:qt-qc,pnlp:qc?(qt/qc-1)*100:0,costQ:qc,nq:P.filter(p=>!p.q&&!p.ind).length,d24,prem:tot?prem/tot:0,ok,n:P.length,under:new Set(P.map(p=>p.t)).size,iss:new Set(P.map(p=>p.i)).size,best}}
function pfHist(){const k=PF.rng;if(PF.H[k])return PF.H[k];const c=PFR[k],S=pfStat(),now=Date.now();let sn=PF.view==='mine'?pfSnaps().filter(x=>x[0]>=now-c.span*864e5):[];
if(sn.length>150){const st=Math.ceil(sn.length/150);sn=sn.filter((_,i)=>i%st===0)}
let a=sn.map(x=>x[1]),T=sn.map(x=>x[0]),sp=sn.map(x=>x[2]||0);a.push(S.tot);T.push(now);sp.push(PFX.SPY?PFX.SPY.px:0);
if(a.length<2){a=[S.tot,S.tot];T=[now-1,now];sp=[0,0]}
const s0=sp.find(v=>v>0),b=sp.map((v,i)=>v&&s0?a[0]*v/s0:a[i]);PF.TS=PF.TS||{};PF.TS[k]=T;return PF.H[k]={a,b}}
function pfLbl(i,n){const c=PFR[PF.rng],T=PF.TS&&PF.TS[PF.rng],d=T&&T[i]?new Date(T[i]):new Date(Date.now()-(n-1-i)/(n-1)*c.span*864e5);return PF.rng==='1D'?d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'}):d.toLocaleDateString('pt-BR',{day:'2-digit',month:'short'}).replace('.','')}
function pfWalk(){return[0,0]}
function pfSpark(arr,up,sid){const id=sid||('pfs'+(pfU++)),w=120,h=44,mn=Math.min(...arr),mx=Math.max(...arr),d=arr.map((v,i)=>(i?'L':'M')+(i/(arr.length-1)*w).toFixed(1)+','+(h-4-(v-mn)/(mx-mn||1)*(h-8)).toFixed(1)).join(''),c=up?'var(--ok)':'var(--danger)';
return`<svg class="pfx-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:${c};stop-opacity:.3"/><stop offset="1" style="stop-color:${c};stop-opacity:0"/></linearGradient></defs><path d="${d}L${w},${h}L0,${h}Z" fill="url(#${id})"/><path d="${d}" fill="none" style="stroke:${c}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`}
function pfCount(el,to,fn){const t0=performance.now();(function f(t){const k=Math.min(1,(t-t0)/900),e=1-Math.pow(1-k,3);el.textContent=fn(to*e);if(k<1)requestAnimationFrame(f)})(t0)}
const PFF={usd:usd,sg:sg,int:n=>String(Math.round(n)),pc:pc};

function pfKpi(anim){const S=pfStat(),h=pfHist().a,ch=(h[h.length-1]/h[0]-1)*100,K=[
{ic:'fa-wallet',a:'--lime',l:(I18N.t("js.total_value")),n:S.tot,f:'usd',b:pc(ch),bc:ch>=0?'ok':'bad',bi:ch>=0?'fa-arrow-trend-up':'fa-arrow-trend-down',sp:h.filter((_,i)=>i%Math.ceil(h.length/24)===0),up:ch>=0,fl:(I18N.t("js.24h_change")),fr:sg(S.d24),fc:S.d24>=0?'up':'dn'},
{ic:S.pnl>=0?'fa-arrow-trend-up':'fa-arrow-trend-down',a:S.pnl>=0?'--ok':'--danger',l:(I18N.t("js.profit_loss")),n:S.pnl,f:'sg',b:pc(S.pnlp),bc:S.pnl>=0?'ok':'bad',bi:'fa-percent',sp:pfWalk('pnl',S.pnl>=0),up:S.pnl>=0,fl:S.nq?(I18N.t("js.cost_of_quoted")):(I18N.t("js.total_cost")),fr:usd(S.nq?S.costQ:S.cost),fc:''},
{ic:'fa-layer-group',a:'--pink',l:(I18N.t("js.underlying_assets")),n:S.under,f:'int',b:S.n+(" "+I18N.t("js.positions_2")),bc:'blue',bi:'fa-bars-staggered',sp:pfWalk('und',true),up:true,fl:(I18N.t("js.issuers")),fr:S.iss+(" "+I18N.t("js.issuer_s")),fc:''},
{ic:'fa-satellite-dish',a:'--warn',l:(I18N.t("js.quoted_positions")),n:S.P?S.P:0,f:'int',b:'on-chain',bc:'warn',bi:'fa-link',sp:pfWalk(),up:true,fl:(I18N.t("js.best_position")),fr:S.best?S.best.p.t+' '+pc(S.best.pl):'—',fc:S.best&&S.best.pl>=0?'up':'dn'}];
pfH($('pfKpi'),anim).html=K.map((k,i)=>`<div class="pfx-card pfx-kpi" style="--a:var(${k.a});--d:${i}"><div class="pfx-kpi-top"><span class="pfx-ico" style="--a:var(${k.a})"><i class="fa-solid ${k.ic}"></i></span><span class="pfx-badge ${k.bc}"><i class="fa-solid ${k.bi}"></i> ${k.b}</span></div><div class="pfx-kpi-lbl">${k.l}</div><div class="pfx-kpi-mid"><span class="pfx-num" data-to="${k.n}" data-f="${k.f}">${PFF[k.f](k.n)}</span>${pfSpark(k.sp,k.up,'pfsk'+i)}</div><div class="pfx-kpi-ft"><span>${k.fl}</span><b class="${k.fc}">${k.fr}</b></div></div>`).join('');
if(anim)document.querySelectorAll('#pfKpi .pfx-num').forEach(e=>pfCount(e,+e.dataset.to,PFF[e.dataset.f]))}

function pfHead(){const S=pfStat(),{a,b}=pfHist(),d=a[a.length-1]-a[0],p=(a[a.length-1]/a[0]-1)*100,bp=(b[b.length-1]/b[0]-1)*100;
pfH($('pfHero'),0).html=`<div><div class="big">${usd(S.tot)}</div><small><b class="${d>=0?'up':'dn'}"><i class="fa-solid fa-caret-${d>=0?'up':'down'}"></i> ${sg(d)} (${pc(p)})</b> · ${PFR[PF.rng].lb}${PF.bench?` · SPY ref. ${pc(bp)}`:''}</small></div><div class="pfx-leg"><button class="pfx-lg" style="--c:var(--lime)" disabled><i></i>${I18N.t("js.portfolio")}</button><button class="pfx-lg ${PF.bench?'':'off'}" style="--c:var(--pink)" data-a="bench"><i></i>${I18N.t("js.spy_reference")}</button></div>`;
pfH($('pfLive'),0).html=`<i></i> Cotado · ${new Date().toLocaleTimeString('pt-BR')}`}

function pfChart(anim){const el=$('pfChart');if(!el||!el.clientWidth)return;const {a,b}=pfHist(),W=el.clientWidth,H=el.clientHeight||300,m={l:52,r:16,t:16,b:28},iw=W-m.l-m.r,ih=H-m.t-m.b,all=PF.bench?a.concat(b):a,n=a.length;
let mn=Math.min(...all),mx=Math.max(...all);const pad=(mx-mn||1)*.14;mn-=pad;mx+=pad;
const X=i=>m.l+i/(n-1)*iw,Y=v=>m.t+(1-(v-mn)/(mx-mn))*ih;
const path=arr=>{const P=arr.map((v,i)=>[X(i),Y(v)]);let d='M'+P[0][0].toFixed(1)+','+P[0][1].toFixed(1);for(let i=0;i<P.length-1;i++){const p0=P[i-1]||P[i],p1=P[i],p2=P[i+1],p3=P[i+2]||p2;d+=`C${(p1[0]+(p2[0]-p0[0])/6).toFixed(1)},${(p1[1]+(p2[1]-p0[1])/6).toFixed(1)} ${(p2[0]-(p3[0]-p1[0])/6).toFixed(1)},${(p2[1]-(p3[1]-p1[1])/6).toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`}return d};
let g='',xl='';for(let k=0;k<5;k++){const v=mn+(mx-mn)*k/4,y=Y(v);g+=`<line class="pfx-grid-l" x1="${m.l}" x2="${W-m.r}" y1="${y}" y2="${y}"/><text class="pfx-ax" x="${m.l-10}" y="${y+4}" text-anchor="end">${usdc(v)}</text>`;const i=Math.round(k*(n-1)/4);xl+=`<text class="pfx-ax" x="${X(i)}" y="${H-6}" text-anchor="${k?k==4?'end':'middle':'start'}">${pfLbl(i,n)}</text>`}
const line=path(a),up=a[n-1]>=a[0];
pfH(el,anim).html=`<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="pfg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--lime);stop-opacity:.32"/><stop offset="1" style="stop-color:var(--lime);stop-opacity:0"/></linearGradient></defs>${g}${xl}<path class="pfx-area${anim?'':' st'}" d="${line}L${X(n-1)},${m.t+ih}L${X(0)},${m.t+ih}Z" fill="url(#pfg)"/>${PF.bench?`<path class="pfx-bench" d="${path(b)}"/>`:''}<path class="pfx-line" id="pfLine" d="${line}"/><line class="pfx-cross" y1="${m.t}" y2="${m.t+ih}"/><circle class="pfx-dot" r="6" style="stroke:var(--lime)"/><circle class="pfx-dot pfx-dot2" r="4.5" style="stroke:var(--pink)"/><circle cx="${X(n-1)}" cy="${Y(a[n-1])}" r="4" fill="${up?'var(--ok)':'var(--danger)'}"/></svg><div class="pfx-tip"></div>`;
if(anim){PF.animUntil=Date.now()+1500;const ln=$('pfLine'),L=ln.getTotalLength();ln.style.strokeDasharray=L;ln.style.strokeDashoffset=L;ln.getBoundingClientRect();ln.classList.add('draw');ln.style.strokeDashoffset=0;setTimeout(()=>{ln.style.strokeDasharray='none'},1300)}
const tip=el.querySelector('.pfx-tip'),cr=el.querySelector('.pfx-cross'),d1=el.querySelector('.pfx-dot'),d2=el.querySelector('.pfx-dot2');
const mv=e=>{const rc=el.getBoundingClientRect(),x=(e.clientX-rc.left)*(W/rc.width);const i=Math.max(0,Math.min(n-1,Math.round((x-m.l)/iw*(n-1))));PF.hover=1;cr.setAttribute('x1',X(i));cr.setAttribute('x2',X(i));cr.style.opacity=1;d1.setAttribute('cx',X(i));d1.setAttribute('cy',Y(a[i]));d1.style.opacity=1;if(PF.bench){d2.setAttribute('cx',X(i));d2.setAttribute('cy',Y(b[i]));d2.style.opacity=1}
const ch=(a[i]/a[0]-1)*100;tip.innerHTML=`<div class="d">${pfLbl(i,n)}</div><div><span>${I18N.t("js.portfolio")}</span><b>${usd(a[i])}</b></div>${PF.bench?`<div><span>SPY ref.</span><b>${usd(b[i])}</b></div>`:''}<div><span>${I18N.t("js.since_inception")}</span><b class="${ch>=0?'up':'dn'}">${pc(ch)}</b></div>`;tip.style.opacity=1;tip.style.left=Math.min(Math.max(X(i)/W*rc.width,80),rc.width-80)+'px'};
const lv=()=>{PF.hover=0;cr.style.opacity=0;d1.style.opacity=0;d2.style.opacity=0;tip.style.opacity=0};
el.onpointermove=mv;el.onpointerdown=mv;el.onpointerleave=lv}

function pfGroups(){const g={};PF.pos.forEach(p=>{const k=PF.grp==='t'?p.t:PF.grp==='i'?p.i:p.o.chain,x=g[k]||(g[k]={k,v:0,name:PF.grp==='t'?p.t:PF.grp==='i'?p.o.name:p.o.chain,col:PF.grp==='t'?pfCol(p.t):p.o.col});x.v+=p.n*p.px});return Object.values(g).sort((a,b)=>b.v-a.v)}
function pfHi(k){const G=pfGroups(),T=G.reduce((s,x)=>s+x.v,0),c=$('pfDc');document.querySelectorAll('#pfDonut circle[data-k]').forEach(s=>{const on=k&&s.dataset.k===k;s.style.strokeWidth=on?'28':'22';s.style.opacity=k&&!on?'.3':'1'});document.querySelectorAll('.pfx-dr').forEach(r=>r.classList.toggle('on',r.dataset.k===k));const x=G.find(g=>g.k===k);
c.innerHTML=x?`<b>${fm(x.v/T*100,1)}%</b><span>${x.name}</span>`:`<b>${usdc(T)}</b><span>${I18N.t("js.total_allocated")}</span>`}
function pfDonut(anim){const G=pfGroups(),T=G.reduce((s,x)=>s+x.v,0)||1,R=76,C=2*Math.PI*R;let off=0;
const segs=G.map(x=>{const len=Math.max(0,x.v/T*C-4),o=off;off+=x.v/T*C;return`<circle data-k="${x.k}" cx="100" cy="100" r="${R}" stroke-width="22" stroke="${x.col}" stroke-linecap="butt" stroke-dasharray="${anim?'0 '+C:len+' '+(C-len)}" data-len="${len}" stroke-dashoffset="${-o}"/>`}).join('');
pfH($('pfDonut'),anim).html=`<svg viewBox="0 0 200 200"><circle class="bg" cx="100" cy="100" r="${R}" stroke-width="22"/>${segs}</svg><div class="pfx-dc" id="pfDc"></div>`;
pfH($('pfLegend'),anim).html=G.map(x=>`<div class="pfx-dr" data-k="${x.k}"><i style="background:${x.col}"></i><span>${x.name}</span><span class="p">${fm(x.v/T*100,1)}%</span><b>${usd(x.v)}</b></div>`).join('');
if(anim)requestAnimationFrame(()=>requestAnimationFrame(()=>document.querySelectorAll('#pfDonut circle[data-k]').forEach(s=>{const l=+s.dataset.len;s.style.strokeDasharray=l+' '+(C-l)})));pfHi(null);
const on=k=>{PF.dh=k?1:0;pfHi(k)};document.querySelectorAll('#pfDonut circle[data-k],.pfx-dr').forEach(e=>{e.onmouseenter=()=>on(e.dataset.k);e.onmouseleave=()=>on(null)})}

function pfRows(){const S=pfStat(),K={t:r=>r.p.t,i:r=>r.p.o.name,n:r=>r.p.n,px:r=>r.p.px,v:r=>r.v,ch:r=>r.p.ch,pl:r=>r.pl,w:r=>r.w};
const rows=PF.pos.filter(p=>PF.flt==='all'||p.i===PF.flt).map(p=>{const v=p.n*p.px;return{p,v,pl:p.n*(p.px-p.cost),plp:(p.px/p.cost-1)*100,w:S.tot?v/S.tot*100:0}}).sort((x,y)=>{const a=K[PF.sk](x),b=K[PF.sk](y);return(a>b?1:a<b?-1:0)*PF.sd});return rows}
function pfTable(){try{if(window.__stMultLoad)window.__stMultLoad(PF.pos.map(p=>p.o.ct||p.addr).filter(Boolean))}catch(e){}const rows=pfRows(),pages=Math.max(1,Math.ceil(rows.length/PF.per));PF.pg=Math.min(PF.pg,pages-1);const s=PF.pg*PF.per,vis=rows.slice(s,s+PF.per),mxw=Math.max(...rows.map(r=>r.w),1);
const th=(k,t,r)=>`<th class="${r?'r ':''}${PF.sk===k?'on':''}" data-a="sort" data-v="${k}">${t}<i class="fa-solid ${PF.sk===k?(PF.sd>0?'fa-arrow-up':'fa-arrow-down'):'fa-sort'}"></i></th>`;
pfH($('pfTbl'),0).html=vis.length?`<table class="pfx-t"><thead><tr>${th('t',(I18N.t("js.asset")))}${th('i',(I18N.t("js.issuer")))}${th('n',(I18N.t("js.qty")),1)}${th('px',(I18N.t("js.price")),1)}${th('v',(I18N.t("js.value")),1)}${th('ch','24h',1)}${th('pl',(I18N.t("js.p_l")),1)}${th('w',(I18N.t("js.weight")))}<th>${I18N.t("js.status")}</th><th class="r">${I18N.t("js.stock_2")}</th></tr></thead><tbody>${vis.map(r=>{const p=r.p,nq=p.ind?(I18N.t("js.indicative_price"))+p.ind+(I18N.t("js.not_the_portfolio_s_on")):(I18N.t("js.no_on_chain_quote_the")),eq=window.__stMultEq?window.__stMultEq(p.o.ct||p.addr,p.i,p.n):null,fl=p.fl?(p.fl>0?'pfx-flash-up':'pfx-flash-dn')+(PF.tp?'2':''):'';return`<tr><td><div class="pfx-as">${pfAv(p.t)}<div><b>${p.t}</b><small>${ST[p.t][0]}</small></div></div></td><td><div class="pfx-is"><i style="background:${p.o.col}"></i><div>${p.o.name}<small>${p.o.chain}</small></div></div></td><td class="r m">${fm(p.n,2)}${eq?window.__stMultEqHtml(eq):''}</td><td class="r m ${fl}">${usd(p.px)}${p.q?'':p.ind?("<br>"+I18N.t("js.small_title_indicative_price"))+p.ind+(I18N.t("js.the_portfolio_found_no_vetted")+"</small>"):("<br>"+("<small title=\""+I18N.t("js.no_on_chain_quote_this")+"\">")+I18N.t("js.reported_cost")+"</small>")}</td><td class="r m"><b>${usd(r.v)}</b></td>${(p.q||p.ind)?`<td class="r">${p.q||p.hs?`<span class="pfx-badge ${p.ch>=0?'ok':'bad'}"><i class="fa-solid fa-caret-${p.ch>=0?'up':'down'}"></i> ${pc(p.ch)}</span>`:("<span class=\"m\" title=\""+I18N.t("js.the_app_is_still_collecting")+"\">"+"—"+"</span>"+"<br>"+"<small>"+"coletando"+"</small>")}</td><td class="r m ${r.pl>=0?'up':'dn'}"${p.ind?(" "+I18N.t("js.title_calculated_with_an_indicative")):''}>${p.nc?'—':sg(r.pl)}<br><small>${p.nc?(I18N.t("js.no_cost")):pc(r.plp)}</small></td>`:`<td class="r m" title="${nq}">—</td><td class="r m" title="${nq}">—<br><small>${p.ind?'indicativo':(I18N.t("js.no_quote"))}</small></td>`}<td><div class="pfx-w"><span><i style="width:${r.w/mxw*100}%"></i></span><em>${fm(r.w,1)}%</em></div></td><td>${p.o.ok?("<span class=\"pfx-badge ok\">"+"<i class=\"fa-solid fa-circle-check\">"+"</i>"+" "+I18N.t("js.official")+"</span>"):("<span class=\"pfx-badge warn\">"+"<i class=\"fa-solid fa-triangle-exclamation\">"+"</i>"+" "+I18N.t("js.check")+"</span>")}</td><td class="r"><button class="pfx-dots" data-a="dots" data-v="${p.id}${I18N.t("js.aria_label_stocks")}<i class="fa-solid fa-ellipsis-vertical"></i></button></td></tr>`}).join('')}</tbody></table>`:("<div class=\"pfx-empty\">"+"<i class=\"fa-regular fa-folder-open\">"+"</i>"+I18N.t("js.no_positions_here_use_add")+"</div>");
PF.pos.forEach(p=>p.fl=0);
const ids=[...new Set(PF.pos.map(p=>p.i))];pfH($('pfChips'),0).html=`<button class="pfx-chip2 ${PF.flt==='all'?'on':''}${I18N.t("js.data_a_flt_data_v")}</button>`+ids.map(i=>`<button class="pfx-chip2 ${PF.flt===i?'on':''}" data-a="flt" data-v="${i}"><i class="c" style="background:${IS[i][8]}"></i>${IS[i][0]}</button>`).join('');
pfH($('pfPg'),0).html=`<span>Linhas:</span><select data-a="per">${[4,6,10].map(x=>`<option ${x===PF.per?'selected':''}>${x}</option>`).join('')}</select><span>${rows.length?s+1:0}–${Math.min(s+PF.per,rows.length)} de ${rows.length}</span><button data-a="pg" data-v="-1" ${PF.pg?'':'disabled'} aria-label="Anterior"><i class="fa-solid fa-chevron-left"></i></button><button data-a="pg" data-v="1" ${PF.pg<pages-1?'':'disabled'} ${I18N.t("js.aria_label_next")}<i class="fa-solid fa-chevron-right"></i></button>`}

function pfExpo(){const S=pfStat(),g={},ch={};PF.pos.forEach(p=>{(g[p.t]=g[p.t]||[]).push(p);const x=ch[p.o.chain]||(ch[p.o.chain]={v:0,c:p.o.col});x.v+=p.n*p.px});const sum=a=>a.reduce((s,p)=>s+p.n*p.px,0);
pfH($('pfEx'),0).html=Object.entries(g).sort((a,b)=>sum(b[1])-sum(a[1])).map(([t,a])=>{const sub=sum(a);return`<div class="pfx-ex"><div class="pfx-ex-h">${pfAv(t)}<div><b>${t}</b><small>${ST[t][0]}</small></div><div class="r"><b>${usd(sub)}</b><small>${fm(sub/S.tot*100,1)}${I18N.t("js.of_portfolio")}</small></div></div><div class="pfx-stack">${a.map(p=>`<span style="width:${p.n*p.px/sub*100}%;background:${p.o.col}" title="${p.o.name}"></span>`).join('')}</div><div class="pfx-chips">${a.map(p=>`<span class="pfx-chip"><i style="background:${p.o.col}"></i>${p.o.name} · ${usd(p.n*p.px)}</span>`).join('')}</div></div>`}).join('')||("<div class=\"pfx-empty\">"+I18N.t("js.no_positions")+"</div>");
const cs=Object.entries(ch).sort((a,b)=>b[1].v-a[1].v);pfH($('pfCh'),0).html=cs.map(([k,x])=>`<div class="pfx-bar-r"><div class="h"><b>${k}</b><span>${usd(x.v)} · ${fm(x.v/S.tot*100,1)}%</span></div><div class="t"><i style="width:${x.v/S.tot*100}%;background:${x.c}"></i></div></div>`).join('');
const top=Math.max(0,...Object.values(g).map(a=>sum(a)/S.tot*100)),lv=top<35?[(I18N.t("js.low")),'ok']:top<55?[(I18N.t("js.moderate")),'warn']:[(I18N.t("js.high")),'bad'];
pfH($('pfConc'),0).html=`<div class="h"><b>${I18N.t("js.concentration")}</b><span class="pfx-badge ${lv[1]}">${lv[0]} ${I18N.t("js.largest_asset")} ${fm(top,0)}%</span></div><div class="pfx-gauge"><i style="left:${Math.min(96,Math.max(4,top))}%"></i></div>`}

function pfAll(anim){pfHead();pfKpi(anim);pfChart(anim);pfDonut(anim);pfTable();pfExpo()}
function pfTick(){const v=$('viewPortfolio');if(!v||!v.classList.contains('active')||document.hidden||!PF.pos.length||PF.menu!==null)return;pfSyLbl();if(pfSrc().join()!==PFW.key||Date.now()-PFW.last>9e4)pfScan();else pfQuote()}
function pfMenuHide(){const m=$('pfMenu');if(m)m.style.display='none';PF.menu=null}
function pfPrev(){const q=+$('pmQ').value||0,c=+($('pmC')||{}).value||0;$('pmP').innerHTML=`<span>${c?usd(c)+' × '+fm(q,2):(I18N.t("js.on_chain_quote_when_saved"))}</span><b>${c?usd(c*q):'—'}</b>`}

function pf(){pfInit();const b=$('pfBody');
b.innerHTML=`<div class="pfx" id="pfRoot" data-tab="${PF.tab}"><div class="pfx-bar"><div class="pfx-tabs">${[['all','fa-table-cells-large',(I18N.t("js.overview"))],['po','fa-list',(I18N.t("js.positions"))],['ex','fa-sitemap',(I18N.t("js.exposure"))]].map(t=>`<button data-a="tab" data-v="${t[0]}" class="${PF.tab===t[0]?'on':''}"><i class="fa-solid ${t[1]}"></i>${t[2]}</button>`).join('')}</div><div class="pfx-actions"><span class="pfx-live" id="pfLive"></span><button class="pfx-btn" data-a="refresh"><i class="fa-solid fa-rotate"></i> ${I18N.t("js.refresh")}</button><button class="pfx-btn pri" data-a="add"><i class="fa-solid fa-plus"></i> ${I18N.t("js.add_position")}</button></div></div>
<div class="pfx-kpis" id="pfKpi"></div>
<div class="pfx-grid" data-s="ov"><div class="pfx-card" style="--d:4"><div class="pfx-head"><span class="pfx-ico"><i class="fa-solid fa-chart-line"></i></span><div class="grow"><h3>${I18N.t("js.portfolio_performance")}</h3><p>${I18N.t("js.consolidated_value_over_time_vs")}</p></div><div class="pfx-seg">${Object.keys(PFR).map(k=>`<button data-a="rng" data-v="${k}" class="${k===PF.rng?'on':''}">${k}</button>`).join('')}</div></div><div class="pfx-hero" id="pfHero"></div><div id="pfChart"></div></div>
<div class="pfx-card" style="--d:5;--a:var(--pink)"><div class="pfx-head"><span class="pfx-ico" style="--a:var(--pink)"><i class="fa-solid fa-chart-pie"></i></span><div class="grow"><h3>${I18N.t("js.allocation")}</h3><p>${I18N.t("js.capital_distribution")}</p></div><div class="pfx-seg">${[['t',(I18N.t("js.asset"))],['i',(I18N.t("js.issuer"))],['c',(I18N.t("js.network"))]].map(g=>`<button data-a="grp" data-v="${g[0]}" class="${PF.grp===g[0]?'on':''}">${g[1]}</button>`).join('')}</div></div><div class="pfx-donut" id="pfDonut"></div><div class="pfx-dl" id="pfLegend"></div></div></div>
<div class="pfx-card" data-s="po" style="--d:6"><div class="pfx-head"><span class="pfx-ico" style="--a:var(--ok)"><i class="fa-solid fa-table-list"></i></span><div class="grow"><h3>${I18N.t("js.my_positions")}</h3><p>${I18N.t("js.tokens_by_issuer_with_live")}</p></div></div><div class="pfx-tools" id="pfChips"></div><div class="pfx-tw" id="pfTbl"></div><div class="pfx-foot"><label class="pfx-sw"><input type="checkbox" data-a="dense" ${PF.dense?'checked':''}><span></span>Denso</label><div class="pfx-pg" id="pfPg"></div></div></div>
<div class="pfx-two" data-s="ex"><div class="pfx-card" style="--d:7"><div class="pfx-head"><span class="pfx-ico" style="--a:var(--warn)"><i class="fa-solid fa-sitemap"></i></span><div class="grow"><h3>${I18N.t("js.exposure_by_underlying_asset")}</h3><p>${I18N.t("js.consolidated_by_stock_not_by")}</p></div></div><div class="pfx-exl" id="pfEx"></div></div>
<div class="pfx-card" style="--d:8"><div class="pfx-head"><span class="pfx-ico" style="--a:var(--lime)"><i class="fa-solid fa-network-wired"></i></span><div class="grow"><h3>${I18N.t("js.exposure_by_network")}</h3><p>${I18N.t("js.where_your_tokens_live")}</p></div></div><div class="pfx-bars" id="pfCh"></div><div class="pfx-conc" id="pfConc"></div><p class="pfx-note">${I18N.t("js.buy_quote_via_pool_includes")}</p></div></div>
<div class="pfx-menu" id="pfMenu"><button data-a="m-swap"><i class="fa-solid fa-right-left"></i>${I18N.t("js.swap")}</button><button data-a="m-copy"><i class="fa-regular fa-copy"></i>${I18N.t("js.copy_contract")}</button><button class="del" data-a="m-del"><i class="fa-regular fa-trash-can"></i>${I18N.t("js.remove_position")}</button></div>
<div class="pfx-ov" id="pfMd"><div class="pfx-card pfx-md"><h3><i class="fa-solid fa-circle-plus" style="color:var(--lime)"></i> ${I18N.t("js.new_position")}</h3><p>${I18N.t("js.choose_the_asset_the_issuer")}</p><label>${I18N.t("js.asset")}</label><select id="pmT">${pfTk().map(t=>`<option>${t}</option>`).join('')}</select><label>${I18N.t("js.issuer")}</label><select id="pmI">${Object.entries(IS).map(([k,v])=>`<option value="${k}">${v[0]} · ${v[2]}</option>`).join('')}</select><label>${I18N.t("js.price_paid_per_unit_usd")}</label><input id="pmC" type="number" min="0" step="any" placeholder="${I18N.t("js.empty_current_price")}"><label>${I18N.t("js.amount")}</label><input id="pmQ" type="number" min="0.01" step="0.01" value="1"><div class="pfx-prev" id="pmP"></div><div class="row"><button class="pfx-btn" data-a="mclose">${I18N.t("js.cancel")}</button><button class="pfx-btn pri" data-a="msave"><i class="fa-solid fa-check"></i> ${I18N.t("js.add")}</button></div></div></div></div>`;
b.onclick=e=>{const t=e.target.closest('[data-a]'),a=t&&t.dataset.a,v=t&&t.dataset.v;if(a!=='dots')pfMenuHide();if(e.target.id==='pfMd')return $('pfMd').classList.remove('on');if(!t)return;
if(a==='tab'){PF.tab=v;$('pfRoot').dataset.tab=v;b.querySelectorAll('[data-a=tab]').forEach(x=>x.classList.toggle('on',x===t));requestAnimationFrame(()=>{pfChart(true);pfDonut(true)})}
else if(a==='rng'){PF.rng=v;b.querySelectorAll('[data-a=rng]').forEach(x=>x.classList.toggle('on',x===t));pfHead();pfChart(true)}
else if(a==='bench'){PF.bench=!PF.bench;pfHead();pfChart(false)}
else if(a==='grp'){PF.grp=v;b.querySelectorAll('[data-a=grp]').forEach(x=>x.classList.toggle('on',x===t));pfDonut(true)}
else if(a==='flt'){PF.flt=v;PF.pg=0;pfTable()}
else if(a==='sort'){PF.sd=PF.sk===v?-PF.sd:-1;PF.sk=v;pfTable()}
else if(a==='pg'){PF.pg+=+v;pfTable()}
else if(a==='refresh'){t.classList.add('spin');pfQuote().finally(()=>t.classList.remove('spin'))}
else if(a==='watch'){const x=($('pfWi').value||'').trim(),w=pfLoad('onshare.pf.watch',[]);let ad;if(/^0x[0-9a-fA-F]{40}$/.test(x))ad=x.toLowerCase();else if(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x))ad=x;else{pfWs((I18N.t("js.invalid_address")));return}if(!w.includes(ad))w.push(ad);pfPut('onshare.pf.watch',w);pfTouch('w');PF.view=ad;pfView();pfBarFill();pfAll(true);pfScan(1)}else if(a==='view'){PF.view=v;pfView();pfBarFill();pfAll(true);pfQuote()}else if(a==='unwatch'){pfPut('onshare.pf.watch',pfLoad('onshare.pf.watch',[]).filter(z=>z!==v));pfTouch('w');if(PF.view===v)PF.view='mine';PF.W=(PF.W||[]).filter(p=>p.src!==v);pfView();pfBarFill();pfAll(true)}else if(a==='share'){const u=location.origin+location.pathname+'?watch='+v;try{navigator.clipboard.writeText(u)}catch(_){}pfWs((I18N.t("js.link_copied")))}else if(a==='pub')pfPubDo('pub');else if(a==='pubdel')pfPubDo('del');else if(a==='sync')pfSyUi();else if(a==='exp')pfExp();else if(a==='imp')pfImp();else if(a==='add'){pfPrev();$('pfMd').classList.add('on')}
else if(a==='mclose')$('pfMd').classList.remove('on');
else if(a==='msave'){const q=+$('pmQ').value;if(q>0){PF.M.push(pfMk($('pmT').value,$('pmI').value,q,+$('pmC').value||0));if(PF.view!=='mine'&&PF.view!=='all')PF.view='mine';pfView();pfSave();pfQuote();PF.H={};if(!pfLoad('onshare.pf.sync',null)&&pfHasW()&&!PF.asked){PF.asked=1;setTimeout(()=>{if(confirm((I18N.t("js.save_your_manual_positions_to"))))pfSyUi()},400)}PF.flt='all';$('pfMd').classList.remove('on');pfAll(true)}}
else if(a==='dots'){const was=PF.menu==+v;pfMenuHide();if(was)return;PF.menu=+v;const m=$('pfMenu'),r=t.getBoundingClientRect();m.style.display='block';m.style.top=Math.min(r.bottom+4,innerHeight-160)+'px';m.style.left=Math.max(8,r.right-190)+'px';e.stopPropagation()}
else if(a&&a.startsWith('m-')){const id=b.__mid,p=PF.pos.find(x=>x.id===id);if(!p)return;if(a==='m-swap')mkSwap(p.t);else if(a==='m-copy'){try{navigator.clipboard.writeText(p.o.ct)}catch(_){}}else{if(p.src){const h=pfLoad('onshare.pf.hide',[]);h.push(p.src+p.addr);pfPut('onshare.pf.hide',h);pfTouch('h')}else PF.tomb.push({u:p.u,d:1,ts:Date.now()});PF.M=PF.M.filter(x=>x.id!==id);PF.W=(PF.W||[]).filter(x=>x.id!==id);pfView();pfSave();PF.H={};pfAll(false)}}};
b.addEventListener('click',e=>{const t=e.target.closest('[data-a=dots]');if(t)b.__mid=+t.dataset.v;},true);
b.onchange=e=>{const t=e.target,a=t.dataset.a;if(a==='per'){PF.per=+t.value;PF.pg=0;pfTable()}else if(a==='dense'){PF.dense=t.checked;$('pfRoot').classList.toggle('dense',PF.dense)}else if(t.id==='pmT'||t.id==='pmI'||t.id==='pmC')pfPrev()};
b.oninput=e=>{if(e.target.id==='pmQ'||e.target.id==='pmC')pfPrev()};
$('pfRoot').classList.toggle('dense',PF.dense);pfAll(true);pfBar();pfQuote();pfScan();pfSyBoot();
if(!PF.live){PF.live=1;setInterval(pfTick,30000);addEventListener('resize',()=>{const v=$('viewPortfolio');if(v&&v.classList.contains('active')&&PF.pos)pfChart(false)})}}

/* swap: comparador de rotas */
/* Comparador de rotas — cotações ON-CHAIN ao vivo (Pancake V3 na BNB Chain · Uniswap V3 na Ethereum e na Base · Uniswap V4 e V3 na Robinhood Chain).
   Painel montado uma vez; só a lista de linhas é atualizada (com debounce) pra não perder o foco do campo.
   window.rcLive (script "rc-live-script", mais abaixo) faz as cotações; sem ele, mostra "carregando". */
let rcTimer=0,rcSeq=0,rcTry=0,RCA=null;
function rcShell(){const tk=(window.rcTickers?window.rcTickers():[]).filter(Boolean);const list=tk.length?tk:Object.keys(ST);
$('routeCompare').innerHTML=`<div class="pfx-head"><span class="pfx-ico" style="--a:var(--pink)"><i class="fa-solid fa-route"></i></span><div class="grow"><h3>${I18N.t("js.best_route_across_issuers")}</h3><p>${I18N.t("js.how_much_you_receive_per")}</p></div><span class="pfx-badge warn">beta</span></div><div class="rc-body"><div class="rc-ctl"><select id="rcTk">${list.map(k=>`<option${k==='AAPL'?' selected':''}>${k}</option>`).join('')}</select><input id="rcAmt" type="number" min="0" step="any" value="500" title="${I18N.t("js.value_in_usd")}"></div><div id="rcInfo" class="rc-info" style="display:none"></div><div id="rcRows" style="display:contents"></div><p id="rcFoot" style="font-size:12px;color:var(--ink-faint);margin:10px 0 0">${I18N.t("js.quotes_read_straight_from_the")} <b>${I18N.t("js.click_an_option_to_apply")}</b> ${I18N.t("js.network_asset_and_equivalent_amount")}</p></div>`;
$('rcTk').onchange=()=>{rcManual();rc()};$('rcAmt').oninput=()=>{rcManual();rc()};rcInfo();$('rcRows').onclick=rcPickEv;$('rcRows').onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();rcPickEv(e)}}}
function rcRow(x,best){const ok=x.v===true?(I18N.t("js.verified_on_coingecko_2")):(I18N.t("js.not_verified"));
const cur=(()=>{try{const k=window.__swapNet&&window.__swapNet.key;if(!x.net||k!==x.net)return false;const st=k==='robinhood'?(window.__rhSwapState&&window.__rhSwapState()):(window.__bscSwapState&&window.__bscSwapState()),ad=st&&st.address;return !!(ad&&x.addr&&String(ad).toLowerCase()===String(x.addr).toLowerCase())}catch(e){return false}})();
return `<div class="rc-opt rc-pick ${best?'best':''}" data-net="${x.net||''}" data-t="${rcE(x.t)}" data-addr="${rcE(x.addr||'')}${I18N.t("js.role_button_tabindex_0_title")}<span><b style="color:${x.col}">●</b> ${x.name} <small style="color:var(--ink-faint)">· ${x.chain} · ${ok}${x.note?' · '+x.note:''}</small>${cur?(" "+"<span class=\"rc-tag\">"+I18N.t("js.in_the_swap")+"</span>"):''}</span><b style="font-family:var(--mono)">${fm(x.got,4)} ${x.t}</b></div>`}
function rcFail(x){return `<div class="rc-opt" style="opacity:.55"><span><b style="color:${x.col}">●</b> ${x.name} <small style="color:var(--ink-faint)">· ${x.chain} · ${x.reason}</small></span><b style="font-family:var(--mono)">—</b></div>`}
async function rcRun(){const rows=$('rcRows');if(!rows)return;const t=$('rcTk').value,a=+($('rcAmt').value||0),my=++rcSeq;
if(!(a>0)){rows.innerHTML='';return}
if(typeof window.rcLive!=='function'){if(rcTry++<24){rows.innerHTML=("<div class=\"rc-opt\">"+"<span>"+I18N.t("js.loading_quotes")+"</span>"+"</div>");setTimeout(rcRun,500)}else rows.innerHTML=("<div class=\"rc-opt\">"+"<span>"+I18N.t("js.couldn_t_load_the_quotes")+" "+"<a href=\"#\" onclick=\"window.rcRefresh();return false\">"+I18N.t("js.try_again")+"</a>"+"."+"</span>"+"</div>");return}
rows.innerHTML=("<div class=\"rc-opt\">"+"<span>"+I18N.t("js.quoting_in_the_pools")+"</span>"+"</div>");
const paint=(res,total)=>{const ok=res.filter(x=>x.got>0).sort((x,y)=>y.got-x.got),bad=res.filter(x=>!(x.got>0));
rows.innerHTML=ok.map((x,i)=>rcRow({...x,t},i===0&&ok.length>1&&res.length>=total)).join('')+bad.map(rcFail).join('')+(res.length<total?`<div class="rc-opt" style="opacity:.6"><span>${I18N.t("js.quoting_more_pools")}${res.length}/${total})</span></div>`:'')};
let res;try{res=await window.rcLive(t,a,(part,total)=>{if(my===rcSeq)paint(part,total)})}catch(e){if(my===rcSeq)rows.innerHTML=`<div class="rc-opt"><span>${I18N.t("js.quote_failed_2")} ${String((e&&e.message)||e).slice(0,160)}</span></div>`;return}
if(my!==rcSeq)return;
paint(res,res.length)}
function rc(){const box=$('routeCompare');if(!box)return;if(!$('rcRows'))rcShell();clearTimeout(rcTimer);rcTimer=setTimeout(rcRun,350)}
window.rcRefresh=function(){const b=$('routeCompare');if(b)b.innerHTML='';rcTry=0;rc()};
/* ---- sincronização automática com o formulário de swap (ativo + valor digitado) ----
   O swap (Robinhood ou BNB) chama window.rcSync via script "rc-auto-bridge". Editar o ativo ou o valor
   aqui à mão continua funcionando (modo manual); digitar de novo no swap volta a sobrescrever. */
const rcE=x=>String(x).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const rcN=(n,d)=>Number(n).toLocaleString('pt-BR',{maximumFractionDigits:d});
function rcInfo(){const el=$('rcInfo');if(!el)return;
if(!RCA){el.style.display='none';el.innerHTML='';return}
el.style.display='flex';
el.innerHTML=RCA.manual?("<span>"+"✎ Modo manual"+"</span>"+"<button type=\"button\" id=\"rcResync\">"+I18N.t("js.sync_with_swap")+"</button>")
:("<span>"+I18N.t("js.automatic")+" ")+RCA.text+("</span>"+"<small>"+I18N.t("js.edit_to_adjust_by_hand")+"</small>");
const b=$('rcResync');if(b)b.onclick=()=>{if(window.__rcBridgeSync)window.__rcBridgeSync(true)}}
function rcManual(){if(RCA&&!RCA.manual){RCA.manual=true;rcInfo()}}
window.rcSync=function(q){if(!$('routeCompare'))return;if(!$('rcRows'))rcShell();
const sl=$('rcTk');
if(q.ticker){if(![...sl.options].some(o=>o.value===q.ticker)){const o=document.createElement('option');o.textContent=q.ticker;sl.appendChild(o)}sl.value=q.ticker}
const T=rcE(q.ticker||''),Y=rcE(q.paySym||'');let text;
if(q.sell)text=(I18N.t("js.you_are_selling")+" ")+T+(I18N.t("js.the_comparison_shows_the_buy"));
else if(!(q.pay>0))text=(I18N.t("js.enter_the_buy_amount_in"));
else if(q.usd>0){$('rcAmt').value=q.usd>=1?String(Math.round(q.usd*100)/100):String(Number(q.usd.toPrecision(2)));
text='pagando '+rcN(q.pay,6)+' '+Y+(q.approx?' ≈ US$ '+rcN(q.usd,2):'')}
else text=(I18N.t("js.couldn_t_convert")+" ")+rcN(q.pay,6)+' '+Y+(" "+I18N.t("js.to_us_adjust_the_amount"));
RCA={manual:false,text:text};rcInfo();rc()};
/* clique numa rota: troca a rede do swap, o ativo e o valor equivalente (window.rcPick, script "rc-auto-bridge") */
function rcPickEv(e){const r=e.target&&e.target.closest&&e.target.closest('.rc-opt[data-net]');if(!r||!r.dataset.net)return;
if(typeof window.rcPick!=='function')return;
window.rcPick({net:r.dataset.net,ticker:r.dataset.t,addr:r.dataset.addr,usd:+($('rcAmt').value||0)})}
window.rcFlash=function(m){const el=$('rcInfo');if(!el)return;el.style.display='flex';el.innerHTML='<span>'+rcE(m)+'</span>'};
let SW={};
window.swapDock=(slot,pick)=>{const sp=document.querySelector('.swap-split')||document.querySelector('.swap-card-wrap');if(!slot||!sp)return;if(!SW.e)SW={e:sp,p:sp.parentNode,n:sp.nextSibling};slot.appendChild(SW.e);if(pick)pick()};
window.swapUndock=()=>{const rcx=$('routeCompare');if(rcx)rcx.style.display='';if(SW.e&&SW.e.parentNode!==SW.p)SW.p.insertBefore(SW.e,SW.n&&SW.n.parentNode===SW.p?SW.n:null)};
document.addEventListener('click',e=>{const t=e.target.closest&&e.target.closest('.navtab');if(t&&t.dataset.view!=='mercado'&&t.dataset.view!=='stock')window.swapUndock()},true);
window.mkSwap=t=>{document.querySelector('.navtab[data-view=swapmock]').click();if(!$('rcRows'))rcShell();const sl=$('rcTk');if(sl&&[...sl.options].some(o=>o.value===t))sl.value=t;rc()};
/* navegação */
function show(v){const tv=$('view'+v);if(!tv)return;/* id inválido não pode apagar todas as views (tela em branco) */document.querySelectorAll('.view').forEach(x=>x.classList.remove('active'));tv.classList.add('active');document.querySelectorAll('.navtab').forEach(t=>t.classList.remove('active'));const nt=document.querySelector('.navtab[data-view='+v.toLowerCase()+']');if(nt)nt.classList.add('active');if(v==='Portfolio')pf()}
document.querySelector('.navtab[data-view=mercado]').addEventListener('click',()=>show('Mercado'));/* 'Mercado' = id da view (#viewMercado) e data-view; NÃO é texto — nunca passar por I18N.t */
document.querySelector('.navtab[data-view=portfolio]').addEventListener('click',()=>show('Portfolio'));
document.querySelectorAll('.navtab[data-view]').forEach(t=>{if(!/mercado|portfolio/.test(t.dataset.view))t.addEventListener('click',()=>{$('viewMercado').classList.remove('active');$('viewPortfolio').classList.remove('active')})});
(function(){const h=document.querySelector('#viewSwapMock .yield-hero');if(h&&!h.querySelector('.swx-info'))h.insertAdjacentHTML('beforeend','<div class="swx-info">'+[['fa-water',(I18N.t("js.real_pools")),(I18N.t("js.direct_liquidity_in_uniswap_v4"))],['fa-shield-halved',(I18N.t("js.simulation_before_sending")),(I18N.t("js.every_swap_is_simulated_first"))],['fa-eye',(I18N.t("js.read_only_quotes")),(I18N.t("js.read_only_quotes_desc"))]].map(x=>'<div class="pfx-card swx-i"><span class="pfx-ico"><i class="fa-solid '+x[0]+'"></i></span><div><b>'+x[1]+'</b><p>'+x[2]+'</p></div></div>').join('')+'</div>')})();
(function(){const rcEl=$('routeCompare'),sw=document.querySelector('#viewSwapMock .swap-card-wrap');if(rcEl&&sw&&rcEl.parentNode===sw.parentNode){const w=document.createElement('div');w.className='swap-split';rcEl.parentNode.insertBefore(w,rcEl);w.appendChild(sw);w.appendChild(rcEl)}})();
rc();show('Stock');/* aba inicial = Stock assets */
})();
