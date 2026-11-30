// v356 instant first paint of the daily change. Headless Chrome (Playwright), 412px, dark theme, display currency ILS.
// Only fake fixtures (AAPL, NVDA, TEVA). The clock is fixed to Tuesday 2026-12-01 03:00 New York (US night) so the expected session is Monday 2026-11-30.
// Needs playwright / playwright-core (PW_DIR=<dir with node_modules>) and a Chrome binary (CHROME_BIN, default /usr/bin/google-chrome). Skips with a message when absent.
import assert from 'node:assert/strict'; import fs from 'node:fs'; import http from 'node:http'; import path from 'node:path'; import {createRequire} from 'node:module';
const req = createRequire(import.meta.url); let pw = null;
for(const n of ['playwright','playwright-core']){ for(const d of [process.env.PW_DIR, process.cwd(), '/tmp/work'].filter(Boolean)){ try{ pw = req(req.resolve(n,{paths:[d]})); break; }catch(e){} } if(pw) break; }
if(!pw){ console.log('SKIP fast-open-paint: playwright not installed (set PW_DIR)'); process.exit(0); }
const CHROME = process.env.CHROME_BIN || '/usr/bin/google-chrome', root = path.resolve('.');
const MIME = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'};
const srv = http.createServer((q,r)=>{ let p = decodeURIComponent(q.url.split('?')[0]); if(p==='/') p = '/index.html'; const f = path.join(root,p); if(!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()){ r.statusCode = 404; r.end(); return; }
  r.setHeader('content-type', MIME[path.extname(f)]||'application/octet-stream'); r.end(fs.readFileSync(f)); });
await new Promise(r=>srv.listen(0,'127.0.0.1',r)); const base = 'http://127.0.0.1:'+srv.address().port+'/';
const NOW = '2026-12-01T08:00:00Z', E = '2026-11-30', PREV = '2026-11-27', CLOSE = Date.parse('2026-11-30T21:00:00Z');
const browser = await pw.chromium.launch({executablePath:CHROME, args:['--no-sandbox']});
const QHOST = /cnbc|frankfurter|er-api|yahoo|coingecko/;
async function open(seed, hold, opts={}){
  const ctx = await browser.newContext({viewport:{width:412,height:915}, colorScheme:'dark', serviceWorkers:'block'}); const page = await ctx.newPage();
  const gate = {open:false, waiters:[]}, passed = []; let quote = null;
  await page.route('**/*', async route=>{ const u = new URL(route.request().url()); if(u.hostname==='127.0.0.1') return route.continue();
    if(/jsdelivr|googleapis|gstatic/.test(u.hostname)) return route.abort();   // static libraries: fail fast so the page is not blocked
    if(hold && !gate.open) await new Promise(r=>gate.waiters.push(r));
    if(QHOST.test(u.hostname)) passed.push(u.hostname);   // a quote / FX request that was allowed to complete
    if(/quote\.cnbc\.com/.test(u.hostname) && /restQuote/.test(u.pathname) && quote) return route.fulfill({status:200, contentType:'application/json', body:JSON.stringify(quote(u))});
    return route.abort(); });
  await page.clock.setFixedTime(new Date(NOW));
  if(seed) await page.addInitScript(s=>{ if(localStorage.getItem('__seeded')) return; localStorage.setItem('__seeded','1'); for(const k in s) localStorage.setItem(k, JSON.stringify(s[k])); }, seed);
  if(opts.quota) await page.addInitScript(()=>{ const o = Storage.prototype.setItem; let thrown = false; window.__quotaHit = 0; Storage.prototype.setItem = function(k,v){ if(k==='portfolioTracker.mq.v1' && !thrown){ thrown = true; window.__quotaHit++; throw new DOMException('quota','QuotaExceededError'); } return o.call(this,k,v); }; });
  await page.addInitScript(()=>{ window.__seq = []; window.__dash = []; document.addEventListener('DOMContentLoaded',()=>{
    const watch = ()=>{ const el = document.getElementById('hDayPct'); if(!el||el.__w) return; el.__w = 1; let seen = /\d/.test(el.textContent);
      new MutationObserver(()=>{ const t = el.textContent.trim(); window.__seq.push(t); if(/\d/.test(t)) seen = true; else if(seen && t==='—') window.__dash.push(Date.now()); }).observe(el,{childList:true,characterData:true,subtree:true}); };
    watch(); setInterval(watch,50); }); });
  return {ctx, page, passed, setQuote:f=>{ quote = f; }, release:()=>{ gate.open = true; gate.waiters.splice(0).forEach(r=>r()); }};
}
const R = {AAPL:[10,201,199], NVDA:[5,140,136], TEVA:[20,15.3,14.9]};   // qty, shown price, prior close of the expected session
const txs = Object.keys(R).map((symbol,i)=>({id:'t'+i, ts:1000+i, type:'buy', date:'2025-01-1'+i, symbol, currency:'USD', qty:R[symbol][0], price:100, fee:0}));
const FX = {rate:3.2, prev:3.21}, DATED = 3.30;   // the dated prior-close rate differs from state.fx.prev, so the dated and the provisional figures differ
const mkState = (quotes, only)=>({version:2, txs:txs.filter(t=>!only||only.includes(t.symbol)), assets:{}, manual:{}, fx:{rate:FX.rate, prev:FX.prev, updated:Date.parse(NOW)-3600e3, source:'test'}, lastRefresh:null, refreshErrors:0, hiddenClosed:[], removedSymbols:[], importMap:{}, quotes});
const Q = {AAPL:{price:201, prev:199, pdc:199, date:E, ts:CLOSE, cur:'USD', name:'Apple'},                    // good same-session pair, kept as is
           NVDA:{price:140, prev:null, pdc:null, dayStale:true, date:E, ts:CLOSE, cur:'USD', name:'Nvidia'},   // no pair on disk: the day display lock fills it
           TEVA:{price:15, prev:14.5, pdc:14.5, date:'2026-11-25', ts:CLOSE-5*864e5, cur:'USD', name:'Teva'}}; // pair of an older session: the off-hours pair replaces it
