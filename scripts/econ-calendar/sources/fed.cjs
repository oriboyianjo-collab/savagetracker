'use strict';

const { CATALOG } = require('../catalog.cjs');
const { candidate, inRange } = require('./util.cjs');
const { ymdInZone, hmInZone, IL, etWallToIsrael, monthNameEn, todayIsrael } = require('../time.cjs');
const { formatPublished } = require('../format.cjs');

const H15 = 'https://www.federalreserve.gov/releases/h15/current/default.htm';
const H15_ALT = 'https://www.federalreserve.gov/releases/h15/';
const H41 = 'https://www.federalreserve.gov/releases/h41/current/';
const H8 = 'https://www.federalreserve.gov/releases/h8/current/default.htm';
const CP = 'https://www.federalreserve.gov/releases/cp/';
const EVENTS_NOV = 'https://www.federalreserve.gov/newsevents/2026-november.htm';
const EVENTS_DEC = 'https://www.federalreserve.gov/newsevents/2026-december.htm';
const FOMC = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';

function dataAsOf(html) {
  // "Release Date: November 19, 2026" or "Data for November 18, 2026"
  const m = html.match(/Release Date:\s*([A-Z][a-z]+ \d{1,2}, 20\d{2})/i)
    || html.match(/Data as of[^,]{0,20}([A-Z][a-z]+ \d{1,2}, 20\d{2})/i)
    || html.match(/for\s+([A-Z][a-z]+ \d{1,2}, 20\d{2})/i);
  return m ? m[1] : null;
}

const MON = { January:1,February:2,March:3,April:4,May:5,June:6,July:7,August:8,September:9,October:10,November:11,December:12 };

function mdToYmd(s) {
  const m = String(s || '').match(/([A-Z][a-z]+)\s+(\d{1,2}),\s+(20\d{2})/);
  if (!m) return null;
  return `${m[3]}-${String(MON[m[1]]).padStart(2, '0')}-${String(+m[2]).padStart(2, '0')}`;
}

const MON3 = { Jan:1,Feb:2,Mar:3,Apr:4,May:5,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12 };

/** H.4.1: "Week ended Nov 18, 2026" or "Wednesday Nov 18, 2026" -> 2026-11-18. */
function weekEndedYmd(html) {
  const text = String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const m = text.match(/(?:Week ended|Wednesday,?)\s+([A-Z][a-z]{2})[a-z]*\.?\s+(\d{1,2}),\s+(20\d{2})/);
  if (!m || !MON3[m[1]]) return null;
  return `${m[3]}-${String(MON3[m[1]]).padStart(2, '0')}-${String(+m[2]).padStart(2, '0')}`;
}

function heDateShort(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-');
  return `${+d}.${+m}`;
}

async function publishedRelease(http, url, entry, defaultTime, dateMin, to, out, log, labelField) {
  try {
    const html = await http.getText(url);
    const asOf = dataAsOf(html);
    const ymd = mdToYmd(asOf);
    // The *release* date is often the next business day after as-of. If we can't find it, use today Israel if the page is current.
    let rel = ymd;
    const relM = html.match(/Release Date:\s*([A-Z][a-z]+ \d{1,2}, 20\d{2})/i);
    if (relM) rel = mdToYmd(relM[1]);
    if (!rel) return;
    // H.15 is released on date D with data for D or D-1; existing calendar uses the release date.
    if (!inRange(rel, dateMin, to)) return;
    const time = defaultTime;
    let actual = formatPublished(heDateShort(ymd || rel));
    if (entry.id === 'fed-h41') {
      // H.4.1 rows read "פורסם · 11.11": the Wednesday the week's levels refer to, no "נתוני".
      const wk = weekEndedYmd(html);
      if (!wk) return;
      actual = `פורסם · ${heDateShort(wk)}`;
    }
    out.push(candidate(entry, {
      date: rel, time, url,
      actual,
      meta: { agency: 'fed', series: entry.id },
    }));
  } catch (e) {
    log(`Fed ${entry.id} skipped: ${e.message}`);
  }
}

