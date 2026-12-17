'use strict';
// Derived display artifacts only. The authoritative news.json is never rewritten.
// Run as a script it writes news-recent.json (50 newest) FIRST, then the additive paged archive next to the output file:
// news-archive/pNNNNN.json (PAGE=300 items each, items newest-first inside a page) and news-archive/index.json LAST.
// Pages are numbered from the oldest item. Backdated inserts or edits can change full pages without changing their count.
// The index lists pages newest-first and fingerprints their exact bytes.
// With a frozen archive, a failure removes the recent file so clients use the validated full fallback.
// With no frozen archive, preserve the original standalone recent-snapshot behavior.
const fs=require('node:fs'),path=require('node:path');
const {FOLDER,PAGE_SIZE,sha,readFrozen,unionInOriginalOrder}=require('./news-frozen.cjs');
function time(v){const s=String(v||'');let m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);if(m)return Date.UTC(+m[1],+m[2]-1,+m[3],+(m[4]||0),+(m[5]||0));m=s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2,4})(?:\s+(\d{1,2}):(\d{2}))?/);return m?Date.UTC(m[3].length===2?2000 + +m[3]:+m[3],+m[2]-1,+m[1],+(m[4]||0),+(m[5]||0)):null;}
function pick(o,keys){for(const k of keys)if(o[k]!=null&&String(o[k]).trim())return String(o[k]).trim();return '';}
function sorted(items){return items.map((o,i)=>({o,i,t:time(pick(o,['date','תאריך'])),u:time(pick(o,['uploaded','הועלה']))})).sort((a,b)=>((b.u??b.t??0)-(a.u??a.t??0))||((b.t??-Infinity)-(a.t??-Infinity))||a.i-b.i);}
function recent(items){return sorted(items).slice(0,50).map(x=>x.o);}
const PAGE=PAGE_SIZE;
function archive(items,archiveSha){const asc=sorted(items).map(x=>x.o).reverse(),files=[];
  for(let k=0;k<asc.length;k+=PAGE){const n=files.length+1,id='p'+String(n).padStart(5,'0'),part=asc.slice(k,k+PAGE).reverse();files.push({id,file:'news-archive/'+id+'.json',count:part.length,open:k+PAGE>=asc.length,body:{version:1,page:n,count:part.length,items:part}});}
  files.reverse();for(const f of files){f.bytes=JSON.stringify(f.body);f.sha256=sha(f.bytes);}
  return {files,index:{version:1,archive_sha256:archiveSha,total:items.length,page_size:PAGE,pages:files.map(f=>({id:f.id,file:f.file,count:f.count,open:f.open,sha256:f.sha256}))}};}
function writeAtomic(file,text){fs.writeFileSync(file+'.tmp',text);fs.renameSync(file+'.tmp',file);}

function snapshot(bytes,frozen){
  const j=JSON.parse(bytes),items=Array.isArray(j)?j:j?.items;
  if(!Array.isArray(items)||items.some(o=>!o||typeof o!=='object'||Array.isArray(o)))throw new Error('Invalid news archive');
  return {items:unionInOriginalOrder(items,frozen),sha:frozen?sha(bytes,frozen.bytes):sha(bytes)};
}
function recentSnapshot(s){return {version:1,archive_sha256:s.sha,total:s.items.length,items:recent(s.items)};}
function build(bytes,frozen){return recentSnapshot(snapshot(bytes,frozen));}
function buildArchive(bytes,frozen){const s=snapshot(bytes,frozen);return archive(s.items,s.sha);}
function writeArchive(output,a){
  const dir=path.join(path.dirname(output),'news-archive');
  fs.mkdirSync(dir,{recursive:true});
  const keep=new Set(a.files.map(f=>f.id+'.json'));
  for(const f of a.files)writeAtomic(path.join(dir,f.id+'.json'),f.bytes);
  for(const file of fs.readdirSync(dir))if(/^p[0-9]{5}\.json$/.test(file)&&!keep.has(file))fs.unlinkSync(path.join(dir,file));
  writeAtomic(path.join(dir,'index.json'),JSON.stringify(a.index));
  console.log('News archive: '+a.files.length+' pages, '+a.index.total+' items');
}
if(require.main===module){
  const input=process.argv[2]||'news.json',output=process.argv[3]||'news-recent.json';
  let hasFrozen=true;
  try{
    try{fs.lstatSync(path.join(path.dirname(input),FOLDER));}catch(e){if(e.code!=='ENOENT')throw e;hasFrozen=false;}
    const s=snapshot(fs.readFileSync(input),hasFrozen?readFrozen(path.dirname(input)):null);
    const result=recentSnapshot(s);
    writeAtomic(output,JSON.stringify(result));
    console.log('Recent news artifact: '+result.items.length+'/'+result.total+' items; archive SHA-256 '+result.archive_sha256);
    try{writeArchive(output,archive(s.items,s.sha));}
    catch(e){if(hasFrozen)throw e;console.warn('Warning: news archive files unavailable ('+e.message+'); news-recent.json is intact.');}
  }catch(e){
    if(hasFrozen)fs.rmSync(output,{force:true});
    console.error(e.message);
    process.exitCode=1;
  }
}
module.exports={build,recent,time,archive,buildArchive,PAGE};
