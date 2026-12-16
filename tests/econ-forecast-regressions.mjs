// Economic-calendar forecasts (Fed model nowcasts): parsing, ownership guard, freezing, history, CLI.
// No network, no secrets, no portfolio data. Tiny fixtures under fixtures/econ-forecast/.
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
const require = createRequire(import.meta.url);
const ef = require('../scripts/econ-forecast.cjs');
const nowcast = require('../scripts/econ-calendar/sources/nowcast.cjs');
const merge = require('../scripts/econ-calendar/merge.cjs');

globalThis.self = globalThis;
require('../content-language.js');
const CL = globalThis.ContentLanguage;

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (!cond) { failed++; console.log('FAIL', name, detail); }
  else console.log('PASS', name);
};
const clone = (x) => JSON.parse(JSON.stringify(x));

const fixDir = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', 'econ-forecast');
const monthText = fs.readFileSync(path.join(fixDir, 'nowcast-month.json'), 'utf8');
const yearText = fs.readFileSync(path.join(fixDir, 'nowcast-year.json'), 'utf8');
const gdpXlsx = path.join(fixDir, 'gdpnow.xlsx');

const NOW = new Date('2026-11-29T12:00:00.000Z'); // 14:00 Israel
const CREDIT_CLEVE = 'https://www.clevelandfed.org/indicators-and-data/inflation-nowcasting';

const cpiRow = (over = {}) => ({
  'מזהה': 'c-9001', 'תאריך': '2026-12-10', 'שעה': '15:30', 'מדינה': 'US',
  'אירוע': 'מדד המחירים לצרכן - חודשי', 'אירוע_en': 'Consumer price index - monthly',
  'תקופה_en': 'November · monthly', ...over,
});

// --- parseCleveland ---
{
  const p = nowcast.parseCleveland(monthText, { now: NOW });
  ok('month fixture: as-of date', p.asof === '2026-11-27', p.asof);
  ok('month fixture: November CPI nowcast is the last non-empty value', p.months['2026-11']['CPI Inflation'] === 0.24, JSON.stringify(p.months['2026-11']));
  ok('month fixture: a month whose Actual is out is dropped', !('2026-10' in p.months));
  ok('BOM is stripped', nowcast.parseCleveland('\uFEFF' + monthText, { now: NOW }).asof === '2026-11-27');
  ok('stale _comment (> 7 days) -> source skipped (null)', nowcast.parseCleveland(monthText, { now: new Date('2026-12-10T00:00:00Z') }) === null);
  ok('monthKey pads single-digit months', nowcast.monthKey('2013-7') === '2013-07' && nowcast.monthKey('2026-11') === '2026-11');
}

// --- fmtNowcast ---
ok('fmtNowcast -0.0009 -> 0.0%', ef.fmtNowcast(-0.0009) === '0.0%');
ok('fmtNowcast integer keeps one decimal', ef.fmtNowcast(3) === '3.0%' && ef.fmtNowcast(0) === '0.0%');
ok('fmtNowcast 2.9019 -> 2.9%', ef.fmtNowcast(2.9018887248244636) === '2.9%');
ok('fmtNowcast -0.24 -> -0.2%', ef.fmtNowcast(-0.24) === '-0.2%');

// --- target month / quarter ---
ok('target month from תקופה_en', ef.targetMonth(cpiRow()) === '2026-11');
ok('year rollover: January release of December maps to previous year', ef.targetMonth(cpiRow({ 'תקופה_en': 'December · monthly', 'תאריך': '2027-01-13' })) === '2026-12');
ok('target quarter: Q4 released in January is the previous year', ef.targetQuarter({ 'תקופה_en': 'Q4 · annualized rate (q/q annualized)', 'תאריך': '2027-01-28' }) === '2026Q4');
ok('target quarter: Q3 released in October is the same year', ef.targetQuarter({ 'תקופה_en': 'Q3 · annualized rate (q/q annualized)', 'תאריך': '2026-10-29' }) === '2026Q3');

const sources = {
  clevelandMonth: nowcast.parseCleveland(monthText, { now: NOW }),
  clevelandYear: nowcast.parseCleveland(yearText, { now: NOW }),
  gdpnow: nowcast.parseGdpnowXlsx(gdpXlsx, { now: NOW }),
};

