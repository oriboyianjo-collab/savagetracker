/* v526: the "Delete entire portfolio" sheet is translated through I18n.
   Rules under test: every visible string in the sheet comes from an I18n key, so the English sheet carries no Hebrew
   letters; the confirm word is 'DELETE' in English and 'מחק' in Hebrew, and either one is accepted in both languages
   (in the input listener and in the click handler), so a language switch can never block a deletion; the backup,
   import and delete toasts have English values; the release trio (APP_VER / sw CACHE / whatsnew) is v526.
   Run: node tests/delete-sheet-i18n-regressions.mjs */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const html = read('index.html');
const en = read('i18n-en.js');
const sw = read('sw.js');
const whats = JSON.parse(read('whatsnew.json'));

const results = [];
const check = (name, fn) => { try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + e.message]); } };
const HEBREW = /[\u0590-\u05ff]/;

/* the English dictionary, loaded exactly the way the app loads it */
const ids = {};
vm.runInNewContext(en, { I18n: { register() {}, registerIds(v) { Object.assign(ids, v); } } });

/* the sheet builder, cut out of index.html and run against a stub I18n that behaves like the runtime */
const start = html.indexOf('// v526: the whole sheet is translated through I18n');
const end = html.indexOf('function openDeleteAll(){');
assert.ok(start > 0 && end > start, 'the v526 sheet builder is in index.html');
const builder = html.slice(start, end);
const openBody = html.slice(end, html.indexOf('function exportData(){'));
assert.ok(openBody.includes('openSheet(deleteAllSheetHtml(n))'), 'openDeleteAll opens the built sheet');

function sheet(language, n = 7) {
  const ctx = vm.createContext({ I18n: { language, p: (id, src) => (language === 'en' && ids[id] !== undefined ? ids[id] : src) } });
  vm.runInContext(builder, ctx);
  return { ctx, out: ctx.deleteAllSheetHtml(n) };
}
const enSheet = sheet('en').out;
const heSheet = sheet('he').out;

