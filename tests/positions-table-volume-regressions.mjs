import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
function between(start,end){
  const a=html.indexOf(start), b=html.indexOf(end,a);
  assert.ok(a>=0&&b>a,start);
  return html.slice(a,b);
}
const line=start=>between(start,'\n');
const date=Date.parse('2026-12-18T16:00:00Z');
class FixtureDate extends Date{
  constructor(...args){super(...(args.length?args:[date]));}
  getFullYear(){return this.getUTCFullYear();}
  getMonth(){return this.getUTCMonth();}
  getDate(){return this.getUTCDate();}
  setMonth(n){return this.setUTCMonth(n);}
  setDate(n){return this.setUTCDate(n);}
}
const requests=[],frames=[],details=[];
let paints=0;
const ctx=vm.createContext({
  Date:FixtureDate, ui:{tab:'portfolio'}, I18n:{language:'en'}, localStorage:{getItem:()=>null},
  $:()=>({querySelector:s=>!s.includes('NONHELD')}), CSS:{escape:String}, posView:()=> 'compact',
  requestAnimationFrame:f=>frames.push(f), listTouch:false, renderPosTable:()=>{paints++;}, computeAll:()=>({}),
  secInst:it=>({...it,q:it.sym}), marketDate:()=> '2026-12-18',
  detItem:()=>({sym:'AAPL'}), drawDet:()=>details.push('grid'), obVolDraw:()=>details.push('tooltip'),
  fetchJSON:(url,timeout)=>new Promise((resolve,reject)=>requests.push({url,timeout,resolve,reject}))
});
vm.runInContext([
  line('function num('),line('function addDays('),line('function cnbcStamp('),line('function cnbcSymbol('),
  line('const DET_DASH ='),between('const POS_TABLE_KEY','const ptHead'),
  between('let posTableFrame=','function posTablePin('),
  between('async function loadAv3m','document.addEventListener')
].join('\n'),ctx);
const run=(js,vars={})=>{Object.assign(ctx,vars);return vm.runInContext(js,ctx);};
const plain=x=>JSON.parse(JSON.stringify(x));
const load=sym=>run('loadAv3m({sym,q:sym})',{sym});
const results=sym=>plain(run('({a30:av30[sym],a3m:av3m[sym],window:av3mWin[sym]})',{sym}));
const bar=(tradeTime,volume)=>({tradeTime,volume});
const older=['20261019','20261020','20261021','20261022','20261023','20261026','20261027','20261028','20261029','20261030','20261102','20261103','20261104','20261105','20261117'].map(d=>bar(d,1000));
const recent=['20261118','20261120','20261123','20261216','20261217'].map((d,i)=>bar(d,100*(i+1)));
const noise=[bar('20261210',0),bar('20261217',null),bar('20261218',999999),bar('20261221',999999)];
const reply=(idx,priceBars)=>requests[idx].resolve({barData:{priceBars}});
const flush=()=>new Promise(r=>setImmediate(r));
const wanted=['AAA','BBB','CCC','DDD','EEE','FFF'].map(sym=>({sym,asset:{}}));
const select=(...cols)=>run('posTablePrefs=posTableValidate({version:2,cols,sort:{key:cols.at(-1),dir:"desc"}})',{cols});

assert.deepEqual(plain(run('Object.keys(POS_TABLE_GROUPS[1][2]).slice(-3)')),['av10','av30','av3m']);
assert.deepEqual(plain(run('POS_TABLE_COLS.av10')),['Avg vol 10D','מחזור ממוצע 10 י׳','big']);
assert.deepEqual(plain(run('POS_TABLE_COLS.av30')),['Avg vol 30D','מחזור ממוצע 30 י׳','big']);
assert.deepEqual(plain(run('POS_TABLE_COLS.av3m')),['Avg vol 3M','מחזור ממוצע 3 ח׳','big']);
assert.ok(run('!posTableDefault().cols.some(k=>k==="av30"||k==="av3m")'));
assert.deepEqual(plain(select('av10').cols),['av10']);
run('posTableLoadAvg(wanted)',{wanted});
assert.equal(requests.length,0,'with only 10D enabled the table requests no bars');

const first=load('AAPL');
await load('AAPL');
assert.equal(requests.length,1,'Details/in-flight cache deduplicates');
assert.equal(requests[0].url,'https://ts-api.cnbc.com/harmony/app/bars/AAPL/1D/20260918000000/20261219000000/unadjusted/EST5EDT.json');
assert.equal(requests[0].timeout,15000);
select('av10','av30','av3m');
reply(0,[...older,...recent.slice(0,4),...noise,...recent.slice(4)]);
await first;
assert.deepEqual(results('AAPL'),{a30:300,a3m:825,window:{from:'2026-09-18',to:'2026-12-17',n:20}});
assert.deepEqual(details,['grid','tooltip']);
assert.equal(frames.length,1,'Details settlement refreshes the active table');
frames.shift()();
assert.equal(paints,1);
await load('AAPL');
assert.equal(requests.length,1,'cached 30D/3M never cause another request');

run('posTableLoadAvg(wanted); posTableLoadAvg(wanted);', {wanted});
assert.equal(requests.length,5,'only four cold table requests despite repeated renders');
assert.equal(run('posTableAvgLoading'),4);
reply(1,[...older,...recent.slice(0,4),...noise]);
reply(2,[...recent]);
requests[3].reject(new Error('offline'));
reply(4,[]);
await flush();
assert.deepEqual(results('AAA'),{a30:null,a3m:null,window:{from:'2026-09-18',to:'2026-12-16',n:19}});
assert.deepEqual(results('BBB'),{a30:300,a3m:null,window:{from:'2026-09-18',to:'2026-12-17',n:5}});
assert.deepEqual(results('CCC'),{a30:null,a3m:null});
assert.deepEqual(results('DDD'),{a30:null,a3m:null,window:{from:'2026-09-18',to:'2026-12-18',n:0}});
assert.equal(frames.length,1,'settlements in the same frame coalesce');
ctx.listTouch=true;
frames.shift()();
assert.equal(paints,1,'do not redraw under a touch');
assert.equal(run('posTableRedrawPending'),true);
ctx.listTouch=false;
ctx.ui.tab='watch';
run('posTableLoadAvg(wanted)');
assert.equal(requests.length,5,'hidden portfolio does not start table requests');
ctx.ui.tab='portfolio';
select('av3m');
run('posTableLoadAvg(wanted)');
assert.equal(requests.length,7,'only the two remaining cold symbols load, even with only 3M selected');
select('av10');
reply(5,[...recent]);
reply(6,[...recent]);
await flush();
assert.equal(frames.length,0,'disabling both columns prevents repaint from late settlements');
run('posTableLoadAvg(wanted)');
assert.equal(requests.length,7);
console.log('PASS Positions Table volume: existing 10D/defaults; exact 30D boundary and 5-bar minimum; unchanged 3M/Details; one shared request per symbol; four-request limit; coalesced and touch-safe repaint; opt-in only.');