const lockAll = {'ptDayDisp.v1':{NVDA:{d:E,p:140,prev:136}}, 'ptOffHrsPair.v1':{TEVA:{exp:E,d:E,d0:PREV,p:15.3,p0:14.9,ts:CLOSE}}};
const bars = {}; Object.keys(R).forEach(s=>{ bars[s] = {bars:[['2026-11-26',1,1,1,1,0],[PREV,R[s][2]-1,R[s][2],R[s][2],R[s][2],0]], cur:'USD', ohlc:true, source:'CNBC', fetched:Date.parse(NOW), from:'2000-01-01'}; });
const histSeed = {'portfolioTracker.hist.v1':bars, 'portfolioTracker.datedFx.v1':{ILS:{from:'2000-01-01', to:'2026-12-02', provider:'boi', rows:[{date:PREV,rate:DATED,source:'test'},{date:'2026-11-26',rate:DATED,source:'test'}], fetched:Date.parse(NOW)}}};
// expected header day change (ILS) for the holdings in `set` with pairs R: dated = economicDaily (dated prior FX), prov = computeAll provisional (state.fx.prev)
const pct = (set, prevFx)=>{ let a = 0, p = 0; for(const s of set){ const [q,pr,pv] = R[s]; a += q*(pr*FX.rate - pv*prevFx); p += q*pv*prevFx; } return a/p*100; };
const num = t=>{ const m = /([+\-−]?\d+(?:\.\d+)?)/.exec(String(t).replace(',','')); return m ? parseFloat(m[1].replace('−','-')) : NaN; };
const txt = (page,sel)=>page.evaluate(s=>{ const e = document.querySelector(s); return e ? e.textContent.trim() : null; }, sel);
const isDash = t=>t==null || /^[—–-]$/.test(t) || !/\d/.test(t);
const near = (a,b,m)=>assert.ok(Math.abs(a-b) < 0.006, `${m}: got ${a}, expected ${b}`);
assert.ok(Math.abs(pct(Object.keys(R),DATED) - pct(Object.keys(R),FX.prev)) > 0.5, 'fixture: dated and provisional figures are distinguishable');

