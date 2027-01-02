// ST-FUND-LIST-SPLIT regressions (Option C): split pill (daily | P/A/N + session %) on the Markets List - Funds screen.
// v357 (Ori 2026-12-10): the Leaders/Laggards cards ARE the tables - all funds, 10 rows visible + scroll; the Other gainers/losers sections are gone.
// Synthetic quotes only, injected into mq[]; no SEC/CNBC/Yahoo. The page clock is shifted (Date shim) to a fixed New York time per session so the real
// preOf()/usSession() gates decide, and index.html is served with an in-memory test hook (the repo file is untouched).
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
function quoteJson() { return JSON.stringify({ FormattedQuoteResult: { FormattedQuote: [] } }); }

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

let failed = 0, TAG = '';
const ok = (name, cond, detail = '') => { if (!cond) { failed++; console.log('FAIL', TAG + name + ' :: ' + detail); } else console.log('PASS', TAG + name); };

// New York wall time of each session on Wed 2026-12-02 (EST = UTC-5)
const SESSIONS = { reg: '2026-12-02T16:00:00Z', pre: '2026-12-02T13:00:00Z', after: '2026-12-02T22:00:00Z', night: '2026-12-03T03:00:00Z' };
const KIND = { reg: null, pre: 'pre', after: 'after', night: 'night' };
// synthetic daily % per fund (regular last vs prev). The session print is a % vs the regular last; some funds have NONE, one has exactly 0.00%.
const DAILY = { XLI: 0.28, XLY: -0.31, XLF: 0.67, XLE: 0.81, XAR: 0.94, XLU: 1.39, XLB: -0.52, XLV: 1.69, IGV: 0.52, XLC: -0.17, XLP: 1.21, PRAM: -1.12, DRNZ: 1.58, NECK: -0.05, NUKZ: 1.08, NCLD: 1.47, DRAM: -0.64, JEDI: 0.41, SOXX: -0.86 };
const SESS_PCT = { XLV: 0.18, DRNZ: -0.45, NCLD: 0.55, PRAM: -0.38, SOXX: 0.71, DRAM: 0.22, XLU: -0.12, XLP: 0.08, NUKZ: 0.92, XAR: 0.31, XLE: -0.27, XLF: 0.14, IGV: 0.48, JEDI: -0.19, XLI: 0.0, XLB: 9.99, XLY: -9.99 };   // XLC and NECK: no print; big prints on low-ranked funds would re-rank by session
const NOQUOTE = '';   // every fund above has a daily quote; the "no quote" row is covered by the markup test below

const HOOK = 'window.__flTest={mq,etfMap,etfUi,ui,drawEtf,applyMktMode,saveEtfMap,saveEtfUi,flParts,flFmt,fsExt,fsPct,ETFS,flPctCell,clearFundScrollDefer:()=>{clearTimeout(flRetryT);flBusyUntil=0}};window.__portfolio = {';
function serveHooked(port) {
  return new Promise((res) => { const sv = http.createServer((req, resp) => {
    let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/' || p === '') p = '/index.html'; let f = ROOT + p; if (p.startsWith('/fonts/')) f = FONTS + p.slice(7);
    fs.readFile(f, (e, b) => { if (e) { resp.writeHead(404); resp.end('nf'); return; }
      if (p === '/index.html') { const t = b.toString('utf8'); if (!t.includes('window.__portfolio = {')) throw new Error('hook anchor missing'); b = Buffer.from(t.replace('window.__portfolio = {', HOOK)); }
      resp.writeHead(200, { 'content-type': MIME[f.slice(f.lastIndexOf('.'))] || 'application/octet-stream', 'cache-control': 'no-store' }); resp.end(b); }); });
    sv.listen(port, '127.0.0.1', () => res(sv)); });
}
const DATE_SHIM = (iso) => `(()=>{ const R=Date, off=R.parse('${iso}')-R.now(); class D extends R{ constructor(...a){ if(a.length) super(...a); else super(R.now()+off); } static now(){ return R.now()+off; } } window.Date=D; })();`;

