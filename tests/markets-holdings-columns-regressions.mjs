// CHANGE K regressions: Markets tab > fund holdings table (header .ecols.egrid + rows .wr.egrid).
// 1) The spark ("Today" / "היום") column is gone: no header cell, no .pc-s cell in the rows, and the
//    1D-bars prefetch that only fed those sparks (ETF_SPARK) is removed. Watchlist/portfolio sparks untouched.
// 2) Header labels are fully readable (no ellipsis) in EN and HE: Stock | Weight | Price | Daily / מניה | משקל | מחיר | יומי.
// 3) Every value sits under its header on one shared 5-track grid: Stock label and ticker share the left edge;
//    Weight %, weight bar, Price, Daily pill and the pre/after/night line are centred on their header label centre (<= 1px).
// 4) The daily pill keeps its 90px box (88 at <=340) and the ext line stays inside the Daily column.
// Offline and deterministic: the app is served from this repo, CNBC quotes/bars are stubbed with synthetic fixtures,
// other external requests are blocked. Synthetic data only - never real portfolio data.
// Usage: node tests/markets-holdings-columns-regressions.mjs   (SOURCE_ONLY=1 skips the browser part)
import assert from 'assert';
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
  NVDA: { last: 130, prev: 128, k: 1.005, name: 'NVIDIA Corp', cap: '3.2T', cap: '4.41T' },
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
const SESS = 'after';   // fixed after-hours clock in this test
// synthetic quotes: [last, prev, name, cap]
const Q = {
  SOXX:[131.93,137.60,'iShares Semiconductor ETF','15.2B'],
  AMD:[427.76,451.14,'Advanced Micro Devices','702B'],
  AVGO:[352.10,361.55,'Broadcom Inc','1.66T'],
  MU:[241.35,252.80,'Micron Technology','271B'],
  INTC:[41.22,40.35,'Intel Corporation','190B'],
  NVDA:[181.42,186.90,'NVIDIA Corp','4.41T'],
  TXN:[178.60,183.10,'Texas Instruments','163B'],
  ADI:[226.40,231.75,'Analog Devices','112B'],
  QCOM:[164.85,169.20,'Qualcomm','183B'],
  NXPI:[214.30,219.90,'NXP Semiconductors','54B'],
  MPWR:[912.50,934.10,'Monolithic Power Systems','44B'],
  KLAC:[1124.60,1150.30,'KLA Corp','148B'],
  MRVL:[92.15,95.40,'Marvell Technology','79B'],
  AMAT:[246.70,252.10,'Applied Materials','197B'],
  TSM:[288.35,296.40,'Taiwan Semiconductor Manufacturing','1.5T'],
  LRCX:[158.20,162.75,'Lam Research','200B'],
  SKHY:[62.40,64.05,'SK hynix ADR','-'],
  TER:[142.10,146.30,'Teradyne','23B'],
  MCHP:[66.85,68.20,'Microchip Technology','36B'],
  ALAB:[176.55,184.90,'Astera Labs','30B'],
  ON:[52.30,53.75,'ON Semiconductor','22B'],
  ENTG:[104.60,107.25,'Entegris','16B'],
  ASML:[1036.20,1061.40,'ASML Holding ADR','402B'],
  CRDO:[128.75,135.10,'Credo Technology','23B'],
  MTSI:[148.90,152.60,'MACOM Technology','11B'],
  CBRS:[38.20,39.85,'Cerebras Systems','9B'],
  TSEM:[96.45,99.10,'Tower Semiconductor','11B'],
  ASX:[11.85,12.05,'ASE Technology ADR','24B'],
  UMC:[8.42,8.61,'United Microelectronics ADR','21B'],
  STM:[26.70,27.35,'STMicroelectronics ADR','24B'],
  ARM:[142.30,148.55,'Arm Holdings ADR','151B'],
};
function qq(sym){ const s = String(sym).toUpperCase(); const m = Q[s]; if(m) return {last:m[0], prev:m[1], name:m[2], cap:m[3]}; let h=0; for(const c of s) h=(h*31+c.charCodeAt(0))>>>0; const last=40+(h%400); return {last, prev:+(last*1.012).toFixed(2), name:s, cap:''}; }
function quoteJson(symbolsParam){
  const syms = symbolsParam.split('|').map(s=>s.trim()).filter(Boolean);
  const arr = syms.map(s=>{ const m = qq(s), chg = m.last-m.prev;
    const o = { code:'0', symbol:s, name:m.name, last:m.last.toFixed(2), change:(chg>=0?'+':'')+chg.toFixed(2), change_pct:((chg/m.prev)*100).toFixed(2)+'%', previous_day_closing:m.prev.toFixed(2), currencyCode:'USD', curmktstatus: SESS==='after'?'POST_MKT':'REG_MKT', realTime:'true', last_time: LAST_D+(SESS==='after'?'T16:00:00.000-0500':'T13:00:00.000-0500'), mktcapView:m.cap||'', type:'STOCK' };
    if(SESS==='after'){ const ext = +(m.last*0.997).toFixed(2); o.ExtendedMktQuote = { type:'POST_MKT', last:ext.toFixed(2), change:(ext-m.last).toFixed(2), change_pct:((ext/m.last-1)*100).toFixed(2)+'%', last_time: LAST_D+'T17:30:00.000-0500', volume:'1,234,567' }; }
    return o; });
  return JSON.stringify({ FormattedQuoteResult:{ FormattedQuote: arr } });
}
function barsFor(sym, iv, from8, to8){
  const from = from8.slice(0,4)+'-'+from8.slice(4,6)+'-'+from8.slice(6,8), to = to8.slice(0,4)+'-'+to8.slice(4,6)+'-'+to8.slice(6,8);
  const m = qq(sym); let h=0; for(const c of String(sym)) h=(h*31+c.charCodeAt(0))>>>0;
  const days = [...weekdays(from, to)]; const out=[];
  if(iv==='1D' || iv==='1W' || iv==='1MO'){
    days.forEach((d,i)=>{ const t=i/Math.max(1,days.length-1); const c = m.prev + (m.last-m.prev)*t + Math.sin(i*1.7+h%7)*m.last*0.006;
      out.push({ tradeTimeinMills: etToUtcMs(d,16,0), tradeTime:d.replace(/-/g,''), open:+(c*0.998).toFixed(4), high:+(c*1.004).toFixed(4), low:+(c*0.995).toFixed(4), close:+c.toFixed(4), volume:1e6 }); });
    return out;
  }
  const step = iv==='1H'?60:iv==='30M'?30:iv==='15M'?15:iv==='10M'?10:5;
  for(const d of days){ const n = Math.floor(390/step); for(let i=0;i<n;i++){ const t=(i+1)/n; const c = m.prev + (m.last-m.prev)*t + Math.sin(i*0.9+h%5)*m.last*0.003;
    out.push({ tradeTimeinMills: etToUtcMs(d,9,30)+(i+1)*step*60000, tradeTime:d.replace(/-/g,''), open:+c.toFixed(4), high:+(c*1.001).toFixed(4), low:+(c*0.999).toFixed(4), close:+c.toFixed(4), volume:1e5 }); } }
  return out;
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
      if (fxh) { const rows = []; for (let d = fxh[2]; d <= fxh[3]; d = new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)) rows.push({ base: 'USD', quote: 'ILS', rate: 3.24, date: d });
        return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(JSON.stringify(rows)).toString('base64') }); }
      if (u.startsWith('https://api.frankfurter.dev/v1/latest')) return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(JSON.stringify({ amount: 1, base: 'USD', date: LAST_D, rates: { ILS: 3.24 } })).toString('base64') });
      if (u.startsWith('https://open.er-api.com/v6/latest/USD')) return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(JSON.stringify({ result: 'success', base_code: 'USD', rates: { ILS: 3.24 } })).toString('base64') });
      const q = u.match(/quote\.cnbc\.com\/[^?]*\?.*symbols=([^&]+)/);
      if (q) return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'access-control-allow-origin', value: '*' }], body: Buffer.from(quoteJson(decodeURIComponent(q[1]))).toString('base64') });
      if (u.startsWith('https://cdn.jsdelivr.net/npm/lightweight-charts') && fs.existsSync(LWC)) return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/javascript' }], body: fs.readFileSync(LWC).toString('base64') });
      if (u.startsWith('https://cdn.jsdelivr.net/npm/lightweight-charts')) return send('Fetch.continueRequest', { requestId: rid });   // no vendored copy: allow the pinned CDN build only
      const lg = u.match(/(?:assets\.parqet\.com\/logos\/symbol|financialmodelingprep\.com\/image-stock)\/([^?.\/]+)/);
      if (lg) { const f = '/workspace/redesign-mockup/logocache/' + decodeURIComponent(lg[1]).toUpperCase() + '.png';
        if (fs.existsSync(f)) return send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'image/png' }, { name: 'access-control-allow-origin', value: '*' }], body: fs.readFileSync(f).toString('base64') }); }
      return send('Fetch.failRequest', { requestId: rid, errorReason: 'InternetDisconnected' });
    }
    if (m.method === 'Runtime.exceptionThrown') pageErrors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300));
  });
  return send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
}
async function waitFor(ev, cond, tries = 60, gap = 400) { for (let i = 0; i < tries; i++) { try { if (await ev(cond)) return true; } catch (e) {} await sleep(gap); } return false; }