/** Speakers seen on Board pages: surname -> full Hebrew name (consistent with existing calendar rows). */
const NAME_HE = {
  Bowman: 'מישל וו. באומן', Powell: 'ג\'רום פאוול', Jefferson: 'פיליפ ג\'פרסון',
  Waller: 'כריסטופר וולר', Cook: 'ליסה קוק', Barr: 'מייקל באר', Kugler: 'אדריאנה קוגלר',
  Williams: 'ג\'ון ויליאמס', Musalem: 'אלברטו מוסאלם', Schmid: 'ג\'פרי שמיד',
  Hammack: 'בת\' האמק', Daly: 'מרי דיילי', Barkin: 'טום ברקין', Bostic: 'רפאל בוסטיק',
  Goolsbee: 'אוסטן גולסבי', Logan: 'לורי לוגן', Kashkari: 'ניל קשקארי',
  Harker: 'פטריק הארקר', Collins: 'סוזן קולינס', Paulson: 'אנה פולסון',
};
const SURNAME_HE = {
  Bowman: 'באומן', Powell: 'פאוול', Jefferson: 'ג\'פרסון', Waller: 'וולר', Cook: 'קוק',
  Barr: 'באר', Kugler: 'קוגלר', Williams: 'ויליאמס', Musalem: 'מוסאלם', Schmid: 'שמיד',
  Hammack: 'האמק', Daly: 'דיילי', Barkin: 'ברקין', Bostic: 'בוסטיק', Goolsbee: 'גולסבי',
  Logan: 'לוגן', Kashkari: 'קשקארי', Harker: 'הארקר', Collins: 'קולינס', Paulson: 'פולסון',
};
const ROLE_HE = [
  [/vice chair for supervision/i, '(פיקוח)'],
  [/vice chair/i, '(סגן יו"ר)'],
  [/chair/i, '(יו"ר)'],
];
const COMMITTEE_HE = [
  [/financial services/i, 'ועדת השירותים הפיננסיים', 'House Financial Services Committee'],
  [/banking/i, 'ועדת הבנקאות של הסנאט', 'Senate Banking Committee'],
  [/joint economic/i, 'הוועדה הכלכלית המשולבת', 'Joint Economic Committee'],
];

function surnameOf(str) {
  for (const k of Object.keys(SURNAME_HE)) {
    if (new RegExp('\\b' + k + '\\b', 'i').test(String(str || ''))) return k;
  }
  return null;
}

function parseFedTime(text) {
  const m = String(text || '').match(/(\d{1,2}):(\d{2})\s*(a\.m\.|p\.m\.)/i);
  if (!m) return null;
  let h = +m[1];
  if (/p/i.test(m[3]) && h !== 12) h += 12;
  if (/a/i.test(m[3]) && h === 12) h = 0;
  return { h, min: +m[2] };
}

/** Board monthly events page (newsevents/YYYY-<month>.htm), no-js calendar:
 *  category headers ("Testimony", "Speeches", ...) followed by panel-body event blocks with
 *  col-xs-2 = time, col-xs-7 = title/subtitle/committee, col-xs-3 = day number. */
