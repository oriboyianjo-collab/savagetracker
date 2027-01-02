// CHANGE AJ v2 (v526) regressions: one session + base rule for every surface, one quote record per symbol, atomic session switch,
// stale-data rejection, resume check, refreshing released on every path, and a morning first paint that never blanks a locked pair.
// Node only: the real functions are sliced out of index.html and run in a vm with a mocked clock and stubbed storage/network.
// Synthetic symbols only; no portfolio data, no network.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, runInContext} from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function slice(a, b) {
  const i = html.indexOf(a), j = html.indexOf(b, i + 1);
  assert.ok(i >= 0 && j > i, 'missing source region: ' + a.slice(0, 60));
  return html.slice(i, j);
}
function line(a) {
  const i = html.indexOf(a);
  assert.ok(i >= 0, 'missing source line: ' + a.slice(0, 60));
  return html.slice(i, html.indexOf('\n', i));
}

// ---------------- harness ----------------
const store = new Map();
const localStorage = {
  getItem: k => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: k => store.delete(k),
};
let NOW = Date.parse('2026-12-01T14:00:00Z');
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...a) { if (!a.length) super(NOW); else super(...a); }
  static now() { return NOW; }
}
const calls = [];
const state = {quotes: {}, manual: {}, assets: {}, fx: {rate: 3.2, prev: 3.21}, txs: [], settings: {}};
const mq = {};
const CRYPTO = new Set(['BTC', 'ETH']);
const ctx = createContext({
  state, mq, localStorage, Date: FakeDate, Math, JSON, Object, Number, String, Array, Set, Map, Promise, Intl, isFinite, parseFloat, console: {log: () => {}, warn: () => {}, error: () => {}},
  document: {hidden: false, addEventListener() {}, documentElement: {classList: {toggle() {}, contains() { return false; }}}},
  window: {addEventListener() {}},
  navigator: {onLine: true},
  I18n: {language: 'he', p: (_id, s) => s, get locale() { return 'he-IL'; }},
  isoDate: d => new RealDate(d).toISOString().slice(0, 10),
  isCrypto: s => CRYPTO.has(String(s).toUpperCase()),
  marketOf: s => (CRYPTO.has(String(s).toUpperCase()) ? 'crypto' : 'us'),
  assetOf: s => ({name: '', type: CRYPTO.has(String(s).toUpperCase()) ? 'crypto' : 'stock', currency: 'USD'}),
  euCur: () => null,
  cnbcSymbol: s => String(s).toUpperCase(),
  fmtPct: v => (v == null ? '—' : v.toFixed(2) + '%'),
  yLast: {},
  US_HOLIDAYS: new Set(), US_EARLY: new Set(),
  $: () => ({classList: {add() {}, remove() {}}, disabled: false}),
  toast: m => calls.push(['toast', m]),
  save: () => calls.push(['save']),
  renderAll: () => calls.push(['renderAll']),
  livePatch: () => calls.push(['livePatch']),
  idxApply: () => Promise.resolve(),
  spkRun: () => Promise.resolve(),
  scanHeldSplits: () => Promise.resolve(),
  fetchFX: () => Promise.resolve(false),
  ui: {tab: 'portfolio'}, perfLive: false, perfChart: null, manualWaiting: false,
  trackedSymbols: () => [], openSymbols: () => [],
  setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: id => clearTimeout(id), requestAnimationFrame: f => setTimeout(f, 0), performance: {now: () => 0},
  currencySignature: '',
});
// the pieces the surfaces are built from, in file order
runInContext([
  slice('const US_HOLIDAYS = new Set(', 'const CME_IDX_FULL'),
  line('function today(){'), line('function addDays(ds, n){'),
  'function isoDate(d){ return new Date(d).toISOString().slice(0,10); }',
  line('function num(v){'),
  slice('function haltOf(q){', 'const haltCls'),
  slice('function etDate(', 'function haltWhen('),
  slice("const OFFH_KEY = 'ptOffHrsPair.v1'", 'function fpSeedQuotes(){'),
  slice('function fpSeedQuotes(){', 'function fpKeepQuote('),
  slice('function fpHoldRegPrev(', '// ====================== CHANGE AJ v2'),
  slice('// ====================== CHANGE AJ v2', "window.addEventListener('focus', ()=>sqResumeCheck());\n"),
  slice('function usPrevCloseMs(', 'function preOf('),
  slice('function preOf(q, now){', 'function keepPre('),
  slice('function extLineHtml(', 'function marketOf('),
  slice('function holdingMarketQuote(sym){', 'function nativeQuote('),
  slice('function iq(it){', 'function fmtInst('),
  slice('function wlDayView(it, q){', 'function wlSorted('),
  line('const yEk = k=>'),
  slice('function yMerge(key, q){', 'function yMergeAll('),
  slice('function yOne(q, kind, o, store, sym){', 'function yApply('),
].join('\n'), ctx);

