import fs from 'node:fs';import vm from 'node:vm';import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const req = createRequire(import.meta.url);
const T = req('../scripts/fetch-etf-metrics.cjs')._test;

// ---------- Parser fixtures (slim checked-in snapshots of the official files, values verified 1 Dec 2026) ----------
// SSGA product-data workbook, Sheet1 (header row 2, data from row 4; Ticker may carry ®). SPY row values as read live.
const SSGA_ROWS = [
 ['Past performance is not a reliable indicator...'],
 ['As of** ','Ticker','Name','ISIN','CUSIP','Inception Date','Gross Expense Ratio','* Net Expense Ratio','Asset Class','NAV','Total Net Assets','Number of Holdings','Price/Book Ratio','Price/Earnings Ratio FY1'],
 [null,null,null,null,null,null,null,null,null,null,null,null,null,null],
 ['Nov 27 2026','SPY®','State Street® SPDR® S&P 500® ETF Trust','US78462F1030','78462F103','Jan 22 1993','0.0945%','-','Equity','$728.14','$776,694.30 M','504','4.90','19.01'],
 ['Nov 27 2026','DGY®','Some SPDR fund with no PE','US00000X0000','00000X000','Jan 1 2020','0.50%','0.50%','Equity','$10.00','$100.00 M','50','-','-'],
];
const spy = T.parseSsgaRows(SSGA_ROWS);
assert.equal(spy.SPY.pe, 19.01);assert.equal(spy.SPY.pb, 4.90);
assert.equal(spy.SPY.ter, 0.0945, 'Gross TER used when Net is "-"');
assert.equal(spy.SPY.holdingsCount, 504);assert.equal(spy.SPY.aum, 776694300000);
assert.equal(spy.SPY.asOf, '2026-11-27');assert.equal(spy.SPY.asOfTer, '2026-11-27');assert.equal(spy.SPY.asOfAum, '2026-11-27');
assert.equal(spy.SPY.issuer, 'SSGA (SPDR)');assert.match(spy.SPY.peMethod, /FY1/);assert.match(spy.SPY.src, /ssga\.com/);
assert.equal(spy.DGY, undefined, 'row without pe/pb is never stored');

// Invesco product cache (CUSIP forms + ticker form for the fee). Decoy totalNumberOfHoldings 106 must never be read.
const INV_CHARS = {shareClass:{fundProfile:{priceToEarningsRatio:27.025326, forwardPriceToEarningsRatio:24.440542, priceToBookRatio:8.920263, effectiveDate:'2026-10-30'}}};
const INV_DETAILS = {fundDetails:{totalNoOfHoldings:102, totalNoOfHoldingsEffectiveDate:'2026-11-30', shareclassTotalNetAssets:462439640189.49, shareclassTotalNetAssetsEffectiveDate:'2026-11-30', totalNumberOfHoldings:106}};
const INV_TICKER = {fundDetails:{feesExpenses:{feeValue:0.18}}};
const qqq = T.parseInvesco(INV_CHARS, INV_DETAILS, INV_TICKER);
assert.equal(qqq.row.pe, 27.025326);assert.equal(qqq.row.pb, 8.920263);assert.equal(qqq.row.ter, 0.18);
assert.equal(qqq.row.holdingsCount, 102, 'fundDetails totalNoOfHoldings, not the 106 holdings-endpoint count');
assert.equal(qqq.row.aum, 462439640189);assert.equal(qqq.row.asOf, '2026-10-30');assert.equal(qqq.row.asOfAum, '2026-11-30');
assert.equal(qqq.row.issuer, 'Invesco');assert.match(qqq.row.peMethod, /12-month trailing/);
assert.deepEqual(qqq.netAsset, {v:462439640189, asOf:'2026-11-30', issuer:'Invesco', src:'https://www.invesco.com/us/en/financial-products/etfs/invesco-qqq-trust-series-1.html'});

