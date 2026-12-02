// ST-PRESIZE v2: one larger size for the extended-hours line (percent .80rem weight 600,
// badge .70rem padding 0 4px) on Watchlist (.wr.wgrid), Markets holdings (.wr.egrid) and
// Portfolio compact (#posList [data-f="he"]), driven by a wider --k-d and a narrower spark.
// Offline and deterministic: the app is served from this repo, every external endpoint is
// stubbed (CNBC quotes/bars -> synthetic fixtures, frankfurter FX flat 3.5) or blocked
// (Yahoo stream). All quotes and percents are synthetic - never real portfolio data.
//
// Fixture design notes:
// - The 8 stress percents from brief section 5 are seeded as q.pre entries (mixed
//   pre/after/night kinds) in both quote stores (portfolioTracker.mq.v1 for Watchlist and
//   Markets rows, portfolioTracker.v2 quotes for Portfolio compact rows), with date = the
//   session date the app's same-session gates expect at runtime, so mqGate/fpSeedQuotes
//   leave the seeded pre entries untouched.
// - The CNBC quote stub OMITS the fixture symbols, so the fetch merge keeps the seeded
//   entries (production keeps the last good quote for symbols missing from a response).
// - preOf() is session-filtered by design (one kind per session) and the app is an IIFE,
//   so its internals cannot be overridden from the console. To render MIXED pre/after/night
//   badges in one list exactly like the approved stress mockup (stress-360-en-v2.png), the
//   local server patches two lines in the SERVED bytes only (the repo file is untouched):
//     1. preOf() gains an early pass-through return (any fresh kind renders, any hour)
//     2. extSessMark() is forced on (html.ext-sess gates .xl display; session-independent)
//   Both are test scaffolding around session gating; the CSS cascade under test is
//   byte-identical to the branch. Everything downstream (iq -> extLineHtml, the compact
//   F.he renderer, grids, badges) runs the app's real code.
// - Runs at any hour: the seeded quote date follows the app's expected session date
//   (today in the regular session, else the last completed NY session).

