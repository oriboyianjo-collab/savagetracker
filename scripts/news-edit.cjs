// The one way an existing news row gets changed.
//
//   node scripts/news-edit.cjs --id n-17045 --patch edit.json [--dry-run]
//
// The patch is a small JSON object holding only the fields this script is allowed to change, plus a
// "reason" string used in the commit message:
//   { "reason": "Al Jazeera lead names the five foreign ministers",
//     "טקסט": "...", "טקסט_en": "...",           // Hebrew and English always together
//     "כותרת": "...", "כותרת_en": "...",           // optional
//     "summary": "...", "summary_en": "...",       // optional
//     "source_date_basis": "...",                  // optional
//     "מקורות": [ ...existing entries..., {new} ] } // append only, never remove or reorder
//
// What it refuses, before writing anything:
//   1. Any row that is not in news.json, or that lives in news-archive-frozen. The archive is never edited.
//   2. Any change to ID, date, link, category, symbols, הועלה, flags or _translation. Those are not editable.
//   3. A Hebrew-only or English-only change to title, summary or body: the two languages move together.
//   4. Removing, reordering or rewriting an existing source. New sources may only be appended, and each
//      one must carry its own label_en or the readiness check below fails.
//   5. A missing reason, a feed that is not in this script's byte format, or a row that fails the guard,
//      the readiness check, or the re-seal.
// On success it rewrites news.json atomically, re-seals the English hash, and prints the commit message
// to use: "news edit: <id> <reason>".

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
require(path.join(ROOT, 'content-language.js'));
const CL = globalThis.ContentLanguage;
const guard = require('./news-publish-guard.cjs');

// Fields the patch may carry, and the English partner each one must be changed with.
const PAIRS = [['כותרת', 'כותרת_en'], ['summary', 'summary_en'], ['טקסט', 'טקסט_en']];
const SOLO = ['source_date_basis'];
const EDITABLE = new Set([].concat(...PAIRS, SOLO, ['מקורות', 'reason']));
const PROTECTED = ['מזהה', 'תאריך', 'קישור', 'category', 'symbols', 'הועלה', 'suppress_push', 'history_insert', '_translation'];

