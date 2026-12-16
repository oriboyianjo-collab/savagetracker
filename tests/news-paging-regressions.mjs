import fs from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import builder from '../scripts/build-news-recent.cjs';
const src=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const sw=fs.readFileSync(new URL('../sw.js',import.meta.url),'utf8');
assert(src.includes('o.u=u!=null?u:(o.t||0)'),'sort fallback to article date');
assert(!/o\.u=u!=null\?u:keep\[k\]/.test(src),'no seen-based sort fallback');
assert(src.includes('newsPage.items.length<20')&&src.includes("M.length<20&&(q||newsCat!=='all')"),'20-result early stop retained');

const rows=Array.from({length:601},(_,i)=>({id:'n'+i,title:'Row '+i,uploaded:new Date(Date.UTC(2025,0,i+1)).toISOString().slice(0,10)}));
const backfill={id:'backfill',title:'Rare archive-only search',uploaded:rows[70].uploaded};
function generation(items){const bytes=Buffer.from(JSON.stringify(items));return {recent:builder.build(bytes),...builder.buildArchive(bytes)};}
const latest={id:'latest',title:'Unrelated new headline',uploaded:'2028-01-01'};
const older=generation(rows),unrelated=generation([...rows,latest]),newer=generation([...rows,latest,backfill]);
assert.equal(older.index.pages[1].count,newer.index.pages[1].count);
assert.equal(older.index.pages[2].count,newer.index.pages[2].count);
assert.notEqual(older.index.pages[2].sha256,newer.index.pages[2].sha256);
assert(!newer.recent.items.some(o=>o.id===backfill.id));
const json=x=>new Response(JSON.stringify(x));
const reqs=[],timers=[];
let recent=older.recent,index=older.index,stalePage=false,active=newer,holdPage=null;
let clock=100000,applied,visible,renderCount=0;
const q={value:'Rare archive-only search'},count={hidden:false,textContent:''};
const ctx={newsSeq:0,newsRequest:null,newsItems:[],newsLanguage:'he',newsArchiveComplete:false,newsRecentMeta:null,newsLoadState:'',alNewsTick:0,newsAt:0,newsErr:false,newsPage:null,newsCat:'all',
  newsLang:()=> 'he',newsSnapshotRead:()=>null,newsSnapshotSave:()=>{},newsStateText:()=>ctx.newsLoadState,$:id=>id==='newsQ'?q:count,
  newsRender:()=>{renderCount++;visible=applied?.filter(x=>x.title.includes(q.value))||[];ctx.newsPage={at:visible.length,items:visible};},
  ContentLanguage:{originalIdentity:(_,o)=>o.id},
  newsApplyItems:async(items,{complete=false,seq})=>{if(seq!==ctx.newsSeq)return false;applied=items;ctx.newsItems=items;ctx.newsArchiveComplete=complete;ctx.newsRender();return true;},
  Date:{now:()=>clock},crypto:webcrypto,TextDecoder,AbortController,
  setTimeout:(f,n)=>{if(n===30000)timers.push(f);return 0;},clearTimeout:()=>{},
  fetch:async(path,options)=>{
    reqs.push([path,options]);
    if(path==='news-recent.json')return json(recent);
    if(path==='news-archive/index.json')return index?json(index):new Response(null,{status:404});
    const id=path.match(/p\d{5}/)?.[0];
    const record=(stalePage&&id==='p00001'?older:active).files.find(p=>p.id===id);
    if(holdPage&&id==='p00001')await holdPage;
    return new Response(record.bytes);
  }};
const start=src.indexOf('async function loadNews(){'),end=src.indexOf('// v56: search',start);
assert(start>0&&end>start);
vm.createContext(ctx);
vm.runInContext(src.slice(start,end)+`;globalThis.dev={loadNews,newsLoadMore,state:()=>({sha:newsIdx?.archive_sha256,loaded:[...newsPagesLoaded],older:[...newsOlder.values()].flat().map(o=>o.id)})};`,ctx);
function assertUnique(){assert.equal(new Set(applied.map(o=>o.id)).size,applied.length,'displaced rows are not duplicated');}
async function loadAll(){await ctx.dev.newsLoadMore();await ctx.dev.newsLoadMore();}

