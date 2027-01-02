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
/* the notification decision returns a promise, so those checks are collected and awaited before the summary */
const pending = [];
const acheck = (name, fn) => pending.push(Promise.resolve().then(fn).then(
  () => results.push(['PASS', name]),
  e => results.push(['FAIL', name + ' :: ' + e.message])));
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

/* ------------------------------------------------------------------ v524: the Android wrapper */
/* A stub page that loads the real exporter. over = what the environment has: SavageNative, Notification,
   navigator.serviceWorker, I18n. */
const vmWindow = (over = {}) => {
  const store = new Map(), toasts = [], listeners = {};
  const el = () => ({ style: {}, dataset: {}, setAttribute() {}, removeAttribute() {}, appendChild() {}, remove() {}, click() {}, getContext: () => null });
  const document = { addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); }, getElementById: () => null, querySelector: () => null, createElement: el, head: { appendChild() {} }, body: { appendChild() {} }, documentElement: {} };
  const window = Object.assign({
    document, console, setTimeout, clearTimeout, URL, JSON, Math, Date, Promise, String, Number, Object, Array, isFinite,
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    location: { search: '', href: 'https://example.test/app/index.html' },
    navigator: {}, Notification: undefined, toast: t => toasts.push(t),
    fetch: () => Promise.reject(new Error('offline')), File: function () {}, Blob: function () {}, Request: function () {}, Response: function () {}
  }, over);
  window.window = window;
  vm.runInNewContext(pdf, window);
  return { api: window.ExportPdf, store, toasts, listeners };
};

acheck('the app wrapper gets the alert through the native bridge', async () => {
  const calls = [];
  const { api } = vmWindow({ SavageNative: { permission: () => 'granted', notify: function () { calls.push([].slice.call(arguments)); } } });
  const branch = await api.notifyReady({ kind: 'gap', label: 'ONON', fileName: 'TheGap_ONON_2027-01-01.pdf' }, 'blob:x');
  assert.equal(branch, 'native', 'the bridge is used, not the absent Notification API');
  assert.equal(calls.length, 1, 'exactly one native notification');
  const [title, body, url, tag] = calls[0];
  assert.equal(title, 'PDF ready');
  assert.equal(body, 'ONON - The Gap review. Tap to open.', 'the same body the browser path uses');
  assert.equal(url, 'https://example.test/app/pdf-view.html?f=TheGap_ONON_2027-01-01.pdf', 'an in-scope viewer URL under the app scope');
  assert.equal(tag, 'pdf:TheGap_ONON_2027-01-01.pdf', 'the same tag prefix as the web path, so pushes never collide');
  assert.equal(api.nativePermission(), 'granted');
});

acheck('a permission that is not granted means no alert and no prompt', async () => {
  const calls = [], asks = [];
  const { api } = vmWindow({ SavageNative: { permission: () => 'denied', notify: function () { calls.push(1); }, requestPermission: () => asks.push(1) } });
  assert.equal(await api.notifyReady({ kind: 'news', label: 'AAPL', fileName: 'x.pdf' }, ''), 'no-permission');
  assert.equal(calls.length, 0, 'nothing is shown');
  assert.equal(asks.length, 0, 'and the export never asks for the permission');
});

acheck('the browser PWA path is untouched', async () => {
  const shown = [];
  const reg = { showNotification: function (t, o) { shown.push([t, o]); return Promise.resolve(); } };
  const { api } = vmWindow({ Notification: { permission: 'granted' }, navigator: { serviceWorker: { ready: Promise.resolve(reg) } } });
  assert.equal(await api.notifyReady({ kind: 'gap', label: 'ONON', fileName: 'f.pdf' }, ''), 'shown');
  assert.equal(shown.length, 1);
  assert.equal(shown[0][0], 'PDF ready');
  assert.equal(shown[0][1].tag, 'pdf:f.pdf');
  assert.equal(shown[0][1].data.url, './pdf-view.html?f=f.pdf', 'the service worker still gets the relative url');
});

acheck('an absolute app URL, with no alert parameter', async () => {
  const calls = [];
  const { api } = vmWindow({ SavageNative: { permission: () => 'granted', notify: function () { calls.push([].slice.call(arguments)); return true; } } });
  await api.notifyReady({ kind: 'gap', label: 'ONON', fileName: 'a b.pdf' }, '');
  assert.equal(calls[0][2], 'https://example.test/app/pdf-view.html?f=a%20b.pdf', 'built from location.href, encoded');
  assert.ok(!/[?&]al=/.test(calls[0][2]), 'no "al" parameter: that shape belongs to the alert inbox');
  assert.ok(pdf.includes("new URL('pdf-view.html?f=' + encodeURIComponent(entry.fileName), location.href).href"), 'the URL is absolute');
});

