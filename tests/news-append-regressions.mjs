// Regressions for scripts/news-append.cjs: the only path that writes a news row.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPT = path.join(ROOT, 'scripts', 'news-append.cjs');

let failed = 0;
const ok = (name, cond, detail) => {
  if (cond) console.log('PASS ' + name);
  else { failed++; console.log('FAIL ' + name + (detail ? ' ' + detail : '')); }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'news-append-'));
const newsPath = path.join(tmp, 'news.json');
const archiveDir = path.join(tmp, 'archive');
fs.mkdirSync(archiveDir);

const base = [
  { 'מזהה': 'n-00001', 'תאריך': '2026-12-30', 'כותרת': 'ישן א', 'טקסט': 'טקסט א', 'קישור': 'https://example.com/a',
    category: 'macro', suppress_push: true, history_insert: true },
  { 'מזהה': 'n-00002', 'תאריך': '2026-12-31', 'כותרת': 'ישן ב', 'טקסט': 'טקסט ב', 'קישור': 'https://example.com/b',
    category: 'macro', suppress_push: false, history_insert: false },
];
const seed = () => fs.writeFileSync(newsPath, JSON.stringify(base, null, 1));
seed();

let counter = 0;
const rowFile = (obj) => {
  const f = path.join(tmp, 'row-' + (++counter) + '.json');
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
const live = (over = {}) => ({
  'תאריך': '2027-01-01', 'כותרת': 'חדש', 'טקסט': '**Not verified against a primary source**\n\nגוף',
  'קישור': 'https://example.com/new-' + (++counter), category: 'macro',
  'מקורות': [{ url: 'https://example.com/src-' + counter, label: 'מקור' }],
  suppress_push: false, history_insert: false, ...over,
});

// 1. a live row appends, gets the next ID and keeps its flags
{
  seed();
  const r = run(['--row', rowFile(live())]);
  const f = feed();
  ok('1: live row appends and the exit is 0', r.code === 0, r.out);
  ok('1b: next ID is assigned', f.length === 3 && f[2]['מזהה'] === 'n-00003', JSON.stringify(f.map((x) => x['מזהה'])));
  ok('1c: flags kept as stated', f[2].suppress_push === false && f[2].history_insert === false);
  ok('1d: הועלה stamped', /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(String(f[2]['הועלה'])));
}

// 2. a row without suppress_push is refused and the feed is untouched
{
  seed();
  const before = fs.readFileSync(newsPath, 'utf8');
  const bad = live(); delete bad.suppress_push;
  const r = run(['--row', rowFile(bad)]);
  ok('2: missing suppress_push aborts', r.code === 1 && /suppress_push must be stated/.test(r.out), r.out);
  ok('2b: feed unchanged', fs.readFileSync(newsPath, 'utf8') === before);
}

// 3. a push-ON row carrying history_insert true is refused
{
  seed();
  const before = fs.readFileSync(newsPath, 'utf8');
  const r = run(['--row', rowFile(live({ history_insert: true }))]);
  ok('3: push-ON with history_insert true aborts', r.code === 1 && /history_insert true/.test(r.out), r.out);
  ok('3b: feed unchanged', fs.readFileSync(newsPath, 'utf8') === before);
}

// 4. a batch keeps each row's own flags: backfill first, live second
{
  seed();
  const backfill = live({ 'כותרת': 'בקפיל', history_insert: true, suppress_push: true });
  const fresh = live({ 'כותרת': 'חי' });
  const r = run(['--row', rowFile(backfill), '--row', rowFile(fresh)]);
  const f = feed();
  ok('4: mixed batch appends both', r.code === 0 && f.length === 4, r.out);
  ok('4b: the backfill keeps true/true', f[2].suppress_push === true && f[2].history_insert === true);
  ok('4c: the live row keeps false/false', f[3].suppress_push === false && f[3].history_insert === false);
  ok('4d: IDs are sequential', f[2]['מזהה'] === 'n-00003' && f[3]['מזהה'] === 'n-00004');
}

// 5. a link already in the feed is refused
{
  seed();
  const r = run(['--row', rowFile(live({ 'קישור': 'https://example.com/a' }))]);
  ok('5: duplicate link aborts', r.code === 1 && /duplicates n-00001/.test(r.out), r.out);
}

// 6. a link already in the frozen archive is refused
{
  seed();
  fs.writeFileSync(path.join(archiveDir, 'p00001.json'),
    JSON.stringify({ items: [{ 'מזהה': 'n-09000', 'קישור': 'https://example.com/frozen', 'תאריך': '2025-01-01' }] }));
  const r = run(['--row', rowFile(live({ 'קישור': 'https://example.com/frozen' }))]);
  ok('6: archive duplicate aborts', r.code === 1 && /duplicate/i.test(r.out), r.out);
  fs.unlinkSync(path.join(archiveDir, 'p00001.json'));
}

// 7. an ID that already exists is refused (this script never edits a row)
{
  seed();
  const r = run(['--row', rowFile(live({ 'מזהה': 'n-00002' }))]);
  ok('7: existing ID aborts', r.code === 1 && /never edits/.test(r.out), r.out);
}

// 8. a row with no link and no sources is refused
{
  seed();
  const bare = live(); delete bare['קישור']; bare['מקורות'] = [];
  const r = run(['--row', rowFile(bare)]);
  ok('8: no link and no sources aborts', r.code === 1 && /no link and no sources/.test(r.out), r.out);
}

// 9. --dry-run writes nothing
{
  seed();
  const before = fs.readFileSync(newsPath, 'utf8');
  const r = run(['--row', rowFile(live()), '--dry-run']);
  ok('9: dry-run exits 0 and writes nothing', r.code === 0 && fs.readFileSync(newsPath, 'utf8') === before, r.out);
  ok('9b: dry-run reports the row it would append', /append n-00003/.test(r.out), r.out);
}

// 10. an English row is sealed with the content-language hash
{
  seed();
  const r = run(['--row', rowFile(live({ 'טקסט_en': '**Not verified against a primary source**\n\nBody', 'כותרת_en': 'New' }))]);
  const f = feed();
  ok('10: english row sealed', r.code === 0 && /^[0-9a-f]{64}$/.test(String(f[2]?._translation?.en?.source_hash)), r.out);
  ok('10b: schema_version 1', f[2]?._translation?.en?.schema_version === 1);
}

// 11. a second row in the same batch duplicating the first is refused
{
  seed();
  const link = 'https://example.com/same-batch';
  const r = run(['--row', rowFile(live({ 'קישור': link })), '--row', rowFile(live({ 'קישור': link }))]);
  ok('11: duplicate inside one batch aborts', r.code === 1 && /duplicate/i.test(r.out), r.out);
  ok('11b: nothing from the batch was written', feed().length === 2);
}

// 12. a feed that is not in this script's byte format is refused rather than reformatted
{
  fs.writeFileSync(newsPath, JSON.stringify(base, null, 2));
  const before = fs.readFileSync(newsPath, 'utf8');
  const r = run(['--row', rowFile(live())]);
  ok('12: foreign format aborts', r.code === 1 && /format/.test(r.out), r.out);
  ok('12b: the file is untouched', fs.readFileSync(newsPath, 'utf8') === before);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
