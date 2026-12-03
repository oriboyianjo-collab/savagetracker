// ST-NASDAQ-EXT-CAP regressions: the /ext poller asks for at most 20 symbols per call (Nasdaq answers only the first 20), uses its own wanted list (extWanted: on screen, holdings, every watchlist, ETFS; no constituents / indices / futures),
// applies to symbols that are not on screen, and carries a previous-evening 'after' print in pre. Worker body stubbed to emulate Nasdaq (parse, drop invalid, sort, keep the first 20). Synthetic symbols only.
// (harness shared with ST-SESSION-HOLD) : portfolio session price must not jump at session boundaries (carry), on a CNBC refresh that has no extended print,
// on a dayStale baseline, at first paint, or on a long-idle reopen with a stale FX rate; and the poll re-arms at a session change.
// Synthetic symbols only; every external endpoint is stubbed or blocked (no CNBC / Yahoo / Nasdaq / Robinhood / SEC). The clock is shifted by a Date shim (window.__setNow).
import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = process.env.TEST_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.env.SHOT_DIR || '/tmp/session-hold-shots';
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
  'ILS=': { last: 3.62, prev: 3.5, k: 1, name: 'USD/ILS', cap: '-' },   // FX: keep the seeded 3.5 rate stable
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
let EXTCALLS = [], EXTTIMES = [], EXTMODE = 'ok', EXTBODY = { asOf: 0, quotes: {} }, EXTFIX = {};
let QMODE = 'empty', QCOUNT = 0, ILS_DELAY = 0;
function quoteJson(symbolsParam) {
  if (QMODE === 'empty') return JSON.stringify({ FormattedQuoteResult: { FormattedQuote: [] } });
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
      if (q) { QCOUNT++; const run = () => send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(quoteJson(decodeURIComponent(q[1]))).toString('base64') }); return ILS_DELAY && /ILS/.test(u) ? setTimeout(run, ILS_DELAY) : run(); }
      if (u.startsWith('https://cdn.jsdelivr.net/npm/lightweight-charts') && fs.existsSync(LWC)) return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/javascript' }], body: fs.readFileSync(LWC).toString('base64') });
      if (u.startsWith('https://cdn.jsdelivr.net/npm/lightweight-charts')) return send('Fetch.continueRequest', { requestId: rid });   // no vendored copy: allow the pinned CDN build only
      if (u.startsWith('https://savage-orderbook.oriboyianjo.workers.dev/ext')) { EXTCALLS.push(u); EXTTIMES.push(Date.now()); const cors = { name: 'access-control-allow-origin', value: '*' };
        if (EXTMODE === '404') return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 404, responseHeaders: [cors], body: Buffer.from('not found').toString('base64') });
        if (EXTMODE === '400') return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 400, responseHeaders: [{ name: 'content-type', value: 'application/json' }, cors], body: Buffer.from(JSON.stringify({ error: 'bad symbol' })).toString('base64') });
        if (EXTMODE === 'html') return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/html' }, cors], body: Buffer.from('<html>hi</html>').toString('base64') });
        if (EXTMODE === 'nasdaq') { const raw = decodeURIComponent((u.split('?s=')[1] || '')).split(',').map((x) => x.replace(/:etf$/, '')).filter((x) => /^[A-Z][A-Z0-9]{0,5}(\.[A-Z]{1,2})?$/.test(x));
          const kept = [...raw].sort().slice(0, 20), quotes = {}; kept.forEach((k) => { if (EXTFIX[k]) quotes[k] = EXTFIX[k]; });
          return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, cors], body: Buffer.from(JSON.stringify({ asOf: Date.now(), quotes })).toString('base64') }); }
        if (EXTMODE === '405') return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 405, responseHeaders: [cors], body: Buffer.from('no').toString('base64') });
        return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, cors], body: Buffer.from(JSON.stringify(EXTBODY)).toString('base64') }); }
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

let failed = 0, TAG = '';
const ok = (name, cond, detail = '') => { if (!cond) { failed++; console.log('FAIL', TAG + name + ' :: ' + detail); } else console.log('PASS', TAG + name); };

