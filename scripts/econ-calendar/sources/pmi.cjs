'use strict';

/**
 * ISM and S&P Global US PMI: schedule rows + official links only.
 * Their index values are proprietary: never write בפועל, קודם, צפי or numeric notes,
 * never copy a stored figure forward, never parse report bodies for numbers.
 * Dates come from the official calendar pages when parseable; otherwise from the
 * documented publication rules (see brief ST-CAL-A2E):
 *   ISM Manufacturing: first business day of the month, 10:00 ET.
 *   ISM Services:      third business day of the month, 10:00 ET.
 *   S&P US Manufacturing PMI (final): first working day, 14:45 UTC.
 *   S&P US Services + Composite (final): third working day, 14:45 UTC.
 * One request per page, no retries. On HTTP 403/429 the shared client stops
 * (HTTP_STOP): rule dates are NOT used after a stop and no rows from the stopped
 * page onward are written (an S&P stop still keeps the ISM rows fetched before it).
 * An unparseable 200 page may still fall back to the documented rule dates,
 * with a skipped[] reason recording what happened.
 */

const { byId } = require('../catalog.cjs');
const { candidate, inRange, periodFromYm } = require('./util.cjs');
const { etWallToIsrael, icsUtcToIsrael, monthNameEn, periodMonthly } = require('../time.cjs');

const ISM_CAL = 'https://www.ismworld.org/supply-management-news-and-reports/reports/rob-report-calendar/';
const ISM_MFG_LINK = 'https://www.ismworld.org/supply-management-news-and-reports/reports/ism-pmi-reports/pmi/';
const ISM_SVCS_LINK = 'https://www.ismworld.org/supply-management-news-and-reports/reports/ism-pmi-reports/services/';
const SPG_CAL = 'https://www.pmi.spglobal.com/Public/Release/ReleaseDates';

const MON = { january:1,february:2,march:3,april:4,may:5,june:6,july:7,august:8,september:9,october:10,november:11,december:12 };
const MON3 = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12 };

function pad(n) { return String(n).padStart(2, '0'); }

/** Nth business day (Mon-Fri) of a month. No holiday calendar: noted in the report. */
function nthBusinessDay(year, month, n) {
  let count = 0;
  for (let d = 1; d <= 31; d++) {
    const dt = new Date(Date.UTC(year, month - 1, d));
    if (dt.getUTCMonth() !== month - 1) break;
    const wd = dt.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    count++;
    if (count === n) return `${year}-${pad(month)}-${pad(d)}`;
  }
  return null;
}

/** Months (as {year, month}) overlapping [from, to], plus their report (=previous) month. */
function releaseMonths(from, to) {
  const out = [];
  let y = +from.slice(0, 4), m = +from.slice(5, 7);
  const endY = +to.slice(0, 4), endM = +to.slice(5, 7);
  for (let i = 0; i < 24; i++) {
    out.push({ year: y, month: m });
    if (y === endY && m === endM) break;
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

function prevMonth(year, month) {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}

/** Parse "Manufacturing ... December 1, 2026" style lines from the ISM calendar page. */
function parseIsmCalendar(html) {
  const text = String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&ndash;/g, '-').replace(/&#174;/g, '').replace(/\s+/g, ' ');
  const find = (kind) => {
    const rx = kind === 'mfg'
      ? /Manufacturing[\s\S]{0,160}?((January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2}))/gi
      : /Services[\s\S]{0,160}?((January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2}))/gi;
    const out = [];
    let m;
    while ((m = rx.exec(text))) {
      out.push(`${m[4]}-${pad(MON[m[2].toLowerCase()])}-${pad(+m[3])}`);
    }
    return out;
  };
  return { mfg: find('mfg'), svcs: find('svcs') };
}