const etMs = (ymd, hh, mm) => {   // ET wall clock -> epoch ms (DST safe)
  const guess = RealDate.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10), hh, mm);
  const f = new Intl.DateTimeFormat('en-US', {timeZone: 'America/New_York', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'});
  const p = Object.fromEntries(f.formatToParts(new RealDate(guess)).map(x => [x.type, x.value]));
  const wall = RealDate.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute);
  return guess - (wall - guess);
};
const at = (ymd, hh, mm) => { NOW = etMs(ymd, hh, mm); return new RealDate(NOW); };
const SYM = 'SYN', INST = {k: 'sec:SYN', sec: true, sym: SYM, q: SYM, n: 'Synthetic', type: 'stock', cur: 'USD', stock: true};
function reset(rec, locks = {}) {
  state.quotes = {}; for (const k in mq) delete mq[k]; store.clear();
  if (rec) { state.quotes[SYM] = rec; mq[SYM] = rec; }
  for (const k in locks) store.set(k, JSON.stringify(locks[k]));
  runInContext('sqSwitch = null; SQ_CLOCK.k = null;', ctx);
}
const q = o => Object.assign({price: 0, prev: 0, date: '', ts: 0, cur: 'USD', name: 'Synthetic'}, o);
// the four surfaces Ori names, all reading the same record at the same moment
function frame(sym = SYM, inst = INST) {
  const sq = ctx.sessionQuote(sym, ctx.sqRec(sym));
  const port = ctx.holdingMarketQuote(sym);
  const w = ctx.iq(inst);
  const day = ctx.wlDayView(inst, w);
  return {sq, port, w, day,
    portPct: port && port.prev > 0 ? (port.price / port.prev - 1) * 100 : null,
    watchPct: day.pct, watchPrice: w && (w.shownPrice != null ? w.shownPrice : w.price), watchReg: w && w.price, portShown: sq.shownPrice};
}
function assertAgree(f, label) {
  const pct = f.sq.dailyPct, tol = 1e-9;
  if (f.portPct != null) assert.ok(Math.abs(f.portPct - pct) < tol, `${label}: Portfolio % ${f.portPct} != sessionQuote ${pct}`);
  if (f.watchPct != null) assert.ok(Math.abs(f.watchPct - pct) < tol, `${label}: Watchlist/Table/Search % ${f.watchPct} != sessionQuote ${pct}`);
  if (f.sq.shownPrice != null) assert.ok(Math.abs(f.watchPrice - f.sq.shownPrice) < tol, `${label}: Watchlist/Search price ${f.watchPrice} != shown ${f.sq.shownPrice}`);
  if (f.sq.dailyPrice != null && f.watchReg != null) assert.ok(Math.abs(f.watchReg - f.sq.dailyPrice) < tol, `${label}: iq().price ${f.watchReg} is not the regular price ${f.sq.dailyPrice}`);
  assert.ok(f.sq.pairDate == null || f.sq.pairDate <= f.sq.baseDate, `${label}: pair date ${f.sq.pairDate} is ahead of base ${f.sq.baseDate}`);
  assert.ok(!(f.sq.state === 'ok' && f.sq.pairDate !== f.sq.baseDate), `${label}: 'ok' with a pair from another session`);
}

