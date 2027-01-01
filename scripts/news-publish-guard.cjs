// Publish guards for news.json, run before a publish commit.
//
// Two failures this catches, both seen on 2027-01-01:
//   1. A first (live) publish carrying history_insert: true. The push filter treats history_insert as a
//      historical backfill and suppresses it (scripts/push-news.cjs, pushMuted), so a push-ON card that
//      carries the flag is published but never notified.
//   2. A card duplicating one already in the feed or the frozen archive, by ID or by link.
//
// Usage as a CLI:
//   node scripts/news-publish-guard.cjs --row n-17079        # check one new row against everything else
//   node scripts/news-publish-guard.cjs                      # flag checks on the feed + duplicate check of the newest row
//   node scripts/news-publish-guard.cjs --news path --archive path
// Exit code 1 when anything is wrong, with one line per problem.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
require(path.join(ROOT, 'content-language.js'));
const CL = globalThis.ContentLanguage;

// Compare links loosely enough to catch the same page in two shapes, but never so loosely that two
// different articles collide. Scheme, www, trailing slash, fragment, a /default.aspx or /index.htm
// suffix and tracking parameters are not a different page. Every other query parameter is kept,
// because plenty of sites name the article in the query (?id=, ?p=, ?articleId=, ?story=).
// 'utm' on its own is not a standard name but does appear in the wild and never identifies a page.
const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'dclid', 'gclsrc', 'msclkid', 'mc_cid', 'mc_eid',
  'yclid', 'igshid', 'mkt_tok', '_hsenc', '_hsmi', 'cmpid', 'ncid', 'sref', 'ref', 'src', 'utm']);
const isTracking = (k) => k.startsWith('utm_') || TRACKING_PARAMS.has(k);

function normUrl(u) {
  if (!u) return '';
  let s = String(u).trim();
  s = s.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
  const hash = s.indexOf('#');
  if (hash >= 0) s = s.slice(0, hash);
  let query = '';
  const q = s.indexOf('?');
  if (q >= 0) { query = s.slice(q + 1); s = s.slice(0, q); }
  s = s.replace(/\/default\.aspx$/i, '').replace(/\/index\.htm(l)?$/i, '').replace(/\/+$/, '');
  const kept = [];
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const rawKey = pair.split('=')[0] || '';
    let key = rawKey;
    try { key = decodeURIComponent(rawKey); } catch (e) { /* keep the raw key */ }
    if (!key || isTracking(key.toLowerCase())) continue;
    kept.push(pair);
  }
  kept.sort();
  return (s.toLowerCase() + (kept.length ? '?' + kept.join('&') : '')).toLowerCase();
}

function urlsOf(row) {
  const out = [];
  if (row && row['קישור']) out.push(row['קישור']);
  for (const s of (row && row['מקורות']) || []) if (s && s.url) out.push(s.url);
  return out.map(normUrl).filter(Boolean);
}

// Rows published before the guard existed that carry suppress_push false with history_insert true and
// that provably never pushed (checked against their own push-news runs: n-16649 on 52506663994 and
// 52707085020, n-16728 on 52702803757, all "nothing to send"). Listed here so the sweep is green today;
// the list is closed, and a new row with the same pair is still a failure.
const LEGACY_FLAG_ALLOWLIST = new Set(['n-16649', 'n-16728']);

function flagProblems(row, opts = {}) {
  const problems = [];
  const id = (row && row['מזהה']) || '?';
  const suppress = row ? row.suppress_push : undefined;
  const history = row ? row.history_insert : undefined;
  if (suppress === false && history === true && !(opts.allowLegacy && LEGACY_FLAG_ALLOWLIST.has(id))) {
    problems.push(id + ': push-ON row (suppress_push false) carries history_insert true; the push filter suppresses it and no notification goes out');
  }
  if (opts.requireFlags !== false && (suppress === undefined || history === undefined)) {
    problems.push(id + ': missing suppress_push or history_insert; every published row must state both');
  }
  return problems;
}

function feedFlagProblems(rows, opts = {}) {
  const problems = [];
  for (const row of rows || []) {
    problems.push(...flagProblems(row, { allowLegacy: opts.allowLegacy !== false, requireFlags: opts.requireFlags !== false }));
  }
  return problems;
}

// Check one row about to be published against every other row we already hold.
function duplicateProblems(row, others) {
  const problems = [];
  if (!row) return problems;
  const id = row['מזהה'];
  const mine = new Set(urlsOf(row));
  for (const other of others || []) {
    if (!other || other['מזהה'] === id) continue;
    const shared = urlsOf(other).filter((u) => mine.has(u));
    if (shared.length) {
      problems.push(id + ': duplicates ' + other['מזהה'] + ' (' + (other['תאריך'] || 'no date') + ') on ' + shared[0]);
    }
  }
  return problems;
}

