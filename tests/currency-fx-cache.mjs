import assert from 'node:assert/strict';import {createRequire}from'node:module';const require=createRequire(import.meta.url);require('../portfolio-currency.js');const {DatedFx}=require('../portfolio-fx.js');let calls=[];const storage={getItem:()=>null,setItem:()=>{}};const f=new DatedFx({storage,fetchJSON:async url=>{calls.push(url);return[{date:'2026-10-16',base:'USD',quote:'ILS',rate:3.089}]}});await f.ensure(['USD','ILS','ILS'],'2026-10-16','2026-10-18');assert.equal(calls.length,1);assert.equal(f.rate('USD','ILS','2026-10-18').value,3.089);assert.equal(f.rate('USD','ILS','2026-10-15').value,null);assert.equal(f.rate('USD','ILS','2026-10-19').value,null);await f.ensure(['ILS'],'2026-10-16','2026-10-18');assert.equal(calls.length,1);const fail=new DatedFx({storage,fetchJSON:async()=>{throw Error('offline')}});await fail.ensure(['ILS'],'2026-10-16','2026-10-18');assert.equal(fail.rate('USD','ILS','2026-10-18').value,null);console.log('PASS provider-specific bounded coverage, weekend carry, no live fallback, cache and offline missing-data gating');
await fail.ensure(['ILS'],'2026-99-01','2026-11-08');assert.equal(fail.rate('USD','ILS','2026-99-01').value,null);console.log('PASS invalid dates do not crash provider loader');

const memory=new Map(), scoped={getItem:key=>memory.get(key),setItem:(key,value)=>memory.set(key,value)};
const ledgerFX=new DatedFx({storage:scoped,fetchJSON:f.fetchJSON});
const displayFX=new DatedFx({storage:scoped,cacheKey:'fixture.displayFX',fetchJSON:async()=>[{date:'2026-10-16',base:'USD',quote:'PLN',rate:4}]});
await ledgerFX.ensure(['ILS'],'2026-10-16','2026-10-18');
await displayFX.ensure(['PLN'],'2026-10-18','2026-10-18');
assert.equal(new DatedFx({storage:scoped}).rate('USD','PLN','2026-10-18').value,null);
assert.equal(new DatedFx({storage:scoped,cacheKey:'fixture.displayFX'}).rate('USD','PLN','2026-10-18').value,4);
assert.equal(new DatedFx({storage:scoped}).rate('USD','ILS','2026-10-18').value,3.089);
console.log('PASS presentation FX cache stays separate from dated accounting coverage');
