// ST-SESSION-HOLD regressions: portfolio session price must not jump at session boundaries (carry), on a CNBC refresh that has no extended print,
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

const HOOK = `window.__sh={get state(){return state},fpOnFill,fpExpectedDate,renderAll,preOf,regHoldOf:typeof regHoldOf==='function'?regHoldOf:null,computeAll,sessionLast,usSession,fpFreshPre,fpApplyPair,applyQuotes,accountingRate,yLast,mq,today};window.__portfolio = {`;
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

const PORT = 8471;
const server = await serveHooked(PORT);
const only = (process.env.ONLY || '').split(',').filter(Boolean), want = (n) => !only.length || only.includes(n);

if (want('night-pre')) { TAG = '[night->pre 04:00] ';
  const c = await open(ET('12-03', '03:59', '30'));
  const N = { SOXL: 23, NVDA: 131, SPLT: 6.3, SPL2: 8.4 };
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], PRE(N[s], ET('12-03', '01:00'), 'night'))).join(';'));
  const a = await J(c, SNAP);
  ok('before 04:00 every holding shows its night print (kind night)', SYMS.every((s) => a.P[s].kind === 'night' && a.P[s].last === N[s]), JSON.stringify(a.P));
  await c.ev(`__setNow('${ET('12-03', '04:00', '10')}')`); await sleep(1800);
  const b = await J(c, SNAP);
  ok('at 04:00 all four keep their night price, kind stays night (no snap back to the regular close)', SYMS.every((s) => b.P[s].kind === 'night' && b.P[s].last === N[s]), JSON.stringify(b.P));
  ok('portfolio session value does not move at 04:00', b.sessVal === a.sessVal && b.sessVal !== +SYMS.reduce((x, s) => x + b.P[s].qty * REG[s][0], 0).toFixed(2), `${a.sessVal} -> ${b.sessVal}`);
  await c.ev(SET('SOXL', 22, 20, PRE(23.5, ET('12-03', '04:00', '20'), 'pre')));
  const d = await J(c, SNAP);
  ok('a pre print moves only its own symbol; the other three stay on the carried night price', d.P.SOXL.kind === 'pre' && d.P.SOXL.last === 23.5 && ['NVDA', 'SPLT', 'SPL2'].every((s) => d.P[s].kind === 'night' && d.P[s].last === N[s]), JSON.stringify(d.P));
  // a night print from an older night is not carried
  await c.ev(SET('SPLT', 6, 6, PRE(6.9, ET('12-01', '22:00'), 'night')));
  const e = await J(c, SNAP);
  ok('a night print from an earlier night (before the last regular close) is NOT carried', e.P.SPLT.kind === null && e.P.SPLT.last === 6, JSON.stringify(e.P.SPLT));
  await finish(c); }

if (want('after-night')) { TAG = '[after->night 20:00] ';
  const c = await open(ET('12-02', '19:59', '50'));
  const A = { SOXL: 22.6, NVDA: 130.9, SPLT: 6.2, SPL2: 8.3 };
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], PRE(A[s], ET('12-02', '17:30'), 'after'))).join(';'));
  const a = await J(c, SNAP);
  ok('before 20:00 every holding shows its after print', SYMS.every((s) => a.P[s].kind === 'after' && a.P[s].last === A[s]), JSON.stringify(a.P));
  await c.ev(`__setNow('${ET('12-02', '20:00', '10')}')`); await sleep(1800);
  const b = await J(c, SNAP);
  ok('at 20:00 all keep their after price, kind stays after', SYMS.every((s) => b.P[s].kind === 'after' && b.P[s].last === A[s]) && b.sessVal === a.sessVal, JSON.stringify(b.P));
  await c.ev(SET('SPLT', 6, 6, PRE(6.45, ET('12-02', '20:00', '30'), 'night')));
  const d = await J(c, SNAP);
  ok('a night print moves only its symbol; a symbol with no night print keeps its after price (kind after)', d.P.SPLT.kind === 'night' && d.P.SPLT.last === 6.45 && ['SOXL', 'NVDA', 'SPL2'].every((s) => d.P[s].kind === 'after' && d.P[s].last === A[s]), JSON.stringify(d.P));
  await finish(c); }

