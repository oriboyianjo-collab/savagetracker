// ST-EMA-WARMUP regression tests A-I. Synthetic OHLC only; the CNBC fetch is mocked. No portfolio data.
import fs from 'fs';import vm from 'vm';import assert from 'assert';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const mini=fs.readFileSync(new URL('../mini-ema.js',import.meta.url),'utf8');
function loadMini(cfg){const storage=new Map();if(cfg)storage.set('portfolioTracker.miniEMA.v1',JSON.stringify(cfg));const window={};vm.runInNewContext(mini,{window,localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});return window.MiniEMA;}
const M=loadMini();
// ---- A: values() unchanged
assert.equal(JSON.stringify(M.values([1,2,3,4,5],3)),'[null,null,2,3,4]');
assert.equal(JSON.stringify(M.values([1,2,null,4,5,6,7],3)),'[null,null,null,null,null,5,6]');
console.log('PASS A values() seed and gap reset unchanged');
// ---- B: prefix equals values(full) on visible times; first visible value finite for n in 50/100/200
function fakeChart(){let all=[];const mk=()=>{let data=[];const s={setData(d){data=d;},update(d){data.push(d);},data:()=>data};all.push(s);return s;};return {all:()=>all,chart:{addLineSeries:mk,addAreaSeries:mk,addCandlestickSeries:mk,removeSeries(s){all=all.filter(x=>x!==s)},remove(){all=[]}}};}
const rnd=(()=>{let x=7;return()=>(x=(x*16807)%2147483647)/2147483647;})();
const closes=Array.from({length:900},(_,i)=>100+i*0.05+Math.sin(i/9)*5+rnd());
for(const n of [50,100,200]){
  const E=loadMini([{enabled:true,period:n},{enabled:false,period:null},{enabled:false,period:null},{enabled:false,period:null}]);
  const prefix=closes.slice(0,3*n),vis=closes.slice(3*n,3*n+120),el={id:'x'+n},F=fakeChart();
  E.attach(el,F.chart);E.setPrefix(el,prefix);const p=F.chart.addCandlestickSeries();
  p.setData(vis.map((close,time)=>({time,close})));
  const line=F.all().find(s=>s.__ctName==='EMA '+n),ref=E.values(prefix.concat(vis),n).slice(prefix.length);
  assert.ok(line,'line exists');assert.equal(line.data().length,vis.length);assert.ok(Number.isFinite(line.data()[0].value));
  assert.equal(line.data()[0].time,0);
  line.data().forEach((d,i)=>assert.ok(Math.abs(d.value-ref[i])<1e-9));
  // no prefix: line starts only after n visible bars (the bug)
  const F2=fakeChart(),el2={id:'y'+n};E.attach(el2,F2.chart);E.setPrefix(el2,[]);F2.chart.addCandlestickSeries().setData(vis.map((close,time)=>({time,close})));
  const nl=F2.all().find(s=>s.__ctName==='EMA '+n);if(n>vis.length)assert.equal(nl,undefined);else assert.equal(nl.data()[0].time,n-1);
}
console.log('PASS B prefix seeds EMA 50/100/200 at the first visible candle and matches values(full)');
// ---- load the real instBars pipeline out of index.html with a mocked feed
const a0=html.indexOf('const instCache = {}'),a1=html.indexOf('function instRangeBase'),a2=html.indexOf('\n',a1);
const b0=html.indexOf('const customRange='),b1=html.indexOf('\n',html.indexOf('const ivSet'));
assert.ok(a0>0&&a1>a0&&b0>0);
const TODAY='2026-12-01';let fetchLog=[],feed=null;
const ctx={console,Date,Math,Number,String,Promise,JSON,Intl,Set,Map,
 today:()=>TODAY,addDays:(ds,n)=>{const [y,m,d]=ds.split('-').map(Number);return new Date(Date.UTC(y,m-1,d+n)).toISOString().slice(0,10);},
 loadJ:()=>null,iq:()=>({date:TODAY,prev:100,price:101}),isTaseSec:()=>false,cnbcSymbol:s=>s,localStorage:{setItem(){}},barQ:[],barRunning:0,
 israelIndexMeta:()=>false,I18n:{p:(a,b)=>b,language:'en',locale:'en'},instSheet:null,
 fetchJSON:async url=>{fetchLog.push(url);const m=url.match(/bars\/[^/]+\/([^/]+)\/(\d{8})\d*\/(\d{8})\d*\/(adjusted|unadjusted)/);return {barData:{priceBars:feed(m[1],m[2],m[3])}};},
 MiniEMA:null,ChartTools:{lookback:()=>35}};
