// v528: a navigation from the More menu or the bottom nav must first close an open instrument (stock) card and the other overlays, through the
// existing close paths, then open the destination. Node only: the real setTab / closeNavOverlays / closeSheet are sliced out of index.html and run
// in a vm whose unknown globals are inert stubs, so the assertions are about the real navigation function, not a copy of it.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, runInContext} from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function lineOf(prefix) {
  const i = html.indexOf(prefix);
  assert.ok(i >= 0, 'missing source line: ' + prefix);
  return html.slice(i, html.indexOf('\n', i));
}
function slice(a, b) {
  const i = html.indexOf(a), j = html.indexOf(b, i + 1);
  assert.ok(i >= 0 && j > i, 'missing source region: ' + a.slice(0, 60));
  return html.slice(i, j);
}

// ---------- a DOM small enough to be honest ----------
function el(id, cls = '') {
  const set = new Set(cls ? cls.split(' ').filter(Boolean) : []);
  const node = {
    id, hidden: false, textContent: '', innerHTML: '', dataset: {}, children: [], parentElement: null,
    classList: {
      add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c),
      toggle: (c, on) => { if (on === undefined) { set.has(c) ? set.delete(c) : set.add(c); } else if (on) set.add(c); else set.delete(c); },
    },
    _cls: set,
    setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { delete this[k]; }, getAttribute(k) { return this[k] ?? null; },
    focus() {}, scrollTo() {}, append(c) { this.children.push(c); c.parentElement = this; }, querySelector() { return null; },
    querySelectorAll() { return []; }, closest() { return null; }, addEventListener() {}, remove() { this.removed = true; },
    isConnected: true, getClientRects: () => [], getBoundingClientRect: () => ({left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0}),
  };
  return node;
}

const ELS = new Map();
const $ = id => { if (!ELS.has(id)) ELS.set(id, el(id)); return ELS.get(id); };
const calls = [];
const NAV = [];
const ui = {tab: 'market'};
const wlData = {lists: [{id: 'w1', items: []}], cur: 'w1'};
const ovUi = {open: false};
let navRestoring = false;
const removed = [];
const doc = {
  hidden: false,
  body: el('body'),
  documentElement: el('html'),
  querySelector: sel => (sel === '.ib-bg.open' ? null : null),
  querySelectorAll: () => [],
  addEventListener() {},
  createElement: () => el('x'),
  getElementById: id => $(id),
};

// every global the real setTab touches but this test does not care about: an inert function that records nothing
const inert = new Proxy(function () {}, {
  get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : inert),
  apply: () => inert, construct: () => ({}),
});
const stubs = {
  $, document: doc, ui, wlData, ovUi, NAV,
  sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
  localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
  requestAnimationFrame: f => f(), setTimeout: (f) => f(), clearTimeout() {}, console,
  moreClose: () => { calls.push('moreClose'); return true; },
  navDrop: t => { const i = NAV.findIndex(x => x.t === t); if (i >= 0) NAV.splice(i, 1); calls.push('navDrop:' + t); },
  navPush: e => { NAV.push(e); calls.push('navPush:' + e.t); },
  navActive: () => {}, repPopClose: () => {}, srchClose: () => calls.push('srchClose'),
  footnoteJournal: {closeReader: () => calls.push('fnClose'), load: () => {}},
  frontierJournal: {closeReader: () => calls.push('frClose'), load: () => {}},
  CompareScreen: {open() {}, close() {}}, GapScreen: {open() {}, close() {}},
  computeAll: () => ({positions: []}), renderHeat: () => {}, posTableAvgActive: () => false,
  ChartTools: null,
};
// `navRestoring` is a script-level let in index.html; the extracted setTab reads and writes it, so it must live in the context as a plain global
let WIN = null; // `window` reflects the vm globals, the way the page's window does
const ctx = createContext(new Proxy(Object.assign({}, stubs), {
  get(t, k) {
    if (k === 'window') return WIN;
    if (k in t) return t[k];
    if (k === 'navRestoring') return navRestoring;
    return inert;
  },
  set(t, k, v) { if (k === 'navRestoring') { navRestoring = v; return true; } t[k] = v; return true; },
  has() { return true; },
}));
WIN = new Proxy({}, {get: (_, k) => (k === 'then' ? undefined : ctx[k]), set: (_, k, v) => { ctx[k] = v; return true; }});

runInContext([
  'let instSheet = null, sheetOpener = null, sheetSym = null, posChart = null, posLive = null, posDet = null;',
  'function __setChart(c){ posChart = c; }',
  'function __navRestoring(v){ navRestoring = v; }',
  'let navRestoring = false;',
  'function backLayerDiscard(){ return false; }',
  'function obStop(){}',
  'let navOrderDraft = null, navVisibleDraft = null, moreOrderDraft = null, finSel = null, heatKey = "", mktRange = "1D", wlMenu = null, wlGlide = null, wlLastCur = null, repEnter = false, calEnter = false;',
  lineOf('function closeSheet(){'),
  slice('function closeNavOverlays(){', 'function setTab('),
  slice('function setTab(', '// ---- News tab (v53)'),
].join('\n'), ctx);

