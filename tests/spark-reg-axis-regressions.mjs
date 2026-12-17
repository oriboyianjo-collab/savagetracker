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
const sb={Date:TestDate,Intl,cnbcSymbol:s=>s,marketOf:()=> 'us',fpUsLocked:s=>/^(NVDA|SPY|EMPTY)$/.test(s),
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
