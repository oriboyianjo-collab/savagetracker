import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const J = v => JSON.parse(JSON.stringify(v));

function load() {
  const window = {};
  vm.runInNewContext(read('compare.js'), { window, console, Date, Math, JSON, Set, Map, isFinite, Object, String, Array });
  return { C: window.CompareCore, S: window.CompareScreen };
}
const { C, S } = load();
const row = (sym, ret, hidden) => ({ sym, ret, hidden: !!hidden, name: sym, color: '#000' });

// 1. strict high-to-low sorting; hidden rows keep their sorted slot; rows without a return go last
{
  const rows = [row('A', 5), row('B', 21.8, true), row('C', -4.1), row('D', 38.7), row('E', null), row('F', 0), row('G', NaN)];
  const out = C.sortRows(rows);
  assert.deepEqual(J(out.map(r => r.sym)), ['D', 'B', 'A', 'F', 'C', 'E', 'G']);
  assert.equal(out[1].hidden, true, 'a hidden row stays in its return position');
  assert.deepEqual(J(C.sortRows([])), []);
  assert.deepEqual(J(C.sortRows([row('X', 3), row('Y', 3), row('Z', 3)]).map(r => r.sym)), ['X', 'Y', 'Z'], 'equal returns keep their order');
  console.log('PASS strict high-to-low sorting, hidden rows stay in place, missing returns last');
}

// 2. toggle / remove / clear / hide-all keep state immutable and consistent
{
  const st = { items: [{ sym: 'NVDA' }, { sym: 'GOLD' }, { sym: 'US10Y' }], hidden: [] };
  const t1 = C.toggle(st, 'nvda');
  assert.deepEqual(J(t1.hidden), ['NVDA']);
  assert.deepEqual(J(st.hidden), [], 'toggle never mutates the input state');
  assert.deepEqual(J(C.toggle(t1, 'NVDA').hidden), [], 'toggling twice restores the row');
  assert.deepEqual(J(C.visible(t1).map(i => i.sym)), ['GOLD', 'US10Y']);
  assert.equal(C.isHidden(t1, 'Nvda'), true);
  const ha = C.hideAll(st);
  assert.deepEqual(J(C.visible(ha)), []);
  assert.deepEqual(J(C.showAll(ha).hidden), []);
  const rm = C.remove(t1, 'gold');
  assert.deepEqual(J(rm.items.map(i => i.sym)), ['NVDA', 'US10Y']);
  assert.deepEqual(J(rm.hidden), ['NVDA'], 'removing one row keeps the others hidden');
  const cl = C.clearAll(st);
  assert.deepEqual(J(cl.items), []);
  assert.deepEqual(J(cl.hidden), []);
  console.log('PASS toggle on/off, single-item remove, hide-all / show-all and clear all');
}

// 3. portfolio and watchlist loading dedupe by symbol, case-insensitively
{
  const portfolio = [{ sym: 'nvda', name: 'NVIDIA' }, { sym: 'NVDA', name: 'dup' }, { sym: 'gold' }];
  const watch = [{ sym: 'NVDA' }, { sym: 'US10Y' }, { sym: 'us10y' }];
  const merged = C.merge(C.dedupe(portfolio), C.dedupe(watch));
  assert.deepEqual(J(merged.map(i => i.sym)), ['NVDA', 'GOLD', 'US10Y']);
  assert.equal(merged[0].name, 'NVIDIA', 'the first occurrence wins');
  assert.equal(C.merge(merged, [{ sym: 'nvda' }]).length, 3, 'merging an existing symbol adds nothing');
  assert.equal(C.dedupe([{ sym: '' }, { sym: '  ' }, null]).length, 0, 'blank symbols are dropped');
  console.log('PASS portfolio / watchlist merge with symbol dedupe');
}

// 4. % normalization from the first valid point of the window
{
  const raw = [{ time: '2026-01-01', value: null }, { time: '2026-01-02', value: 0 }, { time: '2026-01-03', value: 100 },
  { time: '2026-01-04', value: 110 }, { time: '2026-01-05', value: 90 }];
  const out = C.normalize(raw);
  assert.deepEqual(J(out.map(p => p.value)), [0, 10, -10]);
  assert.equal(out[0].time, '2026-01-03', 'the base is the first real close');
  assert.deepEqual(J(C.normalize([])), []);
  assert.deepEqual(J(C.normalize([{ time: 1, value: -5 }])), []);
  assert.equal(C.normalize([{ time: 1767000000, value: 50 }, { time: 1767000300, value: 51 }])[1].value, 2, 'works on intraday timestamps');
  console.log('PASS % normalization from the first valid point, mixed calendars tolerated');
}