acheck('a bridge that returns false is recorded as native-failed', async () => {
  const { api, store } = vmWindow({ SavageNative: { permission: () => 'granted', notify: () => false, openSettings() {} } });
  assert.equal(await api.notifyReady({ kind: 'news', label: 'AAPL', fileName: 'x.pdf' }, ''), 'native-failed');
});

acheck('permission "default" counts as not granted, and still never prompts', async () => {
  const calls = [], asks = [];
  const { api } = vmWindow({ SavageNative: { permission: () => 'default', notify: function () { calls.push(1); return true; }, requestPermission: () => asks.push(1) } });
  assert.equal(await api.notifyReady({ kind: 'gap', label: 'ONON', fileName: 'x.pdf' }, ''), 'no-permission');
  assert.equal(calls.length, 0, 'nothing shown while the permission was never asked');
  assert.equal(asks.length, 0, 'and no prompt on an export');
});

acheck('the hint says where to turn notifications on, in the app language', async () => {
  const he = vmWindow({ I18n: { language: 'he' } }).api;
  assert.match(he.permissionHint(), /הגדרות/, 'Hebrew UI, Hebrew hint');
  const en = vmWindow({ I18n: { language: 'en' } }).api;
  assert.match(en.permissionHint(), /Settings > Apps > Savage Tracker > Notifications/, 'English UI, English hint');
  assert.equal(en.settingsLabel(), 'Settings', 'the button label');
  assert.match(he.settingsLabel(), /הגדרות/);
  assert.match(he.failedHint(), /לא הצלחתי להציג התראה/, 'the failed case has its own line');
  assert.match(en.failedHint(), /could not be shown/);
});

check('the refused and failed cases offer the settings button', () => {
  assert.ok(pdf.includes("typeof sn.openSettings === 'function'"), 'the button needs the native settings hook');
  assert.ok(pdf.includes('notifyAction(permissionHint(), settingsLabel(), () => sn.openSettings())'), 'not granted: settings');
  assert.ok(pdf.includes('notifyAction(failedHint(), settingsLabel(), () => sn.openSettings())'), 'failed: settings');
  assert.ok(pdf.includes("document.getElementById('export-pdf-act')"), 'a toast that can carry one button');
});

check('the viewer reads the cache directly when the worker is not in control', () => {
  assert.ok(viewer.includes("await fetch(url, { cache: 'force-cache' })"), 'the worker path is tried first');
  assert.ok(viewer.includes("const cache = await caches.open('savage-pdf-v1')"), 'then the same cache the exporter wrote');
  assert.ok(viewer.includes('const hit = await cache.match(url)'), 'matched by the same URL the exporter used');
  assert.ok(viewer.includes('if (hit) return hit.arrayBuffer()'), 'and the bytes come from there');
  assert.ok(viewer.includes("if (!(navigator.share && navigator.canShare)) { const sb = $('shareBtn'); if (sb) sb.remove(); }"), 'Share is hidden where it cannot share');
  assert.ok(viewer.includes("a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))"), 'Save stays a blob download for the wrapper to intercept');
});

check('a refused permission explains itself instead of doing nothing', () => {
  assert.ok(pdf.includes("if (branch === 'no-permission') {"), 'the refused case explains itself');
  assert.ok(pdf.includes("} else notify('Saved to Downloads');"), 'every other failure keeps the plain fallback');
  assert.ok(pdf.includes("branch === 'shown' || branch === 'native'"), 'a native alert counts as delivered');
  assert.ok(pdf.includes("'saved+notified-native'"), 'and is recorded as its own branch');
  assert.ok(pdf.includes("nativePermission: nativeBridge() ? nativePerm(nativeBridge()) : ''"), 'the record carries the native permission');
});

check('the summary line names the native permission', () => {
  const { api, store } = vmWindow({});
  store.set('portfolioTracker.pdfDiag.v1', JSON.stringify([
    { at: '2027-01-01T18:41:00Z', kind: 'gap', route: 'fallback', native: true, nativePermission: 'denied', permission: 'none' }
  ]));
  const line = api.diagLine();
  assert.match(line, /^PDF: \d\d:\d\d gap fallback native-perm=denied$/, 'got: ' + line);
});

await Promise.all(pending);

for (const [s, n] of results) console.log(s + '  ' + n);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
process.exit(failed ? 1 : 0);
