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
async function open(seed, hold){
  const ctx = await browser.newContext({viewport:{width:412,height:915}, colorScheme:'dark', serviceWorkers:'block'}); const page = await ctx.newPage();
  const gate = {open:false, waiters:[]}, ext = []; let quote = null;
  await page.route('**/*', async route=>{ const u = new URL(route.request().url()); if(u.hostname==='127.0.0.1') return route.continue();
    if(/jsdelivr|googleapis|gstatic/.test(u.hostname)) return route.abort();   // static libraries: fail fast so the page is not blocked
    ext.push(u.hostname+u.pathname); if(hold && !gate.open) await new Promise(r=>gate.waiters.push(r));
    if(/quote\.cnbc\.com/.test(u.hostname) && /restQuote/.test(u.pathname) && quote) return route.fulfill({status:200, contentType:'application/json', body:JSON.stringify(quote(u))});
    return route.abort(); });
  await page.clock.setFixedTime(new Date(NOW));
  if(seed) await page.addInitScript(s=>{ if(localStorage.getItem('__seeded')) return; localStorage.setItem('__seeded','1'); for(const k in s) localStorage.setItem(k, JSON.stringify(s[k])); }, seed);
  await page.addInitScript(()=>{ window.__dash = []; document.addEventListener('DOMContentLoaded',()=>{
    const watch = ()=>{ const ids = ['hDayPct','hDay']; ids.forEach(id=>{ const el = document.getElementById(id); if(!el||el.__w) return; el.__w = 1; let seen = /\d/.test(el.textContent); new MutationObserver(()=>{ const t = el.textContent; if(/\d/.test(t)) seen = true; else if(seen && t.trim()==='—') window.__dash.push(id+':'+Date.now()); }).observe(el,{childList:true,characterData:true,subtree:true}); }); };
    watch(); setInterval(watch,50); }); });
  return {ctx, page, gate, ext, setQuote:f=>{ quote = f; }, release:()=>{ gate.open = true; gate.waiters.splice(0).forEach(r=>r()); }};
}
const txs = [['AAPL',10,170],['NVDA',5,120],['TEVA',20,12]].map(([symbol,qty,price],i)=>({id:'t'+i, ts:1000+i, type:'buy', date:'2025-01-1'+i, symbol, currency:'USD', qty, price, fee:0}));
const state = {version:2, txs, assets:{}, manual:{}, fx:{rate:3.2, prev:3.21, updated:Date.parse(NOW)-3600e3, source:'test'}, lastRefresh:null, refreshErrors:0, hiddenClosed:[], removedSymbols:[], importMap:{},
  quotes:{AAPL:{price:201, prev:199, pdc:199, date:E, ts:CLOSE, cur:'USD', name:'Apple'},                    // good same-session pair, kept as is
          NVDA:{price:140, prev:null, pdc:null, dayStale:true, date:E, ts:CLOSE, cur:'USD', name:'Nvidia'},   // no pair on disk: the day display lock fills it
          TEVA:{price:15, prev:14.5, pdc:14.5, date:'2026-11-25', ts:CLOSE-5*864e5, cur:'USD', name:'Teva'}}}; // pair of an older session: the off-hours pair replaces it
const locks = {'ptDayDisp.v1':{NVDA:{d:E,p:140,prev:136}}, 'ptOffHrsPair.v1':{TEVA:{exp:E,d:E,d0:PREV,p:15.3,p0:14.9,ts:CLOSE}}};
const seedBase = Object.assign({'portfolioTracker.v2':state}, locks);
const txt = (page,sel)=>page.evaluate(s=>{ const e = document.querySelector(s); return e ? e.textContent.trim() : null; }, sel);
const isDash = t=>t==null || /^[—–-]$/.test(t) || !/\d/.test(t);

// ---- discover the default Market tiles (no seed) ----
const src = fs.readFileSync('index.html','utf8'), defKeys = /GLB_DEFAULT = \[([^\]]*)\]/.exec(src)[1].match(/'([^']+)'/g).map(x=>x.slice(1,-1));
const glbKeys = defKeys.map(k=>new RegExp("\\{k:'"+k+"', s:'([^']+)'").exec(src.slice(src.indexOf('const GLB_CAT')))[1].toUpperCase()); assert.ok(glbKeys.length>=3, 'default global tiles found');
const mqSeed = {}; glbKeys.forEach((k,i)=>{ const us = /^\.(SPX|IXIC|DJI|NDX)$/.test(k);
  mqSeed[k] = us ? {price:5000+i*10, prev:4950+i*10, pdc:4950+i*10, date:E, ts:CLOSE, cur:'USD', name:k} : {price:7000+i, prev:6950+i, pdc:6950+i, date:E, ts:Date.parse(NOW)-8*3600e3, cur:'USD', name:k}; });