// 5. colour assignment stays stable for a row that already has one
{
  const items = [{ sym: 'A', color: C.PALETTE[3] }];
  assert.equal(C.colorFor(items, 'A', C.PALETTE[3]), C.PALETTE[3], 'a stored colour wins');
  assert.equal(C.colorFor(items, 'B'), C.PALETTE[0], 'a new row takes the first unused palette slot');
  const all = C.PALETTE.map((c, i) => ({ sym: 'S' + i, color: c }));
  assert.ok(C.PALETTE.includes(C.colorFor(all, 'NEW')), 'a full palette still returns a palette colour');
  console.log('PASS stable per-instrument colours when toggling visibility');
}

// 6. timeframe starts and state hygiene
{
  assert.deepEqual(J(C.RANGES), ['1D','1W','1M','MTD','3M','6M','YTD','1Y','5Y'], 'the periods are the instrument card own');
  assert.equal(C.RANGES.includes('ALL'), false, 'ALL is gone');
  const st = C.normState({ items: [{ sym: 'nvda', name: 'N' }, { sym: 'NVDA' }, { nope: 1 }], hidden: ['NVDA', 'GHOST'], range: 'XXL', source: 'portfolio' });
  assert.deepEqual(J(st.items.map(i => i.sym)), ['NVDA']);
  assert.deepEqual(J(st.hidden), ['NVDA'], 'hidden symbols that are not in the list are dropped');
  assert.equal(st.range, '6M', 'an unknown range falls back to 6M');
  assert.equal(C.normState({ items: [], range: 'ALL' }).range, '1Y', 'a saved ALL period reopens on a supported one');
  assert.equal(st.list.kind, 'portfolio', 'the v1 source string migrates to the open-list field');
  assert.deepEqual(J(C.normState(null)), { v: 2, items: [], hidden: [], range: '6M', list: { kind: 'new', id: '', name: '' }, dirty: false, draft: null });
  console.log('PASS timeframe starts and persisted-state cleanup');
}

// 7. the screen maps portfolio positions and watchlist rows onto compare items
{
  const pos = S.fromPositions([{ sym: 'nvda', asset: { name: 'NVIDIA Corp', type: 'stock' } }, { sym: 'GOLD', asset: { name: 'Gold', type: 'future' } }]);
  assert.deepEqual(J(pos.map(p => [p.sym, p.name, p.type])), [['nvda', 'NVIDIA Corp', 'stock'], ['GOLD', 'Gold', 'future']]);
  const wl = S.fromWatchlist({ items: [{ sym: 'MSFT', name: 'Microsoft', type: 'stock' }, { sym: 'nvda' }] });
  assert.deepEqual(J(C.merge(C.dedupe(pos), C.dedupe(wl)).map(i => i.sym)), ['NVDA', 'GOLD', 'MSFT']);
  console.log('PASS portfolio and watchlist rows map to compare items without duplicates');
}

// 8. saved comparisons: save, overwrite, rename, update, delete - pure, with no effect on the portfolio or a watchlist
{
  const items = [{ sym: 'nvda', name: 'NVIDIA' }, { sym: 'GOLD' }];
  const a = C.saveCurrentList([], { name: 'Macro vs Tech', items, at: 1 });
  assert.equal(a.lists.length, 1);
  assert.equal(a.overwrote, false);
  assert.deepEqual(J(a.lists[0].items.map(i => i.sym)), ['NVDA', 'GOLD']);
  const b = C.saveCurrentList(a.lists, { name: 'macro vs tech', items: [{ sym: 'MSFT' }], at: 2 });
  assert.equal(b.lists.length, 1, 'saving under an existing name overwrites instead of adding a row');
  assert.equal(b.overwrote, true);
  assert.equal(b.lists[0].id, a.lists[0].id);
  assert.deepEqual(J(b.lists[0].items.map(i => i.sym)), ['MSFT']);
  assert.equal(b.lists[0].name, 'macro vs tech');
  assert.equal(C.saveCurrentList(b.lists, { name: '   ', items }).lists.length, 1, 'a blank name saves nothing');
  assert.equal(C.saveCurrentList(b.lists, { name: 'X', items: [] }).lists.length, 1, 'an empty list saves nothing');
  const id = b.lists[0].id;
  const r = C.renameList(b.lists, id, 'Rates & Gold');
  assert.equal(r[0].name, 'Rates & Gold');
  assert.equal(C.renameList(r, id, '  ')[0].name, 'Rates & Gold', 'a blank rename keeps the old name');
  const u = C.updateList(r, id, [{ sym: 'US10Y' }, { sym: 'US10Y' }, { sym: 'GOLD' }]);
  assert.deepEqual(J(u[0].items.map(i => i.sym)), ['US10Y', 'GOLD'], 'update stores a deduped set');
  assert.deepEqual(J(C.deleteList(u, id)), []);
  assert.equal(a.lists[0].items.length, 2, 'the helpers never mutate what they are given');
  assert.equal(C.KEY, 'portfolioTracker.compare.v1');
  assert.equal(C.LISTS_KEY, 'portfolioTracker.compare.lists.v1');
  assert.notEqual(C.LISTS_KEY, 'portfolioTracker.watch.v1', 'saved comparisons are their own key, never the watchlists');
  assert.ok(!/portfolioTracker\.(watch|mq|hist|market)/.test(C.LISTS_KEY), 'and never the portfolio or a watchlist store');
  const clean = C.normLists({ lists: [{ name: '', items: [{ sym: 'A' }] }, { name: 'ok', items: [] }, { name: 'Good', items: [{ sym: 'a' }, { sym: 'a' }, { sym: 'B' }], at: 3 }] });
  assert.equal(clean.length, 1, 'nameless and empty saved comparisons are dropped');
  assert.deepEqual(J(clean[0].items.map(i => i.sym)), ['A', 'B']);
  console.log('PASS saved comparisons: save, overwrite, rename, update, delete, dedupe, no side effects');
}