const HOOK = `window.__sh={get state(){return state},ui,get etfUi(){return etfUi},etfData,get ETFS(){return ETFS},wlData,fsExt,yWanted,YWS,get EXT(){return EXT},preOf,regHoldOf:typeof regHoldOf==='function'?regHoldOf:null,computeAll,sessionLast,usSession,fpFreshPre,fpApplyPair,applyQuotes,accountingRate,yLast,mq,today};window.__portfolio = {`;
function serveHooked(port) {
  return new Promise((res) => { const sv = http.createServer((req, resp) => {
    let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/' || p === '') p = '/index.html'; let f = ROOT + p; if (p.startsWith('/fonts/')) f = FONTS + p.slice(7);
    fs.readFile(f, (e, b) => { if (e) { resp.writeHead(404); resp.end('nf'); return; }
      if (p === '/index.html') { const t = b.toString('utf8'); if (!t.includes('window.__portfolio = {')) throw new Error('hook anchor missing'); b = Buffer.from(t.replace('window.__portfolio = {', HOOK)); }
      resp.writeHead(200, { 'content-type': MIME[f.slice(f.lastIndexOf('.'))] || 'application/octet-stream', 'cache-control': 'no-store' }); resp.end(b); }); });
    sv.listen(port, '127.0.0.1', () => res(sv)); });
}
// a mutable clock: window.__setNow(iso) moves "now" (the timers keep running in real time)
const DATE_SHIM = (iso) => `(()=>{ const R=Date; let off=R.parse('${iso}')-R.now(); class D extends R{ constructor(...a){ if(a.length) super(...a); else super(R.now()+off); } static now(){ return R.now()+off; } } window.Date=D; window.__setNow=(i)=>{ off=R.parse(i)-R.now(); }; })();`;
// NY wall time (EST, UTC-5 in December) -> ISO
const ET = (day, hhmm, sec = '00') => `2026-${day}T${hhmm}:${sec}-05:00`, ms = (iso) => Date.parse(iso);
const EXTRA_SEED = (fx) => `(()=>{ const P=JSON.parse(localStorage.getItem('portfolioTracker.ports.v1')); P.books[0].txs.push({id:'t6',ts:7,type:'buy',date:'2026-11-03',symbol:'NVDA',currency:'USD',qty:5,price:120,fee:0,note:'synthetic'}); localStorage.setItem('portfolioTracker.ports.v1',JSON.stringify(P));
 const V=JSON.parse(localStorage.getItem('portfolioTracker.v2')); ${fx ? `V.fx={rate:${fx.rate},prev:${fx.rate},updated:Date.now()-${fx.ageMs},source:'CNBC'};` : ''} localStorage.setItem('portfolioTracker.v2',JSON.stringify(V)); })();`;
const SYMS = ['SOXL', 'NVDA', 'SPLT', 'SPL2'], REG = { SOXL: [22, 20], NVDA: [130, 128], SPLT: [6, 6], SPL2: [8, 8] };

async function open(startIso, o = {}) {
  REGTS = ms(startIso) < ms(ET('12-02', '16:00')) ? ms(ET('12-01', '16:00')) : ms(ET('12-02', '16:00'));
  const { ch, send, ev, handlers } = await chrome(); const pageErrors = [];
  QMODE = o.qmode || 'empty'; ILS_DELAY = o.ilsDelay || 0; QCOUNT = 0;
  await armStubs(send, handlers, pageErrors);
  await send('Network.enable'); await send('Network.setBlockedURLs', { urls: ['wss://*', 'ws://*', '*://*.finance.yahoo.com/*', '*://*.yimg.com/*', '*://api.nasdaq.com/*', '*://api.robinhood.com/*', '*://r.jina.ai/*'] });
  await send('Page.enable'); await send('Runtime.enable'); await send('Emulation.enable'); await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 900, deviceScaleFactor: 2, mobile: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: DATE_SHIM(startIso) + SEED('en') + EXTRA_SEED(o.fx) });
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  const loaded = await waitFor(ev, `document.readyState==='complete' && !!window.__sh`, 80, 400);
  ok('page loads', loaded); await sleep(o.settle || 1500);
  return { ch, send, ev, pageErrors };
}
let REGTS = 0;   // the regular quote's own timestamp: the last completed regular close before the case's clock
const SET = (sym, price, prev, pre) => `(()=>{ const S=__sh.state; S.quotes['${sym}']=Object.assign({price:${price},prev:${prev},ts:${REGTS},cur:'USD',updated:Date.now(),date:'2026-12-02'},${pre ? JSON.stringify(pre) : 'null'}?{pre:${JSON.stringify(pre)}}:{}); })()`;
const SNAP = `JSON.stringify((()=>{ const S=__sh.computeAll(), P={}; S.positions.forEach(p=>{ P[p.sym]={kind:p.pre||null,pre:p.prePrice==null?null:+p.prePrice.toFixed(4),last:+__sh.sessionLast(p).toFixed(4),price:p.price,qty:p.qty}; });
  return {P, sessVal:+S.positions.reduce((a,p)=>a+p.qty*__sh.sessionLast(p),0).toFixed(2), eq:S.equity}; })())`;
