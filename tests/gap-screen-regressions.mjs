/* The Gap: index validation, gap-bar math, filtering/sorting and the Markdown section renderer.
   Run: node tests/gap-screen-regressions.mjs */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const J = v => JSON.parse(JSON.stringify(v));

function load() {
  const window = {};
  vm.runInNewContext(read('the-gap.js'), { window, console, Date, Math, JSON, Set, Map, isFinite, Object, String, Array, RegExp, Promise, fetch: () => Promise.reject(new Error('offline')) });
  return window.GapCore;
}
const C = load();

/* deliberately fake values: a fixture must never look like a real review of a real company */
const good = () => ({
  id: '2027-01-01-TST', ticker: 'tst', name: 'Test Co', exchange: 'TESTX', currency: 'usd',
  published_at: '2027-01-01T06:04:00+02:00', price_at_publication: 10, fair_value: 13.5,
  method: '10.0x TEST multiple', gap_pct: 35, confidence: 'medium-high', horizon: 'TEST horizon',
  status: 'active', status_note: '', status_date: '',
  key_numbers: [{ label: 'TEST metric', value: '$1.0B TEST' }],
  holdings_disclosure: 'unverified',
  files: { en: 'reviews/2027-01-01-TST.md' }
});

// 1. a valid entry is normalised, not rewritten
{
  const r = C.cleanEntry(good());
  assert.ok(!r.error, r.error);
  const e = r.entry;
  assert.equal(e.ticker, 'TST', 'ticker is upper-cased for display and quotes');
  assert.equal(e.currency, 'USD');
  assert.equal(e.price, 10);
  assert.equal(e.fair, 13.5);
  assert.equal(e.gap_pct, 35, 'gap_pct is carried, never recomputed');
  assert.equal(e.ts, Date.parse('2027-01-01T06:04:00+02:00'));
  assert.deepEqual(J(e.files), { en: 'reviews/2027-01-01-TST.md' }, 'one English file, nothing else');
  assert.equal(e.key_numbers.length, 1);
  assert.equal(e.key_numbers[0].value, '$1.0B TEST', 'values are kept verbatim');
  assert.equal(e.key_numbers[0].label, 'TEST metric');
  console.log('PASS valid entry: normalised ticker/currency, English-only files, published figures carried untouched');
}

// 2. each malformed field is rejected with its own reason, and never half-accepted
{
  const bad = (patch) => { const o = Object.assign(good(), patch); return C.cleanEntry(o).error; };
  assert.equal(bad({ id: '../evil' }), 'id');
  assert.equal(bad({ id: '' }), 'id');
  assert.equal(bad({ ticker: 'NOW; DROP' }), 'ticker');
  assert.equal(bad({ price_at_publication: 0 }), 'price_at_publication');
  assert.equal(bad({ price_at_publication: '81.63' }), 'price_at_publication', 'a string price is not a price');
  assert.equal(bad({ fair_value: -1 }), 'fair_value');
  assert.equal(bad({ gap_pct: null }), 'gap_pct');
  assert.equal(bad({ confidence: 'high-ish' }), 'confidence');
  assert.equal(bad({ status: 'pending' }), 'status');
  /* v521: an unknown holdings value never hides a review; it reads as not_disclosed */
  assert.equal(bad({ holdings_disclosure: 'maybe' }), undefined, 'an unknown holdings value must not reject the review');
  assert.equal(C.cleanEntry(Object.assign(good(), { holdings_disclosure: 'maybe' })).entry.holdings_disclosure, 'not_disclosed');
  assert.equal(C.cleanEntry(Object.assign(good(), { holdings_disclosure: undefined })).entry.holdings_disclosure, 'not_disclosed', 'a missing value reads as not_disclosed');
  assert.equal(C.cleanEntry(Object.assign(good(), { holdings_disclosure: 'not_disclosed' })).entry.holdings_disclosure, 'not_disclosed');
  assert.equal(bad({ published_at: 'yesterday' }), 'published_at');
  assert.equal(bad({ files: { en: 'https://evil.example/x.md' } }), 'files.en', 'absolute URLs are refused');
  assert.equal(bad({ files: { en: 'reviews/../../x.md' } }), 'files.en', 'path traversal is refused');
  assert.equal(bad({ files: {} }), 'files');
  assert.equal(bad({ files: { he: 'reviews/x.he.md' } }), 'files', 'a Hebrew-only file set is not a valid review');
  assert.equal(C.cleanEntry(null).error, 'not an object');
  assert.equal(C.cleanEntry([]).error, 'not an object');
  console.log('PASS invalid entries rejected per field, including absolute and traversing review paths');
}