// 9. the selector menu: sections, counts, the active row and the draft on top
{
  const state = C.normState({ items: [{ sym: 'NVDA' }, { sym: 'GOLD' }], list: { kind: 'wl', id: 'w2' }, dirty: true });
  const st2 = Object.assign({}, state, { draft: C.parkDraft(state, 7) });
  const m = C.menuModel({
    state: st2,
    lists: [{ id: 'c1', name: 'Macro vs Tech', items: [{ sym: 'A' }, { sym: 'B' }] }],
    watchlists: [{ id: 'w1', name: 'Semis', items: [{ sym: 'NVDA' }, { sym: 'AMD' }] }, { id: 'w2', name: 'US Yields', items: [{ sym: 'US10Y' }] }],
    portfolioItems: [{ sym: 'A' }, { sym: 'a' }, { sym: 'B' }, { sym: 'C' }]
  });
  assert.equal(m.portfolio.count, 3, 'the portfolio count is deduped');
  assert.equal(m.portfolio.active, false);
  assert.equal(m.watchlists.length, 2);
  assert.equal(m.watchlists[1].active, true, 'the open watchlist is the active row');
  assert.equal(m.watchlists[0].active, false);
  assert.equal(m.comparisons[0].kind, 'draft', 'the unsaved draft sits on top of My comparisons');
  assert.equal(m.comparisons[1].kind, 'saved');
  assert.equal(m.comparisons[1].count, 2);
  assert.equal(m.canSave, true);
  assert.equal(C.menuModel({ state: C.normState(null), lists: [], watchlists: [], portfolioItems: [] }).canSave, false, 'nothing to save with an empty list');
  console.log('PASS selector menu model: counts, active list, draft first, save availability');
}

// 10. unsaved work is parked as one draft row and comes back intact
{
  const st = C.normState({ items: [{ sym: 'NVDA' }, { sym: 'GOLD' }], hidden: ['GOLD'], range: '1Y', list: { kind: 'portfolio', id: '' }, dirty: true });
  const d = C.parkDraft(st, 99);
  assert.deepEqual(J(d.items.map(i => i.sym)), ['NVDA', 'GOLD']);
  assert.deepEqual(J(d.hidden), ['GOLD']);
  assert.equal(d.range, '1Y');
  assert.equal(d.at, 99);
  assert.equal(C.parkDraft(Object.assign({}, st, { dirty: false }), 99), null, 'a clean list parks nothing');
  assert.equal(C.parkDraft(C.normState(null), 99), null, 'an empty list parks nothing');
  const back = C.normState({ items: d.items, hidden: d.hidden, range: d.range, list: { kind: 'draft' } });
  assert.deepEqual(J(back.items.map(i => i.sym)), ['NVDA', 'GOLD']);
  assert.deepEqual(J(back.hidden), ['GOLD']);
  assert.equal(back.range, '1Y');
  console.log('PASS unsaved work parks as one draft row and returns with its hidden rows and timeframe');
}

