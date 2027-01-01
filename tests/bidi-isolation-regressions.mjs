/* v519: English names and English-only strings that sit inside a Hebrew (RTL) row are isolated, so punctuation stays
   where it belongs: "Autodesk, Inc." must not render as ".Autodesk, Inc". An isolated run is a <bdi dir="ltr"> (the
   browser gives bdi unicode-bidi: isolate by default) or an element with dir="ltr".
   Run: node tests/bidi-isolation-regressions.mjs */
import fs from 'node:fs';
import assert from 'node:assert/strict';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const gap = read('the-gap.js');
const html = read('index.html');

const results = [];
const check = (name, fn) => { try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + e.message]); } };
const count = (hay, needle) => hay.split(needle).length - 1;

// 1. The Gap list card: the ticker and the company name are one isolated LTR run
check('gap list card: ticker + name inside <bdi dir="ltr">', () => {
  assert.ok(gap.includes('\'<div class="gp-id"><div class="gp-tk"><bdi dir="ltr">\' + esc(e.ticker) + \'<span class="gp-nm"> \' + esc(e.name) + \'</span></bdi></div>\''),
    'the list card must wrap the ticker and the name in one bdi');
  assert.equal(count(gap, 'class="gp-tk"><bdi dir="ltr">'), 2, 'list card and track-record row both isolate');
});

// 2. The Gap review header: the company name and the ticker/exchange line are isolated
check('gap review header: name and ticker/exchange isolated', () => {
  assert.ok(gap.includes('\'<h2 class="gp-h1"><bdi dir="ltr">\' + esc(e.name) + \'</bdi></h2>\''), 'the h2 name must be isolated');
  assert.ok(gap.includes('\'<div class="gp-sub"><bdi dir="ltr">\' + esc(e.ticker)'), 'the ticker/exchange line must be isolated');
});

// 3. English-only strings in the Hebrew UI: method strings, the horizon tag, key-number labels
check('gap: method strings, horizon and key-number labels isolated', () => {
  assert.ok(gap.includes('<span class="sep">·</span><span><bdi dir="ltr">\' + esc(e.method)'), 'the list method string');
  assert.ok(gap.includes('\'<div class="gp-method"><bdi dir="ltr">\' + esc(e.method)'), 'the review method string');
  assert.ok(gap.includes('\'<span class="gp-hz"><bdi dir="ltr">\' + esc(e.horizon)'), 'the horizon tag');
  assert.ok(gap.includes('<span><bdi dir="ltr">\' + esc(k.label)'), 'the key-number label');
});

// 4. Portfolio and watchlist rows: the company name next to the ticker is isolated with dir="auto",
//    because those names can be Hebrew (TASE stocks, Hebrew instName) and dir="ltr" would break them.
//    The ticker next to it stays dir="ltr": a ticker is always Latin.
const POS_WRAP = '<small title="${esc(r.name)}"><bdi dir="auto">${esc(r.name)}</bdi></small>';
const WL_WRAP = '<small title="${esc(instName(it.n))}"><bdi dir="auto">${esc(instName(it.n))}</bdi></small>';
check('portfolio row: company name isolated with dir="auto"', () => {
  assert.ok(html.includes(POS_WRAP), 'the position row name must be isolated with dir="auto"');
  assert.ok(!html.includes('<small title="${esc(r.name)}"><bdi dir="ltr">'), 'never dir="ltr" on a name that can be Hebrew');
});
check('watchlist row: company name isolated with dir="auto"', () => {
  assert.ok(html.includes(WL_WRAP), 'the watchlist row name must be isolated with dir="auto"');
  assert.ok(!html.includes('<small title="${esc(instName(it.n))}"><bdi dir="ltr">'), 'never dir="ltr" on a name that can be Hebrew');
});
// A Hebrew company name must land inside dir="auto", not dir="ltr": render both row templates with a Hebrew name.
check('Hebrew name renders inside dir="auto"', () => {
  const he = 'טבע תעשיות';
  const pos = POS_WRAP.split('${esc(r.name)}').join(he);
  assert.equal(pos, `<small title="${he}"><bdi dir="auto">${he}</bdi></small>`, 'position row keeps a Hebrew name under dir="auto"');
  const wl = WL_WRAP.split('${esc(instName(it.n))}').join(he);
  assert.equal(wl, `<small title="${he}"><bdi dir="auto">${he}</bdi></small>`, 'watchlist row keeps a Hebrew name under dir="auto"');
});

// 5. The places that were already right stay right (a regression here would reopen the same bug)
check('already-isolated spots unchanged', () => {
  assert.ok(html.includes('.rsum li .nm{font-weight:700;direction:ltr;unicode-bidi:isolate}'), 'research summary names');
  assert.ok(html.includes('<div class="fl-nm" dir="ltr">'), 'market index names');
  assert.ok(html.includes('<strong><bdi dir="ltr">${esc(r.sym)}</bdi></strong>'), 'portfolio ticker');
  assert.ok(html.includes('<strong><bdi dir="ltr">${esc(it.sym)}</bdi></strong>'), 'watchlist ticker');
});

for (const [s, n] of results) console.log(s + '  ' + n);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
process.exit(failed ? 1 : 0);
