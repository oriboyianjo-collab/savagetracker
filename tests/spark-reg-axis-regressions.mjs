import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const cut=(from,to)=>{
  const i=html.indexOf(from), j=html.indexOf(to,i+from.length);
  assert.ok(i>=0&&j>i,from);
  return html.slice(i,j);
};
const source=[
  cut('function addDays(ds, n){','\n'),
  cut('const US_HOLIDAYS','// TASE closures'),
  cut('const tzFmt = {};','const CME_IDX_FULL'),
  cut('function etMs(date, minutes){','\n'),
  cut('function usTradingDay(','const OFFH_IDX ='),
  cut('const OFFH_IDX =','\n'),
  cut('function miniSessionRows(','function idxStockMini('),
].join('\n');
const et=(day,hm,offset='-05:00')=>Date.parse(`${day}T${hm}:00${offset}`);
const day='2026-12-17', early='2026-12-24', bar=(hm,close,d=day)=>({tradeTimeinMills:et(d,hm),close});
let clock=et(day,'09:35'), calls=[], bars=[], failure=false;
class TestDate extends Date{
  constructor(...args){super(...(args.length?args:[clock]));}
  static now(){return clock;}
}
const sb={Date:TestDate,Intl,cnbcSymbol:s=>s,marketOf:()=> 'us',fpUsLocked:s=>/^(NVDA|SPY|EMPTY|SOXL|SQQQ)$/.test(s),
  fpRegPrev:()=>null,barSlot:fn=>Promise.resolve().then(fn),barPromote(){},MiniEMA:{lines:()=>[]},
  fetchJSON:async url=>{calls.push(url);if(failure)throw Error('fixture timeout');return {barData:{priceBars:bars}};}};
vm.runInNewContext(source,sb);
const {miniRegular,loadMiniRegular,miniRegularSvg,miniUsWindow}=sb;
const quote=(prev,d=day)=>({prev,date:d,ts:clock-3000});
const reg=(s='NVDA')=>miniRegular(s);
const prices=e=>Array.from(e.rows,p=>p[1]);
const svg=(p,b=100,opts)=>miniRegularSvg(reg(),quote(b),p,100,24,opts);
const lastX=s=>Number([...s.matchAll(/L([\d.]+) /g)].at(-1)?.[1]);

bars=[bar('15:55',1,'2026-12-16'),bar('09:25',999),bar('09:30',101),bar('09:40',2500)];
const p=loadMiniRegular(reg());
assert.equal(p,loadMiniRegular(reg(),1),'concurrent consumers share a single request');
assert.deepEqual(prices(await p),[101]);
const dot=svg(102);
assert.match(dot,/<line x1="0" x2="100"[^>]*\/><circle cx="2"[^>]*r="2" fill="var\(--green\)"/);
assert.doesNotMatch(dot,/<path |spark-past/);
clock+=4*60000;
await loadMiniRegular(reg());assert.equal(calls.length,1,'no refetch for a one-bar result within five minutes');
assert.match(svg(99),/var\(--red\)/,'quote repaints without a bar request');
const stale=miniRegularSvg(reg(),{date:'2026-12-16',ts:et('2026-12-16','16:00'),prev:9900},9800,100,24);
assert.doesNotMatch(stale,/<line |spark-past/,'no stale close or previous-session curve');

clock=et(day,'12:00');
bars=[bar('12:05',10000),bar('11:55',99),bar('09:25',999),bar('10:30',102),bar('09:30',101),bar('11:55',103),bar('12:00',104)];
assert.deepEqual(prices(await loadMiniRegular(reg())),[101,102,103,104]);
const noon=svg(98);
assert.equal(lastX(noon),38.5);assert.match(noon,/<path d="M0 10\.0 L15\.4 6\.0 L37\.2 2\.0 L38\.5 22\.0" stroke="var\(--red\)"/);
const market=svg(99,100,{plain:true,area:true});
assert.match(market,/L38\.5 24 L0 24 Z/,'market fill stops at the tip, not the right edge');
assert.match(svg(103),/var\(--green\)/);assert.equal(calls.length,2,'live tips never fetch');
clock+=5*60000;failure=true;
assert.deepEqual(prices(await loadMiniRegular(reg())),[101,102,103,104],'failed refresh keeps same-day bars');
await loadMiniRegular(reg());assert.equal(calls.length,3,'failed request still throttled');
failure=false;bars=[];await loadMiniRegular(reg('EMPTY'));await loadMiniRegular(reg('EMPTY'));assert.equal(calls.length,4,'empty result still throttled');

