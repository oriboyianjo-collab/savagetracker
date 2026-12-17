import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto'; import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const run=(dir)=>execFileSync('node',['scripts/build-news-recent.cjs',path.join(dir,'news.json'),path.join(dir,'news-recent.json')]);
const mk=(n,extra=[])=>{const a=[];for(let i=0;i<n;i++){const d=new Date(Date.UTC(2026,9,1)+i*3600e3*5);a.push({'מזהה':'n-'+i,date:d.toISOString().slice(0,10),uploaded:d.toISOString().slice(0,16).replace('T',' ')});}return a.concat(extra);};
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'nr-'));
const items=mk(700,[{'מזהה':'u-0',title:'no date'}]);
const bytes=Buffer.from(JSON.stringify(items));fs.writeFileSync(path.join(dir,'news.json'),bytes);
run(dir);
assert.ok(fs.readFileSync(path.join(dir,'news.json')).equals(bytes),'input untouched');
const rec=JSON.parse(fs.readFileSync(path.join(dir,'news-recent.json')));
const sha=crypto.createHash('sha256').update(bytes).digest('hex');
assert.equal(rec.version,1);assert.equal(rec.items.length,50);assert.equal(rec.total,701);assert.equal(rec.archive_sha256,sha);
const idx=JSON.parse(fs.readFileSync(path.join(dir,'news-archive','index.json')));
assert.equal(idx.archive_sha256,sha);assert.equal(idx.total,701);assert.equal(idx.page_size,300);
assert.deepEqual(idx.pages.map(p=>p.id),['p00003','p00002','p00001']);
assert.deepEqual(idx.pages.map(p=>p.open),[true,false,false]);
assert.equal(idx.pages.reduce((a,p)=>a+p.count,0),701);
const seen=new Set();let prev=null;
for(const p of idx.pages){const bytes=fs.readFileSync(path.join(dir,p.file));assert.equal(p.sha256,crypto.createHash('sha256').update(bytes).digest('hex'));const f=JSON.parse(bytes);assert.equal(f.items.length,p.count);f.items.forEach(o=>{assert.ok(!seen.has(o['מזהה']));seen.add(o['מזהה']);});}
assert.equal(seen.size,701);
const p3=JSON.parse(fs.readFileSync(path.join(dir,'news-archive','p00003.json')));
assert.deepEqual(rec.items.map(o=>o['מזהה']),p3.items.slice(0,50).map(o=>o['מזהה']));
// closed pages stay byte-stable when newer items arrive
const closed=['p00001','p00002'].map(id=>fs.readFileSync(path.join(dir,'news-archive',id+'.json')));
fs.writeFileSync(path.join(dir,'news.json'),JSON.stringify(mk(700,[{'מזהה':'u-0',title:'no date'}]).concat([{'מזהה':'new-1',date:'2027-06-01',uploaded:'2027-06-01 10:00'},{'מזהה':'new-2',date:'2027-06-02',uploaded:'2027-06-02 10:00'}])));
run(dir);
['p00001','p00002'].forEach((id,k)=>assert.ok(fs.readFileSync(path.join(dir,'news-archive',id+'.json')).equals(closed[k]),id+' changed'));
console.log('build-news-recent regressions passed');

// Frozen storage sorts IDs, not the feed. Reconstruct original positions before the unchanged date sort.
const fullDir=fs.mkdtempSync(path.join(os.tmpdir(),'nr-full-'));
const splitDir=fs.mkdtempSync(path.join(os.tmpdir(),'nr-frozen-'));
try{
  const all=mk(2405);
  // Explicit tied order contradicts numeric ID order, including a tie across the storage boundary.
  const tie={date:'2029-10-04',uploaded:'2029-11-07 10:13'};
  Object.assign(all[7],tie);Object.assign(all[2],tie);Object.assign(all[500],tie);
  const [a]=all.splice(7,1);all.splice(1,0,a);
  const backdated=all.at(-1);
  Object.assign(backdated,{date:'2026-10-01',uploaded:'2026-10-01 00:01'});
  const fixture=Buffer.from(JSON.stringify(all));
  const published=d=>name=>fs.readFileSync(path.join(d,'news-archive',name));
  const recent=d=>JSON.parse(fs.readFileSync(path.join(d,'news-recent.json')));
  for(const d of [fullDir,splitDir])fs.writeFileSync(path.join(d,'news.json'),fixture);
  run(fullDir);
  execFileSync(process.execPath,[path.resolve('scripts/news-rollover.cjs'),'--initial'],{cwd:splitDir});
  fs.mkdirSync(path.join(splitDir,'news-archive'));
  fs.writeFileSync(path.join(splitDir,'news-archive/p99999.json'),'stale');
  fs.writeFileSync(path.join(splitDir,'news-archive/keep.txt'),'unrelated');
  run(splitDir);
  assert(!fs.existsSync(path.join(splitDir,'news-archive/p99999.json')));
  assert(fs.existsSync(path.join(splitDir,'news-archive/keep.txt')));
  const index=JSON.parse(published(splitDir)('index.json'));
  assert.equal(index.total,2405);assert.equal(recent(splitDir).total,2405);
  const plannedDigest=crypto.createHash('sha256').update(fs.readFileSync(path.join(splitDir,'news.json')))
    .update(fs.readFileSync(path.join(splitDir,'news-archive-frozen/manifest.json'))).digest('hex');
  assert.equal(index.archive_sha256,plannedDigest);assert.equal(recent(splitDir).archive_sha256,plannedDigest);
  for(const {id} of index.pages)assert(published(fullDir)(id+'.json').equals(published(splitDir)(id+'.json')),id);
  assert.deepEqual(recent(splitDir).items,recent(fullDir).items);
  assert.deepEqual(recent(splitDir).items.slice(0,3).map(x=>x['מזהה']),['n-7','n-2','n-500']);
  const finalPage=JSON.parse(published(splitDir)('p00001.json'));
  assert(finalPage.items.some(x=>x['מזהה']===backdated['מזהה']),'high ID remains in the older date page');
  const livePath=path.join(splitDir,'news.json'),liveBytes=fs.readFileSync(livePath),live=JSON.parse(liveBytes);
  fs.writeFileSync(livePath,JSON.stringify([...live,all[0]]));run(splitDir);
  assert.equal(recent(splitDir).total,2405,'identical cross-storage duplicate counted once');
  fs.writeFileSync(livePath,JSON.stringify([...live,{...all[0],title:'conflict'}]));
  assert.throws(()=>run(splitDir),/Conflicting frozen duplicate/);
  assert(!fs.existsSync(path.join(splitDir,'news-recent.json')));
  fs.writeFileSync(livePath,liveBytes);run(splitDir);
  fs.appendFileSync(path.join(splitDir,'news-archive-frozen/p00001.json'),'\n');
  assert.throws(()=>run(splitDir),/SHA-256 mismatch/);
  assert(!fs.existsSync(path.join(splitDir,'news-recent.json')));
}finally{for(const d of [fullDir,splitDir])fs.rmSync(d,{recursive:true,force:true});}
console.log('frozen build: full page parity, tie order, backdated high ID, duplicates, stale files and corruption passed');
