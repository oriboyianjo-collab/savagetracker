'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const FOLDER = 'news-archive-frozen';
const MANIFEST = `${FOLDER}/manifest.json`;
const LINKS = `${FOLDER}/links.txt`;
const PAGE_SIZE = 300;
const sha = (...parts) => {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part);
  return hash.digest('hex');
};
const isSha = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const rowId = row => typeof row['מזהה'] === 'string' && row['מזהה'] !== '' ? row['מזהה'] : null;
function numericId(row) {
  const match = /^n-([0-9]+)$/.exec(rowId(row) || '');
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isSafeInteger(n)) throw new Error(`Unsafe numeric ID: ${rowId(row)}`);
  return n;
}
const isRow = o => o !== null && typeof o === 'object' && !Array.isArray(o);
const json = o => JSON.stringify(o);
const pageId = n => `p${String(n).padStart(5, '0')}`;
function check(ok, message) { if (!ok) throw new Error(message); }
function idsOf(rows, label) {
  const ids = new Map(), numbers = new Set();
  for (const row of rows) {
    check(isRow(row), `Invalid item in ${label}`);
    const id = rowId(row), n = numericId(row);
    if (id === null) continue;  // ID-less live rows are distinct and never archived.
    check(!ids.has(id) && (n === null || !numbers.has(n)), `Duplicate ID ${id} in ${label}`);
    ids.set(id, row);
    if (n !== null) numbers.add(n);
  }
  return ids;
}
function linksBytes(items) {
  const links = new Set();
  for (const o of items) {
    const sources = o['מקורות'];
    check(sources == null || Array.isArray(sources), `Invalid sources for ${rowId(o)}`);
    for (const url of [o['קישור'], ...(sources || []).map(s => s?.url)]) {
      if (url == null || url === '') continue;
      check(typeof url === 'string' && !/[\r\n]/.test(url), `Invalid link for ${rowId(o)}`);
      links.add(url);
    }
  }
  return Buffer.from([...links].sort().join('\n') + '\n');
}
function manifestInfo(bytes) {
  const m = JSON.parse(bytes);
  check(m && m.version === 1 && m.page_size === PAGE_SIZE && Array.isArray(m.pages) &&
    Number.isSafeInteger(m.total) && m.total >= 0 && Number.isSafeInteger(m.max_id) && m.max_id >= 0 &&
    isSha(m.links_sha256) && Array.isArray(m.order), 'Invalid frozen manifest');
  const ids = new Set();
  for (const id of m.order) {
    if (id === null) continue;
    check(typeof id === 'string' && id && !ids.has(id), 'Invalid frozen display order');
    const n = numericId({ 'מזהה': id });
    check(n === null || n <= m.max_id, 'Frozen display order exceeds max_id');
    ids.add(id);
  }
  let total = 0, prev = -1;
  for (const [i, p] of m.pages.entries()) {
    const id = pageId(i + 1);
    check(p && /^p[0-9]{5}$/.test(id) && p.id === id && p.file === `${FOLDER}/${id}.json` && isSha(p.sha256) &&
      Number.isSafeInteger(p.count) && p.count >= 1 && p.count <= PAGE_SIZE &&
      (i === m.pages.length - 1 || p.count === PAGE_SIZE) &&
      Number.isSafeInteger(p.min_id) && p.min_id > prev && Number.isSafeInteger(p.max_id) &&
      p.max_id >= p.min_id && p.max_id <= m.max_id, `Invalid frozen page entry ${id}`);
    total += p.count;
    prev = p.max_id;
  }
  check(total === m.total, 'Frozen manifest total mismatch');
  return { manifest: m, orderIds: ids };
}
function validateFrozen(bytes, read) {
  const { manifest, orderIds } = manifestInfo(bytes);
  const items = [], pages = [];
  for (const p of manifest.pages) {
    const raw = read(p.file);
    check(sha(raw) === p.sha256, `SHA-256 mismatch for ${p.id}`);
    const page = JSON.parse(raw);
    check(page && page.version === 1 && page.page === Number(p.id.slice(1)) && page.count === p.count &&
      Array.isArray(page.items) && page.items.length === p.count, `Count/header mismatch for ${p.id}`);
    let prev = -1;
    for (const [i, row] of page.items.entries()) {
      check(isRow(row), `Invalid news item in ${p.id}`);
      const n = numericId(row);
      check(n !== null && n > prev && (i > 0 || n === p.min_id) &&
        (i < page.items.length - 1 || n === p.max_id) && orderIds.has(rowId(row)),
      `ID range, order, or display position mismatch for ${p.id}`);
      prev = n;
      items.push(row);
    }
    pages.push({ ...p, items: page.items, raw });
  }
  const rawLinks = read(LINKS);
  check(sha(rawLinks) === manifest.links_sha256 && rawLinks.equals(linksBytes(items)), 'Frozen links.txt mismatch');
  return { bytes, manifest, items, pages };
}
function readFrozen(dir) {
  try { fs.lstatSync(path.join(dir, FOLDER)); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const read = file => fs.readFileSync(path.join(dir, file));
  return validateFrozen(read(MANIFEST), read);
}
function unionInOriginalOrder(live, frozen) {
  if (!frozen) return live;
  const liveBy = idsOf(live, 'news.json'), frozenBy = idsOf(frozen.items, FOLDER);
  for (const [id, old] of frozenBy) {
    if (!liveBy.has(id)) continue;
    check(json(old) === json(liveBy.get(id)), `Conflicting frozen duplicate: ${id}`);
  }
  const idless = live.filter(row => rowId(row) === null);
  const used = new Set();
  const rows = [];
  let blank = 0;
  for (const id of frozen.manifest.order) {
    const row = id === null ? idless[blank++] : liveBy.get(id) || frozenBy.get(id);
    if (row) { rows.push(row); used.add(row); }
  }
  for (const row of live) if (!used.has(row)) rows.push(row);
  // Publishers append records. Do not silently reorder live records if a writer inserted or moved one.
  const liveSet = new Set(live);
  const expected = live.filter(row => !frozenBy.has(rowId(row)));
  const actual = rows.filter(row => liveSet.has(row) && !frozenBy.has(rowId(row)));
  check(expected.length === actual.length && expected.every((row, i) => row === actual[i]),
    'Live row order no longer matches frozen display positions');
  idsOf(rows, 'frozen and live union');
  return rows;
}
module.exports = { FOLDER, MANIFEST, LINKS, PAGE_SIZE, sha, rowId, numericId, isRow, json, pageId,
  check, idsOf, linksBytes, readFrozen, validateFrozen, unionInOriginalOrder };
