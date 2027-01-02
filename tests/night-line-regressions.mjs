import fs from 'fs';import vm from 'vm';import assert from 'assert';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8');
const cut=(a,b)=>{const i=html.indexOf(a);assert.ok(i>=0,a);const j=html.indexOf(b,i);assert.ok(j>=0,b);return html.slice(i,j+b.length);};
const src=[
 cut('function addDays(ds, n){','}'),
 cut('const US_HOLIDAYS',"'2027-11-26']);"),
 cut('const tzFmt = {};',"return z.min < close+4*60 ? 'post' : 'closed';\n}"),
 cut('function etDate(dmy, hms){','catch(_){} return null')+' }',
 cut('function usPrevCloseMs(nd){','return 0; }'),
 cut('function preOf(q, now){','Object.assign({kind}, q.pre) : null; }'),
 cut('function regHoldOf(',"Object.assign({kind: p.kind || 'pre'}, p); }"),
 cut('function nightDropPre(',"q.pre = Object.assign({}, o, {chg, pct: q.price ? chg/q.price*100 : null}); }catch(e){} }"),
 "const yEk = k=>k === 'post' ? 'after' : k === 'night' ? 'night' : 'pre';",
 cut('function yMerge(key, q){',"vol:q.pre && q.pre.vol!=null ? q.pre.vol : null}; }"),
 cut('const NP_KEY','if(rec) ap(rec, u); } }catch(e){} }'),   // v527: npSave/npRestore read the one record,
 cut('function sqUp(s){','}'),
 cut('function sqApp(sym){',"u.slice(0,-4) : u; }"),
 cut('function sqMqKey(sym){',"a+'.CM=' : u; }"),
 cut('function sqValidDate(d){',"test(d||''); }"),
 cut('function sqNewer(a,b){','(b.updated||0); }'),
 cut('function sqBind(sym,q){','  return q; }'),
 cut('function sqRec(sym){','return a || b || null; }'),   // v526: one record per symbol
 cut('function yOne(q, kind, o, store, sym){',"vol:q.pre && q.pre.vol!=null ? q.pre.vol : null};\n  return true;\n}"),   // v526: yOne takes the app symbol for the same-session prior close
 cut('function yApply(o, tg){','if(any){ YWS.applied++; yQueue(); }\n}'),
 cut('function nightApply(q, S){','  npSave(false); }'),
].join('\n');
const store=new Map();
const sb={__now:0,haltOf:()=>null,yLast:{},yPrev:{},yPrevSet(){},state:{quotes:{}},mq:{},YWS:{subs:new Map(),applied:0,lastTick:0},FUT:[],IDX:[],idxData:{q:{},fut:{}},yDirtyH:new Set(),yDirtyQ:new Set(),yDirtyIdx:false,yQueue(){},zoned:undefined,num:v=>v==null||v===''?null:(isFinite(+v)?+v:null),fpRegPrev:()=>null,isCrypto:()=>false,yHoldKeys:()=>['AGLT'],wlData:{lists:[{items:[{sym:'DJT'}]}]},Intl,console,
 localStorage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,v)}};
