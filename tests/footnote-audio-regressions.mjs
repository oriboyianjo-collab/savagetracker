import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createRequire} from 'node:module';

const read=file=>fs.readFileSync(new URL('../'+file,import.meta.url),'utf8');
const html=read('index.html');
const between=(from,to)=>{
  const start=html.indexOf(from),end=html.indexOf(to,start+from.length);
  assert.ok(start>=0&&end>start);
  return html.slice(start,end);
};
const ctx=vm.createContext({tab:'footnote'});
vm.runInContext(between('function fnNormalizeAudio(', 'let fnAudioPlayer=')+
  between('function fnAudioClock(', 'function fnStopAudio(')+
  between('function fnNormalize(items)', 'const fnSearchText='),ctx);
const summary={src:'footnote-audio/article-en/summary.mp3',durationSeconds:50};
const full={src:'footnote-audio/article-en/full.mp3',durationSeconds:780};
const valid={summary,full};
assert.equal(JSON.stringify(ctx.fnNormalizeAudio(valid)),JSON.stringify(valid));
const hostedBase='https://github.com/oriboyianjo-collab/savagetracker/releases/download/footnote-audio/';
const assetStem=`article-en-${'a'.repeat(64)}-`;
const hosted={summary:{...summary,src:hostedBase+assetStem+'summary.mp3'},full:{...full,src:hostedBase+assetStem+'full.mp3'}};
assert.equal(JSON.stringify(ctx.fnNormalizeAudio(hosted)),JSON.stringify(hosted));
assert.ok(ctx.fnNormalizeAudio({summary:{...summary,src:hostedBase+'safe-name_1.mp3'},full}));

