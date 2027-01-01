// Regressions for scripts/news-edit.cjs: the only path that changes an existing news row.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPT = path.join(ROOT, 'scripts', 'news-edit.cjs');
if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
const { createRequire } = await import('node:module');
const require_ = createRequire(import.meta.url);
require_(path.join(ROOT, 'content-language.js'));
const guard = require_(path.join(ROOT, 'scripts', 'news-publish-guard.cjs'));
const CL = globalThis.ContentLanguage;

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (cond) console.log('PASS ' + name);
  else { failed++; console.log('FAIL ' + name + ' ' + detail); }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'news-edit-'));
const newsPath = path.join(tmp, 'news.json');
const archiveDir = path.join(tmp, 'archive');
fs.mkdirSync(archiveDir);

const seeded = () => [
  { 'מזהה': 'n-00001', 'category': 'macro', 'sectors': [], 'tags_version': 1,
    'כותרת': 'כותרת א', 'כותרת_en': 'Title A', 'summary': 'תקציר א', 'summary_en': 'Summary A',
    'טקסט': '**Not verified against a primary source**\n\nגוף א', 'טקסט_en': '**Not verified against a primary source**\n\nBody A',
    'קישור': 'https://example.com/a', 'מקורות': [{ url: 'https://example.com/a', label: 'מקור', label_en: 'Source' }],
    'source_date_basis': 'basis A', 'תאריך': '2027-01-01', 'הועלה': '2027-01-01 10:00',
    'history_insert': false, 'suppress_push': false, 'symbols': [],
    _translation: { en: { schema_version: 1, source_hash: 'placeholder' } } },
  { 'מזהה': 'n-00002', 'category': 'macro', 'sectors': [], 'tags_version': 1,
    'כותרת': 'כותרת ב', 'כותרת_en': 'Title B', 'summary': 'תקציר ב', 'summary_en': 'Summary B',
    'טקסט': '**Not verified against a primary source**\n\nגוף ב', 'טקסט_en': '**Not verified against a primary source**\n\nBody B',
    'קישור': 'https://example.com/b', 'מקורות': [{ url: 'https://example.com/b', label: 'מקור', label_en: 'Source' }],
    'source_date_basis': 'basis B', 'תאריך': '2026-12-31', 'הועלה': '2026-12-31 10:00',
    'history_insert': true, 'suppress_push': true, 'symbols': ['X'],
    _translation: { en: { schema_version: 1, source_hash: 'placeholder' } } },
];
// The fixture rows must start ready, so seal them before anything else.
const seed = async () => {
  const rows = seeded();
  for (const r of rows) r._translation = { en: { schema_version: 1, source_hash: await CL.sourceHash('news', r) } };
  fs.writeFileSync(newsPath, JSON.stringify(rows, null, 1));
};
await seed();

let counter = 0;
const patchFile = (obj) => {
  const f = path.join(tmp, 'patch-' + (++counter) + '.json');
  fs.writeFileSync(f, JSON.stringify(obj, null, 1));
  return f;
};
const run = (args) => {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, '--news', newsPath, '--archive', archiveDir, ...args],
      { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status ?? 1, out: (e.stdout || '') + (e.stderr || '') };
  }
};
const feed = () => JSON.parse(fs.readFileSync(newsPath, 'utf8'));
const rowOf = (id) => feed().find((r) => r['מזהה'] === id);

// 1. a body update in both languages applies, is re-sealed and stays ready
{
  await seed();
  const before = rowOf('n-00001');
  const r = run(['--id', 'n-00001', '--patch', patchFile({
    reason: 'adds the named ministers',
    'טקסט': before['טקסט'] + '\n\nפסקה חדשה.',
    'טקסט_en': before['טקסט_en'] + '\n\nA new paragraph.',
  })]);
  const after = rowOf('n-00001');
  ok('1: a bilingual body edit applies', r.code === 0, r.out);
  ok('1b: the body changed in both languages', after['טקסט'].includes('פסקה חדשה') && after['טקסט_en'].includes('A new paragraph'));
  ok('1c: the row is still English-ready', (await CL.readiness('news', after)).ready === true);
  ok('1d: the seal changed', after._translation.en.source_hash !== before._translation.en.source_hash);
  ok('1e: the other row is untouched', JSON.stringify(rowOf('n-00002')) === JSON.stringify(feed()[1]));
  ok('1f: the commit message is printed', /commit news edit: n-00001 adds the named ministers/.test(r.out), r.out);
}

