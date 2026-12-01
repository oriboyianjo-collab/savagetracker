'use strict';

const { CATALOG, matchSummary } = require('../catalog.cjs');
const { candidate, inRange, periodFromYm, mom } = require('./util.cjs');
const { pdfToText } = require('../pdf.cjs');
const { etWallToIsrael, ymdInZone, IL, todayIsrael } = require('../time.cjs');
const { formatPct, formatHomesSaar, formatBillionUSD } = require('../format.cjs');

const LIST = 'https://www.census.gov/economic-indicators/calendar-listview-2026.html';
const STARTS_HTML = 'https://www.census.gov/construction/nrc/current/index.html';
const STARTS_PDF = 'https://www.census.gov/construction/nrc/pdf/newresconst.pdf';
const C30_HTML = 'https://www.census.gov/construction/c30/current/index.html';
const C30_PDF = 'https://www.census.gov/construction/c30/pdf/release.pdf';

const MONTHS = {
  January: 1, February: 2, March: 3, April: 4, May: 5, June: 6,
  July: 7, August: 8, September: 9, October: 10, November: 11, December: 12,
};

function parseTime(s) {
  // "8:30 AM" or "10:00 AM"
  const m = String(s || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!m) return { hour: 8, minute: 30 };
  let h = +m[1];
  const min = +m[2];
  const ap = m[3].toUpperCase();
  if (ap === 'PM' && h !== 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return { hour: h, minute: min };
}

function parseList(html) {
  const events = [];
  const rows = html.split(/<tr[^>]*>/i).slice(1);
  for (const raw of rows) {
    const rec = raw.split(/<\/tr>/i)[0];
    const text = rec.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&ndash;/g, '-').replace(/\s+/g, ' ').trim();
    const m = text.match(/^(.*)\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(20\d{2})\s+(\d{1,2}:\d{2}\s*(?:AM|PM))\s+(.+)$/i);
    if (!m) continue;
    const title = m[1].trim();
    const mon = MONTHS[m[2]];
    const day = +m[3];
    const year = +m[4];
    const tm = parseTime(m[5]);
    const il = etWallToIsrael(year, mon, day, tm.hour, tm.minute);
    // period text is leftover, e.g. "October 2026 A2026..."
    const per = (m[6] || '').match(/(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})/i);
    const periodYm = per ? `${per[2]}-${String(MONTHS[per[1]]).padStart(2, '0')}` : null;
    events.push({ title, date: il.date, time: il.time, periodYm });
  }
  return events;
}

function entriesFor(title) {
  const hits = matchSummary(title, 'census');
  if (hits.length) return hits;
  return CATALOG.filter((e) => e.agency === 'census' && (e.aliases || []).some((a) => title.startsWith(a) || a.startsWith(title.slice(0, 40))));
}

async function ingest(http, { from, to, lookbackFrom, keys = {}, now, log = () => {} }) {
  const out = [];
  const skipped = [];
  const dateMin = lookbackFrom || from;
  let events = [];
  try {
    const html = await http.getText(LIST);
    events = parseList(html);
    for (const ev of events) {
      if (!inRange(ev.date, dateMin, to)) continue;
      const ents = entriesFor(ev.title);
      if (!ents.length) {
        skipped.push({ source: 'census-uncatalogued', reason: ev.title, date: ev.date });
        continue;
      }
      for (const entry of ents) {
        const per = ev.periodYm ? periodFromYm(ev.periodYm, entry.period) : {};
        out.push(candidate(entry, { date: ev.date, time: ev.time, url: LIST, period: per.period, periodEn: per.periodEn }));
      }
    }
  } catch (e) {
    log(`Census calendar skipped: ${e.message}`);
    skipped.push({ source: 'census-list', reason: e.message });
    if (e.code === 'HTTP_STOP' || e.code === 'HTTP_BLOCKED') return { candidates: out, skipped };
  }

  // Housing starts: official current page (keyless).
  try {
    const html = await http.getText(STARTS_HTML);
    const starts = parseHousingStarts(html);
    if (starts) {
      // Latest release that already happened (schedule rows may look ahead).
      const today = require('../time.cjs').todayIsrael();
      const ev = events.filter((e) => /New Residential Construction/i.test(e.title) && inRange(e.date, dateMin, to) && e.date <= today)
        .sort((a, b) => b.date.localeCompare(a.date))[0];
      const entry = CATALOG.find((c) => c.id === 'census-housing-starts');
      if (entry && ev) {
        const per = ev.periodYm ? periodFromYm(ev.periodYm) : {};
        out.push(candidate(entry, {
          date: ev.date, time: ev.time, url: STARTS_HTML,
          period: per.period, periodEn: per.periodEn,
          actual: starts.actual, previous: starts.previous,
          meta: { agency: 'census', series: 'housing-starts', previousPublished: starts.previousPublished },
        }));
      }
    }
  } catch (e) {
    log(`Census housing starts actuals skipped: ${e.message}`);
    skipped.push({ source: 'census-starts', reason: e.message });
  }

  // Construction spending (C30): official current release page, keyless. Headline MoM from the
  // release text; קודם from the official Table 1 SAAR levels when the text does not state it.
  try {
    const today = now ? ymdInZone(now, IL) : todayIsrael();
    const ev = events.filter((e) => /Construction Spending/i.test(e.title) && inRange(e.date, dateMin, to) && e.date <= today)
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    const entry = CATALOG.find((c) => c.id === 'census-construction');
    if (entry && ev) {
      const html = await http.getText(C30_HTML);
      let parsed = parseConstructionSpending(html);
      let url = C30_HTML;
      let pdfText = null;
      if (!parsed || parsed.actual == null || parsed.previous == null) {
        try {
          const res = await http.get(C30_PDF, { accept: 'application/pdf' });
          pdfText = pdfToText(res.buf);
          if (!parsed || parsed.actual == null) { parsed = parseConstructionSpending(pdfText) || parsed; url = C30_PDF; }
        } catch (e2) {
          log(`C30 PDF skipped: ${e2.message}`);
          skipped.push({ source: 'census-c30-pdf', reason: e2.message });
        }
      }
      if (parsed && parsed.actual != null && parsed.previous == null && pdfText) {
        const t1 = parseConstructionTable1(pdfText);
        if (t1) {
          const check = mom(t1.levels.cur, t1.levels.prev);
          if (parsed.pctValue == null || check == null || Math.abs(check - parsed.pctValue) <= 0.15) {
            const prevMom = mom(t1.levels.prev, t1.levels.prev2);
            if (prevMom != null) parsed.previous = formatPct(prevMom);
          } else {
            skipped.push({ source: 'census-c30-table', reason: `Table 1 MoM ${check.toFixed(1)} disagrees with headline ${parsed.pctValue}` });
          }
        } else {
          skipped.push({ source: 'census-c30-table', reason: 'Table 1 SAAR row not parsed; קודם left empty' });
        }
      }
      if (parsed && parsed.actual != null) {
        const per = ev.periodYm ? periodFromYm(ev.periodYm) : {};
        out.push(candidate(entry, {
          date: ev.date, time: ev.time, url,
          period: per.period, periodEn: per.periodEn,
          actual: parsed.actual, previous: parsed.previous,
          meta: { agency: 'census', series: 'construction-spending' },
        }));
      } else {
        skipped.push({ source: 'census-c30', reason: 'C30 headline not parsed; nothing written' });
      }
    }
  } catch (e) {
    log(`Census construction spending skipped: ${e.message}`);
    skipped.push({ source: 'census-c30', reason: e.message });
  }

  if (!keys.CENSUS_API_KEY) {
    skipped.push({ source: 'census-api', reason: 'no CENSUS_API_KEY; using public pages only', keyNeeded: false });
  }
  return { candidates: out, skipped };
}

