/* v523: markdown tables in review sections, plus the optional fair-value range, thesis and catalyst.
   Run: node tests/gap-fields-regressions.mjs */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const window = {};
vm.runInNewContext(read('the-gap.js'), { window, console, Date, Math, JSON, Set, Map, isFinite, Object, String, Array, RegExp, Promise, fetch: () => Promise.reject(new Error('offline')) });
const C = window.GapCore;

const results = [];
const check = (name, fn) => { try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + e.message]); } };

const MD = [
  '## Valuation',
  'Intro line.',
  '',
  '| Scenario | Fair value | Gap |',
  '| --- | ---: | ---: |',
  '| Bear | $150 | -18% |',
  '| Base | $181.44 | +30.4% |',
  '| Bull | $194.40 | +39.7% |',
  '',
  'After the table.'
].join('\n');

check('a markdown table becomes a table block, header first', () => {
  const doc = C.mdToSections(MD);
  const blocks = doc.sections[0].blocks;
  const tbl = blocks.filter(b => b.t === 'table')[0];
  assert.ok(tbl, 'the table block exists');
  assert.deepEqual(Array.from(tbl.head), ['Scenario', 'Fair value', 'Gap']);
  assert.equal(tbl.rows.length, 3);
  assert.deepEqual(Array.from(tbl.rows[1]), ['Base', '$181.44', '+30.4%']);
  assert.equal(blocks.filter(b => b.t === 'p').length, 2, 'the paragraphs around it survive');
  assert.ok(!JSON.stringify(blocks).includes('---'), 'the separator row is consumed');
});

check('numeric columns are detected and only those are right-aligned', () => {
  const tbl = C.mdToSections(MD).sections[0].blocks.filter(b => b.t === 'table')[0];
  assert.deepEqual(Array.from(tbl.numeric), [false, true, true]);
  for (const v of ['$150', '-18%', '1,234.5', '—', '']) assert.equal(C.isNumericCell(v), true, v + ' is numeric');
  /* a percent followed by the amount it maps to is still a number: his table reads "+2.0% ($28.50)" */
  for (const v of ['+2.0% ($28.50)', '-17.7% ($23.00)', '+21.7% - +32.5%', '(1,234.50)', '$23.00-25.00']) assert.equal(C.isNumericCell(v), true, v + ' is numeric');
  for (const v of ['Base', 'Bear case', 'Q3 2026 revenue', '1-3x', 'n/a']) assert.equal(C.isNumericCell(v), false, v + ' is not numeric');
});

check('a percent-with-amount column is numeric end to end', () => {
  const doc = C.mdToSections(['## Downside', '', '| Scenario | Implied |', '| --- | --- |', '| Bear | -17.7% ($23.00) |', '| Base | +2.0% ($28.50) |'].join('\n'));
  const tbl = doc.sections[0].blocks.filter(b => b.t === 'table')[0];
  assert.deepEqual(Array.from(tbl.numeric), [false, true], 'the implied column is numeric');
  const html = C.tableHtml(tbl);
  assert.ok(html.includes('<td class="gp-num">+2.0% ($28.50)</td>'), 'and its cells carry the right-align class');
  assert.ok(html.includes('<th class="gp-num">Implied</th>'), 'with the heading over them');
});

check('the table renders as a scrollable table with a pinned first column', () => {
  const tbl = C.mdToSections(MD).sections[0].blocks.filter(b => b.t === 'table')[0];
  const html = C.tableHtml(tbl);
  assert.ok(html.startsWith('<div class="gp-tblwrap"><table class="gp-tbl">'), 'wrapped for sideways scrolling');
  assert.equal((html.match(/<th[ >]/g) || []).length, 3, 'three header cells');
  assert.equal((html.match(/<tr>/g) || []).length, 4, 'header row plus three body rows');
  assert.ok(html.includes('<td class="gp-num">$181.44</td>'), 'numeric cells carry the right-align class');
  assert.ok(html.includes('<td>Base</td>'), 'text cells do not');
  assert.ok(html.includes('<th class="gp-num">Fair value</th>'), 'a numeric heading is right-aligned over its numbers too');
  assert.ok(html.includes('<th>Scenario</th>'), 'a text heading stays plain');
  const css = read('index.html');
  assert.ok(css.includes('.gp-tbl th:first-child,.gp-tbl td:first-child{position:sticky'), 'first column pinned');
  assert.ok(css.includes('.gp-tblwrap{margin:10px 0;overflow-x:auto'), 'scrolls sideways');
  assert.ok(css.includes('.gp-tbl th.gp-num,.gp-tbl td.gp-num{text-align:right'), 'numbers right-aligned, heading with them');
  /* the app already owns a global .num{display:inline-block}: a cell wearing it leaves the table grid */
  assert.ok(css.includes('.num{direction:ltr;unicode-bidi:isolate;display:inline-block}'), 'the global .num rule is still there');
  assert.ok(!/<t[dh] class="num"/.test(html), 'table cells never wear the app-wide num class');
});