// Vanguard fundDetails JSON (expense) + investment-profile PDF text (pe/pb/holdings/ETF AUM). Parent-fund decoys must not leak.
const VG_JSON = {marketData:{body:{feeExpenses:[{expenseRatio:{percent:'0.03', asOfDate:'2026-04-28'}}]}},
  investmentsData:{body:{assets:{totalAssets:{amount:'1.7T', asOfDate:'2026-10-31'}, shareClassAssets:{amount:'1.0T', asOfDate:'2026-10-31'}}, benchmarkAnalytics:{PERATIO:24.7}}}};
const VG_PDF_TEXT = `
As of September 30, 2026
Expense Ratio
  (as of 4/2026)                                              0.03%
Equity Characteristics                                                  S&P 500
                                           S&P 500          S&P 500
                                               ETF            Index
Number of stocks                               505              503
Median market cap                     $462.2 Billion   $462.2 Billion
Price/earnings ratio                          24.7x            24.7x
Price/book ratio                               5.3x             5.3x
Assets (millions)                                        $1,032,260
Fund total net assets                                  $1,732,017 million
`;
const voo = T.parseVanguard(VG_JSON, VG_PDF_TEXT);
assert.equal(voo.row.pe, 24.7);assert.equal(voo.row.pb, 5.3);assert.equal(voo.row.ter, 0.03);
assert.equal(voo.row.holdingsCount, 505, 'fund column, not the 503 index column');
assert.equal(voo.row.aum, 1032260000000, 'ETF share-class assets, not the parent fund $1,732,017M and not the rounded 1.0T/1.7T JSON strings');
assert.equal(voo.row.asOf, '2026-09-30');assert.equal(voo.row.asOfTer, '2026-04-28');assert.equal(voo.row.asOfAum, '2026-09-30');
assert.equal(voo.row.issuer, 'Vanguard');
assert.deepEqual(voo.netAsset, {v:1032260000000, issuer:'Vanguard', src:'https://investor.vanguard.com/investment-products/etfs/profile/voo', asOf:'2026-09-30'});

// Last-good retention and the never-partial-row invariant.
const prevRow = {pe:19.01, pb:4.9, ter:0.0945, holdingsCount:504, aum:776694300000, asOf:'2026-11-27', asOfAum:'2026-11-27', issuer:'SSGA (SPDR)'};
assert.equal(T.mergeRow(prevRow, {pe:20, pb:5}), prevRow, 'partial fresh row keeps previous complete row');
assert.equal(T.mergeRow(undefined, {pe:20, pb:5}), null, 'first-run partial fetch writes no row');
const noAum = T.mergeRow(prevRow, {pe:19.5, pb:4.8, ter:0.0945, holdingsCount:504, asOf:'2026-11-28', issuer:'SSGA (SPDR)'});
assert.equal(noAum.pe, 19.5);assert.equal(noAum.aum, 776694300000, 'AUM survives a metrics-only refresh');
assert.equal(T.validRow({pe:1, pb:1, ter:0, holdingsCount:1}), true);
assert.equal(T.validRow({pe:1, pb:1, ter:0.1, holdingsCount:0}), false);