// 2. protected fields are refused
for (const [field, value] of [['suppress_push', true], ['תאריך', '2026-01-01'], ['קישור', 'https://example.com/z'], ['symbols', ['Y']], ['מזהה', 'n-00009'], ['category', 'company']]) {
  await seed();
  const before = fs.readFileSync(newsPath, 'utf8');
  const patch = { reason: 'x', 'טקסט': 'גוף חדש', 'טקסט_en': 'New body' };
  patch[field] = value;
  const r = run(['--id', 'n-00001', '--patch', patchFile(patch)]);
  ok('2: ' + field + ' is refused', r.code === 1 && /not editable/.test(r.out), r.out);
  ok('2b: feed unchanged after ' + field, fs.readFileSync(newsPath, 'utf8') === before);
}

// 3. one language alone is refused
{
  await seed();
  const r = run(['--id', 'n-00001', '--patch', patchFile({ reason: 'x', 'טקסט': 'רק עברית' })]);
  ok('3: a Hebrew-only body change is refused', r.code === 1 && /must change together/.test(r.out), r.out);
}

// 4. sources can be appended but never removed or rewritten
{
  await seed();
  const good = run(['--id', 'n-00001', '--patch', patchFile({
    reason: 'adds a second source',
    'מקורות': [{ url: 'https://example.com/a', label: 'מקור', label_en: 'Source' }, { url: 'https://example.com/a2', label: 'מקור 2', label_en: 'Source 2' }],
  })]);
  ok('4: a source can be appended', good.code === 0 && rowOf('n-00001')['מקורות'].length === 2, good.out);

  await seed();
  const removed = run(['--id', 'n-00001', '--patch', patchFile({ reason: 'x', 'מקורות': [] })]);
  ok('4b: removing a source is refused', removed.code === 1 && /never removed/.test(removed.out), removed.out);

  await seed();
  const rewritten = run(['--id', 'n-00001', '--patch', patchFile({
    reason: 'x', 'מקורות': [{ url: 'https://example.com/other', label: 'אחר', label_en: 'Other' }],
  })]);
  ok('4c: rewriting an existing source is refused', rewritten.code === 1, rewritten.out);

  await seed();
  const noLabel = run(['--id', 'n-00001', '--patch', patchFile({
    reason: 'x', 'מקורות': [{ url: 'https://example.com/a', label: 'מקור', label_en: 'Source' }, { url: 'https://example.com/a3', label: 'עברית בלבד' }],
  })]);
  ok('4d: an appended source without label_en fails the readiness check', noLabel.code === 1 && /English/.test(noLabel.out), noLabel.out);
}

// 5. an unknown row, an archive row and a missing reason are refused
{
  await seed();
  const unknown = run(['--id', 'n-99999', '--patch', patchFile({ reason: 'x', 'טקסט': 'א', 'טקסט_en': 'A' })]);
  ok('5: an unknown ID is refused', unknown.code === 1 && /not in/.test(unknown.out), unknown.out);

  await seed();
  fs.writeFileSync(path.join(archiveDir, 'p00001.json'), JSON.stringify({ items: [{ 'מזהה': 'n-05000', 'קישור': 'https://example.com/old' }] }));
  const archived = run(['--id', 'n-05000', '--patch', patchFile({ reason: 'x', 'טקסט': 'א', 'טקסט_en': 'A' })]);
  ok('5b: an archive-only row is refused', archived.code === 1 && /frozen archive/.test(archived.out), archived.out);
  fs.unlinkSync(path.join(archiveDir, 'p00001.json'));

  await seed();
  const noReason = run(['--id', 'n-00001', '--patch', patchFile({ 'טקסט': 'א', 'טקסט_en': 'A' })]);
  ok('5c: a missing reason is refused', noReason.code === 1 && /reason/.test(noReason.out), noReason.out);
}

// 6. dry-run writes nothing
{
  await seed();
  const before = fs.readFileSync(newsPath, 'utf8');
  const r = run(['--id', 'n-00001', '--dry-run', '--patch', patchFile({ reason: 'x', 'טקסט': 'גוף', 'טקסט_en': 'Body' })]);
  ok('6: dry-run exits 0 and writes nothing', r.code === 0 && fs.readFileSync(newsPath, 'utf8') === before, r.out);
}

// 7. the immutable fields survive an applied edit
{
  await seed();
  const before = rowOf('n-00001');
  const r = run(['--id', 'n-00001', '--patch', patchFile({
    reason: 'title and basis update',
    'כותרת': 'כותרת חדשה', 'כותרת_en': 'New title', 'source_date_basis': 'basis new',
  })]);
  const after = rowOf('n-00001');
  const same = ['מזהה', 'תאריך', 'הועלה', 'קישור', 'suppress_push', 'history_insert', 'category', 'symbols']
    .every((k) => JSON.stringify(before[k]) === JSON.stringify(after[k]));
  ok('7: an applied edit leaves every protected field alone', r.code === 0 && same, r.out);
  ok('7b: the feed still passes the guard sweep', guard.feedFlagProblems(feed()).length === 0);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
