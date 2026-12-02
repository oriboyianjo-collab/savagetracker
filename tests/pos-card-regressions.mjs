// ST-POS-CARD regressions: instrument-style period change in the position card, and full-details
// from a held row opening the instrument sheet with the appended position block.
// Offline and deterministic: the app is served from the repo, every external endpoint is either
// stubbed (CNBC quotes/bars -> synthetic fixtures) or blocked, and the demo holding is a fake
// synthetic SOXL/TSLQ/NVDA fixture only - never real portfolio data. Chart library: a vendored
// copy of the pinned CDN build when present (LWC_FILE env or /tmp/work/vendor/lwc.js), else the
// live CDN (Chrome fetches it; all other external requests are still blocked).
import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.env.SHOT_DIR || '/tmp/pos-card-shots';
const LWC = process.env.LWC_FILE || '/tmp/work/vendor/lwc.js';
const FONTS = '/tmp/work/fonts';
fs.mkdirSync(OUT, { recursive: true });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ttf': 'font/ttf' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- synthetic market fixtures ----------------
// Price model: deterministic per symbol and date. SOXL: 22.00 today (last weekday), 20.00 the
// previous weekday, rising ~2%/day into the past - Day change +10% green, Month about -26% red.
const MODEL = {
  SOXL: { last: 22, prev: 20, k: 1.02, name: 'Direxion Daily Semiconductor Bull 3X', cap: '12.34B' },
  TSLQ: { last: 12, prev: 14, k: 1.015, name: 'Direxion Daily TSLA Bear 1X', cap: '1.2B' },
  NVDA: { last: 130, prev: 128, k: 1.005, name: 'NVIDIA Corp', cap: '3.2T' },
  SPLT: { last: 6, prev: 6, k: 1, name: 'Synthetic Split Co', cap: '0.6B' },
  SPL2: { last: 8, prev: 8, k: 1, name: 'Synthetic Split Two', cap: '0.8B' },
  'ILS=': { last: 3.5, prev: 3.5, k: 1, name: 'USD/ILS', cap: '-' },   // FX: keep the seeded 3.5 rate stable
};
const gen = { last: 100, prev: 100, k: 1, name: 'Synthetic', cap: '1.0B' };
function lastNySession() {   // last COMPLETED NY session: before the 16:00 ET close on a weekday that's the previous trading day
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  const x = new Date(`${p.year}-${p.month}-${p.day}T12:00:00Z`), wd = () => x.getUTCDay() !== 0 && x.getUTCDay() !== 6, mins = (+p.hour % 24) * 60 + (+p.minute);
  if (wd() && mins < 16 * 60) x.setUTCDate(x.getUTCDate() - 1);
  while (!wd()) x.setUTCDate(x.getUTCDate() - 1);
  return x.toISOString().slice(0, 10); }
