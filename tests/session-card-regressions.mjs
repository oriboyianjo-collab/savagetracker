// ST-SESSION-CARD regressions: Value / Change from cost / % of portfolio on the position card follow the active pre/after/night print
// (session-aware), regular close otherwise. Synthetic SOXL/TSLQ/SPLT/SPL2 fixture only, never real portfolio data. Session frozen via usSession().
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

let failed = 0;
let CURTAG = '';
const ok = (name0, cond, detail = '') => { const name = CURTAG + name0; if (!cond) { failed++; console.log('FAIL', name + ' :: ' + detail); } else console.log('PASS', name); };
const near = (a, b, e = 1e-6) => Math.abs(a - b) < e;
const NIGHT_PX = 24.2;   // synthetic night print for SOXL (regular close 22)

async function setSession(ev, kind) {
  await ev(kind === 'reg'
    ? `(()=>{ __sessTest.freeze('reg'); delete state.quotes.SOXL.pre; renderAll(); return 1; })()`
    : `(()=>{ __sessTest.freeze('night'); const z=zoned('America/New_York', new Date()); const ts = z.min>=1200 ? Date.now() : Date.now()-(z.min+180)*60000;
        state.quotes.SOXL.pre={kind:'night',ts,price:${NIGHT_PX},chg:${NIGHT_PX - 22},pct:${(NIGHT_PX / 22 - 1) * 100}}; renderAll(); return 1; })()`);
  await sleep(700);
}
const snap = (ev) => ev(`(()=>{
  const c=document.querySelector('#posList .pcard.pc[data-sym=SOXL]'), t=s=>{const e=c.querySelector(s);return e?e.textContent.trim():null}, k=s=>{const e=c.querySelector(s);return e?e.className:null};
  const perf=[...c.querySelectorAll('.pc-sec')].find(h=>/Performance|ביצועים/.test(h.textContent)), kv=perf&&perf.nextElementSibling;
  const R=computeAll(), P=R.positions.find(p=>p.sym==='SOXL');
  return JSON.stringify({price:t('[data-f=price]'),priceC:k('[data-f=price]'),unra:t('[data-f=unra]'),unraC:k('[data-f=unra]'),unrp:t('[data-f=unrp]'),unrpC:k('[data-f=unrp]'),mv:t('[data-f=mv]'),mvC:k('[data-f=mv]'),hwd:t('[data-f=hwd]'),hwdC:k('[data-f=hwd]'),
   perfRows:kv?kv.children.length:-1, perfLabels:kv?[...kv.children].map(x=>x.querySelector('span')&&x.querySelector('span').textContent.trim()):[], perfText:kv?kv.textContent:'', cardHasPosExt:!!c.querySelector('[data-pos-ext]'),
   exp:{px:${NIGHT_PX}, fmtPct:null}, weights:R.positions.map(p=>p.weight), cashWeight:R.cashWeight, equity:R.equity, dayPct:R.dayPct, dayILS:R.dayILS, rowMvILS:P.mvILS, rowPre:P.pre||null, unrealRow:P.unreal,
   fmt:{pct:(v)=>0}, avg:P.avg, qty:P.qty});
})()`);