// 3. key_numbers: junk dropped, capped at six, empty allowed
{
  const six = Array.from({ length: 8 }, (_, i) => ({ label: 'L' + i, value: 'v' + i }));
  const e = C.cleanEntry(Object.assign(good(), { key_numbers: six })).entry;
  assert.equal(e.key_numbers.length, 6, 'more than six are dropped');
  assert.equal(e.key_numbers[5].label, 'L5');
  const mixed = C.cleanEntry(Object.assign(good(), { key_numbers: [{ label: 'x', value: '  ' }, { label: 'y', value: '1x TEST' }, 'nope'] })).entry;
  assert.equal(mixed.key_numbers.length, 1, 'a cell without a value is not a cell');
  assert.equal(mixed.key_numbers[0].value, '1x TEST');
  assert.equal(C.cleanEntry(Object.assign(good(), { key_numbers: [] })).entry.key_numbers.length, 0, 'no key numbers is valid');
  assert.equal(C.cleanEntry(Object.assign(good(), { key_numbers: 'nope' })).entry.key_numbers.length, 0);
  console.log('PASS key_numbers: 1-6 kept in order, blank cells dropped, empty array allowed');
}

// 4. the whole file: valid entries in order, invalid ones reported and skipped
{
  const parsed = C.parseIndex([good(), Object.assign(good(), { id: '2026-12-31-TST2', confidence: 'certain' }), 'junk']);
  assert.equal(parsed.entries.length, 1);
  assert.deepEqual(J(parsed.skipped), [{ index: 1, id: '2026-12-31-TST2', reason: 'confidence' }, { index: 2, id: '', reason: 'not an object' }]);
  assert.equal(parsed.bad, null);
  assert.equal(C.parseIndex({ reviews: [] }).bad, 'not an array', 'a non-array file is a load error, not an empty list');
  assert.deepEqual(J(C.parseIndex([]).entries), []);
  console.log('PASS parseIndex keeps valid entries in file order and reports every skip');
}

// 5. gap bar: marker position, change since publication, clamping, no live price
{
  const e = C.cleanEntry(good()).entry;
  const none = C.barState(e, null);
  assert.equal(none.live, null);
  assert.equal(none.markerPct, null);
  assert.equal(none.closedPct, null, 'no live price means no fill and no marker');
  assert.equal(none.changePct, null);

  const atPrice = C.barState(e, 10);
  assert.equal(Math.round(atPrice.closedPct), 0);
  assert.equal(Math.round(atPrice.changePct), 0);

  const half = C.barState(e, (10 + 13.5) / 2);
  assert.equal(Math.round(half.closedPct), 50, 'halfway between price and fair value is half the gap');
  assert.ok(Math.abs(half.changePct - (((10 + 13.5) / 2) / 10 - 1) * 100) < 1e-9);

  assert.equal(C.barState(e, 13.5).closedPct, 100, 'at fair value the gap is closed');
  assert.equal(C.barState(e, 200).closedPct, 100, 'above fair value the marker stays at the right end');
  assert.equal(C.barState(e, 5).closedPct, 0, 'below the publication price the marker stays at the left end');
  assert.ok(C.barState(e, 5).changePct < 0, 'the change since publication still reads negative');
  assert.equal(C.barState(e, 0).live, null, 'a zero quote is not a price');
  assert.equal(C.barState(Object.assign({}, e, { fair: e.price }), 90).markerPct, null, 'price equal to fair value has no scale');
  console.log('PASS gap bar: marker clamped to the bar, change since publication, missing and degenerate quotes');
}

// 6. filter, sort, counts
{
  const mk = (id, ts, gap, status) => ({ id, ts, gap_pct: gap, status });
  const list = [mk('a', 100, 12, 'active'), mk('b', 300, 40, 'invalidated'), mk('c', 200, 40, 'active'), mk('d', 50, -5, 'closed')];
  assert.deepEqual(J(C.sortEntries(list, 'new').map(e => e.id)), ['b', 'c', 'a', 'd']);
  assert.deepEqual(J(C.sortEntries(list, 'gap').map(e => e.id)), ['b', 'c', 'a', 'd'], 'largest gap first, newest breaks the tie');
  assert.deepEqual(J(C.filterEntries(list, 'active').map(e => e.id)), ['a', 'c']);
  assert.deepEqual(J(C.filterEntries(list, 'invalidated').map(e => e.id)), ['b']);
  assert.equal(C.filterEntries(list, 'all').length, 4);
  assert.deepEqual(J(C.counts(list)), { total: 4, active: 2, invalidated: 1, closed: 1 });
  assert.deepEqual(J(list.map(e => e.id)), ['a', 'b', 'c', 'd'], 'sorting and filtering never mutate the index');
  console.log('PASS filter / sort / counts are pure and keep the index untouched');
}

// 6a. sort by rating (v518): the confidence enum high > medium-high > medium > low, ties newest first, unknown last
{
  const mk = (id, ts, conf, gap) => ({ id, ts, confidence: conf, gap_pct: gap });
  const list = [mk('low1', 100, 'low', 50), mk('hi1', 100, 'high', 10), mk('mh1', 300, 'medium-high', 20),
    mk('md1', 200, 'medium', 30), mk('unk1', 400, 'excellent', 60), mk('hi2', 200, 'high', 5), mk('none1', 500, '', 70)];
  assert.deepEqual(J(C.sortEntries(list, 'rating').map(e => e.id)), ['hi2', 'hi1', 'mh1', 'md1', 'low1', 'none1', 'unk1'],
    'high first, ties newest first, an unknown or missing confidence last');
  assert.deepEqual(J(C.sortEntries(list, 'new').map(e => e.id)), ['none1', 'unk1', 'mh1', 'md1', 'hi2', 'low1', 'hi1'], 'the other sorts are unchanged');
  assert.equal(C.rankOf('HIGH'), 4, 'the enum is read case-insensitively');
  assert.equal(C.rankOf('nonsense'), 0);
  assert.deepEqual(J(C.SORTS), ['new', 'gap', 'rating']);
  assert.deepEqual(J(list.map(e => e.id)), ['low1', 'hi1', 'mh1', 'md1', 'unk1', 'hi2', 'none1'], 'sorting by rating never mutates the list');
  console.log('PASS sort by rating: confidence order, newest breaks ties, unknown last');
}

