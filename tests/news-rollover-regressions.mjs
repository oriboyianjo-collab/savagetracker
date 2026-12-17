import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import frozen from '../scripts/news-frozen.cjs';
import rollover from '../scripts/news-rollover.cjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const script=path.join(root,'scripts/news-rollover.cjs');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'rollover-'));
const live=path.join(tmp,'news.json');
const file=name=>path.join(tmp,frozen.FOLDER,name);
const rows=(first,last)=>Array.from({length:last-first+1},(_,i)=>{
  const n=i+first;
  return {'מזהה':`n-${n}`,'תאריך':'2026-12-01','הועלה':'2026-12-01 08:00',
    'כותרת':`ידיעה ${n}, : valid`, 'קישור':`https://example.test/${n}`,
    'מקורות':[{url:`https://example.test/extra/${n}`},{url:''},{url:`https://example.test/${n}`} ]};
});
const out=(...args)=>spawnSync(process.execPath,[script,...args],{cwd:tmp,encoding:'utf8'});
const pass=(...args)=>{const r=out(...args);assert.equal(r.status,0,r.stderr||r.stdout);return r.stdout;};
const fail=(message,...args)=>{const r=out(...args);assert.equal(r.status,1,r.stderr);assert.match(r.stderr,message);};
const save=arr=>fs.writeFileSync(live,JSON.stringify(arr));
const digestTree=()=>{
  const paths=fs.readdirSync(tmp).flatMap(p=>p===frozen.FOLDER?fs.readdirSync(file('')).map(s=>`${p}/${s}`):[p]);
  return paths.sort().map(p=>[p,frozen.sha(fs.readFileSync(path.join(tmp,p)))]);
};
try{
  const initial=rows(1,2302), moveAhead=initial.splice(2,1)[0];initial.unshift(moveAhead);
  initial.splice(70,0,{'כותרת':'No n-ID, never frozen'});
  const pyFormat=execFileSync('python3',['-c',`import json,sys; print(json.dumps(json.load(sys.stdin), ensure_ascii=False))`],{input:JSON.stringify(initial)});
  for(const [fmt,encode] of Object.entries(rollover.formats)){
    for(const nl of ['', '\n']){
      const source=Buffer.from(encode(initial)+nl);const p=rollover.planSplit(source,null,true);
      assert.equal(p.format,fmt);assert.deepEqual(p.changes.get('news.json'),Buffer.from(encode(initial.filter(o=>frozen.numericId(o)===null||frozen.numericId(o)>=303))+nl));
    }
  }
  assert.equal(rollover.readNews(pyFormat).format,'default');
  fs.writeFileSync(live,pyFormat);
  const beforeDry=digestTree(),dry=JSON.parse(pass('--initial','--dry-run'));
  assert.equal(dry.after.items,2001);assert.equal(dry.frozen_items,302);
  assert.equal(dry.keptMin,303);assert.equal(dry.keptMax,2302);assert.equal(dry.overlap+dry.missing+dry.duplicates,0);
  assert.deepEqual(digestTree(),beforeDry);
  pass('--initial');
  fail(/no existing frozen archive/,'--initial');
  const holdPage=fs.readFileSync(file('p00001.json')),openPage=fs.readFileSync(file('p00002.json'));
  const seeded=JSON.parse(fs.readFileSync(live));
  assert.deepEqual(seeded,initial.filter(o=>frozen.numericId(o)===null||frozen.numericId(o)>=303));
  const ids=frozen.readFrozen(tmp);assert.equal(ids.items.length,302);assert.equal(ids.manifest.max_id,2302);
  assert.deepEqual(frozen.unionInOriginalOrder(seeded,ids),initial);
  const exactLimit=[...seeded,...rows(2303,2304)];
  exactLimit.at(-1).pad='x'.repeat(6000000-Buffer.byteLength(JSON.stringify(exactLimit))-9); // ,"pad":"" adds nine bytes
  save(exactLimit);
  assert.equal(fs.statSync(live).size,6000000);
  assert.match(pass(),/no rollover needed/);
  const only2000=structuredClone(seeded);only2000.at(-1).pad='x'.repeat(6000001);
  save(only2000);assert.match(pass(),/no rollover needed/);
  const incoming=rows(2303,2603);incoming.at(-1).pad='x'.repeat(6000001);
  const archivedCopy=initial[0];save([...seeded,...incoming,archivedCopy]);
  const beforeRolling=digestTree(),preview=JSON.parse(pass('--dry-run'));
  assert.equal(preview.frozen_pages,3);assert.equal(preview.frozen_items,603);
  assert.deepEqual(digestTree(),beforeRolling);
  const proof=JSON.parse(pass());assert.equal(proof.result,'PASS');
  assert.deepEqual(fs.readFileSync(file('p00001.json')),holdPage,'full frozen page untouched');
  assert.notDeepEqual(fs.readFileSync(file('p00002.json')),openPage,'only the last partial page can be filled');
  assert.equal(JSON.parse(fs.readFileSync(file('p00002.json'))).count,300);
  assert.equal(JSON.parse(fs.readFileSync(file('p00003.json'))).count,3);
  const after=rollover.readNews(fs.readFileSync(live)),archive=frozen.readFrozen(tmp);
  assert.deepEqual(frozen.unionInOriginalOrder(after.items,archive),[...initial,...incoming]);
  assert.equal(archive.manifest.max_id,2603);
  const knownLinks=fs.readFileSync(file('links.txt'),'utf8');
  assert(knownLinks.endsWith('\n'));assert(knownLinks.includes('https://example.test/extra/3\n'));
  assert(!knownLinks.includes('https://example.test/extra/2603\n'));
  const good=after.items.slice(), before=[...initial,...incoming];
  assert.throws(()=>rollover.verifyPlan(before,{items:good.slice(1)},archive,2603),/Missing/);
  assert.throws(()=>rollover.verifyPlan(before,{items:good.map((o,i)=>i?o:{...o,'כותרת':'edited'})},archive,2603),/Changed or displaced/);
  save([...after.items,...rows(2604,2606),{...archivedCopy,'כותרת':'conflicting content'}]);
  const conflict=digestTree();fail(/Conflicting frozen duplicate: n-3/);
  assert.deepEqual(digestTree(),conflict);
  const fileBytes=fs.readFileSync(file('links.txt'));fs.appendFileSync(file('links.txt'),'broken');
  const damaged=digestTree();fail(/Frozen links.txt mismatch/,'--dry-run');assert.deepEqual(digestTree(),damaged);
  fs.writeFileSync(file('links.txt'),fileBytes);

  const result=execFileSync('python3',['-B','-c',String.raw`
import importlib.util, pathlib, sys
base, local = sys.argv[1:]
spec = importlib.util.spec_from_file_location('news_official', pathlib.Path(base, 'automation/news_official.py'))
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
files = {str(p.relative_to(local)): str(p) for p in pathlib.Path(local,'news-archive-frozen').iterdir()}
class Repo:
    def blob_bytes(self, blob): return pathlib.Path(blob).read_bytes()
max_id, links = m.frozen_writer_state(Repo(), files)
assert max_id == 2603 and 'https://example.test/3' in links and 'https://example.test/extra/3' in links
assert m.next_news_id([{'מזהה':'n-1'}],max_id)==2604
assert m.next_news_id([{'מזהה':'n-3000'}],max_id)==3001
assert m.frozen_writer_state(Repo(),{})==(0,set())
class Bad:
    def blob_bytes(self, blob): return b'invalid' if blob.endswith('manifest.json') else pathlib.Path(blob).read_bytes()
try: m.frozen_writer_state(Bad(), files)
except RuntimeError: pass
else: raise AssertionError('malformed manifest allowed')
print('official frozen ID, exact links, and fail-closed metadata')`,root,tmp],{encoding:'utf8'});
  assert.match(result,/official frozen ID/);

  // Run the actual browser fallback functions, including hash validation and failure states.
  const source=fs.readFileSync(path.join(root,'index.html'),'utf8');
  const start=source.indexOf('async function loadNews(){'),end=source.indexOf('// v56: search',start);
  const requestPaths=[],manifest=fs.readFileSync(file('manifest.json'));
  let manifestStatus=200,pageMode='good',supplied=[...after.items,archivedCopy],applied=[];
  const context={newsSeq:0,newsRequest:null,newsItems:[],newsLanguage:'he',newsArchiveComplete:false,newsRecentMeta:null,
    newsLoadState:'',alNewsTick:0,newsAt:0,newsErr:false,alFocus:null,$:()=>({}),newsLang:()=> 'he',
    newsSnapshotRead:()=>null,newsRender:()=>{},newsFromMd:()=>[],newsApplyItems:async (a,opt)=>{applied=a;context.newsItems=a;context.newsArchiveComplete=Boolean(opt.complete);},
    fetch:async (name,opts)=>{
      requestPaths.push([name,opts]);
      if(name==='news-recent.json'||name==='news.md')return new Response(null,{status:404});
      if(name==='news.json')return new Response(JSON.stringify(supplied));
      if(name===frozen.MANIFEST)return manifestStatus===200?new Response(manifest):new Response(null,{status:manifestStatus});
      if(pageMode==='error')return new Response(null,{status:503});
      const bytes=fs.readFileSync(path.join(tmp,name.split('?')[0]));
      return new Response(pageMode==='corrupt' ? Buffer.concat([bytes,Buffer.from('\n')]) : bytes);
    },setTimeout:()=>0,clearTimeout:()=>{},AbortController,TextDecoder,crypto:webcrypto};
  vm.createContext(context);vm.runInContext(source.slice(start,end)+'\nglobalThis.load=loadNews;',context);
  await context.load();assert.equal(context.newsArchiveComplete,true);
  assert.deepEqual(Array.from(applied,o=>o['מזהה']),before.map(o=>o['מזהה']));
  assert(requestPaths.some(([p,o])=>p.includes('p00001.json?v=')&&o.headers['X-Savage-News-SHA256']));
  for(const invalid of ['error','corrupt']){
    pageMode=invalid;await context.load();assert.equal(context.newsArchiveComplete,false);assert.equal(context.newsLoadState,'offline');
    assert.equal(applied.length,before.length,'preserve last visible full view; never apply partial data');
  }
  pageMode='good';supplied=[...after.items,{...archivedCopy,conflict:true}];await context.load();
  assert.equal(context.newsArchiveComplete,false);assert.equal(context.newsLoadState,'offline');
  manifestStatus=503;await context.load();assert.equal(context.newsArchiveComplete,false);assert.equal(context.newsLoadState,'offline');
  manifestStatus=404;supplied=after.items;await context.load();assert.equal(context.newsArchiveComplete,true);
  assert.equal(applied.length,after.items.length,'old no-frozen site remains compatible');
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
console.log('rollover regressions: split, formats, thresholds, append-only full pages, integrity, dry-run, official writer and browser fallback passed');