function parseHousingStarts(html) {
  // Look for seasonally adjusted annual rate figures, e.g. "1,352,000" or "Housing Starts ... 1,331,000".
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  // Common Census phrasing: "Privately‐owned housing starts in October were at a seasonally adjusted annual rate of 1,xxx,000. This is x.x percent (±x.x percent) above/below the revised September estimate of 1,xxx,000."
  const cur = text.match(/housing starts[^.]*?(?:annual rate of|rate of)\s+([0-9,]{3,})/i);
  const prev = text.match(/revised\s+\w+\s+estimate of\s+([0-9,]{3,})/i)
    || text.match(/(?:September|October|November|December|January|February|March|April|May|June|July|August)\s+estimate of\s+([0-9,]{3,})/i)
    || text.match(/previous (?:month|estimate)[^0-9]{0,40}([0-9,]{3,})/i);
  if (cur) {
    return {
      actual: formatHomesSaar(+cur[1].replace(/,/g, '')),
      previous: prev ? formatHomesSaar(+prev[1].replace(/,/g, '')) : undefined,
    };
  }
  const m2 = text.match(/Starts[^.]{0,40}?([0-9]\.[0-9]{1,3})\s*million/i);
  if (m2) return { actual: `${m2[1]} מיליון` };
  return null;
}

/** Official C30 headline: "Construction spending during October 2026 was estimated at a seasonally
 *  adjusted annual rate of $2,215.7 billion, 1.7 percent (±0.8 percent) above the revised September
 *  estimate of $2,179.7 billion." -> actual +1.7% ("below" -> negative). MoM sentence only; the
 *  year-ago sentence (no "revised") must not match. */
function parseConstructionSpending(html) {
  const text = String(html || '').replace(/<[^>]+>/g, ' ').replace(/&plusmn;/g, '±').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const m = text.match(/Construction spending during\s+([A-Z][a-z]+)\s+(20\d{2})[^.]*?annual rate of \$([\d,.]+)\s*(billion|million|trillion)[^,.]*?,\s*(-?[\d.]+)\s*percent\s*\([^)]*\)\s*\*?\s*(above|below)\s+the revised\s+[A-Z][a-z]+\s+estimate of \$([\d,.]+)\s*(billion|million|trillion)/i);
  if (!m) return null;
  const pct = +m[5] * (m[6].toLowerCase() === 'below' ? -1 : 1);
  return {
    month: m[1], year: +m[2],
    actual: formatPct(pct),
    pctValue: pct,
    levelText: `${m[3]} ${m[4]}`,
    previous: undefined, // the sentence does not state the prior month's MoM
  };
}

/** Official C30 Table 1 (PDF text, -layout): the first "Total Construction" row with SAAR levels in
 *  $millions, latest month first: current, prior (revised), month before (revised). */
function parseConstructionTable1(pdfText) {
  const m = String(pdfText || '').match(/^\s*Total Construction\s+([\d,]{6,})\s+([\d,]{6,})\s+([\d,]{6,})/m);
  if (!m) return null;
  const num = (s) => +s.replace(/,/g, '');
  const levels = { cur: num(m[1]), prev: num(m[2]), prev2: num(m[3]) };
  if (!levels.cur || !levels.prev || !levels.prev2) return null;
  return { levels };
}

module.exports = { ingest, parseList, parseHousingStarts, parseConstructionSpending, parseConstructionTable1, LIST, C30_HTML, C30_PDF };
