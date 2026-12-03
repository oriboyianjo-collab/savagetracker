// ST-TAX-KNOWN-PREFIX regressions: a current-year sale that waits for its BOI rate no longer blanks the whole tax card; known-prefix figures stay, hypotheticals keep waiting, one note under the title (EN / HE).
// Frozen clock Thu 2026-12-03 08:00 ET, 360px headless Chrome; synthetic txs and a synthetic BOI table only (no tax-data.json edit, no network).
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

const HOOK = `window.__sh={setTab,get state(){return state},taxModel,boiRate,renderTaxBox,setTaxD:(v)=>{TAXD=v},get TAXD(){return TAXD},I18n,$,get EXT(){return EXT},preOf,regHoldOf:typeof regHoldOf==='function'?regHoldOf:null,computeAll,sessionLast,usSession,fpFreshPre,fpApplyPair,applyQuotes,accountingRate,yLast,mq,today};window.__portfolio = {`;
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



const PORT = +(process.env.PORT || 8474);
const server = await serveHooked(PORT);
const FXROWS = []; for (const d of weekdays('2026-01-01', '2026-12-02')) FXROWS.push([d, 3.4]);
const TAXD0 = { fx: FXROWS, fxLast: '2026-12-02' };
const TX = (extra) => [
  { id: 'd0', ts: 1, type: 'deposit', date: '2026-01-02', currency: 'USD', amount: 5000, note: 's' },
  { id: 'b1', ts: 2, type: 'buy', date: '2026-02-03', symbol: 'SYN', currency: 'USD', qty: 100, price: 10, fee: 0, note: 's' },
  { id: 's1', ts: 3, type: 'sell', date: '2026-11-20', symbol: 'SYN', currency: 'USD', qty: 40, price: 15, fee: 0, note: 's' },
  { id: 'b2', ts: 4, type: 'buy', date: '2026-03-03', symbol: 'SYT', currency: 'USD', qty: 50, price: 20, fee: 0, note: 's' },
  { id: 's2', ts: 5, type: 'sell', date: '2026-11-25', symbol: 'SYT', currency: 'USD', qty: 50, price: 12, fee: 0, note: 's loss' },
  { id: 'p1', ts: 6, type: 'tax', taxKind: 'cgt', date: '2026-11-26', currency: 'ILS', amount: 100, note: 's' },
  ...(extra || [])];
const SALE_TODAY = { id: 's3', ts: 7, type: 'sell', date: '2026-12-03', symbol: 'SYN', currency: 'USD', qty: 10, price: 14, fee: 0, note: 's today' };
const fields = (TM) => ({ shieldNow: TM.shieldNow, refundableNow: TM.refundableNow, refundEstNow: TM.refundEstNow, due: TM.cur.due, used: TM.cur.used, outstanding: TM.outstandingKnown, lossShield: TM.cur.lossShield, gainTax: TM.cur.gainTax, shieldEnd: TM.cur.shieldEnd, paid: TM.cur.paid, refund: TM.cur.refund });
const SETD = `__sh.setTaxD(Object.assign({cpi:new Map(),cpiLast:'2026-10',cpiPts:100,cpiBase:100},${JSON.stringify(TAXD0)}));`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

