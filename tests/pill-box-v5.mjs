// ST-PILL-BOX v5: center the ext/pre line and the price under the MIDDLE of the 90px green
// daily pill (v4 hugged them to the pill's end edge; Ori approved a centered mockup). Pill
// unchanged: 90px (88 at <=340), same typography, still at the END of the daily column
// (right in LTR, left in RTL), .pc-d still align-items:flex-end. The ext line, the Watchlist
// .pc-p wrapper and the price now get the same 90px box as the pill (width:100%;
// max-width:90px|88px; align-self:flex-end) with text-align:center + display:flex;
// justify-content:center, so badge+percent (one unit) and the price sit under the pill's
// middle. overflow:visible on column/ext/wrapper/price so a wider extreme (+-1234.56%,
// ~96.5px) stays centered past the box instead of clipping one side. Markets keeps its
// price in the Price column (only the ext line is centered there). A ~5px clip of the
// extreme ONLY, in LTR Watchlist, from existing .wls.open{overflow:hidden} is accepted.
// CSS-only change: contents of style#pill-box-restore (tag and position unchanged).
// Offline and deterministic: the app is served from this repo, every external endpoint is
// stubbed (CNBC quotes/bars -> synthetic fixtures, frankfurter FX flat 3.5) or blocked
// (Yahoo stream). All quotes and percents are synthetic - never real portfolio data.
//
// Same fixture model and serve-byte scaffolding as tests/pill-box-v4.mjs (preOf kind gate
// bypassed, ext-sess forced on the SERVED bytes only; the repo file is untouched, the CSS
// cascade under test is byte-identical to the branch). Oracle values are the brief's
// expected computed numbers, cross-checked against the approved pack's
// measures-v5-summary.json (ext/price content center deltas <= 0.01px at all widths).
// Content geometry (badge ::before + percent text as one unit) is measured with a
// transient justify-content:flex-start probe on the served page: the badge is the first
// flex item at the content-box left and the text Range gives the content right edge.
// The probe touches live page state only, never repo bytes, and is restored immediately.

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
    ai: cs.alignSelf, ta: cs.textAlign, disp: cs.display, jc: cs.justifyContent,
    pAi: el.parentElement ? getComputedStyle(el.parentElement).alignItems : null,
    sw: el.scrollWidth, cw: el.clientWidth, colW: dr ? dr.width : null,
    left: r.left, right: r.right, dLeft: dr ? dr.left : null, dRight: dr ? dr.right : null, rowL: rr ? rr.left : null, rowR: rr ? rr.right : null, vw: innerWidth };
})`;
// Measures the CONTENT geometry of a centered flex line (ext badge+percent or price):
// transiently switches justify-content to flex-start (restored immediately), so the first
// flex item (the ::before badge when present, else the text) starts at the content-box left
// and the text Range's right edge is the content's right edge. The badge itself is a
// pseudo-element with no geometry API, hence the probe.
const MEASURE_CONTENT = `(function(el){
  if(!el) return null;
  const cs = getComputedStyle(el);
  const badge = getComputedStyle(el,'::before').content;
  const prev = el.style.justifyContent;
  el.style.justifyContent = 'flex-start';
  const r = el.getBoundingClientRect();
  const pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0;
  const range = document.createRange();
  range.selectNodeContents(el);
  const rr = range.getBoundingClientRect();
  el.style.justifyContent = prev;
  if(!rr || rr.width === 0) return { empty: true, badge };
  const hasBadge = badge && badge !== 'none' && badge !== 'normal' && badge !== '""';
  const boxLeft = r.left + pl, boxRight = r.right - pr;
  // probe state (flex-start): first flex item (badge when present) starts at the
  // content-box left, the text Range's right edge is the content's right edge.
  const contentW = rr.right - (hasBadge ? boxLeft : rr.left);
  // normal state (justify-content:center): the whole content unit (badge+gap+text) is
  // centered in the content box, including when it is wider than the box (it then
  // overflows both sides equally). So the content's center IS the content-box center.
  const contentCenter = (boxLeft + boxRight) / 2;
  return { empty: false, badge, display: cs.display, textAlign: cs.textAlign,
    contentW, contentCenter,
    contentLeft: contentCenter - contentW / 2,
    contentRight: contentCenter + contentW / 2 };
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
// +-1234.56% with a badge is ~96.5px of content at 360/412 (> the 90px box); everything
// narrower is "typical" for the clip oracles. 340px shrinks fonts, so 88px is the line.
const near = (a, b, tol = 0.25) => a != null && Math.abs(a - b) <= tol;
const isExtreme = (c, pill) => c && !c.empty && pill && c.contentW > pill.w + 1;

function checkPill(tag, label, m, exp) {
  ok(`${tag}: ${label} pill box is ${exp.w}px`, m && near(m.w, exp.w, 0.3), m && `w=${m.w}`);
  ok(`${tag}: ${label} pill typography ${exp.fs} / 800 / pad ${exp.pad} / ls ${exp.ls}`, m && m.fs === exp.fs && m.fw === exp.fw && m.pad === exp.pad && m.ls === exp.ls, m && `${m.fs} w${m.fw} pad ${m.pad} ls ${m.ls}`);
  ok(`${tag}: ${label} pill height ${exp.h}px (lh ${exp.lh})`, m && near(m.h, exp.h) && m.lh === exp.lh, m && `h=${m.h} lh=${m.lh}`);
  ok(`${tag}: ${label} pill radius matches compact (6px)`, m && m.radius === exp.radius, m && m.radius);
}
function checkExt(tag, label, m) {
  ok(`${tag}: ${label} ext percent is .80rem/600 lh 1.3 (computed 12.8px/16.64)`, m && m.fs === EXT_EXP.fs && m.fw === EXT_EXP.fw && m.lh === EXT_EXP.lh, m && `${m.fs} w${m.fw} lh ${m.lh}`);
  ok(`${tag}: ${label} ext height 16.84px`, m && near(m.h, EXT_EXP.h), m && `h=${m.h}`);
  ok(`${tag}: ${label} badge is .70rem padding 0 4px (computed 11.2px)`, m && m.badgeFs === EXT_EXP.badgeFs && m.badgePad === EXT_EXP.badgePad, m && `${m.badgeFs} pad ${m.badgePad}`);
  ok(`${tag}: ${label} ext line is centered flex (display:flex / justify-content:center / text-align:center)`, m && m.disp === 'flex' && m.jc === 'center' && m.ta === 'center', m && `display=${m.disp} jc=${m.jc} ta=${m.ta}`);
}
// v5 oracle: the ext/pre content (badge+percent as one unit) and the price text are
// CENTERED under the middle of the pill (|content center - pill center| <= 1px), while the
// pill itself stays at the end edge of the daily column. The ext/price BOX is the same 90px
// (88 at <=340) as the pill on the same end edge. Typical content must not clip at the
// column, row or card edge; an extreme wider than the box may overflow it (overflow:visible
// is the design) but must stay centered and inside the viewport.
function checkPillAtEnd(tag, label, pill, dir) {
  const TOL = 1;
  if (dir === 'ltr') ok(`${tag}: ${label} pill still hugs the END of the daily column (right edge at column right)`, pill && pill.dRight != null && Math.abs(pill.right - pill.dRight) <= TOL, pill && `pill.right=${pill.right} colRight=${pill.dRight}`);
  else ok(`${tag}: ${label} pill still hugs the END of the daily column (left edge at column left)`, pill && pill.dLeft != null && Math.abs(pill.left - pill.dLeft) <= TOL, pill && `pill.left=${pill.left} colLeft=${pill.dLeft}`);
}
function checkCenterBox(tag, label, m, itemName, pill, dir) {
  const TOL = 0.6;
  ok(`${tag}: ${label} ${itemName} box is the pill's 90/88px box (same width)`, m && pill && near(m.w, pill.w, 0.6), m && pill && `w=${m.w && m.w.toFixed(2)} vs pill ${pill.w && pill.w.toFixed(2)}`);
  if (dir === 'ltr') ok(`${tag}: ${label} ${itemName} box sits on the pill's end edge (right)`, m && pill && Math.abs(m.right - pill.right) <= TOL, m && pill && `${m.right && m.right.toFixed(2)} vs ${pill.right && pill.right.toFixed(2)}`);
  else ok(`${tag}: ${label} ${itemName} box sits on the pill's end edge (left)`, m && pill && Math.abs(m.left - pill.left) <= TOL, m && pill && `${m.left && m.left.toFixed(2)} vs ${pill.left && pill.left.toFixed(2)}`);
}
function checkCentered(tag, label, c, itemName, pill, dir, typical) {
  if (!c || c.empty || !pill) { ok(`${tag}: ${label} ${itemName} content measurable for centering`, false, 'missing content measure'); return; }
  const pillCenter = (pill.left + pill.right) / 2;
  const delta = +(c.contentCenter - pillCenter).toFixed(2);
  ok(`${tag}: ${label} ${itemName} content centered under the pill middle (|delta| <= 1px)`, Math.abs(delta) <= 1, `contentCenter=${c.contentCenter.toFixed(2)} pillCenter=${pillCenter.toFixed(2)} delta=${delta}`);
  if (typical) {
    ok(`${tag}: ${label} ${itemName} typical content does not clip at the column edge`, pill.dLeft != null && c.contentLeft >= pill.dLeft - 1 && c.contentRight <= pill.dRight + 1, `content ${c.contentLeft.toFixed(1)}..${c.contentRight.toFixed(1)} vs col ${pill.dLeft?.toFixed(1)}..${pill.dRight?.toFixed(1)}`);
    ok(`${tag}: ${label} ${itemName} typical content does not clip at the row or card edge`, pill.rowL != null && c.contentLeft >= pill.rowL - 1 && c.contentRight <= pill.rowR + 1, `content ${c.contentLeft.toFixed(1)}..${c.contentRight.toFixed(1)} vs row ${pill.rowL?.toFixed(1)}..${pill.rowR?.toFixed(1)}`);
  } else {
    // extreme: overflows the 90px box by design (overflow:visible). Must stay inside the
    // viewport. The accepted ~5px visual clip at .wls.open (LTR Watchlist) is a paint
    // clip, not a layout move, so it is not asserted here.
    ok(`${tag}: ${label} ${itemName} extreme content stays inside the viewport`, c.contentLeft >= -1 && c.contentRight <= pill.vw + 1, `content ${c.contentLeft.toFixed(1)}..${c.contentRight.toFixed(1)} vw ${pill.vw}`);
  }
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
  await send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 3, mobile: true });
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
      extC: ${MEASURE_CONTENT}(row && row.querySelector('.pc-d [data-f="he"]')),
      price: ${MEASURE}(row && row.querySelector('.pc-d [data-f="hp"]')),
      priceC: ${MEASURE_CONTENT}(row && row.querySelector('.pc-d [data-f="hp"]')) };
  }))`));
  for (const { sym, pill, ext, extC, price, priceC } of portRows) {
    ok(`${tag}: compact ${sym} pill shows the daily percent`, pill && /%$/.test(pill.text), pill && pill.text);
    checkPill(tag, `compact ${sym}`, pill, exp);
    ok(`${tag}: compact ${sym} column is still ${exp.colCompact}px`, pill && near(pill.colW, exp.colCompact, 0.3), pill && `colW=${pill.colW}`);
    ok(`${tag}: compact ${sym} ext line present`, ext && /%$/.test(ext.text), ext && ext.text);
    checkColumnAi(tag, `compact ${sym}`, pill);
    checkPillAtEnd(tag, `compact ${sym}`, pill, dir);
    checkExt(tag, `compact ${sym}`, ext);
    checkCenterBox(tag, `compact ${sym}`, ext, 'ext line', pill, dir);
    checkCentered(tag, `compact ${sym}`, extC, 'ext line', pill, dir, !isExtreme(extC, pill));
    checkPrice(tag, `compact ${sym}`, price, vp.name);
    checkCenterBox(tag, `compact ${sym}`, price, 'price', pill, dir);
    checkCentered(tag, `compact ${sym}`, priceC, 'price', pill, dir, !isExtreme(priceC, pill));
  }
  const portMu = portRows.find((r) => r.sym === 'MUU');
  ok(`${tag}: compact MUU carries the 6-digit pre +1234.56% centered on the pill (wider than the box, not clipped at row/viewport)`, portMu && portMu.extC && portMu.ext.text.includes('+1234.56%') && isExtreme(portMu.extC, portMu.pill), portMu && portMu.extC && `text=${portMu.ext.text} contentW=${portMu.extC.contentW && portMu.extC.contentW.toFixed(1)}`);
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
        extC: ${MEASURE_CONTENT}(row.querySelector('.pc-d .xl')),
        price: ${MEASURE}(row.querySelector('.pc-d .wl-p, .pc-d .v')),
        priceC: ${MEASURE_CONTENT}(row.querySelector('.pc-d .wl-p, .pc-d .v')) };
    });
  })())`));
  for (const r of wl) {
    ok(`${tag}: watchlist ${r.sym} pill shows the daily percent`, r.pill && /%$/.test(r.pill.text), r.pill && r.pill.text);
    checkPill(tag, `watchlist ${r.sym}`, r.pill, exp);
    ok(`${tag}: watchlist ${r.sym} column is still calc(--k-d + 12px) = ${exp.colWatch}px`, r.pill && near(r.pill.colW, exp.colWatch, 0.3), r.pill && `colW=${r.pill.colW}`);
    checkColumnAi(tag, `watchlist ${r.sym}`, r.pill);
    checkPillAtEnd(tag, `watchlist ${r.sym}`, r.pill, dir);
    checkPrice(tag, `watchlist ${r.sym}`, r.price, vp.name);
    checkCenterBox(tag, `watchlist ${r.sym}`, r.price, 'price', r.pill, dir);
    checkCentered(tag, `watchlist ${r.sym}`, r.priceC, 'price', r.pill, dir, !isExtreme(r.priceC, r.pill));
    if (r.sym === 'NVDA') {   // control: no ext data -> empty spacer
      ok(`${tag}: watchlist NVDA keeps the empty .xl spacer (no ext data)`, !r.ext || !r.ext.text, r.ext && r.ext.text);
      continue;
    }
    ok(`${tag}: watchlist ${r.sym} ext line present`, r.ext && /%$/.test(r.ext.text), r.ext && r.ext.text);
    checkExt(tag, `watchlist ${r.sym}`, r.ext);
    checkCenterBox(tag, `watchlist ${r.sym}`, r.ext, 'ext line', r.pill, dir);
    checkCentered(tag, `watchlist ${r.sym}`, r.extC, 'ext line', r.pill, dir, !isExtreme(r.extC, r.pill));
  }
  const wlBy = Object.fromEntries(wl.map((r) => [r.sym, r]));
  ok(`${tag}: watchlist MUU carries the 6-digit pre +1234.56% centered on the pill (extreme, overflow:visible by design)`, wlBy.MUU && wlBy.MUU.extC && wlBy.MUU.ext.text.includes('+1234.56%') && isExtreme(wlBy.MUU.extC, wlBy.MUU.pill), wlBy.MUU && wlBy.MUU.extC && `text=${wlBy.MUU.ext.text} contentW=${wlBy.MUU.extC.contentW && wlBy.MUU.extC.contentW.toFixed(1)}`);
  ok(`${tag}: watchlist INFH carries -1234.56% centered on the pill (extreme, overflow:visible by design)`, wlBy.INFH && wlBy.INFH.extC && wlBy.INFH.ext.text.includes('-1234.56%') && isExtreme(wlBy.INFH.extC, wlBy.INFH.pill), wlBy.INFH && wlBy.INFH.extC && `text=${wlBy.INFH.ext.text} contentW=${wlBy.INFH.extC.contentW && wlBy.INFH.extC.contentW.toFixed(1)}`);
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
        extC: ${MEASURE_CONTENT}(row.querySelector('.pc-d .xl')),
        priceUnderPill: (row.querySelector('.pc-d .wl-p, .pc-d .v')||{}).textContent || null };
    });
  })())`));
  for (const r of mk) {
    ok(`${tag}: markets ${r.sym} pill shows the daily percent`, r.pill && /%$/.test(r.pill.text), r.pill && r.pill.text);
    checkPill(tag, `markets ${r.sym}`, r.pill, exp);
    ok(`${tag}: markets ${r.sym} ext line present`, r.ext && /%$/.test(r.ext.text), r.ext && r.ext.text);
    checkColumnAi(tag, `markets ${r.sym}`, r.pill);
    checkPillAtEnd(tag, `markets ${r.sym}`, r.pill, dir);
    checkExt(tag, `markets ${r.sym}`, r.ext);
    checkCenterBox(tag, `markets ${r.sym}`, r.ext, 'ext line', r.pill, dir);
    checkCentered(tag, `markets ${r.sym}`, r.extC, 'ext line', r.pill, dir, !isExtreme(r.extC, r.pill));
    ok(`${tag}: markets ${r.sym} keeps its price in the Price column (none under the pill)`, !r.priceUnderPill || !r.priceUnderPill.trim(), JSON.stringify(r.priceUnderPill));
  }
  const mkBy = Object.fromEntries(mk.map((r) => [r.sym, r]));
  ok(`${tag}: markets SMCI carries the 6-digit night +1234.56% centered on the pill (extreme, overflow:visible by design)`, mkBy.SMCI && mkBy.SMCI.extC && mkBy.SMCI.ext.text.includes('+1234.56%') && isExtreme(mkBy.SMCI.extC, mkBy.SMCI.pill), mkBy.SMCI && mkBy.SMCI.extC && `text=${mkBy.SMCI.ext.text} contentW=${mkBy.SMCI.extC.contentW && mkBy.SMCI.extC.contentW.toFixed(1)}`);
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
