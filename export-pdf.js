/* Export PDF (v514) — the PDF is generated on the device, with no print dialog.
   Why: inside the installed app (TWA) window.print() never opens a sheet and window.open is swallowed,
   so the only route that works everywhere is a real file handed to the share sheet (or a download).

   Engine: jsPDF 2.5.2 (MIT), bundled locally as jspdf.umd.min.js and lazy-loaded on the first
   export. Hebrew uses Heebo (SIL OFL 1.1, Heebo.ttf, OFL-Heebo.txt), loaded only when the
   document actually contains Hebrew; RTL is handled by jsPDF's own bidi (isOutputVisual:false).

   The document is built from the same data the screens read (ideas index.json + reviews/<id>.md,
   footnote.json, frontier.json), so nothing is recomputed here.

   v515: the file is built as soon as a review or article opens, so a single tap can hand it to the
   share sheet while the tap's user gesture is still alive. No second "Save PDF" step. */
(function (g) {
  'use strict';

  const JSPDF_URL = 'jspdf.umd.min.js';
  const FONT_URL = 'Heebo.ttf';
  const MEMO_TTL = 5 * 60e3;
  const BUSY_MS = 10000;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const GAP_BASE_DEFAULT = 'https://oriboyianjo-collab.github.io/savagetracker-ideas/';
  const HOLD_FALLBACK = {
    held: 'The author holds this stock',
    not_held: 'The author does not hold this stock',
    unverified: 'Holdings: unverified'
  };
  /* v521: the one generic disclosure, identical to the app's, printed once for not_disclosed reviews. */
  /* v523: the exported header shows the fair-value range when the review carries one; the bar and the
     track record keep the midpoint. Symbol only for currencies we know. */
  const SYM = { USD: '$', EUR: '\u20ac', GBP: '\u00a3', ILS: '\u20aa' };
  const DASH = '\u2013';
  /* v525: the printed fair value follows the app's rounding rule and never shows cents: above 100 to
     whole dollars, below 100 to the nearest 0.50 with a trailing ".0" dropped. Display only. */
  function fairNum(v) {
    if (!(typeof v === 'number' && isFinite(v))) return '\u2014';
    const r = v > 100 ? Math.round(v) : Math.round(v * 2) / 2;
    return r === Math.round(r) ? String(Math.round(r)) : r.toFixed(1);
  }
  /* the two ends of the range, as the small parenthetical the screen shows next to the gap */
  function gapRangeSuffix(e) {
    const lo = Number(e && e.fair_low), hi = Number(e && e.fair_high), p = Number(e && e.price);
    if (!(isFinite(lo) && isFinite(hi) && lo > 0 && hi > lo && p > 0)) return '';
    const f = v => (v > 0 ? '+' : '') + v.toFixed(1) + '%';
    return '  (' + f((lo / p - 1) * 100) + DASH + f((hi / p - 1) * 100) + ')';
  }
  function fairRange(e) {
    const lo = Number(e && e.fair_low), hi = Number(e && e.fair_high);
    if (isFinite(lo) && isFinite(hi) && lo > 0 && hi > lo) {
      const sym = SYM[String(e.currency || '').toUpperCase()] || '';
      return sym + fairNum(lo) + DASH + fairNum(hi);
    }
    return fairNum(Number(e && e.fair));
  }
  const HOLD_DISCLOSURE = 'Auto-generated research, for information only. The author and the publisher may hold positions in securities discussed and may trade them at any time. This is not investment advice and not a recommendation regarding any security.';

  /* A4 in points */
  const PAGE_W = 595.28, PAGE_H = 841.89;
  const M = 48;                     // side margin
  const TOP = 46, BOTTOM = 62;      // content box
  const CONTENT_W = PAGE_W - M * 2;
  const FOOTER_TEXT = 'Figures are as of publication, not live';

  const HEBREW_RE = /[\u0590-\u05FF]/;
  const hasHebrew = s => HEBREW_RE.test(String(s || ''));

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const EN = (id, fallback) => {
    try { if (g.I18n && typeof g.I18n.en === 'function') { const v = g.I18n.en(id); if (v) return v; } } catch (_) {}
    return fallback || '';
  };
  const pad2 = n => (n < 10 ? '0' : '') + n;
  const exportDate = d => d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  const isoDate = v => {
    const t = Date.parse(String(v || ''));
    if (!isFinite(t)) return '';
    const d = new Date(t);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
  };
  const niceDate = v => {
    const t = Date.parse(String(v || ''));
    if (!isFinite(t)) return '';
    const d = new Date(t);
    return pad2(d.getUTCDate()) + ' ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
  };
  function slug(title) {
    return String(title || '')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/[^A-Za-z0-9.\s]+/g, ' ')
      .trim()
      .split(/\s+/).filter(Boolean).slice(0, 3)
      .map(w => w.replace(/\./g, '').toLowerCase())
      .filter(Boolean).join('-').slice(0, 48) || 'article';
  }

  /* ------------------------------------------------------------------ data */
  const memo = new Map();
  function memoGet(key) {
    const hit = memo.get(key);
    if (hit && Date.now() - hit.at < MEMO_TTL) return hit.value;
    if (hit) memo.delete(key);
    return null;
  }
  function memoPut(key, value) { memo.set(key, { at: Date.now(), value }); return value; }
  function fetchJSON(url) {
    const hit = memoGet('json ' + url);
    if (hit) return hit;
    const p = fetch(url, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    memoPut('json ' + url, p);
    p.catch(() => memo.delete('json ' + url));
    return p;
  }
  function fetchText(url) {
    const hit = memoGet('text ' + url);
    if (hit) return hit;
    const p = fetch(url, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); });
    memoPut('text ' + url, p);
    p.catch(() => memo.delete('text ' + url));
    return p;
  }

  /* ------------------------------------------------------------------ markdown -> ops */
  function decode(s) {
    return String(s || '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  }
  /* one block of app HTML -> runs of {text, bold, href} */
  function runs(html) {
    const out = [];
    const src = String(html || '').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    const re = /<strong>([\s\S]*?)<\/strong>|<a\s+href="([^"]*)"[^>]*>([\s\S]*?)<\/a>|<[^>]+>/g;
    let last = 0, m;
    const push = (text, bold, href) => {
      const t = decode(text);
      if (!t) return;
      const prev = out[out.length - 1];
      if (prev && !href && prev.bold === bold && !prev.href) prev.text += t;
      else out.push({ text: t, bold: !!bold, href: href || '' });
    };
    while ((m = re.exec(src))) {
      if (m.index > last) push(src.slice(last, m.index), false, '');
      if (m[1] !== undefined) push(m[1], true, '');
      else if (m[2] !== undefined) push(m[3], false, m[2]);
      last = re.lastIndex;
    }
    if (last < src.length) push(src.slice(last), false, '');
    return out.length ? out : [{ text: '', bold: false, href: '' }];
  }
  const plain = html => runs(html).map(r => r.text).join('');

  function docOf(markdown) {
    const core = g.GapCore;
    if (core && typeof core.mdToSections === 'function') return core.mdToSections(String(markdown || ''));
    return { intro: [{ t: 'p', html: esc(String(markdown || '').trim()) }], sections: [] };
  }
  function blocksToOps(blocks) {
    const ops = [];
    (blocks || []).forEach(b => {
      if (!b) return;
      if (b.t === 'table') ops.push({ t: 'table', head: (b.head || []).map(runs), rows: (b.rows || []).map(r => r.map(runs)), numeric: b.numeric || [] });
      else if (b.t === 'ul') ops.push({ t: 'ul', items: (b.items || []).map(runs) });
      else if (b.t === 'quote') ops.push({ t: 'p', runs: runs(b.html), quote: true });
      else ops.push({ t: 'p', runs: runs(b.html) });
    });
    return ops;
  }

  /* ------------------------------------------------------------------ documents */
  function gapOps(e, doc) {
    const status = EN('gap-' + ({ active: '01', invalidated: '02', closed: '03' }[e.status] || '01'), e.status);
    const conf = EN('gap-' + ({ low: '40', medium: '41', 'medium-high': '42', high: '43' }[e.confidence] || '44'), e.confidence);
    const generic = e.holdings_disclosure === 'not_disclosed';
    const hold = generic ? '' : EN('gap-' + ({ held: '45', not_held: '46', unverified: '47' }[e.holdings_disclosure] || '47'), HOLD_FALLBACK[e.holdings_disclosure] || HOLD_FALLBACK.unverified);
    const disc = EN('gap-08', 'Auto-generated by Savage Tracker \u00b7 prices delayed \u00b7 research, not investment advice');
    const ops = [
      { t: 'brand', text: 'Savage Tracker \u00b7 The Gap' },
      { t: 'kicker', text: EN('gap-27', 'Valuation review') },
      { t: 'h1', text: e.ticker + ' \u00b7 ' + e.name },
      { t: 'meta', runs: [{ text: e.ticker, chip: true }, { text: [e.exchange, e.currency, EN('gap-28', 'Published') + ' ' + niceDate(e.published_at), 'Status ' + status].filter(Boolean).join(' \u00b7 ') }] }
    ];
    /* v523: the thesis and the catalyst line sit under the header, above the key numbers */
    if (e.thesis) ops.push({ t: 'note', text: e.thesis });
    if (e.catalyst) ops.push({ t: 'note', text: 'Catalyst: ' + e.catalyst + (e.catalyst_date ? ' \u00b7 ' + String(e.catalyst_date).slice(0, 10) : '') });
    ops.push(
      { t: 'kv', rows: [
        { label: EN('gap-06', 'Price at publication'), value: Number(e.price).toFixed(2) },
        { label: EN('gap-07', 'Fair value'), value: fairRange(e), sub: e.method || '' },
        { label: 'Gap', value: (e.gap_pct > 0 ? '+' : '') + Number(e.gap_pct).toFixed(1) + '%' + gapRangeSuffix(e), up: true },
        { label: 'Confidence', value: conf }
      ].concat(e.horizon ? [{ label: 'Horizon', value: e.horizon }] : []) },
      { t: 'knum', text: EN('gap-31', 'Key numbers at publication') },
      { t: 'nums', items: (e.key_numbers || []).map(k => ({ label: k.label, value: k.value })) }
    );
    blocksToOps(doc.intro).forEach(op => { if (op.t === 'p') op.lead = true; ops.push(op); });
    (doc.sections || []).forEach(s => {
      ops.push({ t: 'h2', text: s.title, amber: !!s.amber });
      blocksToOps(s.blocks).forEach(op => { if (s.amber) op.amber = true; ops.push(op); });
    });
    ops.push({ t: 'rule' });
    /* v521: not_disclosed reviews print the generic sentence once and nothing else; legacy rows are unchanged. */
    if (generic) {
      ops.push({ t: 'disc', text: HOLD_DISCLOSURE });
    } else {
      ops.push({ t: 'hold', text: hold });
      ops.push({ t: 'disc', text: disc });
    }
    return ops;
  }

  function journalOps(kind, item) {
    const title = kind === 'frontier' ? 'Frontier' : 'The Footnote';
    const d = g.JOURNAL_DISCLOSURE && g.JOURNAL_DISCLOSURE[kind] && g.JOURNAL_DISCLOSURE[kind][item.lang || 'en'];
    const disc = (d && d.full) || '';
    const doc = docOf(item.body);
    const ops = [
      { t: 'brand', text: 'Savage Tracker \u00b7 ' + title },
      { t: 'kicker', text: item.category || '' },
      { t: 'h1', text: item.title },
      { t: 'meta', runs: [{ text: item.ticker || '', chip: !!item.ticker }, { text: [niceDate(item.date), item.time, item.readMinutes ? item.readMinutes + ' min read' : '', item.author].filter(Boolean).join(' \u00b7 ') }] }
    ];
    if (item.summary) ops.push({ t: 'p', runs: runs(esc(item.summary)), lead: true });
    blocksToOps(doc.intro).forEach(op => ops.push(op));
    (doc.sections || []).forEach(s => {
      ops.push({ t: 'h2', text: s.title, amber: !!s.amber });
      blocksToOps(s.blocks).forEach(op => ops.push(op));
    });
    ops.push({ t: 'rule' });
    if (disc) ops.push({ t: 'disc', text: disc });
    return ops;
  }

  function loadGap(id) {
    const base = g.GAP_IDEAS_BASE || GAP_BASE_DEFAULT;
    return fetchJSON(base + 'index.json').then(raw => {
      const found = (Array.isArray(raw) ? raw : []).filter(o => o && String(o.id) === String(id))[0];
      if (!found) throw new Error('review not found');
      const cleaned = g.GapCore && g.GapCore.cleanEntry ? g.GapCore.cleanEntry(found) : { entry: found };
      const e = cleaned.entry;
      if (!e) throw new Error('review is not displayable');
      const path = (e.files && e.files.en) || ('reviews/' + id + '.md');
      return fetchText(base + path).then(md => ({
        kind: 'gap', lang: 'en', ops: gapOps(e, docOf(md)), label: e.ticker,
        fileName: 'TheGap_' + e.ticker + '_' + isoDate(e.published_at) + '.pdf'
      }));
    });
  }
  function loadJournal(kind, id) {
    const file = kind === 'frontier' ? 'frontier.json' : 'footnote.json';
    return fetchJSON(file).then(data => {
      const items = (data && Array.isArray(data.items)) ? data.items : [];
      const item = items.filter(it => it && String(it.id) === String(id))[0];
      if (!item) throw new Error('article not found');
      return {
        kind, lang: item.lang || 'en', ops: journalOps(kind, item), label: item.title || (kind === 'frontier' ? 'Frontier' : 'The Footnote'),
        fileName: (kind === 'frontier' ? 'Frontier_' : 'TheFootnote_') + isoDate(item.date) + '_' + slug(item.title) + '.pdf'
      };
    });
  }
  function model(spec) {
    if (!spec || !spec.id) return Promise.reject(new Error('nothing to export'));
    const key = 'model ' + spec.kind + ':' + spec.id;
    const hit = memoGet(key);
    if (hit) return hit;
    const p = spec.kind === 'gap' ? loadGap(spec.id) : loadJournal(spec.kind, spec.id);
    memoPut(key, p);
    p.catch(() => memo.delete(key));
    return p;
  }
  /* Build the file while the reader opens, off the critical path, so the tap has it ready.
     Opening an article again re-reads the source and drops the previous copy, so a changed
     body is never served from the cache. */
  function prefetch(spec) {
    if (!spec || !spec.id) return;
    const key = spec.kind + ':' + spec.id;
    try { ready.delete(key); } catch (_) {}
    memo.delete('model ' + key);
    const idle = window.requestIdleCallback
      ? function (fn) { window.requestIdleCallback(fn, { timeout: 2000 }); }
      : function (fn) { setTimeout(fn, 250); };
    idle(function () { ensurePdf(spec).catch(function () {}); });
  }

  /* ------------------------------------------------------------------ engine */
  let engine = null;
  function loadEngine() {
    if (engine) return engine;
    engine = new Promise((resolve, reject) => {
      if (g.jspdf && g.jspdf.jsPDF) return resolve(g.jspdf.jsPDF);
      const s = document.createElement('script');
      s.src = JSPDF_URL;
      s.async = true;
      s.onload = () => (g.jspdf && g.jspdf.jsPDF) ? resolve(g.jspdf.jsPDF) : reject(new Error('jsPDF did not load'));
      s.onerror = () => reject(new Error('jsPDF could not be loaded'));
      document.head.appendChild(s);
    });
    engine.catch(() => { engine = null; });
    return engine;
  }
  let fontData = null;
  function loadFont() {
    if (fontData) return fontData;
    fontData = fetch(FONT_URL, { cache: 'force-cache' }).then(r => {
      if (!r.ok) throw new Error('font could not be loaded');
      return r.arrayBuffer();
    }).then(buf => {
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    });
    fontData.catch(() => { fontData = null; });
    return fontData;
  }

  /* ------------------------------------------------------------------ layout */
  const COLORS = {
    ink: [17, 17, 17], muted: [102, 102, 102], soft: [85, 85, 85],
    rule: [17, 17, 17], hair: [226, 226, 226], amber: [196, 127, 0],
    amberBg: [255, 253, 247], up: [10, 125, 63]
  };
  const F = { latin: 'helvetica', hebrew: 'Heebo' };

  function buildPdf(jsPDF, doc, fontB64) {
    const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
    const useHebrew = hasHebrew(JSON.stringify(doc.ops.map(o => [o.text, o.label, o.value, o.sub, (o.runs || []).map(r => r.text).join(' '), (o.items || []).map(i => Array.isArray(i) ? i.map(r => r.text).join('') : (i.label + ' ' + i.value)).join(' ')])));
    if (useHebrew && fontB64) {
      pdf.addFileToVFS('Heebo.ttf', fontB64);
      pdf.addFont('Heebo.ttf', 'Heebo', 'normal');
    }
    let y = TOP;
    let page = 1;
    const right = PAGE_W - M;

    const setFont = (size, bold, rtl) => {
      const family = rtl && useHebrew && fontB64 ? F.hebrew : F.latin;
      pdf.setFont(family, bold && family === F.latin ? 'bold' : 'normal');
      pdf.setFontSize(size);
      return { family, bold: !!bold && family === F.latin, rtl: rtl && family === F.hebrew };
    };
    const textOpts = st => st.rtl ? { align: 'right', isInputVisual: false, isOutputVisual: false } : { align: 'left' };
    const color = c => pdf.setTextColor(c[0], c[1], c[2]);

    function ensure(h) {
      if (y + h > PAGE_H - BOTTOM) { pdf.addPage(); page++; y = TOP; }
    }
    function wrap(text, size, bold, width) {
      const st = setFont(size, bold, hasHebrew(text));
      const lines = pdf.splitTextToSize(String(text), width);
      return { lines: Array.isArray(lines) ? lines : [lines], st };
    }
    /* draw one paragraph of runs, wrapping word by word so bold and links survive.
       LTR is drawn left to right; RTL is drawn word by word from the right edge, which keeps each
       word's own bidi correct and lets bold apply per word (Heebo ships one weight, so bold there is
       a hairline double draw). */
    function paragraph(runsArr, size, opts) {
      opts = opts || {};
      const indent = opts.indent || 0;
      const width = (opts.width || CONTENT_W) - indent;
      const lh = size * 1.42;
      const tokens = [];
      runsArr.forEach(r => {
        String(r.text || '').split(/(\s+)/).forEach(part => {
          if (!part) return;
          if (/^\s+$/.test(part)) { if (tokens.length) tokens[tokens.length - 1].space = true; return; }
          tokens.push({ text: part, bold: !!r.bold, href: r.href || '', space: false });
        });
      });
      if (!tokens.length) return;
      const rtl = hasHebrew(tokens.map(t => t.text).join(' '));
      let line = [], lineW = 0;
      const flush = () => {
        if (!line.length) return;
        ensure(lh + 2);
        color(opts.color || COLORS.ink);
        if (rtl && !line.some(t => t.bold)) {
          /* one call in logical order: jsPDF's bidi does the reordering, and the text stays
             selectable and copyable in reading order */
          const st = setFont(size, false, true);
          pdf.text(line.map(t => t.text).join(' '), right - indent, y, { align: 'right', isInputVisual: false, isOutputVisual: false });
          line.forEach(t => { if (t.href) pdf.link(right - indent - pdf.getTextWidth(t.text), y - size * 0.8, pdf.getTextWidth(t.text), size * 1.1, { url: t.href }); });
        } else if (rtl) {
          let x = right - indent;
          line.slice().reverse().forEach((t, i, arr) => {
            const st = setFont(size, false, true);
            const w = pdf.getTextWidth(t.text);
            x -= w;
            pdf.text(t.text, x, y, { isInputVisual: false, isOutputVisual: false });
            if (t.bold) pdf.text(t.text, x - 0.3, y, { isInputVisual: false, isOutputVisual: false });
            if (t.href) pdf.link(x, y - size * 0.8, w, size * 1.1, { url: t.href });
            if (i < arr.length - 1) x -= pdf.getTextWidth(' ');
          });
        } else {
          let x = M + indent;
          line.forEach(t => {
            setFont(size, t.bold, false);
            if (t.href) pdf.textWithLink(t.text, x, y, { url: t.href });
            else pdf.text(t.text, x, y);
            x += pdf.getTextWidth(t.text) + (t.space ? pdf.getTextWidth(' ') : 0);
          });
        }
        y += lh;
        line = []; lineW = 0;
      };
      tokens.forEach(t => {
        setFont(size, t.bold, rtl);
        const w = pdf.getTextWidth(t.text);
        const sp = line.length ? pdf.getTextWidth(' ') : 0;
        if (line.length && lineW + sp + w > width) flush();
        if (line.length) lineW += sp;
        line.push(t); lineW += w;
      });
      flush();
    }

    doc.ops.forEach(op => {
      switch (op.t) {
        case 'brand': {
          const size = 8.6, text = String(op.text || '').toUpperCase();
          ensure(26);
          const st = setFont(size, true, false);
          color(COLORS.soft);
          pdf.setCharSpace(1.1);
          pdf.text(text, M, y);
          pdf.setCharSpace(0);
          y += 7;
          pdf.setDrawColor(COLORS.rule[0], COLORS.rule[1], COLORS.rule[2]);
          pdf.setLineWidth(0.9);
          pdf.line(M, y, right, y);
          y += 14;
          break;
        }
        case 'kicker': {
          if (!op.text) break;
          const size = 8.4;
          ensure(20);
          const st = setFont(size, true, hasHebrew(op.text));
          color([122, 74, 0]);
          pdf.setCharSpace(0.8);
          pdf.text(String(op.text).toUpperCase(), hasHebrew(op.text) ? right : M, y, textOpts(st));
          pdf.setCharSpace(0);
          y += 14;
          break;
        }
        case 'h1': {
          const size = 21;
          const { lines, st } = wrap(op.text, size, true, CONTENT_W);
          lines.forEach(ln => {
            ensure(size * 1.2);
            color(COLORS.ink);
            pdf.text(ln, st.rtl ? right : M, y + size * 0.82, textOpts(st));
            y += size * 1.16;
          });
          y += 3;
          break;
        }
        case 'meta': {
          const size = 9;
          const chips = (op.runs || []).filter(r => r.chip);
          let x = M;
          chips.forEach(c => {
            const st = setFont(size, true, false);
            const w = pdf.getTextWidth(c.text) + 10;
            pdf.setDrawColor(187, 187, 187);
            pdf.setLineWidth(0.7);
            pdf.roundedRect(x, y - size + 1, w, size + 6, 2.5, 2.5);
            color(COLORS.ink);
            pdf.text(c.text, x + 5, y + 2);
            x += w + 6;
          });
          const rest = (op.runs || []).filter(r => !r.chip).map(r => r.text).join(' ');
          if (rest) {
            const st = setFont(size, false, hasHebrew(rest));
            color(COLORS.soft);
            pdf.text(rest, hasHebrew(rest) ? right : x, y + 2, textOpts(st));
          }
          y += 18;
          break;
        }
        case 'kv': {
          ensure(20);
          pdf.setDrawColor(COLORS.rule[0], COLORS.rule[1], COLORS.rule[2]);
          pdf.setLineWidth(0.9);
          pdf.line(M, y, right, y);
          y += 6;
          (op.rows || []).forEach((row, i) => {
            const labelSize = 9.6, valSize = 9.6;
            const stL = setFont(labelSize, false, hasHebrew(row.label));
            const labelH = pdf.splitTextToSize(String(row.label), CONTENT_W * 0.34 - 8).length * labelSize * 1.35;
            const valLines = pdf.splitTextToSize(String(row.value), CONTENT_W * 0.66 - 8);
            const subLines = row.sub ? pdf.splitTextToSize(String(row.sub), CONTENT_W * 0.66 - 8) : [];
            const rowH = Math.max(labelH, valLines.length * valSize * 1.35 + subLines.length * 8.6 * 1.35) + 10;
            ensure(rowH);
            if (i) { pdf.setDrawColor(COLORS.hair[0], COLORS.hair[1], COLORS.hair[2]); pdf.setLineWidth(0.6); pdf.line(M, y, right, y); }
            y += 8;
            color(COLORS.muted);
            const lSt = setFont(labelSize, false, hasHebrew(row.label));
            pdf.text(String(row.label), hasHebrew(row.label) ? M + CONTENT_W * 0.34 : M, y + 7, hasHebrew(row.label) ? { align: 'right', isInputVisual: false, isOutputVisual: false } : {});
            const vx = M + CONTENT_W * 0.34;
            const vSt = setFont(valSize, true, hasHebrew(row.value));
            color(row.up ? COLORS.up : COLORS.ink);
            pdf.text(valLines, hasHebrew(row.value) ? right : vx, y + 7, hasHebrew(row.value) ? { align: 'right', isInputVisual: false, isOutputVisual: false } : {});
            if (row.sub) {
              color(COLORS.soft);
              const sSt = setFont(8.8, false, hasHebrew(row.sub));
              pdf.text(subLines, hasHebrew(row.sub) ? right : vx, y + 7 + valLines.length * valSize * 1.35 + 1, hasHebrew(row.sub) ? { align: 'right', isInputVisual: false, isOutputVisual: false } : {});
            }
            y += rowH - 8;
          });
          pdf.setDrawColor(COLORS.rule[0], COLORS.rule[1], COLORS.rule[2]);
          pdf.setLineWidth(0.9);
          pdf.line(M, y, right, y);
          y += 16;
          break;
        }
        case 'knum': {
          if (!op.text) break;
          ensure(18);
          const st = setFont(8.6, true, hasHebrew(op.text));
          color(COLORS.muted);
          pdf.setCharSpace(0.8);
          pdf.text(String(op.text).toUpperCase(), hasHebrew(op.text) ? right : M, y, textOpts(st));
          pdf.setCharSpace(0);
          y += 12;
          break;
        }
        case 'nums': {
          const items = op.items || [];
          if (!items.length) break;
          const cols = 3, gap = 0, cw = CONTENT_W / cols;
          const rows = Math.ceil(items.length / cols);
          const rowH = 34;
          ensure(rows * rowH + 8);
          pdf.setDrawColor(COLORS.hair[0], COLORS.hair[1], COLORS.hair[2]);
          pdf.setLineWidth(0.6);
          for (let r = 0; r < rows; r++) {
            const y0 = y + r * rowH;
            pdf.line(M, y0, right, y0);
            for (let c = 0; c <= cols; c++) pdf.line(M + c * cw, y0, M + c * cw, y0 + rowH);
          }
          pdf.line(M, y + rows * rowH, right, y + rows * rowH);
          items.forEach((it, i) => {
            const r = Math.floor(i / cols), c = i % cols;
            const x0 = M + c * cw + 7, y0 = y + r * rowH + 12;
            const stL = setFont(8, false, hasHebrew(it.label));
            color(COLORS.muted);
            pdf.text(String(it.label), x0, y0);
            const stV = setFont(10.4, true, hasHebrew(it.value));
            color(COLORS.ink);
            pdf.text(String(it.value), x0, y0 + 13);
          });
          y += rows * rowH + 18;
          break;
        }
        case 'h2': {
          const size = 12.4;
          /* The source headings carry the warning marker themselves ("## \u26a0 Key Risks ...").
             The standard PDF fonts have no U+26A0, so the marker is drawn: a small amber triangle
             with a white exclamation mark, then the title without the character. */
          const raw = String(op.text || '');
          const warned = op.amber || /^[\u26A0\uFE0F]/.test(raw);
          const title = raw.replace(/^[\u26A0\uFE0F\s]+/, '');
          ensure(46);
          if (warned) {
            pdf.setFillColor(COLORS.amberBg[0], COLORS.amberBg[1], COLORS.amberBg[2]);
            pdf.rect(M, y - 4, CONTENT_W, 22, 'F');
            pdf.setFillColor(COLORS.amber[0], COLORS.amber[1], COLORS.amber[2]);
            pdf.rect(M, y - 4, 3, 22, 'F');
            color(COLORS.amber);
          } else color(COLORS.ink);
          let tx = M;
          if (warned) {
            const cx = M + 12, cy = y + 7;
            pdf.setFillColor(COLORS.amber[0], COLORS.amber[1], COLORS.amber[2]);
            pdf.triangle(cx, cy - 7.2, cx - 7, cy + 5.6, cx + 7, cy + 5.6, 'F');
            pdf.setTextColor(255, 255, 255);
            pdf.setFont(F.latin, 'bold');
            pdf.setFontSize(7.6);
            pdf.text('!', cx, cy + 3.4, { align: 'center' });
            tx = M + 24;
          }
          const st = setFont(size, true, hasHebrew(title));
          color(warned ? COLORS.amber : COLORS.ink);
          pdf.text(title, hasHebrew(title) ? right : tx, y + 12, textOpts(st));
          y += 27;
          break;
        }
        case 'p': {
          const size = op.lead ? 10.4 : 10.2;
          if (op.lead) {
            const before = y;
            paragraph(op.runs, size, { indent: 10, color: [34, 34, 34] });
            const h = y - before;
            pdf.setDrawColor(212, 212, 212);
            pdf.setLineWidth(1.6);
            pdf.line(M, before - size + 1, M, before - size + 1 + h - 4);
            y += 6;
          } else {
            paragraph(op.runs, size, {});
            y += 7;
          }
          break;
        }
        case 'ul': {
          const size = 10.2;
          (op.items || []).forEach(item => {
            const before = y;
            ensure(size * 1.5);
            pdf.setFillColor(COLORS.ink[0], COLORS.ink[1], COLORS.ink[2]);
            pdf.circle(M + 5, y - size * 0.34, 1.5, 'F');
            paragraph(item, size, { indent: 16 });
            y += 4;
          });
          y += 3;
          break;
        }
        case 'rule': {
          ensure(20);
          y += 8;
          pdf.setDrawColor(COLORS.rule[0], COLORS.rule[1], COLORS.rule[2]);
          pdf.setLineWidth(0.9);
          pdf.line(M, y, right, y);
          y += 14;
          break;
        }
        case 'hold': {
          ensure(20);
          const st = setFont(9.4, true, hasHebrew(op.text));
          color(COLORS.ink);
          pdf.text(String(op.text), hasHebrew(op.text) ? right : M, y + 6, textOpts(st));
          y += 16;
          break;
        }
        case 'note': {
          /* one muted line: the thesis, or the catalyst line */
          const size = 9.2;
          const st = setFont(size, false, hasHebrew(op.text));
          const lines = pdf.splitTextToSize(String(op.text), CONTENT_W);
          lines.slice(0, 2).forEach(ln => {
            ensure(size * 1.4);
            color([102, 102, 102]);
            pdf.text(ln, st.rtl ? right : M, y + size, textOpts(st));
            y += size * 1.4;
          });
          y += 3;
          break;
        }
        case 'table': {
          /* a compact grid: header bold, numeric columns right-aligned, the first column kept narrow so
             the table reads on a phone-sized page. Cell text wraps; rows never split across pages. */
          const head = op.head || [], rows = op.rows || [], numeric = op.numeric || [];
          const cols = head.length;
          if (!cols) break;
          const first = Math.min(CONTENT_W * 0.42, 150);
          const rest = (CONTENT_W - first) / Math.max(1, cols - 1);
          const widths = head.map((_, i) => (i === 0 ? first : rest));
          const pad = 4, size = 8.6, lh = size * 1.28;
          const drawRow = (cells, bold, fill) => {
            /* a cell is a run list (the same inline renderer the screen uses): join its text */
            const textOf = c => Array.isArray(c) ? c.map(r => (r && r.text != null ? r.text : '')).join('') : String(c == null ? '' : c);
            const wrapped = cells.map((c, i) => pdf.splitTextToSize(textOf(c), widths[i] - pad * 2));
            const h = Math.max.apply(null, wrapped.map(w => w.length)) * lh + pad * 1.6;
            ensure(h + 4);
            let x = M;
            if (fill) { pdf.setFillColor(fill[0], fill[1], fill[2]); pdf.rect(M, y, CONTENT_W, h, 'F'); }
            wrapped.forEach((linesArr, i) => {
              const st = setFont(size, bold, false);
              color(bold ? [34, 34, 34] : [51, 51, 51]);
              linesArr.forEach((ln, li) => {
                /* the header shares its column's alignment: headings sit over their numbers */
                const tx = numeric[i] ? x + widths[i] - pad : x + pad;
                pdf.text(ln, tx, y + size + li * lh, Object.assign({}, textOpts(st), numeric[i] ? { align: 'right' } : {}));
              });
              x += widths[i];
            });
            y += h;
            pdf.setDrawColor(228, 228, 228); pdf.setLineWidth(0.4);
            pdf.line(M, y, right, y);
          };
          drawRow(head, true, [244, 246, 250]);
          rows.forEach(r => drawRow(r, false, null));
          y += 18;
          break;
        }
        case 'disc': {
          const size = 8.8;
          const st = setFont(size, false, hasHebrew(op.text));
          const lines = pdf.splitTextToSize(String(op.text), CONTENT_W);
          lines.forEach(ln => {
            ensure(size * 1.35);
            color([68, 68, 68]);
            pdf.text(ln, st.rtl ? right : M, y + size, textOpts(st));
            y += size * 1.35;
          });
          y += 4;
          break;
        }
        default: break;
      }
    });

    /* footers last, so every page carries the export date and the page count */
    const total = pdf.getNumberOfPages();
    const today = exportDate(new Date());
    for (let p = 1; p <= total; p++) {
      pdf.setPage(p);
      const fy = PAGE_H - 34;
      pdf.setDrawColor(216, 216, 216);
      pdf.setLineWidth(0.5);
      pdf.line(M, fy - 10, right, fy - 10);
      pdf.setFont(F.latin, 'normal');
      pdf.setFontSize(7.8);
      pdf.setTextColor(119, 119, 119);
      pdf.text('Exported on ' + today + ' \u00b7 ' + FOOTER_TEXT, M, fy);
      pdf.text('Page ' + p + ' of ' + total, right, fy, { align: 'right' });
    }
    return pdf;
  }

  function generate(spec) {
    return Promise.all([model(spec), loadEngine()]).then(([doc, jsPDF]) => {
      const needFont = hasHebrew(JSON.stringify(doc.ops));
      return (needFont ? loadFont() : Promise.resolve(null)).then(fontB64 => {
        const pdf = buildPdf(jsPDF, doc, fontB64);
        const blob = pdf.output('blob');
        const file = new File([blob], doc.fileName, { type: 'application/pdf' });
        return { blob, file, fileName: doc.fileName, kind: doc.kind, label: doc.label || '' };
      });
    });
  }

  /* ------------------------------------------------------------------ delivery */
  function download(entry) {
    const url = URL.createObjectURL(entry.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = entry.fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 8000);
  }
  function shareEntry(entry) {
    if (navigator.share && navigator.canShare && navigator.canShare({ files: [entry.file] })) {
      return navigator.share({ files: [entry.file], title: entry.fileName }).then(function () { return 'shared'; });
    }
    return Promise.resolve('unavailable');
  }

  /* ------------------------------------------------------------------ v522: diagnostics */
  /* Every export records the branch it took. This is what answers "why did the share sheet not open on my
     phone": the record names the branch and the error, instead of us inferring it from the symptom.
     Kept in localStorage (last 20), printed to the console, and shown by the bug-report sheet. */
  const DIAG_KEY = 'portfolioTracker.pdfDiag.v1', DIAG_MAX = 5;
  /* The local debug flag. The installed app has no URL bar and no console, so it is reachable on the phone
     by a long press (0.9s) on any export button; a toast confirms the state. ?pdfdebug=1 and the
     localStorage key still work on the web. The ring is written either way; ExportPdf.diag() returns it. */
  const DEBUG_KEY = 'portfolioTracker.pdfDebug', HOLD_MS = 900;
  const diagDebug = () => {
    try { return localStorage.getItem(DEBUG_KEY) === '1' || /[?&]pdfdebug=1/.test(location.search); }
    catch (_) { return false; }
  };
  function toggleDebug() {
    let next = true;
    try { next = localStorage.getItem(DEBUG_KEY) !== '1'; localStorage.setItem(DEBUG_KEY, next ? '1' : '0'); } catch (_) {}
    notify(next ? 'PDF diagnostics on' : 'PDF diagnostics off');
    return next;
  }
  function diagRead() {
    try { const v = JSON.parse(localStorage.getItem(DIAG_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (_) { return []; }
  }
  /* One short line for the bug-report form: time, section, route, and the error if there was one.
     No portfolio data. */
  function diagLine() {
    const list = diagRead();
    const last = list[list.length - 1];
    if (!last) return '';
    const t = (function () {
      try {
        const d = new Date(last.at);
        if (!isFinite(d.getTime())) return '';
        return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
      } catch (_) { return ''; }
    })();
    const parts = ['PDF:', t, last.kind || '', last.route || last.branch || '', last.error || ''];
    /* v524: the app wrapper has no web permission at all, so the line has to name the native one */
    if (last.native) parts.push('native-perm=' + (last.nativePermission || 'unknown'));
    else if (last.permission && last.permission !== 'granted') parts.push('web-perm=' + last.permission);
    return parts.filter(Boolean).join(' ').trim();
  }
  function diagAdd(rec) {
    if (!rec.at) rec.at = new Date().toISOString();
    try {
      const list = diagRead(); list.push(rec);
      while (list.length > DIAG_MAX) list.shift();
      localStorage.setItem(DIAG_KEY, JSON.stringify(list));
    } catch (_) {}
    try { console.info('export-pdf diag', rec); } catch (_) {}
    if (diagDebug()) { try { notify('PDF: ' + (rec.branch || 'start') + (rec.error ? ' (' + rec.error + ')' : '') + (rec.buildMs != null ? ' · ' + rec.buildMs + 'ms' : '')); } catch (_) {} }
  }

  /* ------------------------------------------------------------------ v522: the cached file */
  /* The PDF is stored in Cache Storage under a same-origin URL, so the viewer page can open it later without
     a server. At most PDF_KEEP files are kept; the oldest is dropped first. */
  const PDF_CACHE = 'savage-pdf-v1', PDF_DIR = '__pdf/', PDF_KEEP = 5;
  const pdfUrl = name => new URL('./' + PDF_DIR + encodeURIComponent(name), location.href).href;
  function cachePdf(entry) {
    if (!(g.caches && g.caches.open)) return Promise.resolve(null);
    const url = pdfUrl(entry.fileName);
    return g.caches.open(PDF_CACHE).then(cache =>
      cache.put(new Request(url), new Response(entry.blob, { headers: { 'Content-Type': 'application/pdf' } }))
        .then(() => cache.keys())
        .then(keys => {
          const mine = keys.filter(r => String(r.url).indexOf('/' + PDF_DIR) >= 0);
          const drop = mine.slice(0, Math.max(0, mine.length - PDF_KEEP));
          return Promise.all(drop.map(r => cache.delete(r)));
        })
        .then(() => url)
    ).catch(() => null);
  }

  /* ------------------------------------------------------------------ v522: the local notification */
  /* Only shown when the permission is already granted: the export never triggers a permission prompt.
     The tag prefix keeps these apart from push notifications, and data.type routes the click. */
  /* v524: inside the Android wrapper there is no Notification API and no service worker, so the same alert
     has to go through the bridge the app already uses for its own alerts: window.SavageNative. The rule is
     unchanged - never prompt on an export, only use a permission that is already granted. */
  const nativeBridge = () => {
    const sn = g.SavageNative;
    return sn && typeof sn.notify === 'function' ? sn : null;
  };
  const nativePerm = sn => {
    try { return String(sn && typeof sn.permission === 'function' ? sn.permission() : 'unknown'); }
    catch (_) { return 'error'; }
  };
  /* the app's own base URL, the one its alert links are built from */
  const appScope = () => {
    try { return new URL('./', location.href).href; } catch (_) { return String(location.href || '').split('?')[0]; }
  };
  const readyBody = entry => (entry.kind === 'gap' ? entry.label + ' - The Gap review. Tap to open.'
    : entry.label + ' - Tap to open.');
  /* Where to turn them on, on the phone that is running the app. Wording is a proposal for Ori. */
  const isHe = () => { try { return !!(g.I18n && g.I18n.language === 'he'); } catch (_) { return false; } };
  const permissionHint = () => (isHe()
    ? 'הקובץ נשמר. ההתראות כבויות: הפעל אותן בהגדרות > אפליקציות > Savage Tracker > התראות.'
    : 'Saved. Notifications are off: turn them on in Settings > Apps > Savage Tracker > Notifications.');
  const failedHint = () => (isHe()
    ? 'הקובץ נשמר. לא הצלחתי להציג התראה.'
    : 'Saved. The alert could not be shown.');
  const settingsLabel = () => (isHe() ? 'הגדרות' : 'Settings');
  /* v524: the plain toast cannot carry a button, and the app wrapper can open the system notification
     settings itself, so this is a one-line toast with a single action. */
  function notifyAction(text, label, onTap) {
    try {
      let el = document.getElementById('export-pdf-act');
      if (!el) {
        el = document.createElement('div');
        el.id = 'export-pdf-act';
        el.setAttribute('role', 'status');
        el.style.cssText = 'position:fixed;left:12px;right:12px;bottom:16px;z-index:2147483000;background:#111827;color:#f9fafb;' +
          'font:13px/1.45 system-ui,sans-serif;padding:12px 14px;border-radius:12px;box-shadow:0 6px 20px rgba(0,0,0,.35);' +
          'display:flex;gap:10px;align-items:center;justify-content:space-between';
        document.body.appendChild(el);
      }
      el.textContent = '';
      const span = document.createElement('span');
      span.textContent = text;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = label;
      btn.style.cssText = 'flex:0 0 auto;border:0;border-radius:9px;padding:8px 12px;background:#3b82f6;color:#fff;font:inherit;font-weight:700';
      btn.addEventListener('click', function () {
        try { el.remove(); } catch (_) {}
        try { onTap(); } catch (_) {}
      });
      el.appendChild(span); el.appendChild(btn);
      setTimeout(function () { try { el.remove(); } catch (_) {} }, 12000);
    } catch (_) {}
  }

  function notifyReady(entry, url) {
    const sn = nativeBridge();
    if (sn) {
      if (nativePerm(sn) !== 'granted') return Promise.resolve('no-permission');
      /* an absolute URL on the app's own host: the wrapper keeps those as they are and falls back to the
         app root for anything else. No "al" parameter - that shape is reserved for the alert inbox. */
      const viewerUrl = new URL('pdf-view.html?f=' + encodeURIComponent(entry.fileName), location.href).href;
      let shown = false;
      try { shown = sn.notify('PDF ready', readyBody(entry), viewerUrl, 'pdf:' + entry.fileName) !== false; }
      catch (_) { shown = false; }
      return Promise.resolve(shown ? 'native' : 'native-failed');
    }
    if (!g.Notification || g.Notification.permission !== 'granted') return Promise.resolve('no-permission');
    if (!navigator.serviceWorker || !navigator.serviceWorker.ready) return Promise.resolve('no-sw');
    return navigator.serviceWorker.ready.then(reg => reg.showNotification('PDF ready', {
      body: readyBody(entry), tag: 'pdf:' + entry.fileName, renotify: false,
      icon: 'icon-192.png?v=33', badge: 'badge-mono-96.png',
      data: { type: 'pdf', file: entry.fileName, url: './pdf-view.html?f=' + encodeURIComponent(entry.fileName) }
    }).then(() => 'shown')).catch(() => 'failed');
  }

  function notify(text) {
    try { if (typeof g.toast === 'function') { g.toast(text); return; } } catch (_) {}
    let el = document.getElementById('export-pdf-msg');
    if (!el) {
      el = document.createElement('div');
      el.id = 'export-pdf-msg';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;left:12px;right:12px;bottom:16px;z-index:2147483000;background:#111827;color:#f9fafb;' +
        'font:13px/1.4 system-ui,sans-serif;padding:10px 14px;border-radius:12px;text-align:center;box-shadow:0 6px 20px rgba(0,0,0,.35)';
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.hidden = false;
    clearTimeout(el.__t);
    el.__t = setTimeout(function () { el.hidden = true; }, 4000);
  }

  /* ------------------------------------------------------------------ busy state */
  const BUSY_CSS = '.gp-export[aria-busy="true"],.fn-export[aria-busy="true"]{opacity:.45;pointer-events:none;cursor:progress}' +
    /* the icon keeps the size the mockups approved; the tap target grows to 44px around it */
    '.gp-export,.fn-export{position:relative}' +
    '.gp-export::after,.fn-export::after{content:"";position:absolute;inset:-5px;min-width:44px;min-height:44px;margin:auto}';
  function busyCss() {
    if (document.getElementById('export-pdf-busy-css')) return;
    const st = document.createElement('style');
    st.id = 'export-pdf-busy-css';
    st.textContent = BUSY_CSS;
    document.head.appendChild(st);
  }
  function setBusy(btn, on, label) {
    if (!btn) return;
    busyCss();
    if (on) {
      btn.setAttribute('aria-busy', 'true');
      if (label) { btn.dataset.prevLabel = btn.getAttribute('aria-label') || ''; btn.setAttribute('aria-label', label); }
    } else {
      btn.removeAttribute('aria-busy');
      if (btn.dataset.prevLabel) { btn.setAttribute('aria-label', btn.dataset.prevLabel); delete btn.dataset.prevLabel; }
    }
  }

  /* ------------------------------------------------------------------ export flow */
  /* One tap (v522): if the file is already built, the tap shares it synchronously. If it is not, the tap
     builds it, stores it in Cache Storage, shows the "PDF ready" notification, and the file is opened from
     there - share() is never called after an await. */
  const ready = new Map();       // kind:id -> { blob, file, fileName, kind, label }
  const building = new Map();    // kind:id -> promise

  function specFromButton(btn) {
    const kind = btn.getAttribute('data-export-pdf');
    if (kind === 'gap') return { kind: 'gap', id: btn.getAttribute('data-export-id') || '' };
    const reader = btn.closest('.fn-reader');
    const article = reader && reader.querySelector('[data-article-id]');
    const tab = btn.closest('#tab-frontier') ? 'frontier' : 'footnote';
    return { kind: tab, id: article ? article.getAttribute('data-article-id') : '' };
  }

  function ensurePdf(spec) {
    const key = spec.kind + ':' + spec.id;
    const have = ready.get(key);
    if (have) return Promise.resolve(have);
    const inflight = building.get(key);
    if (inflight) return inflight;
    const p = generate(spec).then(function (res) {
      ready.set(key, res);
      building.delete(key);
      return res;
    }, function (err) {
      building.delete(key);
      throw err;
    });
    building.set(key, p);
    return p;
  }

  /* v522: share() is only ever called synchronously inside the tap, with a file that already exists. If the
     file is not ready at tap time the tap goes to the save + notification path; it never waits for the build
     and then calls share() after an await, which is what Android rejects (the v515 failure). */
  function saveAndTell(entry, diag) {
    return cachePdf(entry).then(url => {
      diag.url = url;
      return notifyReady(entry, url);
    }).then(branch => {
      /* 'shown' is the browser path, 'native' the app wrapper's bridge: both mean the alert is up */
      const told = branch === 'shown' || branch === 'native';
      diag.notify = branch;
      diag.route = told ? 'save+notify' : 'fallback';
      diag.branch = told ? (branch === 'native' ? 'saved+notified-native' : 'saved+notified') : 'saved+download';
      diagAdd(diag);
      if (!told) {
        download(entry);
        const sn = nativeBridge();
        const canOpenSettings = !!(sn && typeof sn.openSettings === 'function');
        if (branch === 'no-permission') {
          if (canOpenSettings) notifyAction(permissionHint(), settingsLabel(), () => sn.openSettings());
          else notify(permissionHint());
        } else if (branch === 'native-failed' && canOpenSettings) {
          notifyAction(failedHint(), settingsLabel(), () => sn.openSettings());
        } else notify('Saved to Downloads');
      }
    }).catch(err => {
      diag.route = 'fallback';
      diag.branch = 'save-failed';
      diag.error = String(err && err.name || err);
      diagAdd(diag);
      download(entry);
      notify('Saved to Downloads');
    });
  }
  function hand(btn, entry, shareNow, diag) {
    const finish = function () { setBusy(btn, false); };
    if (!shareNow) {
      diag.shareAttempted = false;
      saveAndTell(entry, diag).then(finish, finish);
      return;
    }
    diag.shareAttempted = true;
    diag.canShare = (typeof navigator.canShare === 'function') ? !!navigator.canShare({ files: [entry.file] }) : null;
    shareEntry(entry).then(function (res) {
      if (res === 'shared') { diag.route = 'share'; diag.branch = 'shared'; diagAdd(diag); finish(); return; }
      /* the share sheet is not available: the same record continues into the save + notify route */
      diag.branch = 'share-unavailable';
      saveAndTell(entry, diag).then(finish, finish);
    }).catch(function (err) {
      if (err && err.name === 'AbortError') {   // the user closed the share sheet: nothing else to do
        diag.route = 'share'; diag.branch = 'share-cancelled'; diagAdd(diag); finish(); return;
      }
      diag.branch = 'share-error';
      diag.error = (err && err.name ? err.name : 'Error') + (err && err.message ? ': ' + err.message : '');
      saveAndTell(entry, diag).then(finish, finish);
    });
  }

  /* a long press on an export button toggles the diagnostics instead of exporting */
  let holdTimer = null, suppressClick = false;
  document.addEventListener('pointerdown', function (ev) {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-export-pdf]') : null;
    if (!btn) return;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(function () { suppressClick = true; toggleDebug(); }, HOLD_MS);
  }, true);
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (t) {
    document.addEventListener(t, function () { clearTimeout(holdTimer); }, true);
  });

  document.addEventListener('click', function (ev) {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-export-pdf]') : null;
    if (!btn) return;
    if (suppressClick) { suppressClick = false; ev.preventDefault(); return; }   // the long press already acted
    ev.preventDefault();
    if (btn.getAttribute('aria-busy') === 'true') return;     // one export per tap
    const spec = specFromButton(btn);
    if (!spec || !spec.id) { notify('Export PDF is not available right now.'); return; }

    const key = spec.kind + ':' + spec.id;
    const have = ready.get(key);
    setBusy(btn, true);
    const cap = setTimeout(function () { setBusy(btn, false); }, BUSY_MS);
    const diag = {
      at: new Date().toISOString(), kind: spec.kind, id: spec.id, hadReady: !!have,
      shareApi: typeof navigator.share, canShareApi: typeof navigator.canShare,
      permission: (g.Notification && g.Notification.permission) || 'none',
      native: !!nativeBridge(),
      nativePermission: nativeBridge() ? nativePerm(nativeBridge()) : ''
    };

    if (have) {
      clearTimeout(cap);
      diag.buildMs = 0;
      hand(btn, have, true, diag);        // share() is called inside the click, synchronously
      return;
    }
    const t0 = Date.now();
    ensurePdf(spec).then(function (entry) {
      clearTimeout(cap);
      diag.buildMs = Date.now() - t0;
      hand(btn, entry, false, diag);      // built after the tap: save + notify, never share after an await
    }).catch(function (err) {
      diag.route = 'fallback'; diag.branch = 'build-failed';
      diag.error = (err && err.name ? err.name : 'Error') + (err && err.message ? ': ' + err.message : '');
      diagAdd(diag);
      clearTimeout(cap);
      setBusy(btn, false);
      console.warn('export-pdf', err);
      notify('Could not create the PDF: ' + (err && err.message ? err.message : 'unknown error'));
    });
  }, true);

  /* warm the data and the engine when a review or an article is opened */
  document.addEventListener('click', function (ev) {
    const t = ev.target;
    if (!t || !t.closest) return;
    const card = t.closest('[data-gap-review]');
    if (card) { prefetch({ kind: 'gap', id: card.getAttribute('data-gap-review') }); return; }
    const art = t.closest('[data-fn-id]');
    if (art) {
      const tab = art.closest('#tab-frontier') ? 'frontier' : 'footnote';
      prefetch({ kind: tab, id: art.getAttribute('data-fn-id') });
    }
  }, true);

  g.ExportPdf = {
    generate,
    prefetch,
    /* test helpers: they do the work without a tap */
    prepare: spec => ensurePdf(spec),
    blobFor: spec => ensurePdf(spec).then(r => r.blob),
    fileFor: spec => ensurePdf(spec).then(r => r.file),
    isReady: spec => ready.has(spec.kind + ':' + spec.id),
    fileNameFor: spec => model(spec).then(m => m.fileName),
    get engineLoaded() { return !!engine; },
    disclosureText: HOLD_DISCLOSURE,
    fairRange: fairRange,
    fairNum: fairNum,
    gapRangeSuffix: gapRangeSuffix,
    diag: diagRead,
    diagLine: diagLine,
    /* test helpers: the notification decision itself, without a tap */
    notifyReady: notifyReady,
    permissionHint: permissionHint,
    failedHint: failedHint,
    settingsLabel: settingsLabel,
    notifyAction: notifyAction,
    nativePermission: () => { const sn = nativeBridge(); return sn ? nativePerm(sn) : ''; },
    toggleDebug: toggleDebug,
    debugOn: diagDebug,
    diagClear: () => { try { localStorage.removeItem(DIAG_KEY); } catch (_) {} return true; },
    cacheName: PDF_CACHE, pdfUrl: pdfUrl
  };
})(window);