vm.createContext(ctx);
vm.runInContext(html.slice(a0,a2)+'\n;globalThis.__t={instBars,instBarFresh,instCache,instKey,instRangeBase,warmupFrom,warmupNeeded,maxLookbackBars,visibleBars,prefixCloses,IV_DEF};',ctx);
const T=ctx.__t;
const ymdOf=ms=>{const d=new Date(ms);return d.getUTCFullYear()+String(d.getUTCMonth()+1).padStart(2,'0')+String(d.getUTCDate()).padStart(2,'0');};
// synthetic daily feed: weekdays from 2024-01-01 to 2026-12-01, honouring the requested [from,to)
function dailyFeed(iv,from,to){const out=[];let c=100;for(let t=Date.UTC(2024,0,1);t<=Date.UTC(2026,11,1);t+=864e5){const dow=new Date(t).getUTCDay();if(dow===0||dow===6)continue;c+=Math.sin(t/1e9)+0.1;const y=ymdOf(t);if(y>=from&&y<to)out.push({tradeTime:y+'160000',tradeTimeinMills:t+21*3600e3,open:c-1,high:c+2,low:c-2,close:c,volume:1000});}return out;}
feed=dailyFeed;
const it={q:'SYN',sym:'SYN',n:'Synthetic',sec:false,type:'stock'};
function setCfg(periods){ctx.MiniEMA={config:periods.map(p=>({enabled:p>0,period:p>0?p:null}))};}
// ---- F: warmupFrom
assert.equal(T.warmupFrom('2026-01-01','1D',0),'2026-01-01');
const dd=(a,b)=>(Date.parse(a)-Date.parse(b))/864e5;
assert.equal(dd('2026-01-01',T.warmupFrom('2026-01-01','1D',600)),Math.ceil(600*1.7+14));
assert.equal(dd('2026-01-01',T.warmupFrom('2026-01-01','1W',600)),600*7+14);
assert.ok(dd('2026-01-01',T.warmupFrom('2026-01-01','1W',600))>dd('2026-01-01',T.warmupFrom('2026-01-01','1D',600))*3);
assert.equal(T.warmupFrom('1901-01-01','1W',600),'1900-01-01');
setCfg([50,100,200,0]);assert.equal(T.warmupNeeded('1D'),600);setCfg([0,0,0,0]);assert.equal(T.warmupNeeded('1D'),0);setCfg([100000,0,0,0]);assert.equal(T.warmupNeeded('1D'),750);
console.log('PASS F warmupFrom is interval aware (weeks vs days), capped at 750 bars, 0 when nothing enabled');
// ---- C: YTD split
setCfg([50,100,200,0]);
const pYTD=await T.instBars(it,'YTD','1D',0,{warm:true});const cY=T.instCache[T.instKey(it,'YTD','1D')];
const y0=Date.UTC(2026,0,1);
assert.ok(pYTD[0][0]<y0,'first pts is the prior-year close');assert.equal(ymdOf(pYTD[0][0]),'20251231');
assert.ok(pYTD.slice(1).every(p=>p[0]>=y0));
assert.ok(cY.full.length>pYTD.length&&cY.warmBars>=500);
assert.equal(cY.full[cY.warmBars][0],pYTD[0][0]);assert.ok(cY.full[cY.warmBars-1][0]<pYTD[0][0]);
assert.equal(cY.pts,pYTD);
assert.ok(fetchLog.length===1,'one request per key (no splitfix for non-security)');
// warm fetch used an earlier from-date than the short one
const warmFrom=fetchLog[0].match(/\/(\d{8})0+\//)[1];
fetchLog=[];delete T.instCache[T.instKey(it,'YTD','1D')];setCfg([0,0,0,0]);const pShort=await T.instBars(it,'YTD','1D');
const shortFrom=fetchLog[0].match(/\/(\d{8})0+\//)[1];assert.equal(shortFrom,'20251224');assert.ok(warmFrom<shortFrom);
assert.equal(JSON.stringify(pShort),JSON.stringify(pYTD),'visible YTD series identical with and without warm-up');
console.log('PASS C YTD: pts = prior year close + January onward, full has warm-up before it, visible series identical to the short build');
// ---- H: base unchanged
assert.equal(T.instRangeBase(it,'YTD',pYTD),pYTD[0][1]);assert.equal(T.instRangeBase(it,'YTD',pYTD),pShort[0][1]);
setCfg([50,100,200,0]);await T.instBars(it,'1Y','1D',0,{warm:true});const c1=T.instCache[T.instKey(it,'1Y','1D')];
setCfg([0,0,0,0]);delete T.instCache[T.instKey(it,'1Y','1D')];const p1s=await T.instBars(it,'1Y','1D');
assert.equal(JSON.stringify(c1.pts),JSON.stringify(p1s));assert.equal(T.instRangeBase(it,'1Y',c1.pts),T.instRangeBase(it,'1Y',p1s));assert.equal(T.instRangeBase(it,'1Y',c1.pts),c1.pts[0][1]);assert.notEqual(c1.pts[0][1],c1.full[0][1]);
console.log('PASS H range base / start price use pts[0], identical with and without warm-up (YTD, 1Y)');
// ---- D: custom range
setCfg([50,0,0,0]);const rng='CUSTOM:2026-03-02:2026-03-20';
const pc=await T.instBars(it,rng,'1D',0,{warm:true});const cc=T.instCache[T.instKey(it,rng,'1D')];
assert.ok(pc.length>5&&pc.every(p=>ymdOf(p[0])>='20260302'&&ymdOf(p[0])<='20260320'));assert.ok(cc.warmBars>=50&&ymdOf(cc.full[0][0])<'20260302');
setCfg([0,0,0,0]);delete T.instCache[T.instKey(it,rng,'1D')];assert.equal(JSON.stringify(await T.instBars(it,rng,'1D')),JSON.stringify(pc));
console.log('PASS D custom range: visible dates inside [from,to], warm-up before from, visible series unchanged');
// ---- E: MAX untouched
fetchLog=[];setCfg([50,100,200,0]);await T.instBars(it,'MAX','1D',0,{warm:true});assert.ok(/\/19000101/.test(fetchLog[0]));assert.equal(T.instCache[T.instKey(it,'MAX','1D')].warmAsked,0);
console.log('PASS E MAX: from-date stays 1900-01-01, no warm-up requested');
// ---- G: cache freshness / upgrade
setCfg([0,0,0,0]);delete T.instCache[T.instKey(it,'1Y','1D')];await T.instBars(it,'1Y','1D');const key=T.instKey(it,'1Y','1D'),short=T.instCache[key];
setCfg([200,0,0,0]);assert.equal(T.instBarFresh(short,it,'1Y','1D',0),true);assert.equal(T.instBarFresh(short,it,'1Y','1D',600),false,'short entry is stale for a warm request');
fetchLog=[];const pw=await T.instBars(it,'1Y','1D',0,{warm:true});assert.equal(fetchLog.length,1);const warm=T.instCache[key];
assert.equal(T.instBarFresh(warm,it,'1Y','1D',600),true);assert.equal(JSON.stringify(pw),JSON.stringify(short.pts));assert.ok(warm.full.length>warm.pts.length);
fetchLog=[];await T.instBars(it,'1Y','1D',0,{warm:true});assert.equal(fetchLog.length,0,'second warm call hits the cache');
await T.instBars(it,'1Y','1D');assert.equal(fetchLog.length,0);assert.equal(JSON.stringify(await T.instBars(it,'1Y','1D')),JSON.stringify(short.pts),'instBars still returns pts only');
// feed with too little history: asked once, not refetched forever
feed=(iv,f,t)=>dailyFeed(iv,'20260901',t);delete T.instCache[key];fetchLog=[];await T.instBars(it,'1Y','1D',0,{warm:true});await T.instBars(it,'1Y','1D',0,{warm:true});assert.equal(fetchLog.length,1);feed=dailyFeed;
console.log('PASS G cache: short entry stale for warm requests, warm entry fresh, pts never contains warm-up, short feed is not refetched');
// ---- K: Expand & tools (must-fix 1): compact 1D fetch WITHOUT lookback, then workspaceInstrument must still return a warm-up
const pick=(re)=>{const m=html.match(re);assert.ok(m,String(re));return m[0];};
const wsSrc=[html.slice(html.indexOf('async function workspaceInstrument('),html.indexOf('function volume(el,rows,source)')),pick(/^const SESSION_COLOR=.*$/m),html.slice(html.indexOf('function warmRows('),html.indexOf('// Add real off-hours')),html.slice(html.indexOf('function mergeSessions('),html.indexOf('function sessionsLegend(')),pick(/^function barRows\(.*$/m),pick(/^const valid=.*$/m),pick(/^const val=d=>.*$/m),pick(/^function ema\(a,n\).*$/m),pick(/^function macd\(a\).*$/m)].join('\n');
ctx.historyCoverage=()=>{};ctx.extendedRows=async()=>[];ctx.window={};ctx.RANGE_DAYS={'3M':91,'6M':183};ctx.colors=['#fff'];ctx.document={createElement:()=>({dataset:{}})};
vm.runInContext(wsSrc+'\n;globalThis.__w={workspaceInstrument,ema,macd,valid,val};',ctx);
const WS=ctx.__w;
// synthetic 5m regular-session feed (Dec = EST, UTC-5): 09:30-15:55 ET on weekdays 2026-11-16..2026-12-01
function intradayFeed(iv,from,to){const out=[];let c=200;for(let t=Date.UTC(2026,10,16);t<=Date.UTC(2026,11,1);t+=864e5){const dow=new Date(t).getUTCDay();if(dow===0||dow===6)continue;const y=ymdOf(t);if(!(y>=from&&y<to))continue;for(let m=9*60+30;m<16*60;m+=5){c+=Math.sin(m+t/1e8)*0.2;const hh=String(Math.floor(m/60)).padStart(2,'0'),mm=String(m%60).padStart(2,'0');out.push({tradeTime:y+hh+mm+'00',tradeTimeinMills:t+(m+300)*60e3,open:c-.1,high:c+.2,low:c-.2,close:c,volume:500});}}return out;}
const stk={q:'SYNI',sym:'SYNI',n:'Synthetic intraday',sec:false,type:'stock',stock:true};
feed=intradayFeed;
const ikey=T.instKey(stk,'1D','5M');
setCfg([0,0,0,0]);                                   // MiniEMA off: the compact fetch has need = 0 and no prefix
fetchLog=[];const compact=await T.instBars(stk,'1D','5M');assert.equal(fetchLog.length,1);
assert.equal(T.instCache[ikey].warmBars,0);assert.ok(compact.length>=70&&compact.length<=78,'one session of candles');
assert.ok(compact.every(p=>ymdOf(p[0])==='20251201'||ymdOf(p[0])==='20261201'));
const m1=await WS.workspaceInstrument(stk,'1D','5M','candle');
assert.equal(fetchLog.length,2,'tools open upgrades the short cache with one more request');
assert.ok(m1.warmup&&m1.warmup.values.length>=3*35&&m1.warmup.rows.length===m1.warmup.values.length,'non-empty warm-up for tools');
assert.equal(m1.series[0].data.length,compact.length,'visible candles stay one session');
assert.ok(m1.warmup.rows.at(-1).time<m1.series[0].data[0].time,'warm-up strictly before the first visible candle');
// emulate ChartTools.open: indicators on warm-up+visible, plotted on visible times (toData)
const Wn=m1.warmup.values.length,aAll=m1.warmup.values.concat(m1.series[0].data.map(d=>d.close));
const e20=WS.ema(aAll,20),mc=WS.macd(aAll),at0=Wn;
assert.ok(Number.isFinite(e20[at0]),'EMA 20 has a value at the first visible bar');assert.ok(Number.isFinite(mc.m[at0])&&Number.isFinite(mc.s[at0]),'MACD line and signal have a value at the first visible bar');
const noWarm=WS.ema(m1.series[0].data.map(d=>d.close),20);assert.equal(noWarm[0],null,'without warm-up the first visible bar had no EMA (the bug)');
// same request again, and a compact 1D fetch that is already warm enough: reused, no extra CNBC fetch
fetchLog=[];await WS.workspaceInstrument(stk,'1D','5M','candle');assert.equal(fetchLog.length,0,'warm-enough cache reused');
setCfg([50,0,0,0]);delete T.instCache[ikey];fetchLog=[];await T.instBars(stk,'1D','5M',0,{warm:true});assert.equal(fetchLog.length,1);
await WS.workspaceInstrument(stk,'1D','5M','candle');assert.equal(fetchLog.length,1,'MiniEMA-on compact warm fetch (150 bars) already covers tools (105): no second fetch');
// expand handler wiring
assert.match(html.slice(html.indexOf('async function expandChart'),html.indexOf('function mountExpand')), /workspaceInstrument\(ctx\.it,range,iv,style,prefs\)/);
assert.match(html.slice(html.indexOf('async function expandChart'),html.indexOf('function mountExpand')), /open\(model\)/, 'snap() fallback kept for portfolio/performance charts');
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8');assert.ok(Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=358);
console.log('PASS K Expand & tools: MiniEMA-off compact fetch is upgraded with warm-up, EMA20/MACD defined at first visible bar, warm cache reused, handler wired, SW cache >=v358');
// ---- L: pre-market / closed day (no bars for the quote day): last-session fallback keeps its warm-up but still shows one session
feed=(iv,f,t)=>intradayFeed(iv,f,t).filter(b=>!String(b.tradeTime).startsWith('20261201'));
setCfg([0,0,0,0]);delete T.instCache[ikey];fetchLog=[];
const mp=await WS.workspaceInstrument(stk,'1D','5M','candle');
assert.ok(mp.warmup.values.length>=3*35,'fallback session keeps warm-up');assert.ok(mp.series[0].data.length>=70&&mp.series[0].data.length<=78,'still exactly one session of candles');
assert.ok(mp.warmup.rows.at(-1).time<mp.series[0].data[0].time);
console.log('PASS L 1D last-session fallback: one session visible, warm-up kept for the tools');
feed=dailyFeed;
// ---- J-ish: visible filter for 1Y
const p1=T.instCache[T.instKey(it,'1Y','1D')]; void p1;
console.log('PASS I run tests/mini-ema-regressions.mjs separately: unchanged and passing');