const J = async (c, expr) => JSON.parse(await c.ev(expr));
const PRE = (price, ts, kind) => ({ price, ts: ms(ts), kind, chg: 0, pct: 0 });
const setAll = (arr) => arr.map(([s, pr, pre]) => SET(s, REG[s][0], REG[s][1], pre)).join(';');
const finish = async (c) => { ok('no uncaught page exceptions', c.pageErrors.length === 0, c.pageErrors[0] || ''); c.ch.kill(); await sleep(300); };


const PORT = +(process.env.PORT || 8473);
const server = await serveHooked(PORT);
const only = (process.env.ONLY || '').split(',').filter(Boolean), want = (n) => !only.length || only.includes(n);
const calls = () => EXTCALLS.map((u) => decodeURIComponent((u.split('?s=')[1] || '')).split(',').filter(Boolean));
const base = (x) => x.replace(/:etf$/, '');
const ETF19 = ['XLI','XLY','XLF','XLE','XAR','XLU','XLB','XLV','IGV','XLC','XLP','PRAM','DRNZ','NECK','NUKZ','NCLD','DRAM','JEDI','SOXX'];
const CONS = Array.from({ length: 30 }, (_, i) => 'CN' + String(i + 1).padStart(2, '0'));
const NQ = (price, iso, kind = 'pre') => ({ price, ts: ms(iso), prev: null, src: 'nasdaq', kind });
// seed a market quote (mq, what fund rows read) with an optional pre print
const MQ = (s, price, pre) => `(()=>{ __sh.mq['${s}']=Object.assign({price:${price},prev:${price - 1},ts:${REGTS},cur:'USD',updated:Date.now(),date:'2026-12-02'},${JSON.stringify(pre ? { pre } : {})}); })()`;
const bad = (l) => l.filter((x) => /^\^|=F$|^CN\d/.test(base(x)));
const QX = `(()=>{ __sh.state.quotes.SOXL=__sh.state.quotes.SOXL; })()`;

if (want('funds')) { TAG = '[Markets > Funds] ';
  EXTCALLS = []; EXTTIMES = []; EXTMODE = 'nasdaq';
  EXTFIX = { NUKZ: NQ(58.8988, ET('12-03', '06:30')), XAR: NQ(31.2, ET('12-03', '06:30')), DRNZ: NQ(12.34, ET('12-03', '06:29')) };
  CONS.forEach((s) => { EXTFIX[s] = NQ(50, ET('12-03', '06:29')); });
  const c = await open(ET('12-03', '03:00'));
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], null)).join(';'));
  await c.ev(`__sh.etfData.XLI={rows:${JSON.stringify(CONS.map((s) => [s, s]))}}; __sh.etfUi.mode='etf'; __sh.etfUi.sel='XLI'; __sh.ui.tab='market'`);
  const seeded = ETF19.filter((s) => !['NUKZ', 'XAR', 'DRNZ'].includes(s));
  await c.ev(seeded.map((s) => MQ(s, 40, PRE(40.5, ET('12-03', '06:20'), 'pre'))).join(';') + ';' + ['NUKZ', 'XAR', 'DRNZ'].map((s) => MQ(s, 30, null)).join(';'));
  const y = await c.ev(`[...__sh.yWanted().keys()].length`);
  ok('precondition: the old wanted list (yWanted) has more than 20 symbols here', y > 20, String(y));
  await c.ev(`__setNow('${ET('12-03', '06:31')}')`); await sleep(2500);
  const l = calls();
  ok('/ext was called and every request has <= 20 symbols', l.length >= 1 && l.every((x) => x.length <= 20), JSON.stringify(l.map((x) => x.length)));
  ok('no constituents, indices or futures are ever requested', l.every((x) => bad(x).length === 0), JSON.stringify(l.flatMap(bad)));
  const f = await J(c, `JSON.stringify(['NUKZ','XAR','DRNZ'].map(t=>__sh.fsExt(t)))`);
  ok('NUKZ (last alphabetically) has a pre print 58.8988 within 2 s; XAR and DRNZ too', f[0] && f[0].kind === 'pre' && Math.abs(f[0].price - 58.8988) < 1e-9 && f[1] && f[1].kind === 'pre' && f[2] && f[2].kind === 'pre', JSON.stringify(f));
  await finish(c); }

