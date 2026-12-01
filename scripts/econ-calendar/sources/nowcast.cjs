'use strict';

// Federal Reserve model nowcasts used as the economic-calendar forecast (צפי).
// Legal, credited, non-commercial reuse:
//  - Federal Reserve Bank of Cleveland, Inflation Nowcasting (clevelandfed.org terms allow non-commercial reuse with credit)
//  - Federal Reserve Bank of Atlanta, GDPNow (personal/educational reproduction with attribution)
// These are MODEL NOWCASTS, not analyst consensus; the UI labels them as such.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const CLEVELAND_MONTH_URL = 'https://www.clevelandfed.org/-/media/files/webcharts/inflationnowcasting/nowcast_month.json';
const CLEVELAND_YEAR_URL = 'https://www.clevelandfed.org/-/media/files/webcharts/inflationnowcasting/nowcast_year.json';
const CLEVELAND_CREDIT = 'https://www.clevelandfed.org/indicators-and-data/inflation-nowcasting';
const GDPNOW_XLSX_URL = 'https://www.atlantafed.org/-/media/Project/Atlanta/FRBA/Documents/research-and-data/data/gdpnow/GDPTrackingModelDataAndForecasts.xlsx';
const GDPNOW_CREDIT = 'https://www.atlantafed.org/research-and-data/data/gdpnow';

const CLEVELAND_LABEL = 'Cleveland Fed nowcast';
const CLEVELAND_BASIS = 'Model nowcast (Federal Reserve Bank of Cleveland), not an analyst consensus';
const GDPNOW_LABEL = 'Atlanta Fed GDPNow';
const GDPNOW_BASIS = 'Model nowcast (Federal Reserve Bank of Atlanta GDPNow), not an analyst consensus';

const CLEVELAND_STALE_DAYS = 7;
const GDPNOW_STALE_DAYS = 21;

const DAY_MS = 864e5;

function ageDays(dateYmd, now) {
  return (Date.parse(now.toISOString()) - Date.parse(dateYmd + 'T00:00:00Z')) / DAY_MS;
}

/** FusionCharts JSON array; the file may start with a UTF-8 BOM. */
function parseNowcastJson(text) {
  const t = String(text || '').replace(/^\uFEFF/, '');
  const arr = JSON.parse(t);
  if (!Array.isArray(arr)) throw new Error('nowcast file is not a JSON array');
  return arr;
}

/** Normalize a FusionCharts subcaption ('2026-11' or '2013-7') to 'YYYY-MM'. */
function monthKey(subcaption) {
  const m = String(subcaption || '').trim().match(/^(\d{4})-(\d{1,2})$/);
  if (!m) return null;
  return m[1] + '-' + String(+m[2]).padStart(2, '0');
}

/** Last non-empty data[].value of a series, as a number, or null. */
function lastValue(series) {
  const data = (series && series.data) || [];
  for (let i = data.length - 1; i >= 0; i--) {
    const v = data[i] && data[i].value;
    if (v == null || String(v).trim() === '') continue;
    const n = Number(v);
    if (Number.isFinite(n)) return n;
    return null;
  }
  return null;
}

function hasActual(series) {
  const data = (series && series.data) || [];
  return data.some((d) => d && d.value != null && String(d.value).trim() !== '');
}

/**
 * Parse one Cleveland Fed nowcast file (month or year).
 * Returns { asof: 'YYYY-MM-DD', months: { 'YYYY-MM': { 'CPI Inflation': 0.24, ... } } }, or null when stale.
 * A month/series is dropped when the matching "Actual <series>" has any value: the official figure is out.
 */