if (want('pre-reg')) { TAG = '[pre->reg 09:30] ';
  const c = await open(ET('12-02', '09:29', '50'));
  const P = { SOXL: 22.9, NVDA: 131.5, SPLT: 6.1, SPL2: 8.2 };
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], PRE(P[s], ET('12-02', '09:15'), 'pre'))).join(';'));
  const a = await J(c, SNAP);
  ok('before the open every holding shows its pre print', SYMS.every((s) => a.P[s].kind === 'pre' && a.P[s].last === P[s]), JSON.stringify(a.P));
  await c.ev(`__setNow('${ET('12-02', '09:30', '10')}')`); await sleep(1800);
  const b = await J(c, SNAP);
  ok('after 09:30 with no regular tick yet: sessionLast / Value stay on the pre price (no drop to yesterday)', SYMS.every((s) => b.P[s].last === P[s] && b.P[s].price === REG[s][0]) && b.sessVal === a.sessVal, JSON.stringify(b.P));
  ok('header total (equity) and regular price stay on the locked regular close the whole time', b.eq === a.eq, `${a.eq} -> ${b.eq}`);
  const ext = await c.ev(`!!__sh.preOf(__sh.state.quotes.SOXL)`);
  ok('preOf itself is null in the regular session (watchlist ext line hides as today)', ext === false);
  const hs = await J(c, `(()=>{ const S=__sh.computeAll(); __sh.renderAll(); return JSON.stringify({pre:S.pre||null, tagHidden:document.getElementById('hDayPre').hidden, preHidden:document.getElementById('hPre').hidden}); })()`);
  ok('09:31 with a held pre print and no regular tick: no pre tag in the header (S.pre null, hPre / hDayPre hidden) while the position Value stays on the pre price', hs.pre === null && hs.tagHidden && hs.preHidden && (await J(c, SNAP)).P.SOXL.last === P.SOXL, JSON.stringify(hs));
  await c.ev(`(()=>{ const q=__sh.state.quotes.SOXL; q.price=24; q.ts=${ms(ET('12-02', '09:30', '05'))}; })()`);
  const d = await J(c, SNAP);
  ok('a regular tick stamped >= 09:30 ends the hold: SOXL shows the regular price, others keep the pre print', d.P.SOXL.last === 24 && d.P.SOXL.kind === null && ['NVDA', 'SPLT', 'SPL2'].every((s) => d.P[s].last === P[s]), JSON.stringify(d.P));
  await finish(c); }

if (want('apply-quotes')) { TAG = '[applyQuotes] ';
  const c = await open(ET('12-03', '01:30'));
  const night = PRE(22.8, ET('12-03', '01:00'), 'night');
  await c.ev(SET('SOXL', 22, 20, night));
  await c.ev(`__sh.applyQuotes({quotes:{SOXL:{price:22,prev:20,ts:${ms(ET('12-02', '16:00'))}}}}, ['SOXL'])`);
  let q = await J(c, `JSON.stringify(__sh.state.quotes.SOXL.pre||null)`);
  ok('a payload with no extended quote does not wipe the newer night print', q && q.kind === 'night' && q.price === 22.8, JSON.stringify(q));
  await c.ev(`__sh.applyQuotes({quotes:{SOXL:{price:22,prev:20,ts:${ms(ET('12-02', '16:00'))},pre:{price:22.3,ts:${ms(ET('12-02', '18:00'))},kind:'after',chg:0.3,pct:1.4}}}}, ['SOXL'])`);
  q = await J(c, `JSON.stringify(__sh.state.quotes.SOXL.pre||null)`);
  ok('a payload with only an older POST_MKT_PREV (after) print does not replace the newer night print', q && q.kind === 'night' && q.price === 22.8, JSON.stringify(q));
  ok('the kept print is re-based on the incoming regular last (chg = print - price)', q && Math.abs(q.chg - 0.8) < 1e-6, JSON.stringify(q));
  await c.ev(`__sh.applyQuotes({quotes:{SOXL:{price:22,prev:20,ts:${ms(ET('12-02', '16:00'))},pre:{price:23.1,ts:${ms(ET('12-03', '01:20'))},kind:'night',chg:1.1,pct:5}}}}, ['SOXL'])`);
  q = await J(c, `JSON.stringify(__sh.state.quotes.SOXL.pre||null)`);
  ok('a NEWER incoming print wins (newest by timestamp, not CNBC always)', q && q.price === 23.1, JSON.stringify(q));
  await c.ev(SET('NVDA', 130, 128, PRE(131, ET('12-03', '01:00'), 'night')) + ';__sh.state.quotes.NVDA.halt="Y";__sh.state.quotes.NVDA.hsym="NVDA"');
  ok('a halted symbol returns null (no carry of a halt)', (await c.ev(`__sh.preOf(__sh.state.quotes.NVDA)`)) === null);
  await finish(c); }