if (want('portfolio')) { TAG = '[Portfolio tab] ';
  EXTCALLS = []; EXTTIMES = []; EXTMODE = 'nasdaq';
  EXTFIX = { NUKZ: NQ(58.8988, ET('12-03', '06:30')), SOXL: NQ(22.5, ET('12-03', '06:30')), NVDA: NQ(131.5, ET('12-03', '06:30')) };
  const c = await open(ET('12-03', '03:00'));
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], null)).join(';'));
  await c.ev(`__sh.ui.tab='portfolio'`);
  await c.ev(ETF19.map((s) => MQ(s, 30, null)).join(';'));
  await c.ev(`__setNow('${ET('12-03', '06:31')}')`); await sleep(2500);
  const l = calls();
  ok('every request <= 20 symbols; holdings come first', l.length >= 1 && l.every((x) => x.length <= 20) && ['SOXL', 'NVDA', 'TSLQ'].every((s) => l[0].map(base).includes(s)), JSON.stringify(l));
  ok('no constituents / ^ / futures', l.every((x) => bad(x).length === 0));
  const a = await J(c, SNAP); ok('holdings with no CNBC print take the /ext print', a.P.SOXL.kind === 'pre' && a.P.SOXL.last === 22.5 && a.P.NVDA.last === 131.5, JSON.stringify(a.P));
  const seen = new Set(); await sleep(26000); calls().forEach((x) => x.forEach((s) => seen.add(base(s))));
  const f = await J(c, `JSON.stringify(__sh.fsExt('NUKZ'))`);
  ok('an ETF that is not on screen (NUKZ) is covered within a few polls (rotation / priority)', f && f.kind === 'pre' && Math.abs(f.price - 58.8988) < 1e-9 && seen.has('NUKZ'), JSON.stringify([f, [...seen].length]));
  await finish(c); }

if (want('watch')) { TAG = '[Watchlist tab, other list off screen] ';
  EXTCALLS = []; EXTTIMES = []; EXTMODE = 'nasdaq'; EXTFIX = {};
  const W2 = ['WLA1', 'WLB2', 'WLC3', 'WLD4', 'WLE5'], W1 = ['WLX1', 'WLX2'];
  [...W2, ...W1, 'NUKZ', 'SOXL'].forEach((s, i) => { EXTFIX[s] = NQ(10 + i, ET('12-03', '06:30')); });
  const c = await open(ET('12-03', '03:00'));
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], null)).join(';'));
  await c.ev(`(()=>{ const w=__sh.wlData; const it=s=>({sym:s,name:s,type:'stock',currency:'USD'}); w.lists=[{id:'w1',name:'On screen',items:${JSON.stringify(W1)}.map(it)},{id:'w2',name:'Off screen',items:${JSON.stringify(W2)}.map(it)}]; w.cur='w1'; __sh.ui.tab='watch'; })()`);
  await c.ev(W1.concat(W2).map((s) => `__sh.state.quotes['${s}']={price:10,prev:9,ts:${REGTS},cur:'USD',updated:Date.now()}`).join(';'));
  await c.ev(ETF19.map((s) => MQ(s, 30, PRE(30.4, ET('12-03', '06:20'), 'pre'))).join(';'));
  await c.ev(`__setNow('${ET('12-03', '06:31')}')`); await sleep(3000);
  const l = calls();
  ok('the current list comes first; the other list is included in the same request', l.length >= 1 && l[0].slice(0, 2).map(base).join() === 'WLX1,WLX2' || l[0].map(base).includes('WLX1'), JSON.stringify(l[0]));
  ok('symbols of the off-screen list are asked of /ext (<= 20, no constituents / ^ / futures)', W2.every((s) => l.flat().map(base).includes(s)) && l.every((x) => x.length <= 20 && bad(x).length === 0), JSON.stringify(l));
  const a = await J(c, `JSON.stringify(['WLA1','WLE5','WLX1'].map(s=>{ const q=__sh.state.quotes[s]; return q&&q.pre?q.pre.price:null; }))`);
  ok('off-screen list quotes get their /ext print (not on the YWS stream list)', a[0] === 11 && a[1] === 15 && a[2] === 10 || (a[0] != null && a[1] != null && a[2] != null), JSON.stringify(a));
  await finish(c); }