// ---------- 1. session boundaries: every surface agrees, no frame mixes sessions ----------
const close = (d) => etMs(d, 16, 0);
const CASES = [
  ['2026-12-01', 3, 0, 'night', '2026-11-30'],    // overnight before 04:00
  ['2026-12-01', 4, 0, 'pre', '2026-11-30'],      // 04:00 pre
  ['2026-12-01', 9, 29, 'pre', '2026-11-30'],
  ['2026-12-01', 9, 30, 'reg', '2026-12-01'],     // 09:30 regular
  ['2026-12-01', 15, 59, 'reg', '2026-12-01'],
  ['2026-12-01', 16, 0, 'post', '2026-12-01'],    // 16:00 after hours
  ['2026-12-01', 19, 59, 'post', '2026-12-01'],
  ['2026-12-01', 20, 0, 'night', '2026-12-01'],   // 20:00 night
  ['2026-12-02', 0, 30, 'night', '2026-12-01'],   // ET midnight inside the night session
  ['2026-12-02', 3, 59, 'night', '2026-12-01'],
  ['2026-12-04', 20, 0, 'closed', '2026-12-04'],  // Friday 20:00 -> weekend
  ['2026-12-06', 20, 0, 'night', '2026-12-04'],   // Sunday 20:00 -> Sunday night
  ['2026-12-25', 11, 0, 'closed', '2026-12-24'],  // US holiday (Christmas)
  ['2026-11-27', 13, 30, 'post', '2026-11-27'],   // early close 13:00
  ['2026-11-27', 9, 31, 'reg', '2026-11-27'],
];
for (const [d, hh, mm, session, baseDate] of CASES) {
  at(d, hh, mm);
  const rec = q({price: 101.5, prev: 100, date: baseDate, ts: close(baseDate)});
  reset(rec, {'ptPrevLock.v1': {[SYM]: {d: baseDate, p: 100}}});
  const f = frame();
  assert.equal(f.sq.session, session, `${d} ${hh}:${mm}: session`);
  assert.equal(f.sq.baseDate, baseDate, `${d} ${hh}:${mm}: baseDate`);
  assert.equal(f.sq.state, 'ok', `${d} ${hh}:${mm}: state ${f.sq.state}`);
  assert.ok(Math.abs(f.sq.dailyPct - 1.5) < 1e-9, `${d} ${hh}:${mm}: daily % ${f.sq.dailyPct}`);
  assertAgree(f, `${d} ${hh}:${mm} ${session}`);
}
// DST: the ET clock decides the session, so a US DST switch and the Israeli one do not move a boundary
for (const [d, expect] of [['2026-10-30', 'reg'], ['2026-11-02', 'reg'], ['2027-03-15', 'reg'], ['2026-10-25', 'closed']]) {
  at(d, 9, 30);
  reset(q({price: 100, prev: 99, date: '2026-01-02', ts: 0}));
  assert.equal(ctx.usSession(), expect, `${d} 09:30 ET session across DST (Israel DST ends 2026-10-25)`);
  at(d, 9, 29);
  reset(q({price: 100, prev: 99, date: '2026-01-02', ts: 0}));
  assert.notEqual(ctx.usSession(), 'reg', `${d} 09:29 ET is not regular`);
}