function parseEventsPage(html, year, month) {
  const events = [];
  const skipped = [];
  const src = String(html || '').replace(/\r/g, '');
  const tokens = [];
  const rxCat = /<div class="row cal-nojs__rowTitle">[\s\S]*?<h4[^>]*>([\s\S]*?)<\/h4>/gi;
  let m;
  while ((m = rxCat.exec(src))) {
    tokens.push({ at: m.index, type: 'cat', text: m[1].replace(/<[^>]+>/g, '').trim() });
  }
  const rxPanel = /<div class="panel[ "'][^>]*>[\s\S]*?(?=<div class="panel[ "']|<div class="row cal-nojs__rowTitle"|$)/gi;
  while ((m = rxPanel.exec(src))) tokens.push({ at: m.index, type: 'panel', body: m[0] });
  tokens.sort((a, b) => a.at - b.at);
  let category = '';
  for (const tk of tokens) {
    if (tk.type === 'cat') { category = tk.text; continue; }
    const b = tk.body;
    const tm = b.match(/<div class="col-xs-2">\s*<p>\s*([^<]*?)\s*<\/p>/);
    const content = b.match(/<div class="col-xs-7">([\s\S]*?)<div class="col-xs-3">/);
    const day = b.match(/<div class="col-xs-3">\s*<p>\s*(\d{1,2})/);
    const wanted = /testimony|speech/i.test(category);
    if (!content) { if (wanted) skipped.push({ source: 'fed-events', reason: `unparseable panel under "${category}"` }); continue; }
    const c = content[1];
    // Title = first <p> that is not a bare Watch Live link; its (non-watchLive) link is the event URL.
    let title = '', url = null;
    const ps = c.match(/<p[^>]*>[\s\S]*?<\/p>/g) || [];
    for (const p of ps) {
      const link = p.match(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
      const txt = p.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
      if (!txt || /^watch live$/i.test(txt)) continue;
      title = txt;
      if (link && !/watchLive/i.test(link[0])) {
        url = link[1].startsWith('http') ? link[1] : `https://www.federalreserve.gov${link[1]}`;
      }
      break;
    }
    const em = c.match(/<em[^>]*>([\s\S]*?)<\/em>/);
    const subtitle = em ? em[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : null;
    const plain = c.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    let committee = null, committeeHe = null;
    for (const [rx, he, en] of COMMITTEE_HE) {
      if (rx.test(plain)) { committee = en; committeeHe = he; break; }
    }
    if (!title || !day) {
      if (wanted) skipped.push({ source: 'fed-events', reason: `panel under "${category}": ${title ? 'no day' : 'no title'}` });
      continue;
    }
    events.push({
      year, month, day: +day[1],
      timeText: tm && tm[1].trim() ? tm[1].trim() : null,
      category, title, url, subtitle, committee, committeeHe,
    });
  }
  return { events, skipped };
}

/** Build a catalog-like entry for one Board event. Titles are official, verbatim; no invented wording. */
function speakerEntry(ev) {
  const isTestimony = /testimony/i.test(ev.category) || /^testimony/i.test(ev.title);
  const slugName = ev.url && ev.url.match(/\/(?:speech|testimony)\/([a-z]+)\d/);
  const surname = surnameOf(ev.title) || (slugName ? surnameOf(slugName[1][0].toUpperCase() + slugName[1].slice(1)) : null);
  let he;
  if (isTestimony) {
    const rest = ev.title.replace(/^Testimony\s*-\s*/i, '');
    const roleM = rest.match(/^(Vice Chair for Supervision|Vice Chair|Chair|Governor)\s+(.+)$/i);
    const fullName = roleM ? roleM[2] : rest;
    const sur = surnameOf(fullName) || surname;
    const nameHe = sur ? NAME_HE[sur] : fullName;
    let suffix = '';
    if (roleM) {
      for (const [rx, heRole] of ROLE_HE) { if (rx.test(roleM[1])) { suffix = ` ${heRole}`; break; } }
    }
    he = `עדות - ${nameHe}${suffix}`;
  } else {
    const nameHe = surname ? SURNAME_HE[surname] : 'נואם';
    he = surname ? `${nameHe}: נאום` : 'נאום פד';
  }
  return {
    id: 'fed-speaker', agency: 'fed', country: 'US',
    importance: isTestimony ? 2 : 1,
    he, en: ev.title,
  };
}

function parseLooseSpeeches(html, from, to) {
  const out = [];
  // Look for datetime-like "November 19" and times "4:25 p.m."
  // Skip if we can't reliably parse - better no duplicate speeches than junk.
  const stripped = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
  // Many FRB pages have items like: <strong>November 19, 2026</strong> ... Governor Jefferson ... 9:25 a.m.
  const dayBlocks = stripped.split(/<strong>(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(2026)<\/strong>/i);
  // split keeps delimiters: [pre, mon, day, year, body, mon, day, year, body...]
  for (let i = 1; i + 3 < dayBlocks.length; i += 4) {
    const mon = dayBlocks[i], day = +dayBlocks[i + 1], year = +dayBlocks[i + 2], body = dayBlocks[i + 3];
    const plain = body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    // Don't invent titles from messy HTML if no obvious speech marker.
    if (!/speech|remarks|discussion|moderat|appears|testimony|panel/i.test(plain)) continue;
  }
  return out;
}

async function ingest(http, { from, to, lookbackFrom, now, log = () => {} }) {
  const out = [];
  const skipped = [];
  const dateMin = lookbackFrom || from;
  const h15 = CATALOG.find((e) => e.id === 'fed-h15');
  const h41 = CATALOG.find((e) => e.id === 'fed-h41');
  const h8 = CATALOG.find((e) => e.id === 'fed-h8');
  const cp = CATALOG.find((e) => e.id === 'fed-cp');

  await publishedRelease(http, H15, h15, '23:15', dateMin, to, out, log);
  if (http.isBlocked(H15)) return { candidates: out, skipped };
  await publishedRelease(http, H41, h41, '23:30', dateMin, to, out, log);
  if (http.isBlocked(H15)) return { candidates: out, skipped };
  await publishedRelease(http, H8, h8, '23:15', dateMin, to, out, log);
  if (http.isBlocked(H15)) return { candidates: out, skipped };
  await publishedRelease(http, CP, cp, '20:00', dateMin, to, out, log);
  if (http.isBlocked(H15)) return { candidates: out, skipped };

  // FOMC minutes / calendar (titles only + published flag).
  try {
    const html = await http.getText(FOMC);
    const mins = CATALOG.find((e) => e.id === 'fed-fomc-minutes');
    // "Minutes of the October 27-28, 2026 meeting will be released on November 18, 2026"
    const rx = /Minutes of the[^<]{0,80}released on\s+([A-Z][a-z]+ \d{1,2}, 20\d{2})/gi;
    let m;
    while ((m = rx.exec(html))) {
      const ymd = mdToYmd(m[1]);
      if (!ymd || !inRange(ymd, dateMin, to)) continue;
      const il = etWallToIsrael(+ymd.slice(0, 4), +ymd.slice(5, 7), +ymd.slice(8, 10), 14, 0);
      out.push(candidate(mins, {
        date: il.date, time: il.time, url: FOMC,
        actual: 'פורסם',
        meta: { agency: 'fed', series: 'fed-fomc-minutes' },
      }));
    }
  } catch (e) {
    log(`FOMC calendar skipped: ${e.message}`);
    skipped.push({ source: 'fed-fomc', reason: e.message });
  }

  // Board month pages: testimony and speeches, schedule only, official titles.
  // Future/today dates only: past speeches add no schedule value and the file may already carry
  // hand-written rows for them under richer names, which findRow cannot match by canon.
  try {
    const today = now ? ymdInZone(now, IL) : todayIsrael();
    const months = [];
    for (let y = +dateMin.slice(0, 4), m = +dateMin.slice(5, 7); months.length < 4; ) {
      months.push({ year: y, month: m });
      if (y > +to.slice(0, 4) || (y === +to.slice(0, 4) && m >= +to.slice(5, 7))) break;
      m += 1; if (m > 12) { m = 1; y += 1; }
    }
    for (const { year, month } of months) {
      const pageUrl = `https://www.federalreserve.gov/newsevents/${year}-${monthNameEn(month).toLowerCase()}.htm`;
      let html;
      try {
        html = await http.getText(pageUrl);
      } catch (e) {
        if (http.isBlocked(pageUrl)) throw e;
        log(`Fed events page ${year}-${month} skipped: ${e.message}`);
        skipped.push({ source: 'fed-events', reason: `${year}-${month}: ${e.message}` });
        continue;
      }
      const { events, skipped: panelSkips } = parseEventsPage(html, year, month);
      skipped.push(...panelSkips);
      for (const ev of events) {
        if (!/testimony|speech/i.test(ev.category)) {
          skipped.push({ source: 'fed-events', reason: `category "${ev.category}" skipped: ${ev.title}` });
          continue;
        }
        if (/minutes|press conference|H\.15|H\.4\.1|H\.8|G\.17|G\.19|holiday/i.test(ev.title)) {
          skipped.push({ source: 'fed-events', reason: `excluded title: ${ev.title}` });
          continue;
        }
        const tm = parseFedTime(ev.timeText);
        if (!tm) { skipped.push({ source: 'fed-events', reason: `no time parsed: ${ev.title}` }); continue; }
        const il = etWallToIsrael(ev.year, ev.month, ev.day, tm.h, tm.min);
        if (!inRange(il.date, dateMin, to) || il.date < today) continue;
        const entry = speakerEntry(ev);
        out.push(candidate(entry, {
          date: il.date, time: il.time, url: ev.url || pageUrl,
          period: ev.committeeHe || undefined,
          periodEn: ev.committee || ev.subtitle || undefined,
          meta: { agency: 'fed', series: 'fed-speaker' },
        }));
      }
      if (http.isBlocked(H15)) return { candidates: out, skipped };
    }
  } catch (e) {
    log(`Fed events ingest skipped: ${e.message}`);
    skipped.push({ source: 'fed-events', reason: e.message });
  }

  return { candidates: out, skipped };
}

module.exports = { ingest, H15, FOMC, parseEventsPage, parseFedTime, speakerEntry, parseLooseSpeeches, weekEndedYmd, publishedRelease };