// 11. persisted state: v1 migration, dirty flag, draft hygiene
{
  const v1 = C.normState({ items: [{ sym: 'NVDA' }], hidden: [], range: '3M', source: 'wl:w7' });
  assert.deepEqual(J(v1.list), { kind: 'wl', id: 'w7', name: '' });
  assert.equal(v1.v, 2);
  assert.equal(v1.dirty, false);
  assert.equal(C.normState({ items: [], source: 'portfolio' }).list.kind, 'portfolio');
  assert.equal(C.normState({ items: [], source: '' }).list.kind, 'new');
  assert.equal(C.normState({ items: [], list: { kind: 'nope' } }).list.kind, 'new');
  const dirty = C.normState({ items: [{ sym: 'A' }], dirty: true, draft: { items: [{ sym: 'B' }, { sym: 'b' }], hidden: ['B', 'GHOST'], range: 'XXL', at: 5 } });
  assert.equal(dirty.dirty, true);
  assert.deepEqual(J(dirty.draft.items.map(i => i.sym)), ['B']);
  assert.deepEqual(J(dirty.draft.hidden), ['B'], 'draft hidden symbols that left the draft are dropped');
  assert.equal(dirty.draft.range, '6M');
  assert.equal(C.normState({ items: [], draft: { items: [] } }).draft, null);
  console.log('PASS persisted state: v1 source migration, dirty flag and draft cleanup');
}



// 12. MTD drawn on the time axis (an intraday row, or a mixed list) is cut at the month start and opens at 0% there
{
  const off = 7200;                                        // a fixed wall-clock offset so the assertions are exact
  const start = '2026-12-01';
  const anchor = Date.parse(start + 'T00:00:00Z') / 1000 + off;
  const bar = (iso, px) => [Date.parse(iso), px];
  const series = (extra) => S._series(Object.assign({ sym: 'NVDA', intraday: true, calc: { base: 100, end: 120, pct: 20 } }, extra),
    { forceTime: true, range: 'MTD', rangeStart: start, offset: off });

  const row = series({ pts: [
    bar('2026-11-27T14:30:00Z', 95),      // a bar from before the month
    bar('2026-11-30T20:00:00Z', 99),      // still before local midnight on the first
    bar('2026-12-01T14:30:00Z', 102),
    bar('2026-12-01T15:30:00Z', 104)
  ] });
  assert.equal(row.length, 3, 'bars before the month start are dropped');
  assert.deepEqual(J(row.map(p => p.time)), [anchor, anchor + 52200, anchor + 55800], 'and the line opens on the start itself');
  assert.equal(row[0].value, 0, 'the first point is 0%');
  assert.equal(row[row.length - 1].value, 20, 'the row keeps its own MTD value at the last point');
  assert.ok(row.every(p => p.time >= anchor), 'nothing is plotted before the month start');

  /* a bar sitting exactly on the start second: the 0% point moves one second earlier so both survive */
  const onStart = series({ calc: { base: 100, end: 101, pct: 1 }, pts: [bar('2026-12-01T00:00:00Z', 100), bar('2026-12-01T00:05:00Z', 101)] });
  assert.deepEqual(J(onStart.map(p => p.time)), [anchor - 1, anchor, anchor + 300], 'the anchor steps one second back for a bar on the start');
  assert.deepEqual(J(onStart.map(p => p.value)), [0, 0, 1], 'and the bar itself is kept');

  /* 1D and 1W are untouched: their own session, no anchor, no drops */
  const oneD = S._series({ sym: 'NVDA', intraday: true, calc: { base: 100, pct: 4 }, pts: [bar('2026-11-27T14:30:00Z', 95), bar('2026-11-27T15:30:00Z', 104)] },
    { forceTime: true, range: '1D', rangeStart: start, offset: off });
  assert.deepEqual(J(oneD.map(p => p.value)), [-5, 4], '1D keeps every bar of its own session and adds no 0% point');
  const oneW = S._series({ sym: 'NVDA', intraday: true, calc: { base: 100, pct: 4 }, pts: [bar('2026-11-24T14:30:00Z', 98), bar('2026-11-27T15:30:00Z', 104)] },
    { forceTime: true, range: '1W', rangeStart: '2026-11-22', offset: off });
  assert.deepEqual(J(oneW.map(p => p.value)), [-2, 4], '1W is unchanged too');

  /* a daily row inside an intraday MTD: it is cut by its own exchange day, and still opens at the start */
  const daily = series({ intraday: false, calc: { base: 100, pct: 3 }, pts: [bar('2026-11-30T21:00:00Z', 97), bar('2026-12-01T21:00:00Z', 103)] });
  assert.equal(daily[0].time, anchor, 'the daily row opens at the start as well');
  assert.equal(daily[0].value, 0);
  assert.equal(daily.length, 2, 'its bar from before the month is dropped');
  console.log('PASS intraday MTD: bars before the month start dropped, every line opens at 0% on the start, 1D and 1W untouched');
}