clock=et(early,'12:00');
assert.equal(reg().end,et(early,'13:00'));assert.equal(reg().start,et(early,'09:30'));
assert.match(miniRegularSvg(reg(),quote(100,early),101,100,24),/<circle/,'yesterday’s cached data is not reused');
bars=[bar('09:30',101,early),bar('11:55',102,early),bar('13:00',999,early)];
await loadMiniRegular(reg());
assert.equal(lastX(miniRegularSvg(reg(),quote(100,early),103,100,24)),71.4);
clock=et(early,'13:00');assert.equal(reg(),null);assert.equal(miniUsWindow().start,et(early,'13:00'));
clock=et(day,'09:20');assert.equal(reg(),null);assert.equal(miniUsWindow().start,et(day,'04:00'));
clock=et(day,'19:00');assert.equal(reg(),null);assert.equal(miniUsWindow().start,et(day,'16:00'));
clock=et('2026-12-19','03:00');assert.equal(reg(),null);assert.equal(miniUsWindow(),null);
clock=et('2026-12-25','11:00');assert.equal(reg(),null);assert.equal(miniUsWindow(),null);
clock=et('2026-07-15','12:00','-04:00');
assert.equal(reg().start,et('2026-07-15','09:30','-04:00'));
assert.equal(reg().end,et('2026-07-15','16:00','-04:00'));
for(const s of ['.SPX','.NDX','.VIX','SPY'])assert.ok(reg(s),s);
for(const s of ['.DXY','JPY=','BTC.CM=','@SP.1','.GDAXI'])assert.equal(reg(s),null,s);
assert.match(calls[0],/\/NVDA\/5M\/20261217000000\/20261218000000\/adjusted\//);
console.log('PASS fixed regular spark axis, opening dot, stale/extended data exclusion, live color, early close, closed holiday/weekend, DST, shared five-minute throttle, and unchanged AQ windows');

// A closing print can cross the prior close after the last five-minute bar.
const closeWindow=(s='SOXL')=>miniRegular(s,new TestDate(),true);
const closingSvg=(q,opts)=>miniRegularSvg(closeWindow(),q,q.price,100,24,opts);
clock=et(day,'15:59');
bars=[bar('09:30',100),bar('15:50',99),bar('15:55',98),bar('16:05',800)];
await loadMiniRegular(reg('SOXL'));
assert.doesNotMatch(closingSvg({date:day,prev:100,price:102,ts:et(day,'16:01')}),/var\(--green\)/,'out-of-window live print is ignored');
assert.match(closingSvg({date:day,prev:100,price:102,ts:et(day,'16:00')}),/stroke="var\(--green\)"/,'timestamp exactly at the boundary is eligible');
clock=et(day,'16:00');
assert.equal(reg(),null,'bar loading still stops at the closing bell');
assert.match(closingSvg({date:day,prev:100,price:102,ts:clock}),/L100\.0 2\.0" stroke="var\(--green\)"/);
clock=et(day,'17:10');
const official={date:day,prev:100,price:102,ts:et(day,'16:01')};
const downBarsUpClose=closingSvg(official,{plain:true,area:true});
assert.match(downBarsUpClose,/L100\.0 2\.0" stroke="var\(--green\)"/,'official close crosses the baseline and ends at the right edge');
assert.match(downBarsUpClose,/L100\.0 24 L0 24 Z/,'area also ends at the closing bell');
for(const q of [{...official,date:'2026-12-16'}, {...official,dayStale:true}]){
  const svg=closingSvg(q);
  assert.equal(lastX(svg),98.7,'stale quote is not plotted at the end');
  assert.doesNotMatch(svg,/<line /,'stale quote baseline is not used');
}
clock=et(day,'15:59');
bars=[bar('09:30',100),bar('15:50',101),bar('15:55',102)];
await loadMiniRegular(reg('SQQQ'));
clock=et(day,'18:20');
assert.match(miniRegularSvg(closeWindow('SQQQ'),{...official,price:98},98,100,24),/L100\.0 22\.0" stroke="var\(--red\)"/,'official down close overrides the final up bar');
assert.equal(closeWindow('.VIX'),null,'VIX off-hours streaming stays on its existing path');

// Test the actual four renderers with only off-hours fallback bars (a cold load).
clock=et(day,'17:10');
const sym='SOXL',it={sym,q:sym,k:'sec:SOXL',s:sym,n:sym,sec:true,type:'etf',stock:true};
const sbFallback={...sb,fpUsLocked:s=>s===sym,instCache:{},state:{quotes:{},manual:{}},spk:{},
  SPK_SESS:{us:['America/New_York',930,1600]},mktRange:'1D',mktIntervals:{},
  spkSession:()=>({m:'us',date:day,open:false}),portPastSeries:()=>null,portPastChart:()=>'',
  positionMiniExt:()=>null,idxStockMini:()=>null,idxContinuous:()=>null,idxIsFx:()=>false,
  idxFutLive:()=>false,preOf:()=>null,idxFitNames(){},idxDrag:null,idxEditing:false,
  IDX:[it],idxData:{q:{},sp:{}},idxQ:x=>sbFallback.idxData.q[x.k],idxDisplayName:()=>sym,idxTileName:()=>sym,
  $:()=>({}),M:()=>({set h(v){header=v;}}),I18n:{p:(_,v)=>v},extLineHtml:()=>'',idxExtLine:()=>'',
  esc:v=>v,fmtLvl:String,fmtInst:(_,v)=>String(v),fmtPct:String,cls:v=>v<0?'neg':'pos',
  iq:()=>sbFallback.state.quotes[sym],instKey:()=>sym,chgInst:(_,p,b)=>({c:p-b,t:String(p-b)}),
  withLive(){throw Error('closed regular instruments must not use the unguarded live-quote path');},
};
let header;
const miniWindow={};
vm.runInNewContext(fs.readFileSync(new URL('../mini-ema.js',import.meta.url),'utf8'),{window:miniWindow});
sbFallback.MiniEMA=miniWindow.MiniEMA;
vm.runInNewContext([source,
  cut('function idxCashSpark(','// Use absolute'),
  cut('function sparkSvg(',"$('idxRow').addEventListener"),
  cut('function renderIdx(){','// v372: a tile name'),
  cut('function sparkCell(p){','function spkPatch('),
  cut('function lineSvg(', '// ---- market screen ----'),
  cut('function instrumentMiniExt(', 'function mktItems('),
  cut('function watchSparkHtml(', 'let watchPaintSignature'),
].join('\n'),sbFallback);
const setFallback=(lastBars,quote)=>{
  sbFallback.state.quotes[sym]=quote;
  sbFallback.idxData.q[it.k]={...quote,last:quote.price,sym,status:'CLOSED'};
  sbFallback.idxData.sp[it.k]={sym,date:day,pts:lastBars};
  sbFallback.spk[sym]={d:day,pts:lastBars};
  sbFallback.instCache[sym]={day,pts:lastBars.map((p,i)=>[et(day,['09:30','15:50','15:55','16:00'][i]),p])};
};
const drawAll=()=>{
  sbFallback.renderIdx();
  return [sbFallback.sparkCell({sym,price:370,manual:false}),sbFallback.watchSparkHtml(it),sbFallback.mktCardHtml(it),header];
};
const widths=[46,48,160,58],heights=[24,24,48,30],names=['Positions','Watchlist','Market 1D','Header'];
for(const [lastBars,price,stroke] of [[[100,99,98],102,'green'],[[100,101,102],98,'red']]){
  setFallback(lastBars,{...official,price});
  for(const [i,svg] of drawAll().entries()){
    const y=stroke==='green'?2:heights[i]-2;
    assert.ok(svg.includes(`L${widths[i]}.0 ${y}.0" stroke="var(--${stroke})"`),`${names[i]} must end at the official close in ${stroke}: ${svg}`);
  }
}
setFallback([100,99,98],official);
assert.match(sbFallback.sparkCell({sym,price:102,manual:true}),/stroke="var\(--red\)"/,'manual position does not append the close');
delete sbFallback.instCache[sym];
assert.match(sbFallback.watchSparkHtml(it),/L48\.0 2\.0" stroke="var\(--green\)"/,'Watchlist also fixes its Positions-cache fallback');
setFallback([100,99,102],official);
for(const svg of drawAll())assert.equal(svg.match(/<path(?: class="l")? d="([^\"]+)" stroke=/)?.[1]?.match(/\bL/g)?.length,2,'known identical endpoint is not duplicated');
setFallback([100,99,98,97],official);
assert.match(sbFallback.mktCardHtml(it),/L160\.0 2\.0" stroke="var\(--green\)"/,'a bar at the exact close is replaced by the official print');
assert.equal(sbFallback.instCache[sym].pts.at(-1)[1],97,'rendering leaves the bar cache untouched');
for(const bad of [{...official,date:'2026-12-16'}, {...official,dayStale:true}]){
  setFallback([100,99,98],bad);
  for(const svg of drawAll())assert.doesNotMatch(svg,/<line /,'fallback does not use a stale quote or its baseline');
}
console.log('PASS official closing color and right-edge endpoint in both directions, stale quote exclusion, exact close, duplicate/manual guards, and all four cold-load fallbacks');
