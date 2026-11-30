import fs from 'node:fs'; import assert from 'node:assert/strict';
const s = fs.readFileSync('index.html','utf8');
// applyCurrencyResult: a finite computeAll pair is used when economicDaily is null only for missing hist / dated FX; economicDaily still wins; dayStale never gets a provisional
const a = s.slice(s.indexOf('function applyCurrencyResult'), s.indexOf('// ====================== fees & tax'));
assert.match(a, /let i=economicDaily\(P\.sym,P\.qty,'ILS'\),u=economicDaily\(P\.sym,P\.qty,'USD'\)/, 'economicDaily is still computed first');
assert.match(a, /const pv=!stale&&!P\.manual\?P\.dayProv:null/, 'no provisional for dayStale or manual rows');
assert.match(a, /if\(!i&&pv&&fin\(pv\.ils\)&&fin\(pv\.prevILS\)\)/); assert.match(a, /if\(!u&&pv&&fin\(pv\.usd\)&&fin\(pv\.prevUSD\)\)/);
assert.match(a, /if\(stale&&!state\.quotes\[P\.sym\]\?\.fpPend&&!i&&!u&&!dayMissing\.includes\(P\.sym\)\)dayMissing\.push/, 'dayStale rows with no pair are still left out and listed (a pending fill is not labelled missing)');
assert.ok(!/localStorage|plkSet|tlkSet|dlkSave|offhSave/.test(a), 'the provisional is never persisted as a lock');
const c = s.slice(s.indexOf('function computeAll'), s.indexOf('// ====================== live quotes'));
assert.match(c, /row\.dayProv = \(day!=null && dayILSx!=null && !pr\.manual && \(P\.cur==='USD' \|\| P\.cur==='ILS'\) && !\(pr\.q && pr\.q\.dayStale\)\)/);
// startup fetch is fast + keep, the live poll is not
assert.match(s, /fetchQuotes\(syms, true, live \? null : \{onFill/); assert.match(s, /cnbcQuotes\(req, \{fast:true, keep:/);
// Market: no skip when everything is cached, cache key and cap
assert.match(s, /async function renderGlb\(\)\{ drawGlb\(\); const L = glbItems\(\); await Promise\.all\(\[instQuotes/); assert.ok(!/async function renderGlb\(\)\{[^\n]*L\.some\(it=>!iq\(it\)\)/.test(s));
assert.match(s, /MQ_KEY = 'portfolioTracker\.mq\.v1', MQ_CAP = 400/);
const m = s.slice(s.indexOf('function mqSave()'), s.indexOf('function mqSaveSoon'));
assert.ok(!/removeItem|portfolioTracker\.v2|hist\.v1|datedFx/.test(m), 'mq writes never touch other keys');
// fix brief v1: items 1-5
assert.match(s, /delete q\.fpPend; const lp = fpLockedPair\(s\); if\(lp\)\{ fpApplyPair\(q, lp\); n\+\+; \}\s*else \{ q\.prev = null; q\.pdc = null; q\.pre = null; q\.dayStale = true; \}/, 'item 1: older-session pair with no lock is marked unavailable');
assert.match(s, /o\.dayStale = true; o\.fpPend = true;/, 'item 2a: pending offh rows are excluded, not blanking'); assert.match(s, /if\(cur===o\)\{ if\(o\.fpPend\)\{ delete o\.fpPend;[^\n]*yMerge\(s, o\); ch = true; continue; \}/, 'item 2b');
assert.match(s, /OFFH_IDX\.test\(k\) && !\(raw\[k\] && raw\[k\]\.prev>0\)\) delete raw\[k\]/, 'item 3: no date-mismatched index prev during the fill');
assert.match(s, /Object\.values\(mq\)\.filter\(x=>!x\.cached\)/, 'item 4: glbUpd counts live entries only'); assert.match(s, /const q = iqLive\(it\); return q && q\.ts \|\| 0;/, 'item 4: fxUpd');
assert.match(s, /function mqLastSession\(k, o\)/); assert.match(s, /else if\(!mqLastSession\(k, o\)\)\{ o\.prev = null; o\.pdc = null; \}/, 'item 5'); assert.ok(!/5\*864e5/.test(s.slice(s.indexOf('function mqGate'), s.indexOf('function mqLoad'))), 'no 5-day rule');
// nice-to-haves
assert.match(s, /\(P\.cur==='USD' \|\| P\.cur==='ILS'\)/); assert.match(s, /cur && usSession\(\)==='reg' && \(cur\.ts\|\|0\) > \(o\.ts\|\|0\)/); assert.match(s, /q\.ts<fpCloseTs\(E\) && fpLockedPair\(s\)/);
const sw = fs.readFileSync('sw.js','utf8'); assert.match(sw, /const CACHE = 'portfolio-shell-v35\d'/);
console.log('PASS fast first paint source assertions');
