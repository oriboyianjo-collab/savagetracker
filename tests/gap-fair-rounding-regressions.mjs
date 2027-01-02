/* v525: the fair value is display-rounded and never shows cents (Ori's rounding rule, 2027-01-02).
   Above 100 to whole dollars; below 100 to the nearest 0.50, with a trailing ".0" dropped; an en dash
   between the two ends of a range. The bar, the track record and the gap percentages are untouched.
   Run: node tests/gap-fair-rounding-regressions.mjs */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const EN = '\u2013';   /* en dash */
const HY = '-';

const gapWin = {};
vm.runInNewContext(read('the-gap.js'), { window: gapWin, console, Date, Math, JSON, Set, Map, isFinite, Object, String, Array, RegExp, Promise, fetch: () => Promise.reject(new Error('offline')) });
const C = gapWin.GapCore;

const pdfSrc = read('export-pdf.js');
const pdfWin = {};
vm.runInNewContext(pdfSrc, { window: pdfWin, console, Date, Math, JSON, isFinite, Object, String, Array, Number, RegExp, Promise,
  document: { addEventListener() {}, getElementById: () => null, querySelector: () => null, createElement: () => ({ style: {} }), head: { appendChild() {} }, body: { appendChild() {} } },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { search: '', href: 'https://x/' }, navigator: {},
  setTimeout, clearTimeout, URL, fetch: () => Promise.reject(new Error('offline')), File: function () {}, Blob: function () {}, Request: function () {}, Response: function () {} });
const P = pdfWin.ExportPdf;

const results = [];
const check = (name, fn) => { try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + e.message]); } };

/* a display entry as cleanEntry hands it to the screen; deliberately fake figures */
const entry = o => Object.assign({
  id: '2027-01-01-TST', ticker: 'TST', name: 'Test Co', exchange: 'TESTX', currency: 'USD',
  published_at: '2027-01-01T06:04:00+02:00', price: 100, fair: 130, fair_low: null, fair_high: null
}, o || {});

check('above 100 the fair value rounds to whole dollars', () => {
  assert.equal(C.fairNum(181.44), '181');
  assert.equal(C.fairNum(181.5), '182');
  assert.equal(C.fairNum(175), '175');
  assert.equal(C.fairNum(1000.49), '1000');
  assert.equal(C.fairText(entry({ fair: 181.44 })), '181', 'the single figure, no symbol, as before');
});

check('below 100 it rounds to the nearest 0.50 and drops a trailing zero', () => {
  assert.equal(C.fairNum(34.24), '34');
  assert.equal(C.fairNum(34.26), '34.5');
  assert.equal(C.fairNum(34.5), '34.5', 'a half stays a half, written .5');
  assert.equal(C.fairNum(34), '34');
  assert.equal(C.fairNum(99.6), '99.5');
  assert.equal(C.fairNum(12.75), '13', 'the half step rounds up, then prints whole');
});

check('the 100 boundary is decided by the value, not by the range', () => {
  assert.equal(C.fairNum(100), '100');
  assert.equal(C.fairNum(100.4), '100');
  assert.equal(C.fairNum(99.9), '100', 'rounds up into whole dollars with no cents left behind');
  assert.ok(C.fairNum(100.4).indexOf('.') < 0 && C.fairNum(99.9).indexOf('.') < 0);
});

check('a range joins its ends with an en dash and carries the symbol once, on the low end', () => {
  assert.equal(C.fairText(entry({ fair: 35.5, fair_low: 34, fair_high: 37 })), '$34' + EN + '37');
  assert.equal(C.fairText(entry({ fair: 35.75, fair_low: 34.5, fair_high: 37 })), '$34.5' + EN + '37');
  assert.equal(C.fairText(entry({ fair: 182.5, fair_low: 175, fair_high: 190 })), '$175' + EN + '190');
  const t = C.fairText(entry({ fair: 35.5, fair_low: 34, fair_high: 37 }));
  assert.ok(t.indexOf(HY) < 0, 'no hyphen anywhere in a range: ' + t);
  assert.equal(t.split('$').length - 1, 1, 'one symbol, on the low end');
});

check('an unknown currency gets no invented symbol, and a bad value prints the dash', () => {
  assert.equal(C.fairText(entry({ currency: 'JPY', fair: 120, fair_low: 110, fair_high: 130 })), '110' + EN + '130');
  assert.equal(C.fairText(entry({ currency: 'ILS', fair: 35.5, fair_low: 34, fair_high: 37 })), '\u20aa34' + EN + '37');
  assert.equal(C.fairNum(null), '\u2014');
  assert.equal(C.fairNum(undefined), '\u2014');
});

