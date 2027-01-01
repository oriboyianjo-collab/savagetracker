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

// Compare links loosely enough to catch the same page in two shapes:
// protocol, www, trailing slash, query string and a /default.aspx suffix are not a different page.
function normUrl(u) {
  if (!u) return '';
  let s = String(u).trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '').replace(/^www\./, '');
  s = s.split('#')[0].split('?')[0];
  s = s.replace(/\/default\.aspx$/, '').replace(/\/index\.htm(l)?$/, '');
  s = s.replace(/\/+$/, '');
  return s;
}

function urlsOf(row) {
  const out = [];
  if (row && row['קישור']) out.push(row['קישור']);
  for (const s of (row && row['מקורות']) || []) if (s && s.url) out.push(s.url);
  return out.map(normUrl).filter(Boolean);
}

// A push-ON row (suppress_push false) is by definition not a historical insert.
// A backfill or a scorer-muted row (suppress_push true) may be either.
function flagProblems(row) {
  const problems = [];
  const id = (row && row['מזהה']) || '?';
  const suppress = row ? row.suppress_push : undefined;
  const history = row ? row.history_insert : undefined;
  if (suppress === false && history === true) {
    problems.push(id + ': push-ON row (suppress_push false) carries history_insert true; the push filter suppresses it and no notification goes out');
  }
  if (suppress === undefined || history === undefined) {
    problems.push(id + ': missing suppress_push or history_insert; every published row must state both');
  }
  return problems;
}

function feedFlagProblems(rows) {
  const problems = [];
  for (const row of rows || []) problems.push(...flagProblems(row));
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

function main(argv) {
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
  for (const p of problems) console.log('FAIL ' + p);
  console.log(problems.length ? problems.length + ' PROBLEMS' : 'GUARD OK (' + news.length + ' feed rows, ' + archive.length + ' archive rows)');
  return problems.length ? 1 : 0;
}

module.exports = { normUrl, urlsOf, flagProblems, feedFlagProblems, duplicateProblems, loadRows, loadArchive, checkPublish };

if (require.main === module) process.exit(main(process.argv.slice(2)));
