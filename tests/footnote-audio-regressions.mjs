import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read=file=>fs.readFileSync(new URL('../'+file,import.meta.url),'utf8');
const html=read('index.html');
const between=(from,to)=>{
  const start=html.indexOf(from),end=html.indexOf(to,start+from.length);
  assert.ok(start>=0&&end>start);
  return html.slice(start,end);
};
const ctx=vm.createContext({});
vm.runInContext(between('function fnNormalizeAudio(', 'let fnAudioPlayer=')+
  between('function fnAudioClock(', 'function fnStopAudio(')+
  between('function fnNormalize(items)', 'const fnSearchText='),ctx);
const summary={src:'footnote-audio/article-en/summary.mp3',durationSeconds:50};
const full={src:'footnote-audio/article-en/full.mp3',durationSeconds:780};
const valid={summary,full};
assert.equal(JSON.stringify(ctx.fnNormalizeAudio(valid)),JSON.stringify(valid));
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
assert.equal(ctx.fnNormalize([{...row,lang:'he'}])[0].audio,null);
assert.equal(ctx.fnNormalize([{...row,audio:undefined}])[0].audio,null);
assert.deepEqual([0,9.9,50,60,780].map(ctx.fnAudioClock),['0:00','0:09','0:50','1:00','13:00']);
const worker=read('sw.js');
assert.ok(worker.indexOf("if (url.origin===self.location.origin && url.pathname.includes('/footnote-audio/')) return;")<worker.indexOf('  // network-first for the page itself'));
assert.ok(worker.includes("if (url.origin===self.location.origin && url.pathname.includes('/footnote-audio/')) return;"));
console.log('PASS: per-article audio metadata, English-only normalization, local media paths and durations, clocks, and MP3 cache bypass.');