check('the review header and the card ends print the same rounded text', () => {
  const src = read('the-gap.js');
  assert.ok(src.includes("const fairText = e => hasRange(e) ? money(e.fair_low, e.currency) + DASH + fairNum(e.fair_high) : fairNum(e.fair)"), 'one formatter for both');
  assert.ok(src.includes('fairTextHtml(e)'), 'the card ends and the big ends go through it');
  assert.ok(src.includes("'<div class=\"gp-ends cap\"><span><b>' + num2(e.price) + '</b>"), 'the price at publication keeps its cents');
  assert.ok(src.includes("'<div class=\"gp-ends\"><span>' + num2(e.price) + '</span>"), 'on the card too');
});

check('the bar and the track record still use the exact fair_value', () => {
  const e = entry({ price: 100, fair: 181.44, fair_low: null, fair_high: null });
  const st = C.barState(e, 140.72);
  assert.ok(Math.abs(st.closedPct - 50) < 1e-9, 'halfway to 181.44, not to 181: ' + st.closedPct);
  assert.ok(Math.abs(st.closedPct - (40.72 / 81) * 100) > 0.1, 'the rounded 181 would move the marker');
  const src = read('the-gap.js');
  assert.ok(src.includes('const price = +e.price, fair = +e.fair;'), 'barState reads the stored fair value');
});

check('the gap percentages stay at one decimal', () => {
  const e = entry({ price: 100, fair: 120, fair_low: 110.4, fair_high: 130.4 });
  const g = C.gapRangeHtml(e);
  assert.ok(g.includes('+10.4%') && g.includes('+30.4%'), 'one decimal at both ends: ' + g);
  assert.ok(g.includes('+10.4%' + EN + '+30.4%'), 'and the same en dash: ' + g);
  const inner = g.replace(/^[^>]*>/, '').replace(/<[^>]*>/g, '');
  assert.ok(inner.indexOf(HY) < 0, 'no hyphen in the percent range itself: ' + inner);
  const act = entry({ price: 100, fair: 120, gap_pct: 20, status: 'active' });
  assert.equal(C.headline(act, 150).value, 20, 'the published gap is shown as published, not recomputed');
});

check('the PDF header prints the same rounded figures', () => {
  assert.equal(P.fairRange({ fair: 181.44, currency: 'USD' }), '181');
  assert.equal(P.fairRange({ fair: 182.5, fair_low: 175, fair_high: 190, currency: 'USD' }), '$175' + EN + '190');
  assert.equal(P.fairRange({ fair: 35.5, fair_low: 34, fair_high: 37, currency: 'USD' }), '$34' + EN + '37');
  assert.equal(P.fairRange({ fair: 35.75, fair_low: 34.5, fair_high: 37, currency: 'USD' }), '$34.5' + EN + '37');
  assert.equal(P.fairRange({ fair: 120, fair_low: 110, fair_high: 130, currency: 'JPY' }), '110' + EN + '130');
  assert.equal(P.fairRange({ fair: 120, fair_low: 130, fair_high: 110, currency: 'USD' }), '120', 'a reversed range falls back to the midpoint');
  assert.ok(pdfSrc.includes("value: Number(e.price).toFixed(2)"), 'the PDF price at publication keeps its cents');
  assert.ok(pdfSrc.includes("+ gapRangeSuffix(e)"), 'the PDF gap row still carries the range in one decimal');
  assert.ok(pdfSrc.includes("f((lo / p - 1) * 100) + DASH + f((hi / p - 1) * 100)"), 'with the en dash');
});

check('the display rule lives in one helper per file, exported for tests', () => {
  assert.equal(typeof C.fairNum, 'function');
  assert.equal(typeof P.fairNum, 'function');
  assert.equal(P.fairNum(181.44), C.fairNum(181.44), 'the screen and the PDF agree');
  assert.equal(P.fairNum(34.26), C.fairNum(34.26));
});

check('the review text and the published price are not rewritten by the rounding', () => {
  const src = read('the-gap.js');
  assert.ok(!/num2\(k\.value\)|fairNum\(k\.value\)/.test(src), 'key numbers print as published');
  assert.ok(src.includes("<b dir=\"auto\">' + esc(k.value) + '</b>"), 'key numbers keep their own text');
});

for (const [s, n] of results) console.log(s + '  ' + n);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
process.exit(failed ? 1 : 0);