const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const en = fs.readFileSync(path.join(ROOT, 'i18n-en.js'), 'utf8');
const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
let fails = 0, passes = 0;
const ok = (name, cond, detail = '') => { if (cond) { passes++; console.log('PASS', name); } else { fails++; console.log('FAIL', name, detail); } };

// ---------- source checks ----------
const hdrOf = (src) => { const i = src.indexOf('ecols egrid'); if (i < 0) return ''; const j = src.indexOf('etf-rows', i); return src.slice(i, j < 0 ? i + 600 : j); };
const hdrHe = hdrOf(html), hdrEn = hdrOf(en);
const spans = (h) => (h.match(/<span/g) || []).length;
ok('HE header has 5 cells (logo, מניה, משקל, מחיר, יומי), no היום', spans(hdrHe) === 5 && !hdrHe.includes('היום') && hdrHe.includes('משקל'), hdrHe);
ok('EN header has 5 cells (logo, Stock, Weight, Price, Daily), no Today', spans(hdrEn) === 5 && !hdrEn.includes('Today') && hdrEn.includes('Weight'), hdrEn);
const rowFn = (() => { const i = html.indexOf('function etfRowHtml('); return html.slice(i, html.indexOf('\n// v110', i)); })();
ok('etfRowHtml renders no spark cell (.pc-s) and reads no 1D bar cache', !rowFn.includes('pc-s') && !rowFn.includes('instCache') && !rowFn.includes('sparkSvg'));
ok('nq (name-only) row template has no empty spark cell (HE + EN)', !/ui-0484[\s\S]{0,400}?pc-s/.test(html) && !/ui-0484[\s\S]{0,400}?pc-s/.test(en));
ok('spark-only 1D-bars prefetch for the ETF list removed (ETF_SPARK)', !html.includes('ETF_SPARK'));
ok('watchlist sparks untouched', html.includes('watchSparkHtml(it)'));
const css = (html.match(/<style id="markets-holdings-columns">[\s\S]*?<\/style>/) || [''])[0];
ok('CHANGE K style block present before </head>', css.length > 0 && html.indexOf(css) < html.indexOf('</head>'));
ok('5-track grid for header + rows: var(--k-lg) minmax(0,1fr) 54px 66px 100px, gap 6px', /#etfBody \.ecols\.egrid,\s*#etfBody \.wr\.egrid\{grid-template-columns:var\(--k-lg\) minmax\(0,1fr\) 54px 66px 100px;column-gap:6px\}/.test(css));
ok('row areas without the spark track: "lg nm ew p d"', css.includes('grid-template-areas:"lg nm ew p d" "lg cp ew p d"'));
ok('Daily pill + ext line centred', css.includes('#etfBody .wr.egrid>.pc-d{align-items:center!important}') && css.includes('#etfBody .wr.egrid>.pc-d>.xl{align-self:center!important}'));
ok('sw.js shell cache >= v396', Number((sw.match(/portfolio-shell-v(\d+)/) || [0, 0])[1]) >= 396);

// ---------- browser checks (headless Chrome, synthetic CNBC fixtures, after-hours clock so the ext line shows) ----------
const MEASURE = String.raw`(()=>{
  const hd = document.querySelector('#etfBody .ecols');
  const rows = [...document.querySelectorAll('#etfBody .etf-rows .wr.egrid')];
  if(!hd) return {err:'no header'};
  const R = e => { if(!e) return null; const r = e.getBoundingClientRect(); return {l:+r.left.toFixed(2), r:+r.right.toFixed(2), c:+((r.left+r.right)/2).toFixed(2), w:+r.width.toFixed(2)}; };
  const T = e => { if(!e) return null; const rg = document.createRange(); rg.selectNodeContents(e); const r = rg.getBoundingClientRect(); return {l:+r.left.toFixed(2), r:+r.right.toFixed(2), c:+((r.left+r.right)/2).toFixed(2), w:+r.width.toFixed(2)}; };
  const header = [...hd.children].map(e=>({text:e.textContent.trim(), box:R(e), text_:T(e), clip:e.scrollWidth > e.clientWidth + 0.5}));
  const out = rows.map(r=>{
    const g = sel => r.querySelector(':scope > ' + sel);
    const nm = g('.pc-n'), ew = g('.ew'), p = g('.pc-p'), d = g('.pc-d');
    const xl = d && d.querySelector('.xl');
    return { rowSym: r.dataset.es || 'nq', sparkCell: !!g('.pc-s'), spark: !!(g('.pc-s') && g('.pc-s').querySelector('svg')),
      sym: T(nm && nm.querySelector('.psym span')), weight: T(ew && ew.querySelector('b')), wbar: R(ew && ew.querySelector('.wbar')),
      price: T(p && p.querySelector('.wl-p')), pill: R(d && d.querySelector('b')), xl: xl && xl.textContent.trim() ? R(xl) : null,
      dCell: R(d), pCell: R(p), ewCell: R(ew), nmCell: R(nm) };
  });
  return { dir: document.documentElement.dir, lang: I18n.language, hdCols: getComputedStyle(hd).gridTemplateColumns, rowCols: rows[0] ? getComputedStyle(rows[0]).gridTemplateColumns : '', header, rows: out };
})()`;

async function runCase(width, lang) {
  const PORT = 18900 + Math.floor(Math.random() * 200);
  const srv = await serve(ROOT, PORT);
  const { ch, send, ev, handlers } = await chrome();
  const pageErrors = [];
  await armStubs(send, handlers, pageErrors);
  await send('Network.enable'); await send('Page.enable'); await send('Runtime.enable');
  await send('Network.setBypassServiceWorker', { bypass: true });
  await send('Emulation.setDeviceMetricsOverride', { width, height: 915, deviceScaleFactor: 2.625, mobile: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
try{ window.WebSocket = class { constructor(){ this.readyState=3; } send(){} close(){} addEventListener(){} removeEventListener(){} }; }catch(e){}
(()=>{ const FIXED = Date.parse('2026-12-07T22:30:00Z'); const RD = Date; class FD extends RD { constructor(...a){ if(a.length===0) super(FIXED); else super(...a); } static now(){ return FIXED; } } window.Date = FD; })();
localStorage.clear(); localStorage.setItem('portfolioTracker.theme','dark'); localStorage.setItem('portfolioTracker.language.v1','${lang}'); 1;` });
  await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/index.html` });
  await waitFor(ev, `document.readyState==='complete'`, 60, 400);
  await sleep(2500);
  await ev(`document.querySelector('button[data-tab="market"]').click()`); await sleep(800);
  await ev(`document.querySelector('#mktMode button[data-mm="etf"]').click()`); await sleep(1500);
  await ev(`(()=>{const b=document.querySelector('[data-etf="SOXX"]'); if(b) b.click(); return !!b})()`);
  await waitFor(ev, `document.querySelectorAll('#etfBody .ecols').length>=1 && document.querySelectorAll('#etfBody .wr.egrid').length>=5`, 40, 400);
  await sleep(3500);
  const m = await ev(MEASURE);
  ch.kill(); srv.close();
  return m;
}

const TOL = 1;
const tag = (w, l) => `${w}px ${l.toUpperCase()}`;
await (async () => {
if (process.env.SOURCE_ONLY !== '1') {
  for (const width of [412, 360, 320]) for (const lang of ['en', 'he']) {
    const m = await runCase(width, lang);
    const t = tag(width, lang);
    if (!m || m.err) { ok(`${t}: Markets fund holdings table rendered`, false, JSON.stringify(m)); continue; }
    const labels = m.header.map(h => h.text).filter(Boolean);
    const want = lang === 'en' ? ['Stock', 'Weight', 'Price', 'Daily'] : ['מניה', 'משקל', 'מחיר', 'יומי'];
    ok(`${t}: header labels exactly ${want.join(' | ')}`, JSON.stringify(labels) === JSON.stringify(want), JSON.stringify(labels));
    ok(`${t}: header labels not clipped`, m.header.every(h => !h.clip), JSON.stringify(m.header.map(h => [h.text, h.clip])));
    ok(`${t}: header and rows share one grid (${m.hdCols})`, m.hdCols === m.rowCols && m.hdCols.trim().split(/\s+/).length === 5, `rows: ${m.rowCols}`);
    ok(`${t}: no spark cell in any holdings row`, m.rows.every(r => !r.sparkCell && !r.spark));
    const H = {};
    for (const h of m.header) { if (want[0] === h.text) H.stock = h; else if (want[1] === h.text) H.weight = h; else if (want[2] === h.text) H.price = h; else if (want[3] === h.text) H.daily = h; }
    const worst = { stock: 0, weight: 0, wbar: 0, price: 0, pill: 0, xl: 0 };
    let xlN = 0, pillW = new Set(), xlInside = true;
    for (const r of m.rows) {
      if (H.stock && r.sym) worst.stock = Math.max(worst.stock, Math.abs(r.sym.l - H.stock.text_.l));
      if (H.weight && r.weight) worst.weight = Math.max(worst.weight, Math.abs(r.weight.c - H.weight.text_.c));
      if (H.weight && r.wbar) worst.wbar = Math.max(worst.wbar, Math.abs(r.wbar.c - H.weight.text_.c));
      if (H.price && r.price) worst.price = Math.max(worst.price, Math.abs(r.price.c - H.price.text_.c));
      if (H.daily && r.pill) { worst.pill = Math.max(worst.pill, Math.abs(r.pill.c - H.daily.text_.c)); pillW.add(Math.round(r.pill.w)); }
      if (H.daily && r.xl) { xlN++; worst.xl = Math.max(worst.xl, Math.abs(r.xl.c - H.daily.text_.c)); if (r.xl.l < r.dCell.l - 0.5 || r.xl.r > r.dCell.r + 0.5) xlInside = false; }
    }
    ok(`${t}: Stock label and ticker share the left edge (max ${worst.stock.toFixed(2)}px)`, worst.stock <= TOL);
    ok(`${t}: Weight % centred under Weight (max ${worst.weight.toFixed(2)}px)`, worst.weight <= TOL);
    ok(`${t}: weight bar centred under Weight (max ${worst.wbar.toFixed(2)}px)`, worst.wbar <= TOL);
    ok(`${t}: Price centred under Price (max ${worst.price.toFixed(2)}px)`, worst.price <= TOL);
    ok(`${t}: Daily pill centred under Daily (max ${worst.pill.toFixed(2)}px)`, worst.pill <= TOL);
    ok(`${t}: pre/after/night line present (${xlN} rows) and centred under Daily (max ${worst.xl.toFixed(2)}px)`, xlN > 0 && worst.xl <= TOL);
    ok(`${t}: ext line inside the Daily column`, xlInside);
    const wantPill = width <= 340 ? 88 : 90;
    ok(`${t}: daily pill box ${wantPill}px (same as other lists)`, pillW.size === 1 && pillW.has(wantPill), [...pillW].join(','));
  }
}
})();
console.log(`\n${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