// ---------- 2. C3: a new session's first tick uses today's prior close, never yesterday's pair ----------
at('2026-12-01', 9, 31);
reset(q({price: 100, prev: 90, date: '2026-11-30', ts: close('2026-11-30')}), {'ptPrevLock.v1': {[SYM]: {d: '2026-12-01', p: 100}}});
{
  const rec = ctx.sqRec(SYM);
  const applied = ctx.yOne(rec, 'reg', {p: 101, t: NOW, chg: 1}, 'H', SYM);
  assert.equal(applied, true, 'the first regular tick is applied');
  assert.equal(rec.prev, 100, 'the tick takes today\'s locked prior close');
  assert.equal(rec.date, '2026-12-01', 'q.date moves with q.price');
  const f = frame();
  assert.ok(Math.abs(f.sq.dailyPct - 1.0) < 1e-9, 'C3: 101 vs prev 100 is +1.0%, got ' + f.sq.dailyPct);
  assert.ok(f.sq.dailyPct < 2, 'C3: never the +12.2% of 101 vs yesterday\'s 90');
  assertAgree(f, 'C3 first tick');
}
// item 4: without today's prior close the tick is refused, and nothing on the record moves
at('2026-12-02', 9, 31);
reset(q({price: 100, prev: 90, date: '2026-12-01', ts: close('2026-12-01')}));
{
  const rec = ctx.sqRec(SYM);
  assert.equal(ctx.yOne(rec, 'reg', {p: 101, t: NOW, chg: 1}, 'H', SYM), false, 'no prior close -> the tick waits');
  assert.equal(rec.price, 100, 'price untouched');
  assert.equal(rec.date, '2026-12-01', 'date untouched');
}

// ---------- 2b. item 5: an old day's price must never be paired with today's prior close ----------
at('2026-12-02', 10, 30);
reset(q({price: 80, prev: 75, date: '2026-12-01', ts: close('2026-12-01')}), {'ptPrevLock.v1': {[SYM]: {d: '2026-12-02', p: 100}}});
{
  const f = frame();
  assert.ok(Math.abs(f.sq.dailyPct - (80 / 75 - 1) * 100) < 1e-9, 'item 5: the old day pair stays together, got ' + f.sq.dailyPct);
  assert.ok(f.sq.dailyPct > 0, 'item 5: never 80 vs today\'s 100 (-20%)');
  assert.equal(f.sq.snapshot, true, 'item 5: the row is a snapshot');
  assert.equal(f.sq.state, 'stale', 'item 5: marked stale in the regular session (updating off hours) until a same-day quote arrives');
  assert.equal(f.sq.updating || f.sq.stale, true, 'item 5: the row is flagged, never presented as a clean same-day pair');
  assertAgree(f, 'item 5 stale regular price');
}

// ---------- 3. C2: pre -> regular carry is the same price on every surface ----------
at('2026-12-01', 9, 35);
reset(q({price: 100, prev: 100, date: '2026-11-30', ts: close('2026-11-30'), pre: {price: 105, chg: 5, pct: 5, ts: etMs('2026-12-01', 9, 25), kind: 'pre'}}),
  {'ptPrevLock.v1': {[SYM]: {d: '2026-12-01', p: 100}}});
{
  const f = frame();
  assert.equal(f.sq.shownKind, 'pre', 'the pre print is held after 09:30');
  assert.ok(Math.abs(f.sq.shownPrice - 105) < 1e-9, 'C2: shown price is 105');
  assert.ok(Math.abs(f.watchPrice - 105) < 1e-9, 'C2: Watchlist/Search show 105 like Portfolio, got ' + f.watchPrice);
  assert.ok(Math.abs(f.sq.dailyPct - 0) < 1e-9, 'the daily % stays the regular pair (100/100)');
  assert.ok(Math.abs(f.sq.extPct - 5) < 1e-9, 'the extended line is +5% on the same base');
  assertAgree(f, 'C2 pre carry');
}
// a pre print from ANOTHER session is refused (never carried into a different day)
at('2026-12-02', 9, 35);
reset(q({price: 100, prev: 100, date: '2026-12-01', ts: close('2026-12-01'), pre: {price: 105, chg: 5, pct: 5, ts: etMs('2026-12-01', 9, 25), kind: 'pre'}}),
  {'ptPrevLock.v1': {[SYM]: {d: '2026-12-02', p: 100}}});
{
  const f = frame();
  assert.notEqual(f.sq.shownKind, 'pre', 'yesterday\'s pre print is not shown today');
  assert.equal(f.sq.shownPrice, 100, 'the regular price is shown instead');
}

