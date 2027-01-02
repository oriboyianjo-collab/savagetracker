/* The Gap — valuation-gap reviews.
   Content is written outside the app (public repo oriboyianjo-collab/savagetracker-ideas) and this screen
   only displays it: index.json carries every published figure as written, and the review body is Markdown in
   reviews/<id>.<lang>.md. Nothing here recomputes a figure that index.json already carries — the only derived
   values are the live marker on the gap bar and the change since publication, both from the app's own quotes.
   No buy/sell actions, no portfolio link, no alerts.
   Pure helpers live on window.GapCore (used by tests); the screen is mounted by index.html through
   GapScreen.mount(deps) so it can use the app's quotes, logos and translations. */
(function (g) {
  'use strict';

  const DEFAULT_BASE = 'https://oriboyianjo-collab.github.io/savagetracker-ideas/';
  const CONFIDENCE = ['low', 'medium', 'medium-high', 'high'];
  const CONF_DOTS = { low: 1, medium: 2, 'medium-high': 3, high: 4 };
  /* v518: the sort menu. Rating order is the index.json confidence enum, high first; an unknown value sorts last. */
  const SORT_RANK = { high: 4, 'medium-high': 3, medium: 2, low: 1 };
  const SORTS = ['new', 'gap', 'rating'];
  const SORT_STORE = 'portfolioTracker.gapSort.v1';
  const rankOf = c => SORT_RANK[String(c || '').trim().toLowerCase()] || 0;
  const STATUS = ['active', 'invalidated', 'closed'];
  /* v521: not_disclosed is the value every review carries now; the per-stock wording is gone. */
  const HOLDINGS = ['held', 'not_held', 'unverified', 'not_disclosed'];
  /* One identical, generic disclosure for every review: the Hebrew UI shows the Hebrew sentence, the English
     UI shows the English one, and the PDF (English-only) always shows the English one. */
  const DISCLOSURE = 'Auto-generated research, for information only. The author and the publisher may hold positions in securities discussed and may trade them at any time. This is not investment advice and not a recommendation regarding any security.';
  const DISCLOSURE_HE = 'מחקר אוטומטי, למידע בלבד. ייתכן שלכותב ולמפרסם יש פוזיציות בניירות הערך הנדונים, והם עשויים לסחור בהם בכל עת. אין לראות בכך ייעוץ השקעות או המלצה לגבי נייר ערך כלשהו.';
  const disclosureFor = l => (l === 'en' ? DISCLOSURE : DISCLOSURE_HE);
  const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
  const FILE_RE = /^reviews\/[A-Za-z0-9._-]{1,80}\.md$/;
  const MAX_KEY_NUMBERS = 6;
  const CACHE_MS = 5 * 60e3;

  const isNum = v => typeof v === 'number' && isFinite(v);
  const str = v => (v == null ? '' : String(v)).trim();

  // ---------------------------------------------------------------- pure core
  /* one index.json object -> a display entry, or {error} so the caller can skip it */
  function cleanEntry(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return { error: 'not an object' };
    const id = str(o.id);
    if (!ID_RE.test(id)) return { error: 'id' };
    const ticker = str(o.ticker).toUpperCase();
    if (!/^[A-Z0-9.\-]{1,12}$/.test(ticker)) return { error: 'ticker' };
    const price = o.price_at_publication, fair = o.fair_value;
    if (!(isNum(price) && price > 0)) return { error: 'price_at_publication' };
    if (!(isNum(fair) && fair > 0)) return { error: 'fair_value' };
    if (!isNum(o.gap_pct)) return { error: 'gap_pct' };
    if (CONFIDENCE.indexOf(str(o.confidence)) < 0) return { error: 'confidence' };
    if (STATUS.indexOf(str(o.status)) < 0) return { error: 'status' };
    /* an unknown or missing holdings value must never hide a review: it reads as not_disclosed */
    const holdRaw = str(o.holdings_disclosure);
    const holdings_disclosure = HOLDINGS.indexOf(holdRaw) >= 0 ? holdRaw : 'not_disclosed';
    const ts = Date.parse(str(o.published_at));
    if (!isFinite(ts)) return { error: 'published_at' };
    /* v523: optional fields. A bad optional value is dropped, never a reason to hide the review. */
    const optNum = v => (isNum(v) && v > 0 ? v : null);
    let fairLow = optNum(o.fair_value_low), fairHigh = optNum(o.fair_value_high);
    if (!(fairLow && fairHigh) || !(fairLow < fairHigh)) { fairLow = null; fairHigh = null; }
    const optText = (v, max) => { const t = str(v); return t ? t.slice(0, max || 240) : ''; };
    const catDate = str(o.catalyst_date);
    const catalystDate = catDate && isFinite(Date.parse(catDate)) ? catDate : '';
    const files = o.files && typeof o.files === 'object' ? { en: str(o.files.en) } : { en: '' };
    if (files.en && !FILE_RE.test(files.en)) return { error: 'files.en' };
    if (!files.en) return { error: 'files' };
    const key_numbers = (Array.isArray(o.key_numbers) ? o.key_numbers : [])
      .filter(k => k && typeof k === 'object' && str(k.value) && str(k.label))
      .slice(0, MAX_KEY_NUMBERS)
      .map(k => ({ label: str(k.label), value: str(k.value) }));
    return {
      entry: {
        id, ticker,
        name: str(o.name) || ticker,
        exchange: str(o.exchange),
        currency: str(o.currency).toUpperCase(),
        ts,
        published_at: str(o.published_at),
        price, fair,
        method: str(o.method),
        gap_pct: o.gap_pct,
        confidence: str(o.confidence),
        horizon: str(o.horizon),
        status: str(o.status),
        status_note: str(o.status_note),
        status_date: str(o.status_date),
        key_numbers,
        holdings_disclosure,
        fair_low: fairLow, fair_high: fairHigh,
        thesis: optText(o.thesis, 240),
        catalyst: optText(o.catalyst, 120),
        catalyst_date: catalystDate,
        files
      }
    };
  }

  /* the whole file: valid entries in file order, invalid ones reported for the console */
  function parseIndex(raw) {
    const list = Array.isArray(raw) ? raw : [];
    const entries = [], skipped = [];
    list.forEach((o, i) => {
      const r = cleanEntry(o);
      if (r.error) skipped.push({ index: i, id: str(o && o.id), reason: r.error });
      else entries.push(r.entry);
    });
    return { entries, skipped, bad: Array.isArray(raw) ? null : 'not an array' };
  }

  /* gap bar + change since publication. gap_pct itself is published, never recomputed here. */
  function barState(e, live) {
    const price = +e.price, fair = +e.fair;
    const out = { live: null, changePct: null, closedPct: null, markerPct: null };
    if (!(isNum(live) && live > 0)) return out;
    out.live = live;
    out.changePct = (live / price - 1) * 100;
    if (fair !== price) {
      const raw = ((live - price) / (fair - price)) * 100;
      out.closedPct = Math.max(0, Math.min(100, raw));
      out.markerPct = out.closedPct;
    }
    return out;
  }

  /* the number a list card leads with: the published gap while the review is active, the change since
     publication once it is invalidated or closed (the original gap then moves to small grey text) */
  function headline(e, live) {
    if (e.status === 'active') return { kind: 'gap', value: e.gap_pct, label: 'gap' };
    const st = barState(e, live);
    return { kind: 'change', value: st.changePct, label: 'change' };
  }

  function filterEntries(list, filter) {
    if (filter === 'active' || filter === 'invalidated' || filter === 'closed') return list.filter(e => e.status === filter);
    return list.slice();
  }

  function sortEntries(list, sort) {
    const out = list.slice();
    if (sort === 'gap') out.sort((a, b) => (b.gap_pct - a.gap_pct) || (b.ts - a.ts));
    else if (sort === 'rating') out.sort((a, b) => (rankOf(b.confidence) - rankOf(a.confidence)) || (b.ts - a.ts) || (b.gap_pct - a.gap_pct));
    else out.sort((a, b) => (b.ts - a.ts) || (b.gap_pct - a.gap_pct));
    return out;
  }

  function counts(list) {
    const c = { total: list.length, active: 0, invalidated: 0, closed: 0 };
    list.forEach(e => { if (c[e.status] != null) c[e.status]++; });
    return c;
  }

  function confDots(confidence) {
    const n = CONF_DOTS[confidence] || 0;
    return [0, 1, 2, 3].map(i => (i < n ? 'f' : '')).join('');
  }

  // ---- markdown: every "## " heading is one collapsible section, order kept, "⚠" gets the amber style ----
  const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function inline(text) {
    let h = escapeHtml(text);
    h = h.replace(/\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g, (m, label, url) => link(url, label));
    h = h.replace(/(^|[\s(])(https:\/\/[^\s<)]+)/g, (m, pre, url) => {
      const tail = /[.,;:!?]+$/.exec(url);
      const clean = tail ? url.slice(0, -tail[0].length) : url;
      return pre + link(clean, clean) + (tail ? tail[0] : '');
    });
    return h;
  }
  /* url and label arrive already escaped from inline() */
  function link(url, label) {
    return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
  }
  function mdToSections(md) {
    const lines = String(md == null ? '' : md).replace(/\r\n?/g, '\n').split('\n');
    const intro = [], sections = [];
    let cur = null, buf = [];
    const flush = () => {
      if (!cur) { intro.push(...buf); buf = []; return; }
      cur.blocks = blocksOf(buf);
      sections.push(cur);
      buf = [];
    };
    for (const line of lines) {
      const m = /^##\s+(.*)$/.exec(line);
      if (m) {
        flush();
        const title = m[1].replace(/\s+#+\s*$/, '').trim();
        cur = { title, amber: /^\u26a0/.test(title), blocks: [] };
      } else buf.push(line);
    }
    flush();
    return { intro: blocksOf(intro), sections };
  }
  /* v523: a markdown table is a run of "| a | b |" lines whose second line is the |---| separator. */
  const isTableRow = l => /^\|.*\|$/.test(l.trim());
  const isTableSep = l => /^\|[\s:|-]+\|$/.test(l.trim()) && l.indexOf('-') >= 0;
  const tableCells = l => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  function blocksOf(lines) {
    const blocks = [];
    let para = [], list = [], quote = [];
    const pushPara = () => { if (para.length) { blocks.push({ t: 'p', html: inline(para.join(' ')) }); para = []; } };
    const pushList = () => { if (list.length) { blocks.push({ t: 'ul', items: list.map(inline) }); list = []; } };
    const pushQuote = () => { if (quote.length) { blocks.push({ t: 'quote', html: inline(quote.join(' ')) }); quote = []; } };
    const all = () => { pushPara(); pushList(); pushQuote(); };
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const line = raw.trim();
      if (!line) { all(); continue; }
      if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        all();
        const head = tableCells(line);
        const rows = [];
        i += 2;
        while (i < lines.length && isTableRow(lines[i])) { rows.push(tableCells(lines[i])); i++; }
        i--;
        blocks.push({ t: 'table', head: head.map(inline), rows: rows.map(r => r.map(inline)), numeric: head.map((_, ci) => rows.length > 0 && rows.every(r => isNumericCell(r[ci]))) });
        continue;
      }
      if (/^[-*]\s+/.test(line)) { pushPara(); pushQuote(); list.push(line.replace(/^[-*]\s+/, '')); continue; }
      if (/^>\s?/.test(line)) { pushPara(); pushList(); quote.push(line.replace(/^>\s?/, '')); continue; }
      pushList(); pushQuote(); para.push(line);
    }
    all();
    return blocks;
  }
  function sectionsHtml(doc, openFirst) {
    return doc.sections.map((s, i) => {
      const cls = 'gp-sec' + (s.amber ? ' amber' : '');
      const open = openFirst && i === 0 ? ' open' : '';
      const body = s.blocks.map(blockHtml).join('');
      return '<details class="' + cls + '"' + open + '><summary>' + escapeHtml(s.title) + '<span class="chev"></span></summary>' +
        '<div class="body">' + (body || '<p>&nbsp;</p>') + '</div></details>';
    }).join('');
  }
  /* a cell counts as a number when nothing in it is a letter: a sign, a currency, a percent, a range
     and a bracketed amount all pass, so "+2.0% ($28.50)" lands in the numeric column */
  const isNumericCell = v => {
    const t = String(v == null ? '' : v).trim();
    if (!t || t === '—' || t === '–' || t === '-') return true;
    return /\d/.test(t) && !/[^\d\s,.%+$€£₪()\-–—]/.test(t);
  };
  function tableHtml(b) {
    /* a numeric column is right-aligned in its header too, so each heading sits over its numbers.
       the class is gp-num, not num: the app has a global .num{display:inline-block} that would
       pull the cell out of the table layout and break the columns. */
    const cell = (tag, html, ci) => '<' + tag + (b.numeric && b.numeric[ci] ? ' class="gp-num"' : '') + '>' + html + '</' + tag + '>';
    return '<div class="gp-tblwrap"><table class="gp-tbl"><thead><tr>' +
      b.head.map((h, ci) => cell('th', h, ci)).join('') + '</tr></thead><tbody>' +
      b.rows.map(r => '<tr>' + b.head.map((_, ci) => cell('td', r[ci] == null ? '' : r[ci], ci)).join('') + '</tr>').join('') +
      '</tbody></table></div>';
  }
  function blockHtml(b) {
    if (b.t === 'table') return tableHtml(b);
    if (b.t === 'ul') return '<ul>' + b.items.map(i => '<li>' + i + '</li>').join('') + '</ul>';
    if (b.t === 'quote') return '<blockquote>' + b.html + '</blockquote>';
    return '<p>' + b.html + '</p>';
  }

  // ---------------------------------------------------------------- screen
  const S = {
    mounted: false, deps: null, root: null,
    data: null, loadedAt: 0, loading: null, error: '',
    filter: 'all', sort: 'new', sortOpen: false, view: 'list', openId: '',
    review: null, reviewAt: 0, reviewLoading: false, reviewError: ''
  };
  let seq = 0;

  const T = (id, he) => (S.deps && S.deps.I18n ? S.deps.I18n.p(id, he) : he);
  const tf = (id, he, vars) => Object.keys(vars || {}).reduce((out, k) => out.split('%' + k).join(vars[k]), T(id, he));
  const esc = s => (S.deps && S.deps.esc ? S.deps.esc(s) : escapeHtml(s));
  const lang = () => (S.deps && S.deps.I18n && S.deps.I18n.language === 'en' ? 'en' : 'he');
  const base = () => (g.GAP_IDEAS_BASE || DEFAULT_BASE);
  /* the app's back button walks its layer stack; tell it when a Gap sub-view opens or closes */
  const syncLayers = () => { try { if (S.deps && S.deps.syncLayers) S.deps.syncLayers(); } catch (_) {} };
  const tfHtml = (id, he, val) => T(id, he).split('%g').map(esc).join(val);
  const pctBdi = v => '<bdi dir="ltr">' + esc(pct1(v)) + '</bdi>';
  const num2 = v => (isNum(v) ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—');
  /* v523: optional fair-value range. The bar and the track record keep using fair_value (the midpoint);
     only the card ends and the review header show the range. */
  const SYM = { USD: '$', EUR: '€', GBP: '£', ILS: '₪' };
  const DASH = '\u2013';
  /* v525: a fair value is display-only rounded and never shows cents (Ori's rounding rule).
     Above 100 to whole dollars; below 100 to the nearest 0.50, with a trailing ".0" dropped.
     The bar and the track record still read the exact fair_value: this touches display only. */
  const fairNum = v => {
    if (!isNum(v)) return '—';
    const r = v > 100 ? Math.round(v) : Math.round(v * 2) / 2;
    return r === Math.round(r) ? String(Math.round(r)) : r.toFixed(1);
  };
  const money = (v, cur) => (SYM[cur] ? SYM[cur] : '') + fairNum(v);
  const hasRange = e => !!(e && e.fair_low && e.fair_high && e.fair_low < e.fair_high);
  const fairText = e => hasRange(e) ? money(e.fair_low, e.currency) + DASH + fairNum(e.fair_high) : fairNum(e.fair);
  const fairTextHtml = e => '<bdi dir="ltr">' + esc(fairText(e)) + '</bdi>';
  /* the gap at the two ends of the range, shown small next to the headline gap */
  const gapRangeHtml = e => {
    if (!hasRange(e) || !(e.price > 0)) return '';
    const lo = (e.fair_low / e.price - 1) * 100, hi = (e.fair_high / e.price - 1) * 100;
    return '<span class="gp-gapr"><bdi dir="ltr">(' + esc(pct1(lo)) + DASH + esc(pct1(hi)) + ')</bdi></span>';
  };
  const pct1 = v => (isNum(v) ? (v > 0 ? '+' : '') + v.toFixed(1) + '%' : '—');

  function fetchJSON(url) {
    if (S.deps && S.deps.fetchJSON) return S.deps.fetchJSON(url);
    return fetch(url, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }
  function fetchText(url) {
    return fetch(url, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); });
  }

  function load(force) {
    if (S.loading) return S.loading;
    if (!force && S.data && Date.now() - S.loadedAt < CACHE_MS) return Promise.resolve(S.data);
    S.error = '';
    if (!S.data) paint();
    S.loading = fetchJSON(base() + 'index.json').then(raw => {
      const parsed = parseIndex(raw);
      if (parsed.bad) throw new Error(parsed.bad);
      parsed.skipped.forEach(s => console.warn('The Gap: skipped index entry', s.index, s.id || '', s.error));
      S.data = parsed.entries;
      S.loadedAt = Date.now();
      S.loading = null;
      paint();
      return S.data;
    }).catch(err => {
      S.loading = null;
      S.error = (err && err.message) || 'error';
      console.warn('The Gap: index load failed', S.error);
      paint();
      return S.data || [];
    });
    return S.loading;
  }

  function quotes(list) {
    if (!S.deps || !S.deps.quotes || !list.length) return Promise.resolve();
    const syms = [...new Set(list.map(e => e.ticker))];
    return Promise.resolve(S.deps.quotes(syms)).catch(() => {});
  }
  const live = e => (S.deps && S.deps.live ? S.deps.live(e.ticker) : null);

  // ---- pieces ----
  function logo(e, cls) {
    const url = S.deps && S.deps.logoUrl ? S.deps.logoUrl(e.ticker) : null;
    const mono = escapeHtml(e.ticker.slice(0, 4));
    const inner = url
      ? '<img src="' + escapeHtml(url) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">'
      : '';
    return '<span class="gp-logo ' + (cls || '') + (url ? '' : ' mono') + '">' + inner + (url ? '' : '<b>' + mono + '</b>') + '</span>';
  }
  function badge(e) {
    const map = { active: ['b-active', T('gap-01', 'פעילה')], invalidated: ['b-inval', T('gap-02', 'הופרכה')], closed: ['b-closed', T('gap-03', 'נסגרה')] };
    const m = map[e.status] || map.closed;
    return '<span class="gp-badge ' + m[0] + '">' + esc(m[1]) + '</span>';
  }
  const CONF_ID = { low: 'gap-40', medium: 'gap-41', 'medium-high': 'gap-42', high: 'gap-43' };
  const CONF_HE = { low: 'ביטחון נמוך', medium: 'ביטחון בינוני', 'medium-high': 'ביטחון בינוני־גבוה', high: 'ביטחון גבוה' };
  const confLabel = c => (CONF_ID[c] ? T(CONF_ID[c], CONF_HE[c]) : T('gap-44', 'ביטחון'));
  const CONF_SHORT_ID = { low: 'gap-48', medium: 'gap-49', 'medium-high': 'gap-50', high: 'gap-51' };
  const CONF_SHORT_HE = { low: 'נמוך', medium: 'בינוני', 'medium-high': 'בינוני־גבוה', high: 'גבוה' };
  const confShort = c => (CONF_SHORT_ID[c] ? T(CONF_SHORT_ID[c], CONF_SHORT_HE[c]) : '');
  function conf(e) {
    return '<span class="gp-conf"><span class="gp-dots" aria-hidden="true">' + confDots(e.confidence).split('').map(f => '<i class="' + f + '"></i>').join('') + '</span>' + esc(confLabel(e.confidence)) + '</span>';
  }
  const HOLD_ID = { held: 'gap-45', not_held: 'gap-46', unverified: 'gap-47' };
  const HOLD_HE = { held: 'הכותב מחזיק במניה', not_held: 'הכותב אינו מחזיק במניה', unverified: 'החזקה: לא אומתה' };
  /* v521: every review now shows the same generic sentence, once. The legacy three keep their old wording. */
  const holdingsLine = v => (HOLD_ID[v] ? T(HOLD_ID[v], HOLD_HE[v]) : disclosureFor(lang()));
  /* the disclosure footer is its own text-direction block, so an English sentence in the Hebrew UI keeps its
     punctuation at the end (the v519 lesson) and a Hebrew one in the English UI does the same. */
  const disclosureFooter = l => '<footer class="gp-disc gp-discl" dir="' + (l === 'en' ? 'ltr" lang="en' : 'rtl" lang="he') +
    '"><div>' + esc(disclosureFor(l)) + '</div></footer>';
  const dateOf = e => { try { return new Date(e.ts).toLocaleDateString(lang() === 'en' ? 'en-GB' : 'he-IL', { day: '2-digit', month: 'short', year: 'numeric' }); } catch (_) { return e.published_at.slice(0, 10); } };

  function bar(e, big) {
    const st = barState(e, live(e));
    const pos = st.markerPct == null ? 0 : st.markerPct;
    const tf = pos < 20 ? 'translateX(-1px)' : pos > 80 ? 'translateX(calc(-100% + 1px))' : 'translateX(-50%)';
    const fill = st.closedPct == null ? '' : '<div class="gp-fill" style="width:' + st.closedPct.toFixed(2) + '%"></div>';
    const marker = st.live == null ? '' :
      '<div class="gp-mk" style="left:' + pos.toFixed(2) + '%"><span class="gp-mkv" style="left:0;transform:' + tf + '">' + num2(st.live) + '</span></div>';
    const ends = big
      ? '<div class="gp-ends cap"><span><b>' + num2(e.price) + '</b><i>' + esc(T('gap-06', 'מחיר בפרסום')) + '</i></span>' +
        '<span><b>' + fairTextHtml(e) + '</b><i>' + esc(T('gap-07', 'שווי הוגן')) + '</i></span></div>'
      : '<div class="gp-ends"><span>' + num2(e.price) + '</span><span>' + fairTextHtml(e) + '</span></div>';
    return '<div class="gp-bar' + (big ? ' big' : '') + '"><div class="gp-bar-in"><div class="gp-track"></div>' + fill + marker + '</div>' + ends + '</div>';
  }

  const discHtml = () => '<footer class="gp-disc">' + esc(T('gap-08', 'נוצר אוטומטית על ידי Savage Tracker · מחירים בהשהיה · מחקר, לא ייעוץ השקעות')) + '</footer>';

  function cardHtml(e) {
    const st = barState(e, live(e));
    const head = headline(e, live(e));
    const headHtml = head.kind === 'gap'
      ? '<span class="gp-gapv">' + pctBdi(head.value) + '</span>' + gapRangeHtml(e) + '<span class="gp-hlabel">' + esc(T('gap-52', 'פער בפרסום')) + '</span>'
      : '<span class="gp-gapv ' + (head.value == null ? '' : head.value >= 0 ? 'up' : 'dn') + '">' + (head.value == null ? '—' : pctBdi(head.value)) + '</span>' +
        '<span class="gp-hlabel">' + esc(T('gap-30', 'מאז הפרסום')) + '</span>' +
        '<span class="gp-gapsub">' + tfHtml('gap-34', 'פער %g בפרסום', pctBdi(e.gap_pct)) + '</span>';
    const closed = st.closedPct == null ? esc(T('gap-09', 'אין מחיר חי'))
      : tfHtml('gap-10', 'נסגרו %g מהפער', '<bdi dir="ltr">' + Math.round(st.closedPct) + '%</bdi>');
    /* v521: the per-card holdings line is gone; the disclosure lives once, on the review screen. */
    const foot = '<div class="gp-foot">' + closed
      + (e.method ? '<span class="sep">·</span><span><bdi dir="ltr">' + esc(e.method) + '</bdi></span>' : '') + '</div>';
    return '<article class="card gp-card" data-gap-review="' + esc(e.id) + '" role="button" tabindex="0">' +
      '<div class="gp-row1">' + logo(e) +
      '<div class="gp-id"><div class="gp-tk"><bdi dir="ltr">' + esc(e.ticker) + '<span class="gp-nm"> ' + esc(e.name) + '</span></bdi></div>' +
      '<div class="gp-meta"><span class="gp-conf" aria-label="' + esc(confLabel(e.confidence)) + '"><span class="gp-dots" aria-hidden="true">' +
      confDots(e.confidence).split('').map(f => '<i class="' + f + '"></i>').join('') + '</span><span aria-hidden="true">' + esc(confShort(e.confidence)) + '</span></span>' +
      '<span class="sep">·</span><span class="gp-date"><bdi>' + esc(dateOf(e)) + '</bdi></span></div></div>' +
      '<div class="gp-right">' + badge(e) + headHtml + '</div></div>' +
      bar(e, false) + foot + '</article>';
  }

  function listHtml() {
    const all = S.data || [];
    const shown = sortEntries(filterEntries(all, S.filter), S.sort);
    const chips = [['all', T('gap-11', 'הכל')], ['active', T('gap-12', 'פעילות')], ['invalidated', T('gap-13', 'הופרכו')]]
      .map(([k, label]) => '<button type="button" data-gap-filter="' + k + '" class="' + (S.filter === k ? 'on' : '') + '">' + esc(label) + '</button>').join('');
    const sortLabels = { new: T('gap-14', 'הכי חדש'), gap: T('gap-15', 'הפער הגדול'), rating: T('gap-53', 'דירוג גבוה') };
    const sortItems = SORTS.map(k => '<button type="button" role="option" aria-selected="' + (S.sort === k ? 'true' : 'false') + '" data-gap-sort="' + k + '">' +
      '<span>' + esc(sortLabels[k]) + '</span><i class="gp-check" aria-hidden="true">' + (S.sort === k ? '✓' : '') + '</i></button>').join('');
    const sortCtl = '<div class="gp-sortwrap"><button type="button" class="gp-sortbtn" data-gap-sortbtn="1" aria-haspopup="listbox" aria-expanded="' + (S.sortOpen ? 'true' : 'false') + '" aria-label="' + esc(T('gap-18', 'מיון סקירות')) + '">' +
      '<span>' + esc(sortLabels[S.sort] || sortLabels.new) + '</span><i class="gp-chev" aria-hidden="true"></i></button>' +
      (S.sortOpen ? '<div class="gp-menu" role="listbox" aria-label="' + esc(T('gap-18', 'מיון סקירות')) + '">' + sortItems + '</div>' : '') + '</div>';
    const head = '<div class="gp-nav"><h1>The Gap</h1><span class="cnt">' + esc(reviewCount(all.length)) + '</span>' +
      '<button type="button" class="gp-pill" data-gap-track="1">' + esc(T('gap-16', 'מאזן הסקירות')) + '</button></div>' +
      '<div class="gp-tools"><div class="cfil gp-chips" role="group" aria-label="' + esc(T('gap-17', 'סינון סקירות')) + '">' + chips + '</div>' +
      sortCtl + '</div>';
    let body;
    if (S.error && !all.length) body = emptyHtml(T('gap-19', 'לא ניתן לטעון את הסקירות'), S.error);
    else if (!S.data) body = '<div class="card"><div class="muted">' + esc(T('gap-20', 'טוען…')) + '</div></div>';
    else if (!shown.length) body = '<div class="card"><div class="muted">' + esc(T('gap-21', 'אין סקירות להצגה')) + '</div></div>';
    else body = shown.map(cardHtml).join('');
    return head + body + discHtml();
  }
  const reviewCount = n => n === 1 ? T('gap-22', 'סקירה אחת') : n + ' ' + T('gap-23', 'סקירות');
  function emptyHtml(title, detail) {
    return '<div class="card gp-empty"><b>' + esc(title) + '</b>' + (detail ? '<span>' + esc(detail) + '</span>' : '') +
      '<button type="button" class="gp-pill" data-gap-retry="1">' + esc(T('gap-24', 'ניסיון נוסף')) + '</button></div>';
  }

  function reviewHtml() {
    const e = (S.data || []).find(x => x.id === S.openId);
    /* v512: the export button closes the header row, in the same place as in the journal readers */
    const exportBtn = e ? '<button type="button" class="gp-export" data-export-pdf="gap" data-export-id="' + esc(e.id) + '" aria-label="Export PDF" title="Export PDF">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2v10.6"/><path d="M8.2 10.4 12 14.2l3.8-3.8"/><path d="M4.5 16.8v2.2A1.5 1.5 0 0 0 6 20.5h12a1.5 1.5 0 0 0 1.5-1.5v-2.2"/></svg></button>' : '';
    const back = '<div class="gp-nav"><button type="button" class="gp-back" data-gap-back="1" aria-label="' + esc(T('gap-25', 'חזרה')) + '">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button><h1>The Gap</h1>' + exportBtn + '</div>';
    if (!e) return back + '<div class="card"><div class="muted">' + esc(T('gap-26', 'הסקירה לא נמצאה')) + '</div></div>' + discHtml();
    const st = barState(e, live(e));
    const head = '<div class="card gp-card"><div class="gp-row1">' + logo(e, 'lg') +
      '<div class="gp-id"><div class="gp-kick">' + esc(T('gap-27', 'סקירת שווי')) + '</div>' +
      '<h2 class="gp-h1"><bdi dir="ltr">' + esc(e.name) + '</bdi></h2>' +
      /* v519/v523: the thesis is an English sentence inside an RTL header, so it is its own LTR block;
         otherwise its closing period jumps to the start of the line (".cash endure"). */
      (e.thesis ? '<div class="gp-thesis" dir="ltr" lang="en">' + esc(e.thesis) + '</div>' : '') +
      '<div class="gp-sub"><bdi dir="ltr">' + esc(e.ticker) + (e.exchange ? ' · ' + esc(e.exchange) : '') + '</bdi> · ' + esc(T('gap-28', 'פורסם')) + ' ' + esc(dateOf(e)) + '</div></div></div>' +
      '<div class="gp-tags">' + badge(e) + conf(e) + (e.horizon ? '<span class="gp-hz"><bdi dir="ltr">' + esc(e.horizon) + '</bdi></span>' : '') + '</div>' +
      /* one isolated LTR run for the value and its date, so the separator and the colon stay put */
      (e.catalyst ? '<div class="gp-cat" dir="ltr"><span class="gp-catk">' + esc(T('gap-53', 'קטליזטור')) + ':</span> <bdi dir="ltr">' + esc(e.catalyst) + (e.catalyst_date ? ' · ' + esc(String(e.catalyst_date).slice(0, 10)) : '') + '</bdi></div>' : '') + '</div>';
    const gapCls = e.gap_pct >= 0 ? 'up' : 'dn';
    const closedTxt = st.closedPct == null ? '<span>' + esc(T('gap-09', 'אין מחיר חי')) + '</span>'
      : '<span>' + tfHtml('gap-10', 'נסגרו %g מהפער', '<bdi dir="ltr">' + Math.round(st.closedPct) + '%</bdi>') + '</span>';
    const summary = '<div class="gp-sum"><div class="r1"><b class="' + gapCls + '">' + tfHtml('gap-29', 'פער %g', pctBdi(e.gap_pct)) + '</b>' + gapRangeHtml(e) + '<span class="sep">·</span>' + closedTxt + '</div>' +
      (st.changePct == null ? '' : '<div class="r2">' + esc(T('gap-30', 'מאז הפרסום')) + ' <b class="' + (st.changePct >= 0 ? 'up' : 'dn') + '">' + pctBdi(st.changePct) + '</b></div>') + '</div>';
    const gapCard = '<div class="card gp-gapcard">' + bar(e, true) + summary + (e.method ? '<div class="gp-method"><bdi dir="ltr">' + esc(e.method) + '</bdi></div>' : '') + '</div>';
    const kv = e.key_numbers.length
      ? '<div class="card"><div class="gp-ktitle">' + esc(T('gap-31', 'נתונים בעת הפרסום')) + '</div><div class="kv gp-kv">' +
        e.key_numbers.map(k => '<div><span><bdi dir="ltr">' + esc(k.label) + '</bdi></span><b dir="auto">' + esc(k.value) + '</b></div>').join('') + '</div></div>'
      : '';
    let body;
    if (S.reviewError) body = '<div class="card"><div class="muted">' + esc(T('gap-32', 'לא ניתן לטעון את נוסח הסקירה')) + '</div></div>';
    else if (!S.review) body = '<div class="card"><div class="muted">' + esc(T('gap-20', 'טוען…')) + '</div></div>';
    else if (!S.review.doc.sections.length && !S.review.doc.intro.length) body = '<div class="card"><div class="muted">' + esc(T('gap-33', 'נוסח הסקירה טרם הוזן')) + '</div></div>';
    else {
      body = '<div class="card gp-secs" dir="ltr" lang="en">' +
        (S.review.doc.intro.length ? '<div class="gp-intro">' + S.review.doc.intro.map(blockHtml).join('') + '</div>' : '') +
        sectionsHtml(S.review.doc, true) + '</div>';
    }
    const note = S.review && S.review.note ? '<div class="gp-langnote">' + esc(S.review.note) + '</div>' : '';
    /* v521: one generic disclosure, once. not_disclosed reviews show only the sentence (it already covers
       auto-generated, positions and not-advice), so the short line is not repeated next to it. */
    const foot = e.holdings_disclosure === 'not_disclosed'
      ? disclosureFooter(lang())
      : '<footer class="gp-disc"><div>' + esc(T('gap-08', 'נוצר אוטומטית על ידי Savage Tracker · מחירים בהשהיה · מחקר, לא ייעוץ השקעות')) + '</div>' +
        '<div>' + esc(holdingsLine(e.holdings_disclosure)) + '</div></footer>';
    return back + head + gapCard + kv + note + body + foot;
  }

  function trackHtml() {
    const all = S.data || [];
    const c = counts(all);
    const back = '<div class="gp-nav"><button type="button" class="gp-back" data-gap-back="1" aria-label="' + esc(T('gap-25', 'חזרה')) + '">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button><h1>' + esc(T('gap-16', 'מאזן הסקירות')) + '</h1></div>';
    if (S.error && !all.length) return back + emptyHtml(T('gap-19', 'לא ניתן לטעון את הסקירות'), S.error) + discHtml();
    if (!S.data) return back + '<div class="card"><div class="muted">' + esc(T('gap-20', 'טוען…')) + '</div></div>' + discHtml();
    const rows = sortEntries(all, 'new').map(e => {
      const st = barState(e, live(e));
      const chg = st.changePct;
      return '<div class="gp-trow" data-gap-review="' + esc(e.id) + '" role="button" tabindex="0">' +
        '<div class="gp-t1">' + logo(e) +
        '<div class="gp-tid"><div class="gp-tk"><bdi dir="ltr">' + esc(e.ticker) + '<span class="gp-nm"> ' + esc(e.name) + '</span></bdi></div>' +
        '<div class="gp-tmeta">' + badge(e) + '<span class="sep">·</span><span class="gp-date"><bdi>' + esc(dateOf(e)) + '</bdi></span>' +
        '<span class="sep">·</span><span>' + tfHtml('gap-34', 'פער %g בפרסום', pctBdi(e.gap_pct)) + '</span></div></div>' +
        '<div class="gp-tchg"><b class="' + (chg == null ? '' : chg >= 0 ? 'up' : 'dn') + '">' + (chg == null ? '—' : pctBdi(chg)) + '</b><i>' + esc(T('gap-30', 'מאז הפרסום')) + '</i></div></div></div>';
    }).join('');
    const sum = '<div class="card"><div class="gp-tsum">' +
      '<div><span>' + esc(T('gap-36', 'סה״כ סקירות')) + '</span><b>' + c.total + '</b></div>' +
      '<div><span>' + esc(T('gap-12', 'פעילות')) + '</span><b>' + c.active + '</b></div>' +
      '<div><span>' + esc(T('gap-13', 'הופרכו')) + '</span><b>' + c.invalidated + '</b></div></div>' +
      '<div class="gp-tcap">' + esc(T('gap-37', 'כל הסקירות מוצגות, כולל אלו שהופרכו. השינוי נמדד ממחיר הפרסום.')) + '</div></div>';
    return back + sum + (rows ? '<div class="card gp-blist">' + rows + '</div>' : '') + discHtml();
  }

  function paint(withQuotes) {
    if (!S.root) return;
    const my = ++seq;
    const html = S.view === 'review' ? reviewHtml() : S.view === 'track' ? trackHtml() : listHtml();
    if (my !== seq) return;
    S.root.innerHTML = html;
    if (withQuotes === false) return;
    const want = S.view === 'review' ? (S.data || []).filter(e => e.id === S.openId) : (S.data || []);
    if (!want.length) return;
    quotes(want).then(() => { if (my === seq) paint(false); });
  }

  function openReview(id) {
    const e = (S.data || []).find(x => x.id === id);
    S.view = 'review';
    syncLayers();
    S.openId = id;
    S.reviewError = '';
    if (!e) { S.review = null; paint(); return; }
    const cached = S.review && S.review.id === id && Date.now() - S.reviewAt < CACHE_MS;
    if (cached) { paint(); return; }
    S.review = null;
    paint();
    loadReview(e);
  }
  /* one English file per review, shown whatever the app language is */
  function loadReview(e) {
    fetchText(base() + e.files.en).then(txt => {
      if (S.openId !== e.id) return;
      S.reviewAt = Date.now();
      const text = String(txt || '');
      S.review = { id: e.id, lang: 'en', doc: mdToSections(text.trim() ? text : ''), note: '' };
      paint();
    }).catch(() => { if (S.openId === e.id) { S.reviewError = 'load'; paint(); } });
  }

  /* v518: the sort menu. The choice is kept on the device like the other view prefs, and the menu closes on a pick,
     on a tap outside it, or on Back/Escape without changing anything. */
  function setSort(k) {
    if (SORTS.indexOf(k) < 0) return;
    S.sort = k; S.sortOpen = false; menuWatch(false);
    try { localStorage.setItem(SORT_STORE, k); } catch (_) {}
    paint();
  }
  function readSort() {
    try { const v = localStorage.getItem(SORT_STORE); if (SORTS.indexOf(v) >= 0) return v; } catch (_) {}
    return 'new';
  }
  let menuDocBound = false;
  const onDocDown = ev => { if (S.sortOpen && !(ev.target && ev.target.closest && ev.target.closest('.gp-sortwrap'))) { S.sortOpen = false; menuWatch(false); paint(); } };
  const onDocKey = ev => { if (S.sortOpen && (ev.key === 'Escape' || ev.key === 'Esc')) { S.sortOpen = false; menuWatch(false); paint(); } };
  function menuWatch(on) {
    if (on && !menuDocBound) { document.addEventListener('pointerdown', onDocDown, true); document.addEventListener('keydown', onDocKey, true); menuDocBound = true; }
    else if (!on && menuDocBound) { document.removeEventListener('pointerdown', onDocDown, true); document.removeEventListener('keydown', onDocKey, true); menuDocBound = false; }
  }

  function onClick(ev) {
    const t = ev.target;
    if (!t || !t.closest) return;
    const filter = t.closest('[data-gap-filter]');
    if (filter) { S.filter = filter.dataset.gapFilter; paint(); return; }
    const sortBtn = t.closest('[data-gap-sortbtn]');
    if (sortBtn) { S.sortOpen = !S.sortOpen; paint(); if (S.sortOpen) menuWatch(true); return; }
    const sort = t.closest('[data-gap-sort]');
    if (sort) { setSort(sort.dataset.gapSort); return; }
    if (t.closest('[data-gap-track]')) { S.view = 'track'; S.openId = ''; paint(); syncLayers(); return; }
    if (t.closest('[data-gap-retry]')) { load(true); return; }
    if (t.closest('[data-gap-back]')) { S.view = 'list'; S.openId = ''; S.review = null; paint(); syncLayers(); return; }
    const card = t.closest('[data-gap-review]');
    if (card) { openReview(card.dataset.gapReview); }
  }

  // ---------------------------------------------------------------- public API
  g.GapCore = { cleanEntry, parseIndex, barState, headline, filterEntries, sortEntries, counts, confDots, mdToSections, blocksOf, SORT_RANK, SORTS, rankOf, holdingsLine, disclosureFor, disclosureFooter, DISCLOSURE, DISCLOSURE_HE, hasRange, fairText, fairNum, gapRangeHtml, tableHtml, isNumericCell };

  g.GapScreen = {
    mount(deps) {
      if (S.mounted) return;
      S.deps = deps || {};
      S.root = document.getElementById('gapRoot');
      if (!S.root) return;
      S.mounted = true;
      S.sort = readSort();
      S.root.addEventListener('click', onClick);
      S.root.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { const el = ev.target.closest('[data-gap-review]'); if (el) { ev.preventDefault(); openReview(el.dataset.gapReview); } } });
    },
    open() { if (!S.mounted) return; load(false); paint(); },
    close() { S.view = 'list'; S.openId = ''; syncLayers(); },
    refresh() { return load(true); },
    /* the back button closes an open review or track-record view before it leaves the tab */
    layer() {
      if (!S.mounted) return null;
      if (S.sortOpen) {
        const w = S.root && S.root.querySelector('.gp-sortwrap');
        return w ? { el: w, close: () => { S.sortOpen = false; menuWatch(false); paint(); } } : null;
      }
      if (S.view === 'list') return null;
      const el = S.root && S.root.querySelector('.gp-nav');
      return el ? { el, close: () => { S.view = 'list'; S.openId = ''; S.review = null; paint(); syncLayers(); } } : null;
    }
  };
})(window);