// The app shows English only when content-language.js says the row is ready: every display field has
// an English value, every Hebrew source label has a label_en, and _translation.en.source_hash still
// matches the row. A stale hash or a missing label_en silently drops the card back to Hebrew.
function hasEnglish(row) {
  if (!row) return false;
  if (row._translation && row._translation.en && row._translation.en.schema_version === 1) return true;
  return Object.keys(row).some((k) => /_en$/.test(k) && String(row[k] || '').trim() !== '');
}

async function englishProblems(rows) {
  const problems = [];
  for (const row of rows || []) {
    if (!hasEnglish(row)) continue;
    const res = await CL.readiness('news', row);
    if (res.ready) continue;
    const why = [];
    if (!res.fresh) why.push('stale source_hash');
    if (res.missing.length) why.push('missing ' + res.missing.join(', '));
    problems.push((row['מזהה'] || '?') + ': English not ready (' + why.join('; ') + ')');
  }
  return problems;
}

// The full pre-publish gate including the English readiness check. Returns { ok, problems }.
async function checkPublishAsync(newRow, opts = {}) {
  const news = opts.news || [];
  const archive = opts.archive || [];
  const others = news.concat(archive).filter((r) => r && r['מזהה'] !== (newRow && newRow['מזהה']));
  const problems = flagProblems(newRow).concat(duplicateProblems(newRow, others))
    .concat(await englishProblems([newRow]));
  return { ok: problems.length === 0, problems };
}

function loadRows(newsPath) {
  const rows = JSON.parse(fs.readFileSync(newsPath, 'utf8'));
  if (!Array.isArray(rows)) throw new Error(newsPath + ' is not an array');
  return rows;
}

function loadArchive(archiveDir) {
  const rows = [];
  if (!fs.existsSync(archiveDir)) return rows;
  for (const f of fs.readdirSync(archiveDir)) {
    if (!/^p\d+\.json$/.test(f)) continue;
    try {
      const page = JSON.parse(fs.readFileSync(path.join(archiveDir, f), 'utf8'));
      for (const item of page.items || []) rows.push(item);
    } catch (e) {
      // a page that will not parse is a separate problem; do not silently pass it off as no duplicates
      rows.push({ 'מזהה': 'unreadable:' + f, 'קישור': 'unreadable:' + f, 'מקורות': [] });
    }
  }
  return rows;
}

// The full pre-publish gate. Returns { ok, problems }.
function checkPublish(newRow, opts = {}) {
  const news = opts.news || [];
  const archive = opts.archive || [];
  const others = news.concat(archive).filter((r) => r && r['מזהה'] !== (newRow && newRow['מזהה']));
  const problems = flagProblems(newRow).concat(duplicateProblems(newRow, others));
  return { ok: problems.length === 0, problems };
}

async function main(argv) {
  const arg = (name, fallback) => {
    const i = argv.indexOf('--' + name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
  };
  const newsPath = arg('news', path.join(ROOT, 'news.json'));
  const archiveDir = arg('archive', path.join(ROOT, 'news-archive-frozen'));
  const rowId = arg('row', null);
  const news = loadRows(newsPath);
  const archive = loadArchive(archiveDir);
  const problems = feedFlagProblems(news);
  const row = rowId ? news.find((r) => r['מזהה'] === rowId) : news[news.length - 1];
  if (rowId && !row) problems.push(rowId + ': not found in ' + newsPath);
  if (row) problems.push(...duplicateProblems(row, news.concat(archive)));
  if (row) problems.push(...await englishProblems([row]));
  // Feed-wide English readiness is reported, not failed: rows published before this check existed
  // are listed for repair, while a row under check (--row) or a new row must be ready.
  const warnings = await englishProblems(news);
  for (const w of warnings) console.log('WARN ' + w);
  for (const p of problems) console.log('FAIL ' + p);
  const legacy = news.filter((r) => LEGACY_FLAG_ALLOWLIST.has(r['מזהה']) && r.suppress_push === false && r.history_insert === true).length;
  if (legacy) console.log('allowlisted legacy rows: ' + legacy + ' (' + [...LEGACY_FLAG_ALLOWLIST].join(', ') + ')');
  console.log(problems.length ? problems.length + ' PROBLEMS' : 'GUARD OK (' + news.length + ' feed rows, ' + archive.length + ' archive rows)');
  return problems.length ? 1 : 0;
}

module.exports = { normUrl, urlsOf, flagProblems, feedFlagProblems, duplicateProblems, loadRows, loadArchive, checkPublish, checkPublishAsync, englishProblems, hasEnglish, LEGACY_FLAG_ALLOWLIST };

if (require.main === module) main(process.argv.slice(2)).then((code) => process.exit(code));