const LAST_D = lastNySession();
function* weekdays(from, to) { const d = new Date(from + 'T12:00:00Z'), e = new Date(to + 'T12:00:00Z'); while (d <= e) { if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) yield d.toISOString().slice(0, 10); d.setUTCDate(d.getUTCDate() + 1); } }
function dailyClose(sym, d) {
  const m = MODEL[sym] || gen;
  let c;
  if (d >= LAST_D) c = m.last;
  else {
    let n = 0; for (const w of weekdays(d, LAST_D)) { if (w > d && w <= LAST_D) n++; }   // weekdays strictly after d, up to LAST_D
    c = n <= 1 ? m.prev : Math.min(m.prev * Math.pow(m.k, n - 1), 9000);
  }
  if ((sym === 'SPLT' || sym === 'SPL2') && d < '2026-11-10') c *= 2;   // synthetic 2:1 split on 2026-11-10
  return c;
}
const etFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
function etToUtcMs(d, hh, mm) {
  const guess = Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh, mm);
  const p = Object.fromEntries(etFmt.formatToParts(new Date(guess)).map((x) => [x.type, x.value]));
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute);
  return guess - (wall - guess);
}
function barsFor(sym, iv, from8, to8) {
  const from = from8.slice(0, 4) + '-' + from8.slice(4, 6) + '-' + from8.slice(6, 8);
  const to = to8.slice(0, 4) + '-' + to8.slice(4, 6) + '-' + to8.slice(6, 8);
  const out = [];
  const ymd = (d) => d.replace(/-/g, '');
  if (iv === '1D' || iv === '1W' || iv === '1MO') {
    for (const d of weekdays(from, to)) {
      const c = dailyClose(sym, d), o = c * 0.9975;
      out.push({ tradeTimeinMills: etToUtcMs(d, 16, 0), tradeTime: ymd(d), open: +o.toFixed(4), high: +(c * 1.003).toFixed(4), low: +(o * 0.997).toFixed(4), close: +c.toFixed(4), volume: 1e6 });
    }
    return out;
  }
  const step = iv === '1H' ? 60 : iv === '30M' ? 30 : iv === '15M' ? 15 : iv === '10M' ? 10 : 5;
  for (const d of weekdays(from, to)) {
    const days = [...weekdays('2000-01-01', d)];
    const prevD = days.length >= 2 ? days[days.length - 2] : d;
    const c0 = dailyClose(sym, prevD), c1 = dailyClose(sym, d);
    const bars = Math.floor(390 / step);
    for (let i = 0; i < bars; i++) {
      const c = c0 + (c1 - c0) * ((i + 1) / bars), o = c0 + (c1 - c0) * (i / bars);
      out.push({ tradeTimeinMills: etToUtcMs(d, 9, 30) + (i + 1) * step * 60000, tradeTime: ymd(d), open: +o.toFixed(4), high: +(Math.max(o, c) * 1.001).toFixed(4), low: +(Math.min(o, c) * 0.999).toFixed(4), close: +c.toFixed(4), volume: 1e5 });
    }
  }
  return out;
}
function quoteJson(symbolsParam) {
  const syms = symbolsParam.split('|').map((s) => s.trim()).filter(Boolean);
  const arr = syms.map((s) => {
    const u = s.toUpperCase(), m = MODEL[u] || gen;
    const chg = m.last - m.prev;
    return { code: '0', symbol: s, name: m.name, last: String(m.last.toFixed(2)), change: (chg >= 0 ? '+' : '') + chg.toFixed(2), previous_day_closing: String(m.prev.toFixed(2)), currencyCode: 'USD', curmktstatus: 'REGULAR', realTime: 'true', last_time: LAST_D + 'T15:00:00.000Z', mktcapView: m.cap, type: 'STOCK' };
  });
  return JSON.stringify({ FormattedQuoteResult: { FormattedQuote: arr } });
}

// ---------------- local server + chrome ----------------
function serve(dir, port) {
  return new Promise((res) => {
    const s = http.createServer((req, resp) => {
      let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/' || p === '') p = '/index.html';
      let f = dir + p;
      if (p.startsWith('/fonts/')) f = FONTS + p.slice(7);
      fs.readFile(f, (e, b) => { if (e) { resp.writeHead(404); resp.end('nf'); return; }
        resp.writeHead(200, { 'content-type': MIME[f.slice(f.lastIndexOf('.'))] || 'application/octet-stream', 'cache-control': 'no-store' }); resp.end(b); });
    });
    s.listen(port, '127.0.0.1', () => res(s));
  });
}
async function chrome() {
  const port = 20000 + (process.pid % 10000) + Math.floor(Math.random() * 9000);
  const ch = spawn(process.env.CHROME || 'google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/poscard-prof-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, '--window-size=420,900', '--user-agent=Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36', 'about:blank'], { stdio: 'ignore' });
  await sleep(1200);
  let tabs = null;
  for (let i = 0; i < 40; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (tabs && tabs.find((t) => t.type === 'page')) break; } catch (e) {} await sleep(400); }
  const tab = tabs.find((t) => t.type === 'page' && t.url === 'about:blank'); if (!tab) { ch.kill(); throw new Error('no pristine about:blank tab (stale chrome on this port?)'); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((r) => ws.onopen = r);
  let id = 0; const pend = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result || m.error); pend.delete(m.id); } else handlers.forEach((h) => h(m)); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (x) => { const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error('page eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result && r.result.value; };
  return { ch, send, ev, handlers };
}
function armStubs(send, handlers, pageErrors) {
  handlers.push((m) => {
    if (m.method === 'Fetch.requestPaused') {
      const u = m.params.request.url, rid = m.params.requestId;
      if (u.startsWith('http://127.0.0.1')) return send('Fetch.continueRequest', { requestId: rid });
      const bars = u.match(/ts-api\.cnbc\.com\/harmony\/app\/bars\/([^/]+)\/([^/]+)\/(\d{8})\d{6}\/(\d{8})\d{6}\//);
      if (bars) return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(JSON.stringify({ barData: { priceBars: barsFor(decodeURIComponent(bars[1]), bars[2], bars[3], bars[4]) } })).toString('base64') });
      const fxh = u.match(/api\.frankfurter\.dev\/v2\/providers\/(boi|ecb)\/rates\?base=USD&quotes=ILS&from=(\d{4}-\d{2}-\d{2})&to=(\d{4}-\d{2}-\d{2})/);
      if (fxh) { const rows = []; for (let d = fxh[2]; d <= fxh[3]; d = new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)) rows.push({ base: 'USD', quote: 'ILS', rate: 3.5, date: d });
        return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(JSON.stringify(rows)).toString('base64') }); }
      if (u.startsWith('https://api.frankfurter.dev/v1/latest')) return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(JSON.stringify({ amount: 1, base: 'USD', date: LAST_D, rates: { ILS: 3.5 } })).toString('base64') });
      if (u.startsWith('https://open.er-api.com/v6/latest/USD')) return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(JSON.stringify({ result: 'success', base_code: 'USD', rates: { ILS: 3.5 } })).toString('base64') });
      const q = u.match(/quote\.cnbc\.com\/[^?]*\?.*symbols=([^&]+)/);
      if (q) return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(quoteJson(decodeURIComponent(q[1]))).toString('base64') });
      if (u.startsWith('https://cdn.jsdelivr.net/npm/lightweight-charts') && fs.existsSync(LWC)) return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/javascript' }], body: fs.readFileSync(LWC).toString('base64') });
      if (u.startsWith('https://cdn.jsdelivr.net/npm/lightweight-charts')) return send('Fetch.continueRequest', { requestId: rid });   // no vendored copy: allow the pinned CDN build only
      return send('Fetch.failRequest', { requestId: rid, errorReason: 'InternetDisconnected' });
    }
    if (m.method === 'Runtime.exceptionThrown') pageErrors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300));
  });
  return send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
}
async function waitFor(ev, cond, tries = 60, gap = 400) { for (let i = 0; i < tries; i++) { try { if (await ev(cond)) return true; } catch (e) {} await sleep(gap); } return false; }