TAG = '[tax known prefix] ';
{ const c = await open(ET('12-03', '08:00'));
  await c.ev(`__sh.setTaxD(Object.assign({cpi:new Map(),cpiLast:'2026-10',cpiPts:100,cpiBase:100},${JSON.stringify(TAXD0)}))`);
  const run = (txs) => J(c, `JSON.stringify((()=>{ const TM=__sh.taxModel(${JSON.stringify(txs)}); const f=(x)=>x; return {sh:TM.shieldNow,rn:TM.refundableNow,re:TM.refundEstNow,hy:TM.hypOk,cur:{due:TM.cur.due,used:TM.cur.used,lossShield:TM.cur.lossShield,gainTax:TM.cur.gainTax,shieldEnd:TM.cur.shieldEnd,paid:TM.cur.paid,refund:TM.cur.refund,complete:TM.cur.complete,pend:TM.cur.pendDate,known:TM.cur.knownDate,wiped:TM.cur.wiped},os:TM.outstandingKnown,out:TM.outstanding,dueAll:TM.dueAll,sales:Object.fromEntries(Object.values(TM.sales).map(s=>[s.id,{c:s.complete,pend:!!s.pend,before:s.before,used:s.used,due:s.due,added:s.added,after:s.after}]))}; })())`);
  const base = await run(TX()), withS = await run(TX([SALE_TODAY]));
  ok('boiRate(2026-12-03) still null; 2.12 is the print; weekend carry unchanged', await c.ev(`__sh.boiRate('2026-12-03')===null && __sh.boiRate('2026-12-02')===3.4 && __sh.boiRate('2026-11-28')===3.4`));
  ok('baseline (no 3.12 sale) is complete with real numbers', base.cur.complete === true && base.sh > 0 && base.cur.due >= 0, JSON.stringify(base.cur));
  ok('with the 3.12 sale: year incomplete, pending date 2026-12-03, last known sale 2026-11-25', withS.cur.complete === false && withS.cur.pend === '2026-12-03' && withS.cur.known === '2026-11-25' && withS.cur.wiped === false, JSON.stringify(withS.cur));
  ok('shieldNow, due, used, lossShield, gainTax, shieldEnd, refundEstNow, outstanding equal the run without the 3.12 sale', withS.sh === base.sh && withS.re === base.re && withS.rn === base.rn && withS.os === base.os && ['due', 'used', 'lossShield', 'gainTax', 'shieldEnd'].every((k) => withS.cur[k] === base.cur[k]), JSON.stringify([withS, base]));
  ok('shield is positive (a loss sale exists) so the check is not 0 === 0', withS.sh > 0 && withS.cur.lossShield > 0 && withS.cur.gainTax > 0);
  ok('paid still shows (its cash row has a rate)', withS.cur.paid === 100 && withS.cur.refund === 0, JSON.stringify([withS.cur.paid, withS.cur.refund]));
  ok('sales before the unknown one keep their fields; the unknown one is nulled', withS.sales.s1.before != null && withS.sales.s2.after != null && withS.sales.s3.pend === true && withS.sales.s3.after === null && withS.sales.s3.due === null, JSON.stringify(withS.sales));
  ok('strict model totals (dueAll / outstanding used by the net-profit lines) stay unknown while the year is incomplete; hypOk false', withS.out === null && withS.dueAll === null && withS.hy === false, JSON.stringify([withS.out, withS.dueAll, withS.hy]));
  // portfolio-level hypotheticals and rows stay null
  await c.ev(`(()=>{ const S=__sh.state; S.txs=${JSON.stringify(TX([SALE_TODAY]))}; S.quotes.SYN={price:16,prev:15,ts:${REGTS},cur:'USD',updated:Date.now()}; })()`);
  const h = await J(c, `JSON.stringify((()=>{ const S=__sh.computeAll(); const p=S.positions.find(x=>x.sym==='SYN'); return {hypoTax:S.hypoTax,hypoRefund:S.hypoRefund,hypoShieldUse:S.hypoShieldUse,row:p?{taxILS:p.taxILS,taxNow:p.taxNow,refundP:p.refundP,hypKnown:p.hypKnown}:null,shield:S.TM.shieldNow}; })())`);
  ok('hypoTax, hypoRefund, and the position taxILS / taxNow / refundP stay null', h.hypoTax === null && h.hypoRefund === null && h.row && h.row.taxILS === null && h.row.taxNow === null && h.row.refundP === null && h.row.hypKnown === false && h.shield === withS.sh, JSON.stringify(h));
  // card rendering
  for (const lang of ['en', 'he']) {
    await c.ev(`__sh.I18n.select('${lang}')`);
    const html = await c.ev(`(()=>{ ${SETD} __sh.state.txs=${JSON.stringify(TX([SALE_TODAY]))}; __sh.renderTaxBox(__sh.computeAll()); return document.getElementById('taxBox').innerHTML; })()`);
    const t = await c.ev(`document.getElementById('taxBox').innerText`);
    const lng = await c.ev(`__sh.I18n.language`);
    const note = lang === 'en' ? 'Figures through 25.11. A sale on 3.12 waits for the 3.12 BOI rate' : 'המספרים עד';
    ok(`[${lang}] note present once, class muted currency-note, before the kv grid`, (html.match(/currency-note/g) || []).length === 1 && html.indexOf('currency-note') < html.indexOf('class="kv"') && html.indexOf('</h3>') < html.indexOf('currency-note'), String(lng));
    ok(`[${lang}] note text and dates (language=${lng})`, lng === lang && t.includes(lang === 'en' ? 'Figures through' : 'המספרים עד') && /3\.12/.test(t) && !/03\.12|\b0\d\.\d/.test(t.split('\n').find((l) => /3\.12/.test(l)) || ''), t.split('\n').slice(0, 3).join(' | '));
    if (process.env.SHOT) { await c.ev(`__sh.setTab('perf')`); await sleep(500); await c.ev(`(()=>{ ${SETD} __sh.state.txs=${JSON.stringify(TX([SALE_TODAY]))}; __sh.state.quotes.SYN={price:16,prev:15,ts:${REGTS},cur:'USD',updated:Date.now()}; __sh.renderTaxBox(__sh.computeAll()); document.getElementById('taxBox').scrollIntoView(); })()`); await sleep(400);
      const r = await J(c, `JSON.stringify((()=>{ const b=document.getElementById('taxBox').getBoundingClientRect(); return {x:b.x,y:b.y+scrollY,width:b.width,height:b.height}; })())`);
      const shot = await c.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 } }); fs.writeFileSync(OUT + '/tax-' + lang + '.png', Buffer.from(shot.data, 'base64')); }
    const pend = (t.match(lang === 'en' ? /Awaiting reference/g : /ממתין לשער יציג/g) || []).length;
    ok(`[${lang}] exactly the three hypothetical rows still wait`, pend === 3, String(pend));
  }
  // official rate arrives
  await c.ev(`__sh.setTaxD(Object.assign({cpi:new Map(),cpiLast:'2026-10',cpiPts:100,cpiBase:100},{fx:${JSON.stringify(FXROWS.concat([['2026-12-03', 3.5]]))},fxLast:'2026-12-03'}))`);
  const done = await run(TX([SALE_TODAY]));
  ok('after a 2026-12-03 BOI observation: year complete, no pending date', done.cur.complete === true && done.cur.pend === null && done.hy === true, JSON.stringify(done.cur));
  ok('totals now include the 3.12 sale', done.cur.gainTax !== base.cur.gainTax || done.cur.used !== base.cur.used, JSON.stringify([done.cur, base.cur]));
  const hh = await J(c, `JSON.stringify((()=>{ const S=__sh.computeAll(); const p=S.positions.find(x=>x.sym==='SYN'); return {hypoTax:S.hypoTax, hypKnown:p&&p.hypKnown}; })())`);
  ok('hypotheticals can become known (hypKnown true, hypoTax numeric)', hh.hypKnown === true && typeof hh.hypoTax === 'number', JSON.stringify(hh));
  await c.ev(`__sh.I18n.select('en')`);
  const html2 = await c.ev(`(()=>{ __sh.renderTaxBox(__sh.computeAll()); return document.getElementById('taxBox').innerHTML; })()`);
  ok('no note when the year is complete', !/currency-note/.test(html2));
  // the note for a sale that is not today
  await c.ev(`__sh.setTaxD(Object.assign({cpi:new Map(),cpiLast:'2026-10',cpiPts:100,cpiBase:100},${JSON.stringify(TAXD0)}))`);
  // past year with a missing rate stays blanked; current year unaffected
  const old = await J(c, `JSON.stringify((()=>{ const TM=__sh.taxModel(${JSON.stringify(TX().concat([
    { id: 'ob', ts: 0, type: 'buy', date: '2025-05-05', symbol: 'OLD', currency: 'USD', qty: 10, price: 5, fee: 0, note: 's' },
    { id: 'os', ts: 0.5, type: 'sell', date: '2025-11-05', symbol: 'OLD', currency: 'USD', qty: 10, price: 9, fee: 0, note: 's' }]))}); const y=TM.Y['2025']; return {y25:{wiped:y.wiped,gainTax:y.gainTax,shieldEnd:y.shieldEnd,complete:y.complete}, cur:TM.shieldNow, curPend:TM.cur.pendDate}; })())`);
  ok('a PAST year that is incomplete is still blanked (not part of this change); the current year is not affected', old.y25.complete === false && old.y25.wiped === true && old.y25.gainTax === null && old.cur > 0, JSON.stringify(old));
  // a later known sale (bank estimate) after the first unknown one must not leak into the known-prefix totals
  const LATER_EST = { id: 's4', ts: 8, type: 'sell', date: '2026-12-03', symbol: 'SYN', currency: 'USD', qty: 5, price: 18, fee: 0, cgtEst: 50, note: 's bank est after missing' };
  const afterKnown = await run(TX([SALE_TODAY, LATER_EST]));
  ok('a later known sale after the first unknown one does not leak into known totals; shield stays at the first unknown sale', afterKnown.sh === withS.sh && afterKnown.os === withS.os && afterKnown.re === withS.re && ['due', 'used', 'lossShield', 'gainTax', 'shieldEnd'].every((k) => afterKnown.cur[k] === withS.cur[k]) && afterKnown.sales.s4.pend === true && afterKnown.sales.s4.after === null && afterKnown.sales.s4.due === null, JSON.stringify([afterKnown.cur, afterKnown.sales.s4, withS.cur]));
  await finish(c); }

server.close();
console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
