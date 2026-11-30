import fs from 'node:fs'; import assert from 'node:assert/strict';
const s = fs.readFileSync('index.html','utf8');
// applyCurrencyResult: a finite computeAll pair is used when economicDaily is null only for missing hist / dated FX; economicDaily still wins; dayStale never gets a provisional
const a = s.slice(s.indexOf('function applyCurrencyResult'), s.indexOf('// ====================== fees & tax'));
assert.match(a, /let i=economicDaily\(P\.sym,P\.qty,'ILS'\),u=economicDaily\(P\.sym,P\.qty,'USD'\)/, 'economicDaily is still computed first');
assert.match(a, /const pv=!stale&&!P\.manual\?P\.dayProv:null/, 'no provisional for dayStale or manual rows');
assert.match(a, /if\(!i&&pv&&fin\(pv\.ils\)&&fin\(pv\.prevILS\)\)/); assert.match(a, /if\(!u&&pv&&fin\(pv\.usd\)&&fin\(pv\.prevUSD\)\)/);
assert.match(a, /if\(stale&&!i&&!u&&!dayMissing\.includes\(P\.sym\)\)dayMissing\.push/, 'dayStale rows with no pair are still left out and listed');
assert.ok(!/localStorage|plkSet|tlkSet|dlkSave|offhSave/.test(a), 'the provisional is never persisted as a lock');
const c = s.slice(s.indexOf('function computeAll'), s.indexOf('// ====================== live quotes'));
assert.match(c, /row\.dayProv = \(day!=null && dayILSx!=null && !pr\.manual && !\(pr\.q && pr\.q\.dayStale\)\)/);
// startup fetch is fast + keep, the live poll is not
assert.match(s, /fetchQuotes\(syms, true, live \? null : \{onFill/); assert.match(s, /cnbcQuotes\(req, \{fast:true, keep:/);
// Market: no skip when everything is cached, cache key and cap
assert.match(s, /async function renderGlb\(\)\{ drawGlb\(\); const L = glbItems\(\); await Promise\.all\(\[instQuotes/); assert.ok(!/async function renderGlb\(\)\{[^\n]*L\.some\(it=>!iq\(it\)\)/.test(s));
assert.match(s, /MQ_KEY = 'portfolioTracker\.mq\.v1', MQ_CAP = 400/);
const m = s.slice(s.indexOf('function mqSave()'), s.indexOf('function mqSaveSoon'));
assert.ok(!/removeItem|portfolioTracker\.v2|hist\.v1|datedFx/.test(m), 'mq writes never touch other keys');
const sw = fs.readFileSync('sw.js','utf8'); assert.match(sw, /const CACHE = 'portfolio-shell-v35\d'/);
console.log('PASS fast first paint source assertions');
