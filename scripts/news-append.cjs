// The one way a news row gets into news.json.
//
//   node scripts/news-append.cjs --row packet.json [--row packet2.json ...] [--dry-run]
//
// What it guarantees, in this order, before anything is written:
//   1. Each row states its own history_insert and suppress_push. No defaults, no batch-wide value:
//      a batch that mixes a backfill and a live card keeps each row's own flags.
//   2. Each row passes the publish guard against the live feed, the frozen archive and the earlier
//      rows of the same batch, and the feed as it will look afterwards passes the flag sweep.
//   3. news.json is rewritten in its existing byte format (refused if the format would change) into a
//      temporary file, verified, and only then renamed into place.
//   4. Nothing is written when anything fails: the exit is 1 and the feed is untouched.
//
// It never edits an existing row. A row whose ID is already in the feed or the archive is refused;
// in-place edits are a separate, approved path.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
require(path.join(ROOT, 'content-language.js'));
const CL = globalThis.ContentLanguage;
const guard = require('./news-publish-guard.cjs');

const REQUIRED = ['כותרת', 'טקסט', 'תאריך', 'category'];

function fail(lines) {
  for (const line of [].concat(lines)) console.error('ABORT ' + line);
  console.error('news-append: nothing was written.');
  process.exit(1);
}

function arg(argv, name, fallback) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
}
function args(argv, name) {
  const out = [];
  argv.forEach((a, i) => { if (a === '--' + name && argv[i + 1]) out.push(argv[i + 1]); });
  return out;
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function nextId(rows, archive) {
  let max = 0;
  for (const r of rows.concat(archive)) {
    const m = /^n-(\d+)$/.exec(String(r && r['מזהה'] || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return { max, make: () => 'n-' + String(++max).padStart(5, '0') };
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const newsPath = arg(argv, 'news', path.join(ROOT, 'news.json'));
  const archiveDir = arg(argv, 'archive', path.join(ROOT, 'news-archive-frozen'));
  const uploaded = arg(argv, 'uploaded', stamp(new Date()));
  const files = args(argv, 'row');
  if (!files.length) fail('no --row given; nothing to append');

  const original = fs.readFileSync(newsPath, 'utf8');
  let rows;
  try { rows = JSON.parse(original); } catch (e) { fail(newsPath + ' does not parse: ' + e.message); }
  if (!Array.isArray(rows)) fail(newsPath + ' is not an array');
  // Refuse to write a feed we cannot reproduce byte for byte: an append must not reformat the file.
  if (JSON.stringify(rows, null, 1) !== original) fail(newsPath + ' is not in the format this script writes (indent 1, no trailing newline); refusing to reformat it');
  const archive = guard.loadArchive(archiveDir);
  const ids = nextId(rows, archive);

  const problems = [];
  const accepted = [];
  for (const file of files) {
    const label = path.basename(file);
    let row;
    try { row = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { problems.push(label + ': does not parse: ' + e.message); continue; }
    if (Array.isArray(row) || !row || typeof row !== 'object') { problems.push(label + ': expected one row object'); continue; }
    const stated = [];
    for (const k of ['history_insert', 'suppress_push']) {
      if (typeof row[k] !== 'boolean') stated.push(label + ': ' + k + ' must be stated as true or false on this row (got ' + JSON.stringify(row[k]) + ')');
    }
    if (stated.length) { problems.push(...stated); continue; }
    const missing = REQUIRED.filter((k) => row[k] === undefined || String(row[k]).trim() === '');
    if (missing.length) { problems.push(label + ': missing ' + missing.join(', ')); continue; }
    if (!row['קישור'] && !(row['מקורות'] || []).length) { problems.push(label + ': no link and no sources'); continue; }
    const carried = String(row['מזהה'] || '');
    const existing = rows.concat(archive).find((r) => r && r['מזהה'] === carried);
    if (carried && existing) { problems.push(label + ': ' + carried + ' already exists in the feed or the archive; this script never edits a row'); continue; }
    row['מזהה'] = ids.make();
    row['הועלה'] = uploaded;
    delete row._proofread_fixes;
    // Flags and duplicates only here: the English seal does not exist yet, so the readiness check
    // runs after the seal below, on the row exactly as it will be written.
    const check = guard.checkPublish(row, { news: rows.concat(accepted), archive });
    if (!check.ok) { problems.push(...check.problems.map((p) => label + ' -> ' + p)); continue; }
    accepted.push(row);
  }
  if (problems.length) fail(problems);

  const after = rows.concat(accepted);
  const sweep = guard.feedFlagProblems(after);
  if (sweep.length) fail(sweep.map((p) => 'feed after append: ' + p));

  // Translation seal: the hash the app checks before showing English. Recomputed here so a stale
  // hash cannot ride along with a new row.
  const sealed = [];
  for (const row of accepted) {
    if (row['טקסט_en'] || row['כותרת_en']) {
      const hash = await CL.sourceHash('news', row);
      row._translation = Object.assign({}, row._translation, { en: Object.assign({}, (row._translation || {}).en, { schema_version: 1, source_hash: hash }) });
      sealed.push(row['מזהה'] + ' hash ' + hash.slice(0, 12));
    }
  }

  // The app only shows English when content-language.js says the row is ready. The seal above is
  // computed after the ID and the הועלה stamp, so a hash that does not cover the final row shows up
  // here as stale and stops the publish instead of silently dropping the card back to Hebrew.
  const notReady = await guard.englishProblems(accepted);
  if (notReady.length) fail(notReady.map((p) => 'english after seal: ' + p));

  const next = JSON.stringify(after, null, 1);
  if (JSON.stringify(JSON.parse(next)) !== JSON.stringify(after)) fail('the written form does not round-trip; refusing');

  for (const row of accepted) {
    console.log('append ' + row['מזהה'] + '  flags suppress_push=' + row.suppress_push + ' history_insert=' + row.history_insert +
      '  תאריך ' + row['תאריך'] + '  ' + String(row['כותרת']).slice(0, 70));
  }
  for (const s of sealed) console.log('seal   ' + s);
  console.log('guard  ok: ' + accepted.length + ' row(s) checked against ' + rows.length + ' feed rows and ' + archive.length + ' archive rows');
  console.log('feed   ' + rows.length + ' -> ' + after.length + ' rows');

  if (dryRun) { console.log('dry-run: nothing written'); return; }

  const tmp = newsPath + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, next);
  const back = fs.readFileSync(tmp, 'utf8');
  if (back !== next) { fs.unlinkSync(tmp); fail('verification of the temporary file failed; nothing written'); }
  const parsed = JSON.parse(back);
  if (parsed.length !== after.length || JSON.stringify(parsed.slice(0, rows.length)) !== JSON.stringify(rows)) {
    fs.unlinkSync(tmp); fail('verification of the temporary file failed; nothing written');
  }
  fs.renameSync(tmp, newsPath);
  console.log('wrote  ' + newsPath + ' (' + after.length + ' rows)');
}

main().catch((e) => { console.error('ABORT ' + (e && e.message || e)); console.error('news-append: nothing was written.'); process.exit(1); });
