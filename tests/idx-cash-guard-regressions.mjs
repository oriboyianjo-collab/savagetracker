import fs from 'fs';import vm from 'vm';import assert from 'assert';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const cut=(a,b)=>{const i=html.indexOf(a);assert.ok(i>=0,a);const j=html.indexOf(b,i);assert.ok(j>=0,b);return html.slice(i,j+b.length);};
const src=[
 cut('function addDays(ds, n){','}'),
 cut('function zoned(tz, now){','min:(+p.hour%24)*60 + +p.minute};\n}'),
 cut('const CME_IDX_FULL','15*60e3; }'),
 cut("const FUT = [{k:'spx'",';'),
 cut('function idxCashOk(x){','}'),
 cut('function idxQ(x, now){','return null; }'),
 cut('function idxPurgeBad(){','return ch; }'),
 cut('function idxStockTile(x){',"!/^US\\d+Y$/.test(s); }"),
 cut('async function idxApply(q){','\n}\n// Cache one recent usable session').replace(/\n\/\/ Cache one recent usable session$/,''),
].join('\n');
function mk(){
  const calls=[]; let release=null;
  const sb={idxData:{q:{},sp:{},fut:{},fsp:{}},tzFmt:{},Intl,Date,console,
   IDX:[{k:'spx',s:'.SPX',n:'S&P 500',alt:'SPY'},{k:'ndx',s:'.NDX',n:'Nasdaq 100',alt:'QQQ'},{k:'sec:xlk',s:'XLK',n:'XLK',alt:'XLKALT'}],
   cnbcQuotes:(syms)=>{calls.push(syms.slice()); return new Promise(res=>{ release=()=>res(Object.fromEntries(syms.map(s=>[s,{price:100,prev:99,status:'PRE_MKT',ts:1,date:'2026-12-04'}]))); setTimeout(release,5); });},
   yMergeIdx(){},futPoll(){},idxSave(){},renderIdx(){},idxSpark(){return Promise.resolve();},idxFutLive:()=>false};
  vm.runInNewContext(src+';this.idxApply=idxApply;this.idxPurgeBad=idxPurgeBad;this.idxQ=idxQ;this.idxCashOk=idxCashOk;',sb);
  return {sb,calls};
}
const cashQ=(p,pv)=>({'.SPX':{price:p,prev:pv,status:'REG_MKT',ts:1,date:'2026-12-04'},'.NDX':{price:26895.387,prev:27610.993,status:'REG_MKT',ts:1,date:'2026-12-04'}});
// (a) refreshPrices call without cash, then fpOnFill call with the locked pair, then slow alt: the pair stays, no SPY/QQQ request
{ const {sb,calls}=mk();
  const p1=sb.idxApply({});                                  // refreshPrices: .SPX/.NDX filtered out
  const p2=sb.idxApply(cashQ(7297.07,7405.98));              // fpOnFill: locked prior close
  await Promise.all([p1,p2]); await new Promise(r=>setTimeout(r,20));
  const q=sb.idxData.q.spx;
  assert.equal(q.sym,'.SPX'); assert.equal(q.etf,false); assert.equal(q.last,7297.07); assert.equal(q.prev,7405.98);
  assert.equal(sb.idxData.q.ndx.sym,'.NDX');
  assert.ok(!calls.some(c=>c.includes('SPY')||c.includes('QQQ')),JSON.stringify(calls));
  assert.equal(sb.idxCashOk({k:'spx',s:'.SPX'}),true);
  console.log('PASS (a) cash -> cash -> slow alt: .SPX pair and locked prev kept, no SPY/QQQ request for spx/ndx'); }
// (b) saved SPY/QQQ pairs are purged; futures fallback until the cash pair arrives
{ const {sb}=mk(); sb.idxData.q.spx={last:728.08,prev:739.18,sym:'SPY',etf:true,status:'PRE_MKT',date:'2026-12-04'}; sb.idxData.q.ndx={last:654.41,prev:672.16,sym:'QQQ',etf:true,date:'2026-12-04'}; sb.idxData.sp.spx={sym:'SPY',date:'2026-12-04',pts:[1,2]};
  assert.equal(sb.idxPurgeBad(),true);
  assert.equal(sb.idxData.q.spx,undefined); assert.equal(sb.idxData.q.ndx,undefined); assert.equal(sb.idxData.sp.spx,undefined);
  sb.idxData.q.spx={last:728.08,prev:739.18,sym:'SPY',etf:true}; await sb.idxApply({});          // also purged at the start of idxApply
  assert.equal(sb.idxData.q.spx,undefined);
  assert.equal(sb.idxQ({k:'spx',s:'.SPX'}),null);                                                   // no cash, futures not live here: "—", never SPY
  await sb.idxApply(cashQ(7297.07,7405.98)); assert.equal(sb.idxQ({k:'spx',s:'.SPX'}).sym,'.SPX');
  assert.ok(/idxData\.fsp = \{\};[^\n]*\nidxPurgeBad\(\);/.test(html));
  console.log('PASS (b) saved SPY/QQQ pairs purged at load and at idxApply start, cash pair accepted afterwards'); }
// (c) live poll: price but no prev keeps the locked prev
{ const {sb}=mk(); await sb.idxApply(cashQ(7297.07,7405.98));
  await sb.idxApply({'.SPX':{price:7310.5,prev:null,status:'REG_MKT',ts:2,date:'2026-12-04'}});
  const q=sb.idxData.q.spx; assert.equal(q.last,7310.5); assert.equal(q.prev,7405.98); assert.equal(q.sym,'.SPX'); assert.equal(sb.idxCashOk({k:'spx',s:'.SPX'}),true);
  console.log('PASS (c) price without prev keeps the PLK-locked prev, tile stays a usable cash pair'); }
// (d) user-added ETF tile keeps its alt behavior
{ const {sb,calls}=mk(); await sb.idxApply(cashQ(7297.07,7405.98));
  assert.ok(calls.some(c=>c.includes('XLKALT'))); const x=sb.idxData.q['sec:xlk']; assert.equal(x.etf,true); assert.equal(x.sym,'XLKALT');
  assert.ok(!calls.some(c=>c.includes('SPY')||c.includes('QQQ')));
  console.log('PASS (d) user-added tile still fetches and stores its alt'); }
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8'); assert.ok(Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=390);
console.log('PASS (e) sw.js v390');