check('every key the sheet uses has an English value', () => {
  const used = [...builder.matchAll(/I18n\.p\("([^"]+)"/g)].map(m => m[1]);
  assert.ok(used.length >= 6, 'the sheet is built from keys, not literals: ' + used.length);
  for (const id of used) {
    assert.notEqual(ids[id], undefined, id + ' has no value in i18n-en.js');
    assert.ok(!HEBREW.test(ids[id]), id + ' still holds Hebrew in i18n-en.js');
  }
});

check('the English sheet contains no Hebrew letters', () => {
  assert.ok(!HEBREW.test(enSheet), 'Hebrew leaked into the English sheet: ' + (enSheet.match(/[\u0590-\u05ff][^<]*/) || [''])[0]);
});

check('the English sheet reads in English, item by item', () => {
  const expected = [
    '<h3>🗑️ Delete entire portfolio', 'aria-label="Close"',
    'This will delete from this device <b>all 7 transactions</b>, positions, closed/hidden/removed positions and saved prices. <b>This cannot be undone.</b>',
    'Step 1 · Backup (strongly recommended)',
    '⬇️ Download backup before deleting',
    'You can restore the portfolio from the file via "Import backup".',
    'Step 2 · Confirm',
    'Also delete settings (fees, tax, indices, update frequency, hidden amounts)',
    'To confirm, type the word: DELETE',
    'placeholder="DELETE"',
    '🗑️ Delete portfolio</button>',
    'id="delCancel">Cancel<',
  ];
  for (const piece of expected) assert.ok(enSheet.includes(piece), 'missing: ' + piece);
});

check('no placeholder is left unfilled', () => {
  assert.ok(!/\{[nw]\}/.test(enSheet), 'unfilled placeholder in the English sheet');
  assert.ok(!/\{[nw]\}/.test(heSheet), 'unfilled placeholder in the Hebrew sheet');
  assert.ok(enSheet.includes('all 7 transactions'), 'the transaction count is substituted');
  assert.ok(sheet('en', 12).out.includes('all 12 transactions'), 'a different count is substituted too');
});

check('the Hebrew sheet keeps its wording and its own confirm word', () => {
  const expected = [
    '<h3>🗑️ מחיקת כל התיק', 'aria-label="סגירה"',
    'פעולה זו תמחק מהמכשיר את <b>כל 7 העסקאות</b>', '<b>אי אפשר לבטל אותה.</b>',
    'שלב 1 · גיבוי (מומלץ מאוד)', '⬇️ הורדת גיבוי לפני מחיקה',
    'אפשר לשחזר את התיק מהקובץ דרך "ייבוא גיבוי".',
    'שלב 2 · אישור',
    'מחק גם הגדרות (עמלות, מס, מדדים, תדירות עדכון, הסתרת סכומים)',
    'כדי לאשר, הקלידו את המילה: מחק',
    'placeholder="מחק"',
    '🗑️ מחק את כל התיק</button>',
    'id="delCancel">ביטול<',
  ];
  for (const piece of expected) assert.ok(heSheet.includes(piece), 'missing: ' + piece);
});

check('both sheets carry the same markup', () => {
  const shape = s => [...s.matchAll(/\b(?:id|class|data-close|style)="[^"]*"/g)].map(m => m[0]);
  assert.deepEqual(shape(enSheet), shape(heSheet), 'the translation changed the markup');
  for (const id of ['delBackup', 'delBackupNote', 'delSettings', 'delWord', 'delGo', 'delCancel'])
    assert.ok(enSheet.includes('id="' + id + '"'), 'missing control: ' + id);
});

check('the confirm word is accepted in both languages', () => {
  for (const language of ['en', 'he']) {
    const ctx = sheet(language).ctx;
    for (const ok of ['DELETE', 'delete', ' Delete ', 'DeLeTe', 'מחק', ' מחק '])
      assert.equal(ctx.deleteConfirmOk(ok), true, language + ' must accept ' + JSON.stringify(ok));
    for (const no of ['', '   ', 'DELET', 'DELETES', 'מחיקה', 'מחק את התיק', 'delete!', null, undefined])
      assert.equal(ctx.deleteConfirmOk(no), false, language + ' must reject ' + JSON.stringify(no));
  }
});

check('the input listener and the click handler share the same check', () => {
  assert.match(openBody, /const syncConfirm = \(\)=>\{ const okW = deleteConfirmOk\(word\.value\); go\.disabled = !okW;/, 'input listener');
  assert.match(openBody, /word\.addEventListener\('input', syncConfirm\)/, 'listener bound');
  assert.match(openBody, /go\.onclick = \(\)=>\{\s*if\(!deleteConfirmOk\(word\.value\)\) return;/, 'click handler');
  assert.equal((openBody.match(/deleteConfirmOk\(/g) || []).length, 2, 'no second, literal word check');
});

check('openDeleteAll holds no hard-coded Hebrew outside I18n', () => {
  const outsideKeys = openBody.replace(/I18n\.p\("[^"]*","(?:[^"\\]|\\.)*"\)/g, 'I18n.p(..)');
  assert.ok(!HEBREW.test(outsideKeys), 'hard-coded Hebrew is back in openDeleteAll: ' + (outsideKeys.match(/[\u0590-\u05ff][^;]*/) || [''])[0]);
  assert.ok(!html.includes('ui-1051'), 'the half-translated ui-1051 key is no longer used');
});

check('the backup, import and delete toasts have English values', () => {
  for (const id of ['ui-1053', 'ui-1056', 'ui-1057', 'ui-1058', 'ui-1061', 'ui-1062']) {
    assert.notEqual(ids[id], undefined, id + ' has no value in i18n-en.js');
    assert.ok(!HEBREW.test(ids[id]), id + ' still holds Hebrew');
  }
});

// v529: the trio is no longer pinned to one release - the suite checks that the three numbers agree and that the v526 delete-sheet
// entry this suite is about is still in the file, so a later version bump cannot break a delete-sheet test.
check('the release trio agrees (APP_VER / sw cache / whatsnew)', () => {
  const v = /const APP_VER = (\d+);/.exec(html);
  assert.ok(v, 'APP_VER is in index.html');
  const n = v[1];
  assert.ok(sw.includes("const CACHE = 'portfolio-shell-v" + n + "';"), 'sw cache matches APP_VER ' + n);
  const entry = whats['v' + n];
  assert.ok(entry && Array.isArray(entry.he) && Array.isArray(entry.en) && entry.he.length && entry.en.length, 'whatsnew has a v' + n + ' entry in both languages');
  for (const line of [...entry.he, ...entry.en]) assert.ok(line.length <= 45, 'whatsnew line over 45 chars: ' + line);
});

check('the v526 delete-sheet note is still in whatsnew', () => {
  assert.deepEqual(whats.v526, { he: ['חלון המחיקה מתורגם לאנגלית'], en: ['Delete sheet now in English'] }, 'whatsnew v526');
});

for (const [status, name] of results) console.log(status + ' ' + name);
const failed = results.filter(([status]) => status === 'FAIL');
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