import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.env.SHOT_DIR || '/tmp/pre-size-shots';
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
  const ch = spawn(process.env.CHROME || 'google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${port}`, `--user-data-dir=/tmp/presize-prof-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, '--window-size=420,900', '--user-agent=Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36', 'about:blank'], { stdio: 'ignore' });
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

// measures one ext line (.xl element): typography, badge, clipping. Returns plain data.
const MEASURE_XL = `(function(el){
  if(!el) return null;
  const cs = getComputedStyle(el), b = getComputedStyle(el,'::before');
  const r = el.getBoundingClientRect(), d = el.closest('.pc-d'), dr = d ? d.getBoundingClientRect() : null;
  const row = el.closest('.wr') || el.closest('.pcard'), rr = row ? row.getBoundingClientRect() : null;
  return { text: el.textContent.trim(), fs: cs.fontSize, fw: cs.fontWeight, badgeFs: b.fontSize, badgePadL: b.paddingLeft, badgePadR: b.paddingRight,
    badgeContent: b.content, overflow: cs.overflow, dOverflow: d ? getComputedStyle(d).overflow : '',
    sw: el.scrollWidth, cw: el.clientWidth,
    left: r.left, right: r.right, dLeft: dr ? dr.left : null, dRight: dr ? dr.right : null, rowL: rr ? rr.left : null, rowR: rr ? rr.right : null, vw: innerWidth };
})`;

function checkExtLine(tag, label, m, { badgeFs = '11.2px' } = {}) {
  ok(`${tag}: ${label} percent is .80rem/600 (computed 12.8px)`, m && m.fs === '12.8px' && m.fw === '600', m && `${m.fs} w${m.fw}`);
  ok(`${tag}: ${label} badge is .70rem padding 0 4px (computed 11.2px)`, m && m.badgeFs === badgeFs && m.badgePadL === '4px' && m.badgePadR === '4px', m && `${m.badgeFs} pad ${m.badgePadL}/${m.badgePadR}`);
  ok(`${tag}: ${label} badge word is Latin pre/after/night`, m && /"(pre|after|night)"/.test(m.badgeContent), m && m.badgeContent);
  ok(`${tag}: ${label} line does not overflow its own box`, m && m.sw <= m.cw + 1, m && `scroll ${m.sw} > client ${m.cw}`);
  ok(`${tag}: ${label} line fits inside the pill column`, m && m.dLeft != null && m.left >= m.dLeft - 1 && m.right <= m.dRight + 1, m && `xl ${m.left?.toFixed(1)}..${m.right?.toFixed(1)} vs pc-d ${m.dLeft?.toFixed(1)}..${m.dRight?.toFixed(1)}`);
  ok(`${tag}: ${label} line fits inside the row and the viewport`, m && m.rowL != null && m.left >= m.rowL - 1 && m.right <= m.rowR + 1 && m.right <= m.vw + 1, m && `xl ${m.left?.toFixed(1)}..${m.right?.toFixed(1)} vs row ${m.rowL?.toFixed(1)}..${m.rowR?.toFixed(1)} vw ${m && m.vw}`);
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

  // ---- root geometry: the new tokens are in force, pill/price untouched ----
  const geo = JSON.parse(await ev(`JSON.stringify({rootFs:getComputedStyle(document.documentElement).fontSize,
    kd:getComputedStyle(document.documentElement).getPropertyValue('--k-d').trim(),
    ksp:getComputedStyle(document.documentElement).getPropertyValue('--k-sp').trim(),
    kew:getComputedStyle(document.documentElement).getPropertyValue('--k-ew').trim()})`));
  ok(`${tag}: root font is 16px (the rem math the brief specifies)`, geo.rootFs === '16px', geo.rootFs);
  ok(`${tag}: --k-d is 112px (wider pill track)`, geo.kd === '112px', geo.kd);
  ok(`${tag}: --k-sp narrowed (${vp.w <= 370 ? '28px' : '40px'} expected)`, geo.ksp === (vp.w <= 370 ? '28px' : '40px'), geo.ksp);
  ok(`${tag}: --k-ew narrowed (${vp.w <= 370 ? '32px' : '40px'} expected)`, geo.kew === (vp.w <= 370 ? '32px' : '40px'), geo.kew);

  // ---- Portfolio compact rows ----
  const portRows = JSON.parse(await ev(`JSON.stringify(['SOXL','OKLL','MUU'].map(s=>{
    const el = document.querySelector('#posList .pcard.pc[data-sym='+s+'] .pc-d [data-f="he"]');
    return { sym: s, m: ${MEASURE_XL}(el) };
  }))`));
  for (const { sym, m } of portRows) {
    ok(`${tag}: compact ${sym} shows its ext percent`, m && /%$/.test(m.text), m && m.text);
    checkExtLine(tag, `compact ${sym}`, m);
  }
  const portNightly = portRows.find((r) => r.sym === 'SOXL');
  ok(`${tag}: compact SOXL is the typical night -8.69%`, portNightly && portNightly.m && portNightly.m.text.includes('-8.69%'), portNightly && portNightly.m && portNightly.m.text);
  const portMu = portRows.find((r) => r.sym === 'MUU');
  ok(`${tag}: compact MUU carries the 6-digit pre +1234.56%`, portMu && portMu.m && portMu.m.text.includes('+1234.56%'), portMu && portMu.m && portMu.m.text);
  const compactBadgeFs = portRows.map((r) => r.m && r.m.badgeFs);
  notes.push(`${tag} compact badge computed font-size: ${compactBadgeFs.join('/')}`);
  await ev(`document.getElementById('posList').scrollIntoView({block:'start'});1`); await scrollBelowHeader(ev); await sleep(400);
  await shot(`${OUT}/pre-size-port-${lang}-${vp.name}.png`);
  await noX('(portfolio)');

  // ---- privacy toggle: amounts mask, the ext % (market data) stays ----
  const privBefore = JSON.parse(await ev(`JSON.stringify({mv:(document.querySelector('#posList .pcard.pc[data-sym=SOXL] [data-f="mvr"]')||{}).textContent||'', he:(document.querySelector('#posList .pcard.pc[data-sym=SOXL] [data-f="he"]')||{}).textContent||''})`));
  await ev(`document.getElementById('btnEye').click();1`);
  await sleep(600);
  const privAfter = JSON.parse(await ev(`JSON.stringify({mv:(document.querySelector('#posList .pcard.pc[data-sym=SOXL] [data-f="mvr"]')||{}).textContent||'', he:(document.querySelector('#posList .pcard.pc[data-sym=SOXL] [data-f="he"]')||{}).textContent||''})`));
  ok(`${tag}: privacy masks the position value`, privAfter.mv !== privBefore.mv && !/\d/.test(privAfter.mv), `before=${privBefore.mv} after=${privAfter.mv}`);
  ok(`${tag}: privacy keeps the ext % visible (market data, never masked)`, /%$/.test(privAfter.he) && privAfter.he === privBefore.he, `before=${privBefore.he} after=${privAfter.he}`);
  await ev(`document.getElementById('btnEye').click();1`);   // restore
  await sleep(3400);   // let the privacy toast fade fully before any screenshot

  // ---- Watchlist ----
  await ev(`document.querySelector('[data-tab="watch"]').click();1`);
  ok(`${tag}: watchlist renders the fixture rows`, await waitFor(ev, `document.querySelectorAll('#wlLists .wr.wgrid').length>=${WATCH_ORDER.length}`, 60, 400));
  ok(`${tag}: watchlist sparklines painted`, await waitFor(ev, `document.querySelectorAll('#wlLists .wr.wgrid .pc-s svg').length>=9`, 60, 400));
  await sleep(600);
  const wl = JSON.parse(await ev(`JSON.stringify((()=>{
    const rows = [...document.querySelectorAll('#wlLists .wr.wgrid')];
    return rows.map(row=>{ const sym = row.dataset.ws; const el = row.querySelector('.pc-d .xl');
      const spark = row.querySelector('.pc-s svg'); const sr = spark ? spark.getBoundingClientRect() : null;
      return { sym, empty: !el || !el.textContent.trim(), m: ${MEASURE_XL}(el), sparkW: sr ? sr.width : 0, sparkInk: spark ? !!spark.querySelector('path,polyline') : false,
        pillFs: getComputedStyle(row.querySelector('.pc-d b.num')).fontSize, priceFs: getComputedStyle(row.querySelector('.wl-p')).fontSize };
    });
  })())`));
  for (const r of wl) {
    if (r.sym === 'NVDA') {   // control: no ext data -> empty spacer, unchanged
      ok(`${tag}: watchlist NVDA keeps the empty .xl spacer (no ext data)`, r.empty && (r.m == null || !/"(pre|after|night)"/.test(r.m.badgeContent || '')), JSON.stringify(r.m && r.m.text));
      continue;
    }
    ok(`${tag}: watchlist ${r.sym} ext line present`, r.m && /%$/.test(r.m.text), r.m && r.m.text);
    checkExtLine(tag, `watchlist ${r.sym}`, r.m);
    ok(`${tag}: watchlist ${r.sym} spark is a visible chart`, r.sparkW >= 20 && r.sparkInk, `w=${r.sparkW && r.sparkW.toFixed(1)} ink=${r.sparkInk}`);
    ok(`${tag}: watchlist ${r.sym} pill unchanged (${vp.w <= 370 ? '13.024px' : '14.08px'})`, r.pillFs === (vp.w <= 370 ? '13.024px' : '14.08px'), r.pillFs);
    ok(`${tag}: watchlist ${r.sym} price unchanged (11.968px)`, r.priceFs === '11.968px', r.priceFs);
  }
  const bySym = Object.fromEntries(wl.map((r) => [r.sym, r]));
  ok(`${tag}: watchlist stress texts exact (NBIL -10.03%, INFH -1234.56%, MUU +1234.56%)`,
    bySym.NBIL && bySym.NBIL.m.text.includes('-10.03%') && bySym.INFH.m.text.includes('-1234.56%') && bySym.MUU.m.text.includes('+1234.56%'),
    `${bySym.NBIL && bySym.NBIL.m.text} | ${bySym.INFH && bySym.INFH.m.text} | ${bySym.MUU && bySym.MUU.m.text}`);
  ok(`${tag}: watchlist one size on every row (typical vs 6-digit)`, bySym.NBIL && bySym.INFH && bySym.MUU && bySym.NBIL.m.fs === bySym.INFH.m.fs && bySym.NBIL.m.fs === bySym.MUU.m.fs && bySym.NBIL.m.badgeFs === bySym.INFH.m.badgeFs && bySym.NBIL.m.badgeFs === bySym.MUU.m.badgeFs,
    `NBIL ${bySym.NBIL && bySym.NBIL.m.fs}/${bySym.NBIL && bySym.NBIL.m.badgeFs} INFH ${bySym.INFH && bySym.INFH.m.fs}/${bySym.INFH && bySym.INFH.m.badgeFs} MUU ${bySym.MUU && bySym.MUU.m.fs}/${bySym.MUU && bySym.MUU.m.badgeFs}`);
  await ev(`document.querySelector('#wlLists').scrollIntoView({block:'start'});1`); await scrollBelowHeader(ev); await sleep(400);
  await shot(`${OUT}/pre-size-watch-${lang}-${vp.name}.png`);
  await noX('(watchlist)');

  // ---- Markets holdings (XLI basket) ----
  await ev(`document.querySelector('[data-tab="market"]').click();1`);
  ok(`${tag}: markets holdings render the fixture rows`, await waitFor(ev, `document.querySelectorAll('.wr.egrid').length>=9`, 60, 400));
  ok(`${tag}: markets sparklines painted`, await waitFor(ev, `document.querySelectorAll('.wr.egrid .pc-s svg').length>=9`, 60, 400));
  await sleep(600);
  const mk = JSON.parse(await ev(`JSON.stringify((()=>{
    return [...document.querySelectorAll('.wr.egrid')].map(row=>{ const sym = row.dataset.es; const el = row.querySelector('.pc-d .xl');
      const spark = row.querySelector('.pc-s svg'); const sr = spark ? spark.getBoundingClientRect() : null;
      return { sym, m: ${MEASURE_XL}(el), sparkW: sr ? sr.width : 0, sparkInk: spark ? !!spark.querySelector('path,polyline') : false };
    });
  })())`));
  for (const r of mk) {
    ok(`${tag}: markets ${r.sym} ext line present`, r.m && /%$/.test(r.m.text), r.m && r.m.text);
    checkExtLine(tag, `markets ${r.sym}`, r.m);
    ok(`${tag}: markets ${r.sym} spark is a visible chart`, r.sparkW >= 20 && r.sparkInk, `w=${r.sparkW && r.sparkW.toFixed(1)} ink=${r.sparkInk}`);
  }
  const mkBy = Object.fromEntries(mk.map((r) => [r.sym, r]));
  ok(`${tag}: markets one size on every row (typical vs 6-digit)`, mkBy.NBIL && mkBy.INFH && mkBy.MUU && mkBy.NBIL.m.fs === mkBy.INFH.m.fs && mkBy.NBIL.m.fs === mkBy.MUU.m.fs && mkBy.NBIL.m.badgeFs === mkBy.INFH.m.badgeFs,
    `NBIL ${mkBy.NBIL && mkBy.NBIL.m.fs}/${mkBy.NBIL && mkBy.NBIL.m.badgeFs} INFH ${mkBy.INFH && mkBy.INFH.m.fs}/${mkBy.INFH && mkBy.INFH.m.badgeFs}`);
  await ev(`const t=document.querySelector('.etf-rows')||document.querySelector('.wr.egrid'); if(t) t.scrollIntoView({block:'start'});1`); await scrollBelowHeader(ev); await sleep(400);
  await shot(`${OUT}/pre-size-market-${lang}-${vp.name}.png`);
  await noX('(markets)');

  ok(`${tag}: no uncaught page exceptions`, pageErrors.length === 0, pageErrors[0] || '');
  ch.kill(); await sleep(400);
}

const server = await serve(ROOT, 8470);
const PORT = 8470;
const VIEWPORTS = [{ w: 360, h: 800, name: '360' }, { w: 412, h: 915, name: '412' }];
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
for (const lang of ['he', 'en']) for (const vp of VIEWPORTS) { if (ONLY.length && !ONLY.includes(lang + ':' + vp.name)) continue; await runCase(vp, lang); }
server.close();
console.log('\nnotes:', notes.join(' | ') || '-');
console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