// ---------- UI extraction (no network, no DOM) ----------
const s = fs.readFileSync('index.html','utf8');
const ids = {};
const I18n = {language:'he', register(){}, registerIds(v){Object.assign(ids, v)}, p(id, src){ return I18n.language==='en' && ids[id]!==undefined ? ids[id] : src; }, captureStatic(){}, applyStatic(){}, bind(){}};
const created = [];
const fakeEl = ()=>({id:'', style:{}, dataset:{}, children:[], hidden:false, append(...c){this.children.push(...c)}, replaceChildren(...c){this.children=[...c]}, querySelectorAll(){return []}, querySelector(){return null}, before(){}, textContent:'', dir:''});
const ctx = {
  I18n, console, isFinite, Number, String, Date, Math, JSON, RegExp, Array, Object,
  document:{_ids:{}, getElementById(id){return this._ids[id] || null}, createElement(){const e=fakeEl();created.push(e);return e}, head:{append(){}}},
  MutationObserver: class {observe(){}},
  fetch: ()=>new Promise(()=>{}),   // never resolves: no redraw loop in tests
  esc: s=>String(s).replaceAll('<','&lt;'),
  num: v=>v==null?null:Number(v),
  marketOf: ()=>'us',
  fmtPrice: v=>v==null?'--':String(v),
  fmtCap: v=>'$'+v,
  fmtDate: ds=>{ if(!ds) return ''; const [y,m,d]=ds.split('-'); return `${d}.${m}.${y}`; },
  detFmtN: (v,d)=>v==null||!isFinite(v)?'--':v.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d}),
  detFmtBig: v=>v==null||!isFinite(v)||v<=0?'--':String(v),
  detFmtDate: v=>{ const m=String(v||'').match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m?`${m[2]}.${m[1]}.${m[3]}`:'--'; },
  DET_DASH: '--',
  fundData: null, issData: null, emData: null, av3m: {}, av3mWin: {},
  instSheet: null, sheetSym: null,
  ib: (html,title)=>`<ib data-t="${title||''}">`,
  etfIssuer: ()=>Promise.resolve(null),
};
vm.createContext(ctx);
const slice = (a,b)=>s.slice(s.indexOf(a), s.indexOf(b));
// loader + helpers (ISS_URL..isFundDet) then the Details block (fundDate..drawDet)
const loaderEnd = s.indexOf('\n', s.indexOf('function isFundDet(it){'));
vm.runInContext(s.slice(s.indexOf('const ISS_URL ='), loaderEnd), ctx);
vm.runInContext(slice('const fundDate =', 'async function loadAv3m'), ctx);
vm.runInContext(fs.readFileSync('i18n-en.js','utf8'), ctx);

const SPY_ROW = {pe:19.01, pb:4.90, ter:0.0945, holdingsCount:504, aum:776694300000, asOf:'2026-11-27', asOfTer:'2026-11-27', asOfAum:'2026-11-27', issuer:'SSGA (SPDR)', src:'https://www.ssga.com/x', peMethod:'FY1 forward.', pbMethod:'Weighted harmonic.'};
const QQQ_ROW = {pe:27.025326, pb:8.920263, ter:0.18, holdingsCount:102, aum:462439640189, asOf:'2026-10-30', asOfAum:'2026-11-30', issuer:'Invesco', src:'https://x', peMethod:'12-month trailing.', pbMethod:'Book.'};
const VOO_ROW = {pe:24.7, pb:5.3, ter:0.03, holdingsCount:505, aum:1032260000000, asOf:'2026-09-30', asOfTer:'2026-04-28', asOfAum:'2026-09-30', issuer:'Vanguard', src:'https://x', peMethod:'Profile P/E.', pbMethod:'Profile P/B.'};
vm.runInContext(`emData = {v:1, generated:'2026-12-01T00:00:00Z', d:{SPY:${JSON.stringify(SPY_ROW)}, QQQ:${JSON.stringify(QQQ_ROW)}, VOO:${JSON.stringify(VOO_ROW)}}};
  issData = {netAssets:{SPY:{v:776694300000, asOf:'2026-11-27'}, QQQ:{v:462439640189, asOf:'2026-11-30'}, VOO:{v:1032260000000, asOf:'2026-09-30'}}};`, ctx);

const labels = rows => rows.map(r=>r[0]);
const COMPANY_ONLY = ['רווח למניה (EPS)','מכפיל רווח (TTM)','מכפיל רווח צפוי','רווח למניה צפוי','מכפיל מכירות (P/S)','הון עצמי למניה','Free Float','דוח הבא'];
const itSpy = {sec:true, type:'stock', sym:'SPY', cur:'USD'}, q = {price:700, prev:699, x:{}};

