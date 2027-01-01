/* v522: PDF export delivers a notification that opens the file.
   Rules under test: share() is only ever called synchronously inside the tap (never after an await); the
   built file is stored in Cache Storage under ./__pdf/ with at most 5 kept; the local notification is shown
   only when the permission is already granted (no prompt on export); the tag prefix and data.type keep it
   apart from push notifications; the viewer renders the cached file with the vendored pdf.js; the release
   trio is in sync.
   Run: node tests/pdf-notify-regressions.mjs */
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const sha = name => crypto.createHash('sha256').update(fs.readFileSync(new URL('../' + name, import.meta.url))).digest('hex');
const pdf = read('export-pdf.js');
const sw = read('sw.js');
const viewer = read('pdf-view.html');
const html = read('index.html');
const whats = JSON.parse(read('whatsnew.json'));

const results = [];
const check = (name, fn) => { try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + e.message]); } };
const count = (hay, needle) => hay.split(needle).length - 1;

check('share is never called after an await', () => {
  assert.ok(!/ACTIVATION_MS/.test(pdf), 'the old 4s activation-window heuristic is gone');
  assert.ok(!/Date\.now\(\) - t0 <= /.test(pdf), 'the tap no longer decides to share by elapsed time');
  assert.equal(count(pdf, 'hand(btn, entry, false, diag)'), 1, 'the async path hands off with shareNow = false');
  assert.equal(count(pdf, 'hand(btn, have, true, diag)'), 1, 'only the already-built file is shared, synchronously');
});

check('the async path saves and notifies instead of sharing', () => {
  const at = pdf.indexOf('function saveAndTell(');
  assert.ok(at > 0, 'saveAndTell exists');
  const body = pdf.slice(at, at + 700);
  assert.ok(body.includes('cachePdf(entry)'), 'the file is stored before anything is shown');
  assert.ok(body.includes('notifyReady(entry, url)'), 'the notification is raised from the saved file');
  assert.ok(!/navigator\.share/.test(body), 'saveAndTell never touches navigator.share');
});

check('the cache keeps five files and drops the oldest', () => {
  assert.ok(pdf.includes("PDF_CACHE = 'savage-pdf-v1'"), 'cache name');
  assert.ok(pdf.includes("PDF_DIR = '__pdf/'"), 'same-origin directory');
  assert.ok(pdf.includes('PDF_KEEP = 5'), 'five files');
  assert.ok(pdf.includes('mine.slice(0, Math.max(0, mine.length - PDF_KEEP))'), 'the oldest entries are the ones deleted');
});

check('the notification is local, tagged, and routed by type', () => {
  assert.ok(pdf.includes("g.Notification.permission !== 'granted'"), 'only when the permission is already granted');
  assert.ok(!/requestPermission/.test(pdf), 'the export never asks for permission');
  assert.ok(pdf.includes("'PDF ready'"), 'title');
  assert.ok(pdf.includes("entry.label + ' - The Gap review. Tap to open.'"), 'gap body');
  assert.ok(pdf.includes("tag: 'pdf:' + entry.fileName"), 'a tag per file, prefixed so pushes never collide');
  assert.ok(pdf.includes("data: { type: 'pdf', file: entry.fileName, url: './pdf-view.html?f='"), 'the click carries the viewer url and its type');
});

check('the service worker serves the cached file and routes the click', () => {
  assert.ok(sw.includes("const PDF_CACHE = 'savage-pdf-v1'"), 'one cache name, shared with the exporter');
  assert.ok(sw.includes("url.pathname.indexOf('/__pdf/') >= 0"), 'requests under ./__pdf/ are served from Cache Storage');
  const click = sw.slice(sw.indexOf("addEventListener('notificationclick'"));
  assert.ok(click.indexOf("data.type === 'pdf'") < click.indexOf('alertOpen'), 'the pdf branch comes before the alerts path');
  assert.ok(click.includes('self.clients.openWindow(target)'), 'a click opens the viewer');
  assert.ok(click.includes('c.navigate ? c.navigate(target)'), 'or navigates the existing app window to it');
});

