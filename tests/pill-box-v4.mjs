// ST-PILL-BOX v4: alignment fix on top of v3. Same 90px (88 at <=340) daily % pill, ext/pre
// line and price-under-pill, same typography as v3 - the only behavior change is ALIGNMENT:
// .pc-d gets align-items:flex-end (overrides compact-session-price-layout's center), the
// ext/pre line stays shrink-to-content flex-end, and the Watchlist .pc-p wrapper + price
// shrink to content and hug the end. In LTR the RIGHT edges of pill/ext/price line up
// (hangPastPill 0, price endDelta 0); in RTL the LEFT edges line up. Nothing hangs past the
// 90px pill toward the screen edge. Markets keeps its price in the Price column.
// CSS-only change: contents of style#pill-box-restore (tag and position unchanged).
// Offline and deterministic: the app is served from this repo, every external endpoint is
// stubbed (CNBC quotes/bars -> synthetic fixtures, frankfurter FX flat 3.5) or blocked
// (Yahoo stream). All quotes and percents are synthetic - never real portfolio data.
//
// Same fixture model and serve-byte scaffolding as tests/pill-box-v3.mjs / pre-size-v2.mjs
// (preOf kind gate bypassed, ext-sess forced on the SERVED bytes only; the repo file is
// untouched, the CSS cascade under test is byte-identical to the branch). Oracle values are
// the brief's expected computed numbers, cross-checked against the approved pack's
// measures-v4-summary.json.

import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.env.SHOT_DIR || '/tmp/pill-box-shots';
const LWC = process.env.LWC_FILE || '/tmp/work/vendor/lwc.js';
const FONTS = '/tmp/work/fonts';
fs.mkdirSync(OUT, { recursive: true });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ttf': 'font/ttf' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- synthetic market fixtures ----------------
// last/prev are the regular-session pair (pill + price); EXT holds the extended-hours line.
// INFH's -1234.56% is physically impossible (would need a negative price), so its ext price
// is floored at 0.01 and the percent is carried on the pct field, exactly the stress case
// the layout must survive.
const MODEL = {
  NBIL: { last: 50, prev: 49, k: 1.010, name: 'Natural Beverage', cap: '2.1B' },
  INFH: { last: 12, prev: 11.76, k: 1.011, name: 'Inflection Synth', cap: '0.8B' },
  MUU:  { last: 80, prev: 78.4, k: 1.005, name: 'MU Financial Synth', cap: '110B' },
  OKLL: { last: 20, prev: 20.6, k: 1.010, name: 'Oklo Synth', cap: '3.4B' },
  CRWG: { last: 10, prev: 9.8, k: 1.012, name: 'CrowdGen Synth', cap: '1.1B' },
  IONQ: { last: 40, prev: 40.8, k: 1.008, name: 'IonQ Synth', cap: '9.9B' },
  RKLB: { last: 25, prev: 24.5, k: 1.009, name: 'Rocket Synth', cap: '6.2B' },
  SMCI: { last: 5, prev: 4.9, k: 1.007, name: 'Super Micro Synth', cap: '2.9B' },
  SOXL: { last: 22, prev: 20, k: 1.020, name: 'Direxion Daily Semiconductor Bull 3X', cap: '12.34B' },
  NVDA: { last: 130, prev: 128, k: 1.005, name: 'NVIDIA Corp', cap: '3.2T' },   // control: no ext line
  'ILS=': { last: 3.5, prev: 3.5, k: 1, name: 'USD/ILS', cap: '-' },
};
const EXT = {
  NBIL: ['night', -10.03], INFH: ['night', -1234.56], MUU: ['pre', 1234.56],
  OKLL: ['after', -99.99], CRWG: ['night', 123.45], IONQ: ['night', 15.61],
  RKLB: ['after', 123.45], SMCI: ['night', 1234.56], SOXL: ['night', -8.69],
};
const WATCH_ORDER = ['NBIL', 'INFH', 'MUU', 'OKLL', 'CRWG', 'IONQ', 'RKLB', 'SMCI', 'SOXL', 'NVDA'];
const ETF_ROWS = [['NBIL', 'Natural Beverage', 14.2], ['INFH', 'Inflection Synth', 12.8], ['MUU', 'MU Financial Synth', 11.5], ['OKLL', 'Oklo Synth', 10.4], ['CRWG', 'CrowdGen Synth', 9.6], ['IONQ', 'IonQ Synth', 8.8], ['RKLB', 'Rocket Synth', 8.2], ['SMCI', 'Super Micro Synth', 7.9], ['SOXL', 'Direxion Semis 3X', 6.5]];
const extPrice = (s) => { const m = MODEL[s], [kind, pct] = EXT[s]; return pct <= -100 ? 0.01 : +(m.last * (1 + pct / 100)).toFixed(4); };
const gen = { last: 100, prev: 100, k: 1, name: 'Synthetic', cap: '1.0B' };