// 15. the same instrument under a different spelling, the crosshair lookup and a rename onto a taken name
{
  assert.equal(C.keyOf('btc.cm='), C.keyOf('BTC'), 'BTC and BTC.CM= are one instrument');
  assert.equal(C.dedupe([{ sym: 'BTC' }, { sym: 'btc.cm=' }]).length, 1, 'so they never both enter the list');
  const series = { times: [10, 20, 30], vals: [1, 2, 3] };
  assert.equal(C.valueAt(series, 20), 2);
  assert.equal(C.valueAt(series, 25), 2, 'an instrument with no point at that time shows its last known value');
  assert.equal(C.valueAt(series, 5), null, 'before its first point it has nothing to show');
  assert.equal(C.valueAt({ times: [], vals: [] }, 10), null);
  const lists = [{ id: 'a', name: 'Macro vs Tech' }, { id: 'b', name: 'Rates & Gold' }];
  const renamed = C.renameList(lists, 'a', 'rates & gold');
  assert.equal(renamed.length, 1, 'a rename onto a taken name replaces the other list');
  assert.deepEqual(J(renamed.map(l => l.id + ':' + l.name)), ['a:rates & gold']);
  assert.equal(new Set(renamed.map(l => l.name.toLowerCase())).size, renamed.length, 'no two lists share a name');
  console.log('PASS crypto symbol equivalence, crosshair last-known value and rename onto a taken name');
}

// 16. the instrument card keeps its own display: the shared helper never substitutes a price and never blanks base/end
{
  const html = read('index.html');
  const m = html.match(/function instReturnCalc\(it, range, pts\)\{[\s\S]*?\n\}/);
  assert.ok(m, 'instReturnCalc is the one shared calculation');
  const src = m[0];
  const endLine = src.split('const end =')[1].split(';')[0];
  assert.ok(!/pts\[pts\.length-1\]\[1\]/.test(endLine), 'the helper never reads a last bar: Compare has no custom range');
  assert.ok(/mtdLastPrice\(pts\)/.test(endLine) && /q \? q\.price : null/.test(endLine), 'MTD ends on the bars, every other period on the live quote');
  assert.ok(/base: base==null\?null:base/.test(src) && /end: end==null\?null:end/.test(src), 'base and end come back unchanged');
  assert.ok(/base>0 && end>0/.test(src), 'only the percentage is withheld when a side is missing');

  /* the two existing surfaces must still read exactly as main has them */
  assert.ok(html.includes("const end = range==='MTD' ? mtdLastPrice(pts) : customRange(range)"), 'paintRowRchg keeps its own base and end');
  assert.ok(html.includes("base = S.range==='1D' ? (q && q.prev) : instRangeBase(it, S.range, pts);"), 'instSheetLive keeps its own base');
  assert.ok(html.includes("const end=customRange(S.range)?(pts.length?pts[pts.length-1][1]:null):(q?q.price:null);"), 'instSheetLive keeps its own end');

  const calcFor = (o) => {
    const ctx = {
      iq: () => (o.quote == null ? null : { price: o.quote, prev: o.prev }),
      instRangeBase: () => (o.base !== undefined ? o.base : (o.pts && o.pts.length ? o.pts[0][1] : null)),
      mtdLastPrice: p => (p && p.length ? p[p.length - 1][1] : null),
      customRange: () => !!o.custom,
      chgInst: (it, end, b) => ({ t: end == null || b == null ? 'x' : 'chg', c: 0 })
    };
    const box = {};
    vm.runInNewContext(src + ';__box.calc = instReturnCalc;', Object.assign({ __box: box, window: {}, Math, Date, Object, String, Array, isFinite }, ctx));
    return box.calc({}, o.range, o.pts);
  };
  const pts = [[1767000000000, 100], [1767003600000, 104]];

  const d1 = calcFor({ range: '1D', prev: 100, quote: 110, pts });
  assert.equal(d1.base, 100);
  assert.equal(d1.end, 110, '1D end is the live quote');
  assert.equal(Math.round(d1.pct * 100) / 100, 10);

  const mtd = calcFor({ range: 'MTD', base: 99, quote: 105, pts });
  assert.equal(mtd.base, 99);
  assert.equal(mtd.end, 104, 'MTD ends on mtdLastPrice of the bars, as the card does');
  assert.equal(Math.round(mtd.pct * 100) / 100, Math.round((104 / 99 - 1) * 10000) / 100);
  const ytd = calcFor({ range: 'YTD', base: 90, quote: 110, pts });
  assert.equal(ytd.base, 90);
  assert.equal(ytd.end, 110);

  const noQuote = calcFor({ range: 'YTD', base: 90, quote: null, pts });
  assert.equal(noQuote.end, null, 'a missing quote leaves the card price empty, it does not borrow the last bar');
  assert.equal(noQuote.pct, null);
  assert.equal(noQuote.base, 90, 'and the base still comes back');

  const noPrev = calcFor({ range: '1D', prev: null, quote: 110, pts });
  assert.equal(noPrev.base, null);
  assert.equal(noPrev.end, 110, 'the price still shows when only the previous close is missing');
  assert.equal(noPrev.pct, null);

  console.log('PASS card display unchanged: quote end, base and end returned as they are, only the % withheld');
}