assert.equal(ctx.isFundDet(itSpy), true, 'portfolio SPY (type stock) with a metrics row is a fund');
let rows = ctx.detRows(itSpy, q);
assert.equal(rows.length, 16, 'fund grid: 16 cells');
const L = labels(rows);
for(const l of ['מכפיל רווח (קרן)','מכפיל הון (קרן)','דמי ניהול','מספר החזקות']) assert.ok(L.includes(l), 'fund label ' + l);
for(const l of COMPANY_ONLY) assert.ok(!L.includes(l), 'no company cell ' + l);
const cell = (rows, l) => rows.find(r=>r[0]===l)[1];
assert.equal(cell(rows,'מכפיל רווח (קרן)')[0], '19.01x');
assert.equal(cell(rows,'מכפיל הון (קרן)')[0], '4.90x');
assert.equal(cell(rows,'דמי ניהול')[0], '0.0945%');
assert.equal(cell(rows,'מספר החזקות')[0], '504');
assert.ok(String(cell(rows,'מכפיל רווח (קרן)')[1]).includes('27.11.2026'), 'as-of small line under the value');
assert.equal(cell(rows,'מכפיל רווח (קרן)')[3], 1, 'fund cells opt into the sub line');
assert.match(cell(rows,'מכפיל רווח (קרן)')[2].tip, /FY1 forward/, 'methodology in the ⓘ sheet');
assert.match(cell(rows,'מכפיל רווח (קרן)')[2].tip, /SSGA \(SPDR\)/, 'issuer in the ⓘ sheet');

rows = ctx.detRows({sec:true, type:'stock', sym:'QQQ', cur:'USD'}, q);
assert.equal(cell(rows,'מכפיל רווח (קרן)')[0], '27.03x', 'full precision stored, rounded for display');
assert.equal(cell(rows,'דמי ניהול')[0], '0.18%');assert.equal(cell(rows,'מספר החזקות')[0], '102');
assert.match(cell(rows,'מכפיל רווח (קרן)')[2].tip, /12-month trailing/, 'QQQ ⓘ says trailing, not FY1');
assert.ok(String(cell(rows,'שווי שוק')[0]).startsWith('$462439640189'), 'capCell uses the merged netAssets.QQQ');

rows = ctx.detRows({sec:true, type:'etf', sym:'VOO', cur:'USD'}, q);
assert.equal(cell(rows,'מכפיל רווח (קרן)')[0], '24.70x');assert.equal(cell(rows,'דמי ניהול')[0], '0.03%');
assert.ok(String(cell(rows,'דמי ניהול')[1]).includes('28.04.2026'), 'TER as-of uses asOfTer when it differs');
assert.ok(String(cell(rows,'מכפיל רווח (קרן)')[1]).includes('30.09.2026'));

// Unknown US ETF: fund cells as '--', no throw, muted no-data line.
rows = ctx.detRows({sec:true, type:'etf', sym:'ZZZZ', cur:'USD'}, q);
assert.equal(rows.length, 16);assert.equal(cell(rows,'מכפיל רווח (קרן)')[0], '--');assert.equal(cell(rows,'מספר החזקות')[0], '--');
let g = Object.assign(fakeEl(), {children: rows.map(()=>fakeEl())});
created.length = 0;
ctx.detailFinancialProvenance({sec:true, type:'etf', sym:'ZZZZ', cur:'USD'}, g);
let n = created.find(e=>e.id==='detailReportProvenance');
assert.ok(n);assert.equal(n.children[0].textContent, 'אין עדיין נתוני קרן מהמנפיק');

// Fund provenance line replaces the company unverified-report banner.
created.length = 0;
ctx.detailFinancialProvenance(itSpy, Object.assign(fakeEl(), {children: ctx.detRows(itSpy,q).map(()=>fakeEl())}));
n = created.find(e=>e.id==='detailReportProvenance');
const bannerText = n.children.map(c=>c.textContent).join('\n');
assert.match(bannerText, /נתוני קרן נכון ל־27\.11\.2026 · SSGA \(SPDR\)/);
assert.match(bannerText, /קובץ רשמי של המנפיק/);
assert.ok(!/תקופת הדוח לא אומתה|אין כרגע נתוני דוח מאומתים/.test(bannerText), 'no company unverified-report banner on a fund');

// AAPL: a plain company keeps the company cells and the company banner.
const itAapl = {sec:true, type:'stock', sym:'AAPL', cur:'USD'};
assert.equal(ctx.isFundDet(itAapl), false);
rows = ctx.detRows(itAapl, q);
assert.equal(rows.length, 21, 'company grid unchanged');
for(const l of ['רווח למניה (EPS)','מכפיל רווח (TTM)','מכפיל מכירות (P/S)','דוח הבא']) assert.ok(labels(rows).includes(l), 'company cell ' + l);
assert.ok(!labels(rows).includes('מכפיל רווח (קרן)'));
created.length = 0;
ctx.detailFinancialProvenance(itAapl, Object.assign(fakeEl(), {children: rows.map(()=>fakeEl())}));
n = created.find(e=>e.id==='detailReportProvenance');
assert.match(n.children.map(c=>c.textContent).join('\n'), /תקופת הדוח לא אומתה/, 'company banner intact for AAPL');