function lastNySession() {   // last COMPLETED NY session (same helper as the pos-card harness)
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  const x = new Date(`${p.year}-${p.month}-${p.day}T12:00:00Z`), wd = () => x.getUTCDay() !== 0 && x.getUTCDay() !== 6, mins = (+p.hour % 24) * 60 + (+p.minute);
  if (wd() && mins < 16 * 60) x.setUTCDate(x.getUTCDate() - 1);
  while (!wd()) x.setUTCDate(x.getUTCDate() - 1);
  return x.toISOString().slice(0, 10);
}
const LAST_D = lastNySession();
function seedDate() {   // date that passes the app's same-session gates (fpExpectedDate/usExpectedBar) at runtime
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  const wd = new Date(`${p.year}-${p.month}-${p.day}T12:00:00Z`).getUTCDay(), mins = (+p.hour % 24) * 60 + (+p.minute);
  if (wd !== 0 && wd !== 6 && mins >= 9 * 60 + 30 && mins < 16 * 60) return `${p.year}-${p.month}-${p.day}`;   // regular session: today
  return LAST_D;   // pre/after/night: the last completed session (early-close days not modelled)
}
const SEED_D = seedDate();

function* weekdays(from, to) { const d = new Date(from + 'T12:00:00Z'), e = new Date(to + 'T12:00:00Z'); while (d <= e) { if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) yield d.toISOString().slice(0, 10); d.setUTCDate(d.getUTCDate() + 1); } }
function dailyClose(sym, d) {
  const m = MODEL[sym] || gen;
  let c;
  if (d >= LAST_D) c = m.last;
  else {
    let n = 0; for (const w of weekdays(d, LAST_D)) { if (w > d && w <= LAST_D) n++; }
    c = n <= 1 ? m.prev : Math.min(m.prev * Math.pow(m.k, n - 1), 9000);
  }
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
  const arr = [];
  for (const s of syms) {
    const u = s.toUpperCase();
    if (EXT[u]) continue;   // fixture symbols stay on their seeded quotes (production keeps the last good quote for a missing symbol)
    const m = MODEL[u] || gen, chg = m.last - m.prev;
    arr.push({ code: '0', symbol: s, name: m.name, last: String(m.last.toFixed(2)), change: (chg >= 0 ? '+' : '') + chg.toFixed(2), previous_day_closing: String(m.prev.toFixed(2)), currencyCode: 'USD', curmktstatus: 'REGULAR', realTime: 'true', last_time: LAST_D + 'T15:00:00.000Z', mktcapView: m.cap, type: 'STOCK' });
  }
  return JSON.stringify({ FormattedQuoteResult: { FormattedQuote: arr } });
}