check('the viewer renders the cached file and offers Share and Save', () => {
  assert.ok(viewer.includes("import('./pdf.mjs')"), 'pdf.js is loaded on demand by the viewer only');
  assert.ok(viewer.includes("workerSrc = './pdf.worker.mjs'"), 'the worker is local too');
  assert.ok(viewer.includes("fetch(url, { cache: 'force-cache' })"), 'the file comes from Cache Storage');
  assert.ok(viewer.includes('id="shareBtn"') && viewer.includes('id="saveBtn"'), 'the two buttons Ori asked for');
  assert.ok(!html.includes('pdf.mjs'), 'the app shell never loads pdf.js, so the 3.5 MB stays out of the offline shell');
});

check('the vendored pdf.js is byte-identical to the release', () => {
  assert.equal(sha('pdf.mjs'), '49f16195d418122d8f91a41da3361667fc7d34405d186860e1bb8af4683d6006');
  assert.equal(sha('pdf.worker.mjs'), '8336aabf764cb08c818555a2fd2545e4fed10837146de927564875c93b3c4f83');
  const lic = read('THIRD-PARTY-LICENSES.md');
  assert.ok(lic.includes('49f16195d418122d8f91a41da3361667fc7d34405d186860e1bb8af4683d6006'), 'the licence file records the hash');
  assert.ok(fs.existsSync(new URL('../pdfjs-LICENSE.txt', import.meta.url)), 'Apache-2.0 text is in the repo');
});

check('release trio v522 is in sync', () => {
  const cache = Number(sw.match(/const CACHE = 'portfolio-shell-v(\d+)';/)[1]);
  const ver = Number(html.match(/const APP_VER = (\d+);/)[1]);
  /* the trio must agree with each other and with the newest whatsnew entry; the number itself moves on with
     every release, so it is not pinned here */
  assert.equal(cache, ver, 'sw CACHE and APP_VER agree');
  const newest = Object.keys(whats).find(k => /^v\d+$/.test(k));
  assert.equal(newest, 'v' + ver, 'whatsnew carries the version that is being served');
  assert.deepEqual(whats.v522.he, ['לחיצה על ההתראה פותחת את ה-PDF'], 'the v522 entry is still there');
  assert.deepEqual(whats.v522.en, ['Tap the PDF alert to open the file']);
  assert.ok(whats.v522.en[0].length <= 45 && whats.v522.he[0].length <= 45, 'whatsnew strings stay short');
});

check('the summary line is built from the stored record', () => {
  const store = new Map(), toasts = [], listeners = {};
  const el = () => ({ style: {}, dataset: {}, setAttribute() {}, removeAttribute() {}, appendChild() {}, remove() {}, click() {}, getContext: () => null });
  const document = { addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); }, getElementById: () => null, querySelector: () => null, createElement: el, head: { appendChild() {} }, body: { appendChild() {} }, documentElement: {} };
  const window = { document, console, setTimeout, clearTimeout, URL, JSON, Math, Date, Promise, String, Number, Object, Array, isFinite,
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    location: { search: '', href: 'https://example.test/app/' }, navigator: {}, Notification: undefined, toast: t => toasts.push(t),
    fetch: () => Promise.reject(new Error('offline')), File: function () {}, Blob: function () {}, Request: function () {}, Response: function () {} };
  window.window = window;
  vm.runInNewContext(pdf, window);
  const api = window.ExportPdf;
  assert.equal(api.diagLine(), '', 'nothing to say before the first export');
  store.set('portfolioTracker.pdfDiag.v1', JSON.stringify([
    { at: '2027-01-01T18:00:00Z', kind: 'footnote', route: 'share' },
    { at: '2027-01-01T18:41:00Z', kind: 'gap', route: 'fallback', error: 'NotAllowedError: Permission denied' }
  ]));
  const line = api.diagLine();
  assert.ok(/^PDF: \d\d:\d\d gap fallback NotAllowedError: Permission denied$/.test(line), 'got: ' + line);
  assert.equal(api.diag().length, 2, 'the ring is readable');
});