const src = fs.readFileSync('index.html','utf8'), defKeys = /GLB_DEFAULT = \[([^\]]*)\]/.exec(src)[1].match(/'([^']+)'/g).map(x=>x.slice(1,-1));
const glbKeys = defKeys.map(k=>new RegExp("\\{k:'"+k+"', s:'([^']+)'").exec(src.slice(src.indexOf('const GLB_CAT')))[1].toUpperCase()); assert.ok(glbKeys.length>=6, 'default global tiles found');
const mqSeed = {}; glbKeys.forEach((k,i)=>{ const us = /^\.(SPX|IXIC|DJI|NDX)$/.test(k);
  mqSeed[k] = us ? {price:5000+i*10, prev:4950+i*10, pdc:4950+i*10, date:E, ts:CLOSE, cur:'USD', name:k} : {price:7000+i, prev:6950+i, pdc:6950+i, date:E, ts:Date.parse(NOW)-8*3600e3, cur:'USD', name:k}; });
const nonUs = glbKeys.filter(k=>!/^\.(SPX|IXIC|DJI|NDX)$/.test(k)); assert.ok(nonUs.length>=2);
mqSeed[nonUs[0]].date = '2026-11-26'; mqSeed[nonUs[0]].ts = Date.parse('2026-11-26T20:00:00Z');   // Thursday: Friday has happened since -> level only
mqSeed[nonUs[1]].date = E;                                                                         // Monday: no newer weekday session -> keeps its change
mqSeed['BTC.CM='] = {price:90000, prev:89000, pdc:89000, date:E, ts:Date.parse(NOW)-3600e3, cur:'USD', name:'BTC'};   // 24/7 crypto never keeps a cached change
const mqKey = {v:1, saved:Date.now(), q:mqSeed};