// ---------------- local server + chrome ----------------
// Two surgical patches applied to the SERVED copy of index.html only (see header).
const SERVE_PATCHES = [
  ["function preOf(q, now){ if(!q || !q.pre",
   "function preOf(q, now){ if(q && q.pre && q.pre.price>0) return Object.assign({kind:q.pre.kind||'pre'}, q.pre); /* HARNESS: kind gate bypassed */ if(!q || !q.pre"],
  ["function extSessMark(){ const on = !!extAny();",
   "function extSessMark(){ const on = true; /* HARNESS: ext-sess forced */ const off = !!extAny();"],
];
function patchedIndex(dir) {
  let src = fs.readFileSync(dir + '/index.html', 'utf8');
  for (const [from, to] of SERVE_PATCHES) {
    if (src.split(from).length - 1 !== 1) throw new Error('serve patch anchor not unique/found: ' + from.slice(0, 60));
    src = src.replace(from, to);
  }
  return src;
}
function serve(dir, port) {
  return new Promise((res) => {
    const s = http.createServer((req, resp) => {
      let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/' || p === '') p = '/index.html';
      if (p === '/index.html') { const b = Buffer.from(patchedIndex(dir), 'utf8');
        resp.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-store' }); resp.end(b); return; }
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
  const ch = spawn(process.env.CHROME || 'google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/pillbox-prof-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, '--window-size=420,900', '--user-agent=Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36', 'about:blank'], { stdio: 'ignore' });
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

// ---------------- seeds ----------------
const mqEntry = (s) => {
  const m = MODEL[s], e = EXT[s], N = Date.now();
  const q = { price: m.last, prev: m.prev, pdc: m.prev, date: SEED_D, ts: N, cur: 'USD', name: m.name };
  if (e) { const pp = extPrice(s); q.pre = { price: pp, chg: +(pp - m.last).toFixed(4), pct: e[1], ts: N, kind: e[0] }; }
  return q;
};
const SEED = (lang) => `
try{ window.WebSocket = class { constructor(){ this.readyState=3; const s=this; setTimeout(()=>{ try{ s.onerror && s.onerror(new Event('error')); s.onclose && s.onclose(new CloseEvent('close')); }catch(e){} },0); } send(){} close(){} addEventListener(){} removeEventListener(){} }; }catch(e){}
localStorage.clear();
localStorage.setItem('portfolioTracker.theme','dark');
${lang === 'en' ? "localStorage.setItem('portfolioTracker.language.v1','en');" : ''}
localStorage.setItem('portfolioTracker.ports.v1', JSON.stringify({version:1,activeId:'p-main',alertId:'p-main',books:[{id:'p-main',name:'Synthetic',hiddenClosed:[],removedSymbols:[],importMap:{},txs:[
 {id:'t0',ts:1,type:'deposit',date:'2026-10-01',currency:'USD',amount:60000,note:'synthetic'},
 {id:'t1',ts:2,type:'buy',date:'2026-11-02',symbol:'SOXL',currency:'USD',qty:100,price:18,fee:0,note:'synthetic'},
 {id:'t2',ts:3,type:'buy',date:'2026-11-03',symbol:'OKLL',currency:'USD',qty:50,price:10,fee:0,note:'synthetic'},
 {id:'t3',ts:4,type:'buy',date:'2026-11-04',symbol:'MUU',currency:'USD',qty:10,price:70,fee:0,note:'synthetic'}
]}]}));
localStorage.setItem('portfolioTracker.v2', JSON.stringify({version:2,txs:[],assets:{
 SOXL:{name:${JSON.stringify(MODEL.SOXL.name)},type:'stock',currency:'USD'},
 OKLL:{name:${JSON.stringify(MODEL.OKLL.name)},type:'stock',currency:'USD'},
 MUU:{name:${JSON.stringify(MODEL.MUU.name)},type:'stock',currency:'USD'}},
 quotes:{SOXL:${JSON.stringify(mqEntry('SOXL'))},OKLL:${JSON.stringify(mqEntry('OKLL'))},MUU:${JSON.stringify(mqEntry('MUU'))}},
 manual:{},fx:{rate:3.5,prev:3.5,updated:null,source:null},settings:null,lastRefresh:null,refreshErrors:0,hiddenClosed:[],removedSymbols:[],importMap:{}}));
localStorage.setItem('portfolioTracker.watch.v1', JSON.stringify({lists:[{id:'w1',name:'Synth',items:[
 ${WATCH_ORDER.map((s) => `{sym:'${s}',name:${JSON.stringify(MODEL[s].name)},type:'stock',currency:'USD'}`).join(',\n ')}
]}],cur:'w1'}));
localStorage.setItem('portfolioTracker.mq.v1', JSON.stringify({v:1, saved:${Date.now()}, q:{
 ${Object.keys(MODEL).filter((s) => s !== 'ILS=').map((s) => `${JSON.stringify(s)}:${JSON.stringify(mqEntry(s))}`).join(',\n ')}}}));
localStorage.setItem('portfolioTracker.etfUi.v1', JSON.stringify({mode:'etf',sub:'glob',sel:'XLI',view:'list'}));
localStorage.setItem('portfolioTracker.etfHold.v1', JSON.stringify({XLI:{v:3,at:${Date.now()},name:'Synthetic Select Sector',asOf:'${SEED_D}',kind:'sector',src:'synthetic',rows:${JSON.stringify(ETF_ROWS)}}}));
1;`;

// sanity that the served-byte patches took effect in the live page (ext-sess on, ext lines visible)
const POST_LOAD = `document.documentElement.classList.contains('ext-sess') || (document.documentElement.classList.add('ext-sess'), true);`;

const FONT_CSS = `(async()=>{ try{ if(!${fs.existsSync(FONTS + '/roboto-400.ttf')}) return 0;
const st=document.createElement('style');
st.textContent='@font-face{font-family:AndroidSys;src:url(/fonts/roboto-400.ttf);font-weight:400}'
 +'@font-face{font-family:AndroidSys;src:url(/fonts/roboto-600.ttf);font-weight:600}'
 +'body{font-family:AndroidSys,"Rubik","Heebo",Arial,sans-serif}';
document.head.appendChild(st);
try{ await document.fonts.load('600 12px AndroidSys'); await document.fonts.load('400 12px AndroidSys'); }catch(e){ return -1 } return 1 }catch(e){ return -1 } })()`;

let failed = 0; const notes = [];
const ok = (name, cond, detail = '') => { const tag = name + (cond ? '' : ' :: ' + detail); if (!cond) { failed++; console.log('FAIL', tag); } else console.log('PASS', name); };

// measures one element's box + computed typography. Returns plain data.
const MEASURE = `(function(el){
  if(!el) return null;
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect(), d = el.closest('.pc-d'), dr = d ? d.getBoundingClientRect() : null;
  const row = el.closest('.wr') || el.closest('.pcard'), rr = row ? row.getBoundingClientRect() : null;
  return { text: el.textContent.trim(), w: r.width, h: r.height, fs: cs.fontSize, fw: cs.fontWeight, lh: cs.lineHeight,
    pad: cs.padding, ls: cs.letterSpacing, radius: cs.borderRadius,
    ai: cs.alignSelf, ta: cs.textAlign,
    pAi: el.parentElement ? getComputedStyle(el.parentElement).alignItems : null,
    sw: el.scrollWidth, cw: el.clientWidth, colW: dr ? dr.width : null,
    left: r.left, right: r.right, dLeft: dr ? dr.left : null, dRight: dr ? dr.right : null, rowL: rr ? rr.left : null, rowR: rr ? rr.right : null, vw: innerWidth };
})`;
const MEASURE_EXT = `(function(el){
  if(!el) return null;
  const b = getComputedStyle(el,'::before');
  const m = (${MEASURE})(el);
  m.badgeFs = b.fontSize; m.badgePad = b.padding; m.badgeContent = b.content;
  return m;
})`;

// brief oracle: expected computed values per viewport
const PILL_EXP = {
  '412': { fs: '14.08px', fw: '800', lh: '16.896px', pad: '2px', ls: '-0.2px', h: 20.89, w: 90, radius: '6px', colCompact: 112, colWatch: 124, kd: '112px' },
  '360': { fs: '13.024px', fw: '800', lh: '15.6288px', pad: '2px 0px', ls: '-0.45px', h: 19.63, w: 90, radius: '6px', colCompact: 112, colWatch: 124, kd: '112px' },
  '340': { fs: '11.792px', fw: '800', lh: '14.1504px', pad: '2px 0px', ls: '-0.45px', h: 18.16, w: 88, radius: '6px', colCompact: 110, colWatch: 122, kd: '110px' },
};
// v4: the daily column itself must be align-items:flex-end (overriding
// compact-session-price-layout's center) - measured off the pill's parent (.pc-d).
function checkColumnAi(tag, label, pill) {
  ok(`${tag}: ${label} .pc-d column is align-items:flex-end (not center)`, pill && pill.pAi === 'flex-end', pill && `align-items=${pill.pAi}`);
}

const PRICE_EXP = { '412': { fs: '11.968px', h: 14.36 }, '360': { fs: '11.968px', h: 14.36 }, '340': { fs: '9.68px', h: 11.63 } };
const EXT_EXP = { fs: '12.8px', fw: '600', lh: '16.64px', h: 16.84, badgeFs: '11.2px', badgePad: '0px 4px' };
const near = (a, b, tol = 0.25) => a != null && Math.abs(a - b) <= tol;

function checkPill(tag, label, m, exp) {
  ok(`${tag}: ${label} pill box is ${exp.w}px`, m && near(m.w, exp.w, 0.3), m && `w=${m.w}`);
  ok(`${tag}: ${label} pill typography ${exp.fs} / 800 / pad ${exp.pad} / ls ${exp.ls}`, m && m.fs === exp.fs && m.fw === exp.fw && m.pad === exp.pad && m.ls === exp.ls, m && `${m.fs} w${m.fw} pad ${m.pad} ls ${m.ls}`);
  ok(`${tag}: ${label} pill height ${exp.h}px (lh ${exp.lh})`, m && near(m.h, exp.h) && m.lh === exp.lh, m && `h=${m.h} lh=${m.lh}`);
  ok(`${tag}: ${label} pill radius matches compact (6px)`, m && m.radius === exp.radius, m && m.radius);
}
function checkExt(tag, label, m, colW) {
  ok(`${tag}: ${label} ext percent is .80rem/600 lh 1.3 (computed 12.8px/16.64)`, m && m.fs === EXT_EXP.fs && m.fw === EXT_EXP.fw && m.lh === EXT_EXP.lh, m && `${m.fs} w${m.fw} lh ${m.lh}`);
  ok(`${tag}: ${label} ext height 16.84px`, m && near(m.h, EXT_EXP.h), m && `h=${m.h}`);
  ok(`${tag}: ${label} badge is .70rem padding 0 4px (computed 11.2px)`, m && m.badgeFs === EXT_EXP.badgeFs && m.badgePad === EXT_EXP.badgePad, m && `${m.badgeFs} pad ${m.badgePad}`);
  ok(`${tag}: ${label} ext line shrinks to content (not width:100%)`, m && m.w < colW - 5, m && `w=${m.w && m.w.toFixed(1)} vs col ${colW}`);
  ok(`${tag}: ${label} ext line does not overflow its own box`, m && m.sw <= m.cw + 1, m && `scroll ${m.sw} > client ${m.cw}`);
  ok(`${tag}: ${label} ext line fits inside the pill column`, m && m.dLeft != null && m.left >= m.dLeft - 1 && m.right <= m.dRight + 1, m && `xl ${m.left?.toFixed(1)}..${m.right?.toFixed(1)} vs pc-d ${m.dLeft?.toFixed(1)}..${m.dRight?.toFixed(1)}`);
  ok(`${tag}: ${label} ext line fits inside the row and the viewport`, m && m.rowL != null && m.left >= m.rowL - 1 && m.right <= m.rowR + 1 && m.right <= m.vw + 1, m && `xl ${m.left?.toFixed(1)}..${m.right?.toFixed(1)} vs row ${m.rowL?.toFixed(1)}..${m.rowR?.toFixed(1)} vw ${m && m.vw}`);
}
// v4 oracle: pill / ext / price hug the END edge of the daily column as one straight line
// (LTR: right edges equal; RTL: left edges equal). Nothing hangs past the pill toward the
// screen edge, and every line is shrink-to-content flex-end.
function checkAlign(tag, label, item, itemName, pill, dir, colW) {
  if (!item || !pill) { ok(`${tag}: ${label} ${itemName} measurable for alignment`, false, 'missing element'); return; }
  const TOL = 0.6;
  const edge = dir === 'ltr' ? 'right' : 'left';
  const iE = item[edge], pE = pill[edge];
  const endDelta = +(iE - pE).toFixed(2);
  const hang = dir === 'ltr' ? Math.max(0, +(iE - pE).toFixed(2)) : Math.max(0, +(pE - iE).toFixed(2));
  ok(`${tag}: ${label} ${itemName} ${edge} edge lines up with the pill (${dir === 'ltr' ? 'endDelta' : 'startDelta'} 0)`,
    Math.abs(endDelta) <= TOL, `${itemName}.${edge}=${iE && iE.toFixed(2)} pill.${edge}=${pE && pE.toFixed(2)} delta=${endDelta}`);
  ok(`${tag}: ${label} ${itemName} does not hang past the pill toward the screen edge (hangPastPill 0)`,
    hang <= TOL, `hang=${hang}px`);
  ok(`${tag}: ${label} ${itemName} is shrink-to-content flex-end (not width:100% centered)`,
    item.ai === 'flex-end' && item.w < colW - 5, `align-self=${item.ai} w=${item.w && item.w.toFixed(1)} vs col ${colW}`);
  ok(`${tag}: ${label} ${itemName} text hugs the end edge`, item.ta === 'end' || (dir === 'ltr' ? item.ta === 'right' : item.ta === 'left'), `text-align=${item.ta}`);
}

function checkPrice(tag, label, m, vpname) {
  const exp = PRICE_EXP[vpname];
  ok(`${tag}: ${label} price is ${exp.fs} / 700 / ls normal / pad 0 1px`, m && m.fs === exp.fs && m.fw === '700' && m.ls === 'normal' && m.pad === '0px 1px', m && `${m.fs} w${m.fw} ls ${m.ls} pad ${m.pad}`);
  ok(`${tag}: ${label} price height ${exp.h}px`, m && near(m.h, exp.h), m && `h=${m.h}`);
}

async function runCase(vp, lang) {
  const { ch, send, ev, handlers } = await chrome();
  const pageErrors = [];
  await armStubs(send, handlers, pageErrors);
  await send('Network.enable'); await send('Network.setBlockedURLs', { urls: ['wss://*', 'ws://*', '*://*.finance.yahoo.com/*', '*://*.yimg.com/*'] }); await send('Page.enable'); await send('Runtime.enable'); await send('Emulation.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 2, mobile: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: SEED(lang) });
  const tag = `${lang}${vp.name}`;
  const dir = lang === 'he' ? 'rtl' : 'ltr';
  const exp = PILL_EXP[vp.name];
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  ok(`${tag}: portfolio renders the synthetic compact rows`, await waitFor(ev, `document.readyState==='complete' && document.querySelectorAll('#posList .pcard.pc').length>=3`, 70, 400));
  await sleep(1200); await ev(FONT_CSS);
  await ev(POST_LOAD);
  await sleep(400);
  const shot = async (file) => { await sleep(500); const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(s.data, 'base64')); };
  const scrollBelowHeader = (ev) => ev(`window.scrollBy(0, -((document.querySelector('header.top')||{offsetHeight:0}).offsetHeight + 8));1`);
  const noX = async (label) => {
    const m = JSON.parse(await ev(`JSON.stringify({sw:document.scrollingElement.scrollWidth, iw:innerWidth})`));
    ok(`${tag}: no horizontal overflow ${label} (${m.sw}px in ${m.iw}px)`, m.sw <= m.iw + 1, `${m.sw}>${m.iw}`);
  };

  // ---- tokens unchanged: --k-d and the Watchlist +12 column stay as PRESIZE set them ----
  const geo = JSON.parse(await ev(`JSON.stringify({rootFs:getComputedStyle(document.documentElement).fontSize,
    kd:getComputedStyle(document.documentElement).getPropertyValue('--k-d').trim()})`));
  ok(`${tag}: root font is 16px`, geo.rootFs === '16px', geo.rootFs);
  ok(`${tag}: --k-d is still ${exp.kd}`, geo.kd === exp.kd, geo.kd);

  // ---- Portfolio compact rows ----
  const portRows = JSON.parse(await ev(`JSON.stringify(['SOXL','OKLL','MUU'].map(s=>{
    const row = document.querySelector('#posList .pcard.pc[data-sym='+s+']');
    return { sym: s,
      pill: ${MEASURE}(row && row.querySelector('.pgrid>.pc-d>b:first-child')),
      ext: ${MEASURE_EXT}(row && row.querySelector('.pc-d [data-f="he"]')),
      price: ${MEASURE}(row && row.querySelector('.pc-d [data-f="hp"]')) };
  }))`));
  for (const { sym, pill, ext, price } of portRows) {
    ok(`${tag}: compact ${sym} pill shows the daily percent`, pill && /%$/.test(pill.text), pill && pill.text);
    checkPill(tag, `compact ${sym}`, pill, exp);
    ok(`${tag}: compact ${sym} column is still ${exp.colCompact}px`, pill && near(pill.colW, exp.colCompact, 0.3), pill && `colW=${pill.colW}`);
    ok(`${tag}: compact ${sym} ext line present`, ext && /%$/.test(ext.text), ext && ext.text);
    checkColumnAi(tag, `compact ${sym}`, pill);
    checkExt(tag, `compact ${sym}`, ext, exp.colCompact);
    checkAlign(tag, `compact ${sym}`, ext, 'ext line', pill, dir, exp.colCompact);
    checkPrice(tag, `compact ${sym}`, price, vp.name);
    checkAlign(tag, `compact ${sym}`, price, 'price', pill, dir, exp.colCompact);
  }
  const portMu = portRows.find((r) => r.sym === 'MUU');
  ok(`${tag}: compact MUU carries the 6-digit pre +1234.56% unclipped`, portMu && portMu.ext && portMu.ext.text.includes('+1234.56%') && portMu.ext.sw <= portMu.ext.cw + 1, portMu && portMu.ext && portMu.ext.text);
  await ev(`document.getElementById('posList').scrollIntoView({block:'start'});1`); await scrollBelowHeader(ev); await sleep(400);
  await shot(`${OUT}/pill-box-port-${lang}-${vp.name}.png`);
  await noX('(portfolio)');

  // ---- Watchlist ----
  await ev(`document.querySelector('[data-tab="watch"]').click();1`);
  ok(`${tag}: watchlist renders the fixture rows`, await waitFor(ev, `document.querySelectorAll('#wlLists .wr.wgrid').length>=${WATCH_ORDER.length}`, 60, 400));
  await sleep(600);
  const wl = JSON.parse(await ev(`JSON.stringify((()=>{
    return [...document.querySelectorAll('#wlLists .wr.wgrid')].map(row=>{ const sym = row.dataset.ws;
      return { sym,
        pill: ${MEASURE}(row.querySelector('.pc-d>b:first-child')),
        ext: ${MEASURE_EXT}(row.querySelector('.pc-d .xl')),
        price: ${MEASURE}(row.querySelector('.pc-d .wl-p, .pc-d .v')) };
    });
  })())`));
  for (const r of wl) {
    ok(`${tag}: watchlist ${r.sym} pill shows the daily percent`, r.pill && /%$/.test(r.pill.text), r.pill && r.pill.text);
    checkPill(tag, `watchlist ${r.sym}`, r.pill, exp);
    ok(`${tag}: watchlist ${r.sym} column is still calc(--k-d + 12px) = ${exp.colWatch}px`, r.pill && near(r.pill.colW, exp.colWatch, 0.3), r.pill && `colW=${r.pill.colW}`);
    checkColumnAi(tag, `watchlist ${r.sym}`, r.pill);
    checkPrice(tag, `watchlist ${r.sym}`, r.price, vp.name);
    checkAlign(tag, `watchlist ${r.sym}`, r.price, 'price', r.pill, dir, exp.colWatch);
    if (r.sym === 'NVDA') {   // control: no ext data -> empty spacer
      ok(`${tag}: watchlist NVDA keeps the empty .xl spacer (no ext data)`, !r.ext || !r.ext.text, r.ext && r.ext.text);
      continue;
    }
    ok(`${tag}: watchlist ${r.sym} ext line present`, r.ext && /%$/.test(r.ext.text), r.ext && r.ext.text);
    checkExt(tag, `watchlist ${r.sym}`, r.ext, exp.colWatch);
    checkAlign(tag, `watchlist ${r.sym}`, r.ext, 'ext line', r.pill, dir, exp.colWatch);
  }
  const wlBy = Object.fromEntries(wl.map((r) => [r.sym, r]));
  ok(`${tag}: watchlist MUU carries the 6-digit pre +1234.56% unclipped`, wlBy.MUU && wlBy.MUU.ext && wlBy.MUU.ext.text.includes('+1234.56%') && wlBy.MUU.ext.sw <= wlBy.MUU.ext.cw + 1, wlBy.MUU && wlBy.MUU.ext && wlBy.MUU.ext.text);
  ok(`${tag}: watchlist INFH carries -1234.56% unclipped`, wlBy.INFH && wlBy.INFH.ext && wlBy.INFH.ext.text.includes('-1234.56%') && wlBy.INFH.ext.sw <= wlBy.INFH.ext.cw + 1, wlBy.INFH && wlBy.INFH.ext && wlBy.INFH.ext.text);
  await ev(`document.querySelector('#wlLists').scrollIntoView({block:'start'});1`); await scrollBelowHeader(ev); await sleep(400);
  await shot(`${OUT}/pill-box-watch-${lang}-${vp.name}.png`);
  await noX('(watchlist)');

  // ---- Markets holdings (XLI basket) ----
  await ev(`document.querySelector('[data-tab="market"]').click();1`);
  ok(`${tag}: markets holdings render the fixture rows`, await waitFor(ev, `document.querySelectorAll('.wr.egrid').length>=9`, 60, 400));
  await sleep(600);
  const mk = JSON.parse(await ev(`JSON.stringify((()=>{
    return [...document.querySelectorAll('.wr.egrid')].map(row=>{ const sym = row.dataset.es;
      return { sym,
        pill: ${MEASURE}(row.querySelector('.pc-d>b:first-child')),
        ext: ${MEASURE_EXT}(row.querySelector('.pc-d .xl')),
        priceUnderPill: (row.querySelector('.pc-d .wl-p, .pc-d .v')||{}).textContent || null };
    });
  })())`));
  for (const r of mk) {
    ok(`${tag}: markets ${r.sym} pill shows the daily percent`, r.pill && /%$/.test(r.pill.text), r.pill && r.pill.text);
    checkPill(tag, `markets ${r.sym}`, r.pill, exp);
    ok(`${tag}: markets ${r.sym} ext line present`, r.ext && /%$/.test(r.ext.text), r.ext && r.ext.text);
    checkColumnAi(tag, `markets ${r.sym}`, r.pill);
    checkExt(tag, `markets ${r.sym}`, r.ext, r.pill ? r.pill.colW : 90);
    checkAlign(tag, `markets ${r.sym}`, r.ext, 'ext line', r.pill, dir, r.pill ? r.pill.colW : 90);
    ok(`${tag}: markets ${r.sym} keeps its price in the Price column (none under the pill)`, !r.priceUnderPill || !r.priceUnderPill.trim(), JSON.stringify(r.priceUnderPill));
  }
  const mkBy = Object.fromEntries(mk.map((r) => [r.sym, r]));
  ok(`${tag}: markets SMCI carries the 6-digit night +1234.56% unclipped`, mkBy.SMCI && mkBy.SMCI.ext && mkBy.SMCI.ext.text.includes('+1234.56%') && mkBy.SMCI.ext.sw <= mkBy.SMCI.ext.cw + 1, mkBy.SMCI && mkBy.SMCI.ext && mkBy.SMCI.ext.text);
  await ev(`const t=document.querySelector('.etf-rows')||document.querySelector('.wr.egrid'); if(t) t.scrollIntoView({block:'start'});1`); await scrollBelowHeader(ev); await sleep(400);
  await shot(`${OUT}/pill-box-market-${lang}-${vp.name}.png`);
  await noX('(markets)');

  // ---- cross-surface identity: the pill is the same box on all three surfaces ----
  const first = (arr) => arr.find(Boolean);
  const cp = first(portRows.map((r) => r.pill)), wp = first(wl.map((r) => r.pill)), mp = first(mk.map((r) => r.pill));
  ok(`${tag}: pill identical across compact / watchlist / markets (fs, pad, ls, h, w, radius)`,
    cp && wp && mp && ['fs', 'fw', 'lh', 'pad', 'ls', 'radius'].every((k) => cp[k] === wp[k] && cp[k] === mp[k])
      && near(cp.w, wp.w, 0.01) && near(cp.w, mp.w, 0.01) && near(cp.h, wp.h, 0.01) && near(cp.h, mp.h, 0.01),
    JSON.stringify({ c: cp && [cp.fs, cp.pad, cp.ls, cp.w, cp.h, cp.radius], w: wp && [wp.fs, wp.pad, wp.ls, wp.w, wp.h, wp.radius], m: mp && [mp.fs, mp.pad, mp.ls, mp.w, mp.h, mp.radius] }));

  ok(`${tag}: no uncaught page exceptions`, pageErrors.length === 0, pageErrors[0] || '');
  ch.kill(); await sleep(400);
}

const server = await serve(ROOT, 8471);
const PORT = 8471;
const VIEWPORTS = [{ w: 340, h: 760, name: '340' }, { w: 360, h: 800, name: '360' }, { w: 412, h: 915, name: '412' }];
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
for (const lang of ['he', 'en']) for (const vp of VIEWPORTS) { if (ONLY.length && !ONLY.includes(lang + ':' + vp.name)) continue; await runCase(vp, lang); }
server.close();
console.log('\nnotes:', notes.join(' | ') || '-');
console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
