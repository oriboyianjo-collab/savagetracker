import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate} from 'node:timers/promises';
import vm from 'node:vm';

const html = readFileSync(new URL('../index.html',import.meta.url),'utf8');
const start = html.indexOf('function parseCap('), end = html.indexOf('const OFFH_KEY',start);
assert.ok(start>=0 && end>start);
const section = html.slice(start,html.indexOf('\n}',html.indexOf('  await fillBars();',start))+2);
const cacheKey = 'portfolioTracker.homeShareSym.v1';
const day = 86400e3;
const stock = (symbol,id,extra={})=>({symbol,issuer_id:id,code:'0',type:'STOCK',subType:'Common Stock',currencyCode:'USD',last:'33.20',name:symbol,...extra});
const ca = (symbol,id,extra={})=>stock(symbol,id,{last:'47.52',currencyCode:'CAD',sharesout:'162.05M',mktcapView:'7.701B',...extra});
const hit=(symbolName,issuerId,issueType='STOCK')=>({symbolName,issuerId,issueType});
const rows = {
  MDA:stock('MDA',185561), 'MDA-CA':ca('MDA-CA',185561),
  CGAU:stock('CGAU',11,{name:'Centerra Gold'}), 'CGAU-CA':stock('CGAU',11,{sharesout:'999M'}),
  'CG-CA':ca('CG-CA',11,{sharesout:'200.02M'}),
  BTG:stock('BTG','12',{name:'B2Gold'}), 'BTG-CA':{code:1,symbol:'BTG-CA'}, 'BTO-CA':ca('BTO-CA','12',{sharesout:'127.25M'}),
  KGC:stock('KGC',13,{name:'Kinross Gold'}), 'KGC-CA':ca('KGC-CA',313,{name:'Kestrel Gold',sharesout:'998M'}),
  VENT:stock('VENT',30), 'VENT-CA':{code:1,symbol:'VENT-CA'}, 'VNT-V':ca('VNT-V',30),
  STRICT:stock('STRICT',14), 'STRICT-CA':ca('STRICT-CA','14'),
  SPY:stock('SPY',42,{subType:'Exchange Traded Fund'}), FUND:stock('FUND',43,{type:'FUND'}), FUND2:stock('FUND2',43),
  ADR:stock('ADR',43,{subType:'American Depositary Receipt'}), '.SPX':stock('.SPX',43,{type:'INDEX'}), 'BTC.CM=':stock('BTC.CM=',43,{type:'CRYPTO'}),
  AAPL:stock('AAPL',44,{mktcapView:'3.5T'}), PONLY:stock('PONLY',45,{sharesout:'1M'}), NOID:stock('NOID',null), ZERO:stock('ZERO',47,{last:0}),
  'OTHER-CA':ca('OTHER-CA',48)
};
const names = {
  'Centerra Gold':[{size:4},hit('CG-BAD-CA',112),hit('WRONG-CA',11,'ETF'),hit('CGAU',11),hit('CG-CA','11')],
  B2Gold:[{size:1},hit('BTO-CA',12)],
  'Kinross Gold':[{size:1},hit('KGC-CA',313)],
  VENT:[{size:1},hit('VNT-V',30)],
  STRICT:[{size:0}]
};
const make = ({stored={},onFetch,initialNow=2e12,blockedStorage=false}={})=>{
  let time=initialNow;
  const calls=[], store = new Map(Object.entries(stored));
  const env = vm.createContext({URL,console,Date:class extends Date{static now(){return time;}},
    localStorage:{getItem:k=>{if(blockedStorage)throw Error('denied');return store.get(k);},setItem:(k,v)=>{if(blockedStorage)throw Error('denied');store.set(k,v);}},
    assetOf:s=>({type:s==='FUND2'?'fund':'stock'}),isIndexOrFund:(_s,t)=>t==='fund',
    num:v=>v==null?null:Number(String(v).replaceAll(',','')), cnbcSymbol:s=>s,
    marketOf:s=>s.endsWith('-CA')?'global':'us',isTaIndex:()=>false,isTaseSec:()=>false,isEuSec:()=>false,euCur:()=>null,
    offhEligible:()=>false,isUsTreasuryYield:()=>false,israelIndexMeta:()=>null,parseTs:()=>0,queueMicrotask,
    PLK_IDX:new Set(),iclAll:()=>({}),dlkAll:()=>({}),dlkSave:()=>{},state:{quotes:{}},mq:{},
    fetchJSON:async url=>{
      const u=new URL(url), symbols=u.searchParams.get('symbols')?.split('|'), prefix=u.searchParams.get('prefix');
      calls.push(symbols||prefix);
      const response=await onFetch?.({symbols,prefix});
      if(response!==undefined)return response;
      if(!symbols)return names[prefix]||[];
      const found=symbols.map(s=>rows[s]).filter(Boolean);
      return {FormattedQuoteResult:{FormattedQuote:found.length===1?found[0]:found}};
    }
  });
  vm.runInContext(section,env);
  return {quotes:env.cnbcQuotes,calls,store,jump:ms=>{time+=ms;}};
};
const settle=()=>setImmediate();
const assertCap=(q,mcap,shs)=>{
  assert.ok(Math.abs(q.mcap-mcap)<.001,`Expected USD cap ${mcap}, got ${q.mcap}`);
  assert.equal(q.x.shs,shs);assert.equal(q.cur,'USD');assert.equal(q.homeShareCap,true);
};

