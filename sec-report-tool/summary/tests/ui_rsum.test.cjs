// Renders the real .rsum block extracted from index.html against summary fixtures. No network.
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..', '..', '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const en = fs.readFileSync(path.join(root, 'i18n-en.js'), 'utf8');
const m = html.match(/\/\* RSUM:BEGIN[\s\S]*?\/\* RSUM:END \*\//);
assert(m, 'RSUM block present in index.html');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function load(lang) {
  const ids = {};
  const I18n = { language: lang, p: (id, he) => lang === 'he' ? he : (ids[id] !== undefined ? ids[id] : he), registerIds: o => Object.assign(ids, o) };
  for (const mm of en.matchAll(/^I18n\.registerIds\((\{"ui-1[5-9]\d\d".*\})\);$/gm)) I18n.registerIds(JSON.parse(mm[1]));
  const f = new Function('esc', 'I18n', 'fetch', 'finTab', 'drawReports', m[0] + '\nreturn {RS, rsumHtml, rsEnsure};');
  return f(esc, I18n, () => Promise.reject(new Error('no network in test')), 'rep', () => {});
}
const real = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'expected_items.json'), 'utf8'));
const crwv = real.crwv, teva = real.teva;
const ui = load('he');
ui.RS.months['2026-11'] = { items: { 'CRWV|2026-11-10': crwv, 'TEVA|2026-11-03': teva } };
const hc = ui.rsumHtml({ symbol: 'CRWV', date: '2026-11-10' });
const ht = ui.rsumHtml({ symbol: 'TEVA', date: '2026-11-03' });
for (const h of [hc, ht]) {
  assert(h.startsWith('<div class="rsum"><h4>תקציר הדוח</h4>'), 'title');
  assert(h.endsWith('<div class="rsrc">מקור: דוח רשמי ב־<bdi dir="ltr">SEC</bdi></div></div>'), 'exact source line');
  assert(!/[A-Za-z]<\/bdi>\.<\/p>/.test(h), 'no sentence ends with a Latin island then a period');
}
assert(hc.includes('<span class="nm he">פעיל</span><span class="vals"><bdi dir="ltr">&gt;1.7GW &nbsp;+200MW</bdi></span>'), 'active row');
assert(hc.includes('<span class="nm he">חוזי</span><span class="vals"><bdi dir="ltr">&gt;4.6GW &nbsp;+900MW</bdi></span>'), 'contracted row');
assert(hc.includes('<span class="nm he">מחוץ לארה״ב</span>'), 'outside US label');
assert(hc.includes('<p>ההספק הפעיל הוכפל מתחילת השנה.</p>'), 'power_doubled');
assert(hc.includes('<p>מחוץ לארה״ב נכללות הודו, אינדונזיה וספרד.</p>'), 'countries sentence');
assert(hc.includes('<p>הזמנת <bdi dir="ltr">Meta</bdi> היא ממרץ <bdi dir="ltr">2026</bdi>.</p>'), 'order_from');
assert(hc.includes('<p>התחייבות <bdi dir="ltr">OpenAI</bdi> היא עד מאי <bdi dir="ltr">2031</bdi>.</p>'), 'commit_until');
assert(hc.includes('<p class="rsum-ltr"><bdi dir="ltr">OpenAI, Perplexity, Cohere, Jane Street</bdi></p>'), 'names on their own LTR line');
assert(hc.includes('<p class="rsum-lab">מוצרים וקיבולת</p>') && hc.includes('<span class="nm he">הושק ברבעון</span>') && hc.includes('<span class="nm he">הופעל בייצור</span>'), 'products');
assert(!/data.?cent/i.test(hc), 'no data center claims');
for (const r of ['ארה״ב', 'אירופה', 'שווקים בינלאומיים']) assert(ht.includes('<span class="nm he">' + r + '</span>'), 'Teva region row ' + r + ' uses .nm.he');
assert(ht.includes('<p>ה־FDA אישר את <bdi dir="ltr">WELTRUZA</bdi> בארה״ב באוקטובר <bdi dir="ltr">2026</bdi>.</p>'), 'fda sentence includes the month');
assert(ht.includes('באוקטובר'), 'month name');
assert(ht.includes('<span class="nm"><bdi dir="ltr">AUSTEDO</bdi></span>'), 'Latin brand name is an LTR island');
// no item, empty item, missing month: nothing rendered, no empty box
assert.strictEqual(ui.rsumHtml({ symbol: 'ZZZZ', date: '2026-11-10' }), '');
ui.RS.months['2026-11'].items['EMPT|2026-11-10'] = { t: 'generic', b: [] };
assert.strictEqual(ui.rsumHtml({ symbol: 'EMPT', date: '2026-11-10' }), '');
assert.strictEqual(ui.rsumHtml({ symbol: 'CRWV', date: '2026-12-02' }), '');
// English wiring
const uen = load('en');
uen.RS.months['2026-11'] = { items: { 'TEVA|2026-11-03': teva } };
const he2 = uen.rsumHtml({ symbol: 'TEVA', date: '2026-11-03' });
assert(he2.includes('<h4>Report summary</h4>') && he2.includes('Source: official') && he2.includes('Raised'), 'English strings');
uen.RS.months['2026-11'].items['CRWV|2026-11-10'] = crwv;
assert(uen.rsumHtml({ symbol: 'CRWV', date: '2026-11-10' }).includes('<p>Outside the US this includes India, Indonesia and Spain.</p>'), 'English country join');
assert(he2.includes('FDA approved <bdi dir="ltr">WELTRUZA</bdi> in the US in October <bdi dir="ltr">2026</bdi>.'), 'English sentence');
const mu = {t:'semis',b:[{k:'rows',lab:'kpis',rows:[
  {key:'gaap_gross_margin',v:'86.7%'},
  {key:'next_quarter_revenue',v:'$68B ± $1.5B'},
  {key:'next_quarter_gaap_eps',v:'$43.15 ± $1.00'},
  {key:'net_capex',v:'$11.73B'},
]}]};
for (const {engine, labels} of [
  {engine:ui, labels:['שיעור רווח גולמי (GAAP)','תחזית הכנסות לרבעון הבא (GAAP)','תחזית רווח מדולל למניה לרבעון הבא (GAAP)','השקעות הוניות נטו']},
  {engine:uen, labels:['Gross margin (GAAP)','Next-quarter revenue guidance (GAAP)','Next-quarter diluted EPS guidance (GAAP)','Net capital expenditures']},
]) {
  engine.RS.months['2026-12']={items:{'MU|2026-12-17':mu}};
  const html = engine.rsumHtml({symbol:'MU',date:'2026-12-17'});
  for (const label of labels) assert.ok(html.includes(label),label);
  assert.ok(html.includes('$43.15 ± $1.00'));
}
console.log('PASS rsum UI');