// --- gdpnow_extract on the fixture xlsx ---
ok('gdpnow fixture: quarter, asof, value', sources.gdpnow && sources.gdpnow.quarter === '2026Q4' && sources.gdpnow.asof === '2026-11-25' && Math.abs(sources.gdpnow.value - 2.9019) < 0.001, JSON.stringify(sources.gdpnow));
ok('stale GDPNow (> 21 days) -> skipped (null)', nowcast.parseGdpnowXlsx(gdpXlsx, { now: new Date('2027-01-01T00:00:00Z') }) === null);

// --- fills and guards ---
{
  const rows = [cpiRow()];
  const r = await ef.applyForecasts(rows, sources, { now: NOW });
  const row = rows[0];
  ok('CPI monthly row gets the Cleveland nowcast', row['צפי'] === '0.2%', row['צפי']);
  ok('credit URL and short label', row['מקור_צפי'] === CREDIT_CLEVE && row['מקור_צפי_תווית'] === 'Cleveland Fed nowcast');
  ok('basis says model nowcast, not consensus', row['בסיס_צפי'] === 'Model nowcast (Federal Reserve Bank of Cleveland), not an analyst consensus');
  ok('automation slot merged', row['אוטומציה']['צפי'].by === 'savage-econ-forecast' && row['אוטומציה']['צפי'].asof === '2026-11-27');
  ok('first fill is recorded in the history', Array.isArray(row['היסטוריית_צפי']) && row['היסטוריית_צפי'].length === 1 && row['היסטוריית_צפי'][0].value === '0.2%');
  ok('stats: one fill', r.report.filled === 1 && r.report.updated === 0);
}
{
  const rows = [cpiRow({ 'אירוע_en': 'Consumer price index - annual', 'תקופה_en': 'November · annual' })];
  await ef.applyForecasts(rows, sources, { now: NOW });
  ok('CPI annual row uses the year file', rows[0]['צפי'] === '3.0%', rows[0]['צפי']);
}
{
  const rows = [cpiRow({ 'בפועל': '0.4%' })];
  const r = await ef.applyForecasts(rows, sources, { now: NOW });
  ok('a row with an official actual is untouched', !('צפי' in rows[0]) && r.report.filled === 0);
}
{
  const own = { 'by': 'savage-econ-forecast', 'source': 'Cleveland Fed nowcast', 'first': '0.2%', 'last': '0.2%', 'first_at': '2026-11-20T00:00:00.000Z', 'updated_at': '2026-11-20T00:00:00.000Z', 'asof': '2026-11-20' };
  const rows = [cpiRow({ 'תאריך': '2026-11-26', 'צפי': '0.2%', 'אוטומציה': { 'צפי': own } })];
  const r = await ef.applyForecasts(rows, sources, { now: NOW });
  ok('released row is frozen and counted', rows[0]['צפי'] === '0.2%' && r.report.frozen === 1);
}
{
  const rows = [cpiRow({ 'צפי': '0.5%' })]; // human-entered, no automation slot
  const r = await ef.applyForecasts(rows, sources, { now: NOW });
  ok('a forecast someone else entered is kept and counted as human-skip', rows[0]['צפי'] === '0.5%' && r.report.humanSkip === 1);
}
{
  const own = { 'by': 'savage-econ-forecast', 'source': 'Cleveland Fed nowcast', 'first': '0.3%', 'last': '0.3%', 'first_at': '2026-11-20T00:00:00.000Z', 'updated_at': '2026-11-20T00:00:00.000Z', 'asof': '2026-11-20' };
  const rows = [cpiRow({ 'צפי': '0.3%', 'אוטומציה': { 'צפי': own } })];
  const r1 = await ef.applyForecasts(rows, sources, { now: NOW });
  ok('own earlier value updates to the new nowcast', rows[0]['צפי'] === '0.2%' && r1.report.updated === 1);
  ok('value change appends one history entry', rows[0]['היסטוריית_צפי'].length === 1 && rows[0]['היסטוריית_צפי'][0].value === '0.2%');
  const r2 = await ef.applyForecasts(rows, sources, { now: NOW });
  ok('same value again: no change, no new history entry', r2.changed === 0 && rows[0]['היסטוריית_צפי'].length === 1 && r2.report.updated === 0);
  ok('automation slot keeps the first value and updates the last', rows[0]['אוטומציה']['צפי'].first === '0.3%' && rows[0]['אוטומציה']['צפי'].last === '0.2%');
}
{
  const rows = [cpiRow({ 'תקופה_en': 'December · monthly', 'תאריך': '2027-01-13' })];
  await ef.applyForecasts(rows, sources, { now: NOW });
  ok('year rollover row fills from the December target month', rows[0]['צפי'] === '0.2%', rows[0]['צפי']);
}
{
  const rows = [cpiRow({ 'אירוע_en': 'Headline PCE index - monthly (m/m)', 'תקופה_en': 'December · monthly', 'תאריך': '2027-01-13' })];
  await ef.applyForecasts(rows, sources, { now: NOW });
  ok('-0.0009 nowcast is written as 0.0%', rows[0]['צפי'] === '0.0%', rows[0]['צפי']);
}
{
  const adv = { 'מזהה': 'c-9010', 'תאריך': '2027-01-28', 'שעה': '15:30', 'מדינה': 'US', 'אירוע_en': 'Real GDP (advance estimate)', 'תקופה_en': 'Q4 · annualized rate (q/q annualized)' };
  const second = { 'מזהה': 'c-9011', 'תאריך': '2027-02-25', 'שעה': '15:30', 'מדינה': 'US', 'אירוע_en': 'Real GDP (second estimate)', 'תקופה_en': 'Q4 · annualized rate (q/q annualized)' };
  const rows = [adv, second];
  await ef.applyForecasts(rows, sources, { now: NOW });
  ok('GDPNow fills the advance estimate of the matching quarter', rows[0]['צפי'] === '2.9%' && rows[0]['מקור_צפי_תווית'] === 'Atlanta Fed GDPNow' && rows[0]['מקור_צפי'] === 'https://www.atlantafed.org/research-and-data/data/gdpnow', rows[0]['צפי']);
  ok('the second estimate is never filled from GDPNow', !('צפי' in rows[1]));
}
{
  const otherQ = { 'מזהה': 'c-9012', 'תאריך': '2026-12-23', 'שעה': '15:30', 'מדינה': 'US', 'אירוע_en': 'Real GDP (advance estimate)', 'תקופה_en': 'Q3 · annualized rate (q/q annualized)' };
  const rows = [otherQ];
  await ef.applyForecasts(rows, sources, { now: NOW });
  ok('a different quarter is not filled', !('צפי' in rows[0]));
}