async function runCase(vp, CUR) {
  CURTAG = '[' + CUR + '] ';
  const { ch, send, ev, handlers } = await chrome();
  const pageErrors = [];
  await armStubs(send, handlers, pageErrors);
  await send('Network.enable'); await send('Network.setBlockedURLs', { urls: ['wss://*', 'ws://*', '*://*.finance.yahoo.com/*', '*://*.yimg.com/*'] }); await send('Page.enable'); await send('Runtime.enable'); await send('Emulation.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 2, mobile: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: SEED('en') + `localStorage.setItem('portfolioTracker.dispCur','${CUR}');` });
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  ok('renders the synthetic rows', await waitFor(ev, `document.readyState==='complete' && document.querySelectorAll('#posList .pcard.pc').length>=2 && /%/.test((document.querySelector('#posList .pcard.pc[data-sym=SOXL] .pc-d')||{}).textContent||'')`, 80, 400));
  await ev(`Object.assign(window, window.__sessTest); 1`);
  await sleep(1200); await ev(FONT_CSS);
  const shot = async (file) => { await ev(`document.querySelector('#posList .pcard.pc[data-sym=SOXL] .pc-sec').scrollIntoView({block:'center'});1`); await sleep(500); const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(s.data, 'base64')); };
  await ev(`document.querySelector('#posList .pcard.pc[data-sym=SOXL] [data-ctoggle]').click();1`);
  await sleep(800);
  const expect = (S, last) => ({ pct: JSON.parse(S).avg ? null : null, last });

  // ---------- regular hours ----------
  await setSession(ev, 'reg');
  const R = JSON.parse(await snap(ev));
  const RATE = CUR === 'USD' ? '1' : "accountingRate('USD','ILS',today(),null,'equity').value";
  const fm = JSON.parse(await ev(`(()=>{const r=${RATE};return JSON.stringify({pct:fmtPct((22/${R.avg}-1)*100), mv:fmtMoney(${R.qty}*22*r,dispCur()), price:fmtPrice(22*r,dispCur()), unra:fmtSigned(${R.qty}*(22-${R.avg})*r,dispCur())})})()`));
  ok('REG: Performance card has exactly one row, "Change from cost"', R.perfRows === 1 && R.perfLabels[0] === 'Change from cost', JSON.stringify(R.perfLabels));
  ok('REG: no Daily change / Change night|pre|after in the Performance card, no [data-pos-ext] node', !/Daily change|Change (night|pre|after)/i.test(R.perfText) && !R.cardHasPosExt, R.perfText);
  ok('REG: Price is the regular close, no session chip on price / unra / mv', R.price === fm.price && !/is-(pre|after|night)/.test(R.priceC + R.unraC + R.mvC), `${R.price} ${R.priceC}|${R.unraC}|${R.mvC}`);
  ok('REG: Change from cost % = regular close vs avg', R.unrp === fm.pct, `${R.unrp} vs ${fm.pct}`);
  ok('REG: Value = qty * regular close; Change from cost amount likewise', R.mv === fm.mv && R.unra === fm.unra, `${R.mv}/${fm.mv} ${R.unra}/${fm.unra}`);
  const regSum = R.weights.reduce((a, b) => a + (b || 0), 0) + R.cashWeight;
  ok('REG: weights + cash = 100%', near(regSum, 100, 1e-6), String(regSum));
  const rowW = await ev(`(()=>{const R=computeAll(),P=R.positions.find(p=>p.sym==='SOXL');return P.mvILS/R.equity*100})()`);
  ok('REG: weight = regular market value / regular equity', near(rowW, R.weights[R.weights.length ? 0 : 0] ?? rowW, 1e9) && near(await ev(`computeAll().positions.find(p=>p.sym==='SOXL').weight`), rowW, 1e-9));
  await shot(`${OUT}/session-card-regular-en-${vp.name}.png`);

  // ---------- night ----------
  await setSession(ev, 'night');
  const N = JSON.parse(await snap(ev));
  const fn = JSON.parse(await ev(`(()=>{const r=${RATE};return JSON.stringify({pct:fmtPct((${NIGHT_PX}/${N.avg}-1)*100), mv:fmtMoney(${N.qty}*${NIGHT_PX}*r,dispCur()), price:fmtPrice(${NIGHT_PX}*r,dispCur()), unra:fmtSigned(${N.qty}*(${NIGHT_PX}-${N.avg})*r,dispCur())})})()`));
  ok('NIGHT: Performance card has exactly one row, "Change from cost"', N.perfRows === 1 && N.perfLabels[0] === 'Change from cost', JSON.stringify(N.perfLabels));
  ok('NIGHT: no Daily change / Change night|pre|after in the Performance card', !/Daily change|Change (night|pre|after)/i.test(N.perfText), N.perfText);
  ok('NIGHT: Price is the night print and has is-night', N.price === fn.price && /is-night/.test(N.priceC), `${N.price} ${N.priceC}`);
  ok('NIGHT: Change from cost % = (night / avg - 1) * 100 via fmtPct', N.unrp === fn.pct, `${N.unrp} vs ${fn.pct}`);
  ok('NIGHT: unra and mv carry is-night; unrp and hwd carry no chip', /is-night/.test(N.unraC) && /is-night/.test(N.mvC) && !/is-(pre|after|night)/.test(N.unrpC + N.hwdC), `${N.unraC}|${N.mvC}|${N.unrpC}|${N.hwdC}`);
  ok('NIGHT: Value = qty * night; Change from cost amount likewise', N.mv === fn.mv && N.unra === fn.unra, `${N.mv}/${fn.mv} ${N.unra}/${fn.unra}`);
  const nSum = N.weights.reduce((a, b) => a + (b || 0), 0) + N.cashWeight;
  ok('NIGHT: holdings weights + cash weight = 100%', near(nSum, 100, 1e-6), String(nSum));
  const exp = JSON.parse(await ev(`(()=>{const R=computeAll(),fx=accountingRate('USD','ILS',today(),null,'equity').value; let d=0; R.positions.forEach(p=>{ if(p.pre) d+=p.qty*(p.prePrice-p.price)*fx; }); const P=R.positions.find(p=>p.sym==='SOXL'); return JSON.stringify({se:R.equity+d, w:(P.mvILS+P.qty*(P.prePrice-P.price)*fx)/(R.equity+d)*100, wReg:P.mvILS/R.equity*100, cw:R.cashILS/(R.equity+d)*100, got:P.weight})})()`));
  ok('NIGHT: SOXL weight = its session value / session equity (cash + every holding at its own print)', near(exp.got, exp.w, 1e-9) && !near(exp.w, exp.wReg, 1e-6), JSON.stringify(exp));
  ok('NIGHT: cash weight = cash / session equity', near(N.cashWeight, exp.cw, 1e-9), `${N.cashWeight} vs ${exp.cw}`);
  ok('NIGHT: header official total and daily % stay on the regular close', near(N.equity, R.equity, 1e-6) && near(N.dayPct, R.dayPct, 1e-9) && near(N.dayILS, R.dayILS, 1e-6), `${N.equity}/${R.equity} ${N.dayPct}/${R.dayPct}`);
  ok('NIGHT: the row itself keeps regular mvILS / tax inputs (mvILS unchanged)', near(N.rowMvILS, R.rowMvILS, 1e-6) && N.rowPre === 'night', `${N.rowMvILS}/${R.rowMvILS} ${N.rowPre}`);
  await shot(`${OUT}/session-card-night-en-${vp.name}.png`);

  // ---------- full details sheet: same figures ----------
  await ev(`document.querySelector('.pcard.pc[data-sym=SOXL] [data-cact=open]').click();1`);
  ok('SHEET: held instrument sheet opens', await waitFor(ev, `!!document.querySelector('#posKv [data-k=mv]')`, 50, 300));
  const K = JSON.parse(await ev(`(()=>{const g=k=>{const e=document.querySelector('#posKv [data-k="'+k+'"]');return e?[e.textContent.trim(),e.className]:null};return JSON.stringify({mv:g('mv'),unreal:g('unreal'),weight:g('weight'),price:g('price'),day:g('day'),ext:g('ext')})})()`));
  ok('SHEET: Value / Change from cost (gross) / % of portfolio match the card (night)', K.mv[0] === N.mv && K.unreal[0].startsWith(N.unrp) && K.unreal[0].endsWith(N.unra) && K.weight[0] === N.hwd, JSON.stringify(K));
  ok('SHEET: session chip on Value and Change from cost; Daily change and Change night still listed', /is-night/.test(K.mv[1]) && /is-night/.test(K.unreal[1]) && !!K.day && !!K.ext, JSON.stringify(K));
  await ev(`document.querySelector('#sheet [data-close]').click();1`); await sleep(400);
  ok('no uncaught page exceptions', pageErrors.length === 0, pageErrors[0] || '');
  ch.kill(); await sleep(400);
}

const HOOK = 'window.__sessTest={freeze(k){usSession=()=>k},state,computeAll,renderAll,dispCur,fmtPct,fmtMoney,fmtPrice,fmtSigned,accountingRate,today,zoned};window.__portfolio = {';
const server = await new Promise((res) => { const sv = http.createServer((req, resp) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/' || p === '') p = '/index.html'; let f = ROOT + p; if (p.startsWith('/fonts/')) f = FONTS + p.slice(7);
  fs.readFile(f, (e, b) => { if (e) { resp.writeHead(404); resp.end('nf'); return; }
    if (p === '/index.html') { let t = b.toString('utf8'); if (!t.includes('window.__portfolio = {')) throw new Error('hook anchor missing'); b = Buffer.from(t.replace('window.__portfolio = {', HOOK)); }
    resp.writeHead(200, { 'content-type': MIME[f.slice(f.lastIndexOf('.'))] || 'application/octet-stream', 'cache-control': 'no-store' }); resp.end(b); }); });
  sv.listen(8461, '127.0.0.1', () => res(sv)); });
const PORT = 8461;
for (const cur of ['USD', 'ILS']) await runCase({ w: 360, h: 800, name: '360-' + cur }, cur);
server.close();
console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