// Bucket releases (footnote-audio-<10 digits> / frontier-audio-<10 digits>) and
// legacy releases are accepted for the matching section only.
for(const section of ['footnote','frontier']){
  ctx.tab=section;
  const other=section==='footnote'?'frontier':'footnote';
  const base='https://github.com/oriboyianjo-collab/savagetracker/releases/download/';
  const bucket=base+section+'-audio-1767225600/';
  const legacy=base+section+'-audio/';
  const bucketPair={summary:{...summary,src:bucket+'article-en-summary.mp3'},full:{...full,src:bucket+'article-en-full.mp3'}};
  assert.equal(JSON.stringify(ctx.fnNormalizeAudio(bucketPair)),JSON.stringify(bucketPair));
  const legacyPair={summary:{...summary,src:legacy+'article-en-summary.mp3'},full:{...full,src:legacy+'article-en-full.mp3'}};
  assert.equal(JSON.stringify(ctx.fnNormalizeAudio(legacyPair)),JSON.stringify(legacyPair));
  for(const src of [
    base.replace('/savagetracker/','/other-repo/')+section+'-audio-1767225600/summary.mp3',
    base.replace('/oriboyianjo-collab/','/other-owner/')+section+'-audio-1767225600/summary.mp3',
    base+other+'-audio-1767225600/summary.mp3',
    base+other+'-audio/summary.mp3',
    base+section+'-audio-123/summary.mp3',
    base+section+'-audio-17672256001/summary.mp3',
    base+section+'-audio-176722560a/summary.mp3',
    base+section+'-audio-/summary.mp3',
    base+section+'-audio-1767225600-extra/summary.mp3',
    base.replace('github.com','example.test')+section+'-audio-1767225600/summary.mp3',
    base.replace('github.com','github.com.example.test')+section+'-audio-1767225600/summary.mp3',
    base.replace('https:','http:')+section+'-audio-1767225600/summary.mp3']){
    assert.equal(ctx.fnNormalizeAudio({summary:{...summary,src},full:{...full,src:bucket+'article-en-full.mp3'}}),null,src);
  }
}
ctx.tab='footnote';
for(const src of [hostedBase.replace('https:', 'http:')+'summary.mp3',
  hostedBase.replace('github.com', 'github.com.example.test')+'summary.mp3',
  hostedBase.replace('github.com', 'github.com@other.test')+'summary.mp3',
  hostedBase.replace('github.com', 'github.com:443')+'summary.mp3',
  hostedBase.replace('github.com', 'GitHub.com')+'summary.mp3',
  hostedBase.replace('/footnote-audio/', '/footnote-audio-v2/')+'summary.mp3',
  hostedBase.replace('/savagetracker/', '/portfolio/')+'summary.mp3',
  hostedBase.replace('/oriboyianjo-collab/', '/other-owner/')+'summary.mp3',
  hostedBase+'folder/summary.mp3', hostedBase+'a%2fb.mp3', hostedBase+'x..y.mp3',
  hostedBase+'../summary.mp3', hostedBase+'%2e%2e/summary.mp3',
  hostedBase+'summary.mp3?x=1', hostedBase+'summary.mp3#t=1',
  hostedBase+'summary.mp3\n', hostedBase+'space name.mp3', ' '+hostedBase+'summary.mp3',
  'https://savage-orderbook.oriboyianjo.workers.dev/footnote-audio/v1/article-en/'+ 'a'.repeat(64)+'/summary.mp3',
  'https://release-assets.githubusercontent.com/summary.mp3', hostedBase+'summary.wav']){
  assert.equal(ctx.fnNormalizeAudio({summary:{...summary,src},full}),null,src);
}
for(const src of ['https://example.test/summary.mp3','//example.test/summary.mp3','/footnote-audio/summary.mp3',
  'footnote-audio/../summary.mp3','footnote-audio/%2e%2e/summary.mp3','footnote-audio/summary.mp3?x=1',
  'footnote-audio/summary.wav','footnote-audio/x" onerror="y.mp3']){
  assert.equal(ctx.fnNormalizeAudio({summary:{...summary,src},full}),null,src);
}
for(const durationSeconds of [0,-1,'50',undefined,Infinity,NaN]){
  assert.equal(ctx.fnNormalizeAudio({summary:{...summary,durationSeconds},full}),null);
}
for(const raw of [null,undefined,{}, {summary}, {full}, {summary,full:summary}])assert.equal(ctx.fnNormalizeAudio(raw),null);
const row={id:'test-en',title:'English',lang:'en',date:'2026-12-21',audio:valid};
assert.equal(ctx.fnNormalize([row])[0].audio.full.src,full.src);
assert.equal(ctx.fnNormalize([{...row,audio:hosted}])[0].audio.full.src,hosted.full.src);
assert.equal(ctx.fnNormalize([{...row,lang:'he',audio:hosted}])[0].audio,null);
assert.equal(ctx.fnNormalize([{...row,lang:'he'}])[0].audio,null);
assert.equal(ctx.fnNormalize([{...row,audio:undefined}])[0].audio,null);
assert.deepEqual([0,9.9,50,60,780].map(ctx.fnAudioClock),['0:00','0:09','0:50','1:00','13:00']);
const {footnoteCandidates}=createRequire(import.meta.url)('../scripts/push-news.cjs');
const original={items:[{...row,audio:undefined},{...row,id:'test-he',lang:'he',title:'עברית',audio:undefined}]};
const decorated={items:[{...original.items[0],audio:hosted},original.items[1]]};
assert.equal(footnoteCandidates({items:[]},original).length,1);
assert.deepEqual(footnoteCandidates(original,decorated),[]); // Audio-only feed updates do not alert again.
const worker=read('sw.js');
assert.ok(worker.indexOf("if (url.origin===self.location.origin && url.pathname.includes('/footnote-audio/')) return;")<worker.indexOf('  // network-first for the page itself'));
assert.ok(worker.includes('if (!isShell) return;')); // Exact hosted origin is non-shell media.
assert.ok(worker.includes("if (url.origin===self.location.origin && url.pathname.includes('/footnote-audio/')) return;"));
console.log('PASS: per-article audio metadata, English-only normalization, local and exact hosted paths and durations, clocks, and MP3 cache bypass.');
