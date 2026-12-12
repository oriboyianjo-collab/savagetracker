import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const read=p=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
const html=read('index.html'), manifest=JSON.parse(read('holdings/sectors/index.json'));
const pick=t=>{const m=manifest.funds[t];return JSON.parse(read(`holdings/sectors/${t}.${m.accession}.${m.taxonomy}.json`));};
const q=pick('QQQ'),d=pick('DRAM'),box=vm.createContext({I18n:{language:'en'},esc:String,ovSectName:String,ovSecOpen:new Set(),Date:class extends Date{static now(){return Date.parse('2026-12-12');}}});
const cut=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)+1));
vm.runInContext(cut('const OV_SECT =','const ovSectName')+cut('const ovIsSecPair =','function ovLoadSectorBooks')+cut('function ovSectorCatalogEntry','function ovCatalogSectorBooks')+cut('function ovSectorFallbackRow','function ovSecHolding')+'; this.books=ovSectorBooks; this.snapshot=ovSectorCatalogSnapshot; this.fallback=ovSectorFallbackRow;',box);
const snap=(x,m=manifest.funds[x.symbol])=>box.snapshot(x.symbol,m,x);
assert.ok(snap(q)&&snap(d));
assert.equal(snap({...d,rows:d.rows.slice(1)}),null);
assert.equal(snap({...d,filedStockWeights:{common:56,preferred:0}}),null);
assert.equal(snap({...d,full:false}),null);
assert.equal(snap({...d,basis:'sec-direct-equity'},{...manifest.funds.DRAM,basis:'sec-direct-equity'}),null);
assert.equal(snap({...d,rows:d.rows.map((r,i)=>i?r:[...r.slice(0,2),'0',r[3]])}),null);
const book={version:1,funds:{QQQ:snap(q),DRAM:snap(d)}};
for(const [a,b] of [['QQQ','DRAM'],['DRAM','QQQ']]){
 const result=box.books(book,a,b),tech=result.rows.find(r=>r.head[0]==='technology');
 assert.equal(result.ov.toFixed(2),'56.82');assert.equal(tech.list.length,46);
 assert.deepEqual([tech.head[2].toFixed(2),tech.head[3].toFixed(2)],a==='QQQ'?['56.98','56.82']:['56.82','56.98']);
 for(const {head,list} of result.rows) for(const j of [2,3])assert.ok(Math.abs(head[j]-list.reduce((v,r)=>v+r[j],0))<1e-10);
}
const row=['technology','',99.92,23.66,23.66];
const f=box.fallback(row,99.92,['DRNZ']);
assert.match(f,/<details data-ov-sector="technology"><summary/);assert.match(f,/99.92%.*23.66%/);assert.match(f,/unavailable for DRNZ/);assert.doesNotMatch(f,/data-ovcompany/);
box.I18n.language='he';box.ovSecOpen.add('technology'); assert.match(box.fallback(row,99.92,['DRNZ']),/<details data-ov-sector="technology" open>/);assert.match(box.fallback(row,99.92,['DRNZ']),/פירוט מניות מאומת/);
console.log('Reconciled sleeve gates, full-stock sum, both pair orders and EN/HE fallback passed');