// --- forbidden fields and byte-identical actuals ---
{
  const rows = [cpiRow({ 'קודם': '0.3%', 'בפועל': '' }), cpiRow({ 'מזהה': 'c-9002', 'אירוע_en': 'Core consumer price index - monthly', 'קודם': '0.2%' })];
  const before = clone(rows);
  await ef.applyForecasts(rows, sources, { now: NOW });
  ok('no row gains הערה / הערה_en / טוב', rows.every((r) => !('הערה' in r) && !('הערה_en' in r) && !('טוב' in r)));
  ok('each generated forecast gets its English value', rows.every((r) => r['צפי_en'] && r['צפי_en'] === r['צפי']));
  const humanEn = cpiRow({ 'צפי_en': 'Human wording' });
  await ef.applyForecasts([humanEn], sources, { now: NOW });
  ok('a human English forecast value is preserved', humanEn['צפי_en'] === 'Human wording');
  ok('בפועל and קודם are byte-identical', rows.every((r, i) => JSON.stringify(r['בפועל']) === JSON.stringify(before[i]['בפועל']) && JSON.stringify(r['קודם']) === JSON.stringify(before[i]['קודם'])));
}

// --- translation seal ---
{
  const fresh = cpiRow();
  fresh._translation = { en: { source_hash: await CL.sourceHash('calendar', fresh), schema_version: 1 } };
  ok('fixture row starts translation-fresh', await CL.hashMatches('calendar', fresh));
  await ef.applyForecasts([fresh], sources, { now: NOW });
  ok('a fresh row is resealed after the change', await CL.hashMatches('calendar', fresh));
  const stale = cpiRow({ 'מזהה': 'c-9003' });
  stale._translation = { en: { source_hash: 'bogus', schema_version: 1 } };
  await ef.applyForecasts([stale], sources, { now: NOW });
  ok('a stale translation stays stale', stale._translation.en.source_hash === 'bogus');
}