// demo book: deposit + two SOXL buys (150 sh) + a 30-sh TSLQ short. Synthetic only.
const SEED = (lang) => `
try{ window.WebSocket = class { constructor(){ this.readyState=3; const s=this; setTimeout(()=>{ try{ s.onerror && s.onerror(new Event('error')); s.onclose && s.onclose(new CloseEvent('close')); }catch(e){} },0); } send(){} close(){} addEventListener(){} removeEventListener(){} }; }catch(e){}
localStorage.clear();
localStorage.setItem('portfolioTracker.theme','dark');
localStorage.setItem('ptPrevLock.v1', JSON.stringify({SOXL:{d:'${LAST_D}',p:20},TSLQ:{d:'${LAST_D}',p:14},NVDA:{d:'${LAST_D}',p:128}}));   // steady-state prior-close locks (production persists these across sessions)
${lang === 'en' ? "localStorage.setItem('portfolioTracker.language.v1','en');" : ''}
localStorage.setItem('portfolioTracker.ports.v1', JSON.stringify({version:1,activeId:'p-main',alertId:'p-main',books:[{id:'p-main',name:'Synthetic',hiddenClosed:[],removedSymbols:[],importMap:{},txs:[
 {id:'t0',ts:1,type:'deposit',date:'2026-10-01',currency:'USD',amount:60000,note:'synthetic'},
 {id:'t1',ts:2,type:'buy',date:'2026-11-02',symbol:'SOXL',currency:'USD',qty:100,price:18,fee:0,note:'synthetic'},
 {id:'t2',ts:3,type:'buy',date:'2026-11-20',symbol:'SOXL',currency:'USD',qty:50,price:19,fee:0,note:'synthetic'},
 {id:'t3',ts:4,type:'sell',date:'2026-11-25',symbol:'TSLQ',currency:'USD',qty:30,price:15,fee:0,note:'synthetic short'},
 {id:'t4',ts:5,type:'buy',date:'2026-11-03',symbol:'SPLT',currency:'USD',qty:10,price:5,fee:0,note:'synthetic'},
 {id:'t5',ts:6,type:'buy',date:'2026-11-03',symbol:'SPL2',currency:'USD',qty:10,price:8,fee:0,note:'synthetic'}
]}]}));
localStorage.setItem('portfolioTracker.v2', JSON.stringify({version:2,txs:[],assets:{
 SOXL:{name:'Direxion Daily Semiconductor Bull 3X',type:'stock',currency:'USD'},
 TSLQ:{name:'Direxion Daily TSLA Bear 1X',type:'stock',currency:'USD'},
 NVDA:{name:'NVIDIA Corp',type:'stock',currency:'USD'},
 SPLT:{name:'Synthetic Split Co',type:'stock',currency:'USD'},
 SPL2:{name:'Synthetic Split Two',type:'stock',currency:'USD'}},
 quotes:{SOXL:{price:22,prev:20,cur:'USD'},TSLQ:{price:12,prev:14,cur:'USD'},NVDA:{price:130,prev:128,cur:'USD'},SPLT:{price:6,prev:6,cur:'USD'},SPL2:{price:8,prev:8,cur:'USD'}},
 manual:{},fx:{rate:3.5,prev:3.5,updated:null,source:null},settings:null,lastRefresh:null,refreshErrors:0,hiddenClosed:[],removedSymbols:[],importMap:{}}));
localStorage.setItem('portfolioTracker.watch.v1', JSON.stringify({lists:[{id:'w1',name:'Synth',items:[
 {sym:'SOXL',name:'Direxion Daily Semiconductor Bull 3X',type:'stock',currency:'USD'},
 {sym:'NVDA',name:'NVIDIA Corp',type:'stock',currency:'USD'},
 {sym:'TSLQ',name:'Direxion Daily TSLA Bear 1X',type:'stock',currency:'USD'}
]}],cur:'w1'}));
1;`;
const FONT_CSS = `(async()=>{ try{ if(!${fs.existsSync(FONTS + '/roboto-400.ttf')}) return 0;
const st=document.createElement('style');
st.textContent='@font-face{font-family:AndroidSys;src:url(/fonts/roboto-400.ttf);font-weight:400}'
 +'@font-face{font-family:AndroidSys;src:url(/fonts/roboto-600.ttf);font-weight:600}'
 +'body{font-family:AndroidSys,"Rubik","Heebo",Arial,sans-serif}';
document.head.appendChild(st);
try{ await document.fonts.load('600 12px AndroidSys'); await document.fonts.load('400 12px AndroidSys'); }catch(e){ return -1 } return 1 }catch(e){ return -1 } })()`;

