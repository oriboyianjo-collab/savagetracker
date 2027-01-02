import fs from 'fs';import vm from 'vm';import assert from 'assert';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const cut=(a,b)=>{const i=html.indexOf(a);assert.ok(i>=0,a);const j=html.indexOf(b,i);assert.ok(j>=0,b);return html.slice(i,j+b.length);};
const src=[
 cut('function addDays(ds, n){','}'),
 cut('function zoned(tz, now){','min:(+p.hour%24)*60 + +p.minute};\n}'),
 cut('const CME_IDX_FULL','15*60e3; }'),
 cut("const FUT = [{k:'spx'",';'),
 cut('const US_HOLIDAYS',"']);"),cut('const US_EARLY',"']);"),
 cut('function usSession(now){',"'post' : 'closed';\n}"),
 cut('function futSessKind(now){','return \'\'; }'),
 cut('function idxCashOk(x){','}'),
 cut('function idxQ(x, now){','return null; }'),
].join('\n');
const sandbox={idxData:{q:{},fut:{}},tzFmt:{},Intl,Date,console};
vm.runInNewContext(src,sandbox);
const {cmeIdxFutSession,idxFutLive,idxQ,usSession,futSessKind}=sandbox;
const ET=(s,off)=>new Date(s+(off||'-05:00'));   // EST for the winter dates; pass '-04:00' for EDT dates
const O=t=>cmeIdxFutSession(ET(t)).open;
assert.equal(O('2026-12-04T16:59:00'),true);   // Fri 16:59 futures
assert.equal(O('2026-12-04T17:00:00'),false);  // Fri 17:00 close
assert.equal(O('2026-12-05T12:00:00'),false);  // Sat
assert.equal(O('2026-12-06T12:00:00'),false);  // Sun midday
assert.equal(O('2026-12-06T17:59:00'),false);  // Sun 17:59
assert.equal(O('2026-12-06T18:00:00'),true);   // Sun 18:00 reopen
assert.equal(O('2026-12-07T17:30:00'),false);  // Mon daily break
assert.equal(O('2026-12-07T18:00:00'),true);   // Mon break ends
assert.equal(O('2026-12-08T16:20:00'),true);   // 16:15-16:30 halt is not a close
assert.equal(O('2026-12-08T21:00:00'),true);   // cash clock closed, futures trade
assert.equal(O('2026-12-25T12:00:00'),false);  // full CME close (Christmas, Friday)
assert.equal(O('2026-01-01T12:00:00'),false);  // New Year's Day: closed during the day
assert.equal(O('2026-01-01T18:30:00'),true);   // New Year's Day (Thu): Globex reopens 18:00
assert.equal(cmeIdxFutSession(ET('2026-04-03T12:00:00','-04:00')).open,false);   // full CME close (Good Friday, EDT)
assert.equal(cmeIdxFutSession(ET('2027-03-26T12:00:00','-04:00')).open,false);   // full CME close 2027 (Good Friday, EDT)
assert.equal(O('2026-11-26T12:59:00'),true);   // Thanksgiving: futures trade until 13:00 ET
assert.equal(O('2026-11-26T13:30:00'),false);  // Thanksgiving: closed from 13:00
assert.equal(O('2026-11-26T18:30:00'),true);   // Thanksgiving: Globex reopens 18:00
assert.equal(O('2026-01-19T12:00:00'),true);   // MLK morning: NYSE shut, CME open
assert.equal(O('2026-01-19T13:30:00'),false);  // MLK early close 13:00
assert.equal(O('2026-01-19T19:00:00'),true);   // MLK evening session 18:00
assert.equal(O('2026-11-27T13:00:00'),true);   // day after Thanksgiving, before 13:15
assert.equal(O('2026-11-27T13:30:00'),false);  // day after Thanksgiving, after 13:15, no evening session
assert.equal(O('2026-11-27T19:00:00'),false);
assert.equal(O('2026-12-24T13:16:00'),false);  // Christmas Eve after 13:15
assert.equal(O('2026-12-24T18:30:00'),false);  // Christmas Eve: no evening session
assert.equal(O('2026-12-26T12:00:00'),false);  // Saturday after
assert.equal(O('2026-12-27T18:00:00'),true);   // Sunday 18:00 reopens
console.log('PASS CME Globex clock: weekends, daily break, halt, full closes, early closes, no-evening days');
const openMs=cmeIdxFutSession(ET('2026-12-06T18:00:00')).openMs;
assert.equal(openMs, ET('2026-12-06T18:00:00').getTime());
sandbox.idxData.fut.spx={price:7300,prev:7290,ts:ET('2026-12-04T16:59:00').getTime()};
assert.equal(idxFutLive('spx',ET('2026-12-06T18:00:00')),false);   // Sun reopen with only a Friday ts: still closed mode
sandbox.idxData.fut.spx.ts=ET('2026-12-06T18:00:30').getTime();
assert.equal(idxFutLive('spx',ET('2026-12-06T18:01:00')),true);    // fresh post-18:00 tick: futures
assert.equal(idxFutLive('spx',ET('2026-12-04T17:00:00')),false);   // seconds-old tick does not beat the 17:00 close
sandbox.idxData.fut.spx.ts=ET('2026-12-08T11:44:00').getTime();
assert.equal(idxFutLive('spx',ET('2026-12-08T12:00:00')),false);   // stale > 15 min while open: closed mode
sandbox.idxData.fut.spx.ts=ET('2026-12-08T11:55:30').getTime();
assert.equal(idxFutLive('spx',ET('2026-12-08T12:00:00')),true);    // fresh tick while open
console.log('PASS fresh-tick gate: session-open ts, 17:00 close wins, 15-min staleness net');
const cash={last:7297.07,prev:7405.98,sym:'.SPX',etf:false,status:'',ts:null,date:'2026-12-04',pre:null};
sandbox.idxData.q.spx=cash; sandbox.idxData.q.xlf={last:52,prev:51,sym:'XLF'};
let q=idxQ({k:'spx',s:'.SPX'},ET('2026-12-04T17:00:00'));          // closed -> the stored cash close pair (PLK-locked prev)
assert.equal(q,cash);
q=idxQ({k:'spx',s:'.SPX'},ET('2026-12-08T12:00:00'));              // v389: open + fresh futures AND a usable cash quote -> the cash pair wins
assert.equal(q,cash);
const cashSave=sandbox.idxData.q.spx; delete sandbox.idxData.q.spx;
q=idxQ({k:'spx',s:'.SPX'},ET('2026-12-08T12:00:00'));              // no cash yet + futures live -> futures fallback
assert.equal(q.fut,true); assert.equal(q.last,7300);
sandbox.idxData.q.spx=cashSave;
delete sandbox.idxData.q.spx;
assert.equal(idxQ({k:'spx',s:'.SPX'},ET('2026-12-04T17:00:00')),null);   // closed, no cash pair -> "—"
sandbox.idxData.q.spx=Object.assign({},cash,{sym:'SPY'});          // an ETF stand-in is never the "index close"
assert.equal(idxQ({k:'spx',s:'.SPX'},ET('2026-12-04T17:00:00')),null);
assert.equal(idxQ({k:'xlf',s:'XLF'},ET('2026-12-04T17:00:00')),sandbox.idxData.q.xlf);   // user-added tile unchanged
console.log('PASS idxQ: futures-live vs cash-close vs dash fallback, ETF stand-in rejected, user tiles untouched');
// session-flip re-render: Fri 16:59 -> 17:00 with an unchanged ts must be detected
const flipSrc=html.slice(html.indexOf('let idxFutState'), html.indexOf("return true; } return false; }")+"return true; } return false; }".length);
let flips={r:0,s:0};
const sb2={usSession:sandbox.usSession,idxData:{q:{},fut:{spx:{price:7300,prev:7290,ts:ET('2026-12-04T16:59:00').getTime()},ndx:{price:26900,prev:26800,ts:ET('2026-12-04T16:59:00').getTime()}}},FUT:[{k:'spx'},{k:'ndx'}],idxFutLive:sandbox.idxFutLive,renderIdx(){flips.r++},idxSpark(){flips.s++;return Promise.resolve();},console};
vm.runInNewContext(flipSrc,sb2);
assert.equal(sb2.idxFutFlipCheck(ET('2026-12-04T16:59:00')),false);  // init, live
assert.equal(sb2.idxFutFlipCheck(ET('2026-12-04T17:00:00')),true);   // flip to closed detected
assert.equal(flips.r,1); assert.equal(flips.s,1);                    // renderIdx + idxSpark ran
assert.equal(sb2.idxFutFlipCheck(ET('2026-12-04T17:00:30')),false);  // steady state: no repeat
assert.equal(flips.r,1);
console.log('PASS session-flip detection re-renders and re-sparks once');
assert.ok(html.includes('const ses = cmeIdxFutSession')); assert.ok(html.includes("useFut=f ? idxFutLive(x.k,now) && (usSession(now)!=='reg'||!idxCashOk(x)) : false"));
assert.ok(html.includes('futPoll(); const flipped=idxFutFlipCheck();'));
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8'); assert.ok(Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=385);
console.log('PASS wiring + sw.js v385');