function fail(lines) {
  for (const line of [].concat(lines)) console.error('ABORT ' + line);
  console.error('news-edit: nothing was written.');
  process.exit(1);
}
function arg(argv, name, fallback) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const id = arg(argv, 'id', null);
  const patchPath = arg(argv, 'patch', null);
  const newsPath = arg(argv, 'news', path.join(ROOT, 'news.json'));
  const archiveDir = arg(argv, 'archive', path.join(ROOT, 'news-archive-frozen'));
  if (!id) fail('no --id given');
  if (!patchPath) fail('no --patch given');

  let patch;
  try { patch = JSON.parse(fs.readFileSync(patchPath, 'utf8')); } catch (e) { fail('the patch does not parse: ' + e.message); }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) fail('the patch must be one JSON object');

  const problems = [];
  for (const key of Object.keys(patch)) {
    if (PROTECTED.includes(key)) problems.push(key + ' is not editable; this script never changes it');
    else if (!EDITABLE.has(key)) problems.push(key + ' is not a field this script edits');
  }
  const reason = String(patch.reason || '').trim();
  if (!reason) problems.push('the patch needs a "reason" for the commit message');
  for (const [he, en] of PAIRS) {
    if ((he in patch) !== (en in patch)) problems.push(he + ' and ' + en + ' must change together (' + (he in patch ? en + ' missing' : he + ' missing') + ')');
  }
  if (!PAIRS.some(([he, en]) => he in patch || en in patch) && !('source_date_basis' in patch) && !('מקורות' in patch)) {
    problems.push('the patch changes nothing');
  }
  if (problems.length) fail(problems);

  const original = fs.readFileSync(newsPath, 'utf8');
  let rows;
  try { rows = JSON.parse(original); } catch (e) { fail(newsPath + ' does not parse: ' + e.message); }
  if (!Array.isArray(rows)) fail(newsPath + ' is not an array');
  if (JSON.stringify(rows, null, 1) !== original) fail(newsPath + ' is not in the format this script writes (indent 1, no trailing newline); refusing to reformat it');

  const archive = guard.loadArchive(archiveDir);
  if (archive.some((r) => r && r['מזהה'] === id)) fail(id + ' lives in the frozen archive; the archive is never edited');
  const row = rows.find((r) => r && r['מזהה'] === id);
  if (!row) fail(id + ' is not in ' + newsPath);

  // Sources: append only. The existing array must be an exact prefix of the new one.
  if ('מקורות' in patch) {
    const before = row['מקורות'] || [];
    const after = patch['מקורות'];
    if (!Array.isArray(after)) fail('מקורות must be an array');
    if (after.length < before.length) fail('sources can only be appended, never removed (' + before.length + ' -> ' + after.length + ')');
    for (let i = 0; i < before.length; i++) {
      if (JSON.stringify(before[i]) !== JSON.stringify(after[i])) fail('existing source ' + i + ' would be rewritten; only new sources may be appended');
    }
    for (const s of after.slice(before.length)) {
      if (!s || !/^https?:\/\//i.test(String(s.url || ''))) fail('an appended source has no http url');
      if (!String(s.label || '').trim()) fail('an appended source has no label');
    }
  }

  // Apply onto a copy, so nothing changes until every check has passed.
  const edited = JSON.parse(JSON.stringify(row));
  for (const key of Object.keys(patch)) {
    if (key === 'reason') continue;
    edited[key] = patch[key];
  }

  const problems2 = [];
  for (const key of PROTECTED) {
    if (JSON.stringify(edited[key]) !== JSON.stringify(row[key])) problems2.push(key + ' would change; this script never changes it');
  }
  if (JSON.stringify(edited['מזהה']) !== JSON.stringify(id)) problems2.push('the ID would change');
  if (problems2.length) fail(problems2);

  // Re-seal the English hash over the edited row, then require the app's own readiness verdict.
  const hash = await CL.sourceHash('news', edited);
  edited._translation = Object.assign({}, edited._translation, {
    en: Object.assign({}, (edited._translation || {}).en, { schema_version: 1, source_hash: hash }),
  });
  const ready = await CL.readiness('news', edited);
  if (!ready.ready) fail('the edited row is not English-ready: ' + JSON.stringify(ready));

  const nextRows = rows.map((r) => (r && r['מזהה'] === id ? edited : r));
  const sweep = guard.feedFlagProblems(nextRows);
  if (sweep.length) fail(sweep.map((p) => 'feed after edit: ' + p));
  const english = await guard.englishProblems(nextRows);
  if (english.length) fail(english.map((p) => 'feed after edit: ' + p));
  const dupes = guard.duplicateProblems(edited, nextRows.filter((r) => r['מזהה'] !== id).concat(archive));
  for (const d of dupes) console.log('WARN ' + d + ' (pre-existing or introduced; review it)');

  const changed = Object.keys(patch).filter((k) => k !== 'reason' && JSON.stringify(patch[k]) !== JSON.stringify(row[k]));
  for (const key of changed) console.log('edit   ' + id + ' ' + key + '  (' + String(row[key]).length + ' -> ' + String(patch[key]).length + ' chars)');
  console.log('seal   ' + id + ' hash ' + hash.slice(0, 12));
  console.log('ready  ' + JSON.stringify(ready));
  console.log('guard  ok: ' + nextRows.length + ' feed rows, ' + archive.length + ' archive rows');
  console.log('commit news edit: ' + id + ' ' + reason);

  if (dryRun) { console.log('dry-run: nothing written'); return; }

  const next = JSON.stringify(nextRows, null, 1);
  const tmp = newsPath + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, next);
  const back = fs.readFileSync(tmp, 'utf8');
  if (back !== next) { fs.unlinkSync(tmp); fail('verification of the temporary file failed; nothing written'); }
  const parsed = JSON.parse(back);
  if (parsed.length !== rows.length || JSON.stringify(parsed.find((r) => r['מזהה'] === id)) !== JSON.stringify(edited)) {
    fs.unlinkSync(tmp); fail('verification of the temporary file failed; nothing written');
  }
  fs.renameSync(tmp, newsPath);
  console.log('wrote  ' + newsPath + ' (' + parsed.length + ' rows)');
}

main().catch((e) => { console.error('ABORT ' + (e && e.message || e)); console.error('news-edit: nothing was written.'); process.exit(1); });
