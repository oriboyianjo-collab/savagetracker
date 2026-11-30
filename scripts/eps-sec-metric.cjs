#!/usr/bin/env node
// Offline success metric for SEC-first EPS actuals (Ori brief 30.11.2026). Reads reports.json only: no network, no secrets.
// Usage: node scripts/eps-sec-metric.cjs [--file reports.json] [--today YYYY-MM-DD] [--days 14]
// Window: rows dated [today-days, today-1]; today defaults to the America/New_York date.
const fs = require('fs'), path = require('path');
const argv = process.argv.slice(2), opt = (f, d) => { const i = argv.indexOf('--' + f); return i >= 0 ? argv[i + 1] : d; };
const file = opt('file', path.join(__dirname, '..', 'reports.json'));
const nyToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const today = opt('today', nyToday()), days = +opt('days', 14);
const add = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const from = add(today, -days), to = add(today, -1);
const has = (v) => v != null && String(v).trim() !== '';
const rows = JSON.parse(fs.readFileSync(file, 'utf8')).filter((r) => String(r['תאריך']) >= from && String(r['תאריך']) <= to);
let withEps = 0, sec = 0, av = 0, other = 0, confNoEps = 0;
for (const r of rows) {
  if (!has(r['בפועל_EPS'])) { if (has(r['אימות_פרסום_SEC'])) confNoEps++; continue; }
  withEps++;
  const t = String(r['בסיס_בפועל_EPS'] || '') + ' | ' + String(r['מקור_בפועל_EPS'] || '');
  if (/company press release \((SEC 8-K|SEC 6-K)\)/.test(t)) sec++;
  else if (/Alpha Vantage/.test(t)) av++;
  else other++;
}
console.log(`window ${from}..${to} (today=${today}, ${days} days)`);
console.log(`n rows: ${rows.length}`);
console.log(`n with בפועל_EPS: ${withEps}`);
console.log(`n SEC (company press release, SEC 8-K / 6-K): ${sec}`);
console.log(`n AV (Alpha Vantage EARNINGS / street basis): ${av}`);
console.log(`n other: ${other}`);
console.log(`n SEC-confirmed with no EPS: ${confNoEps}`);
console.log(`SEC share = SEC / rows with EPS: ${withEps ? (100 * sec / withEps).toFixed(1) : '0.0'}%`);