function parseCleveland(text, { now = new Date(), staleDays = CLEVELAND_STALE_DAYS } = {}) {
  const arr = parseNowcastJson(text);
  let asof = null;
  const months = {};
  for (const o of arr) {
    const chart = (o && o.chart) || {};
    const comment = String(chart._comment || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(comment)) asof = comment; // array is chronological; keep the newest
    const key = monthKey(chart.subcaption);
    if (!key) continue;
    const bySeries = {};
    const actual = {};
    for (const s of o.dataset || []) {
      const name = String(s.seriesname || '');
      const am = name.match(/^Actual (.+)$/);
      if (am) actual[am[1]] = hasActual(s);
    }
    for (const s of o.dataset || []) {
      const name = String(s.seriesname || '');
      if (!name || /^Actual /.test(name)) continue;
      if (actual[name]) continue; // official figure already out for this month
      const v = lastValue(s);
      if (v != null) bySeries[name] = v;
    }
    if (Object.keys(bySeries).length) months[key] = bySeries;
  }
  if (!asof) throw new Error('no as-of date (_comment) in nowcast file');
  if (ageDays(asof, now) > staleDays) return null; // stale: keep old values
  return { asof, months };
}

/** Run gdpnow_extract.py on a downloaded xlsx and return { quarter: '2026Q4', asof: 'YYYY-MM-DD', value: 2.9 }. */
function parseGdpnowXlsx(xlsxPath, { now = new Date(), staleDays = GDPNOW_STALE_DAYS } = {}) {
  const script = path.join(__dirname, '..', 'gdpnow_extract.py');
  const out = execFileSync('python3', [script, xlsxPath], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const r = JSON.parse(out);
  if (!r || !/^\d{4}Q[1-4]$/.test(r.quarter || '') || !/^\d{4}-\d{2}-\d{2}$/.test(r.asof || '') || !Number.isFinite(+r.value)) {
    throw new Error('unexpected gdpnow_extract output');
  }
  if (ageDays(r.asof, now) > staleDays) return null; // stale: keep old values
  return { quarter: r.quarter, asof: r.asof, value: +r.value };
}

/**
 * Download and parse all nowcast sources. At most 3 requests per run.
 * A failing source is skipped (existing values are kept); HTTP 403/429 stops the rest of the run.
 * Returns { sources: { clevelandMonth, clevelandYear, gdpnow }, skipped: [{ source, reason, stop? }] }.
 */
async function ingest(http, opts = {}) {
  const now = opts.now || new Date();
  const skipped = [];
  const sources = { clevelandMonth: null, clevelandYear: null, gdpnow: null };

  const steps = [
    ['cleveland-month', CLEVELAND_MONTH_URL, async (buf) => parseCleveland(buf.toString('utf8'), { now })],
    ['cleveland-year', CLEVELAND_YEAR_URL, async (buf) => parseCleveland(buf.toString('utf8'), { now })],
    ['gdpnow', GDPNOW_XLSX_URL, async (buf) => {
      const tmp = '/tmp/gdpnow.xlsx';
      fs.writeFileSync(tmp, buf);
      return parseGdpnowXlsx(tmp, { now });
    }],
  ];

  for (const [name, url, parse] of steps) {
    if (http.isBlocked && http.isBlocked(url)) {
      skipped.push({ source: name, reason: 'stopped after HTTP 403/429' });
      continue;
    }
    try {
      const r = await http.get(url);
      const parsed = await parse(r.buf);
      if (parsed == null) skipped.push({ source: name, reason: 'stale source, existing values kept' });
      else if (name === 'cleveland-month') sources.clevelandMonth = parsed;
      else if (name === 'cleveland-year') sources.clevelandYear = parsed;
      else sources.gdpnow = parsed;
    } catch (e) {
      skipped.push({ source: name, reason: e.message, stop: e.code === 'HTTP_STOP' || e.code === 'HTTP_BLOCKED' });
    }
  }
  return { sources, skipped };
}

module.exports = {
  CLEVELAND_MONTH_URL, CLEVELAND_YEAR_URL, CLEVELAND_CREDIT, GDPNOW_XLSX_URL, GDPNOW_CREDIT,
  CLEVELAND_LABEL, CLEVELAND_BASIS, GDPNOW_LABEL, GDPNOW_BASIS,
  CLEVELAND_STALE_DAYS, GDPNOW_STALE_DAYS,
  parseNowcastJson, monthKey, lastValue, parseCleveland, parseGdpnowXlsx, ingest,
};
