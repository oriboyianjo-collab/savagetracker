/* Export PDF (v512) — print-ready A4 documents for The Gap, The Footnote and Frontier.
   Primary path: build the document into #export-root, set document.title to the suggested file name,
   call window.print(), then restore the title and the review's section state.
   Fallback: if the print sheet does not open (no beforeprint/afterprint, no print media match and no
   visibility change within PRINT_PROBE_MS), open the same document as a print-ready URL
   (#export=<kind>:<id>) in a new window. Inside a Trusted Web Activity that hands off to Chrome, which
   prints the same document and calls print() on load.
   Force the fallback: localStorage 'portfolioTracker.exportPdfFallback' = '1' (or ExportPdf.setFallback(true)).
   No dependencies, no data of its own: the review text comes from the ideas repo, the journal text from
   footnote.json / frontier.json, and the legal strings from the app's own English dictionary. */
(function (g) {
  'use strict';

  const CSS_ID = 'export-pdf-css';
  const ROOT_ID = 'export-root';
  const FALLBACK_KEY = 'portfolioTracker.exportPdfFallback';
  const TWA_KEY = 'portfolioTracker.exportPdfTwa';     // the installed app cannot open a print sheet itself
  const MEMO_TTL = 5 * 60e3;                            // reuse a document built moments ago
  const BUSY_MS = 10000;                                // a tap is never busy longer than this
  const GAP_BASE_DEFAULT = 'https://oriboyianjo-collab.github.io/savagetracker-ideas/';
  const PRINT_PROBE_MS = 2200;      // how long we wait for any sign that the print sheet opened
  const PRINT_SAFETY_MS = 60000;    // never leave the app in print state longer than this
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const HOLD_FALLBACK = {
    held: 'The author holds this stock',
    not_held: 'The author does not hold this stock',
    unverified: 'Holdings: unverified'
  };

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /* English string for an app translation id, whatever the app language is right now */
  const EN = (id, fallback) => {
    try {
      if (g.I18n && typeof g.I18n.en === 'function') {
        const v = g.I18n.en(id);
        if (v) return v;
      }
    } catch (_) {}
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
  /* short slug for the journal file names: the first three words, letters and digits only */
  function slug(title) {
    const words = String(title || '')
      .replace(/\([^)]*\)/g, ' ')          // drop parentheticals such as a ticker in brackets
      .replace(/[^A-Za-z0-9.\s]+/g, ' ')     // keep dots inside a token, so "Z.ai" stays one word
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 3)
      .map(w => w.replace(/\./g, '').toLowerCase())
      .filter(Boolean);
    return words.join('-').slice(0, 48) || 'article';
  }

  const memo = new Map();                 // url -> { at, value } for data already fetched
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

  /* ------------------------------------------------------------------ markdown */
  /* The Gap parses its Markdown in the-gap.js (GapCore.mdToSections); reuse it so the PDF shows
     exactly what the app shows. The journal bodies use the same subset. */
  function docOf(markdown) {
    const core = g.GapCore;
    if (core && typeof core.mdToSections === 'function') return core.mdToSections(String(markdown || ''));
    const blocks = [{ t: 'p', html: esc(String(markdown || '').trim()) }];
    return { intro: blocks, sections: [] };
  }
  /* GapCore's Markdown parser handles links but not emphasis; the journal bodies use **bold**. */
  const emphasis = html => String(html || '').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  function blockHtml(b) {
    if (!b) return '';
    if (b.t === 'ul') return '<ul>' + (b.items || []).map(i => '<li>' + emphasis(i) + '</li>').join('') + '</ul>';
    if (b.t === 'quote') return '<blockquote>' + emphasis(b.html) + '</blockquote>';
    return '<p>' + emphasis(b.html) + '</p>';
  }
  const blocksHtml = list => (list || []).map(blockHtml).join('');
  function sectionsHtml(doc) {
    return (doc.sections || []).map(s =>
      '<section class="exp-sec' + (s.amber ? ' amber' : '') + '"><h2>' + esc(s.title) + '</h2>' +
      (blocksHtml(s.blocks) || '<p>&nbsp;</p>') + '</section>').join('');
  }

  /* ------------------------------------------------------------------ documents */
  function brand(what) {
    return '<div class="exp-brand">Savage Tracker &middot; <b>' + esc(what) + '</b></div>';
  }

  function gapDocument(e, doc) {
    const status = EN('gap-' + ({ active: '01', invalidated: '02', closed: '03' }[e.status] || '01'), e.status);
    const conf = EN('gap-' + ({ low: '40', medium: '41', 'medium-high': '42', high: '43' }[e.confidence] || '44'), e.confidence);
    const hold = EN('gap-' + ({ held: '45', not_held: '46', unverified: '47' }[e.holdings_disclosure] || '47'), HOLD_FALLBACK[e.holdings_disclosure] || HOLD_FALLBACK.unverified);
    const disclaimer = EN('gap-08', 'Auto-generated by Savage Tracker \u00b7 prices delayed \u00b7 research, not investment advice');
    const gapTxt = (e.gap_pct > 0 ? '+' : '') + Number(e.gap_pct).toFixed(1) + '%';
    const nums = (e.key_numbers || []).map(k => '<div><span class="lab">' + esc(k.label) + '</span><span class="val">' + esc(k.value) + '</span></div>').join('');
    const meta = [e.ticker, e.exchange, e.currency, (EN('gap-28', 'Published') + ' ' + niceDate(e.published_at)), ('Status ' + status)]
      .filter(Boolean).map(esc).join(' &middot; ');
    return '<div class="exp-page">' +
      brand('The Gap') +
      '<p class="exp-kicker">' + esc(EN('gap-27', 'Valuation review')) + '</p>' +
      '<h1 class="exp-h1">' + esc(e.ticker) + ' &middot; ' + esc(e.name) + '</h1>' +
      '<p class="exp-meta"><span class="exp-tick">' + esc(e.ticker) + '</span>' + meta + '</p>' +
      '<div class="exp-kv"><table>' +
        '<tr><td class="l">' + esc(EN('gap-06', 'Price at publication')) + '</td><td class="v">' + Number(e.price).toFixed(2) + '</td></tr>' +
        '<tr><td class="l">' + esc(EN('gap-07', 'Fair value')) + '</td><td class="v">' + Number(e.fair).toFixed(2) +
          (e.method ? '<span class="sub">' + esc(e.method) + '</span>' : '') + '</td></tr>' +
        '<tr><td class="l">Gap</td><td class="v exp-up">' + esc(gapTxt) + '</td></tr>' +
        '<tr><td class="l">Confidence</td><td class="v">' + esc(conf) + '</td></tr>' +
        (e.horizon ? '<tr><td class="l">Horizon</td><td class="v">' + esc(e.horizon) + '</td></tr>' : '') +
      '</table></div>' +
      (nums ? '<h2 class="exp-knum">' + esc(EN('gap-31', 'Key numbers at publication')) + '</h2><div class="exp-nums">' + nums + '</div>' : '') +
      (doc.intro && doc.intro.length ? '<div class="exp-lead">' + blocksHtml(doc.intro) + '</div>' : '') +
      '<div class="exp-body">' + sectionsHtml(doc) + '</div>' +
      '<div class="exp-rule"></div>' +
      '<p class="exp-hold">' + esc(hold) + '</p>' +
      '<p class="exp-disc">' + esc(disclaimer) + '</p>' +
      '</div>';
  }

  function journalDocument(kind, item) {
    const title = kind === 'frontier' ? 'Frontier' : 'The Footnote';
    const disc = g.JOURNAL_DISCLOSURE && g.JOURNAL_DISCLOSURE[kind] && g.JOURNAL_DISCLOSURE[kind].en;
    const discText = (disc && disc.full) || '';
    const doc = docOf(item.body);
    const meta = [item.ticker, niceDate(item.date), item.time, (item.readMinutes ? item.readMinutes + ' min read' : ''), item.author]
      .filter(Boolean).map(esc).join(' &middot; ');
    return '<div class="exp-page">' +
      brand(title) +
      (item.category ? '<p class="exp-kicker">' + esc(item.category) + '</p>' : '') +
      '<h1 class="exp-h1">' + esc(item.title) + '</h1>' +
      '<p class="exp-meta">' + (item.ticker ? '<span class="exp-tick">' + esc(item.ticker) + '</span>' : '') + meta + '</p>' +
      (item.summary ? '<div class="exp-lead"><p>' + esc(item.summary) + '</p></div>' : '') +
      '<div class="exp-body">' + blocksHtml(doc.intro) + sectionsHtml(doc) + '</div>' +
      '<div class="exp-rule"></div>' +
      (discText ? '<p class="exp-disc">' + esc(discText) + '</p>' : '') +
      '</div>';
  }

  /* ------------------------------------------------------------------ data */
  function gapBase() { return g.GAP_IDEAS_BASE || GAP_BASE_DEFAULT; }

  function loadGap(id) {
    return fetchJSON(gapBase() + 'index.json').then(raw => {
      const list = Array.isArray(raw) ? raw : [];
      const found = list.filter(o => o && String(o.id) === String(id))[0];
      if (!found) throw new Error('review not found: ' + id);
      const cleaned = g.GapCore && g.GapCore.cleanEntry ? g.GapCore.cleanEntry(found) : { entry: found };
      const e = cleaned.entry;
      if (!e) throw new Error('review is not displayable: ' + id);
      const path = (e.files && e.files.en) || ('reviews/' + id + '.md');
      return fetchText(gapBase() + path).then(md => ({
        kind: 'gap',
        entry: e,
        html: gapDocument(e, docOf(md)),
        fileName: 'TheGap_' + e.ticker + '_' + isoDate(e.published_at) + '.pdf'
      }));
    });
  }

  function loadJournal(kind, id) {
    const file = kind === 'frontier' ? 'frontier.json' : 'footnote.json';
    return fetchJSON(file).then(data => {
      const items = (data && Array.isArray(data.items)) ? data.items : [];
      const item = items.filter(it => it && String(it.id) === String(id))[0];
      if (!item) throw new Error('article not found: ' + id);
      return {
        kind,
        item,
        html: journalDocument(kind, item),
        fileName: (kind === 'frontier' ? 'Frontier_' : 'TheFootnote_') + isoDate(item.date) + '_' + slug(item.title) + '.pdf'
      };
    });
  }

  function build(spec) {
    if (!spec || !spec.id) return Promise.reject(new Error('nothing to export'));
    const key = 'doc ' + spec.kind + ':' + spec.id;
    const hit = memoGet(key);
    if (hit) return hit;
    const p = spec.kind === 'gap' ? loadGap(spec.id) : loadJournal(spec.kind, spec.id);
    memoPut(key, p);
    p.catch(() => memo.delete(key));
    return p;
  }

  /* warm the document as soon as a review or an article is opened, so an export does not wait */
  function prefetch(spec) { try { build(spec).catch(() => {}); } catch (_) {} }

  /* ------------------------------------------------------------------ styles */
  function ensureCss() {
    const old = document.getElementById(CSS_ID);
    if (old) old.remove();
    const date = exportDate(new Date());
    const css = `
@page{size:A4;margin:17mm 15mm 21mm;
  @bottom-left{content:"Exported on ${date} · Figures are as of publication, not live";font:8pt/1.3 Arial,Helvetica,sans-serif;color:#777;vertical-align:top;padding-top:3mm;border-top:.5pt solid #d8d8d8}
  @bottom-right{content:"Page " counter(page) " of " counter(pages);font:8pt/1.3 Arial,Helvetica,sans-serif;color:#777;vertical-align:top;padding-top:3mm;border-top:.5pt solid #d8d8d8}
}
#${ROOT_ID}{display:none;background:#fff;color:#111;print-color-adjust:exact;-webkit-print-color-adjust:exact;
  font:10.2pt/1.52 "Helvetica Neue",Helvetica,Arial,sans-serif;text-align:left;direction:ltr}
html.export-page #${ROOT_ID}{display:block;max-width:794px;margin:0 auto;padding:22px 20px 40px}
#${ROOT_ID} .exp-brand{font-size:8.6pt;letter-spacing:.14em;text-transform:uppercase;color:#555;border-bottom:1px solid #111;padding-bottom:5px;margin-bottom:14px}
#${ROOT_ID} .exp-brand b{color:#111}
#${ROOT_ID} .exp-kicker{font-size:8.4pt;letter-spacing:.12em;text-transform:uppercase;color:#7a4a00;font-weight:700;margin:0 0 6px}
#${ROOT_ID} h1.exp-h1{font-size:21pt;line-height:1.15;margin:2px 0 6px;letter-spacing:-.01em;color:#111}
#${ROOT_ID} .exp-meta{font-size:9pt;color:#555;margin:0 0 14px}
#${ROOT_ID} .exp-tick{display:inline-block;border:1px solid #bbb;border-radius:3px;padding:1px 5px;font-weight:700;color:#111;margin-right:6px}
#${ROOT_ID} .exp-kv{border-top:1px solid #111;border-bottom:1px solid #111;margin:4px 0 16px}
#${ROOT_ID} .exp-kv table{width:100%;border-collapse:collapse}
#${ROOT_ID} .exp-kv td{padding:7px 0;vertical-align:top;font-size:9.6pt}
#${ROOT_ID} .exp-kv td.l{color:#666;width:34%}
#${ROOT_ID} .exp-kv td.v{font-weight:700}
#${ROOT_ID} .exp-kv tr+tr td{border-top:1px solid #e2e2e2}
#${ROOT_ID} .exp-kv .sub{display:block;font-weight:400;color:#555;font-size:8.8pt;margin-top:2px}
#${ROOT_ID} .exp-up{color:#0a7d3f}
#${ROOT_ID} .exp-knum{font-size:8.6pt;letter-spacing:.12em;text-transform:uppercase;color:#666;margin:0 0 6px;font-weight:700}
#${ROOT_ID} .exp-nums{display:grid;grid-template-columns:1fr 1fr 1fr;border-top:1px solid #e2e2e2;border-left:1px solid #e2e2e2;margin-bottom:18px}
#${ROOT_ID} .exp-nums div{border-right:1px solid #e2e2e2;border-bottom:1px solid #e2e2e2;padding:7px 9px}
#${ROOT_ID} .exp-nums .lab{display:block;font-size:8pt;color:#666;margin-bottom:2px}
#${ROOT_ID} .exp-nums .val{font-size:10.4pt;font-weight:700}
#${ROOT_ID} .exp-lead{border-left:2px solid #d4d4d4;padding-left:10px;margin:0 0 16px}
#${ROOT_ID} .exp-lead p{margin:0 0 6px;font-size:10.4pt;color:#222}
#${ROOT_ID} .exp-body section{margin:0 0 12px;break-inside:auto}
#${ROOT_ID} .exp-body h2{font-size:12.4pt;margin:14px 0 6px;break-after:avoid;break-inside:avoid}
#${ROOT_ID} .exp-sec.amber{border-left:3px solid #c47f00;padding-left:11px;background:#fffdf7}
#${ROOT_ID} .exp-sec.amber h2{color:#8a5600}
#${ROOT_ID} .exp-body p{margin:0 0 8px;orphans:2;widows:2}
#${ROOT_ID} .exp-body ul{margin:0 0 9px;padding-left:16px}
#${ROOT_ID} .exp-body li{margin-bottom:5px}
#${ROOT_ID} .exp-body blockquote{margin:0 0 9px;padding-left:10px;border-left:2px solid #ddd;color:#444}
#${ROOT_ID} a{color:#111;text-decoration:underline;text-decoration-color:#bbb}
#${ROOT_ID} .exp-rule{border-top:1px solid #111;margin:16px 0 10px}
#${ROOT_ID} .exp-hold{font-size:9.4pt;font-weight:700;margin:10px 0 4px}
#${ROOT_ID} .exp-disc{font-size:8.8pt;color:#444;margin:0 0 4px}
#${ROOT_ID} .exp-hint{position:fixed;left:0;right:0;bottom:0;background:#0b1a3a;color:#cfe0ff;font:11px/1.35 system-ui,sans-serif;padding:8px 12px;text-align:center}
#${ROOT_ID} .exp-hint b{color:#fff}
@media print{
  html,body{background:#fff!important}
  html.export-print #${ROOT_ID},html.export-page #${ROOT_ID}{display:block!important;max-width:none;margin:0;padding:0}
  html.export-print body>*:not(#${ROOT_ID}),html.export-page body>*:not(#${ROOT_ID}){display:none!important}
  #${ROOT_ID} .exp-hint{display:none!important}
  /* printing the app itself from the browser menu: keep the text, drop the chrome */
  nav.bottom,.toast,header.top,#sheet,.sheet,.sheet-bg,.sov,.srchOv,.fn-reader-bar,.gp-nav,.gp-tools,.fn-audio,.fn-audio-bar{display:none!important}
  body{background:#fff!important;color:#000!important}
}`;
    const style = document.createElement('style');
    style.id = CSS_ID;
    style.textContent = css;
    document.head.appendChild(style);
  }

  function root() {
    let el = document.getElementById(ROOT_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = ROOT_ID;
      el.setAttribute('dir', 'ltr');
      el.setAttribute('lang', 'en');
      document.body.appendChild(el);
    }
    return el;
  }

  /* ------------------------------------------------------------------ details state */
  /* The print document is built fresh, so its sections are expanded by construction. The on-screen
     review's <details> are expanded too and restored afterwards, so a print started any other way
     (browser menu) also shows every section. */
  function expandDetails() {
    const nodes = [].slice.call(document.querySelectorAll('#gapRoot .gp-secs details'));
    const state = nodes.map(el => ({ el, open: el.hasAttribute('open') }));
    nodes.forEach(el => el.setAttribute('open', ''));
    return function restore() {
      state.forEach(({ el, open }) => { if (open) el.setAttribute('open', ''); else el.removeAttribute('open'); });
    };
  }

  /* ------------------------------------------------------------------ installed app */
  /* A Trusted Web Activity has no print sheet of its own, so there the export opens the print-ready
     page instead. The referrer only says so on the first document of the session, hence the flag. */
  function isInstalledApp() {
    try {
      if (/^android-app:\/\//i.test(document.referrer || '')) {
        try { sessionStorage.setItem(TWA_KEY, '1'); } catch (_) {}
        return true;
      }
      if (sessionStorage.getItem(TWA_KEY) === '1') return true;
    } catch (_) {}
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches &&
          /Android/i.test(navigator.userAgent || '')) return true;
    } catch (_) {}
    return false;
  }
  try { isInstalledApp(); } catch (_) {}

  /* ------------------------------------------------------------------ busy state */
  const BUSY_CSS = '.gp-export[aria-busy="true"],.fn-export[aria-busy="true"]{opacity:.45;pointer-events:none;cursor:progress}';
  function busyCss() {
    if (document.getElementById('export-pdf-busy-css')) return;
    const st = document.createElement('style');
    st.id = 'export-pdf-busy-css';
    st.textContent = BUSY_CSS;
    document.head.appendChild(st);
  }
  function setBusy(btn, on) {
    if (!btn) return;
    busyCss();
    if (on) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy');
  }

  /* ------------------------------------------------------------------ print */
  function forceFallback() {
    try { return localStorage.getItem(FALLBACK_KEY) === '1'; } catch (_) { return false; }
  }

  function exportUrl(spec) {
    /* the colon stays literal: the print-ready page reads it back with the same shape */
    return location.origin + location.pathname + location.search + '#export=' + spec.kind + ':' + spec.id;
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
    el.__t = setTimeout(function () { el.hidden = true; }, 3500);
  }

  /* Opens the print-ready page in a new window. If the browser blocks the popup we say so in the app:
     the app itself has no listener for the export hash, so navigating to it here would do nothing. */
  function openFallback(spec) {
    const url = exportUrl(spec);
    let win = null;
    try { win = window.open(url, '_blank'); } catch (_) { win = null; }
    if (!win) notify('Could not open the print page. Try again.');
    return !!win;
  }

  /* One rule: the document is torn down only when the print sheet is really gone, and the fallback
     opens only when nothing at all suggested that the sheet appeared. Android re-renders pages while
     the sheet is open (paper size changes), so a fixed timer must never clear the document. */
  function printWithFallback(spec, cleanup) {
    if (forceFallback()) { cleanup(); openFallback(spec); return; }
    let signalled = false;      // any sign that the print sheet opened
    let cleaned = false;        // cleanup already ran
    let fellBack = false;
    let safety = null;
    let probe = null;
    const mq = window.matchMedia ? window.matchMedia('print') : null;

    function detach() {
      window.removeEventListener('beforeprint', onBefore);
      window.removeEventListener('afterprint', onAfter);
      document.removeEventListener('visibilitychange', onVis);
      if (mq && mq.removeEventListener) mq.removeEventListener('change', onMq);
      if (safety) clearTimeout(safety);
      if (probe) clearTimeout(probe);
      safety = probe = null;
    }
    function finish() {                 // the sheet is closed (or we gave up): restore the app
      if (cleaned) return;
      cleaned = true;
      detach();
      cleanup();
    }
    function onBefore() { signalled = true; }
    function onAfter() { signalled = true; finish(); }
    function onVis() {
      if (document.visibilityState === 'hidden') signalled = true;   // Android backgrounds the page behind the sheet
      else finish();                                                 // back in the app, so the sheet is gone
    }
    function onMq(ev) { if (ev.matches) signalled = true; }

    window.addEventListener('beforeprint', onBefore);
    window.addEventListener('afterprint', onAfter);
    document.addEventListener('visibilitychange', onVis);
    if (mq && mq.addEventListener) mq.addEventListener('change', onMq);
    safety = setTimeout(finish, PRINT_SAFETY_MS);

    try { window.print(); } catch (_) {}

    probe = setTimeout(function () {
      probe = null;
      if (signalled) return;            // the sheet opened: wait for afterprint / visible / safety
      finish();
      if (!fellBack) { fellBack = true; openFallback(spec); }
    }, PRINT_PROBE_MS);
  }

  function run(spec, opts) {
    const done = opts && typeof opts.onDone === 'function' ? opts.onDone : function () {};
    return build(spec).then(doc => {
      ensureCss();
      const host = root();
      host.innerHTML = doc.html;
      const restoreDetails = expandDetails();
      const prevTitle = document.title;
      document.title = doc.fileName;
      document.documentElement.classList.add('export-print');
      const cleanup = () => {
        document.documentElement.classList.remove('export-print');
        document.title = prevTitle;
        restoreDetails();
        host.innerHTML = '';
        try { done(); } catch (_) {}
      };
      printWithFallback(spec, cleanup);
      return doc.fileName;
    });
  }

  /* ------------------------------------------------------------------ print-ready page */
  function pageFromHash() {
    let hash = '';
    try { hash = decodeURIComponent(location.hash || ''); } catch (_) { hash = location.hash || ''; }
    const m = /^#export=([a-z]+):([A-Za-z0-9._-]{1,80})$/.exec(hash);
    if (!m) return false;
    const spec = { kind: m[1], id: m[2] };
    document.documentElement.classList.add('export-page');
    ensureCss();
    const host = root();
    host.innerHTML = '<div class="exp-page"><p class="exp-meta">Preparing the PDF&hellip;</p></div>';
    build(spec).then(doc => {
      host.innerHTML = doc.html +
        '<div class="exp-hint">Save as PDF: <b>' + esc(doc.fileName) + '</b> &middot; if the print dialog did not open, use the browser menu &rarr; Print</div>';
      document.title = doc.fileName;
      setTimeout(function () { try { window.print(); } catch (_) {} }, 400);
    }).catch(err => {
      host.innerHTML = '<div class="exp-page"><p class="exp-meta">This document could not be prepared. Close this window and try again from the app.</p></div>';
      console.warn('export-pdf', err);
    });
    return true;
  }

  /* ------------------------------------------------------------------ wiring */
  function specFromButton(btn) {
    const kind = btn.getAttribute('data-export-pdf');
    if (kind === 'gap') return { kind: 'gap', id: btn.getAttribute('data-export-id') || '' };
    const reader = btn.closest('.fn-reader');
    const article = reader && reader.querySelector('[data-article-id]');
    const tab = btn.closest('#tab-frontier') ? 'frontier' : 'footnote';
    return { kind: tab, id: article ? article.getAttribute('data-article-id') : '' };
  }

  document.addEventListener('click', function (ev) {
    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-export-pdf]') : null;
    if (!btn) return;
    ev.preventDefault();
    if (btn.getAttribute('aria-busy') === 'true') return;      // one export per tap, never a queue of them
    const spec = specFromButton(btn);
    if (!spec || !spec.id) { notify('Export PDF is not available right now.'); return; }

    if (isInstalledApp()) {
      /* The app cannot open a print sheet, so this opens the print-ready page. It must stay inside the
         click: window.open needs the user activation, and any await would spend it. */
      setBusy(btn, true);
      openFallback(spec);
      setTimeout(function () { setBusy(btn, false); }, 1200);   // a second tap in the same breath is ignored
      return;
    }

    setBusy(btn, true);
    const clear = () => setBusy(btn, false);
    const cap = setTimeout(clear, BUSY_MS);
    run(spec, { onDone: function () { clearTimeout(cap); clear(); } }).catch(function (err) {
      clearTimeout(cap);
      clear();
      console.warn('export-pdf', err);
    });
  }, true);

  /* Warm the document when a review or an article is opened, not when the button is tapped. */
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
    run,
    pageFromHash,
    fileNameFor: spec => build(spec).then(d => d.fileName),
    setFallback: on => { try { localStorage.setItem(FALLBACK_KEY, on ? '1' : '0'); } catch (_) {} },
    get installedApp() { return isInstalledApp(); },
    prefetch,
    get fallbackForced() { return forceFallback(); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pageFromHash);
  else pageFromHash();
})(window);