// ---------- 3b. item 6: yMerge trusts only today's regular tick and a print inside this session's window ----------
at('2026-12-02', 10, 30);
reset(q({price: 100, prev: 100, date: '2026-12-02', ts: NOW - 60000}), {'ptPrevLock.v1': {[SYM]: {d: '2026-12-02', p: 100}}});
{
  const rec = ctx.sqRec(SYM);
  runInContext('yLast.SYN = {kind:"reg", price:999, ts:' + etMs('2026-12-01', 15, 0) + '};', ctx);
  ctx.yMerge('SYN', rec);
  assert.equal(rec.price, 100, 'item 6: a tick stamped yesterday never sets the price');
  runInContext('yLast.SYN = {kind:"reg", price:104, ts:' + (NOW - 1000) + '};', ctx);
  ctx.yMerge('SYN', rec);
  assert.equal(rec.price, 104, 'item 6: a tick stamped today does');
  at('2026-12-02', 20, 30);   // night: an after-hours print from the evening is outside the night window
  const rec2 = ctx.sqRec(SYM); delete rec2.pre;
  runInContext('yLast.SYN = {kind:"post", price:106, ts:' + etMs('2026-12-02', 17, 0) + '};', ctx);
  ctx.yMerge('SYN', rec2);
  assert.equal(rec2.pre, undefined, 'item 6: an extended print outside this session is refused');
}

// ---------- 4. item 8: one record per symbol, every source writes the same object ----------
at('2026-12-01', 10, 0);
reset(q({price: 100, prev: 99, date: '2026-12-01', ts: close('2026-12-01')}));
{
  const assertOne = (label) => {
    const rec = ctx.sqRec(SYM);
    assert.equal(state.quotes[SYM], mq[SYM], `${label}: Portfolio and the market cache hold one object`);
    assert.equal(rec, state.quotes[SYM], `${label}: the accessor returns that object`);
    const f = frame();
    assertAgree(f, label);
    return f;
  };
  assertOne('start');
  // item 7: two different objects for one symbol are unified before the first paint
  state.quotes[SYM] = q({price: 100, prev: 99, date: '2026-12-01', ts: NOW - 3600e3});
  mq[SYM] = q({price: 103, prev: 100, date: '2026-12-01', ts: NOW});
  ctx.sqUnify();
  assert.equal(state.quotes[SYM], mq[SYM], 'item 7: the newer record wins and both stores share it');
  assert.equal(state.quotes[SYM].price, 103, 'item 7: the newer price is the one kept');
  // CNBC quote (applyQuotes path)
  const c = ctx.cnbcQuotesStub = q({price: 102, prev: 100, date: '2026-12-01', ts: NOW, cur: 'USD'});
  state.quotes[SYM] = Object.assign(c, {updated: NOW, error: null}); ctx.sqBind(SYM, state.quotes[SYM]);
  let f = assertOne('CNBC quote');
  assert.equal(f.watchPrice, 102, 'CNBC quote reaches every surface');
  // Yahoo tick (yApply path)
  const rec = ctx.sqRec(SYM);
  assert.equal(ctx.yOne(rec, 'reg', {p: 103, t: NOW + 1, chg: 1}, 'H', SYM), true);
  ctx.sqBind(SYM, rec);
  f = assertOne('Yahoo tick');
  assert.equal(f.watchPrice, 103, 'Yahoo tick reaches every surface');
  assert.equal(state.quotes[SYM].price, 103, 'the portfolio record holds the tick');
  // boot seed (fpSeedQuotes mutates the one record)
  at('2026-12-01', 17, 0);
  store.set('ptDayDisp.v1', JSON.stringify({[SYM]: {d: '2026-12-01', p: 103, prev: 100}}));
  ctx.fpSeedQuotes();
  f = assertOne('boot seed');
  assert.ok(Math.abs(f.sq.dailyPct - 3) < 1e-9, 'the seeded pair is what every surface shows');
  // night poll print
  at('2026-12-01', 21, 0);
  const rec2 = ctx.sqRec(SYM);
  assert.equal(ctx.yOne(rec2, 'night', {p: 104, t: NOW, chg: 1}, 'H', SYM), true);
  ctx.sqBind(SYM, rec2);
  f = assertOne('night poll');
  assert.equal(f.sq.shownKind, 'night', 'the night print is the shown session print');
  assert.equal(f.watchPrice, 104, 'night print reaches every surface');
}