check('a line that only looks like a table stays a paragraph', () => {
  const doc = C.mdToSections('## X\n\n| not a table\n\nplain | text\n');
  assert.equal(doc.sections[0].blocks.filter(b => b.t === 'table').length, 0);
});

const base = (patch) => Object.assign({
  id: '2027-01-01-TST', ticker: 'TST', name: 'Test Co', exchange: 'TESTX', currency: 'usd',
  published_at: '2027-01-01T06:04:00+02:00', price_at_publication: 100, fair_value: 120,
  method: '10.0x TEST', gap_pct: 20, confidence: 'medium-high', horizon: '1 year', status: 'active',
  key_numbers: [], holdings_disclosure: 'not_disclosed', files: { en: 'reviews/2027-01-01-TST.md' }
}, patch);

check('an optional fair-value range is carried, and a bad one is dropped without hiding the review', () => {
  const ok = C.cleanEntry(base({ fair_value_low: 110, fair_value_high: 130 }));
  assert.ok(!ok.error);
  assert.equal(ok.entry.fair_low, 110);
  assert.equal(ok.entry.fair_high, 130);
  for (const bad of [{ fair_value_low: 130, fair_value_high: 110 }, { fair_value_low: 110 }, { fair_value_low: '110', fair_value_high: 130 }, { fair_value_low: -1, fair_value_high: 130 }]) {
    const r = C.cleanEntry(base(bad));
    assert.ok(!r.error, 'still a review: ' + JSON.stringify(bad));
    assert.equal(r.entry.fair_low, null, 'range dropped');
    assert.equal(r.entry.fair_high, null);
  }
});

check('the range shows on the ends and in the header, while the bar keeps the midpoint', () => {
  const e = C.cleanEntry(base({ fair_value_low: 110, fair_value_high: 130 })).entry;
  assert.equal(C.hasRange(e), true);
  assert.equal(C.fairText(e), '$110\u2013130', 'v525: whole dollars above 100, en dash between the ends');
  const plain = C.cleanEntry(base({})).entry;
  assert.equal(C.hasRange(plain), false);
  assert.equal(C.fairText(plain), '120', 'v525: no cents on the single figure either');
  const g = C.gapRangeHtml(e);
  assert.ok(g.includes('+10.0%') && g.includes('+30.0%'), 'gap at both ends of the range: ' + g);
  assert.ok(g.includes('+10.0%\u2013+30.0%'), 'v525: the percent range uses the same en dash: ' + g);
});

check('thesis and catalyst are carried, truncated, and a bad date is dropped', () => {
  const e = C.cleanEntry(base({ thesis: 'One sentence about the business.', catalyst: 'Q4 results', catalyst_date: '2027-02-05' })).entry;
  assert.equal(e.thesis, 'One sentence about the business.');
  assert.equal(e.catalyst, 'Q4 results');
  assert.equal(e.catalyst_date, '2027-02-05');
  const bad = C.cleanEntry(base({ catalyst: 'Q4 results', catalyst_date: 'sometime' })).entry;
  assert.equal(bad.catalyst, 'Q4 results');
  assert.equal(bad.catalyst_date, '', 'an unparseable date is dropped');
  const long = C.cleanEntry(base({ thesis: 'x'.repeat(400) })).entry;
  assert.equal(long.thesis.length, 240, 'capped so the header cannot grow');
});

check('old reviews without the new fields behave exactly as before', () => {
  const e = C.cleanEntry(base({})).entry;
  assert.equal(e.thesis, ''); assert.equal(e.catalyst, ''); assert.equal(e.catalyst_date, '');
  assert.equal(e.fair_low, null); assert.equal(e.fair_high, null);
  assert.equal(C.gapRangeHtml(e), '', 'no extra gap text');
});