// 6b. list-card headline: the published gap while active, the change since publication once it is not
{
  const active = C.cleanEntry(good()).entry;
  const a = C.headline(active, 12);
  assert.deepEqual(J(a), { kind: 'gap', value: 35, label: 'gap' }, 'an active review leads with its published gap');

  const dead = C.cleanEntry(Object.assign(good(), { status: 'invalidated' })).entry;
  const d = C.headline(dead, 8);
  assert.equal(d.kind, 'change', 'an invalidated review leads with the change since publication');
  assert.ok(Math.abs(d.value - (8 / 10 - 1) * 100) < 1e-9);
  const closed = C.cleanEntry(Object.assign(good(), { status: 'closed' })).entry;
  assert.equal(C.headline(closed, 11).kind, 'change');
  assert.equal(C.headline(dead, null).value, null, 'no live price leaves the headline empty, it does not fall back to the gap');
  console.log('PASS list-card headline: gap while active, change since publication once invalidated or closed');
}

// 7. confidence dots
{
  assert.deepEqual(['low', 'medium', 'medium-high', 'high', 'bogus'].map(c => C.confDots(c)), ['f', 'ff', 'fff', 'ffff', '']);
  console.log('PASS confidence dots: 1-4 filled, unknown draws none');
}

// 8. Markdown: "## " is one section, order kept, "⚠" is amber, HTML is text
{
  const md = [
    'Intro line before any heading.',
    '',
    '## Company',
    'Intuit sells software to small businesses.',
    '',
    'Second paragraph.',
    '',
    '## ⚠ Stress test',
    '- at 12.0x the shares are worth $276.00',
    '- <script>alert(1)</script> is shown as text',
    '',
    '## Sources',
    'See [the 10-K](https://www.sec.gov/x) and http://insecure.example/y and https://ok.example/z.'
  ].join('\n');
  const doc = C.mdToSections(md);
  assert.equal(doc.sections.length, 3);
  assert.deepEqual(J(doc.sections.map(s => s.title)), ['Company', '⚠ Stress test', 'Sources']);
  assert.deepEqual(J(doc.sections.map(s => s.amber)), [false, true, false], 'only the warning heading is amber');
  assert.equal(doc.sections[0].blocks.length, 2, 'a blank line splits paragraphs');
  assert.equal(doc.sections[1].blocks[0].t, 'ul');
  assert.equal(doc.sections[1].blocks[0].items.length, 2);
  assert.ok(doc.sections[1].blocks[0].items[1].includes('&lt;script&gt;'), 'HTML is escaped, never emitted');
  assert.ok(!/<script/i.test(JSON.stringify(doc)), 'no raw script tag survives');
  const src = doc.sections[2].blocks[0].html;
  assert.ok(src.includes('href="https://www.sec.gov/x"'), 'https markdown links stay links');
  assert.ok(src.includes('href="https://ok.example/z"'), 'a bare https URL becomes a link');
  assert.ok(!src.includes('href="http://insecure.example/y"'), 'plain http is never a link');
  assert.ok(src.includes('target="_blank"') && src.includes('rel="noopener noreferrer"'));
  assert.equal(doc.intro.length, 1, 'text before the first heading is an intro, not a section');
  console.log('PASS markdown: heading per section, order kept, amber on the warning, HTML escaped, https-only links');
}

// 9. Markdown edge cases: empty file, heading-only, quotes, no heading at all
{
  const empty = C.mdToSections('');
  assert.equal(empty.sections.length, 0);
  assert.equal(empty.intro.length, 0);
  const onlyHeading = C.mdToSections('## Company\n');
  assert.equal(onlyHeading.sections.length, 1);
  assert.equal(onlyHeading.sections[0].blocks.length, 0, 'an empty section is still a section');
  const quote = C.mdToSections('## Q\n> management said so\n> and repeated it');
  assert.equal(quote.sections[0].blocks[0].t, 'quote');
  assert.ok(quote.sections[0].blocks[0].html.includes('management said so'));
  const flat = C.mdToSections('just a line\nand another');
  assert.equal(flat.sections.length, 0);
  assert.equal(flat.intro.length, 1);
  assert.equal(C.mdToSections(null).sections.length, 0);
  console.log('PASS markdown edge cases: empty, heading-only, quote block, no headings at all');
}

console.log('\nAll The Gap regression checks passed.');
