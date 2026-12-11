import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const html=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const book=JSON.parse(fs.readFileSync(new URL('../holdings/overlap-sector-sec-pair.json',import.meta.url),'utf8'));
const box=vm.createContext({});
const cut=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)+1));
vm.runInContext(cut('const OV_SECT =','const ovSectName')+cut('const ovIsSecPair =','function ovLoadSectorBooks')+'; this.run=ovSectorBooks;',box);
const s=box.run(book,'HACK','BUG'), r=box.run(book,'BUG','HACK');
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,`${a} ≠ ${b}`);
assert.equal(s.da.asOf,'2026-09-30'); assert.equal(s.db.asOf,'2026-08-31');
assert.equal(s.da.rows.length,23); assert.equal(s.db.rows.length,30);
close(s.ov,90.14820241); close(s.ov,r.ov);
for(const {head,list} of s.rows){
  for(const k of [2,3])close(head[k],list.reduce((n,t)=>n+t[k],0));
  const back=r.rows.find(x=>x.head[0]===head[0]);close(head[2],back.head[3]);close(head[3],back.head[2]);
}
const unknown=s.rows.find(x=>x.head[0]==='unclassified');
close(unknown.head[3],1.35709314); assert.equal(unknown.head[4],0);
assert.equal(unknown.list.length,2);
for(const k of [2,3])assert.equal(s.rows.reduce((n,t)=>n+t.list.filter(r=>r[k]>0).length,0),k===2?23:30);
assert.equal(box.run(book,'HACK','VOO'),null);
assert.equal(box.run({version:1,funds:{HACK:book.funds.HACK}},'HACK','BUG'),null);
const broken=structuredClone(book); broken.funds.BUG.rows.push(broken.funds.BUG.rows[0]);
assert.equal(box.run(broken,'HACK','BUG'),null);
assert.match(html,/pilot \? null : ovSector\(A, B\)/);
assert.match(html,/details data-ov-sector=/);
assert.match(html,/const A = etfData\[a\], B = etfData\[b\], R = ovCalc\(A.rows, B.rows\)/);
console.log('SEC pair: exact sector reconciliation, no cash overlay, reverse order, pair scope and fail-closed checks passed');