// ---- 1. with real history + dated FX: the header is the economicDaily (dated-FX) figure, not the provisional one; no quote request completed; storage untouched ----
{ const t = await open(Object.assign({'portfolioTracker.v2':mkState(JSON.parse(JSON.stringify(Q))), 'portfolioTracker.mq.v1':mqKey}, lockAll, histSeed), true);
  await t.page.goto(base, {waitUntil:'domcontentloaded'}); await t.page.waitForSelector('#hDayPct');
  const p1 = await txt(t.page,'#hDayPct'); assert.ok(!isDash(p1) && !isDash(await txt(t.page,'#hDay')), 'header painted with no network: '+p1);
  assert.equal(t.passed.length, 0, 'no CNBC / Frankfurter / er-api request completed before the first-paint read');
  near(num(p1), +pct(Object.keys(R),DATED).toFixed(2), 'header equals the dated-FX economicDaily figure (not the provisional one)');
  const q = await t.page.evaluate(()=>{ window.__portfolio.save(); const Qs = JSON.parse(localStorage.getItem('portfolioTracker.v2')).quotes; return {n:Qs.NVDA.prev, t:Qs.TEVA.prev, a:Qs.AAPL.prev, ts:!!Qs.NVDA.dayStale}; });
  assert.deepEqual(q, {n:136, t:14.9, a:199, ts:false}, 'seed: locks fill missing / older-session pairs, a good pair is untouched');
  // Market tab with the quote network still blocked
  await t.page.click('button[data-tab="market"]'); await t.page.waitForSelector('#glbGrid .ct2');
  const tiles = await t.page.$$eval('#glbGrid .ct2', els=>els.map(e=>({lvl:e.querySelector('.pv').textContent.trim(), pct:e.querySelector('.a2 b').textContent.trim()})));
  assert.equal(tiles.length, glbKeys.length);
  tiles.forEach((x,i)=>{ assert.ok(!isDash(x.lvl), `tile ${glbKeys[i]} shows the cached level: ${JSON.stringify(x)}`); if(glbKeys[i]===nonUs[0]) assert.ok(isDash(x.pct), 'item 5: Thursday-dated non-US tile shows the level with "—" change: '+x.pct); else assert.ok(!isDash(x.pct), `tile ${glbKeys[i]} shows the cached change: ${JSON.stringify(x)}`); });
  assert.equal((await txt(t.page,'#glbUpd')) || '', '', 'item 4: no stale cached time in #glbUpd while the network is blocked');
  // the network is allowed: live values may update, the header and the same-session tiles never flash "—"
  t.setQuote(u=>{ const syms = (u.searchParams.get('symbols')||'').split('|'); return {FormattedQuoteResult:{FormattedQuote:syms.map(s=>({code:'0', symbol:s, last:'5100.00', previous_day_closing:'5100.00', change:'+10.00', last_time:'2026-11-30T16:00:00.000-0500', currencyCode:'USD', name:s, curmktstatus:'POST_MKT', type:/^\./.test(s)?'INDEX':'STOCK', realTime:'false'}))}}; });
  t.release(); await t.page.waitForTimeout(2500);
  const after = await t.page.$$eval('#glbGrid .ct2', els=>els.map(e=>e.querySelector('.a2 b').textContent.trim())); after.forEach(p=>assert.ok(!isDash(p),'tile change after the live answer: '+p));
  assert.ok(!isDash(await txt(t.page,'#hDayPct')), 'header after the live answer');
  assert.deepEqual(await t.page.evaluate(()=>window.__dash), [], 'no "—" flash after a same-session pair existed: '+(await t.page.evaluate(()=>window.__seq)).join(','));
  const saved = await t.page.evaluate(()=>{ window.dispatchEvent(new Event('pagehide')); const j = JSON.parse(localStorage.getItem('portfolioTracker.mq.v1')||'null'); return j && j.q; });
  assert.ok(saved && Object.keys(saved).length>=3, 'mq persisted'); assert.ok(saved['BTC.CM='] && saved['BTC.CM='].prev==null, 'item 5: a .CM= entry never keeps a cached change');
  const same = await t.page.evaluate(()=>[localStorage.getItem('portfolioTracker.hist.v1'), localStorage.getItem('portfolioTracker.datedFx.v1')]);
  assert.equal(same[0], JSON.stringify(histSeed['portfolioTracker.hist.v1']), 'hist.v1 byte-identical'); assert.equal(same[1], JSON.stringify(histSeed['portfolioTracker.datedFx.v1']), 'datedFx.v1 byte-identical');
  await t.ctx.close(); }

// ---- 2. no history: the provisional figure (state.fx.prev) is painted at once ----
{ const t = await open(Object.assign({'portfolioTracker.v2':mkState(JSON.parse(JSON.stringify(Q))), 'portfolioTracker.mq.v1':mqKey}, lockAll), true);
  await t.page.goto(base, {waitUntil:'domcontentloaded'}); await t.page.waitForSelector('#hDayPct');
  const p = await txt(t.page,'#hDayPct'); assert.ok(!isDash(p), 'no-hist header painted with no network: '+p);
  near(num(p), +pct(Object.keys(R),FX.prev).toFixed(2), 'no-hist header equals the provisional figure'); assert.equal(t.passed.length, 0); t.release(); await t.ctx.close(); }