async function runCase(vp, lang, sess) {
  TAG = `[${lang} ${vp.w}px ${sess}] `;
  const { ch, send, ev, handlers } = await chrome();
  const pageErrors = [];
  await armStubs(send, handlers, pageErrors);
  await send('Network.enable'); await send('Network.setBlockedURLs', { urls: ['wss://*', 'ws://*', '*://*.finance.yahoo.com/*', '*://*.yimg.com/*'] }); await send('Page.enable'); await send('Runtime.enable'); await send('Emulation.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: 900, deviceScaleFactor: 2, mobile: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: DATE_SHIM(SESSIONS[sess]) + SEED(lang) });
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  ok('page loads', await waitFor(ev, `document.readyState==='complete' && !!window.__flTest`, 80, 400));
  await sleep(800); await ev(FONT_CSS);
  // open Markets > Funds, force the List map, inject synthetic quotes
  const kind = KIND[sess];
  await ev(`(()=>{ const T=window.__flTest; document.getElementById('mx-more').click(); document.querySelector('[data-mx-key=market]').click();   /* v529: Markets is a row in the More menu now, not a bottom-nav tab */ T.etfUi.mode='etf'; T.etfMap.t='list'; T.saveEtfMap(); T.saveEtfUi(); T.applyMktMode();
    const now=Date.now(), D=${JSON.stringify(DAILY)}, S=${JSON.stringify(SESS_PCT)};
    T.ETFS.forEach(t=>{ const prev=100, price=100*(1+D[t]/100), o={price,prev,date:null}; const sp=S[t];
      ${kind ? `if(sp!==undefined) o.pre={ts:now-60000,price:price*(1+sp/100),chg:price*sp/100,pct:sp,kind:'${kind}'};` : ''}
      T.mq[t]=o; });
    T.drawEtf(); return 1; })()`);
  await sleep(700);
  const info = JSON.parse(await ev(`(()=>{ const T=window.__flTest, q=s=>[...document.querySelectorAll(s)];
    const rect=e=>{const r=e.getBoundingClientRect();return {l:r.left,r:r.right,t:r.top,b:r.bottom,w:r.width,h:r.height}};
    const fp=T.flParts(), order=[...fp.ups,...fp.dns].map(f=>f.s);
    const domOrder=[...q('.fl-stage.up .fl-hero'),...q('.fl-stage.dn .fl-hero'),...q('.fl-row')].map(e=>e.dataset.etf);
    const byDaily=T.ETFS.map(t=>({t,p:T.fsPct(t)})).sort((a,b)=>b.p-a.p).map(x=>x.t);
    const splits=q('.fl-split').map(e=>{const d=e.querySelector('.fl-split-d'),x=e.querySelector('.fl-split-x'),par=e.closest('.fl-hero')||e.closest('.fl-row'),stage=e.closest('.fl-stage')||e.closest('.fl-rows');
      return {sym:par.dataset.etf,hero:!!e.closest('.fl-hero'),dir:getComputedStyle(e).direction,fd:getComputedStyle(e).flexDirection,dTxt:d.textContent.trim(),xTxt:x.textContent.trim(),letter:x.querySelector('.fl-n').textContent,xCls:x.className,dCls:d.className,
        rS:rect(e),rD:rect(d),rX:rect(x),rP:rect(par),rSt:rect(stage),dClip:d.scrollWidth>d.clientWidth+0.5,xClip:x.scrollWidth>x.clientWidth+0.5,ariaOk:(par.getAttribute('aria-label')||'')}});
    const plain=q('.fl-pct').map(e=>({sym:(e.closest('.fl-hero')||e.closest('.fl-row')).dataset.etf,t:e.textContent.trim(),c:e.className}));
    const rows=q('.fl-row').map(e=>({sym:e.dataset.etf,h:e.getBoundingClientRect().height,gc:getComputedStyle(e).gridTemplateColumns,overflow:e.scrollWidth>e.clientWidth+0.5}));
    const stages=q('.fl-stage').map(st=>{const sc=st.querySelector('.fl-scroll');return {cls:st.className,n:st.querySelectorAll('.fl-hero').length,mh:(sc&&sc.style.maxHeight)||'',scrollable:sc?sc.scrollHeight>sc.clientHeight+1:false}});
    return JSON.stringify({order,domOrder,byDaily,splits,plain,rows,stages,nSplit:q('.fl-split').length,sw:document.scrollingElement.scrollWidth,iw:innerWidth, fmt:Object.fromEntries(T.ETFS.map(t=>[t,[T.flFmt(T.fsPct(t)),T.fsExt(t)?T.flFmt(T.fsExt(t).pct):null,T.fsExt(t)?T.fsExt(t).kind:null]]))}); })()`));
  ok('rank order in the DOM = flParts order', JSON.stringify(info.domOrder) === JSON.stringify(info.order), info.domOrder.join() + ' vs ' + info.order.join());
  const expOrder = info.byDaily.filter((t) => DAILY[t] >= 0).concat(info.byDaily.filter((t) => DAILY[t] < 0).reverse());
  ok('ranking is by the regular daily % only (Leaders = all gainers best-first, Laggards = all losers worst-first)', info.order.join() === expOrder.join(), info.order.join() + ' vs ' + expOrder.join());
  const upSt = info.stages.find((s) => /\bup\b/.test(s.cls)), dnSt = info.stages.find((s) => /\bdn\b/.test(s.cls));
  ok('all 19 funds render as hero rows in the two tables', info.stages.reduce((a, s) => a + s.n, 0) === 19, JSON.stringify(info.stages.map((s) => s.n)));
  ok('Leaders table: all 12 gainers, capped at 10 visible rows with scroll', upSt && upSt.n === 12 && !!upSt.mh && upSt.scrollable, JSON.stringify(upSt));
  ok('Laggards table: all 7 losers, no scroll cap', dnSt && dnSt.n === 7 && !dnSt.scrollable, JSON.stringify(dnSt));
  const withPrint = Object.entries(info.fmt).filter(([, v]) => v[1] != null).map(([k]) => k);
  if (!kind) {
    ok('regular: zero .fl-split, .fl-pct present on every card/row', info.nSplit === 0 && info.plain.length === 19, `${info.nSplit} splits, ${info.plain.length} pills`);
    ok('regular: no Other gainers/losers sections remain (no .fl-row)', info.rows.length === 0, `${info.rows.length} rows`);
  } else {
    const L = { pre: 'P', after: 'A', night: 'N' }[kind];
    const expected = Object.keys(SESS_PCT).filter((t) => info.fmt[t][1] != null);
    ok('a split exists exactly for the funds that have a session print', info.splits.length === expected.length && info.splits.every((s) => expected.includes(s.sym)), info.splits.map((s) => s.sym).join());
    ok(`letter is ${L} on every split (Latin, not translated)`, info.splits.every((s) => s.letter === L), info.splits.map((s) => s.letter).join());
    ok('both sides use flFmt (daily, then session % vs regular last)', info.splits.every((s) => s.dTxt === info.fmt[s.sym][0] && s.xTxt === L + info.fmt[s.sym][1]), info.splits.map((s) => `${s.sym}:${s.dTxt}|${s.xTxt}`).join(' '));
    ok('funds with no print stay a plain .fl-pct (no split)', ['XLC', 'NECK'].every((t) => info.plain.some((p) => p.sym === t) && !info.splits.some((s) => s.sym === t)), info.plain.map((p) => p.sym).join());
    ok('every split is a hero split (column layout); no .fl-row splits remain', info.splits.every((s) => s.hero && s.fd === 'column') && info.rows.length === 0, JSON.stringify(info.splits.map((s) => s.fd)) + ` rows=${info.rows.length}`);
    ok('no clipping: capsule inside its row/card, halves not text-clipped, no horizontal page overflow', info.splits.every((s) => s.rS.r <= s.rSt.r + 0.5 && s.rS.l >= s.rSt.l - 0.5 && s.rS.r <= s.rP.r + 0.5 && s.rS.b <= s.rP.b + 0.5 && s.rS.t >= s.rP.t - 0.5 && !s.dClip && !s.xClip) && info.sw <= info.iw + 1, JSON.stringify(info.splits.filter((s) => !(s.rS.r <= s.rSt.r + 0.5 && s.rS.r <= s.rP.r + 0.5)).slice(0, 2)) + ` sw=${info.sw}/${info.iw}`);
    ok('capsule internals are LTR in both languages (daily left / top, session right / below)', info.splits.every((s) => s.dir === 'ltr' && (s.hero ? s.rD.t < s.rX.t && Math.abs(s.rD.l - s.rX.l) < 1 : s.rD.l < s.rX.l)), `${lang}`);
    const zero = info.splits.find((s) => s.sym === 'XLI');
    ok('0.00% session: no pos/neg class on .fl-split-x', zero && !/\b(pos|neg)\b/.test(zero.xCls) && zero.xTxt === L + '0.00%', zero && zero.xCls + ' ' + zero.xTxt);
    ok('colour classes follow the sign of each side', info.splits.filter((s) => s.sym === 'XLV').every((s) => /pos/.test(s.xCls) && /pos/.test(s.dCls)) && info.splits.filter((s) => s.sym === 'DRNZ').every((s) => /neg/.test(s.xCls) && /pos/.test(s.dCls)));
    ok('aria-label carries the session segment', info.splits.every((s) => s.ariaOk.endsWith(` ${L} ${info.fmt[s.sym][1]}`)), info.splits[0].ariaOk);
  }
  ok('no horizontal page overflow', info.sw <= info.iw + 1, `${info.sw}/${info.iw}`);
  // v358: a live quote refresh redraws the tiles (innerHTML swap) - the table scroll must survive it.
  const scrl = JSON.parse(await ev(`(()=>{ const T=window.__flTest, sc=document.querySelector('.fl-stage.up .fl-scroll');
    if(!sc) return JSON.stringify({skip:1});
    sc.scrollTop = sc.scrollHeight; const before = sc.scrollTop;
    const o = T.mq['XLI']; o.price = +(o.price*1.004).toFixed(4); T.drawEtf();   // visible text change, ranking unchanged
    const sc2 = document.querySelector('.fl-stage.up .fl-scroll');
    return JSON.stringify({before, after: sc2 ? sc2.scrollTop : -1}); })()`));
  ok('table scroll survives a live-refresh redraw', scrl.skip || (scrl.before > 0 && Math.abs(scrl.after - scrl.before) < 2), JSON.stringify(scrl));
  if (process.env.SHOT_DIR) { await ev(`document.querySelectorAll('.fl-scroll').forEach(e=>e.scrollTop=0);window.scrollTo(0,0);1`); await sleep(500); const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${OUT}/fund-list-${lang}-${vp.w}-${sess}.png`, Buffer.from(s.data, 'base64')); }
  const placement = `(()=>{ const g=document.querySelector('.fl-stages'), measure=c=>{const e=g?.querySelector(c);return e?e.getBoundingClientRect().x+e.getBoundingClientRect().width/2:null};
    const r=g?.getBoundingClientRect();return {up:measure('.up'),dn:measure('.dn'),mid:r?r.x+r.width/2:null,dir:getComputedStyle(document.documentElement).direction}; })()`;
  const both = await ev(placement);
  ok('both groups: Leaders physical left and Laggards physical right', both.up < both.mid && both.dn > both.mid && both.dir === (lang === 'he' ? 'rtl' : 'ltr'), JSON.stringify(both));
  const setDailySign = (sign) => ev(`(()=>{const T=window.__flTest;
    T.ETFS.forEach(t=>{const o=T.mq[t];o.price=o.prev*(1+${sign}*Math.abs(o.price/o.prev-1));});T.clearFundScrollDefer();T.drawEtf();return 1;})()`);
  await setDailySign(-1);
  const onlyDown = await ev(placement);
  ok('no Leaders: Laggards stays in its physical right slot', onlyDown.up === null && Math.abs(onlyDown.dn-both.dn)<1, JSON.stringify(onlyDown));
  if (process.env.SHOT_DIR) { await ev(`document.querySelectorAll('.fl-scroll').forEach(e=>e.scrollTop=0);window.scrollTo(0,0);1`); await sleep(500); const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(`${OUT}/fund-laggards-only-${lang}-${vp.w}-${sess}.png`, Buffer.from(s.data, 'base64')); }
  await setDailySign(1);
  const onlyUp = await ev(placement);
  ok('no Laggards: Leaders stays in its physical left slot', onlyUp.dn === null && Math.abs(onlyUp.up-both.up)<1, JSON.stringify(onlyUp));
  const noQuotes = await ev(`(()=>{const T=window.__flTest;
    T.ETFS.forEach(t=>{delete T.mq[t];});T.clearFundScrollDefer();T.drawEtf();
    return {stage:!!document.querySelector('.fl-stages'),missing:document.querySelectorAll('.fl-rows.na .fl-row').length,total:T.ETFS.length};})()`);
  ok('no quotes: no stage or placeholder, existing missing-quote rows remain', !noQuotes.stage && noQuotes.missing === noQuotes.total, JSON.stringify(noQuotes));
  // markup guard for the "no quote" row: flPctCell for a missing daily % is the plain dash, never a split
  const dash = await ev(`window.__flTest.flPctCell('XLI', null)`);
  ok('no-quote cell is an em dash, no split', /fl-pct/.test(dash) && !/fl-split/.test(dash) && dash.includes('\u2014'), dash);
  ok('no uncaught page exceptions', pageErrors.length === 0, pageErrors[0] || '');
  ch.kill(); await sleep(300);
}

const PORT = 8462;
const server = await serveHooked(PORT);
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
for (const lang of ['en', 'he']) for (const w of [360, 340]) for (const sess of ['reg', 'pre', 'after', 'night']) {
  if (ONLY.length && !ONLY.includes(`${lang}:${w}:${sess}`)) continue;
  await runCase({ w }, lang, sess);
}
server.close();
console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