sb.Date=class extends Date{constructor(...a){if(a.length===0)super(sb.__now);else super(...a);}static now(){return sb.__now;}};
vm.runInNewContext(src,sb);
const at=(s,off='-05:00')=>{sb.__now=new Date(s+off).getTime();return sb.__now;};
const T=s=>new Date(s+'-05:00').getTime();
// session helpers: Tue 2026-12-08 01:00 ET = night; this night's print 00:30 ET
const reset=()=>{sb.yLast={};sb.state.quotes={};sb.mq={};sb.YWS.subs=new Map();store.clear();};
// 1. CNBC refresh at night must not drop an existing night print (quiet symbol, old tick)
reset();at('2026-12-08T01:00:00');
const nightTs=T('2026-12-08T00:30:00');
let old={price:100,pre:{price:101,chg:1,pct:1,ts:nightTs,kind:'night'}};
let q={price:100,pre:{price:100.2,chg:.2,pct:.2,ts:sb.__now,kind:'pre'}};
sb.keepPre(old,q,'AGLT');assert.equal(q.pre.kind,'night');assert.equal(q.pre.price,101);assert.equal(q.pre.ts,nightTs);
q={price:100};sb.keepPre(old,q,'AGLT');assert.equal(q.pre.price,101);
q={price:100,pre:{price:100.4,ts:sb.__now,kind:'pre'}};sb.keepPre({price:100},q,'X');assert.equal(q.pre,undefined);   // nothing to keep: CNBC pre is dropped at night, no night line invented
q={price:100,pre:{price:100.5,ts:sb.__now,kind:'night',chg:.5,pct:.5}};sb.keepPre(old,q,'X');assert.equal(q.pre.price,100.5);   // a genuinely newer night print still wins
console.log('PASS CNBC refresh at night keeps an existing night print; CNBC pre is dropped; newer night print wins');
// 2. yMerge restores the stream tick over CNBC's pre at night
reset();at('2026-12-08T01:00:00');sb.yLast.AGLT={kind:'night',price:101,ts:nightTs};
q={price:100,pre:{price:100.2,ts:sb.__now,kind:'pre'}};sb.yMerge('AGLT',q);assert.equal(q.pre.kind,'night');assert.equal(q.pre.price,101);
console.log('PASS yMerge restores the stream night tick after a CNBC refresh');
// 3. nightApply with the REAL yOne / yApply (no stubs)
reset();at('2026-12-08T01:00:00');
sb.YWS.subs=new Map([['AGLT',new Set(['AGLT'])]]);
// 3a. leftover CNBC 'pre' stamped now + a Worker night print with an older ts (quiet stock / first open, empty NP_KEY)
sb.state.quotes.AGLT={price:100,pre:{price:100.2,chg:.2,pct:.2,ts:sb.__now,kind:'pre'}};sb.yLast.AGLT={kind:'night',price:101,ts:nightTs};
sb.nightApply({'AGLT':{price:101,ts:nightTs}},{applied:0});
assert.equal(sb.state.quotes.AGLT.pre.kind,'night');assert.equal(sb.state.quotes.AGLT.pre.price,101);assert.equal(sb.state.quotes.AGLT.pre.ts,nightTs);
// 3b. no night print anywhere, no stream tick: the Worker print still fills the row, mq row too
reset();at('2026-12-08T01:00:00');sb.YWS.subs=new Map([['AGLT',new Set(['AGLT'])]]);
sb.state.quotes.AGLT={price:100,pre:{price:100.2,ts:sb.__now,kind:'pre'}};sb.mq.AGLT={price:100,pre:{price:100.3,ts:sb.__now,kind:'pre'}};
sb.nightApply({'AGLT':{price:101,ts:nightTs}},{applied:0});assert.equal(sb.state.quotes.AGLT.pre.price,101);assert.equal(sb.mq.AGLT.pre.price,101);
// 3c. a row that already holds a night print >= x.ts is not overwritten by an older Worker print
sb.nightApply({'AGLT':{price:99,ts:nightTs-60000}},{applied:0});assert.equal(sb.state.quotes.AGLT.pre.price,101);assert.equal(sb.state.quotes.AGLT.pre.ts,nightTs);
sb.nightApply({'AGLT':{price:101,ts:nightTs}},{applied:0});assert.equal(sb.state.quotes.AGLT.pre.price,101);   // equal ts: untouched
// 3d. newest-wins among real night prints is unchanged
sb.nightApply({'AGLT':{price:101.3,ts:nightTs+60000}},{applied:0});assert.equal(sb.state.quotes.AGLT.pre.price,101.3);
console.log('PASS real yOne/yApply: Worker night print replaces a leftover CNBC pre even when older; older print never overwrites a newer night print; newest-wins kept');
// 3e. ~16:30 ET (post session): nightDropPre / keepPre do not drop CNBC pre/after, yOne unchanged
at('2026-12-08T16:30:00');q={price:100,pre:{price:100.4,ts:sb.__now,kind:'pre'}};sb.nightDropPre(q);assert.equal(q.pre.kind,'pre');
q={price:100,pre:{price:100.4,chg:.4,pct:.4,ts:sb.__now,kind:'after'}};sb.keepPre({price:100,pre:{price:99,ts:sb.__now-60000,kind:'after'}},q,'X');assert.equal(q.pre.kind,'after');assert.equal(q.pre.price,100.4);
const rowP={price:100,pre:{price:100.5,ts:sb.__now+1000,kind:'after'}};assert.equal(sb.yOne(rowP,'post',{p:100.1,t:sb.__now},'H'),false);   // newer pre still wins outside night
console.log('PASS after-session (16:30 ET): CNBC pre/after kept, yOne newest-wins unchanged');
// 4. persistence
reset();at('2026-12-08T01:00:00');
sb.state.quotes.AGLT={price:100,pre:{price:101,ts:nightTs,kind:'night'}};sb.state.quotes.DJT={price:20,pre:{price:21,ts:nightTs,kind:'night'}};sb.mq.DJT=sb.state.quotes.DJT;sb.mq.MSFT={price:400,pre:{price:401,ts:nightTs,kind:'night'}};   // v527: one record per symbol (state.quotes.DJT === mq.DJT); MSFT stays mq-only and must not be saved
sb.npSave(true);const saved=JSON.parse(store.get('portfolioTracker.nightPrints.v1'));assert.deepEqual(Object.keys(saved).sort(),['AGLT','DJT']);assert.equal(saved.MSFT,undefined);   // holdings + watchlist only, not the rest of mqassert.equal(saved.AGLT.price,101);
sb.state.quotes={AGLT:{price:100},DJT:{price:20}};sb.mq={MSFT:{price:400}};store.set('portfolioTracker.nightPrints.v1',JSON.stringify(Object.assign(JSON.parse(store.get('portfolioTracker.nightPrints.v1')),{MSFT:{price:401,prev:400,ts:nightTs}})));sb.npRestore();assert.equal(sb.mq.MSFT.pre,undefined);assert.equal(sb.state.quotes.AGLT.pre.price,101);assert.equal(sb.state.quotes.AGLT.pre.kind,'night');assert.equal(sb.state.quotes.DJT.pre.price,21);
// throttle: a second non-forced save within 30 s does not write
store.delete('portfolioTracker.nightPrints.v1');sb.npSave(false);assert.equal(store.has('portfolioTracker.nightPrints.v1'),false);
console.log('PASS saved night prints paint at boot through preOf; only valid night prints saved; throttled');
// 5. previous night rejected; other sessions untouched
reset();at('2026-12-08T01:00:00');store.set('portfolioTracker.nightPrints.v1',JSON.stringify({AGLT:{price:101,prev:100,ts:T('2026-12-07T01:00:00')}}));
sb.state.quotes={AGLT:{price:100}};sb.npRestore();assert.equal(sb.state.quotes.AGLT.pre,undefined);
at('2026-12-08T06:00:00');sb.state.quotes={AGLT:{price:100}};store.set('portfolioTracker.nightPrints.v1',JSON.stringify({AGLT:{price:101,prev:100,ts:nightTs}}));sb.npRestore();assert.equal(sb.state.quotes.AGLT.pre,undefined);   // pre session: restore is a no-op
// pre session: CNBC pre still replaces an older print, unchanged behaviour
q={price:100,pre:{price:100.4,chg:.4,pct:.4,ts:sb.__now,kind:'pre'}};sb.keepPre({price:100,pre:{price:101,ts:T('2026-12-08T04:30:00'),kind:'pre'}},q,'X');assert.equal(q.pre.price,100.4);
at('2026-12-08T11:00:00');q={price:100,pre:{price:100.4,ts:sb.__now,kind:'pre'}};sb.nightDropPre?.(q);assert.equal(q.pre.kind,'pre');   // regular session: not dropped
console.log('PASS previous night rejected; no change in pre/after/regular sessions');
// 6. wiring
assert.ok(html.includes("renderAll();\ntry{ nightPoll(true); }catch(e){}"));
assert.ok(html.includes('try{ npRestore(); }catch(e){}'));
assert.ok(html.includes("if(document.hidden) npSave(true); else { try{ nightPoll(true); }catch(e){} }"));
assert.ok(html.includes("now - NW.at >= (force ? 0 : 3000)"));
assert.ok(html.includes("function yMerge(key, q){")&&/nightDropPre\(q\);/.test(html));
assert.ok(Number(sw.match(/portfolio-shell-v(\d+)/)[1])>=387);
console.log('PASS wiring: boot restore, first poll after first renderAll, visible poll, pagehide save, sw >= v387');