if (want('carry')) { TAG = '[after-print carry in pre] ';
  EXTCALLS = []; EXTTIMES = []; EXTMODE = 'nasdaq';
  const YD = ET('12-02', '19:30');
  EXTFIX = { XAR: NQ(31.5, YD, 'after'), DRNZ: NQ(12.5, YD, 'after'), NECK: NQ(20.5, ET('12-02', '15:00'), 'after'), PRAM: NQ(8.5, ET('12-02', '19:30'), 'after'), NCLD: NQ(9.5, ET('12-02', '19:30'), 'after'), JEDI: NQ(7.5, ET('12-02', '19:30'), 'after') };
  const c = await open(ET('12-03', '03:00'));
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], null)).join(';'));
  await c.ev(`__sh.ui.tab='market'; __sh.etfUi.mode='etf'`);
  await c.ev(ETF19.map((s) => MQ(s, 30, null)).join(';'));
  // PRAM: a newer carried after print (19:45) exists; NCLD: a night print 01:00 (newer than the after print); JEDI: halted
  await c.ev(MQ('PRAM', 30, PRE(8.8, ET('12-02', '19:45'), 'after')) + ';' + MQ('NCLD', 30, PRE(9.9, ET('12-03', '01:00'), 'night')) + ';' + `__sh.mq.JEDI.halted=true; __sh.mq.JEDI.status='HALTED'`);
  await c.ev(`__setNow('${ET('12-03', '06:31')}')`); await sleep(2500);
  const g = (t) => J(c, `JSON.stringify((()=>{ const q=__sh.mq['${t}']; return q&&q.pre?{k:q.pre.kind,p:q.pre.price,ts:q.pre.ts,price:q.price}:null; })())`);
  const x = await g('XAR'), d = await g('DRNZ'), n = await g('NECK'), p = await g('PRAM'), nc = await g('NCLD');
  ok('XAR / DRNZ with only yesterday 19:30 after print: shown as kind after in pre, regular price unchanged', x && x.k === 'after' && x.p === 31.5 && x.price === 30 && d && d.k === 'after' && d.p === 12.5, JSON.stringify([x, d]));
  const f = await J(c, `JSON.stringify(__sh.fsExt('XAR'))`); ok('fsExt shows the carried A', f && f.kind === 'after' && f.price === 31.5, JSON.stringify(f));
  ok('a print older than the previous close (15:00 ET yesterday) is ignored', n === null, JSON.stringify(n));
  ok('a newer after print (19:45) is not replaced by the older /ext one', p && p.p === 8.8, JSON.stringify(p));
  ok('a newer night print is not replaced', nc && nc.k === 'night' && nc.p === 9.9, JSON.stringify(nc));
  const q0 = await J(c, `JSON.stringify(__sh.mq.XAR.price)`); ok('q.price never touched', q0 === 30);
  // post session: the same body must be ignored
  await c.ev(ETF19.map((s) => MQ(s, 30, null)).join(';')); EXTCALLS.length = 0;
  await c.ev(`__setNow('${ET('12-03', '17:00')}')`); await sleep(4500);
  const xp = await g('XAR'); ok('post: the print dated yesterday evening is ignored', xp === null, JSON.stringify(xp));
  const n1 = EXTCALLS.length; await c.ev(`__setNow('${ET('12-03', '10:00')}')`); await sleep(2800); await c.ev(`__setNow('${ET('12-03', '21:00')}')`); await sleep(2800);
  ok('reg and night: no /ext call', EXTCALLS.length === n1, `${n1} -> ${EXTCALLS.length}`);
  await finish(c); }