if (want('daystale-fp')) { TAG = '[dayStale / fpFreshPre] ';
  const c = await open(ET('12-03', '05:00'));
  await c.ev(SET('SOXL', 22, 20, PRE(22.7, ET('12-03', '04:30'), 'pre')) + ';__sh.state.quotes.SOXL.dayStale=true');
  const r = await J(c, `JSON.stringify(__sh.preOf(__sh.state.quotes.SOXL))`);
  ok('dayStale + a valid current-session pre print: preOf still returns the print', r && r.price === 22.7 && r.kind === 'pre', JSON.stringify(r));
  const sn = await J(c, SNAP); ok('the card shows the print although the daily pair is not locked', sn.P.SOXL.last === 22.7, JSON.stringify(sn.P.SOXL));
  // a pre print 55 minutes old, inside today's pre window, survives the first-paint pair application
  await c.ev(`(()=>{ const q=__sh.state.quotes.SOXL; q.pre={price:22.7,ts:${ms(ET('12-03', '04:05'))},kind:'pre',chg:0.7,pct:3}; __sh.fpApplyPair(q,{price:22,prev:20,date:'2026-12-02',ts:${ms(ET('12-02', '16:00'))}}); })()`);
  const f = await J(c, `JSON.stringify({pre:__sh.state.quotes.SOXL.pre, eff:__sh.preOf(__sh.state.quotes.SOXL), ds:!!__sh.state.quotes.SOXL.dayStale})`);
  ok('fpApplyPair keeps a 55-minute-old pre print that is still inside the pre window', f.eff && f.eff.price === 22.7 && f.pre && f.pre.price === 22.7 && f.ds === false, JSON.stringify(f));
  // saved night print at 03:59 (not stripped) and at 04:00 (carried)
  await c.ev(`__setNow('${ET('12-03', '03:59', '30')}')`);
  await c.ev(`(()=>{ const q=__sh.state.quotes.SPLT||{}; q.price=6;q.prev=6;q.pre={price:6.4,ts:${ms(ET('12-03', '01:00'))},kind:'night',chg:0.4,pct:6}; __sh.state.quotes.SPLT=q; __sh.fpApplyPair(q,{price:6,prev:6,date:'2026-12-02',ts:${ms(ET('12-02', '16:00'))}}); })()`);
  const n1 = await J(c, `JSON.stringify(__sh.preOf(__sh.state.quotes.SPLT))`);
  await c.ev(`__setNow('${ET('12-03', '04:00', '05')}')`);
  const n2 = await J(c, `JSON.stringify(__sh.preOf(__sh.state.quotes.SPLT))`);
  ok('a saved night print is not stripped at 03:59 and is carried (kind night) at 04:00', n1 && n1.kind === 'night' && n2 && n2.kind === 'night' && n2.price === 6.4, JSON.stringify([n1, n2]));
  await finish(c); }

if (want('fx')) { TAG = '[stale FX] ';
  const c0 = await open(ET('12-02', '11:00'), { qmode: 'model', ilsDelay: 1500, settle: 10, fx: { rate: 3.62, ageMs: 3 * 864e5 } });
  const seen = []; for (let i = 0; i < 40; i++) { seen.push(await c0.ev(`document.getElementById('hTotal').textContent`)); await sleep(100); }
  const first = seen.find((x) => /\d/.test(x)), final = seen[seen.length - 1], num = (x) => +String(x).replace(/[^\d.]/g, '');
  const rate = await c0.ev(`__sh.state.fx.rate`);
  ok('the live ILS= stub arrived (rate 3.62 in state)', Math.abs(rate - 3.62) < 1e-9, String(rate));
  const bad = 3.5 / 3.62 * num(final);
  ok('no header total is painted at the BOI 3.50-based value', seen.filter((x) => /\d/.test(x)).every((x) => Math.abs(num(x) - bad) / bad > 0.01), JSON.stringify([...new Set(seen)]));
  ok('the first number painted already equals the final one (stored live 3.62 rate, one value, no flash)', first && Math.abs(num(first) - num(final)) / num(final) < 0.002, `${first} -> ${final}`);
  ok('while the stale rate waits for the live one the ILS total is held as an em dash', seen[0] === '—' || seen.some((x) => x === '—'), JSON.stringify([...new Set(seen)]));
  const eq = await c0.ev(`__sh.accountingRate('USD','ILS',__sh.today(),null,'equity').value`);
  ok('equity rate = the live/stored 3.62, not the dated 3.50', Math.abs(eq - 3.62) < 1e-6, String(eq));
  await finish(c0); }