// ---- v389 Change D: cash close + session line ----
assert.equal(futSessKind(ET('2026-12-07T05:16:00')),'pre');
assert.equal(futSessKind(ET('2026-12-07T18:30:00')),'after');      // Mon 18:30 ET: after-hours cash window
assert.equal(futSessKind(ET('2026-12-06T18:30:00')),'night');      // Sun evening: cash clock says closed, Globex open -> night
assert.equal(futSessKind(ET('2026-12-04T17:30:00')),'after');      // kind only; the line itself needs live futures (tested in renderIdx below)
console.log('PASS futSessKind: pre, after, Sunday evening night');

// renderIdx with the real function: cash main number, session line, spark source
const miniSrc=html.slice(html.indexOf('function miniSessionRows('),html.indexOf('function idxIsFx('));
const fxSrc=html.slice(html.indexOf('function idxIsFx('),html.indexOf('function idxExtLine('));
const rsrc=html.slice(html.indexOf('function renderIdx(){'),html.indexOf('// v372: a tile name that does not fit'));
function mkRender(nowIso,data,opt={}){
  const Real=Date, fixed=new Real(nowIso).getTime();
  class FD extends Real{constructor(...a){ if(a.length) super(...a); else super(fixed); } static now(){return fixed;}}
  const sparks=[]; const out={html:''};
  const fsrc=[cut('function addDays(ds, n){','}'),cut('function usTradingDay(','settling:false}; }'),cut('function zoned(tz, now){','min:(+p.hour%24)*60 + +p.minute};\n}'),cut('const US_HOLIDAYS',"']);"),cut('const US_EARLY',"']);"),cut('const CME_IDX_FULL','15*60e3; }'),cut("const FUT = [{k:'spx'",';'),
   cut('function usSession(now){',"'post' : 'closed';\n}"),cut('function futSessKind(now){','return \'\'; }'),cut('function idxCashOk(x){','}'),cut('function idxQ(x, now){','return null; }'),cut('function futLine(k, now){',"</div>`; }"),miniSrc,fxSrc,cut('function idxCashSpark(','; }'),rsrc].join('\n');
  const sb={Date:FD,Intl,console,idxData:data,tzFmt:{},idxDrag:null,idxEditing:false, addDays:sandbox.addDays,
   sessionQuote:(sym,rec)=>({us:true,shownPrice:null,dailyPrice:null,dailyPrev:null,dailyPct:null,updating:false,state:'ok'}),   // v526: the session rule itself is covered by tests/session-quote-regressions.mjs; here the tile keeps the record's own pair
   cnbcSymbol:s=>s,marketOf:()=> 'us',OFFH_IDX:/^\.(SPX|NDX|DJI|RUT|IXIC)$/,fpUsLocked:s=>!/^[@.]|=/.test(s),fpRegPrev:()=>null,barSlot:fn=>fn(),portSparkSessions:(bs,d)=>new Map([[d,bs.filter(b=>b.tradeTimeinMills>=fixed-2*3600e3).map(b=>b.close)]]),
   fetchJSON:opt.fetchJSON,idxSave(){}, portPastSeries:()=>null,portPastChart:()=>'',spkHM:()=>({}),
   IDX:opt.tiles||[{k:'spx',s:'.SPX',n:'S&P 500'},{k:'ndx',s:'.NDX',n:'Nasdaq 100'}],
   $:id=>({hidden:false,addEventListener(){}}),M:el=>({set h(v){out.html=v;}}),
   idxDisplayName:x=>x.n,idxTileName:x=>x.n,esc:v=>String(v),I18n:{p:(k,t)=>t},preOf:q=>q?.pre||null,extLineHtml:()=>'',idxExtLine:()=>'',
   fmtLvl:v=>v==null?'—':v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2}),
   fmtPct:v=>(v>0?'+':'')+v.toFixed(2)+'%',cls:v=>v>0?'pos':v<0?'neg':'',
   sparkSvg:(pts,prev,up)=>{sparks.push({pts,prev,up});return '<svg class="spark"></svg>';},idxFitNames(){}};
  vm.runInNewContext(fsrc+';this.renderIdx=renderIdx',sb);
  sb.__render=()=>{sb.renderIdx();return out.html;}; return {html:sb.__render(),sparks,sb};
}
const T=(ts)=>new Date(ts).getTime();
function dat(nowIso,futTsIso){ const t=new Date(futTsIso).getTime(); const ses=cmeIdxFutSession(new Date(t)).openMs; return {xsp:{},q:{spx:{last:7297.07,prev:7405.98,sym:'.SPX',etf:false,status:'',date:'2026-12-04'},ndx:{last:26895.39,prev:27611.00,sym:'.NDX',etf:false,status:'',date:'2026-12-04'}},
  fut:{spx:{price:7300.75,prev:7305.00,ts:t},ndx:{price:26814.25,prev:26938.25,ts:t}},sp:{spx:{sym:'.SPX',date:'2026-12-07',pts:[1,2,3]}},fsp:{spx:{sym:'@SP.1',date:'',ses,pts:[7290,7295]},ndx:{sym:'@ND.1',date:'',ses,pts:[26800,26810]}}}; }