// ---- 3. item 1: an older-session saved pair with no lock must not move the header; the row is dayStale and listed as missing ----
{ const qs = JSON.parse(JSON.stringify(Q)); const t = await open({'portfolioTracker.v2':mkState(qs), 'ptDayDisp.v1':lockAll['ptDayDisp.v1']}, true);   // TEVA: older session, no offh / tlk / plk / dlk
  await t.page.goto(base, {waitUntil:'domcontentloaded'}); await t.page.waitForSelector('#hDayPct');
  const p = await txt(t.page,'#hDayPct'); near(num(p), +pct(['AAPL','NVDA'],FX.prev).toFixed(2), 'TEVA 11-25 move is not counted: header = the others only');
  assert.match(await txt(t.page,'#hDayLbl'), /חסר|missing/, 'TEVA is listed as missing');
  const tv = await t.page.evaluate(()=>{ window.__portfolio.save(); const x = JSON.parse(localStorage.getItem('portfolioTracker.v2')).quotes.TEVA; return {prev:x.prev, stale:!!x.dayStale}; }); assert.deepEqual(tv, {prev:null, stale:true}); t.release(); await t.ctx.close(); }

// ---- 4. item 2: one holding with no pair plus one with a same-session pair: the header sequence never contains "—" after the fast answer ----
{ const qs = {AAPL:Q.AAPL, NVDA:Q.NVDA}; const t = await open({'portfolioTracker.v2':mkState(JSON.parse(JSON.stringify(qs)),['AAPL','NVDA'])}, true);
  await t.page.goto(base, {waitUntil:'domcontentloaded'}); await t.page.waitForSelector('#hDayPct'); assert.ok(!isDash(await txt(t.page,'#hDayPct')), 'AAPL-only header at first paint');
  t.setQuote(u=>{ const syms = (u.searchParams.get('symbols')||'').split('|'); return {FormattedQuoteResult:{FormattedQuote:syms.map(s=>({code:'0', symbol:s, last:s==='AAPL'?'201.00':s==='NVDA'?'140.00':'5100.00', previous_day_closing:'201.00', change:'UNCH', last_time:'2026-11-30T16:00:00.000-0500', currencyCode:'USD', name:s, curmktstatus:'POST_MKT', type:/^\./.test(s)?'INDEX':'STOCK', realTime:'false'}))}}; });
  t.release(); await t.page.waitForTimeout(2500);
  assert.deepEqual(await t.page.evaluate(()=>window.__dash), [], 'item 2: hDayPct sequence never contains "—": '+(await t.page.evaluate(()=>window.__seq)).join(',')); await t.ctx.close(); }

// ---- 5. quota: the first mq write throws -> only that key is trimmed (newest half) and rewritten; v2 / hist / datedFx are untouched ----
{ const seed = Object.assign({'portfolioTracker.v2':mkState(JSON.parse(JSON.stringify(Q))), 'portfolioTracker.mq.v1':mqKey}, lockAll, histSeed);
  const t = await open(seed, true, {quota:true}); await t.page.goto(base, {waitUntil:'domcontentloaded'}); await t.page.waitForSelector('#hDayPct');
  const r = await t.page.evaluate(()=>{ const before = ['portfolioTracker.v2','portfolioTracker.hist.v1','portfolioTracker.datedFx.v1'].map(k=>localStorage.getItem(k)); window.dispatchEvent(new Event('pagehide'));
    const j = JSON.parse(localStorage.getItem('portfolioTracker.mq.v1')); const after = ['portfolioTracker.v2','portfolioTracker.hist.v1','portfolioTracker.datedFx.v1'].map(k=>localStorage.getItem(k)); return {hit:window.__quotaHit, n:Object.keys(j.q).length, same:before.every((b,i)=>b===after[i])}; });
  assert.equal(r.hit, 1); assert.ok(r.n>0 && r.n<Object.keys(mqSeed).length, 'mq rewritten with the newest half: '+r.n); assert.ok(r.same, 'v2 / hist.v1 / datedFx.v1 untouched by the quota path'); t.release(); await t.ctx.close(); }
srv.close(); await browser.close();
console.log('PASS fast first paint: dated-FX figure wins, provisional without history, seed from locks, older-session pair left out, no "—" flash, Market tiles from the mq cache, stale time hidden, last-session rule, quota path');
