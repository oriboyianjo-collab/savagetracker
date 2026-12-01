// Official ETF fund metrics (P/E, P/B, expense ratio, holdings count, AUM) from the issuers' own product files only.
// Writes holdings/etf-metrics.json and returns {netAssets} for fetch-issuer-holdings.cjs to merge into issuer.json
// (QQQ and VOO AUM; SPY AUM already comes from net-assets.cjs).
// Rules: a row is stored only when pe, pb, ter and holdingsCount are all present - otherwise the previous stored row
// is kept untouched. AUM is written to netAssets independently of the metrics row. One issuer's failure never fails
// the run and never erases last good data. No keys, no paid APIs, no portfolio data.
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
let XLSX = null; try{ XLSX = require('xlsx'); }catch(e){ /* installed in the workflow like fetch-issuer-holdings.cjs */ }

const UA_APP = 'Mozilla/5.0 (compatible; savage-tracker-etfmetrics)';
const UA_WEB = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const NOTE = 'Public ETF fund characteristics from official issuer files only. No portfolio data.';

const SSGA_URL = 'https://www.ssga.com/library-content/products/fund-data/etfs/us/spdr-product-data-us-en.xlsx';
const SSGA_PAGE = 'https://www.ssga.com/us/en/intermediary/etfs/state-street-spdr-sp-500-etf-trust-spy';
const INV_BASE = 'https://dng-api.invesco.com/cache/v1/accounts/en_US/shareclasses/';
const INV_QQQ_CUSIP = '46090E103';
const INV_CHARS_URL = `${INV_BASE}${INV_QQQ_CUSIP}?idType=cusip&productType=ETF&variationType=fundCharacteristics`;
const INV_PAGE = 'https://www.invesco.com/us/en/financial-products/etfs/invesco-qqq-trust-series-1.html';
const VOO_JSON_URL = 'https://workplace.vanguard.com/investments/product-details/fund/api/fundDetails?portIds=0968';
const VOO_PDF_URL = 'https://workplace.vanguard.com/assets/corp/fund_communications/pdf_publish/us-products/investment-profiles/0968.pdf';
const VOO_PAGE = 'https://investor.vanguard.com/investment-products/etfs/profile/voo';

const SSGA_PE_METHOD = 'FY1 forward, weighted harmonic average (issuer Price/Earnings Ratio FY1). Negative and positive outliers included.';
const SSGA_PB_METHOD = 'Weighted harmonic average of price / most recent reported book value.';
const INV_PE_METHOD = 'Weighted harmonic average of price / earnings per share, 12-month trailing (issuer fundCharacteristics priceToEarningsRatio).';
const INV_PB_METHOD = 'Weighted harmonic average of market price / book value.';
const VOO_PE_METHOD = 'Issuer investment-profile Equity Characteristics Price/earnings ratio (fund column).';
const VOO_PB_METHOD = 'Issuer investment-profile Equity Characteristics Price/book ratio (fund column).';