// ---------- 5. item 3: a session change is one atomic switch, and the row says "updating" ----------
at('2026-12-01', 15, 59);
reset(q({price: 100, prev: 100, date: '2026-12-01', ts: close('2026-12-01')}));
{
  let f = frame();
  assert.equal(f.sq.state, 'ok');
  at('2026-12-01', 16, 1);
  runInContext('sqBeginSwitch();', ctx);
  // the record still carries the previous session's pair: it is kept as a snapshot, never mixed with the new base
  f = frame();
  assert.equal(f.sq.updating, true, 'the row is marked updating');
  assert.equal(f.sq.state, 'updating');
  assert.equal(f.sq.pairDate, '2026-12-01', 'the snapshot keeps its own date');
  assertAgree(f, 'atomic switch snapshot');
  runInContext('sqEndSwitch();', ctx);
  assert.equal(frame().sq.updating, false, 'the switch ends when the refresh lands');
}

// ---------- 6. item 7: a locked pair is never blanked (morning first paint) ----------
at('2026-12-01', 7, 0);   // pre, before any quote
reset(q({price: 100, prev: 100, date: '2026-11-30', ts: close('2026-11-30'), dayStale: true}));
{
  const f = frame();
  assert.equal(f.sq.dailyPrev, 100, 'the last consistent pair stays on screen');
  assert.equal(f.sq.updating, true, 'and the row says updating instead of "-"');
  assert.ok(f.watchPct != null, 'the daily % is not blank');
}

// ---------- 7. item 5/6: resume after a long hide, and a stuck refreshing lock ----------
runInContext(slice('async function refreshPrices(silent, live, quiet){', 'function liveMarkets('), ctx);
const flags = runInContext('({get r(){return refreshing}, set r(v){refreshing=v}, get since(){return refreshingSince}, set since(v){refreshingSince=v}})', ctx);
{
  const order = [];
  ctx.fpSeedQuotes = () => order.push('seed');
  ctx.npRestore = () => order.push('np');
  ctx.renderAll = () => order.push('render');
  ctx.nightPoll = () => order.push('night');
  ctx.ySync = () => order.push('ysync');
  let release; const stuck = new Promise(r => { release = r; });
  let fetchMode = 'stuck';
  ctx.fetchQuotes = () => (fetchMode === 'stuck' ? stuck : fetchMode === 'throw' ? Promise.reject(new Error('boom')) : Promise.resolve({ok: true, quotes: {}, raw: {}}));
  ctx.applyQuotes = () => 0;
  // a refresh that never resolves leaves the lock held
  flags.r = false; flags.since = 0;
  ctx.refreshPrices(true, true);
  assert.equal(flags.r, true, 'a frozen request holds the lock (the state the resume must clear)');
  // a refresh that throws releases it (item 6: finally)
  flags.r = false; fetchMode = 'throw';
  await ctx.refreshPrices(true, true).catch(() => {});
  assert.equal(flags.r, false, 'a rejected refresh releases the lock');
  // 8 h hidden across ET midnight -> reseed, full refresh, stream and locks cleared
  flags.r = true; flags.since = NOW - 60000; fetchMode = 'ok';
  runInContext('yLast.SYN = {kind:"reg", price:1, ts:1}; SQ_RESUME.hiddenAt = Date.now() - 8*3600e3; SQ_RESUME.session = "post"; SQ_RESUME.baseDate = "2026-11-30"; SQ_RESUME.at = 0;', ctx);
  await ctx.sqResumeCheck();
  assert.deepEqual(order, ['seed', 'np', 'render', 'night', 'ysync'], 'resume reseeds, restores, repaints, refreshes, polls and resyncs');
  // item 2: a focus 5 s later is not a second resume
  order.length = 0;
  NOW += 5000; runInContext('SQ_RESUME.at = 0;', ctx);
  await ctx.sqResumeCheck();
  assert.deepEqual(order, [], 'item 2: a second focus 5 s after a resume does nothing');
  // item 2: a focus right after boot is not a resume either (the reference state is the current clock)
  runInContext('SQ_RESUME.hiddenAt = 0; SQ_RESUME.at = 0;', ctx);
  runInContext('sqResumeSync();', ctx);
  NOW += 5000; runInContext('SQ_RESUME.at = 0;', ctx);
  await ctx.sqResumeCheck();
  assert.deepEqual(order, [], 'item 2: a focus right after boot does nothing');
  assert.equal(flags.r, false, 'a stuck lock older than 30 s is reset by the resume');
  assert.equal(ctx.yLast.SYN, undefined, 'stream entries of another session are dropped');
  assert.equal(runInContext('sqSwitch', ctx), null, 'the switch ends with the resume');
}