const a=make();
const batch=['MDA','CGAU','BTG','KGC','VENT','STRICT'];
const q=await a.quotes(batch);await settle();
assertCap(q.MDA,5_380_060_000,162_050_000);
assertCap(q.CGAU,6_640_664_000,200_020_000);
assertCap(q.BTG,4_224_700_000,127_250_000);
assertCap(q.VENT,5_380_060_000,162_050_000);
for(const s of ['KGC','STRICT']){assert.equal(q[s].mcap,null);assert.equal(q[s].x.shs,null);}
assert.deepEqual(a.calls[1],batch.map(s=>s+'-CA'));
assert.deepEqual(a.calls.filter(Array.isArray)[2],['CG-CA','BTO-CA','VNT-V']);
assert.deepEqual(a.calls.filter(s=>typeof s==='string').sort(),['B2Gold','Centerra Gold','Kinross Gold','STRICT','VENT'].sort());
const saved=JSON.parse(a.store.get(cacheKey));
assert.deepEqual(Object.fromEntries(Object.entries(saved).map(([k,v])=>[k,v.sym])),{MDA:'MDA-CA',CGAU:'CG-CA',BTG:'BTO-CA',VENT:'VNT-V',KGC:null,STRICT:null});
const oldCalls=a.calls.length;
const warm=await a.quotes(batch);assertCap(warm.MDA,5_380_060_000,162_050_000);assert.equal(a.calls.length,oldCalls+1);
const reopened=make({stored:{[cacheKey]:JSON.stringify(saved)}});
assertCap((await reopened.quotes(['MDA'])).MDA,5_380_060_000,162_050_000);assert.deepEqual(reopened.calls,[['MDA']]);
a.jump(7*3600e3);
const refresh=await a.quotes(['CGAU','BTG','KGC']);await settle();
assertCap(refresh.CGAU,6_640_664_000,200_020_000);
assert.deepEqual(a.calls.slice(-2),[['CGAU','BTG','KGC'],['CG-CA','BTO-CA']]);
a.jump(7*day);
await a.quotes(['KGC']);await settle();
assert.deepEqual(a.calls.slice(-3),[['KGC'],['KGC-CA'],'Kinross Gold']);

const direct = make();
const exclusions=['SPY','FUND','FUND2','ADR','.SPX','BTC.CM=','AAPL','PONLY','NOID','ZERO','OTHER-CA'];
const skip=await direct.quotes(exclusions);await settle();assert.deepEqual(direct.calls,[exclusions]);
assert.equal(skip.AAPL.mcap,3.5e12);assert.equal(skip.PONLY.x.shs,1e6);assert.equal(skip['OTHER-CA'].mcap,7.701e9);
const raw=await direct.quotes(['MDA'],{raw:true});assert.equal(raw.MDA.mcap,null);assert.deepEqual(direct.calls.at(-1),['MDA']);

const reused=make({stored:{[cacheKey]:JSON.stringify({MDA:{...saved.MDA,issuer:888,shares:9e9}})}});
const safe=await reused.quotes(['MDA']);await settle();assertCap(safe.MDA,5_380_060_000,162_050_000);assert.equal(reused.calls.length,2);
let release;
const pending=new Promise(resolve=>{release=resolve;});
const slow=make({blockedStorage:true,onFetch:({symbols})=>symbols?.includes('MDA-CA')?pending:undefined});
const first=await slow.quotes(['MDA'],{fast:true});const second=await slow.quotes(['MDA']);
assert.equal(first.MDA.price,33.20);assert.equal(second.MDA.mcap,null);
assert.equal(slow.calls.filter(c=>c.includes('MDA-CA')).length,1,'Concurrent warmup shares one home request');
release({FormattedQuoteResult:{FormattedQuote:rows['MDA-CA']}});await settle();
assertCap(first.MDA,5_380_060_000,162_050_000);assertCap(second.MDA,5_380_060_000,162_050_000);

const failed=make({onFetch:({symbols})=>{if(symbols?.includes('MDA-CA'))throw Error('HTTP 403');}});
const healthy=await failed.quotes(['MDA','AAPL']);await settle();
assert.equal(healthy.MDA.price,33.20);assert.equal(healthy.MDA.mcap,null);assert.equal(healthy.AAPL.mcap,3.5e12);
assert.equal(failed.store.has(cacheKey),false,'Provider failure is not a definitive negative');
await failed.quotes(['MDA']);await settle();assert.equal(failed.calls.filter(c=>c.includes('MDA-CA')).length,1,'Slow retry after provider failure');
failed.jump(5*60e3+1);await failed.quotes(['MDA']);await settle();assert.equal(failed.calls.filter(c=>c.includes('MDA-CA')).length,2);
console.log('PASS home shares: MDA USD cap and shares; CGAU/BTG aliases and TSXV; KGC/strict ID guard; grouping, cache/expiry, identity change, exclusions, non-blocking fetch, concurrent dedup and failure backoff');