let failed = 0; const notes = [];
const ok = (name, cond, detail = '') => { const tag = name + (cond ? '' : ' :: ' + detail); if (!cond) { failed++; console.log('FAIL', tag); } else console.log('PASS', name); };
const pctTxt = (s) => (s || '').replace(/[‎‏‪-‮]/g, '').trim();

async function runCase(vp, lang, shots) {
  const { ch, send, ev, handlers } = await chrome();
  const pageErrors = [];
  await armStubs(send, handlers, pageErrors);
  await send('Network.enable'); await send('Network.setBlockedURLs', { urls: ['wss://*', 'ws://*', '*://*.finance.yahoo.com/*', '*://*.yimg.com/*'] }); await send('Page.enable'); await send('Runtime.enable'); await send('Emulation.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 2, mobile: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: SEED(lang) });
  const tag = `${lang}${vp.name}`;
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  ok(`${tag}: portfolio renders the synthetic SOXL + TSLQ-short rows`, await waitFor(ev, `document.readyState==='complete' && document.querySelectorAll('#posList .pcard.pc').length>=2 && /%/.test((document.querySelector('#posList .pcard.pc[data-sym=SOXL] .pc-d [data-f=hd]')||{}).textContent||'')`, 70, 400));
  await sleep(1200); await ev(FONT_CSS);
  const shot = async (file) => { await sleep(500); const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(s.data, 'base64')); };
  const noX = async (label) => {
    const m = await ev(`JSON.stringify({sw:document.scrollingElement.scrollWidth, iw:innerWidth})`);
    const { sw, iw } = JSON.parse(m);
    ok(`${tag}: no horizontal overflow ${label} (${sw}px in ${iw}px)`, sw <= iw + 1, `${sw}>${iw}`);
  };

  // ---- A: expand the SOXL row; Day change present and green ----
  await ev(`document.querySelector('#posList .pcard.pc[data-sym=SOXL] [data-ctoggle]').click();1`);
  ok(`${tag}: row expands and the period change fills in`, await waitFor(ev, `/%/.test((document.querySelector('.pcard.pc[data-sym=SOXL] [data-pc-rchg]')||{}).textContent||'')`, 50, 300));
  const day = JSON.parse(await ev(`JSON.stringify({t:(document.querySelector('.pcard.pc[data-sym=SOXL] [data-pc-rchg]')||{}).textContent||'', c:(document.querySelector('.pcard.pc[data-sym=SOXL] [data-pc-rchg]')||{}).className||'', daily:(document.querySelector('.pcard.pc[data-sym=SOXL] .pc-d [data-f=hd]')||{}).textContent||''})`));
  ok(`${tag}: Day period change is green (fixture is +10%)`, /pos/.test(day.c) && !/neg/.test(day.c), day.c + ' ' + day.t);
  await ev(`document.querySelector('.pcard.pc[data-sym=SOXL] .pc-ch').scrollIntoView({block:'center'});1`); await sleep(600);
  await shot(`${OUT}/pos-card-${lang}-${vp.name}-A-day.png`);
  await noX('(A-day)');

  // ---- A: switch to Month; change differs, goes red; daily P/L unchanged ----
  await ev(`[...document.querySelectorAll('.pcard.pc[data-sym=SOXL] [data-rcr] button')].find(b=>b.dataset.v==='1M').click();1`);
  ok(`${tag}: Month period change repaints`, await waitFor(ev, `((document.querySelector('.pcard.pc[data-sym=SOXL] [data-pc-rchg]')||{}).textContent||'') !== ${JSON.stringify(day.t)} && /%/.test((document.querySelector('.pcard.pc[data-sym=SOXL] [data-pc-rchg]')||{}).textContent||'')`, 50, 300));
  const month = JSON.parse(await ev(`JSON.stringify({t:(document.querySelector('.pcard.pc[data-sym=SOXL] [data-pc-rchg]')||{}).textContent||'', c:(document.querySelector('.pcard.pc[data-sym=SOXL] [data-pc-rchg]')||{}).className||'', daily:(document.querySelector('.pcard.pc[data-sym=SOXL] .pc-d [data-f=hd]')||{}).textContent||''})`));
  ok(`${tag}: Month differs from Day and is red (fixture is about -26%)`, month.t !== day.t && /neg/.test(month.c), `day=${day.t} month=${month.t} cls=${month.c}`);
  ok(`${tag}: daily P/L is unchanged by the range switch`, pctTxt(month.daily) === pctTxt(day.daily), `day=${day.daily} month=${month.daily}`);
  await ev(`document.querySelector('.pcard.pc[data-sym=SOXL] .pc-ch').scrollIntoView({block:'center'});1`); await sleep(600);
  await shot(`${OUT}/pos-card-${lang}-${vp.name}-A-month.png`);

  // ---- B: full details opens the instrument sheet with the position block ----
  await ev(`document.querySelector('.pcard.pc[data-sym=SOXL] [data-cact=open]').click();1`);
  ok(`${tag}: instrument sheet opens with a painted price + change`, await waitFor(ev, `document.querySelector('#sheet.open') && /%/.test((document.getElementById('isC')||{}).textContent||'') && (document.getElementById('isV')||{}).textContent.trim().length>0`, 50, 300));
  const isC1d = await ev(`(document.getElementById('isC')||{}).textContent||''`);
  ok(`${tag}: sheet change (Day) matches the row's Day change`, pctTxt(isC1d) === pctTxt(day.t), `row=${day.t} sheet=${isC1d}`);
  const blocks = JSON.parse(await ev(`JSON.stringify({
    isV:!!document.getElementById('isV'), isC:!!document.getElementById('isC'),
    range:!!document.getElementById('isRange'), iv:!!document.getElementById('isIv'), chart:!!document.getElementById('isChart'),
    rangeChips:[...document.querySelectorAll('#isRange button')].map(b=>b.textContent.trim()),
    held:!!document.getElementById('isHeldPos'), kv:!!document.getElementById('posKv'), info:!!document.getElementById('posInfo'),
    splitSug:!!document.getElementById('posSplitSug'), lots:(document.querySelectorAll('#posLots .lt-row:not(.lt-f):not(.lt-h)')||[]).length,
    symTx:!!document.getElementById('symTx'), ob:!!document.getElementById('obBox'), isPos:!!document.getElementById('isPos'),
    pacts:[...document.querySelectorAll('#sheetBody [data-pact]')].map(b=>b.dataset.pact),
    canvas:!!document.querySelector('#isChart .tv-lightweight-charts')
  })`));
  ok(`${tag}: sheet header + chart blocks (isV/isC/isRange/isIv/isChart)`, blocks.isV && blocks.isC && blocks.range && blocks.iv && blocks.chart);
  ok(`${tag}: range chips include Week and Maximum`, blocks.rangeChips.some((t) => /שבוע|Week/.test(t)) && blocks.rangeChips.some((t) => /מקסימום|Maximum/.test(t)), JSON.stringify(blocks.rangeChips));
  ok(`${tag}: chart actually rendered (lightweight-charts table)`, blocks.canvas);
  ok(`${tag}: held position block appended (isHeldPos/posKv/posInfo/splitSug/symTx/obBox)`, blocks.held && blocks.kv && blocks.info && blocks.splitSug && blocks.symTx && blocks.ob);
  ok(`${tag}: two tax lots from the two synthetic buys`, blocks.lots === 2, String(blocks.lots));
  ok(`${tag}: manual/split/remove position actions wired`, ['manual', 'split', 'remove'].every((k) => blocks.pacts.includes(k)), JSON.stringify(blocks.pacts));
  ok(`${tag}: #isPos fallback to the position screen exists`, blocks.isPos);
  await shot(`${OUT}/pos-card-${lang}-${vp.name}-B-top.png`);
  await noX('(B-top)');

  // sheet Month change matches the row's Month change
  await ev(`[...document.querySelectorAll('#isRange button')].find(b=>b.dataset.v==='1M').click();1`);
  ok(`${tag}: sheet repaints on Month`, await waitFor(ev, `((document.getElementById('isC')||{}).textContent||'') !== ${JSON.stringify(isC1d)} && /%/.test((document.getElementById('isC')||{}).textContent||'')`, 50, 300));
  const isC1m = await ev(`(document.getElementById('isC')||{}).textContent||''`);
  ok(`${tag}: sheet change (Month) matches the row's Month change`, pctTxt(isC1m) === pctTxt(month.t), `row=${month.t} sheet=${isC1m}`);

  // scroll to the position block
  await ev(`document.getElementById('isHeldPos').scrollIntoView({block:'start'});1`);
  await sleep(400);
  await shot(`${OUT}/pos-card-${lang}-${vp.name}-B-pos.png`);
  const heldRect = JSON.parse(await ev(`JSON.stringify({r:document.getElementById('isHeldPos').getBoundingClientRect(), vw:innerWidth, sw:document.getElementById('sheet').scrollWidth})`));
  ok(`${tag}: position block fits the sheet width`, heldRect.r.left >= -1 && heldRect.r.right <= heldRect.vw + 1 && heldRect.sw <= heldRect.vw + 1, JSON.stringify(heldRect));

  // #isPos opens the position screen (fallback)
  await ev(`document.getElementById('isPos').click();1`);
  ok(`${tag}: #isPos opens the position screen (posChartEl)`, await waitFor(ev, `!!document.getElementById('posChartEl')`, 30, 300));
  await ev(`document.querySelector('#sheet [data-close]').click();1`);
  await sleep(500);

  // ---- NVDA (watchlist, not held): no position block ----
  await ev(`document.querySelector('[data-tab="watch"]').click();1`);
  ok(`${tag}: watchlist renders the synthetic rows`, await waitFor(ev, `document.querySelectorAll('#wlLists .wr.wgrid[data-ws]').length>=3`, 40, 300));
  await ev(`document.querySelector('#wlLists .wr.wgrid[data-ws="NVDA"]').click();1`);
  ok(`${tag}: non-held instrument sheet opens`, await waitFor(ev, `document.querySelector('#sheet.open') && /%/.test((document.getElementById('isC')||{}).textContent||'')`, 50, 300));
  const nv = JSON.parse(await ev(`JSON.stringify({held:!!document.getElementById('isHeldPos'), isPos:!!document.getElementById('isPos'), ob:!!document.getElementById('obBox'), kv:!!document.getElementById('posKv')})`));
  ok(`${tag}: non-held sheet has NO position block (no isHeldPos/posKv/isPos)`, !nv.held && !nv.isPos && !nv.kv, JSON.stringify(nv));
  await ev(`document.querySelector('#sheet [data-close]').click();1`);
  await sleep(400);

  // ---- TSLQ short: labels + actions in the held block ----
  await ev(`document.querySelector('[data-tab="portfolio"]').click();1`);
  await sleep(600);
  const shortTag = await ev(`((document.querySelector('.pcard.pc[data-sym=TSLQ] .psym .tag.short')||{}).textContent||'').trim()`);
  ok(`${tag}: TSLQ row carries the short tag`, /שורט|Short/.test(shortTag), shortTag);
  await ev(`document.querySelector('.pcard.pc[data-sym=TSLQ] [data-ctoggle]').click();1`);
  await waitFor(ev, `/%/.test((document.querySelector('.pcard.pc[data-sym=TSLQ] [data-pc-rchg]')||{}).textContent||'')`, 50, 300);
  const tslqDay = await ev(`(document.querySelector('.pcard.pc[data-sym=TSLQ] [data-pc-rchg]')||{}).textContent||''`);
  await ev(`document.querySelector('.pcard.pc[data-sym=TSLQ] [data-cact=open]').click();1`);
  ok(`${tag}: short instrument sheet opens`, await waitFor(ev, `document.querySelector('#sheet.open') && !!document.getElementById('isHeldPos')`, 50, 300));
  const isCShort = await ev(`(document.getElementById('isC')||{}).textContent||''`);
  ok(`${tag}: (e) short row Day change equals the sheet change (instrument change, no P&L flip)`, pctTxt(tslqDay) === pctTxt(isCShort), `row=${tslqDay} sheet=${isCShort}`);
  const sh = JSON.parse(await ev(`JSON.stringify({kv:(document.getElementById('posKv')||{}).textContent||'', pacts:[...document.querySelectorAll('#sheetBody [data-pact]')].map(b=>b.dataset.pact)})`));
  ok(`${tag}: short labels in the position block`, /שורט|Short/.test(sh.kv), sh.kv.slice(0, 120));
  ok(`${tag}: short position actions wired (manual/split/remove)`, ['manual', 'split', 'remove'].every((k) => sh.pacts.includes(k)));
  await ev(`document.getElementById('isPos').click();1`);
  ok(`${tag}: #isPos opens the (short) position screen`, await waitFor(ev, `!!document.getElementById('posChartEl')`, 30, 300));
  await ev(`document.querySelector('#sheet [data-close]').click();1`);
  await sleep(400);

  // ---- search overlay regression ----
  await ev(`document.getElementById('navSearch').click();1`);
  await sleep(400);
  await ev(`const q=document.getElementById('srchQ'); q.value='NVDA'; q.dispatchEvent(new Event('input',{bubbles:true}));1`);
  await sleep(1200);
  const srch = JSON.parse(await ev(`JSON.stringify({open:!document.getElementById('srchOv').hidden, html:document.getElementById('srchRes').innerHTML.length})`));
  ok(`${tag}: search overlay opens and renders without crashing`, srch.open && srch.html > 0, JSON.stringify(srch));
  await ev(`document.getElementById('srchClose').click();1`);

  // ---- C: actions launched from the held block return to the instrument sheet (ST-POS-CARD v2) ----
  await ev(`document.querySelector('.pcard.pc[data-sym=SOXL] [data-cact=open]').click();1`);
  ok(`${tag}: C: instrument sheet re-opens for the held-block action tests`, await waitFor(ev, `document.querySelector('#sheet.open #isHeldPos')`, 50, 300));

  // (a) edit a transaction from the held block and save -> instrument sheet, not the old position sheet
  await ev(`document.querySelector('#symTx [data-tx]').click();1`);
  ok(`${tag}: C: tx editor opens from the held block`, await waitFor(ev, `!!document.querySelector('#txForm [type=submit]')`, 30, 300));
  await ev(`(()=>{ const fp=document.getElementById('fPrice'); fp.value='18.50'; fp.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await ev(`document.querySelector('#txForm [type=submit]').click();1`);
  ok(`${tag}: C(a): tx save from the held block returns to the instrument sheet (isHeldPos+isV, no posChartEl)`, await waitFor(ev, `document.querySelector('#sheet.open #isHeldPos') && !!document.getElementById('isV') && !document.getElementById('posChartEl')`, 50, 300));

  // (f) privacy toggle with the held block open masks amounts and keeps the sheet open
  await ev(`document.getElementById('btnEye').click();1`);
  await sleep(500);
  const priv = JSON.parse(await ev(`JSON.stringify({on:document.body.classList.contains('privacy'), sheet:!!document.querySelector('#sheet.open #isHeldPos')})`));
  ok(`${tag}: C(f): privacy masks amounts and the instrument sheet stays open`, priv.on && priv.sheet, JSON.stringify(priv));
  await ev(`document.getElementById('btnEye').click();1`);
  await sleep(400);

  // (c) remove -> cancel returns to the instrument sheet
  await ev(`[...document.querySelectorAll('#sheetBody [data-pact]')].find(b=>b.dataset.pact==='remove').click();1`);
  ok(`${tag}: C: removal flow opens (blocked - 150 sh held)`, await waitFor(ev, `!!document.getElementById('rmBack')`, 30, 300));
  await ev(`document.getElementById('rmBack').click();1`);
  ok(`${tag}: C(c): removal cancel returns to the instrument sheet`, await waitFor(ev, `document.querySelector('#sheet.open #isHeldPos') && !document.getElementById('posChartEl')`, 50, 300));

  // (d) the old position sheet via #isPos still returns to the old sheet after a tx edit
  await ev(`document.getElementById('isPos').click();1`);
  ok(`${tag}: C: old position sheet opens via #isPos`, await waitFor(ev, `!!document.getElementById('posChartEl')`, 30, 300));
  await ev(`document.querySelector('#symTx [data-tx]').click();1`);
  ok(`${tag}: C: tx editor opens from the old sheet`, await waitFor(ev, `!!document.querySelector('#txForm [type=submit]')`, 30, 300));
  await ev(`document.querySelector('#txForm [type=submit]').click();1`);
  ok(`${tag}: C(d): old-sheet tx save still returns to the old sheet (posChartEl, no isHeldPos)`, await waitFor(ev, `!!document.getElementById('posChartEl') && !document.getElementById('isHeldPos')`, 50, 300));
  await ev(`document.querySelector('#sheet [data-close]').click();1`);
  await sleep(400);

  // (b) split suggestion inside the held block: dismiss and apply both stay on the instrument sheet
  for (const [sym, sel, act] of [['SPLT', '[data-ss-no]', 'dismiss'], ['SPL2', '[data-ss-apply]', 'apply']]) {
    await ev(`document.querySelector('.pcard.pc[data-sym=${sym}] [data-ctoggle]').click();1`);
    await waitFor(ev, `!!document.querySelector('.pcard.pc[data-sym=${sym}] [data-cact=open]')`, 30, 300);
    await ev(`document.querySelector('.pcard.pc[data-sym=${sym}] [data-cact=open]').click();1`);
    ok(`${tag}: C: ${sym} instrument sheet opens`, await waitFor(ev, `document.querySelector('#sheet.open #isHeldPos')`, 50, 300));
    ok(`${tag}: C: ${sym} split suggestion rendered in the held block`, await waitFor(ev, `!!document.querySelector('#posSplitSug ${sel}')`, 60, 400));
    await ev(`document.querySelector('#posSplitSug ${sel}').click();1`);
    ok(`${tag}: C(b): ${sym} split-suggestion ${act} stays on the instrument sheet`, await waitFor(ev, `document.querySelector('#sheet.open #isHeldPos') && !document.getElementById('posChartEl')`, 50, 300));
    await ev(`document.querySelector('#sheet [data-close]').click();1`);
    await sleep(400);
  }
  const splitTx = await ev(`(()=>{ const b=JSON.parse(localStorage.getItem('portfolioTracker.ports.v1')||'{}'); return ((b.books&&b.books[0]&&b.books[0].txs)||[]).some(t=>t.type==='split'&&t.symbol==='SPL2'); })()`);
  ok(`${tag}: C(b): applying the SPL2 suggestion recorded the split transaction`, splitTx === true, String(splitTx));

  // (g) a held-block editor closed WITHOUT saving must not leak: row Buy/Sell still returns to the old sheet
  await ev(`document.querySelector('.pcard.pc[data-sym=SOXL] [data-cact=open]').click();1`);
  ok(`${tag}: C: instrument sheet re-opens for the cancelled-editor test`, await waitFor(ev, `document.querySelector('#sheet.open #isHeldPos')`, 50, 300));
  await ev(`document.querySelector('#symTx [data-tx]').click();1`);
  ok(`${tag}: C: tx editor opens from the held block`, await waitFor(ev, `!!document.querySelector('#txForm [type=submit]')`, 30, 300));
  await ev(`document.querySelector('#sheet [data-close]').click();1`);   // close the editor without saving
  await sleep(400);
  await ev(`const c=document.querySelector('#sheet.open [data-close]'); if(c) c.click();1`);   // close the sheet itself (if a layer remained)
  await sleep(400);
  await ev(`document.querySelector('.pcard.pc[data-sym=SOXL] [data-cact=buy]').click();1`);
  ok(`${tag}: C: row Buy opens the tx editor`, await waitFor(ev, `!!document.querySelector('#txForm [type=submit]')`, 30, 300));
  await ev(`(()=>{ const fq=document.getElementById('fQty'); fq.value='1'; fq.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  await ev(`document.querySelector('#txForm [type=submit]').click();1`);
  ok(`${tag}: C(g): row Buy after a cancelled held-block editor returns to the old sheet (posChartEl, no isHeldPos)`, await waitFor(ev, `!!document.getElementById('posChartEl') && !document.getElementById('isHeldPos')`, 50, 300));
  await ev(`document.querySelector('#sheet [data-close]').click();1`);
  await sleep(400);

  const savedQ = await ev(`(()=>{ const q=(JSON.parse(localStorage.getItem('portfolioTracker.v2')||'{}').quotes||{}).SOXL; return q ? q.price + '/' + q.prev : 'none'; })()`);
  ok(`${tag}: fixture is deterministic (saved SOXL quote is exactly 22/20 - no live-tick leak)`, savedQ === '22/20', String(savedQ));
  ok(`${tag}: no uncaught page exceptions`, pageErrors.length === 0, pageErrors[0] || '');
  ch.kill(); await sleep(400);
}

const server = await serve(ROOT, 8460);
const PORT = 8460;
const VIEWPORTS = [{ w: 360, h: 800, name: '360' }, { w: 412, h: 915, name: '412' }];
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
for (const lang of ['he', 'en']) for (const vp of VIEWPORTS) { if (ONLY.length && !ONLY.includes(lang + ':' + vp.name)) continue; await runCase(vp, lang, true); }
server.close();
console.log('\nnotes:', notes.join(' | ') || '-');
console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