const MON = {jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stopHost = new Set();
const num = v => { if(typeof v === 'number') return Number.isFinite(v) ? v : null; const m = String(v == null ? '' : v).replace(/,/g,'').match(/-?\d+(?:\.\d+)?/); return m ? Number(m[0]) : null; };
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && Number.isFinite(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0,10) === d;
// "Nov 27 2026" / "Nov 27, 2026" / "November 30, 2026" / "2026-10-30" / "10/30/2026" -> ISO
function anyDate(t){ const s = String(t || '').trim();
  if(validDate(s)) return s;
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); if(m) return `${m[3]}-${m[1].padStart(2,'0')}-${m[2].padStart(2,'0')}`;
  m = s.match(/([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/); if(m && MON[m[1].toLowerCase()]) return `${m[3]}-${String(MON[m[1].toLowerCase()]).padStart(2,'0')}-${m[2].padStart(2,'0')}`;
  return null; }
const pct = v => { if(typeof v === 'number') return Number.isFinite(v) ? v : null; const m = String(v == null ? '' : v).match(/(-?\d+(?:\.\d+)?)\s*%?/); if(!m || !/-?\d/.test(v)) return null; return Number(m[1]); };
const money = s => { const m = String(s || '').match(/\$?\s*([\d,]+(?:\.\d+)?)\s*([BMK]?)\b/i); if(!m) return null; const k = {B:1e9, M:1e6, K:1e3, '':1}[(m[2] || '').toUpperCase()]; return Math.round(parseFloat(m[1].replace(/,/g,'')) * k); };
const findKey = (o, key) => { if(!o || typeof o !== 'object') return undefined; if(Object.prototype.hasOwnProperty.call(o, key)) return o[key]; for(const k of Object.keys(o)){ const v = findKey(o[k], key); if(v !== undefined) return v; } return undefined; };

async function get(url, { ms = 45000, headers = {} } = {}){
  const host = new URL(url).hostname;
  if(stopHost.has(host)) throw new Error('host ' + host + ' stopped for this run after a 403/429');
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try{
    const r = await fetch(url, { headers: { 'User-Agent': UA_APP, 'Accept': '*/*', ...headers }, signal: c.signal });
    if(r.status === 403 || r.status === 429){ stopHost.add(host); throw new Error('HTTP ' + r.status + ' (host stopped for this run)'); }
    if(!r.ok) throw new Error('HTTP ' + r.status);
    return Buffer.from(await r.arrayBuffer());
  } finally { clearTimeout(t); }
}

function pdfToText(buf){
  const f = path.join(os.tmpdir(), `etf-metrics-${process.pid}-${Date.now()}.pdf`);
  fs.writeFileSync(f, buf);
  try{ return execFileSync('pdftotext', ['-layout', f, '-'], { maxBuffer: 16 * 1024 * 1024 }).toString('utf8'); }
  finally { try{ fs.unlinkSync(f); }catch(e){} }
}

// --- SPY (and the full US SPDR lineup) from the official SSGA product-data workbook ---------------------------
// sheet_to_json(header:1) rows: row 2 is the header, data starts at row 4. Ticker cells may carry a ®.
function parseSsgaRows(rows){
  const out = {};
  if(!Array.isArray(rows) || rows.length < 4) return out;
  const norm = s => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9/]/g, '');
  const hdr = (rows[1] || []).map(norm);
  const col = name => hdr.indexOf(name);
  const C = { asOf: col('asof'), ticker: col('ticker'), gross: col('grossexpenseratio'), net: col('netexpenseratio'),
    aum: col('totalnetassets'), hold: col('numberofholdings'), pb: col('price/bookratio'), pe: col('price/earningsratiofy1') };
  if(C.ticker < 0 || C.pe < 0 || C.pb < 0) return out;
  for(let i = 3; i < rows.length; i++){
    const r = rows[i]; if(!Array.isArray(r)) continue;
    const t = String(r[C.ticker] || '').replace(/®/g, '').trim().toUpperCase();
    if(!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(t)) continue;
    const pe = num(r[C.pe]), pb = num(r[C.pb]);
    const gross = C.gross >= 0 ? pct(r[C.gross]) : null, net = C.net >= 0 ? pct(r[C.net]) : null;
    const ter = net != null && net > 0 ? net : gross;   // SSGA publishes "-" for Net when there is no waiver - use Gross (SPY)
    const holdingsCount = C.hold >= 0 ? num(r[C.hold]) : null;
    const asOf = C.asOf >= 0 ? anyDate(r[C.asOf]) : null;
    const aum = C.aum >= 0 ? money(r[C.aum]) : null;
    if(pe == null || pb == null || ter == null || ter < 0 || holdingsCount == null || holdingsCount <= 0) continue;
    const row = { pe, pb, ter, holdingsCount: Math.round(holdingsCount), issuer: 'SSGA (SPDR)', src: SSGA_URL, peMethod: SSGA_PE_METHOD, pbMethod: SSGA_PB_METHOD };
    if(asOf){ row.asOf = asOf; row.asOfTer = asOf; }
    if(aum && aum > 0){ row.aum = aum; if(asOf) row.asOfAum = asOf; }
    out[t] = row;
  }
  return out;
}

