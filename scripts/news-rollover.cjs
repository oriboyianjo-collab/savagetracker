'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { FOLDER, MANIFEST, LINKS, PAGE_SIZE, sha, rowId, numericId, json, pageId, check, idsOf,
  linksBytes, readFrozen, validateFrozen, unionInOriginalOrder } = require('./news-frozen.cjs');

const KEEP = 2000, LIMIT = 6000000, NEWS = 'news.json';
const guard = require('./news-publish-guard.cjs');
const formats = {
  compact: json,
  default: rows => json(rows).replace(/"(?:\\.|[^"\\])*"|[,:]/gs, s => s.length === 1 ? s + ' ' : s),
  'indent 2': rows => JSON.stringify(rows, null, 2),
  'indent 1': rows => JSON.stringify(rows, null, 1),
};
function readNews(bytes) {
  const text = bytes.toString('utf8'), newlines = text.match(/\n*$/)[0];
  const body = text.slice(0, text.length - newlines.length), items = JSON.parse(body);
  check(Array.isArray(items), 'news.json is not an item array');
  idsOf(items, NEWS);
  for (const [format, serialize] of Object.entries(formats)) {
    if (Buffer.from(serialize(items) + newlines).equals(bytes)) return { items, format, newlines };
  }
  throw new Error('news.json format not reproduced exactly; refusing to rewrite');
}
function pageFile(next, items) {
  const id = pageId(next);
  const raw = Buffer.from(json({ version: 1, page: next, count: items.length, items }));
  return { entry: { id, file: `${FOLDER}/${id}.json`, count: items.length, min_id: numericId(items[0]),
    max_id: numericId(items.at(-1)), sha256: sha(raw) }, raw };
}
function greatest(rows, floor = 0) {
  return rows.reduce((max, row) => Math.max(max, numericId(row) ?? 0), floor);
}
function verifyPlan(before, news, frozen, maxId) {
  const after = unionInOriginalOrder(news.items, frozen);
  const expected = idsOf(before, 'before'), live = idsOf(news.items, 'kept'), archived = idsOf(frozen.items, 'archived');
  const combined = idsOf(after, 'after');
  const missing = [...expected.keys()].filter(id => !combined.has(id)).length;
  const overlap = [...archived.keys()].filter(id => live.has(id)).length;
  const duplicates = news.items.length + frozen.items.length - after.length;
  check(!missing && !overlap && !duplicates && before.length === after.length, 'Missing, extra, or duplicate rows');
  for (const [i, row] of before.entries()) {
    check(json(row) === json(after[i]), `Changed or displaced item ${rowId(row) ?? `at position ${i}`}`);
  }
  const nums = news.items.map(numericId).filter(n => n !== null);
  const keptCount = Math.min(KEEP, before.filter(row => numericId(row) !== null).length);
  const least = nums.reduce((n, id) => Math.min(n, id), Infinity);
  const most = nums.reduce((n, id) => Math.max(n, id), -Infinity);
  check(nums.length === keptCount && (!keptCount || (most === greatest(before) &&
    (!frozen.items.length || least > numericId(frozen.items.at(-1))))), 'Incorrect kept numeric-ID range');
  check(frozen.manifest.max_id === maxId, 'Incorrect frozen max_id');
  return { overlap, missing, duplicates, keptMin: keptCount ? least : null, keptMax: keptCount ? most : null };
}
function planSplit(bytes, frozen, initial = false) {
  const news = readNews(bytes);
  check(!initial || !frozen, '--initial requires no existing frozen archive');
  const before = unionInOriginalOrder(news.items, frozen);
  const frozenIDs = idsOf(frozen?.items || [], FOLDER);
  const uncopied = news.items.filter(row => !frozenIDs.has(rowId(row)));
  const numeric = uncopied.filter(row => numericId(row) !== null);
  if (!initial && (bytes.length <= LIMIT || news.items.filter(row => numericId(row) !== null).length <= KEEP)) return null;
  const maxId = greatest(before, frozen?.manifest.max_id || 0);
  const toMove = numeric.sort((a, b) => numericId(a) - numericId(b)).slice(0, Math.max(0, numeric.length - KEEP));
  const moved = new Set(toMove);
  const kept = uncopied.filter(row => !moved.has(row));
  const changes = new Map();
  const pages = (frozen?.manifest.pages || []).slice();
  if (toMove.length && pages.length) {
    const last = pages.at(-1);
    check(numericId(toMove[0]) > last.max_id, 'A live ID is below the frozen append boundary; manual review required');
    if (last.count < PAGE_SIZE) {
      const { entry, raw } = pageFile(pages.length,
        frozen.pages.at(-1).items.concat(toMove.splice(0, PAGE_SIZE - last.count)));
      pages[pages.length - 1] = entry;
      changes.set(entry.file, raw);
    }
  }
  const allFrozen = [...(frozen?.items || []), ...numeric.filter(row => moved.has(row))];
  for (let i = 0; i < toMove.length; i += PAGE_SIZE) {
    const { entry, raw } = pageFile(pages.length + 1, toMove.slice(i, i + PAGE_SIZE));
    pages.push(entry);
    changes.set(entry.file, raw);
  }
  const links = linksBytes(allFrozen);
  // The unchanged date sorter uses source row position for ties. Persist the pre-split order separately from page bodies.
  const manifest = { version: 1, page_size: PAGE_SIZE, pages, total: allFrozen.length, max_id: maxId,
    links_sha256: sha(links), order: before.map(rowId) };
  changes.set(LINKS, links);
  changes.set(MANIFEST, Buffer.from(json(manifest)));
  changes.set(NEWS, Buffer.from(formats[news.format](kept) + news.newlines));
  const prior = new Map((frozen?.pages || []).map(p => [p.file, p.raw]));
  const plannedFrozen = validateFrozen(changes.get(MANIFEST), f => changes.get(f) ?? prior.get(f));
  const plannedNews = readNews(changes.get(NEWS));
  // Every path that rewrites news.json runs the publish guard first. A rollover never adds or edits a
  // card, so the flag sweep is the relevant check, over the whole live feed (the rows it keeps and the
  // rows it moves). Missing flags on a row that predates the convention are not a rollover's business
  // (requireFlags false); a push-ON row carrying history_insert true is, because the split would carry
  // that row into the archive still muted.
  const guardProblems = guard.feedFlagProblems(news.items, { requireFlags: false });
  check(guardProblems.length === 0, 'news.json fails the publish guard; refusing to roll over:\n  ' + guardProblems.join('\n  '));
  const proof = verifyPlan(before, plannedNews, plannedFrozen, maxId);
  return { changes, before, maxId, proof, beforeItems: news.items.length, afterItems: kept.length,
    format: news.format, frozenPages: pages.length, frozenItems: plannedFrozen.items.length };
}
function writeChanges(dir, changes) {
  fs.mkdirSync(path.join(dir, FOLDER), { recursive: true });
  const staged = [];
  try {
    for (const [file, bytes] of changes) {
      const dest = path.join(dir, file), temp = `${dest}.${randomUUID()}.tmp`;
      staged.push([temp, dest]);
      fs.writeFileSync(temp, bytes, { flag: 'wx' });
    }
    for (const [temp, dest] of staged) fs.renameSync(temp, dest);
  } finally {
    for (const [temp] of staged) fs.rmSync(temp, { force: true });
  }
}
function run(dir, initial, dryRun) {
  const input = path.join(dir, NEWS), bytes = fs.readFileSync(input);
  const plan = planSplit(bytes, readFrozen(dir), initial);
  if (!plan) { console.log('no rollover needed'); return; }
  if (!dryRun) {
    check(fs.readFileSync(input).equals(bytes), 'news.json changed while rollover was being prepared');
    writeChanges(dir, plan.changes);
    const afterBytes = fs.readFileSync(input);
    check(afterBytes.equals(plan.changes.get(NEWS)), 'Written news.json bytes differ from plan');
    const written = readFrozen(dir);
    check(written.bytes.equals(plan.changes.get(MANIFEST)), 'Written frozen manifest differs from plan');
    verifyPlan(plan.before, readNews(afterBytes), written, plan.maxId);
  }
  console.log(JSON.stringify({ mode: initial ? 'initial' : 'rolling', dry_run: dryRun,
    before: { bytes: bytes.length, items: plan.beforeItems },
    after: { bytes: plan.changes.get(NEWS).length, items: plan.afterItems, format: plan.format },
    frozen_pages: plan.frozenPages, frozen_items: plan.frozenItems, max_id: plan.maxId,
    ...plan.proof, result: 'PASS' }, null, 2));
}
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    check(args.every(a => a === '--initial' || a === '--dry-run') && new Set(args).size === args.length,
      'Usage: node scripts/news-rollover.cjs [--initial] [--dry-run]');
    run(process.cwd(), args.includes('--initial'), args.includes('--dry-run'));
  } catch (e) {
    console.error(`news-rollover FAIL: ${e.message}`);
    process.exitCode = 1;
  }
}
module.exports = { planSplit, readNews, verifyPlan, formats };