// English labels wired through I18n.p + i18n-en.js.
I18n.language = 'en';
rows = ctx.detRows(itSpy, q);
for(const l of ['P/E (fund)','P/B (fund)','Expense ratio','Holdings']) assert.ok(labels(rows).includes(l), 'EN label ' + l);
created.length = 0;
ctx.detailFinancialProvenance(itSpy, Object.assign(fakeEl(), {children: rows.map(()=>fakeEl())}));
n = created.find(e=>e.id==='detailReportProvenance');
assert.match(n.children.map(c=>c.textContent).join('\n'), /Fund data as of 27\.11\.2026 · SSGA \(SPDR\)/);
I18n.language = 'he';
for(const k of ['ui-1607','ui-1608','ui-1609','ui-1610','ux-0745','ux-0746','ux-0747','ux-0748']) assert.ok(ids[k], 'i18n-en.js registers ' + k);

// drawDet: funds keep the 3-column grid; the as-of small line is opt-in only (existing cells unchanged).
assert.match(s, /det-co', !!\(it\.sec && it\.type==='stock' && !it\.y && !naInfo\(it\) && !emInfo\(it\)\)/);
assert.match(s, /const \[val, sub, t, showSub\] = v/);
assert.match(s, /\$\{showSub && sub \? `<small>\$\{sub\}<\/small>` : ''\}/);
assert.ok(!s.includes("EM_URL = 'holdings/etf-metrics.json';") === false, 'loader present');
assert.ok(!fs.readFileSync('sw.js','utf8').includes('etf-metrics.json'), 'etf-metrics.json not in the sw SHELL list');

// ---------- Generated files: shape + hygiene (no keys, no portfolio data) ----------
const em = JSON.parse(fs.readFileSync('holdings/etf-metrics.json','utf8'));
assert.deepEqual(Object.keys(em), ['v','generated','note','d']);
assert.equal(em.note, 'Public ETF fund characteristics from official issuer files only. No portfolio data.');
for(const [t, r] of Object.entries(em.d)){
  assert.ok(T.validRow(r), t + ' row complete (pe/pb/ter/holdingsCount)');
  for(const k of Object.keys(r)) assert.ok(['pe','pb','ter','holdingsCount','aum','asOf','asOfTer','asOfAum','issuer','src','peMethod','pbMethod'].includes(k), t + '.' + k + ' is a known field');
}
for(const t of ['SPY','QQQ','VOO']) assert.ok(em.d[t], 'generated file has ' + t);
assert.equal(em.d.SPY.pe, 19.01);assert.equal(em.d.QQQ.holdingsCount, 102);assert.equal(em.d.VOO.aum, 1032260000000);
const iss = JSON.parse(fs.readFileSync('holdings/issuer.json','utf8'));
assert.equal(iss.netAssets.QQQ.v, 462439640189);assert.equal(iss.netAssets.VOO.v, 1032260000000);
for(const f of ['scripts/fetch-etf-metrics.cjs', 'holdings/etf-metrics.json']){
  const txt = fs.readFileSync(f,'utf8');
  assert.ok(!/api[_-]?key|secret|password|bearer/i.test(txt), f + ' carries no key material');
  assert.ok(!/watchlist|positions|holdings of the user/i.test(txt), f + ' carries no portfolio data');
}

// Every inline script still parses.
for(const m of s.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi))if(!/src=|type="(?:module|application\/json|importmap)"/.test(m[1]))new vm.Script(m[2]);
console.log('PASS etf metrics: parsers (SSGA Gross-TER fallback, Invesco 102-not-106, Vanguard ETF-not-parent AUM), last-good retention, fund cells + as-of/ⓘ/provenance HE+EN, AAPL unchanged, unknown-ETF dashes, hygiene, all inline syntax');