// Mon 05:16 ET: cash close main number, session line with pre pill, futures spark vs settle
let r=mkRender('2026-12-07T05:16:00-05:00',dat(0,'2026-12-07T05:15:00-05:00'));
assert.ok(r.html.includes('<b class="idx-v num">26,895.39</b>')&&r.html.includes('<b class="idx-v num">7,297.07</b>'));
assert.ok(r.html.includes('-108.91 (-1.47%)'));
assert.equal((r.html.match(/class="idx-f num/g)||[]).length,2);
assert.ok(r.html.includes('<span class="xl is-pre">-0.46%</span> <small>NQ 26,814.25</small>'));
assert.ok(r.html.includes('<span class="xl is-pre">-0.06%</span> <small>ES 7,300.75</small>'));
assert.deepEqual(r.sparks.map(x=>x.prev),[26938.25,7305]);          // ndx first (rendered reversed), prev = futures settle
assert.deepEqual(r.sparks.map(x=>x.up),[false,false]);              // colored by futures vs settle
assert.deepEqual(r.sparks[0].pts,[26800,26810,26814.25]);
console.log('PASS Mon 05:16 ET: cash close + change vs locked prior close, pre session line with futures % and price, active Globex spark vs settle');
// no cash yet + futures live -> futures main number, no second line
let d2=dat(0,'2026-12-07T05:15:00-05:00'); d2.q={}; r=mkRender('2026-12-07T05:16:00-05:00',d2);
assert.ok(r.html.includes('<b class="idx-v num">26,814.25</b>')); assert.ok(!r.html.includes('idx-f'));
console.log('PASS no cash quote yet: futures fallback, no session line');
// Mon 12:00 ET regular hours uses only the current regular clock and bars, not a cached price-only curve.
let d3=dat(0,'2026-12-07T11:59:00-05:00'); d3.q.spx.date='2026-12-07';
r=mkRender('2026-12-07T12:00:00-05:00',d3,{fetchJSON:async()=>({barData:{priceBars:[
  {tradeTimeinMills:T('2026-12-07T09:30:00-05:00'),close:7300},
  {tradeTimeinMills:T('2026-12-07T10:00:00-05:00'),close:7302}
]}})});
assert.ok(!r.html.includes('idx-f')); assert.ok(r.html.includes('<b class="idx-v num">7,297.07</b>'));
assert.match(r.html,/<line[^>]+\/><circle cx="2"[^>]+r="2"/); // no fetched bar yet: dot instead of yesterday's curve
assert.doesNotMatch(r.html,/<path d="M0 |spark-past/);
await r.sb.idxSpark();r.html=r.sb.__render();
assert.match(r.html,/<path d="M0 [^"]+ L22\.3 /); // 58 * 150 / 390
assert.doesNotMatch(r.html,/spark-past/);
let noCash=dat(0,'2026-12-07T11:59:00-05:00');noCash.q={};r=mkRender('2026-12-07T12:00:00-05:00',noCash);
assert.match(r.html,/26,814\.25/);assert.doesNotMatch(r.html,/<svg class="spark"/); // futures quote allowed, overnight curve is not
console.log('PASS regular header: cash fixed axis and opening dot; no previous-session or overnight futures curve');
// Fri 17:00 ET closed: cash close only
r=mkRender('2026-12-04T17:30:00-05:00',dat(0,'2026-12-04T16:59:00-05:00'));
assert.ok(!r.html.includes('idx-f')); assert.ok(r.html.includes('<b class="idx-v num">26,895.39</b>'));
// CME daily break Mon 17:30 ET: no line
r=mkRender('2026-12-07T17:30:00-05:00',dat(0,'2026-12-07T16:59:00-05:00')); assert.ok(!r.html.includes('idx-f'));
console.log('PASS futures closed (Fri close, daily break): cash close only, no session line');
// Mon 18:30 ET: after pill; Sun 18:30 ET: night pill
r=mkRender('2026-12-07T18:30:00-05:00',dat(0,'2026-12-07T18:29:00-05:00')); assert.ok(r.html.includes('xl is-after'));
r=mkRender('2026-12-06T18:30:00-05:00',dat(0,'2026-12-06T18:29:00-05:00')); assert.ok(r.html.includes('xl is-night'));
console.log('PASS Mon 18:30 ET after pill, Sun 18:30 ET night pill');
// wiring
assert.ok(html.includes("sessionLine ? futLine(x.k) : idxExtLine(x,q)"));
assert.ok(html.includes("usSession(now)==='reg'"));
assert.ok(!html.includes('Object.assign(window,{renderIdx'));
assert.ok(Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=389);
console.log('PASS wiring + sw.js v389');

// Real idxSpark loader, with a time-locked provider fixture rather than external requests.
const pre='2026-12-07T05:16:00-05:00', local=(d,t)=>ET(d+'T'+t+':00').getTime();
const b=(d,t,close)=>({tradeTimeinMills:local(d,t),close});
const premkt=dat(0,'2026-12-07T05:15:00-05:00');premkt.fsp={};
const tiles=[{k:'spx',s:'.SPX',n:'S&P 500'},{k:'sec:AAPL',s:'AAPL',sym:'AAPL',n:'AAPL',type:'stock'}];
premkt.q['sec:AAPL']={sym:'AAPL',date:'2026-12-04',status:'CLOSED',last:200,prev:198,pre:{price:195,kind:'pre',ts:local('2026-12-07','05:15')}};
premkt.sp['sec:AAPL']={sym:'AAPL',date:'2026-12-04',pts:[197,199]};
const requests=[];
r=mkRender(pre,premkt,{tiles,fetchJSON:async url=>{requests.push(url);return {barData:{priceBars:url.includes('%40SP.1')?[
  b('2026-12-06','17:59',1),b('2026-12-06','18:00',7308),b('2026-12-07','05:15',7301),b('2026-12-07','05:20',1)
]:[b('2026-12-04','15:55',190),b('2026-12-07','03:55',201),b('2026-12-07','04:00',200),b('2026-12-07','05:15',196),b('2026-12-07','05:20',1)]}};}});
await r.sb.idxSpark();
assert.equal(premkt.fsp.spx.ses,local('2026-12-06','18:00'));
assert.deepEqual([...premkt.fsp.spx.pts],[7308,7301]);
assert.equal(premkt.xsp['sec:AAPL'].ses,local('2026-12-07','04:00'));
assert.deepEqual(Array.from(premkt.xsp['sec:AAPL'].pts,p=>p[1]),[200,196]);
assert.deepEqual(premkt.sp['sec:AAPL'].pts,[197,199]);
assert.ok(requests.some(u=>u.includes('/AAPL/5M/20261206000000/20261208000000/adjusted/EST5EDT.json')));
assert.equal(r.sparks.at(-1).prev,7305);assert.deepEqual([...r.sparks.at(-1).pts],[7308,7301,7300.75]);
assert.equal(r.sparks.at(-2).prev,200);assert.deepEqual([...r.sparks.at(-2).pts],[200,196,195]);assert.equal(r.sparks.at(-2).up,false);
await r.sb.idxSpark();assert.equal(requests.length,2,'five-minute cache coalesces immediate refresh');
console.log('PASS actual pre-market requests and filters: Globex 18:00 ET, cash-date-independent AAPL 04:00 ET; close/settle and live tips; separate caches; TTL');
const stale=dat(0,'2026-12-07T05:15:00-05:00');stale.fsp.spx.ses-=86400e3;stale.fsp.ndx.pts=[26000];
r=mkRender(pre,stale);assert.deepEqual(r.sparks.map(c=>[...c.pts]),[[26938.25,26814.25],[7305,7300.75]]);
assert.equal(r.sb.miniUsWindow(ET('2026-11-27T13:20:00')).start,local('2026-11-27','13:00'));
assert.equal(r.sb.miniUsWindow(ET('2026-12-08T01:45:00')).start,local('2026-12-07','20:00'));
assert.equal(r.sb.miniUsWindow(ET('2026-12-08T10:00:00')),null);
assert.equal(r.sb.idxContinuous('@CL.1',ET('2026-12-08T18:30:00')).start,local('2026-12-08','18:00'));
assert.equal(r.sb.idxContinuous('@LCO.1',ET('2026-12-08T18:30:00')).ses,'roll24');
assert.equal(r.sb.idxContinuous('BTC.CM=',ET('2026-12-08T18:30:00')).start,local('2026-12-07','18:30'));
assert.equal(r.sb.idxContinuous('.DXY',ET('2026-12-08T18:30:00')),null);
console.log('PASS cached Globex rollover, thin start settle + tip, early close, overnight midnight, 24h crypto and commodities classification');