if (want('poll')) { TAG = '[session-boundary poll] ';
  const c = await open(ET('12-03', '03:59', '40'), { qmode: 'model', settle: 2500 });
  const n0 = QCOUNT; await sleep(2500); const nQuiet = QCOUNT - n0;
  ok('night cadence is quiet (5 min): no quote request in 2.5 s before the boundary', nQuiet === 0, String(nQuiet));
  const n1 = QCOUNT; await c.ev(`__setNow('${ET('12-03', '04:00', '05')}')`); await sleep(3500);
  ok('crossing 04:00 triggers a quote refresh within 3.5 s (not the 5-minute night leftover timer)', QCOUNT > n1, `${n1} -> ${QCOUNT}`);
  const n2 = QCOUNT; await c.ev(`__setNow('${ET('12-03', '09:30', '05')}')`); await sleep(3500);
  ok('crossing 09:30 refreshes promptly too', QCOUNT > n2, `${n2} -> ${QCOUNT}`);
  await finish(c); }

if (want('regular')) { TAG = '[regular, no ext print] ';
  const c = await open(ET('12-02', '11:00'));
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], null)).join(';'));
  const a = await J(c, SNAP);
  ok('no carry artefacts: no kind, no session price, sessionLast = regular price', SYMS.every((s) => a.P[s].kind === null && a.P[s].pre === null && a.P[s].last === REG[s][0]), JSON.stringify(a.P));
  await c.ev(SET('SOXL', 22, 20, PRE(22.9, ET('12-02', '09:10'), 'pre')) + ';__sh.state.quotes.SOXL.ts=' + ms(ET('12-02', '10:30')));
  const b = await J(c, SNAP);
  ok('a regular quote already stamped after the open: an old pre print is not held', b.P.SOXL.kind === null && b.P.SOXL.last === 22, JSON.stringify(b.P.SOXL));
  await c.ev(SET('SOXL', 22, 20, PRE(22.9, ET('12-01', '09:10'), 'pre')) + ';__sh.state.quotes.SOXL.ts=' + ms(ET('12-01', '16:00')));
  const d = await J(c, SNAP);
  ok('a pre print from a previous day is not held', d.P.SOXL.kind === null && d.P.SOXL.last === 22, JSON.stringify(d.P.SOXL));
  await finish(c); }

for (const [name, clock, kind, printIso] of [['04:xx ET pre', ET('12-03', '04:30'), 'pre', ET('12-03', '04:12')], ['21:xx ET night', ET('12-02', '21:15'), 'night', ET('12-02', '20:40')]]) {
  if (!want('fill')) break; TAG = `[lock fill ${name}] `;
  const c = await open(clock);
  const PR = { SOXL: 23.1, NVDA: 131.2, SPLT: 6.3, SPL2: 8.4 };
  await c.ev(SYMS.map((s) => SET(s, REG[s][0], REG[s][1], PRE(PR[s], printIso, kind))).join(';'));
  const a = await J(c, SNAP);
  ok('saved print + held daily pair: session Value is on the print before the fill', SYMS.every((s) => a.P[s].kind === kind && a.P[s].last === PR[s]), JSON.stringify(a.P));
  // CNBC lock fill replies with the same-session pair and NO extended quote (the reply lags)
  await c.ev(`(()=>{ const E=__sh.fpExpectedDate(), out={}; ${JSON.stringify(SYMS)}.forEach(s=>{ out[s]={price:${JSON.stringify(REG)}[s][0],prev:${JSON.stringify(REG)}[s][1],date:E,ts:${REGTS},cur:'USD'}; }); __sh.fpOnFill(out, ${JSON.stringify(SYMS)}); })()`);
  const b = await J(c, SNAP);
  ok('after the lock fill preOf still returns every print (kind kept)', SYMS.every((s) => b.P[s].kind === kind && b.P[s].last === PR[s]), JSON.stringify(b.P));
  ok('the session total does not move at the lock fill', b.sessVal === a.sessVal, `${a.sessVal} -> ${b.sessVal}`);
  await finish(c);
}

server.close();
console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