// 17. Delete, the draft and the name field: the review fixes on the state layer
{
  /* the bottom Delete on an open saved comparison leaves an empty new comparison */
  const saved = C.normState({ items: [{ sym: 'NVDA' }, { sym: 'GOLD' }], range: '1Y', list: { kind: 'saved', id: 'c1', name: 'Macro' } });
  const blank = C.blankNew(saved);
  assert.deepEqual(J(blank.items), []);
  assert.deepEqual(J(blank.hidden), []);
  assert.deepEqual(J(blank.list), { kind: 'new', id: '', name: '' }, 'the label goes back to New comparison');
  assert.equal(blank.dirty, false);
  assert.equal(blank.range, '1Y', 'the period stays');
  assert.equal(blank.draft, null);

  /* the draft of another list survives that Delete */
  const withDraft = C.normState({ items: [{ sym: 'NVDA' }], list: { kind: 'portfolio' }, draft: { items: [{ sym: 'BTC.CM=' }], hidden: [], range: '3M', at: 5 } });
  const kept = C.blankNew(withDraft);
  assert.deepEqual(J(kept.items), []);
  assert.deepEqual(J(kept.draft.items.map(i => i.sym)), ['BTC.CM='], 'emptying the screen keeps an unrelated draft');

  /* opening the draft keeps it dirty, so a second switch parks it again instead of dropping it */
  const draftOpen = C.switchState(C.normState({ items: [], draft: { items: [{ sym: 'NVDA' }, { sym: 'GOLD' }], hidden: ['GOLD'], range: '1Y', at: 9 } }),
    { kind: 'draft', items: [{ sym: 'NVDA' }, { sym: 'GOLD' }], hidden: ['GOLD'], range: '1Y', at: 20 });
  assert.equal(draftOpen.dirty, true, 'an opened draft is still unsaved work');
  assert.equal(draftOpen.draft, null, 'it is on screen, not parked');
  const reparked = C.parkDraft(draftOpen, 21);
  assert.deepEqual(J(reparked.items.map(i => i.sym)), ['NVDA', 'GOLD'], 'switching away from the draft parks it again');
  assert.deepEqual(J(reparked.hidden), ['GOLD']);
  assert.equal(reparked.range, '1Y');

  /* switching to a saved list parks the draft that was on screen */
  const onSaved = C.switchState(draftOpen, { kind: 'saved', id: 'c1', items: [{ sym: 'SPX' }], at: 22 });
  assert.equal(onSaved.dirty, false);
  assert.deepEqual(J(onSaved.draft.items.map(i => i.sym)), ['NVDA', 'GOLD'], 'the draft that was on screen is parked');

  /* saving that saved list does not throw the draft away; saving the draft itself does */
  const afterOther = C.afterSave(onSaved, { id: 'c1', name: 'Macro' });
  assert.deepEqual(J(afterOther.draft.items.map(i => i.sym)), ['NVDA', 'GOLD'], 'saving another list keeps the unrelated draft');
  assert.equal(afterOther.list.kind, 'saved');
  assert.equal(afterOther.list.id, 'c1');
  assert.equal(afterOther.dirty, false);
  const afterDraft = C.afterSave(draftOpen, { id: 'c9', name: 'Mine' });
  assert.equal(afterDraft.draft, null, 'saving the draft consumes it');
  assert.equal(afterDraft.list.kind, 'saved');

  /* a switch from a clean screen parks nothing */
  const clean = C.switchState(C.normState({ items: [{ sym: 'SPX' }], list: { kind: 'saved', id: 'c1' } }), { kind: 'wl', id: 'w1', items: [{ sym: 'SPX' }] });
  assert.equal(clean.dirty, false);
  assert.equal(clean.draft, null);
  assert.deepEqual(J(clean.list), { kind: 'wl', id: 'w1', name: '' });

  /* a crypto row hides and shows under the shared key (normState used to build known from the raw symbol) */
  const crypto = C.normState({ items: [{ sym: 'BTC.CM=' }, { sym: 'NVDA' }], hidden: ['btc.cm='] });
  assert.deepEqual(J(crypto.hidden), ['BTC'], 'BTC.CM= is kept hidden under the shared key');
  assert.deepEqual(J(C.visible(crypto).map(i => i.sym)), ['NVDA']);
  assert.equal(C.isHidden(crypto, 'BTC.CM='), true);
  assert.deepEqual(J(C.toggle(crypto, 'BTC.CM=').hidden), [], 'and it comes back on one tap');
  console.log('PASS delete / draft / name-field state: blank new comparison, unrelated draft kept, draft re-parks, crypto hidden by keyOf');
}