// --- QQQ from the official Invesco public product cache -------------------------------------------------------
// Per-fund valuation must use the CUSIP (idType=ticker on fundCharacteristics returns a shell of nulls).
// Holdings count is fundDetails totalNoOfHoldings (102); the holdings endpoint's totalNumberOfHoldings (106) counts
// cash/collateral/futures and is never read here.
function parseInvesco(chars, details, tickerDetails){
  const pe = num(findKey(chars, 'priceToEarningsRatio'));
  const pb = num(findKey(chars, 'priceToBookRatio'));
  const asOf = anyDate(findKey(chars, 'effectiveDate'));
  const holdingsCount = num(findKey(details, 'totalNoOfHoldings'));
  const aum = num(findKey(details, 'shareclassTotalNetAssets'));
  const asOfAum = anyDate(findKey(details, 'shareclassTotalNetAssetsEffectiveDate'));
  let ter = num(findKey(tickerDetails, 'feeValue'));
  if(ter == null) ter = num(findKey(details, 'feeValue'));
  if(ter != null && (ter <= 0 || ter > 5)) ter = null;   // sanity: an expense ratio outside (0, 5]% is not a fee value
  const row = { pe, pb, ter, holdingsCount: holdingsCount != null ? Math.round(holdingsCount) : null,
    issuer: 'Invesco', src: INV_CHARS_URL, peMethod: INV_PE_METHOD, pbMethod: INV_PB_METHOD };
  if(asOf) row.asOf = asOf;
  if(aum && aum > 0){ row.aum = Math.round(aum); if(asOfAum) row.asOfAum = asOfAum; }
  const netAsset = aum && aum > 0 ? { v: Math.round(aum), asOf: asOfAum || asOf || undefined, issuer: 'Invesco', src: INV_PAGE } : null;
  if(netAsset && !netAsset.asOf) delete netAsset.asOf;
  return { row, netAsset };
}

// --- VOO from the official Vanguard fundDetails JSON (expense) + investment-profile PDF (pe/pb/holdings/AUM) ----
// The JSON's assets.totalAssets ("1.7T") is the parent 500 Index Fund and benchmarkAnalytics is the index - never
// used. The ETF share-class figures come from the official PDF's fund (left) column.
function parseVanguard(json, text){
  let ter = null, asOfTer = null;
  try{
    const er = ((((json || {}).marketData || {}).body || {}).feeExpenses || [])[0];
    if(er && er.expenseRatio){ ter = pct(er.expenseRatio.percent); asOfTer = anyDate(er.expenseRatio.asOfDate); }
  }catch(e){}
  if(ter == null){ const er = findKey(json, 'expenseRatio'); if(er && typeof er === 'object'){ ter = pct(er.percent); asOfTer = anyDate(er.asOfDate); } }
  const s = String(text || '');
  const mPe = s.match(/Price\/earnings ratio\s+([\d.]+)x/i);
  const mPb = s.match(/Price\/book ratio\s+([\d.]+)x/i);
  const mHold = s.match(/Number of stocks\s+([\d,]+)\s+[\d,]+/i);
  // ETF share-class assets: "Assets (millions) $1,032,260" (profile) or "ETF total net assets $1,032,260 million"
  // (fact sheet). "Fund total net assets" is the parent fund and is never matched.
  const mAum = s.match(/(?:^|\n)\s*Assets \(millions\)\s+\$([\d,]+)/i) || s.match(/ETF total net assets\s+\$([\d,]+)\s*million/i);
  const mAsOf = s.match(/As of ([A-Z][a-z]+ \d{1,2}, \d{4})/);
  const pe = mPe ? Number(mPe[1]) : null, pb = mPb ? Number(mPb[1]) : null;
  const holdingsCount = mHold ? Number(mHold[1].replace(/,/g,'')) : null;
  const aum = mAum ? Math.round(Number(mAum[1].replace(/,/g,'')) * 1e6) : null;
  const asOf = mAsOf ? anyDate(mAsOf[1]) : null;
  const row = { pe, pb, ter, holdingsCount, issuer: 'Vanguard', src: VOO_PDF_URL, peMethod: VOO_PE_METHOD, pbMethod: VOO_PB_METHOD };
  if(asOf) row.asOf = asOf;
  if(asOfTer) row.asOfTer = asOfTer;
  if(aum && aum > 0){ row.aum = aum; if(asOf) row.asOfAum = asOf; }
  const netAsset = aum && aum > 0 ? { v: aum, issuer: 'Vanguard', src: VOO_PAGE } : null;
  if(netAsset && asOf) netAsset.asOf = asOf;
  return { row, netAsset };
}