// the sheet: opened the way the app opens it (classes on #sheet / #sheetBg, a chart, a NAV step)
function openStockSheet() {
  const sheet = $('sheet'), bg = $('sheetBg');
  sheet.classList.add('open'); bg.classList.add('open');
  const chart = el('chart');
  // script-level `let`s are lexical bindings in the vm, so they are set from inside it, never as context properties
  runInContext('instSheet = {it:{sym:"SYN"}}; sheetSym = "SYN";', ctx);
  ctx.__setChart(chart);
  NAV.push({t: 'sheet'});
  return {sheet, bg, chart};
}
const sheetOpen = () => $('sheet').classList.contains('open') || $('sheetBg').classList.contains('open');

// ---------- 1. every More-menu destination closes an open stock card first, then opens the destination ----------
const MORE = [
  ['frontier', 'Frontier'], ['footnote', 'The Footnote'], ['gap', 'The Gap'], ['market', 'Markets'], ['ov', 'Overlap'],
  ['fin', 'Financials'], ['compare', 'Compare'], ['rep', 'Reports'], ['cal', 'Economic calendar'],
];
for (const [tab, label] of MORE) {
  calls.length = 0; NAV.length = 0;
  const {chart} = openStockSheet();
  ctx.setTab(tab);
  assert.equal(sheetOpen(), false, `${label}: the stock card is closed`);
  assert.equal(chart.removed, true, `${label}: the sheet chart is torn down by closeSheet`);
  assert.equal(runInContext('instSheet', ctx), null, `${label}: instSheet is cleared`);
  assert.equal(NAV.some(e => e.t === 'sheet'), false, `${label}: the sheet's history step is popped`);
  assert.equal(ui.tab, tab, `${label}: the destination opened`);
  assert.equal(calls.includes('moreClose'), true, `${label}: the More popover is closed too`);
  assert.equal(NAV.some(e => e.t === 'tab'), true, `${label}: the tab switch is still one history step`);
}

// ---------- 2. the same from the bottom nav (any tab, not only More pages) ----------
for (const tab of ['portfolio', 'watch', 'news', 'settings']) {
  NAV.length = 0;
  openStockSheet();
  ctx.setTab(tab);
  assert.equal(sheetOpen(), false, `bottom nav -> ${tab}: the stock card is closed`);
  assert.equal(ui.tab, tab, `bottom nav -> ${tab}: the destination opened`);
}

// ---------- 3. a back/forward restore keeps its own sheet (navRestoring) ----------
NAV.length = 0;
openStockSheet();
ctx.__navRestoring(true);
ctx.setTab('portfolio');
assert.equal(sheetOpen(), true, 'a restore does not tear its own sheet down');
ctx.__navRestoring(false);

// ---------- 4. the other overlays go through their own close paths ----------
NAV.length = 0;
let toolsClosed = 0, settingsClosed = 0;
ctx.ChartTools = {isOpen: () => true, close: () => { toolsClosed++; }};
const cp = $('chartsSettingsPage'); cp.hidden = false;
ctx.closeChartsSettings = () => { settingsClosed++; cp.hidden = true; };
ctx.setTab('market');
assert.equal(toolsClosed, 1, 'the chart tools panel is closed through ChartTools.close');
assert.equal(settingsClosed, 1, 'the charts settings page is closed through closeChartsSettings');

// ---------- 5. nothing open: the navigation is unchanged ----------
NAV.length = 0; ctx.ChartTools = {isOpen: () => false, close() {}}; cp.hidden = true;
calls.length = 0; ui.tab = 'market';
ctx.setTab('portfolio');
assert.equal(calls.filter(c => c === 'navPush:tab').length, 1, 'a plain tab switch still pushes exactly one step');
assert.equal(calls.includes('closeSheet'), false, 'and closes nothing that was not open');

// ---------- 6. source shape: one place, both entry points ----------
assert.ok(/function setTab\(tab,[^]*?moreClose\(\);\n  closeNavOverlays\(\);/.test(html), 'setTab closes the overlays right after the More popover');
for (const key of MORE.map(x => x[0])) assert.ok(new RegExp(`\\{key:'${key}'`).test(html), 'More page ' + key + ' exists');
assert.ok(/open:e=>\{setTab\('frontier'\)/.test(html) && /open:\(\)=>setTab\('market'\)/.test(html), 'More pages navigate through setTab, so the fix covers the menu and the bottom nav');
assert.ok(/function closeNavOverlays\(\)\{[^]*?closeSheet\(\)/.test(html), 'the sheet is closed through closeSheet, not by hiding the DOM');
assert.ok(/closeNavOverlays\(\)\{[^]*?if\(typeof navRestoring!=='undefined' && navRestoring\) return;/.test(html), 'a restore is left alone');

console.log('PASS v528 More-menu navigation: all 9 More destinations and the bottom nav close an open stock card through closeSheet (classes, chart, instSheet, history step) before opening the destination; a nav restore keeps its sheet; chart tools and the charts settings page close through their own paths; a plain tab switch is unchanged');
