#!/usr/bin/env node
'use strict';

/**
 * Economic-calendar forecasts (צפי) from Federal Reserve model nowcasts.
 * Sources: Cleveland Fed Inflation Nowcasting + Atlanta Fed GDPNow (credited, non-commercial reuse).
 * These are model nowcasts, not analyst consensus; the UI labels them as such.
 *
 * This is the ONLY writer of צפי. The official-actuals job (econ-calendar.cjs) keeps צפי in its NEVER set.
 * Guards: never touches בפועל/קודם/הערה/הערה_en/טוב, never overwrites a forecast someone else entered,
 * freezes the value once the release time has passed, never deletes a value or a row.
 *
 * Usage: node scripts/econ-forecast.cjs [--file calendar.json] [--dry-run --out calendar.preview.json]
 *        [--report /tmp/econ-forecast.json] [--now ISO]
 * Exit code 0 even when sources fail (failures go into `skipped`); non-zero only on a programming error
 * or an invalid calendar.json.
 */

const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

globalThis.self = globalThis;
require(path.join(ROOT, 'content-language.js'));
const CL = globalThis.ContentLanguage;

const { createHttp } = require('./econ-calendar/http.cjs');
const { stringifyCalendar } = require('./econ-calendar/merge.cjs');
const { partsInZone, IL } = require('./econ-calendar/time.cjs');
const nowcast = require('./econ-calendar/sources/nowcast.cjs');

const AUTOMATION = 'savage-econ-forecast';
const HISTORY_KEY = 'היסטוריית_צפי';
const HISTORY_KEEP = 30;

// event_en -> [file ('month'|'year'), series name] for the Cleveland Fed nowcasts
const CLEVELAND_MAP = {
  'Consumer price index - monthly': ['month', 'CPI Inflation'],
  'Consumer price index - annual': ['year', 'CPI Inflation'],
  'Core consumer price index - monthly': ['month', 'Core CPI Inflation'],
  'Core consumer price index - annual': ['year', 'Core CPI Inflation'],
  'Headline PCE index - monthly (m/m)': ['month', 'PCE Inflation'],
  'Headline PCE index - annual (y/y)': ['year', 'PCE Inflation'],
  'Core PCE index - monthly (m/m)': ['month', 'Core PCE Inflation'],
  'Core PCE index - annual (y/y)': ['year', 'Core PCE Inflation'],
};
const GDP_EVENT = 'Real GDP (advance estimate)'; // GDPNow forecasts only the advance estimate, never the second/third

const EN_MONTH = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };

function parseArgs(argv) {
  const a = { dryRun: false, file: 'calendar.json', out: null, report: null, now: null };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--dry-run') a.dryRun = true;
    else if (x === '--file') a.file = argv[++i];
    else if (x === '--out') a.out = argv[++i];
    else if (x === '--report') a.report = argv[++i];
    else if (x === '--now') a.now = argv[++i];
  }
  return a;
}

/** One decimal always, '-0.0' shown as '0.0%'. */
function fmtNowcast(v) {
  let x = +(+v).toFixed(1);
  if (!Number.isFinite(x)) return null;
  if (x === 0) x = 0; // drop the sign of -0
  return x.toFixed(1) + '%';
}

/** Target month 'YYYY-MM' of a monthly row: first English month name in תקופה_en. */
function targetMonth(row) {
  const m = String(row['תקופה_en'] || '').match(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/i);
  if (!m) return null;
  const month = EN_MONTH[m[1].toLowerCase()];
  const [ry, rm] = String(row['תאריך']).split('-').map(Number);
  const year = month > rm ? ry - 1 : ry; // January release of "December" -> previous year
  return year + '-' + String(month).padStart(2, '0');
}

/** Target quarter 'YYYYQn' of a GDP row: /Q([1-4])/ in תקופה_en; Q4 released Jan-Mar belongs to the previous year. */
function targetQuarter(row) {
  const m = String(row['תקופה_en'] || '').match(/\bQ(?:uarter\s*)?([1-4])\b/i);
  if (!m) return null;
  const q = +m[1];
  const [ry, rm] = String(row['תאריך']).split('-').map(Number);
  const year = q === 4 && rm >= 1 && rm <= 3 ? ry - 1 : ry;
  return year + 'Q' + q;
}

/** Israel-local release instant from תאריך + שעה. */
function releaseInstant(row) {
  const d = String(row['תאריך'] || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const hm = /^\d{2}:\d{2}$/.test(String(row['שעה'] || '')) ? String(row['שעה']) : '00:00';
  const [y, mo, da] = d.split('-').map(Number);
  const [h, mi] = hm.split(':').map(Number);
  let guess = Date.UTC(y, mo - 1, da, h, mi, 0);
  for (let i = 0; i < 4; i++) {
    const p = partsInZone(new Date(guess), IL);
    const want = Date.UTC(y, mo - 1, da, h, mi, 0);
    const got = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, 0);
    guess += want - got;
  }
  return new Date(guess);
}

function isEmpty(v) { return v == null || String(v).trim() === ''; }
const ownForecast = (row) => row['אוטומציה']?.['צפי']?.by === AUTOMATION;
const ownForecastEn = (row) => {
  const slot = row['אוטומציה']?.['צפי_en'];
  return slot?.by === AUTOMATION && row['צפי_en'] === slot.last;
};