// Warm the old generation in this same session, including complete in-memory pages.
active=older;await ctx.dev.loadNews();await loadAll();
assert.equal(ctx.newsArchiveComplete,true);assert.equal(visible.length,0);assert.equal(ctx.dev.state().older.length,601);assertUnique();
assert.equal(reqs.filter(([p])=>p==='news-archive/index.json').length,1);
assert(reqs.some(([p,o])=>p==='news-archive/p00001.json?v='+older.index.pages[2].sha256.slice(0,12)&&o.headers['X-Savage-News-SHA256']===older.index.pages[2].sha256));
// An unrelated new article advances the archive but changes only the open page.
for(const p of older.index.pages.slice(1))assert.equal(p.sha256,unrelated.index.pages.find(x=>x.id===p.id).sha256);
const startUnrelated=reqs.length;
recent=unrelated.recent;index=unrelated.index;active=unrelated;await ctx.dev.loadNews();
assert.equal(ctx.dev.state().older.length,600,'both unchanged closed pages retained in memory');
await loadAll();
assert.deepEqual(reqs.slice(startUnrelated).filter(([p])=>p.includes('?v=')).map(([p])=>p),['news-archive/p00003.json?v='+unrelated.index.pages[0].sha256.slice(0,12)]);
assert.equal(ctx.newsArchiveComplete,true);assertUnique();
// The recent feed advances first. Don't use an older index or present the empty result as complete.
recent=newer.recent;await ctx.dev.loadNews();
assert.equal(ctx.newsArchiveComplete,false);assert.equal(ctx.newsLoadState,'offline');assert.equal(applied.length,50,'unconfirmed older pages are hidden, not discarded before the matching index');assert(timers.length>0);
// Index matches now, but one shard at the new URL still returns valid-looking old bytes with the same count.
index=newer.index;active=newer;stalePage=true;await ctx.dev.loadNews();await loadAll();
assert.equal(ctx.newsArchiveComplete,false);assert.equal(ctx.newsLoadState,'offline');assert.equal(visible.length,0);
assert(!ctx.dev.state().loaded.some(x=>x.startsWith('p00001#')),'old bytes not marked loaded under new digest');
// Same URL recovers without changing profile or clearing cache.
stalePage=false;clock+=30001;await ctx.dev.newsLoadMore();
assert.equal(ctx.newsArchiveComplete,true);assert.deepEqual(Array.from(visible,o=>o.id),['backfill']);assert.equal(applied.length,603);assertUnique();
assert(reqs.filter(([p,o])=>p==='news-archive/index.json'&&o.cache==='no-cache').length===4);
assert(renderCount>3);

// 404 is incomplete and backs off, even if scroll/search repeatedly re-enters.
recent=older.recent;index=null;await ctx.dev.loadNews();const prior=reqs.length;
for(let i=0;i<50;i++) await ctx.dev.newsLoadMore();
assert.equal(reqs.length,prior);assert.equal(ctx.newsArchiveComplete,false);assert.equal(ctx.newsLoadState,'offline');

// An in-flight page from a prior generation cannot merge into a newer search result.
active=older;index=older.index;await ctx.dev.loadNews();await ctx.dev.newsLoadMore();
let release;holdPage=new Promise(r=>{release=r;});const priorPage=ctx.dev.newsLoadMore();
await Promise.resolve();recent=newer.recent;index=newer.index;active=newer;await ctx.dev.loadNews();release();await priorPage;holdPage=null;
assert.equal(ctx.dev.state().loaded.length,0);assert.equal(ctx.dev.state().older.length,0);await loadAll();assert.deepEqual(Array.from(visible,x=>x.id),['backfill']);

// Run the deployed worker's fetch handler with Cache Storage mocked. A wrong response is not cached;
// when the CDN catches up, one network response primes the cache and further reads make no network request.
let handle,networkPage=older.files.at(-1),networkCalls=0;const cache=new Map();
vm.runInNewContext(sw,{self:{location:{origin:'https://tracker.example'},addEventListener:(k,fn)=>{if(k==='fetch')handle=fn;}},URL,crypto:webcrypto,
  fetch:async()=>{networkCalls++;return new Response(networkPage.bytes);},
  caches:{open:async()=>({match:async k=>cache.get(k.url)?.clone(),put:async(k,r)=>cache.set(k.url,r),keys:async()=>[...cache.keys()],delete:async k=>cache.delete(k)})}});
const workerRequest=p=>{let response;const url='https://tracker.example/'+p.file+'?v='+p.sha256.slice(0,12);handle({request:new Request(url,{headers:{'X-Savage-News-SHA256':p.sha256}}),respondWith:pending=>{response=pending;}});return response;};
const before=older.index.pages.at(-1),same=unrelated.index.pages.at(-1),changed=newer.index.pages.at(-1);
await workerRequest(before);assert.equal(cache.size,1);assert.equal(networkCalls,1);
await workerRequest(same);assert.equal(cache.size,1);assert.equal(networkCalls,1,'same page hash hits cache after unrelated generation');
await workerRequest(changed);assert.equal(cache.size,1,'stale bytes not stored at new page key');assert.equal(networkCalls,2);
networkPage=newer.files.at(-1);await workerRequest(changed);assert.equal(cache.size,2);
await workerRequest(changed);assert.equal(networkCalls,3);
console.log('archive paging: unchanged pages reused, same-count stale shard rejected and retried, mixed index rejected, old requests discarded, 404 backoff and 20-result stop passed');