// ---------- 8. source shape: no surface computes a price/prev/daily % itself ----------
{
  const one = (re, label) => assert.ok(re.test(html), label);
  one(/function iq\(it\)\{[^]*?const rec = sqRec\(it\.sym\)[^]*?sessionQuote\(it\.sym, rec\)/, 'iq reads sessionQuote over the one record');
  one(/function holdingMarketQuote\(sym\)\{[^]*?sessionQuote\(sym,q\)/, 'holdingMarketQuote reads sessionQuote');
  one(/positions\.forEach\(r=>\{ if\(r\.manual[^]*?sessionQuote\(r\.sym/, 'computeAll reads sessionQuote');
  one(/function wlDayView\(it, q\)\{[^]*?let pct = sqPct\(q\)/, 'wlDayView uses the session %');
  one(/function wlTableRow\(it,keys\)\{[^]*?wlDayView\(it,q\)/, 'the Watchlist Table row uses wlDayView');
  one(/function srchRowHtml\(m, i\)\{[^]*?pct = sqPct\(q\)/, 'Search uses the session %');
  one(/function positionMiniExt\(sym\)\{[^]*?sessionQuote\(sym,q\)/, 'the holding mini-chart uses sessionQuote');
  one(/const sqt = q\.fut \? null : sessionQuote\(q\.sym \|\| x\.k/, 'the header tiles use sessionQuote');
  // the remaining price/prev divisions are sqPct(), the alert-threshold trigger (a notification rule, not a surface) and the two
  // functions the order-book suite runs on their own (obSessQuote, the instrument-sheet fallback), which stay self-contained by review
  assert.equal((html.match(/\(q\.price\/q\.prev-1\)\*100/g) || []).length, 4, 'no surface divides price by prev any more');
  assert.ok(/function obSessQuote\(q, now\)\{[^]*?pct: Number\.isFinite\(q\.pct\)/.test(html), 'obSessQuote stays self-contained (item 4)');
  assert.ok(/function sqPct\(q\)\{/.test(html), 'sqPct is the one daily-% helper');
  one(/function etfRowHtml\(it, w, mx\)\{ const q = iq\(it\), pct = sqPct\(q\)/, 'ETF rows use sqPct');
  one(/function obSessQuote\(q, now\)\{[^]*?Number\.isFinite\(q\.pct\)/, 'the order-book header reads the session % from the quote');
  assert.ok(!/return \{pct, extO, disp\};/.test(html), 'wlDayView returns the updating flag too');
}
console.log('PASS session-quote regressions: 15 boundary cases (04:00/09:30/16:00/20:00, ET midnight, Friday 20:00, Sunday 20:00, holiday, early close, DST) agree across Portfolio, Watchlist, Watchlist Table and Search; C2 carry 105 everywhere; C3 first tick +1.0%; item 5 an old day price never meets today\'s prior close; item 6 a yesterday tick and an out-of-window extended print are refused; one record per symbol across CNBC quote / Yahoo tick / boot seed / night poll with the boot unify; atomic switch marks updating; no locked pair blanked; item 2 resume reseeds, clears a stuck refresh, and a second focus or a focus right after boot does nothing; iq().price stays the regular price while .shownPrice is the session print; no surface computes its own %');