/** Find the nowcast value for a row, or null. */
function lookup(row, sources) {
  const ev = String(row['אירוע_en'] || '');
  if (CLEVELAND_MAP[ev]) {
    const [file, series] = CLEVELAND_MAP[ev];
    const src = file === 'month' ? sources.clevelandMonth : sources.clevelandYear;
    if (!src) return null;
    const key = targetMonth(row);
    if (!key) return null;
    const v = src.months[key] && src.months[key][series];
    if (v == null) return null;
    return { value: v, asof: src.asof, label: nowcast.CLEVELAND_LABEL, basis: nowcast.CLEVELAND_BASIS, credit: nowcast.CLEVELAND_CREDIT };
  }
  if (ev === GDP_EVENT) {
    const src = sources.gdpnow;
    if (!src) return null;
    const key = targetQuarter(row);
    if (!key || key !== src.quarter) return null;
    return { value: src.value, asof: src.asof, label: nowcast.GDPNOW_LABEL, basis: nowcast.GDPNOW_BASIS, credit: nowcast.GDPNOW_CREDIT };
  }
  return null;
}

/** Apply forecasts onto calendar rows. Returns { changed, report: { filled, updated, frozen, humanSkip } }. */
async function applyForecasts(rows, sources, { now = new Date() } = {}) {
  const report = { filled: 0, updated: 0, frozen: 0, humanSkip: 0 };
  let changed = 0;
  const nowIso = now.toISOString();

  for (const row of rows) {
    if (row['מדינה'] !== 'US') continue;
    const hit = lookup(row, sources);
    if (!hit) continue;
    if (!isEmpty(row['בפועל'])) continue;             // an official actual is never touched
    const rel = releaseInstant(row);
    if (rel && rel <= now) {                           // released: the value is frozen, never changed again
      if (ownForecast(row) && !isEmpty(row['צפי'])) report.frozen++;
      continue;
    }
    if (!isEmpty(row['צפי']) && !ownForecast(row)) { report.humanSkip++; continue; }  // a forecast someone else entered

    const value = fmtNowcast(hit.value);
    if (value == null) continue;
    const before = JSON.parse(JSON.stringify(row));
    const wasFresh = await CL.hashMatches('calendar', before);
    const prev = isEmpty(row['צפי']) ? null : String(row['צפי']);
    if (prev === value) continue;                       // unchanged

    row['צפי'] = value;
    row['מקור_צפי'] = hit.credit;
    row['מקור_צפי_תווית'] = hit.label;
    row['בסיס_צפי'] = hit.basis;
    if (!row['אוטומציה'] || typeof row['אוטומציה'] !== 'object') row['אוטומציה'] = {};
    const slot = row['אוטומציה']['צפי'] || {};
    if (isEmpty(row['צפי_en']) || ownForecastEn(row)) {
      row['צפי_en'] = value; // Model nowcasts are already formatted as Latin percentages.
      row['אוטומציה']['צפי_en'] = { by: AUTOMATION, last: value };
    }
    row['אוטומציה']['צפי'] = {
      by: AUTOMATION,
      source: hit.label,
      first: slot.first || value,
      last: value,
      first_at: slot.first_at || nowIso,
      updated_at: nowIso,
      asof: hit.asof,
    };
    if (prev !== value) {
      if (!Array.isArray(row[HISTORY_KEY])) row[HISTORY_KEY] = [];
      row[HISTORY_KEY].push({ value, asof: hit.asof, at: nowIso });
      row[HISTORY_KEY] = row[HISTORY_KEY].slice(-HISTORY_KEEP);
    }
    if (wasFresh) {
      row._translation = { en: { source_hash: await CL.sourceHash('calendar', row), schema_version: 1 } };
    }
    if (prev == null) report.filled++; else report.updated++;
    changed++;
  }
  return { changed, report };
}

async function run(argv = process.argv.slice(2), io = {}) {
  const args = parseArgs(argv);
  const log = io.log || ((m) => console.error(m));
  const now = io.now || (args.now ? new Date(args.now) : new Date());
  const file = path.resolve(args.file);

  let rows;
  try {
    rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(rows)) throw new Error('top level is not an array');
  } catch (e) {
    const err = new Error('invalid calendar file ' + file + ': ' + e.message);
    err.fatal = true;
    throw err;
  }

  const http = io.http || createHttp();
  const { sources, skipped } = await nowcast.ingest(http, { now });
  for (const s of skipped) log('econ-forecast: ' + s.source + ' skipped: ' + s.reason);

  const { changed, report } = await applyForecasts(rows, sources, { now });

  const out = args.out || (args.dryRun ? file.replace(/\.json$/, '.preview.json') : file);
  const full = {
    filled: report.filled,
    updated: report.updated,
    frozen: report.frozen,
    humanSkip: report.humanSkip,
    skipped,
    requests: (http.log || []).map((r) => ({ url: r.url, status: r.status, bytes: r.bytes })),
    dryRun: !!args.dryRun,
    out,
  };
  if (args.dryRun) {
    const text = stringifyCalendar(rows);
    JSON.parse(text); // validate before writing
    fs.writeFileSync(out, text);
    full.wrote = true;
  } else if (changed) {
    const text = stringifyCalendar(rows);
    JSON.parse(text); // validate before writing
    fs.writeFileSync(out, text);
    full.wrote = true;
  } else {
    full.out = file;
    full.wrote = false;
  }
  if (args.report) fs.writeFileSync(args.report, JSON.stringify(full, null, 2));
  return { rows, report: full, args };
}

if (require.main === module) {
  run().then(({ report }) => {
    console.log(JSON.stringify({
      filled: report.filled, updated: report.updated, frozen: report.frozen, humanSkip: report.humanSkip,
      wrote: report.wrote, out: report.out, skipped: report.skipped,
    }));
  }).catch((e) => {
    if (e.fatal) { console.error('::error::econ-forecast: ' + e.message); }
    else console.error('::error::econ-forecast: ' + (e && e.message));
    process.exitCode = 1;
  });
}

module.exports = { run, applyForecasts, fmtNowcast, targetMonth, targetQuarter, releaseInstant, lookup, AUTOMATION, CLEVELAND_MAP, GDP_EVENT };
