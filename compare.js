/* Compare screen: put any instruments on one % scale.
   Pure helpers live on window.CompareCore (used by tests); the screen itself is mounted by index.html
   through CompareScreen.mount(deps) so it reuses the app's chart, data loaders and translations. */
(function (g) {
  'use strict';

  const KEY = 'portfolioTracker.compare.v1';          // the screen: open list, its items, hidden rows, timeframe
  const LISTS_KEY = 'portfolioTracker.compare.lists.v1'; // saved comparisons, this device only
  const MAX_ITEMS = 24;
  /* dark-theme palette: high contrast against #182235 and distinct from each other */
  const PALETTE = ['#4da3ff', '#ff9f43', '#b06bff', '#2ee6a8', '#ff5d8f', '#f2d024', '#5ad1e6', '#aab4c3', '#ff7b6b', '#8be04e', '#c9a0ff', '#41c7c7'];
  const RANGES = ['1D', '1W', '1M', 'MTD', '3M', '6M', 'YTD', '1Y', '5Y'];   // the instrument card's periods
  const KINDS = ['portfolio', 'wl', 'saved', 'new', 'draft'];

  // ---------------------------------------------------------------- pure core
  const keyOf = s => String(s == null ? '' : s).trim().toUpperCase().replace(/\.CM=$/, '');   // BTC and BTC.CM= are one instrument

  function dedupe(items) {
    const seen = new Set(), out = [];
    (items || []).forEach(it => {
      const k = keyOf(it && it.sym);
      if (!k || seen.has(k)) return;
      seen.add(k);
      out.push(Object.assign({}, it, { sym: String(it.sym).trim().toUpperCase() }));
    });
    return out;
  }
  function merge(existing, incoming) { return dedupe([].concat(existing || [], incoming || [])).slice(0, MAX_ITEMS); }

  function normItems(list) {
    return dedupe((list || []).filter(i => i && i.sym)).slice(0, MAX_ITEMS)
      .map(i => ({ sym: i.sym, name: String(i.name || ''), type: String(i.type || 'stock'), color: String(i.color || '') }));
  }

  /* strict: highest return first, rows without a return last, otherwise stable; hidden rows keep their slot */
  function sortRows(rows) {
    return (rows || []).map((r, i) => ({ r, i })).sort((a, b) => {
      const ra = a.r && a.r.ret, rb = b.r && b.r.ret;
      const na = ra == null || !isFinite(ra), nb = rb == null || !isFinite(rb);
      if (na && nb) return a.i - b.i;
      if (na) return 1;
      if (nb) return -1;
      if (rb !== ra) return rb - ra;
      return a.i - b.i;
    }).map(x => x.r);
  }

  const hiddenSet = st => new Set(((st && st.hidden) || []).map(keyOf));
  function visible(st) { const h = hiddenSet(st); return ((st && st.items) || []).filter(i => !h.has(keyOf(i.sym))); }
  function isHidden(st, sym) { return hiddenSet(st).has(keyOf(sym)); }
  function toggle(st, sym) {
    const k = keyOf(sym), hid = hiddenSet(st);
    if (hid.has(k)) hid.delete(k); else hid.add(k);
    return Object.assign({}, st, { hidden: [...hid] });
  }
  function remove(st, sym) {
    const k = keyOf(sym);
    return Object.assign({}, st, {
      items: ((st && st.items) || []).filter(i => keyOf(i.sym) !== k),
      hidden: ((st && st.hidden) || []).filter(s => keyOf(s) !== k)
    });
  }
  function clearAll(st) { return Object.assign({}, st, { items: [], hidden: [] }); }
  function hideAll(st) { return Object.assign({}, st, { hidden: ((st && st.items) || []).map(i => keyOf(i.sym)) }); }
  function showAll(st) { return Object.assign({}, st, { hidden: [] }); }

  /* % from the first valid close in the window; leading gaps are skipped, later gaps keep the previous point out */
  function normalize(points) {
    const out = [];
    let base = null;
    (points || []).forEach(p => {
      const v = p && p.value;
      if (v == null || !isFinite(v) || v <= 0) return;
      if (base == null) base = v;
      out.push({ time: p.time, value: Math.round((v / base - 1) * 10000) / 100 });
    });
    return out;
  }

  /* keep only the bars inside the selected window (ALL keeps everything) */


  /* one series per instrument, from one kind of data: 1D is intraday only, never daily bars mixed in */


  /* a load that started before a timeframe change must not write its result into the new cache */


  /* last known value at or before a time, for the crosshair on instruments that skip a session */
  function valueAt(series, key) {
    if (!series || !series.times || !series.times.length) return null;
    let lo = 0, hi = series.times.length - 1, best = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (series.times[mid] <= key) { best = mid; lo = mid + 1; } else hi = mid - 1; }
    return best < 0 ? null : series.vals[best];
  }

  /* stable colour: the colour already stored on the row wins; a new row takes the first unused palette slot */
  function colorFor(items, sym, stored) {
    if (stored) return stored;
    const used = new Set((items || []).map(i => String(i.color || '').toLowerCase()));
    for (const c of PALETTE) if (!used.has(c)) return c;
    return PALETTE[(items || []).length % PALETTE.length];
  }



  /* ---------------- saved comparison lists (device only, never the portfolio or a watchlist) ---------------- */
  function itemsEqual(a, b) {
    const A = (a || []).map(i => keyOf(i && i.sym)), B = (b || []).map(i => keyOf(i && i.sym));
    if (A.length !== B.length) return false;
    for (let i = 0; i < A.length; i++) if (A[i] !== B[i]) return false;
    return true;
  }

  function normLists(j) {
    const src = j && Array.isArray(j.lists) ? j.lists : [];
    const seen = new Set(), out = [];
    src.forEach((l, i) => {
      if (!l || typeof l !== 'object') return;
      const name = String(l.name || '').trim().slice(0, 40);
      const items = normItems(Array.isArray(l.items) ? l.items : []);
      if (!name || !items.length) return;
      let id = String(l.id || '');
      if (!id || seen.has(id)) id = 'c' + (i + 1) + '-' + String(l.at || i);
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ id, name, items, at: Number(l.at) || 0 });
    });
    return out;
  }

  const listById = (lists, id) => (lists || []).find(l => l.id === id) || null;
  const nameTaken = (lists, name, skipId) => (lists || []).some(l => l.id !== skipId && l.name.toLowerCase() === String(name || '').trim().toLowerCase());

  /* save the current instruments under a name; an existing name (or id) is overwritten in place */
  function saveCurrentList(lists, opt) {
    const o = opt || {};
    const nm = String(o.name || '').trim().slice(0, 40);
    const rows = normItems(o.items || []);
    const next = (lists || []).slice();
    if (!nm || !rows.length) return { lists: next, id: '', overwrote: false };
    let hit = o.id ? next.findIndex(l => l.id === o.id) : -1;
    if (hit < 0) hit = next.findIndex(l => l.name.toLowerCase() === nm.toLowerCase());
    if (hit >= 0) {
      next[hit] = Object.assign({}, next[hit], { name: nm, items: rows, at: Number(o.at) || 0 });
      return { lists: next, id: next[hit].id, overwrote: true };
    }
    const id = 'c' + String(o.at || 0).toString(36) + '-' + (next.length + 1);
    next.push({ id, name: nm, items: rows, at: Number(o.at) || 0 });
    return { lists: next, id, overwrote: false };
  }
  function renameList(lists, id, name) {
    const nm = String(name || '').trim().slice(0, 40);
    if (!nm) return (lists || []).slice();
    /* one name, one list: a rename onto a name another list already has replaces that list */
    return (lists || []).filter(l => l.id === id || l.name.toLowerCase() !== nm.toLowerCase())
      .map(l => (l.id === id ? Object.assign({}, l, { name: nm }) : l));
  }
  function updateList(lists, id, items) {
    const rows = normItems(items || []);
    return (lists || []).map(l => (l.id === id ? Object.assign({}, l, { items: rows }) : l));
  }
  function deleteList(lists, id) { return (lists || []).filter(l => l.id !== id); }

  /* the selector menu: portfolio, the user's watchlists, then the saved comparisons (the draft first) */
  function menuModel(opt) {
    const o = opt || {}, st = o.state || {}, cur = st.list || { kind: 'new', id: '' };
    return {
      portfolio: { count: dedupe(o.portfolioItems || []).length, active: cur.kind === 'portfolio' },
      watchlists: (o.watchlists || []).map(w => ({
        id: String(w.id), name: String(w.name || ''), count: dedupe(w.items || []).length,
        active: cur.kind === 'wl' && cur.id === String(w.id)
      })),
      comparisons: (st.draft && (st.draft.items || []).length
        ? [{ kind: 'draft', id: '', name: '', count: st.draft.items.length, active: cur.kind === 'draft' }] : [])
        .concat((o.lists || []).map(l => ({ kind: 'saved', id: l.id, name: l.name, count: l.items.length, active: cur.kind === 'saved' && cur.id === l.id }))),
      canSave: ((st.items || []).length > 0)
    };
  }

  /* switching away from a list with unsaved changes keeps that work as the single draft row */
  function parkDraft(state, at) {
    const st = state || {};
    if (!(st.dirty && (st.items || []).length)) return null;
    return {
      items: normItems(st.items),
      hidden: (st.hidden || []).map(keyOf),
      range: RANGES.includes(st.range) ? st.range : (st.range === 'ALL' ? '1Y' : '6M'),
      at: Number(at) || 0
    };
  }

  /* the state after switching to a list: the screen it replaces is parked as the draft unless it is clean.
     An opened draft stays dirty, so switching away from it again parks it instead of dropping it. */
  function switchState(state, opt) {
    const st = state || {}, o = opt || {};
    const kind = KINDS.includes(o.kind) ? o.kind : 'new';
    const withColor = [];
    dedupe(o.items || []).slice(0, MAX_ITEMS).forEach(r => withColor.push(Object.assign({}, r, { color: r.color || colorFor(withColor, r.sym) })));
    return normState({
      items: withColor,
      hidden: (o.hidden || []).map(keyOf),
      range: o.range || st.range,
      list: { kind, id: kind === 'saved' || kind === 'wl' ? String(o.id || '') : '', name: '' },
      dirty: kind === 'draft',
      draft: kind === 'draft' ? null : (parkDraft(st, o.at) || st.draft)
    });
  }

  /* Delete on anything that is not a saved comparison leaves an empty new comparison: same period, draft untouched */
  function blankNew(state) {
    const st = state || {};
    return normState({ range: st.range, list: { kind: 'new', id: '', name: '' }, dirty: false, draft: st.draft });
  }

  /* saving turns the screen into the saved list; a draft parked from another list is left alone */
  function afterSave(state, opt) {
    const st = state || {}, o = opt || {};
    return normState(Object.assign({}, st, {
      list: { kind: 'saved', id: String(o.id || ''), name: String(o.name || '') },
      dirty: false,
      draft: st.list && st.list.kind === 'draft' ? null : st.draft
    }));
  }

  function normState(j) {
    const st = j && typeof j === 'object' ? j : {};
    const items = normItems(Array.isArray(st.items) ? st.items : []);
    const known = new Set(items.map(i => keyOf(i.sym)));   // keyOf, not the raw symbol: BTC.CM= hides like BTC
    let list = st.list && typeof st.list === 'object' ? st.list : null;
    if (!list) {                                   // v1 stored the open list as a source string
      const src = typeof st.source === 'string' ? st.source : '';
      list = src === 'portfolio' ? { kind: 'portfolio', id: '', name: '' }
        : src.indexOf('wl:') === 0 ? { kind: 'wl', id: src.slice(3), name: '' }
          : { kind: 'new', id: '', name: '' };
    }
    const d = st.draft;
    const draft = d && Array.isArray(d.items) && d.items.length ? {
      items: normItems(d.items),
      hidden: (Array.isArray(d.hidden) ? d.hidden : []).map(keyOf).filter(s => d.items.some(i => keyOf(i.sym) === s)),
      range: RANGES.includes(d.range) ? d.range : '6M',
      at: Number(d.at) || 0
    } : null;
    return {
      v: 2,
      items,
      hidden: (Array.isArray(st.hidden) ? st.hidden : []).map(keyOf).filter(s => known.has(s)),
      range: RANGES.includes(st.range) ? st.range : (st.range === 'ALL' ? '1Y' : '6M'),
      list: { kind: KINDS.includes(list.kind) ? list.kind : 'new', id: String(list.id || ''), name: String(list.name || '') },
      dirty: !!st.dirty,
      draft
    };
  }

  g.CompareCore = {
    KEY, LISTS_KEY, PALETTE, RANGES, MAX_ITEMS, KINDS,
    keyOf, dedupe, merge, normItems, sortRows, hiddenSet, visible, isHidden, toggle, remove, clearAll, hideAll, showAll,
    normalize, colorFor, valueAt, itemsEqual, normLists, listById, nameTaken, saveCurrentList, renameList, updateList, deleteList, menuModel, parkDraft, switchState, blankNew, afterSave, normState
  };

  // ---------------------------------------------------------------- screen
  const C = g.CompareCore;
  let D = null;                    // deps from index.html
  let st = C.normState(null);
  let lists = [];                  // saved comparisons, this device
  let chart = null, seq = 0, retMap = {}, loading = new Set(), timeMap = new Map(), crossHandler = null;
  let building = 0;                // token of the build in flight, 0 when the chart on screen is finished
  let pickerState = { open: false, cat: 'all', q: '' };
  let noLine = new Set();          // rows with a value but no line in this view
  let actionFor = '';              // saved list whose "..." menu is open
  let lastBuilt = [], overlayRaf = 0, overlayRO = null;
  const $ = id => document.getElementById(id);

  const T = (id, he) => D.I18n.p(id, he);
  /* v506: names are stored as the catalog or the user gave them; translate them when they are shown, never when they are saved */
  const N = n => (D.instName ? D.instName(n) : D.I18n.t(n));
  const tk = t => (typeof t === 'number' ? t : Date.parse(String(t) + (String(t).length === 10 ? 'T00:00:00Z' : '')) / 1000);

  function load() { try { return C.normState(JSON.parse(localStorage.getItem(C.KEY))); } catch (e) { return C.normState(null); } }
  function save() { try { localStorage.setItem(C.KEY, JSON.stringify(st)); } catch (e) { } }
  function loadLists() { try { return C.normLists(JSON.parse(localStorage.getItem(C.LISTS_KEY))); } catch (e) { return []; } }
  function saveLists() { try { localStorage.setItem(C.LISTS_KEY, JSON.stringify({ v: 1, lists })); } catch (e) { } }

  function tick(sym) {
    const s = String(sym || '');
    if (/^[A-Z0-9]{1,6}$/.test(s)) return s;
    return s.replace(/^[@.]/, '').replace(/\.CM=$/, '').replace(/-[A-Z]{2}$/, '').slice(0, 7);
  }

  /* the short label the app already uses for a catalog instrument (GOLD, BRENT, USD/ILS, SPX) */
  let SYMLABEL = null;
  function symLabelMap() {
    if (SYMLABEL) return SYMLABEL;
    const m = Object.create(null);
    const put = (k, v) => { if (k && v) m[String(k).toUpperCase()] = String(v).toUpperCase(); };
    try {
      (D.catalogs.market || []).forEach(x => put(x.s, x.k || String(x.s).replace(/^\./, '')));
      (D.catalogs.com || []).forEach(x => put(x.s, x.k));
      (D.catalogs.fx || []).forEach(f => { if (Array.isArray(f)) put(f[1], f[0]); else if (f) put(f.q, f.code); });
    } catch (e) { }
    SYMLABEL = m; return m;
  }
  function dispSym(sym) {
    const k = String(sym || '').toUpperCase();
    const m = symLabelMap();
    if (m[k]) return m[k];
    return k.replace(/^[@.]/, '').replace(/=$/, '').replace(/\.CM=$/, '');
  }

  const logoLabel = sym => dispSym(sym).replace(/\/.*$/, '').slice(0, 4);

  function logoMarkup(it) {
    const url = D.logoUrl(it.sym);
    const neutral = '<span class="cmp-logo"><span>' + D.esc(logoLabel(it.sym)) + '</span></span>';
    if (!url) return neutral;
    return '<span class="cmp-logo has-img"><img alt="" loading="lazy" referrerpolicy="no-referrer" src="' + D.esc(url) + '"' +
      ' onload="this.parentNode.classList.add(\'ok\')" onerror="this.remove()">' +
      '<span>' + D.esc(logoLabel(it.sym)) + '</span></span>';
  }

  /* ---------------- labels ---------------- */
  function labels() {
    const set = (id, id2, he) => { const el = $(id); if (el) el.textContent = T(id2, he); };
    set('cmpTitle', 'cmp-01', 'השוואה');
    set('cmpExpandLbl', 'cmp-03', 'הגדלה וכלים');
    set('cmpAddLbl', 'cmp-06', 'הוספה');
    set('cmpAdd2Lbl', 'cmp-07', 'הוספת נייר');
    set('cmpListTitle', 'cmp-08', 'בגרף');
    set('cmpClear', 'cmp-65', 'מחיקה');
    set('cmpSave2', 'cmp-64', 'שמירה');
    set('cmpNameOk', 'cmp-64', 'שמירה');
    const nx = $('cmpNameX');
    if (nx) nx.setAttribute('aria-label', T('cmp-67', 'ביטול'));
    const ni = $('cmpNameIn');
    if (ni) { ni.placeholder = T('cmp-66', 'שם ההשוואה'); ni.setAttribute('aria-label', T('cmp-66', 'שם ההשוואה')); }
    set('cmpPickClose', 'cmp-31', 'סיום');
    const q = $('cmpPickQ');
    if (q) { q.placeholder = T('cmp-12', 'חיפוש מניה, תעודה, מדד, אג״ח, סחורה או מט״ח'); q.setAttribute('aria-label', T('cmp-12', 'חיפוש נייר להוספה')); }
    const exp = $('cmpExpand');
    if (exp) exp.setAttribute('aria-label', T('cmp-03', 'הגדלה וכלים'));
  }

  /* name shown on the selector: the open list's own name */
  function currentLabel() {
    const k = st.list.kind;
    if (k === 'portfolio') return T('cmp-04', 'תיק');
    if (k === 'wl') {
      const w = (D.watchlists() || []).find(l => String(l.id) === st.list.id);
      return w ? w.name : T('cmp-05', 'רשימת מעקב');
    }
    if (k === 'saved') { const l = C.listById(lists, st.list.id); return l ? l.name : T('cmp-38', 'השוואה שמורה'); }
    if (k === 'draft') return T('cmp-39', 'השוואה לא שמורה');
    return T('cmp-40', 'השוואה חדשה');
  }

  function renderHead() {
    const sub = $('cmpSub');
    if (sub) sub.textContent = st.range + ' · ' + T('cmp-02', 'שינוי %');
    const sel = $('cmpSel');
    if (sel) {
      const nm = sel.querySelector('.cmp-selname');
      if (nm) nm.textContent = currentLabel();
      sel.classList.toggle('dirty', !!st.dirty);
      sel.setAttribute('aria-label', T('cmp-42', 'בחירת רשימה') + ': ' + currentLabel());
    }
    const vis = C.visible(st).length;
    const count = $('cmpCount');
    if (count) count.textContent = vis + ' ' + T('cmp-32', 'מתוך') + ' ' + st.items.length;
    const ha = $('cmpHideAll');
    if (ha) {
      const allHidden = st.items.length > 0 && vis === 0;
      ha.textContent = allHidden ? T('cmp-10', 'הצגת הכול') : T('cmp-09', 'הסתרת הכול');
      ha.disabled = !st.items.length;
    }
  }

  /* ---------------- bottom list ---------------- */
  const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.9 4.24A9.1 9.1 0 0 1 12 4c6.5 0 10 8 10 8a17.6 17.6 0 0 1-2.16 3.19"/><path d="M6.61 6.61A17.4 17.4 0 0 0 2 12s3.5 8 10 8a9.7 9.7 0 0 0 5.39-1.61"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';
  const X_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

  function renderList() {
    const el = $('cmpList');
    if (!el) return;
    if (!st.items.length) {
      el.innerHTML = '<div class="cmp-empty"><b>' + D.esc(T('cmp-21', 'עדיין לא נבחרו ניירות')) + '</b><span>' +
        D.esc(T('cmp-22', 'הוסיפו ניירות כדי להשוות את השינוי באחוזים על פני אותו טווח.')) + '</span></div>';
      return;
    }
    const rows = C.sortRows(st.items.map(it => ({
      sym: it.sym, name: it.name, type: it.type, color: it.color,
      hidden: C.isHidden(st, it.sym),
      ret: Object.prototype.hasOwnProperty.call(retMap, it.sym) ? retMap[it.sym] : null,
      wait: loading.has(it.sym)
    })));
    el.innerHTML = rows.map(r => {
      const off = r.hidden ? ' off' : '';
      const has = r.ret != null && isFinite(r.ret);
      const cls = has ? (r.ret >= 0 ? 'pos' : 'neg') : 'muted';
      const val = has ? D.fmtPct(r.ret) : (r.wait ? '…' : '<i class="cmp-na">' + D.esc(T('cmp-23', 'אין נתונים')) + '</i>');
      return '<div class="cmp-row' + off + (noLine.has(C.keyOf(r.sym)) ? ' has-note' : '') + '" data-sym="' + D.esc(r.sym) + '" style="--c:' + D.esc(r.color || '#8b97a8') + '">' +
        '<i class="cmp-bar" aria-hidden="true"></i>' + logoMarkup(r) +
        '<span class="cmp-rn"><b>' + D.esc(dispSym(r.sym)) + '</b><small>' + D.esc(N(r.name || '')) + '</small>' +
        (noLine.has(C.keyOf(r.sym)) ? '<em class="cmp-note">' + D.esc(T('cmp-63', 'אין גרף לטווח')) + '</em>' : '') + '</span>' +
        '<span class="cmp-rv num ' + cls + '">' + val + '</span>' +
        '<button type="button" class="cmp-ico" data-cmp-toggle="' + D.esc(r.sym) + '" aria-pressed="' + (r.hidden ? 'false' : 'true') + '"' +
        ' aria-label="' + D.esc(r.hidden ? T('cmp-27', 'הצגה בגרף') : T('cmp-28', 'הסתרה מהגרף')) + '" title="' +
        D.esc(r.hidden ? T('cmp-27', 'הצגה בגרף') : T('cmp-28', 'הסתרה מהגרף')) + '">' +
        (r.hidden ? EYE_OFF : EYE) + '</button>' +
        '<button type="button" class="cmp-ico x" data-cmp-remove="' + D.esc(r.sym) + '" aria-label="' + D.esc(T('cmp-26', 'הסרה')) +
        '" title="' + D.esc(T('cmp-26', 'הסרה')) + '">' + X_ICON + '</button></div>';
    }).join('');
  }

  /* ---------------- selector menu ---------------- */
  const CHECK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>';
  const TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4.5A1.5 1.5 0 0 1 9.5 3h5A1.5 1.5 0 0 1 16 4.5V6"/><path d="M5.5 6l1 13.2A2 2 0 0 0 8.5 21h7a2 2 0 0 0 2-1.8L18.5 6"/><path d="M10 10.5v6M14 10.5v6"/></svg>';

  function menuRow(o) {
    const attrs = ' data-cmp-open="' + D.esc(o.kind) + '"' + (o.id ? ' data-id="' + D.esc(o.id) + '"' : '');
    return '<div class="cmp-mrow' + (o.active ? ' on' : '') + '">' +
      '<button type="button" class="cmp-mgo"' + attrs + '>' +
      '<span class="cmp-mtick" aria-hidden="true">' + (o.active ? CHECK : '') + '</span>' +
      '<span class="cmp-mname">' + D.esc(o.label) + '</span>' +
      '<span class="cmp-mcount num">' + o.count + '</span></button>' +
      /* only a saved comparison can be deleted: portfolio and watchlists belong to the rest of the app */
      (o.kind === 'saved' ? '<button type="button" class="cmp-del" data-cmp-del="' + D.esc(o.id) + '"' +
        ' aria-label="' + D.esc(T('cmp-65', 'מחיקה')) + '" title="' + D.esc(T('cmp-65', 'מחיקה')) + '">' + TRASH + '</button>' : '') +
      '</div>';
  }

  function buildMenu() {
    const menu = $('cmpSelMenu');
    if (!menu) return;
    let port = [];
    try { port = fromPositions(D.positions()); } catch (e) { port = []; }
    const model = C.menuModel({ state: st, lists, watchlists: D.watchlists(), portfolioItems: port });
    const parts = [];
    /* v505: the saved comparisons come first, then the portfolio, then the watchlists.
       Saving is a button on the screen, so the menu no longer carries a save row. */
    parts.push('<div class="cmp-msec">' + D.esc(T('cmp-45', 'ההשוואות שלי')) + '</div>');
    parts.push(model.comparisons.length
      ? model.comparisons.map(c => menuRow({
        kind: c.kind, id: c.id,
        label: c.kind === 'draft' ? T('cmp-39', 'השוואה לא שמורה') : c.name,
        count: c.count, active: c.active
      })).join('')
      : '<div class="cmp-mnone">' + D.esc(T('cmp-46', 'אין השוואות שמורות')) + '</div>');
    parts.push('<div class="cmp-msec">' + D.esc(T('cmp-43', 'תיק')) + '</div>' +
      menuRow({ kind: 'portfolio', id: '', label: T('cmp-04', 'תיק'), count: model.portfolio.count, active: model.portfolio.active }));
    parts.push('<div class="cmp-msec">' + D.esc(T('cmp-25', 'רשימות מעקב')) + '</div>');
    parts.push(model.watchlists.length
      ? model.watchlists.map(w => menuRow({ kind: 'wl', id: w.id, label: w.name, count: w.count, active: w.active })).join('')
      : '<div class="cmp-mnone">' + D.esc(T('cmp-44', 'אין רשימות מעקב')) + '</div>');
    menu.innerHTML = parts.join('');
    menu.hidden = false;
  }

  function closeMenu() {
    const menu = $('cmpSelMenu');
    if (menu) menu.hidden = true;
    const sel = $('cmpSel');
    if (sel) sel.setAttribute('aria-expanded', 'false');
    closeActions();
  }

  /* the "..." menu of one saved comparison */
  function openActions(id) {
    const box = $('cmpActs');
    if (!box) return;
    actionFor = id;
    box.innerHTML =
      '<button type="button" role="menuitem" data-cmp-act="rename">' + D.esc(T('cmp-48', 'שינוי שם')) + '</button>' +
      '<button type="button" role="menuitem" data-cmp-act="update">' + D.esc(T('cmp-49', 'עדכון לפי הנוכחי')) + '</button>' +
      '<button type="button" role="menuitem" class="del" data-cmp-act="delete">' + D.esc(T('cmp-50', 'מחיקה')) + '</button>';
    box.hidden = false;
    const dots = document.querySelector('[data-cmp-dots="' + CSS.escape(id) + '"]');
    const card = box.parentElement;
    if (dots && card) {
      const r = dots.getBoundingClientRect(), c = card.getBoundingClientRect();
      box.style.top = Math.round(r.bottom - c.top + 4) + 'px';
      box.style.right = Math.max(6, Math.round(c.right - r.right)) + 'px';
    }
  }
  function closeActions() {
    actionFor = '';
    const box = $('cmpActs');
    if (box) { box.hidden = true; box.innerHTML = ''; }
  }

  /* ---------------- data: the instrument card's own path ---------------- */
  let loadSeq = 0, refreshTimer = 0;
  const rowCache = new Map();          // sym|range -> {pts, calc}, so a toggle never refetches

  const rowInst = it => { try { return D.resolveInstrument(it) || null; } catch (e) { return null; } };
  const rowKey = sym => C.keyOf(sym) + '|' + st.range;
  const clearRows = () => { rowCache.clear(); loadSeq++; };

  /* one load for every row: quotes once, then bars through the app's own queue, base and end from the card's helper */
  async function loadRows(rows) {
    const range = st.range, seq = ++loadSeq;
    loadBusy = true;
    try { return await loadRowsInner(rows, range, seq); } finally { loadBusy = false; }
  }
  async function loadRowsInner(rows, range, seq) {
    const missing = rows.filter(r => !rowCache.has(rowKey(r.sym)));
    if (missing.length) {
      const pairs = missing.map(r => ({ r, inst: rowInst(r) })).filter(x => x.inst);
      if (pairs.length) {
        try { await D.instQuotes(pairs.map(x => x.inst)); } catch (e) { }
        if (seq !== loadSeq) return null;
        const loaded = await Promise.all(pairs.map(async x => {
          const iv = range === 'MTD' ? await D.instChartInterval(x.inst, 'MTD', null, false) : D.IV_DEF[range];
          let raw = [];
          try { raw = await D.instBars(x.inst, range, iv) || []; } catch (e) { raw = []; }
          return { x, raw, iv };
        }));
        if (seq !== loadSeq) return null;
        for (const { x, raw, iv } of loaded) {
          const pts = D.withLive(x.inst, range, raw) || [];
          rowCache.set(rowKey(x.r.sym), { pts, iv, intraday: !!(D.ivIntra && D.ivIntra(iv)), calc: D.instReturnCalc(x.inst, range, pts) });
        }
      }
    }
    return rows.map(r => rowCache.get(rowKey(r.sym)) || { pts: [], calc: { base: null, end: null, pct: null } });
  }

  /* (price / base - 1) * 100 for every bar, on one shared axis, starting at 0% on the period start */
  /* the exchange's own calendar day, not UTC: one market lookup per row and one cached formatter per time zone,
     never a new Intl.DateTimeFormat per bar */
  const DAY_FMT = new Map();                       // time zone -> Intl.DateTimeFormat
  function dayFormatter(tz) {
    let f = DAY_FMT.get(tz);
    if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }); DAY_FMT.set(tz, f); }
    return f;
  }
  function marketTz(sym) {
    try { const mk = D.marketOf ? D.marketOf(String(sym || '').toUpperCase()) : null; return mk === 'tase' ? 'Asia/Jerusalem' : mk === 'us' ? 'America/New_York' : null; } catch (e) { return null; }
  }
  function exchangeDay(t, tz) {
    if (tz) { try { return dayFormatter(tz).format(new Date(t)); } catch (e) { } }
    return new Date(t).toISOString().slice(0, 10);
  }
  const intradayOffset = () => -new Date().getTimezoneOffset() * 60;   // the wall-clock shift the card uses

  /* o.range / o.rangeStart / o.offset are test hooks; the screen passes only forceTime */
  function seriesPoints(row, opt) {
    const o = opt || {};
    const calc = row && row.calc, pts = row && row.pts;
    if (!calc || calc.base == null || !(calc.base > 0) || !pts || !pts.length) return [];
    const range = o.range || st.range;
    const intraday = !!(row.intraday || o.forceTime);          // one MTD view with an intraday row is one time axis
    /* 1D and 1W keep their own axis, each row from its own session; an MTD drawn on the time axis still opens at the month */
    const wantStart = intraday ? (range === 'MTD' ? 'MTD' : null) : range;
    const start = wantStart ? (o.rangeStart !== undefined ? o.rangeStart : (D && D.chartRangeStart ? D.chartRangeStart(wantStart) : null)) : null;
    const off = typeof o.offset === 'number' ? o.offset : intradayOffset();
    const anchorAt = intraday && start ? Math.floor(Date.parse(start + 'T00:00:00Z') / 1000) + off : null;
    const tz = marketTz(row.sym);                                                // resolved once for the whole row
    const out = [];
    pts.forEach(p => {
      const price = p && p[1];
      if (!(price > 0)) return;
      const time = intraday ? Math.floor(p[0] / 1000) + off : exchangeDay(p[0], tz);
      if (start) {
        if (intraday && row.intraday) { if (time < anchorAt) return; }               // nothing before the period start
        else if ((intraday ? exchangeDay(p[0], tz) : time) < start) return;          // the base bar is never plotted
      }
      out.push({ time, value: Math.round((price / calc.base - 1) * 10000) / 100 });
    });
    if (start && out.length) {
      let anchor = null;
      if (intraday) {
        anchor = anchorAt;
        if (out[0].time === anchor) anchor -= 1;                                   // a bar on the start second moves the 0% a second earlier
      } else {
        anchor = new Date(Date.parse(start + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10);
      }
      const first = out[0].time;
      const before = typeof anchor === 'number' ? first >= anchor : first > anchor;
      if (before) out.unshift({ time: anchor, value: 0 });
    }
    if (calc.pct != null && out.length) out[out.length - 1] = { time: out[out.length - 1].time, value: Math.round(calc.pct * 100) / 100 };
    return out;
  }

  /* a row's points are computed once per load and reused by every later toggle; a row keeps its own copy
     until its data changes (a reload or a quote refresh clears it) */
  function rowPoints(row, force) {
    if (!row) return [];
    const memo = row.memo || (row.memo = {});
    const k = force ? 'time' : 'day';
    if (memo[k]) return memo[k];
    const pts = seriesPoints(row, { forceTime: force });
    memo[k] = pts;
    return pts;
  }

  /* ---------------- chart ---------------- */
  function killChart() {
    if (overlayRO) { try { overlayRO.disconnect(); } catch (e) { } overlayRO = null; }
    cancelAnimationFrame(overlayRaf); lastBuilt = [];
    if (chart) { try { chart.remove(); } catch (e) { } chart = null; }
    timeMap = new Map(); retMap = {};
    const el = $('cmpChart');
    if (el) { el.innerHTML = ''; el.classList.remove('cmp-has'); }
    const strip = $('cmpXh'); if (strip) { strip.hidden = true; strip.innerHTML = ''; }
  }

  function contrast(c) {
    const m = /^#([0-9a-f]{6})$/i.exec(c || '');
    if (!m) return '#fff';
    const n = parseInt(m[1], 16), r = ((n >> 16) & 255) / 255, gg = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    return (0.299 * r + 0.587 * gg + 0.114 * b) > 0.62 ? '#0b1220' : '#ffffff';
  }

  function redrawOverlays() {
    const el = $('cmpChart');
    if (!el || !lastBuilt.length) return;
    cancelAnimationFrame(overlayRaf);
    overlayRaf = requestAnimationFrame(() => { drawOverlays(el, lastBuilt); });
  }

  function drawOverlays(el, built) {
    el.querySelectorAll(':scope > .cmp-zero, :scope > .cmp-badges').forEach(n => n.remove());
    if (!built.length) return;
    const zeroY = built[0].series.priceToCoordinate(0);
    if (zeroY != null) {
      const z = document.createElement('i');
      z.className = 'cmp-zero';
      z.style.top = zeroY + 'px';
      el.appendChild(z);
    }
    const H = el.clientHeight - 24, BH = 15, items = [];
    built.forEach(b => {
      const d = b.series.data();
      if (!d.length) return;
      const last = b.pct != null ? b.pct : d[d.length - 1].value, y = b.series.priceToCoordinate(last);
      if (y != null) items.push({ b, y, last });
    });
    if (!items.length || items.length * BH > H) return;   // too many lines for badges: leave the chart clean
    items.sort((a, b) => a.y - b.y);
    const lo = BH / 2 + 1, hi = Math.max(lo, H - BH / 2 - 1);
    items.forEach((it, i) => {                                        // push down
      it.p = Math.min(Math.max(it.y, lo), hi);
      if (i && it.p < items[i - 1].p + BH + 1) it.p = items[i - 1].p + BH + 1;
    });
    for (let i = items.length - 1; i >= 0; i--) {                      // back inside the bottom edge
      const cap = i === items.length - 1 ? hi : items[i + 1].p - BH - 1;
      if (items[i].p > cap) items[i].p = cap;
    }
    items.forEach(it => { it.p = Math.max(it.p, lo); });
    const box = document.createElement('div');
    box.className = 'cmp-badges';
    el.appendChild(box);
    items.forEach(it => {
      const sp = document.createElement('span');
      sp.className = 'cmp-badge';
      sp.style.background = it.b.color;
      sp.style.color = contrast(it.b.color);
      sp.style.top = it.p + 'px';
      sp.innerHTML = '<b>' + D.esc(dispSym(it.b.sym)) + '</b>' + D.fmtPct(it.last);
      box.appendChild(sp);
    });
  }

  function crosshair(on, time) {
    const strip = $('cmpXh');
    if (!strip) return;
    if (!on || time == null || !timeMap.size) { strip.hidden = true; strip.innerHTML = ''; return; }
    const key = tk(time);
    const parts = [];
    timeMap.forEach((m, sym) => {
      const v = C.valueAt(m, key);
      if (v == null) return;
      parts.push('<span class="v" style="--c:' + D.esc(m.row.color || '#8b97a8') + '"><i></i>' + D.esc(dispSym(sym)) + ' ' + D.fmtPct(v) + '</span>');
    });
    if (!parts.length) { strip.hidden = true; strip.innerHTML = ''; return; }
    const intradayView = [...timeMap.values()].some(m => m.intraday) || st.range === '1D';
    const d = new Date(key * 1000), opts = { day: 'numeric', month: 'short' };
    if (intradayView) { opts.hour = '2-digit'; opts.minute = '2-digit'; opts.hour12 = false; }
    const label = d.toLocaleDateString(D.I18n.language === 'en' ? 'en-US' : 'he-IL', opts);
    strip.hidden = false;
    strip.innerHTML = '<span class="d">' + D.esc(label) + '</span>' + parts.join('');
  }

  async function buildChart() {
    const token = ++seq;
    building = token;                            // a removal while a build runs must not edit the chart it will replace
    try { await buildChartInner(token); } finally { if (building === token) building = 0; }
  }
  async function buildChartInner(token) {
    const el = $('cmpChart');
    if (!el) return;
    killChart();
    const vis = C.visible(st), all = st.items.slice();
    const empty = $('cmpEmpty');
    if (empty) {
      empty.hidden = !!vis.length;
      if (!vis.length) {
        empty.innerHTML = st.items.length
          ? '<b>' + D.esc(T('cmp-36', 'כל הניירות מוסתרים')) + '</b><span>' + D.esc(T('cmp-37', 'אפשר להציג אותם מחדש בכפתור ההצגה.')) + '</span>'
          : '<b>' + D.esc(T('cmp-21', 'עדיין לא נבחרו ניירות')) + '</b><span>' + D.esc(T('cmp-22', 'הוסיפו ניירות כדי להשוות את השינוי באחוזים על פני אותו טווח.')) + '</span>';
      }
    }
    el.hidden = !vis.length;
    const xh = $('cmpXh'); if (xh) xh.hidden = true;
    if (!all.length) return;
    loading = new Set(all.map(it => it.sym));
    const rows = await loadRows(all);          // every row loads, hidden or not: the sort needs its return
    if (!rows || token !== seq) return;
    const bySym = new Map();
    all.forEach((it, i) => { bySym.set(C.keyOf(it.sym), rows[i] || null); retMap[it.sym] = rows[i] && rows[i].calc ? rows[i].calc.pct : null; loading.delete(it.sym); });
    if (!vis.length) { renderList(); renderHead(); return; }
    el.classList.add('cmp-has');
    chart = D.makeChart(el, true, false);
    const auto = el.querySelector(':scope > .ct-expand');
    if (auto) auto.remove();                      // the expand control lives in the card header
    if (chart.subscribeCrosshairMove) {
      crossHandler = chart.subscribeCrosshairMove(p => { if (p) crosshair(true, p.time); else crosshair(false); });
    }
    try { chart.timeScale().subscribeVisibleLogicalRangeChange(redrawOverlays); } catch (e) { }
    if (window.ResizeObserver) { try { overlayRO = new ResizeObserver(redrawOverlays); overlayRO.observe(el); } catch (e) { } }
    const built = [];
    noLine = new Set();
    const anyIntraday = rows.some(r => r && r.intraday);
    vis.forEach(it => { const b = addLine(it, bySym.get(C.keyOf(it.sym)), anyIntraday && st.range !== '1D'); if (b) built.push(b); });
    try { chart.timeScale().applyOptions({ timeVisible: anyIntraday || st.range === '1D' }); } catch (e) { }
    try { chart.timeScale().fitContent(); } catch (e) { }
    lastBuilt = built;
    drawOverlays(el, built);
    renderList();
    renderHead();
  }

  /* one line for one row: the points come from the row's memo, so a toggle never recomputes a series */
  function addLine(it, r, force) {
    const norm = rowPoints(r, force);
    if (!norm.length) { if (r && r.calc && r.calc.pct != null && !(r.pts && r.pts.length)) noLine.add(C.keyOf(it.sym)); return null; }
    const color = it.color || C.colorFor(st.items, it.sym);
    const s = chart.addLineSeries({ color, lineWidth: 2, priceLineVisible: false, lastValueVisible: false });
    s.__ctName = dispSym(it.sym);
    s.setData(norm);
    timeMap.set(it.sym, { times: norm.map(p => tk(p.time)), vals: norm.map(p => p.value), intraday: !!(r && (r.intraday || force)), row: Object.assign({}, it, { color }) });
    return { sym: it.sym, color, series: s, pct: r && r.calc ? r.calc.pct : null };
  }

  /* take one line off the chart it is already on; the chart, the zoom and the other lines stay */
  function removeLine(sym) {
    const k = C.keyOf(sym);
    const i = lastBuilt.findIndex(b => C.keyOf(b.sym) === k);
    if (i < 0) return false;
    const b = lastBuilt[i];
    try { if (chart) chart.removeSeries(b.series); } catch (e) { }
    lastBuilt.splice(i, 1);
    timeMap.delete(b.sym);
    noLine.delete(k);
    /* the crosshair, the pan and the measurement all hang off one series handle (X.S in xhAttach): when the
       line that owned it is the one that left, hand it to a line that is still drawn, or touch goes dead */
    const X = $('cmpChart') && $('cmpChart').__xh;
    if (X && !X.S && lastBuilt.length) { try { X.S = lastBuilt[0].series; } catch (e) { } }
    return true;
  }

  /* any intraday row in the list puts every line on the time axis */
  const anyIntradayView = () => st.items.some(it => { const rc = rowCache.get(rowKey(it.sym)); return !!(rc && rc.intraday); });

  /* visibility changed: add or remove only the lines that changed, on the chart that is already there.
     The period and the list are untouched, so nothing is fetched and the zoom is left where the user put it. */
  async function syncLines() {
    const el = $('cmpChart');
    if (!el) return;
    const vis = C.visible(st);
    /* an empty chart and a chart with lines are two different screens: that change is a real build */
    if (!vis.length || !chart || !el.classList.contains('cmp-has')) { buildChart(); return; }
    const visKeys = new Set(vis.map(it => C.keyOf(it.sym)));
    const builtKeys = new Set(lastBuilt.map(b => C.keyOf(b.sym)));
    const add = vis.filter(it => !builtKeys.has(C.keyOf(it.sym)));
    const drop = lastBuilt.filter(b => !visKeys.has(C.keyOf(b.sym)));
    if (!add.length && !drop.length) return;
    if (add.length) {
      const missing = add.filter(it => !rowCache.has(rowKey(it.sym)));
      if (missing.length) { const rows = await loadRows(missing); if (!rows) return; }
    }
    const force = anyIntradayView();
    drop.forEach(b => removeLine(b.sym));
    add.forEach(it => { const b = addLine(it, rowCache.get(rowKey(it.sym)) || null, force); if (b) lastBuilt.push(b); paintRow(it.sym); });
    if (el.isConnected) drawOverlays(el, lastBuilt);
  }

  /* a tap on a row: that row repaints where it stands and the chart gains or loses one line, at once */
  function toggleRow(sym) {
    st = C.normState(Object.assign({}, C.toggle(st, sym), { dirty: true }));
    save();
    paintRow(sym); renderHead();
    syncLines();
  }

  /* a removed row leaves the list; the chart keeps its zoom and only loses that line */
  function removeRow(sym) {
    const wasIntraday = anyIntradayView();
    st = C.normState(Object.assign({}, C.remove(st, sym), { dirty: true }));
    save();
    /* the time axis itself changed, nothing is left to draw, or there is no finished chart to edit because a
       build is still running (it holds the old list and would draw the removed row): rebuild from this list */
    if (building || !chart || anyIntradayView() !== wasIntraday || !C.visible(st).length) { renderAll(); return; }
    removeLine(sym);
    renderList(); renderHead();
    const el = $('cmpChart');
    if (el && chart) drawOverlays(el, lastBuilt);
  }

  /* the row's own hidden state, painted where it stands: a tap never re-renders the list into a loading state */
  function paintRow(sym) {
    const listEl = $('cmpList');
    if (!listEl) return;
    const k = C.keyOf(sym), off = C.isHidden(st, sym);
    const label = off ? T('cmp-27', 'הצגה בגרף') : T('cmp-28', 'הסתרה מהגרף');
    [...listEl.querySelectorAll('.cmp-row')].forEach(row => {
      if (C.keyOf(row.dataset.sym) !== k) return;
      row.classList.toggle('off', off);
      row.classList.toggle('has-note', noLine.has(k));
      const btn = row.querySelector('[data-cmp-toggle]');
      if (btn) {
        btn.innerHTML = off ? EYE_OFF : EYE;
        btn.setAttribute('aria-pressed', off ? 'false' : 'true');
        btn.setAttribute('aria-label', label);
        btn.title = label;
      }
      const rn = row.querySelector('.cmp-rn');
      let note = rn && rn.querySelector('.cmp-note');
      if (noLine.has(k)) {
        if (rn && !note) { note = document.createElement('em'); note.className = 'cmp-note'; note.textContent = T('cmp-63', 'אין גרף לטווח'); rn.appendChild(note); }
      } else if (note) note.remove();
    });
  }
  function paintRows() { st.items.forEach(it => paintRow(it.sym)); }

  /* a tick refreshes quotes only: bars come from instCache while fresh and the series are patched in place,
     so zoom, pan and the crosshair survive */
  let refreshBusy = false, loadBusy = false;
  const chartExpanded = () => (D.ChartTools && D.ChartTools.isOpen && D.ChartTools.isOpen()) || !!document.querySelector('.chart-expanded, .ct-expanded, #chartExpanded');

  async function refreshQuotes() {
    if (refreshBusy || loadBusy || document.hidden || !st.items.length) return;
    if (chartExpanded()) return;
    refreshBusy = true;
    try {
      const pairs = st.items.map(it => ({ it, inst: rowInst(it) })).filter(x => x.inst);
      if (!pairs.length) return;
      await D.instQuotes(pairs.map(x => x.inst));
      for (const { it, inst } of pairs) {
        const rc = rowCache.get(rowKey(it.sym));
        if (!rc) continue;
        let raw = rc.pts;
        try { raw = await D.instBars(inst, st.range, rc.iv) || rc.pts; } catch (e) { raw = rc.pts; }   // INST_TTL decides
        const pts = D.withLive(inst, st.range, raw) || raw;
        rc.pts = pts;
        rc.calc = D.instReturnCalc(inst, st.range, pts);
        rc.memo = null;                          // this row's data changed: its points are computed again on the next build
        retMap[it.sym] = rc.calc.pct;
      }
      lastBuilt.forEach(b => {
        const rc = rowCache.get(rowKey(b.sym));
        if (!rc || rc.calc.pct == null) return;
        b.pct = rc.calc.pct;
        const d = b.series.data();
        if (!d.length) return;
        try { b.series.update({ time: d[d.length - 1].time, value: Math.round(rc.calc.pct * 100) / 100 }); } catch (e) { }
      });
      const el = $('cmpChart');
      if (el && lastBuilt.length) drawOverlays(el, lastBuilt);
      renderList(); renderHead();
    } catch (e) { } finally { refreshBusy = false; }
  }

  function startRefresh() {
    stopRefresh();
    refreshTimer = setInterval(refreshQuotes, 60000);
  }
  function stopRefresh() { if (refreshTimer) clearInterval(refreshTimer); refreshTimer = 0; }

  /* ---------------- lists: open, save, rename, update, delete ---------------- */
  const safePositions = () => { try { return D.positions() || []; } catch (e) { return []; } };

  function fromPositions(positions) {
    return (positions || []).map(p => ({ sym: p.sym, name: (p.asset && p.asset.name) || p.name || '', type: (p.asset && p.asset.type) || 'stock' }));
  }
  function fromWatchlist(list) { return ((list && list.items) || []).map(i => ({ sym: i.sym, name: i.name || '', type: i.type || 'stock' })); }

  /* replace what is on screen with a whole list; unsaved work is parked as the single draft row */
  function openList(kind, id) {
    let items = [], hidden = [], range = st.range;
    if (kind === 'portfolio') items = fromPositions(safePositions());
    else if (kind === 'wl') {
      const w = (D.watchlists() || []).find(l => String(l.id) === String(id));
      if (!w) return;
      items = fromWatchlist(w);
    } else if (kind === 'saved') {
      const l = C.listById(lists, id);
      if (!l) return;
      items = l.items.slice();
    } else if (kind === 'draft') {
      const d = st.draft;
      if (!d) return;
      items = d.items.slice(); hidden = d.hidden.slice(); range = d.range;
    }
    const all = C.dedupe(items);
    if (all.length > C.MAX_ITEMS) D.toast(T('cmp-61', 'נטענו רק 24 הניירות הראשונים') + ' (' + all.length + ')');
    closeNameField();                                  // a half-typed name never follows the user to another list
    st = C.switchState(st, { kind, id, items: all, hidden, range, at: Date.now() });
    save(); closeMenu(); renderAll();
  }

  /* the name is asked for in a small field on the screen, never in a browser prompt */
  function nameFieldOpen() { const bar = $('cmpNameBar'); return !!(bar && !bar.hidden); }
  function openNameField() {
    if (!st.items.length) { D.toast(T('cmp-51', 'אין ניירות לשמירה')); return; }
    const foot = $('cmpFoot');
    const bar = $('cmpNameBar');
    const inp = $('cmpNameIn');
    if (!foot || !bar || !inp) return;
    const cur = st.list.kind === 'saved' ? C.listById(lists, st.list.id) : null;
    inp.value = cur ? cur.name : (st.list.kind === 'new' ? '' : currentLabel());
    foot.hidden = true; bar.hidden = false;
    try { inp.focus(); inp.select(); } catch (e) { }
  }
  function closeNameField() {
    const foot = $('cmpFoot'), bar = $('cmpNameBar');
    if (bar) bar.hidden = true;
    if (foot) foot.hidden = false;
  }
  function commitNameField() {
    const inp = $('cmpNameIn');
    if (!inp) return;
    if (!st.items.length) { closeNameField(); D.toast(T('cmp-51', 'אין ניירות לשמירה')); return; }
    const name = String(inp.value || '').trim().slice(0, 40);
    if (!name) { try { inp.focus(); } catch (e) { } return; }
    const cur = st.list.kind === 'saved' ? C.listById(lists, st.list.id) : null;
    const hit = lists.find(l => l.name.toLowerCase() === name.toLowerCase());
    if (hit && !(cur && hit.id === cur.id) && !confirm(T('cmp-53', 'קיימת השוואה בשם הזה. להחליף אותה?'))) return;
    const res = C.saveCurrentList(lists, { name, items: st.items, at: Date.now() });
    lists = res.lists; saveLists();
    st = C.afterSave(st, { id: res.id, name });
    save(); closeMenu(); closeNameField(); renderAll();
    D.toast(T('cmp-54', 'ההשוואה נשמרה'));
  }
  function saveCurrent() { openNameField(); }

  function renameSaved(id) {
    const l = C.listById(lists, id);
    if (!l) return;
    const raw = prompt(T('cmp-55', 'שם חדש:'), l.name);
    if (raw == null) return;
    const name = String(raw).trim().slice(0, 40);
    if (!name || name === l.name) return;
    if (C.nameTaken(lists, name, id) && !confirm(T('cmp-62', 'קיימת השוואה בשם הזה. להחליף אותה?'))) return;
    lists = C.renameList(lists, id, name); saveLists();
    if (st.list.kind === 'saved' && st.list.id === id) st = C.normState(Object.assign({}, st, { list: { kind: 'saved', id, name } }));
    save(); closeActions(); buildMenu(); renderHead();
    D.toast(T('cmp-58', 'השם עודכן'));
  }

  function updateSaved(id) {
    const l = C.listById(lists, id);
    if (!l) return;
    if (!st.items.length) { D.toast(T('cmp-51', 'אין ניירות לשמירה')); return; }
    lists = C.updateList(lists, id, st.items); saveLists();
    if (st.list.kind === 'saved' && st.list.id === id) st = C.normState(Object.assign({}, st, { dirty: false }));
    save(); closeActions(); buildMenu(); renderHead();
    D.toast(T('cmp-56', 'הרשימה עודכנה'));
  }

  /* opt.keepMenu: the trash icon in the selector keeps the menu open, the bottom Delete closes it */
  function deleteSaved(id, opt) {
    const o = opt || {};
    const l = C.listById(lists, id);
    if (!l) return false;
    if (!confirm(T('cmp-57', 'למחוק את ההשוואה?') + ' ' + l.name)) return false;
    lists = C.deleteList(lists, id); saveLists();
    closeNameField();
    /* the comparison on screen was the one deleted: the screen goes back to an empty new comparison */
    if (st.list.kind === 'saved' && st.list.id === id) st = C.blankNew(st);
    save();
    if (o.keepMenu) { closeActions(); buildMenu(); renderHead(); } else { closeMenu(); }
    renderAll();
    D.toast(T('cmp-59', 'ההשוואה נמחקה'));
    return true;
  }

  /* ---------------- edits ---------------- */
  function addItems(list) {
    const add = C.dedupe(list).filter(i => i.sym);
    if (!add.length) return 0;
    const before = st.items.length;
    const items = st.items.slice();
    add.forEach(it => {
      if (items.some(x => C.keyOf(x.sym) === C.keyOf(it.sym))) return;
      items.push({ sym: it.sym, name: it.name || '', type: it.type || 'stock', color: C.colorFor(items, it.sym) });
    });
    if (items.length === before) return 0;
    st = C.normState(Object.assign({}, st, { items: items.slice(0, C.MAX_ITEMS), dirty: true }));
    save(); renderAll();
    return st.items.length - before;
  }
  function addOne(sym, name, type) {
    if (st.items.some(i => C.keyOf(i.sym) === C.keyOf(sym))) { D.toast(T('cmp-35', 'הנייר כבר בגרף')); return false; }
    if (st.items.length >= C.MAX_ITEMS) { D.toast(T('cmp-60', 'הגעתם למספר הניירות המרבי')); return false; }
    return addItems([{ sym, name, type }]) > 0;
  }
  function setState(patch) { st = C.normState(Object.assign({}, st, patch)); save(); renderAll(); }

  /* ---------------- picker ---------------- */
  const CATS = [
    ['all', 'cmp-13', 'הכול'], ['stock', 'cmp-14', 'מניות'], ['etf', 'cmp-15', 'תעודות סל'],
    ['index', 'cmp-16', 'מדדים'], ['bond', 'cmp-17', 'אג״ח ותשואות'], ['commodity', 'cmp-18', 'סחורות'],
    ['fx', 'cmp-19', 'מט״ח'], ['crypto', 'cmp-20', 'קריפטו']
  ];

  function catalogFor(cat) {
    const mk = D.catalogs.market || [];
    const pick = (g, type) => mk.filter(x => x.g === g).map(x => ({ sym: x.s, name: x.n, type }));
    const com = (D.catalogs.com || []).map(x => ({ sym: x.s, name: x.n, type: 'future' }));
    const fx = (D.catalogs.fx || []).filter(f => f && f.code).map(f => ({ sym: f.code, name: f.n || f.code, type: 'fx' }));
    if (cat === 'index') return pick('מדדים', 'index');
    if (cat === 'bond') return pick('תשואות', 'bond');
    if (cat === 'commodity') return com;
    if (cat === 'fx') return fx;
    if (cat === 'crypto') return pick('קריפטו', 'crypto');
    if (cat === 'stock' || cat === 'etf') return [];
    return pick('מדדים', 'index').concat(pick('תשואות', 'bond'), com, fx, pick('קריפטו', 'crypto'));
  }

  function renderPicker(rows) {
    const box = $('cmpPick');
    if (!box) return;
    const list = rows || [];
    box.innerHTML = list.length ? list.map(r => {
      const on = st.items.some(i => C.keyOf(i.sym) === C.keyOf(r.sym));
      return '<button type="button" class="cmp-res" data-cmp-add="' + D.esc(r.sym) + '" data-name="' + D.esc(r.name || '') +
        '" data-type="' + D.esc(r.type || 'stock') + '">' + logoMarkup({ sym: r.sym }) +
        '<span class="nm"><b>' + D.esc(dispSym(r.sym)) + '</b><small>' + D.esc(N(r.name || '')) + '</small></span>' +
        '<span class="plus' + (on ? ' on' : '') + '">' + (on ? '&#10003;' : '+') + '</span></button>';
    }).join('') : '<div class="cmp-none">' + D.esc(pickerState.q ? T('cmp-30', 'אין תוצאות') : T('cmp-29', 'הקלידו סימול או שם')) + '</div>';
  }

  let searchSeq = 0;
  async function pickerSearch() {
    const q = pickerState.q.trim();
    if (!q) { renderPicker(catalogFor(pickerState.cat)); return; }
    const seq = ++searchSeq;
    let rows = [];
    try { rows = await D.searchSymbols(q); } catch (e) { rows = []; }
    if (seq !== searchSeq) return;
    const want = { stock: ['stock'], etf: ['etf', 'fund'], index: ['index'], bond: ['bond'], commodity: ['future', 'commodity'], fx: ['fx'], crypto: ['crypto'] }[pickerState.cat] || null;
    if (want) rows = rows.filter(r => want.includes(String(r.type || 'stock')));
    renderPicker(rows.slice(0, 16).map(r => ({ sym: r.sym, name: r.name || '', type: r.type || 'stock' })));
  }

  function openPicker() {
    pickerState.open = true;
    const p = $('cmpPickWrap');
    if (p) { p.hidden = false; p.scrollIntoView({ block: 'nearest' }); }
    const inp = $('cmpPickQ');
    if (inp) { inp.value = pickerState.q; setTimeout(() => inp.focus(), 30); }
    renderPicker(catalogFor(pickerState.cat));
    if (pickerState.q) pickerSearch();
  }
  function closePicker() {
    pickerState.open = false;
    const p = $('cmpPickWrap');
    if (p) p.hidden = true;
  }

  /* ---------------- wiring ---------------- */
  function renderAll() { renderHead(); renderList(); buildChart(); }

  function open() {
    st = load(); lists = loadLists();
    renderHead(); renderList(); buildChart();
    startRefresh();
  }
  function close() { stopRefresh(); closeMenu(); closePicker(); closeNameField(); killChart(); }

  function exportState() {
    return {
      v: 1,
      lists: lists.map(l => ({ id: l.id, name: l.name, items: l.items, at: l.at })),
      screen: { items: st.items, hidden: st.hidden, range: st.range, list: st.list, dirty: st.dirty, draft: st.draft }
    };
  }
  function importState(j) {
    if (!j || typeof j !== 'object') return false;
    if (Array.isArray(j.lists)) { lists = C.normLists(j); saveLists(); }
    if (j.screen) { st = C.normState(j.screen); save(); }
    if (D) { labels(); renderHead(); renderList(); }
    return true;
  }

  function mount(deps) {
    D = deps;
    st = load(); lists = loadLists();

    const rangeEl = $('cmpRange');
    if (rangeEl) {
      rangeEl.innerHTML = C.RANGES.map(r => '<button type="button" data-cmp-range="' + r + '"' + (r === st.range ? ' class="on"' : '') + '>' + r + '</button>').join('');
      rangeEl.addEventListener('click', e => {
        const b = e.target.closest('[data-cmp-range]');
        if (!b || b.dataset.cmpRange === st.range) return;
        st = C.normState(Object.assign({}, st, { range: b.dataset.cmpRange }));
        clearRows();                                      // a new period is a new series
        [...rangeEl.querySelectorAll('button')].forEach(x => x.classList.toggle('on', x === b));
        save(); renderAll();
      });
    }

    const sel = $('cmpSel');
    if (sel) sel.addEventListener('click', e => {
      e.stopPropagation();
      const menu = $('cmpSelMenu');
      if (!menu) return;
      if (menu.hidden) { closeActions(); buildMenu(); sel.setAttribute('aria-expanded', 'true'); }
      else closeMenu();
    });
    const menu = $('cmpSelMenu');
    if (menu) menu.addEventListener('click', e => {
      const del = e.target.closest('[data-cmp-del]');
      if (del) { e.stopPropagation(); deleteSaved(del.dataset.cmpDel, { keepMenu: true }); return; }
      const go = e.target.closest('[data-cmp-open]');
      if (go) openList(go.dataset.cmpOpen, go.dataset.id || '');
    });
    const acts = $('cmpActs');
    if (acts) acts.addEventListener('click', e => {
      const b = e.target.closest('[data-cmp-act]');
      if (!b || !actionFor) return;
      const id = actionFor;
      if (b.dataset.cmpAct === 'rename') renameSaved(id);
      else if (b.dataset.cmpAct === 'update') updateSaved(id);
      else if (b.dataset.cmpAct === 'delete') deleteSaved(id);
    });
    document.addEventListener('click', e => {
      if (e.target.closest('#cmpSel') || e.target.closest('#cmpSelMenu') || e.target.closest('#cmpActs')) return;
      closeMenu();
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

    ['cmpAdd', 'cmpAdd2'].forEach(id => {
      const b = $(id);
      if (b) b.addEventListener('click', () => { pickerState.open ? closePicker() : openPicker(); });
    });
    const pickClose = $('cmpPickClose');
    if (pickClose) pickClose.addEventListener('click', closePicker);
    const cats = $('cmpCats');
    if (cats) {
      cats.innerHTML = CATS.map(([k, id, he]) => '<button type="button" class="' + (k === 'all' ? 'on' : '') + '" data-cmp-cat="' + k + '">' + D.esc(T(id, he)) + '</button>').join('');
      cats.addEventListener('click', e => {
        const b = e.target.closest('[data-cmp-cat]');
        if (!b) return;
        pickerState.cat = b.dataset.cmpCat;
        [...cats.querySelectorAll('button')].forEach(x => x.classList.toggle('on', x === b));
        pickerSearch();
      });
    }
    const q = $('cmpPickQ');
    if (q) {
      let timer = null;
      q.addEventListener('input', () => {
        pickerState.q = q.value;
        clearTimeout(timer);
        timer = setTimeout(pickerSearch, 260);
      });
    }
    const pick = $('cmpPick');
    if (pick) pick.addEventListener('click', e => {
      const b = e.target.closest('[data-cmp-add]');
      if (!b) return;
      const sym = b.dataset.cmpAdd;
      if (st.items.some(i => C.keyOf(i.sym) === C.keyOf(sym))) {      // a checkmark means "on the chart": tap takes it off
        st = C.normState(Object.assign({}, C.remove(st, sym), { dirty: true }));
        save(); renderAll();
      } else if (!addOne(sym, b.dataset.name, b.dataset.type)) return;
      pickerSearch();
    });
    const list = $('cmpList');
    if (list) list.addEventListener('click', e => {
      const rm = e.target.closest('[data-cmp-remove]');
      if (rm) { removeRow(rm.dataset.cmpRemove); return; }
      const tg = e.target.closest('[data-cmp-toggle]');
      const row = e.target.closest('.cmp-row');
      if (tg || row) toggleRow((tg || row).dataset.cmpToggle || row.dataset.sym);
    });
    const ha = $('cmpHideAll');
    if (ha) ha.addEventListener('click', () => {
      const vis = C.visible(st).length;
      st = C.normState(Object.assign({}, vis ? C.hideAll(st) : C.showAll(st), { dirty: true }));
      save();
      paintRows(); renderHead();
      syncLines();
    });
    const save2 = $('cmpSave2');
    if (save2) save2.addEventListener('click', () => { nameFieldOpen() ? closeNameField() : openNameField(); });
    const nameOk = $('cmpNameOk');
    if (nameOk) nameOk.addEventListener('click', commitNameField);
    const nameX = $('cmpNameX');
    if (nameX) nameX.addEventListener('click', closeNameField);
    const nameIn = $('cmpNameIn');
    if (nameIn) {
      nameIn.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); commitNameField(); }
        else if (e.key === 'Escape') { e.preventDefault(); closeNameField(); }
      });
    }
    /* Delete: the open saved comparison goes (after a confirmation); an unsaved list is just cleared */
    /* Delete: the open saved comparison goes after a confirmation; anything else is emptied back to a new comparison */
    const clr = $('cmpClear');
    if (clr) clr.addEventListener('click', () => {
      closeNameField();
      if (st.list.kind === 'saved' && C.listById(lists, st.list.id)) { deleteSaved(st.list.id); return; }
      st = C.blankNew(st);
      save(); renderAll(); closePicker();
    });
    const exp = $('cmpExpand');
    if (exp) exp.addEventListener('click', () => {
      const el = $('cmpChart');
      if (!el || !el.__xh) return;
      try { D.ChartTools.expandChart(el); } catch (e) { }
    });

    if (D.I18n.bind) D.I18n.bind(() => {
      labels(); renderHead(); renderList();
      const menu = $('cmpSelMenu');
      if (menu && !menu.hidden) buildMenu();          // never opens the menu, only redraws it when it is already open
    });
    labels();
    renderHead();
    renderList();
  }

  g.CompareScreen = {
    mount, open, close, addItems, addOne, fromPositions, fromWatchlist,
    state: () => st,
    _chart: () => chart,
    _lines: () => lastBuilt.map(b => { const d = b.series.data(); return { sym: b.sym, first: d[0] || null, last: d[d.length - 1] || null, n: d.length }; }),
    /* seriesPoints for the unit checks: o.range / o.rangeStart / o.offset stand in for the screen state */
    _series: (row, opt) => seriesPoints(row, opt),
    _refresh: () => refreshQuotes(),
    /* open the instrument card for a row, for the side-by-side verification */
    _openCard: (row, range) => { try { D.openInstSheet(D.resolveInstrument(row), range || st.range); return true; } catch (e) { return String(e && e.message || e); } },
    /* diagnostics: what each row resolved to, its quote and how many bars it got */
    rows: () => st.items.map(it => {
      const inst = rowInst(it), rc = rowCache.get(rowKey(it.sym));
      const q = inst ? D.iq(inst) : null;
      return {
        sym: it.sym, range: st.range,
        resolved: inst ? (inst.sym || inst.k || inst.q || '') : null,
        quote: q ? q.price : null,
        bars: rc && rc.pts ? rc.pts.length : 0,
        intraday: !!(rc && rc.intraday),
        base: rc && rc.calc ? rc.calc.base : null,
        end: rc && rc.calc ? rc.calc.end : null,
        pct: rc && rc.calc ? rc.calc.pct : null
      };
    }),
    lists: () => lists,
    setState: s2 => { st = C.normState(s2); },
    openList, saveCurrent, renameSaved, updateSaved, deleteSaved,
    exportState, importState,
    _render: renderAll
  };
})(window);
