// Every note line under a chart is gone (Ori, 2 Jan). Ori's rule: no chart may show a note - not the source/coverage line, not the
// return-hidden line, not the gaps line, not the weekly/monthly line. This suite pins the removal so a later edit cannot bring
// a note back, and it pins what must survive: the gesture hint in the expanded chart, and the loading / no-data messages.
// Run: node tests/chart-notes-removed.mjs
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const en = readFileSync(new URL('../i18n-en.js', import.meta.url), 'utf8');
const results = [];
const check = (name, fn) => { try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + e.message]); } };

check('the note builder is gone, not just emptied', () => {
  assert.equal(/historyCoverage/.test(html), false, 'historyCoverage is still referenced');
  assert.equal(/dataset\.coverage/.test(html), false, 'something still writes dataset.coverage');
  assert.equal(/model\.coverage/.test(html), false, 'something still reads model.coverage');
});

check('no chart model carries a coverage string', () => {
  const snap = html.slice(html.indexOf('function snap(el){'), html.indexOf('async function expandChart(el){'));
  assert.ok(snap.length > 100, 'the chart snapshot function is in index.html');
  assert.equal(/coverage/.test(snap), false, 'snap() still carries coverage');
});

check('the expanded chart hint is the gesture hint only', () => {
  const line = html.split('\n').find(l => l.includes('const baseHint='));
  assert.ok(line, 'the expanded hint line is in index.html');
  assert.equal(/coverage/i.test(line), false, 'the hint still prefixes a note: ' + line.slice(0, 120));
  assert.ok(line.includes('ui-0027'), 'the pinch/zoom gesture hint is still there');
});

check('the instrument sheet has no note element at all', () => {
  assert.equal(/isCoverage/.test(html), false, 'the sheet still carries an #isCoverage note element or code that fills it');
});

check('none of the note sentences are reachable from the page', () => {
  for (const id of ['ui-0384', 'ui-0385', 'ui-0386', 'ui-0387', 'ui-0388', 'ui-0389', 'ui-0390', 'ui-0379', 'ui-0380', 'ui-0381', 'ui-0382', 'ui-0383']) {
    assert.equal(html.includes(id), false, id + ' is still used by index.html');
  }
});

check('the loading and no-data messages survive', () => {
  for (const id of ['ui-0262', 'ui-0263', 'ui-0672', 'ui-0673']) assert.ok(html.includes(id), id + ' was removed with the notes');
  assert.ok(/\.chart-msg/.test(html), 'the chart message element is still used');
});

check('the English dictionary still resolves every chart string the page asks for', () => {
  // the removal must not have deleted a key the page still uses elsewhere
  for (const id of ['ui-0009', 'ui-0027', 'ui-0028', 'ui-0029']) assert.ok(en.includes('"' + id + '"'), id + ' has no English value');
});

for (const [status, name] of results) console.log(status + ' ' + name);
const failed = results.filter(([s]) => s === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