check('the diagnostics toggle works on the phone with no URL bar and no console', () => {
  /* load the exporter with a stub page and drive the real functions: a long press toggles the flag */
  const store = new Map(), toasts = [], listeners = {};
  const el = () => ({ style: {}, dataset: {}, setAttribute() {}, removeAttribute() {}, appendChild() {}, remove() {}, click() {}, getContext: () => null, getBoundingClientRect: () => ({ width: 380, height: 100 }) });
  const document = {
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    getElementById: () => null, querySelector: () => null, createElement: el,
    head: { appendChild() {} }, body: { appendChild() {} }, documentElement: {}
  };
  const window = {
    document, console, setTimeout, clearTimeout, URL, JSON, Math, Date, Promise, String, Number, Object, Array, isFinite,
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    location: { search: '', href: 'https://example.test/app/' },
    navigator: {}, Notification: undefined, toast: t => toasts.push(t),
    fetch: () => Promise.reject(new Error('offline')), File: function () {}, Blob: function () {}, Request: function () {}, Response: function () {}
  };
  window.window = window;
  vm.runInNewContext(pdf, window);
  const api = window.ExportPdf;
  assert.equal(typeof api.toggleDebug, 'function', 'the toggle is exposed');
  assert.equal(api.debugOn(), false, 'off by default');
  assert.equal(api.toggleDebug(), true, 'first long press turns it on');
  assert.equal(store.get('portfolioTracker.pdfDebug'), '1');
  assert.equal(toasts[toasts.length - 1], 'PDF diagnostics on', 'the phone shows the state');
  assert.equal(api.debugOn(), true);
  assert.equal(api.toggleDebug(), false, 'second long press turns it off');
  assert.equal(store.get('portfolioTracker.pdfDebug'), '0');
  assert.equal(toasts[toasts.length - 1], 'PDF diagnostics off');
  assert.ok(listeners.pointerdown && listeners.pointerdown.length === 1, 'the long press is wired on the document');
  assert.ok(listeners.pointerup && listeners.pointerup.length === 1, 'the press is released cleanly');
  assert.ok(pdf.includes('HOLD_MS = 900'), 'a 0.9s press');
  assert.ok(pdf.includes('if (suppressClick) { suppressClick = false; ev.preventDefault(); return; }'), 'the long press does not also export');
});

check('every export records its route in the last five, and the bug report pre-fills it', () => {
  assert.ok(pdf.includes("const DIAG_KEY = 'portfolioTracker.pdfDiag.v1'"), 'the ring lives in localStorage');
  assert.ok(pdf.includes('DIAG_MAX = 5'), 'the last five exports');
  for (const r of ["'share'", "'save+notify'", "'fallback'"]) assert.ok(pdf.includes('route = ' + r) || pdf.includes('? ' + r + ' :'), 'route recorded: ' + r);
  assert.ok(pdf.includes('function diagLine()'), 'the one-line summary exists');
  assert.ok(pdf.includes("'PDF:', t, last.kind || '', last.route"), 'the line is "PDF: <time> <section> <route> <error>"');
  /* the bug-report form uses the field the Worker already accepts, and only when the box is empty */
  assert.ok(html.includes('window.ExportPdf&&typeof ExportPdf.diagLine===\'function\''), 'the form calls the summary');
  assert.ok(html.includes('if(!text.value.trim()&&'), 'never overwrites something Ori typed');
  assert.ok(!/diagnostics:\{[^}]*pdfExport/.test(html), 'no new key in the Worker payload');
  assert.ok(pdf.includes("DEBUG_KEY = 'portfolioTracker.pdfDebug'"), 'the local debug flag Ori asked for');
  assert.ok(pdf.includes('localStorage.getItem(DEBUG_KEY)'), 'read from the flag');
  assert.ok(pdf.includes("console.info('export-pdf diag', rec)"), 'always on the console');
  assert.ok(pdf.includes('diag: diagRead'), 'readable from the page');
  for (const b of ['shared', 'share-unavailable', 'share-error', 'share-cancelled', 'saved+notified', 'saved+download']) {
    assert.ok(pdf.includes("'" + b + "'"), 'branch recorded: ' + b);
  }
});

for (const [s, n] of results) console.log(s + '  ' + n);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
process.exit(failed ? 1 : 0);
