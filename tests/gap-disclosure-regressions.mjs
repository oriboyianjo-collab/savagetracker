/* v521: The Gap shows one identical, generic holdings disclosure instead of a per-stock word.
   The per-card "Holdings: ..." line is gone, the review footer and the PDF carry the sentence once,
   and an unknown holdings value never hides a review.
   Run: node tests/gap-disclosure-regressions.mjs */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const SENTENCE = 'Auto-generated research, for information only. The author and the publisher may hold positions in securities discussed and may trade them at any time. This is not investment advice and not a recommendation regarding any security.';
const SENTENCE_HE = 'מחקר אוטומטי, למידע בלבד. ייתכן שלכותב ולמפרסם יש פוזיציות בניירות הערך הנדונים, והם עשויים לסחור בהם בכל עת. אין לראות בכך ייעוץ השקעות או המלצה לגבי נייר ערך כלשהו.';
const gap = read('the-gap.js');
const pdf = read('export-pdf.js');

const window = {};
vm.runInNewContext(gap, { window, console, Date, Math, JSON, Set, Map, isFinite, Object, String, Array, RegExp, Promise, fetch: () => Promise.reject(new Error('offline')) });
const C = window.GapCore;

const results = [];
const check = (name, fn) => { try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + e.message]); } };
const count = (hay, needle) => hay.split(needle).length - 1;

const entry = (patch) => C.cleanEntry(Object.assign({
  id: '2027-01-01-TST', ticker: 'tst', name: 'Test Co', exchange: 'TESTX', currency: 'usd',
  published_at: '2027-01-01T06:04:00+02:00', price_at_publication: 10, fair_value: 13.5,
  method: '10.0x TEST multiple', gap_pct: 35, confidence: 'medium-high', horizon: 'TEST horizon',
  status: 'active', status_note: '', status_date: '',
  key_numbers: [{ label: 'TEST metric', value: '$1.0B TEST' }],
  holdings_disclosure: 'not_disclosed',
  files: { en: 'reviews/2027-01-01-TST.md' }
}, patch));

check('not_disclosed is an accepted value', () => {
  const r = entry({});
  assert.ok(!r.error, r.error);
  assert.equal(r.entry.holdings_disclosure, 'not_disclosed');
});

check('an unknown or missing value never hides a review', () => {
  for (const v of ['maybe', '', undefined, null, 'HELD', 7]) {
    const r = entry({ holdings_disclosure: v });
    assert.ok(!r.error, 'rejected for holdings_disclosure: ' + String(v));
    assert.equal(r.entry.holdings_disclosure, 'not_disclosed', 'unknown value reads as not_disclosed: ' + String(v));
  }
});

check('the generic sentence is the disclosure for not_disclosed', () => {
  assert.equal(C.DISCLOSURE, SENTENCE, 'the English sentence is exactly the approved text');
  assert.equal(C.DISCLOSURE_HE, SENTENCE_HE, 'the Hebrew sentence is exactly the approved text');
  assert.equal(C.disclosureFor('en'), SENTENCE);
  assert.equal(C.disclosureFor('he'), SENTENCE_HE);
  assert.equal(C.holdingsLine('not_disclosed'), SENTENCE_HE, 'the default UI language is Hebrew');
  assert.equal(C.holdingsLine('nonsense'), SENTENCE_HE, 'anything unknown falls back to the sentence');
});

check('the legacy three values keep their own wording', () => {
  for (const v of ['held', 'not_held', 'unverified']) assert.notEqual(C.holdingsLine(v), SENTENCE, v + ' keeps its old label');
});

check('list cards no longer carry a per-card holdings line', () => {
  assert.ok(!gap.includes('gp-hold'), 'the list card holdings element is gone');
  assert.ok(!/holdingsLabel/.test(gap), 'no per-card holdings label function is left');
});

check('the review footer shows the sentence once and nothing else for not_disclosed', () => {
  const at = gap.indexOf("const foot = e.holdings_disclosure === 'not_disclosed'");
  const footer = gap.slice(at, at + 700);
  assert.ok(footer.includes('disclosureFooter(lang())'), 'the footer renders the disclosure block, once');
  assert.ok(!/gap-08/.test(footer.slice(0, footer.indexOf(':'))), 'the short line is not repeated next to it');
});

check('Hebrew UI shows the Hebrew sentence once, English UI shows the English one once', () => {
  const he = C.disclosureFooter('he');
  const en = C.disclosureFooter('en');
  assert.equal(count(he, SENTENCE_HE), 1, 'the Hebrew sentence appears exactly once in the Hebrew footer');
  assert.equal(count(he, SENTENCE), 0, 'the English sentence never appears in the Hebrew footer');
  assert.equal(count(en, SENTENCE), 1, 'the English sentence appears exactly once in the English footer');
  assert.equal(count(en, SENTENCE_HE), 0, 'the Hebrew sentence never appears in the English footer');
  /* v519 lesson: each sentence is its own text-direction block, so its closing period stays at the end */
  assert.ok(he.includes('dir="rtl" lang="he"'), 'the Hebrew block is RTL');
  assert.ok(en.includes('dir="ltr" lang="en"'), 'the English block is LTR');
  assert.equal(count(he, '<footer'), 1, 'one footer element, not two');
  assert.equal(count(en, '<footer'), 1, 'one footer element, not two');
});

check('the PDF stays English whatever the UI language', () => {
  assert.equal(count(pdf, SENTENCE), 1, 'the English sentence is the only disclosure text in export-pdf.js');
  assert.equal(count(pdf, SENTENCE_HE), 0, 'no Hebrew disclosure in the PDF builder');
});

check('the PDF prints the same sentence once, and legacy rows keep the old block', () => {
  assert.equal(count(pdf, SENTENCE), 1, 'one copy of the sentence in export-pdf.js');
  assert.ok(pdf.includes('disclosureText: HOLD_DISCLOSURE'), 'the PDF exposes the sentence for this test');
  assert.ok(pdf.includes('if (generic) {'), 'the not_disclosed branch is explicit');
  assert.ok(pdf.includes("{ t: 'disc', text: HOLD_DISCLOSURE }"), 'the sentence goes out as one wrapping disclosure block');
  assert.ok(pdf.includes("{ t: 'hold', text: hold }"), 'legacy rows still get their holdings line');
});

for (const [s, n] of results) console.log(s + '  ' + n);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
process.exit(failed ? 1 : 0);