check('the range gap shows on the list card as well as in the header, and in the PDF gap row', () => {
  const src = read('the-gap.js');
  assert.ok(src.includes('+ gapRangeHtml(e) + \'<span class="gp-hlabel">\''), 'card headline carries the range');
  const pdfSrc = read('export-pdf.js');
  assert.ok(pdfSrc.includes("+ gapRangeSuffix(e)"), 'the PDF gap row carries it too');
  assert.ok(pdfSrc.includes('function gapRangeSuffix(e)'), 'and it is computed from the same range');
});

check('the review header renders thesis and catalyst when present', () => {
  const src = read('the-gap.js');
  assert.ok(src.includes('e.thesis ? \'<div class="gp-thesis" dir="ltr" lang="en">\''), 'thesis under the company name, as its own LTR block');
  assert.ok(src.includes("' \u00b7 ' + esc(String(e.catalyst_date).slice(0, 10))"), 'the date sits inside the same isolated run as the catalyst text');
  assert.ok(src.includes('e.catalyst ? \'<div class="gp-cat" dir="ltr">'), 'catalyst line, as its own LTR block');
  assert.ok(src.includes("(e.catalyst_date ? ' \u00b7 ' + esc(String(e.catalyst_date).slice(0, 10)) : '')"), 'with its date');
  const css = read('index.html');
  assert.ok(css.includes('-webkit-line-clamp:2'), 'thesis capped at two lines');
});


check('the PDF carries the table, the thesis, the catalyst and the range', () => {
  const pdfSrc = read('export-pdf.js');
  assert.ok(pdfSrc.includes("if (b.t === 'table') ops.push({ t: 'table'"), 'tables become a PDF op');
  assert.ok(pdfSrc.includes("case 'table': {"), 'and are drawn as a grid');
  assert.ok(pdfSrc.includes('const textOf = c => Array.isArray(c)'), 'a cell joins its runs instead of printing [object Object]');
  assert.ok(!pdfSrc.includes('numeric[i] && !bold'), 'the header is not excluded from its column alignment');
  assert.ok(pdfSrc.includes('const tx = numeric[i] ? x + widths[i] - pad'), 'header and body share the column alignment');
  assert.ok(pdfSrc.includes("pdf.rect(M, y, CONTENT_W, h, 'F')"), 'the header tint fills its own row, not the band above it');
  assert.ok(pdfSrc.includes('rows.forEach(r => drawRow(r, false, null));\n          y += 18;'), 'and the next paragraph clears the table');
  assert.ok(pdfSrc.includes("case 'note': {"), 'the thesis and catalyst use the muted note op');
  assert.ok(pdfSrc.includes("if (e.thesis) ops.push({ t: 'note', text: e.thesis })"), 'thesis printed');
  assert.ok(pdfSrc.includes("'Catalyst: ' + e.catalyst"), 'catalyst printed');
  assert.ok(pdfSrc.includes("value: fairRange(e)"), 'the header cell uses the range');
  /* the range formatter itself, driven directly */
  const win = {};
  vm.runInNewContext(pdfSrc, { window: win, console, Date, Math, JSON, isFinite, Object, String, Array, Number, RegExp, Promise,
    document: { addEventListener() {}, getElementById: () => null, querySelector: () => null, createElement: () => ({ style: {} }), head: { appendChild() {} }, body: { appendChild() {} } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { search: '', href: 'https://x/' }, navigator: {},
    setTimeout, clearTimeout, URL, fetch: () => Promise.reject(new Error('offline')), File: function () {}, Blob: function () {}, Request: function () {}, Response: function () {} });
  const F = win.ExportPdf.fairRange;
  assert.equal(F({ fair: 120, currency: 'USD' }), '120', 'v525: no range: the single figure, rounded, no cents');
  assert.equal(F({ fair: 120, fair_low: 110, fair_high: 130, currency: 'USD' }), '$110\u2013130', 'v525: rounded, en dash');
  assert.equal(F({ fair: 120, fair_low: 110, fair_high: 130, currency: 'JPY' }), '110\u2013130', 'no symbol invented for an unknown currency');
  assert.equal(F({ fair: 120, fair_low: 130, fair_high: 110 }), '120', 'a reversed range falls back to the midpoint');
});

for (const [s, n] of results) console.log(s + '  ' + n);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
process.exit(failed ? 1 : 0);