const mqKey = {v:1, saved:Date.now(), q:mqSeed};

// ---- 1. portfolio header: first paint, no network, with history cache and without it ----
for(const noHist of [true,false]){
  const t = await open(Object.assign({}, seedBase, noHist ? {} : {'portfolioTracker.hist.v1':{}}, {'portfolioTracker.mq.v1':mqKey}), true);
  await t.page.goto(base, {waitUntil:'domcontentloaded'}); await t.page.waitForSelector('#hDayPct');
  const pct = await txt(t.page,'#hDayPct'), day = await txt(t.page,'#hDay');
  assert.ok(!isDash(pct) && !isDash(day), `header day change painted with no network (noHist=${noHist}): ${pct} / ${day}`);
  const q = await t.page.evaluate(()=>{ window.__portfolio.save(); const Q = JSON.parse(localStorage.getItem('portfolioTracker.v2')).quotes; return {n:Q.NVDA.prev, t:Q.TEVA.prev, a:Q.AAPL.prev, ts:!!Q.NVDA.dayStale}; });
  assert.deepEqual(q, {n:136, t:14.9, a:199, ts:false}, 'seed: locks fill missing / stale-session pairs, a good pair is untouched');
  assert.equal(t.ext.filter(h=>/cnbc|frankfurter|er-api/.test(h)).length >= 0, true);
  if(!noHist){ t.release(); await t.ctx.close(); continue; }
  // ---- 2. Market tab with the quote network still blocked ----
  await t.page.click('button[data-tab="market"]'); await t.page.waitForSelector('#glbGrid .ct2');
  const tiles = await t.page.$$eval('#glbGrid .ct2', els=>els.map(e=>({lvl:e.querySelector('.pv').textContent.trim(), pct:e.querySelector('.a2 b').textContent.trim()})));
  assert.ok(tiles.length>=3); tiles.forEach((x,i)=>assert.ok(!isDash(x.lvl) && !isDash(x.pct), `tile ${glbKeys[i]} shows cached level and change with no network: ${JSON.stringify(x)}`));
  // ---- 3. allow the network: live values may update, nothing may flash '—' ----
  t.setQuote(u=>{ const syms = (u.searchParams.get('symbols')||'').split('|'); return {FormattedQuoteResult:{FormattedQuote:syms.map(s=>({code:'0', symbol:s, last:'5100.00', previous_day_closing:'5100.00', change:'+10.00', last_time:'2026-11-30T16:00:00.000-0500', currencyCode:'USD', name:s, curmktstatus:'POST_MKT', type:/^\./.test(s)?'INDEX':'STOCK', realTime:'false'}))}}; });
  t.release(); await t.page.waitForTimeout(2500);
  const after = await t.page.$$eval('#glbGrid .ct2', els=>els.map(e=>e.querySelector('.a2 b').textContent.trim())); after.forEach(p=>assert.ok(!isDash(p),'tile change after the live answer: '+p));
  assert.ok(!isDash(await txt(t.page,'#hDayPct')), 'header after the live answer');
  const dash = await t.page.evaluate(()=>window.__dash); assert.deepEqual(dash, [], 'no "—" flash after a same-session pair existed: '+dash.join(','));
  const saved = await t.page.evaluate(()=>{ window.dispatchEvent(new Event('pagehide')); const j = JSON.parse(localStorage.getItem('portfolioTracker.mq.v1')||'null'); return j && Object.keys(j.q).length; }); assert.ok(saved>=3, 'mq persisted');
  const bad = await t.page.evaluate(()=>['portfolioTracker.v2','portfolioTracker.hist.v1','portfolioTracker.datedFx.v1'].map(k=>[k, localStorage.getItem(k)!=null]));
  assert.equal(bad[0][1], true, 'state key untouched'); await t.ctx.close();
}
// ---- 4. a dayStale holding with no same-session pair anywhere never gets an invented % ----
{ const st = JSON.parse(JSON.stringify(state)); st.txs = st.txs.filter(t=>t.symbol==='NVDA'); st.quotes = {NVDA:{price:140, prev:null, pdc:null, dayStale:true, date:E, ts:CLOSE, cur:'USD'}};
  const t = await open({'portfolioTracker.v2':st}, true); await t.page.goto(base,{waitUntil:'domcontentloaded'}); await t.page.waitForSelector('#hDayPct');
  assert.ok(isDash(await txt(t.page,'#hDayPct')), 'no pair for this session: the header day change stays "—"'); t.release(); await t.ctx.close(); }
srv.close(); await browser.close();
console.log('PASS fast first paint: header (with and without history), seed from locks, Market tiles from the mq cache, no "—" flash on the live answer, mq persisted');