// 18. the screen wires those states, and the release carries the new version everywhere
{
  const js = read('compare.js');
  const body = (re) => { const m = js.match(re); assert.ok(m, String(re)); return m[0]; };
  const del = body(/function deleteSaved\(id, opt\)[\s\S]*?\n  \}/);
  assert.ok(/if \(!confirm\(/.test(del), 'deleting a saved comparison still asks first');
  assert.ok(/C\.blankNew\(st\)/.test(del), 'deleting the open comparison empties the screen');
  assert.ok(/if \(o\.keepMenu\) \{ closeActions\(\); buildMenu\(\); renderHead\(\); \} else \{ closeMenu\(\); \}/.test(del), 'the menu trash keeps the menu open, the bottom Delete closes it');
  const clr = body(/const clr = \$\('cmpClear'\)[\s\S]*?\n    \}\);/);
  assert.ok(/deleteSaved\(st\.list\.id\)/.test(clr), 'the bottom Delete deletes the open saved comparison');
  assert.ok(/C\.blankNew\(st\)/.test(clr), 'anything else is emptied back to a new comparison');
  assert.ok(!/openList\(|buildMenu\(|openMenu\(/.test(clr), 'the bottom Delete never opens the selector menu');
  const commit = body(/function commitNameField\(\)[\s\S]*?\n  \}/);
  assert.ok(/if \(!st\.items\.length\) \{ closeNameField\(\); D\.toast\(T\('cmp-51'/.test(commit), 'nothing to save closes the name field');
  assert.ok(/C\.afterSave\(st, \{ id: res\.id, name \}\)/.test(commit), 'saving keeps an unrelated draft');
  const open = body(/function openList\(kind, id\)[\s\S]*?\n  \}/);
  assert.ok(/closeNameField\(\);/.test(open), 'switching lists closes the name field');
  assert.ok(/C\.switchState\(st, \{ kind, id, items: all, hidden, range, at: Date\.now\(\) \}\)/.test(open));
  assert.ok(/function close\(\) \{ stopRefresh\(\); closeMenu\(\); closePicker\(\); closeNameField\(\); killChart\(\); \}/.test(js), 'leaving the screen closes the name field');
  assert.ok(/dirty: kind === 'draft'/.test(js), 'an opened draft stays dirty');
  const pick = body(/const pick = \$\('cmpPick'\)[\s\S]*?\n    \}\);/);
  assert.ok(/C\.remove\(st, sym\)/.test(pick), 'a checkmark tap takes the instrument off the chart');
  assert.ok(/pickerSearch\(\);/.test(pick), 'and the picker redraws its marks');

  const html = read('index.html');
  assert.match(html, /const APP_VER = 507;/);
  assert.match(read('sw.js'), /portfolio-shell-v507/);
  const notes = JSON.parse(read('whatsnew.json'));
  assert.ok(notes.v507 && notes.v507.he.length && notes.v507.en.length, 'the version carries a bilingual whatsnew entry');
  assert.ok([].concat(notes.v507.he, notes.v507.en).every(l => l.length <= 45), 'every note line fits the two-line summary');
  console.log('PASS Delete, name field, draft and picker wiring; v507 in APP_VER, the SW cache and whatsnew');
}

// 19. toggling a line is incremental: no rebuild, no refetch, no per-bar formatter, and the percentages are untouched
{
  const js = read('compare.js');
  const body = (re) => { const m = js.match(re); assert.ok(m, String(re)); return m[0]; };
  const list = body(/const list = \$\('cmpList'\)[\s\S]*?\n    \}\);/);
  assert.ok(/toggleRow\(\(tg \|\| row\)\.dataset\.cmpToggle \|\| row\.dataset\.sym\)/.test(list), 'a tap goes through the incremental toggle');
  assert.ok(/removeRow\(rm\.dataset\.cmpRemove\)/.test(list), 'remove goes through the incremental path too');
  assert.ok(!/renderAll\(\)/.test(list), 'a tap never rebuilds the whole screen');
  const ha = body(/const ha = \$\('cmpHideAll'\);\n    if \(ha\) ha\.addEventListener[\s\S]*?\n    \}\);/);
  assert.ok(/syncLines\(\);/.test(ha), 'Hide all / Show all syncs the lines');
  assert.ok(!/renderAll\(\)/.test(ha), 'and keeps the chart it already has');
  const sync = body(/async function syncLines\(\)[\s\S]*?\n  \}/);
  assert.ok(/if \(!vis\.length \|\| !chart \|\| !el\.classList\.contains\('cmp-has'\)\) \{ buildChart\(\); return; \}/.test(sync), 'only an empty chart or a visible one rebuilds');
  assert.ok(/removeLine\(b\.sym\)/.test(sync) && /addLine\(it,/.test(sync), 'only the lines that changed are added or removed');
  assert.ok(!/fitContent|killChart|renderList/.test(sync), 'the chart, its zoom and the list are left alone');
  const add = body(/function addLine\(it, r, force\)[\s\S]*?\n  \}/);
  assert.ok(/rowPoints\(r, force\)/.test(add), 'a line takes the row memo instead of recomputing its points');
  assert.ok(/chart\.addLineSeries\(/.test(add), 'and joins the chart that is already on screen');
  const rem = body(/function removeLine\(sym\)[\s\S]*?\n  \}/);
  assert.ok(/chart\.removeSeries\(b\.series\)/.test(rem), 'the line comes off the same chart');
  const memo = body(/function rowPoints\(row, force\)[\s\S]*?\n  \}/);
  assert.ok(/if \(memo\[k\]\) return memo\[k\]/.test(memo) && /memo\[k\] = pts/.test(memo), 'each row keeps its points for the next toggle');
  assert.ok(/rc\.memo = null/.test(js), 'a row whose data changed computes again');
  const sp = body(/function seriesPoints\(row, opt\)[\s\S]*?\n  \}/);
  assert.ok(/const tz = marketTz\(row\.sym\)/.test(sp), 'the market is resolved once per row');
  assert.ok(!/exchangeDay\(p\[0\], row\.sym\)/.test(sp), 'never once per bar');
  assert.ok(/const DAY_FMT = new Map\(\)/.test(js) && /function dayFormatter\(tz\)/.test(js), 'one cached formatter per time zone');
  assert.ok(/Math\.round\(\(price \/ calc\.base - 1\) \* 10000\) \/ 100/.test(sp), 'the percentage math is unchanged');
  assert.ok(/value: Math\.round\(calc\.pct \* 100\) \/ 100/.test(sp), 'and the last point still takes the row return');
  const paint = body(/function paintRow\(sym\)[\s\S]*?\n  \}/);
  assert.ok(/classList\.toggle\('off', off\)/.test(paint) && /aria-pressed/.test(paint), 'the tapped row repaints in place');
  assert.ok(!/renderList/.test(paint), 'without re-rendering the list');
  console.log('PASS toggle is incremental: one line added or removed, points memoized, one formatter per time zone, percentages untouched');
}