// A row is stored only with pe, pb, ter and holdingsCount all present; otherwise the previous stored row survives.
function validRow(r){ return !!r && ['pe','pb','ter','holdingsCount'].every(k => typeof r[k] === 'number' && Number.isFinite(r[k])) && r.ter >= 0 && r.holdingsCount > 0; }
function mergeRow(prev, fresh){
  if(!validRow(fresh)) return prev || null;
  const row = { ...fresh };
  if(!(typeof row.aum === 'number' && Number.isFinite(row.aum) && row.aum > 0)){
    if(prev && typeof prev.aum === 'number'){ row.aum = prev.aum; if(prev.asOfAum) row.asOfAum = prev.asOfAum; }
    else { delete row.aum; delete row.asOfAum; }
  }
  return row;
}

module.exports = async function fetchEtfMetrics(root, log = console.log){
  const file = path.join(root, 'holdings', 'etf-metrics.json');
  let prev = { v: 1, generated: null, note: NOTE, d: {} };
  try{ const j = JSON.parse(fs.readFileSync(file, 'utf8')); if(j && j.d && typeof j.d === 'object') prev = j; }catch(e){}
  const fresh = {}, netAssets = {};

  try{
    if(!XLSX) throw new Error('xlsx module missing');
    const buf = await get(SSGA_URL, { ms: 60000 });
    const wb = XLSX.read(buf, { type: 'buffer' });
    const ws = wb.Sheets['Sheet1'] || wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true });
    const m = parseSsgaRows(rows);
    Object.assign(fresh, m);
    log('EM   SSGA', Object.keys(m).length, 'rows');
  }catch(e){ log('EM   SSGA error', e.message); }
  await sleep(1100);

  try{
    const h = { 'User-Agent': UA_WEB, 'Accept': 'application/json', 'Referer': 'https://www.invesco.com/' };
    const chars = JSON.parse((await get(INV_CHARS_URL, { headers: h })).toString('utf8'));
    await sleep(1100);
    const details = JSON.parse((await get(`${INV_BASE}${INV_QQQ_CUSIP}?idType=cusip&productType=ETF&variationType=fundDetails`, { headers: h })).toString('utf8'));
    await sleep(1100);
    const tickerDetails = JSON.parse((await get(`${INV_BASE}QQQ?idType=ticker&productType=ETF&variationType=fundDetails`, { headers: h })).toString('utf8'));
    const r = parseInvesco(chars, details, tickerDetails);
    fresh.QQQ = r.row;
    if(r.netAsset) netAssets.QQQ = r.netAsset;
    log('EM   Invesco QQQ ok');
  }catch(e){ log('EM   Invesco error', e.message); }
  await sleep(1100);

  try{
    const j = JSON.parse((await get(VOO_JSON_URL, { headers: { 'Accept': 'application/json' } })).toString('utf8'));
    await sleep(1100);
    const pdf = await get(VOO_PDF_URL, { ms: 90000 });
    const r = parseVanguard(j, pdfToText(pdf));
    fresh.VOO = r.row;
    if(r.netAsset) netAssets.VOO = r.netAsset;
    log('EM   Vanguard VOO ok');
  }catch(e){ log('EM   Vanguard error', e.message); }

  const d = { ...(prev.d || {}) };
  for(const t of Object.keys(fresh)){
    const merged = mergeRow(d[t], fresh[t]);
    if(merged) d[t] = merged;   // invalid fresh row -> previous row stays; first-run invalid -> no row at all
  }
  const changed = JSON.stringify(d) !== JSON.stringify(prev.d || {});
  if(changed || !fs.existsSync(file)){
    const out = { v: 1, generated: new Date().toISOString(), note: NOTE, d };
    fs.writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  }
  return { netAssets, changed };
};
module.exports._test = { parseSsgaRows, parseInvesco, parseVanguard, mergeRow, validRow, anyDate, money, pct };