/** Parse "US Manufacturing PMI ... 1 Dec 2026" style lines from the S&P ReleaseDates page. US rows only. */
function parseSpgCalendar(html) {
  const text = String(html || '').replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  const out = { mfg: [], svcs: [], comp: [] };
  // "US Manufacturing PMI ... 1 Dec 2026" or "1 Dec 2026 ... US Manufacturing PMI"
  const rx = /US\s+(Manufacturing|Services|Composite|Whole[- ]Economy)\s+PMI[^A-Za-z0-9]{0,120}?((\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(20\d{2}))/gi;
  let m;
  while ((m = rx.exec(text))) {
    const kind = /manufacturing/i.test(m[1]) ? 'mfg' : /services/i.test(m[1]) ? 'svcs' : 'comp';
    out[kind].push(`${m[5]}-${pad(MON3[m[4].toLowerCase().slice(0, 3)])}-${pad(+m[3])}`);
  }
  const rx2 = /((\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(20\d{2}))[^A-Za-z0-9]{0,120}?US\s+(Manufacturing|Services|Composite|Whole[- ]Economy)\s+PMI/gi;
  while ((m = rx2.exec(text))) {
    const kind = /manufacturing/i.test(m[5]) ? 'mfg' : /services/i.test(m[5]) ? 'svcs' : 'comp';
    out[kind].push(`${m[4]}-${pad(MON3[m[3].toLowerCase().slice(0, 3)])}-${pad(+m[2])}`);
  }
  return out;
}

function pickDate(parsed, ruleDate, from, to) {
  // Trust a parsed official date near the rule date (+-12 days covers holiday shifts);
  // anything further away is a mis-parse and the documented rule wins.
  const near = (parsed || []).find((d) => Math.abs((new Date(d) - new Date(ruleDate)) / 864e5) <= 12);
  return near || ruleDate;
}

async function ingest(http, { from, to, lookbackFrom, log = () => {} }) {
  const out = [];
  const skipped = [];
  const dateMin = lookbackFrom || from;

  let ismParsed = null, spgParsed = null;
  try {
    const html = await http.getText(ISM_CAL);
    ismParsed = parseIsmCalendar(html);
    if (!ismParsed.mfg.length && !ismParsed.svcs.length) {
      skipped.push({ source: 'ism-calendar', reason: 'calendar page not parseable (login wall or layout change); documented rule dates used' });
    }
  } catch (e) {
    log(`ISM calendar fetch skipped: ${e.message}`);
    if (e.code === 'HTTP_STOP' || e.code === 'HTTP_BLOCKED') {
      skipped.push({ source: 'ism-calendar', reason: `${e.message}; stopped, no ISM rows written` });
      return { candidates: out, skipped };
    }
    skipped.push({ source: 'ism-calendar', reason: `${e.message}; documented rule dates used` });
  }
  let spgStopped = false;
  try {
    const res = await http.get(SPG_CAL);   // no allowStatuses: a 403/429 must stop the client, never fall through to rule dates
    if (res.status === 200) {
      spgParsed = parseSpgCalendar(res.text());
      if (!spgParsed.mfg.length && !spgParsed.svcs.length && !spgParsed.comp.length) {
        skipped.push({ source: 'spg-calendar', reason: 'ReleaseDates page not parseable; documented rule dates used' });
      }
    } else {
      skipped.push({ source: 'spg-calendar', reason: `ReleaseDates page answered HTTP ${res.status}; documented rule dates used` });
    }
  } catch (e) {
    log(`S&P Global calendar fetch skipped: ${e.message}`);
    if (e.code === 'HTTP_STOP' || e.code === 'HTTP_BLOCKED') {
      // 403/429: no rule-date fallback for S&P - but ISM rows already fetched above still stand.
      skipped.push({ source: 'spg-calendar', reason: `${e.message}; stopped, no S&P rows written` });
      spgStopped = true;
    } else {
      skipped.push({ source: 'spg-calendar', reason: `${e.message}; documented rule dates used` });
    }
  }

  const ismMfg = byId('ism-mfg'), ismSvcs = byId('ism-svcs');
  const spgMfg = byId('spg-mfg-final'), spgSvcs = byId('spg-svcs-final'), spgComp = byId('spg-comp-final');

  for (const { year, month } of releaseMonths(dateMin, to)) {
    const rep = prevMonth(year, month);
    const repYm = `${rep.year}-${pad(rep.month)}`;
    const repMonthEn = monthNameEn(rep.month).toLowerCase();

    // ISM: first / third business day, 10:00 ET.
    for (const [entry, n, kind, linkBase] of [[ismMfg, 1, 'mfg', ISM_MFG_LINK], [ismSvcs, 3, 'svcs', ISM_SVCS_LINK]]) {
      if (!entry) continue;
      const rule = nthBusinessDay(year, month, n);
      if (!rule) { skipped.push({ source: 'ism-rule', reason: `no ${n}th business day in ${year}-${pad(month)}` }); continue; }
      const date = pickDate(ismParsed && ismParsed[kind], rule, dateMin, to);
      if (!inRange(date, dateMin, to)) continue;
      const [y, m, d] = date.split('-').map(Number);
      const il = etWallToIsrael(y, m, d, 10, 0);
      const per = periodFromYm(repYm, entry.period);
      out.push(candidate(entry, {
        date: il.date, time: il.time, url: `${linkBase}${repMonthEn}/`,
        period: per.period, periodEn: per.periodEn,
        meta: { agency: 'ism', series: entry.id, dateFrom: date === rule ? 'rule' : 'official-calendar' },
      }));
    }

    // S&P Global US finals: first / third working day, 14:45 UTC. Never after a 403/429 stop.
    for (const [entry, n, kind] of spgStopped ? [] : [[spgMfg, 1, 'mfg'], [spgSvcs, 3, 'svcs'], [spgComp, 3, 'comp']]) {
      if (!entry) continue;
      const rule = nthBusinessDay(year, month, n);
      if (!rule) { skipped.push({ source: 'spg-rule', reason: `no ${n}th business day in ${year}-${pad(month)}` }); continue; }
      const date = pickDate(spgParsed && spgParsed[kind], rule, dateMin, to);
      if (!inRange(date, dateMin, to)) continue;
      const il = icsUtcToIsrael(date.replace(/-/g, ''), '144500');
      const per = periodMonthly(repYm, 'סופי');
      const perOpts = { period: per.he, periodEn: per.en };
      out.push(candidate(entry, {
        date: il.date, time: il.time, url: SPG_CAL,
        period: perOpts.period, periodEn: perOpts.periodEn,
        meta: { agency: 'spglobal', series: entry.id, dateFrom: date === rule ? 'rule' : 'official-calendar' },
      }));
    }
  }

  return { candidates: out, skipped };
}

module.exports = { ingest, parseIsmCalendar, parseSpgCalendar, nthBusinessDay, ISM_CAL, SPG_CAL };