// --- a failing source does not stop the others ---
{
  const fake = {
    log: [],
    isBlocked: () => false,
    async get(url) {
      if (url === nowcast.CLEVELAND_MONTH_URL) throw new Error('boom');
      const buf = url === nowcast.CLEVELAND_YEAR_URL ? Buffer.from(yearText) : fs.readFileSync(gdpXlsx);
      this.log.push({ url, status: 200, bytes: buf.length });
      return { status: 200, buf };
    },
  };
  const { sources: s2, skipped } = await nowcast.ingest(fake, { now: NOW });
  ok('a source that throws is skipped and the others still apply', s2.clevelandMonth === null && !!s2.clevelandYear && !!s2.gdpnow && skipped.some((x) => x.source === 'cleveland-month'), JSON.stringify(skipped));
  const rows = [cpiRow({ 'אירוע_en': 'Consumer price index - annual', 'תקופה_en': 'November · annual' })];
  await ef.applyForecasts(rows, s2, { now: NOW });
  ok('year-file row still fills', rows[0]['צפי'] === '3.0%');
}

// --- CLI end to end with an injected http (no network) ---
{
  const fake = {
    log: [],
    isBlocked: () => false,
    async get(url) {
      let buf;
      if (url === nowcast.CLEVELAND_MONTH_URL) buf = Buffer.from(monthText);
      else if (url === nowcast.CLEVELAND_YEAR_URL) buf = Buffer.from(yearText);
      else if (url === nowcast.GDPNOW_XLSX_URL) buf = fs.readFileSync(gdpXlsx);
      else throw new Error('unexpected url');
      this.log.push({ url, status: 200, bytes: buf.length });
      return { status: 200, buf };
    },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'econ-forecast-'));
  const cal = path.join(dir, 'calendar.json');
  fs.writeFileSync(cal, JSON.stringify([cpiRow(), { 'מזהה': 'c-0001', 'תאריך': '2026-11-25', 'מדינה': 'US', 'אירוע_en': 'Employment change - ADP weekly' }]));
  const out = path.join(dir, 'preview.json');
  const rep = path.join(dir, 'report.json');
  const r1 = await ef.run(['--file', cal, '--dry-run', '--out', out, '--report', rep], { http: fake, now: NOW, log: () => {} });
  ok('dry run fills and writes the preview, not the input', r1.report.filled === 1 && r1.report.wrote === true && fs.existsSync(out) && !JSON.parse(fs.readFileSync(cal, 'utf8'))[0]['צפי']);
  ok('report JSON has the required shape', (() => { const j = JSON.parse(fs.readFileSync(rep, 'utf8')); return 'filled' in j && 'updated' in j && 'frozen' in j && 'humanSkip' in j && Array.isArray(j.skipped) && Array.isArray(j.requests) && j.requests.length === 3; })());
  const preview = JSON.parse(fs.readFileSync(out, 'utf8'));
  ok('preview is valid JSON with the forecast', preview[0]['צפי'] === '0.2%');
  const r2 = await ef.run(['--file', out, '--report', rep], { http: fake, now: NOW, log: () => {} });
  ok('a second identical run changes nothing and does not rewrite the file', r2.report.filled === 0 && r2.report.updated === 0 && r2.report.wrote === false);
}

// --- HTTP 403 on the first request stops the run; nothing is written ---
{
  let blocked = null;
  const fake = {
    log: [],
    isBlocked: () => blocked,
    async get(url) {
      if (blocked) { const e = new Error('http blocked after 403'); e.code = 'HTTP_BLOCKED'; throw e; }
      const e = new Error('Stopped after HTTP 403 from ' + url + ' (no retry/workaround)');
      e.code = 'HTTP_STOP'; e.status = 403;
      blocked = { status: 403 };
      throw e;
    },
  };
  const { sources: s3, skipped: sk3 } = await nowcast.ingest(fake, { now: NOW });
  ok('HTTP 403 skips all three sources', s3.clevelandMonth === null && s3.clevelandYear === null && s3.gdpnow === null && sk3.length === 3, JSON.stringify(sk3));
  const rows = [cpiRow()];
  const before = JSON.stringify(rows);
  const r = await ef.applyForecasts(rows, s3, { now: NOW });
  ok('nothing is written after a 403', r.changed === 0 && JSON.stringify(rows) === before);
}

// --- the official-actuals job still protects צפי ---
{
  const row = { 'מזהה': 'c-0001', 'צפי': '' };
  ok("merge.mayWrite(row, 'צפי') still returns protected", merge.mayWrite(row, 'צפי', '0.2%').reason === 'protected');
  ok('צפי stays in the NEVER set', merge.NEVER.has('צפי'));
}

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log('\nAll econ-forecast regressions passed');