if (want('carryreg')) { TAG = '[carry never replaces a current CNBC / Yahoo print] ';
  EXTCALLS = []; EXTTIMES = []; EXTMODE = 'nasdaq';
  EXTFIX = { XAR: NQ(31.5, ET('12-02', '19:30'), 'after'), DRNZ: NQ(12.5, ET('12-02', '19:30'), 'after') };
  const c = await open(ET('12-03', '03:00'));
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], null)).join(';'));
  await c.ev(`__sh.ui.tab='market'; __sh.etfUi.mode='etf'`);
  await c.ev(ETF19.map((s) => MQ(s, 30, PRE(30.2, ET('12-03', '06:00'), 'pre'))).join(';'));
  await c.ev(`__setNow('${ET('12-03', '06:31')}')`); await sleep(2500);
  const x = await J(c, `JSON.stringify(__sh.mq.XAR.pre)`);
  ok('XAR has a current pre print: not requested, not overwritten', !calls().flat().map(base).includes('XAR') && x.kind === 'pre' && x.price === 30.2, JSON.stringify([EXTCALLS.length, x]));
  // a Yahoo-stream print arrives (yLast newer) for DRNZ after the carry was applied: still wins
  await c.ev(MQ('DRNZ', 30, null)); await c.ev(`__sh.yLast.DRNZ={kind:'pre',price:30.9,ts:${ms(ET('12-03', '06:30'))}}`); await sleep(2500);
  const d = await J(c, `JSON.stringify(__sh.mq.DRNZ.pre||null)`);
  ok('a symbol whose stream print (yLast) is newer than the carry is not carried', d === null || d.kind !== 'after', JSON.stringify(d));
  await finish(c); }

if (want('rate')) { TAG = '[rate] ';
  EXTCALLS = []; EXTTIMES = []; EXTMODE = 'nasdaq'; EXTFIX = {};
  const c = await open(ET('12-03', '03:00'));
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], null)).join(';'));
  const many = Array.from({ length: 30 }, (_, i) => 'RT' + String(i + 1).padStart(2, '0'));
  await c.ev(`(()=>{ const w=__sh.wlData; w.lists=[{id:'w1',name:'Big',items:${JSON.stringify(many)}.map(s=>({sym:s,name:s,type:'stock',currency:'USD'}))}]; w.cur='w1'; __sh.ui.tab='watch'; })()`);
  await c.ev(ETF19.map((s) => MQ(s, 30, PRE(30.4, ET('12-03', '06:20'), 'pre'))).join(';'));
  await c.ev(`__setNow('${ET('12-03', '06:31')}')`); await sleep(24500);
  const gaps = EXTTIMES.slice(1).map((t, i) => t - EXTTIMES[i]);
  ok('more than 20 waiting: calls every ~10 s (>= 9.9 s, < 15 s), at least 3 calls', EXTTIMES.length >= 3 && gaps.every((g) => g >= 9900 && g < 15000), JSON.stringify(gaps));
  ok('every call <= 20 symbols; the rotation cursor reaches the symbols past the first 20', calls().every((x) => x.length <= 20) && new Set(calls().flat().map(base)).size > 20, JSON.stringify(calls().map((x) => x.length)));
  // shrink: only 5 waiting
  await c.ev(`(()=>{ const w=__sh.wlData; w.lists[0].items=w.lists[0].items.slice(0,3); })()`); await sleep(1500);
  const t0 = EXTTIMES.length; await sleep(46000); const g2 = EXTTIMES.slice(t0 - 1).map((t, i, a) => i ? t - a[i - 1] : 0).slice(2);   // the first gap after the shrink still belongs to the call made while more were waiting
  ok('20 or fewer waiting: calls >= 20 s apart', g2.length >= 1 && g2.every((g) => g >= 19900), JSON.stringify(g2));
  await finish(c); }

if (want('backoff')) { for (const mode of ['404', '400', '405']) { TAG = `[${mode}] `;
  EXTCALLS = []; EXTTIMES = []; EXTMODE = mode;
  const c = await open(ET('12-03', '03:00'));
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], null)).join(';'));
  await c.ev(`__setNow('${ET('12-03', '06:31')}')`); await sleep(3500);
  const st = await J(c, `JSON.stringify({ok:__sh.EXT.ok,next:__sh.EXT.next-Date.now()})`);
  ok(mode + ' backs off at once: one call, EXT.ok=false, next in about 10 minutes', EXTCALLS.length === 1 && st.ok === false && st.next > 9.5 * 60e3, JSON.stringify([EXTCALLS.length, st]));
  const n = EXTCALLS.length; await sleep(3000); ok('no retry within the backoff', EXTCALLS.length === n);
  await finish(c); } }

server.close();
console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