// 20. removing the first drawn line keeps touch alive, and a removal during a build rebuilds instead of drawing it
{
  const js = read('compare.js');
  const body = (re) => { const m = js.match(re); assert.ok(m, String(re)); return m[0]; };
  const rem = body(/function removeLine\(sym\)[\s\S]*?\n  \}/);
  const off = rem.indexOf('chart.removeSeries');
  const hand = rem.indexOf('X.S = lastBuilt[0].series');
  assert.ok(off > 0, 'the line comes off the chart');
  assert.ok(hand > off, 'and the series handle the gestures hang off is handed on after the removal');
  assert.ok(/if \(X && !X\.S && lastBuilt\.length\)/.test(rem), 'only when the removed line owned it and another line is left');
  assert.ok(/\$\('cmpChart'\)\.__xh/.test(rem), 'through the chart element the app attached its gestures to');
  const row = body(/function removeRow\(sym\)[\s\S]*?\n  \}/);
  assert.ok(/if \(building \|\| !chart \|\|/.test(row), 'a removal during a build, or with no chart, does not take the incremental path');
  assert.ok(/\{ renderAll\(\); return; \}/.test(row), 'it rebuilds from the list as it stands now');
  assert.ok(/building = token;/.test(js) && /finally \{ if \(building === token\) building = 0; \}/.test(js), 'a build in flight is tracked and cleared only by the newest one');
  const bld = body(/async function buildChart\(\)[\s\S]*?\n  \}/);
  assert.ok(/try \{ await buildChartInner\(token\); \}/.test(bld), 'the flag covers the whole build, early exits included');
  assert.ok(/if \(building === token\) building = 0;/.test(bld), 'an older build that was overtaken does not clear the newer flag');
  console.log('PASS removal: the gesture handle passes to a remaining line, and a removal during a build rebuilds');
}

console.log('compare screen regressions: all checks passed');
