import fs from 'fs';import vm from 'vm';import assert from 'assert';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const cut=(a,b)=>{const i=html.indexOf(a);assert.ok(i>=0,a);const j=html.indexOf(b,i);assert.ok(j>=0,b);return html.slice(i,j+b.length);};
const src=[
 cut('function addDays(ds, n){','}'),
 cut('function zoned(tz, now){','min:(+p.hour%24)*60 + +p.minute};\n}'),
 cut('const CME_IDX_FULL','15*60e3; }'),
 cut("const FUT = [{k:'spx'",';'),
 cut('function idxQ(x, now){','? cq : null; }'),
].join('\n');
const sandbox={idxData:{q:{},fut:{}},tzFmt:{},Intl,Date,console};
vm.runInNewContext(src,sandbox);
const {cmeIdxFutSession,idxFutLive,idxQ}=sandbox;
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
q=idxQ({k:'spx',s:'.SPX'},ET('2026-12-08T12:00:00'));              // open + fresh -> v381 futures object
assert.equal(q.fut,true); assert.equal(q.last,7300);
delete sandbox.idxData.q.spx;
assert.equal(idxQ({k:'spx',s:'.SPX'},ET('2026-12-04T17:00:00')),null);   // closed, no cash pair -> "—"
sandbox.idxData.q.spx=Object.assign({},cash,{sym:'SPY'});          // an ETF stand-in is never the "index close"
assert.equal(idxQ({k:'spx',s:'.SPX'},ET('2026-12-04T17:00:00')),null);
assert.equal(idxQ({k:'xlf',s:'XLF'},ET('2026-12-04T17:00:00')),sandbox.idxData.q.xlf);   // user-added tile unchanged
console.log('PASS idxQ: futures-live vs cash-close vs dash fallback, ETF stand-in rejected, user tiles untouched');
// session-flip re-render: Fri 16:59 -> 17:00 with an unchanged ts must be detected
const flipSrc=html.slice(html.indexOf('let idxFutState'), html.indexOf("return true; } return false; }")+"return true; } return false; }".length);
let flips={r:0,s:0};
const sb2={idxData:{q:{},fut:{spx:{price:7300,prev:7290,ts:ET('2026-12-04T16:59:00').getTime()},ndx:{price:26900,prev:26800,ts:ET('2026-12-04T16:59:00').getTime()}}},FUT:[{k:'spx'},{k:'ndx'}],idxFutLive:sandbox.idxFutLive,renderIdx(){flips.r++},idxSpark(){flips.s++;return Promise.resolve();},console};
vm.runInNewContext(flipSrc,sb2);
assert.equal(sb2.idxFutFlipCheck(ET('2026-12-04T16:59:00')),false);  // init, live
assert.equal(sb2.idxFutFlipCheck(ET('2026-12-04T17:00:00')),true);   // flip to closed detected
assert.equal(flips.r,1); assert.equal(flips.s,1);                    // renderIdx + idxSpark ran
assert.equal(sb2.idxFutFlipCheck(ET('2026-12-04T17:00:30')),false);  // steady state: no repeat
assert.equal(flips.r,1);
console.log('PASS session-flip detection re-renders and re-sparks once');
assert.ok(html.includes('const ses = cmeIdxFutSession')); assert.ok(html.includes('useFut = f ? idxFutLive(x.k) : false'));
assert.ok(html.includes('futPoll(); idxFutFlipCheck();'));
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8'); assert.ok(Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=385);
console.log('PASS wiring + sw.js v385');
