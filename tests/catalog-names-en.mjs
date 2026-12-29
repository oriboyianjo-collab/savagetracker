/* v506: no catalog instrument name may show Hebrew in English mode.
   Runs the real i18n runtime and dictionary, the real instName() from index.html, and every name the four catalogs carry
   (MKT_CAT, COM_CAT, GLB_CAT, FX_DIR including the extra USD pairs FX_MORE adds at load). */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const HEBREW = /[\u0590-\u05ff]/;
const src = read('index.html');

/* the page, stubbed: localStorage + document are all i18n-runtime.js touches on load */
function page(language) {
  const store = new Map();
  const ctx = {
    console,
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
    document: { documentElement: {} }
  };
  ctx.window = ctx;
  vm.runInNewContext(read('i18n-runtime.js'), ctx);
  vm.runInNewContext(read('i18n-en.js'), ctx);
  const m = src.match(/function instName\(n\)\{[\s\S]*?\n  return s; \}/);
  assert.ok(m, 'instName() is defined in index.html');
  vm.runInNewContext(m[0], ctx);
  if (language === 'en') ctx.I18n.select('en');
  return ctx;
}

/* the four catalogs, lifted out of index.html exactly as the app builds them */
function catalogs(I18n) {
  const cut = (start, end, keepEnd) => {
    const i = src.indexOf(start);
    assert.ok(i >= 0, 'found ' + start);
    const j = src.indexOf(end, i);
    assert.ok(j >= 0, 'found the end of ' + start);
    return src.slice(i, keepEnd ? j + end.length : j);
  };
  const ctx = { I18n, console };
  ctx.window = ctx;
  const code = [
    cut('const MKT_CAT = [', '\nconst MKT_BY').replace('const MKT_CAT', 'var MKT_CAT'),
    cut('const COM_CAT = [', '\nconst COM_BY').replace('const COM_CAT', 'var COM_CAT'),
    cut('const GLB_CAT = [', '\nconst GLB_BY').replace('const GLB_CAT', 'var GLB_CAT'),
    cut('const FX_DIR = [', '.map(([code,q,n,al,dp,fl,der])=>({code,q,n,al,dp,fl,der}));', true).replace('const FX_DIR', 'var FX_DIR'),
    cut('const FX_MORE = `', "FX_DIR.push(...FX_MORE.filter(f=>!FX_DIR.some(x=>x.code===f.code)), {code:'DXY'").replace('const FX_MORE', 'var FX_MORE'),
    'FX_DIR.push(...FX_MORE.filter(f=>!FX_DIR.some(x=>x.code===f.code)));',
    '({ MKT_CAT, COM_CAT, GLB_CAT, FX_DIR })'
  ].join('\n');
  return vm.runInNewContext(code, ctx);
}

const en = page('en'), he = page('he');
const cat = catalogs(en.I18n);

const entries = [
  ...cat.MKT_CAT.map(c => ['MKT_CAT ' + c.k, c.n]),
  ...cat.COM_CAT.map(c => ['COM_CAT ' + c.k, c.n]),
  ...cat.GLB_CAT.map(c => ['GLB_CAT ' + c.k, c.n]),
  ...cat.FX_DIR.map(c => ['FX_DIR ' + c.code, c.n])
];
assert.ok(entries.length > 150, 'every catalog was read, got ' + entries.length + ' names');

// 1. English mode shows no Hebrew for any catalog instrument name
{
  const bad = entries.filter(([, n]) => HEBREW.test(String(n)) && HEBREW.test(en.instName(n)));
  assert.deepEqual(bad.map(([where, n]) => where + ' -> ' + n), [], 'no catalog name keeps Hebrew in English mode');
  console.log('PASS ' + entries.length + ' catalog names render with no Hebrew in English mode');
}

// 2. Hebrew mode is untouched: the stored name is shown as it is
{
  const changed = entries.filter(([, n]) => he.instName(n) !== String(n));
  assert.deepEqual(changed.map(([where, n]) => where + ' -> ' + n), [], 'Hebrew mode shows the stored name unchanged');
  console.log('PASS Hebrew mode shows every catalog name exactly as stored');
}

// 3. the names Ori named, spelled the way English mode shows them
{
  const byKey = k => cat.MKT_CAT.find(c => c.k === k).n;
  assert.equal(en.instName(byKey('ndx')), 'Nasdaq 100', 'the .NDX card title');
  assert.equal(en.instName('נאסד"ק 100'), 'Nasdaq 100');
  assert.equal(en.instName('EUR/ILS'), 'EUR/ILS', 'a bare symbol is not a name');
  const eurils = cat.FX_DIR.find(f => f.code === 'EUR/ILS').n;
  assert.equal(en.instName(eurils), 'Euro / Shekel', 'EUR/ILS name');
  assert.equal(en.instName(cat.FX_DIR.find(f => f.code === 'USD/SAR').n), 'US dollar / Saudi riyal', 'a USD pair built from FX_MORE');
  assert.equal(en.instName(cat.GLB_CAT.find(c => c.k === 'tasme').n), 'TA-SME 60 · equal-weight profitability model');
  assert.equal(en.instName('S&P 500'), 'S&P 500', 'a name that is already English is left alone');
  assert.equal(en.instName(''), '');
  assert.equal(en.instName(null), '');
  console.log('PASS Nasdaq 100, Euro / Shekel, the USD pairs and TA SME60 translate; English and empty names pass through');
}

// 4. the surfaces that show those names go through instName
{
  const body = re => { const m = src.match(re); assert.ok(m, String(re)); return m[0]; };
  assert.match(body(/function instSheetHtml\(it\)\{[\s\S]*?\n\/\/ ---- v102/), /esc\(instTitle\(it\)\)/, 'instrument card title, Israeli indices included');
  assert.match(body(/function mktCardHtml\(it\)\{[\s\S]*?\nfunction mktItems/), /esc\(instName\(it\.n\)\)/, 'Market tiles');
  assert.match(body(/function wlRowHtml\(it, i, n\)\{[\s\S]*?\n\/\/ v112/), /esc\(instName\(it\.n\)\)/, 'Watchlist rows');
  assert.match(body(/function title\(el\)\{[^\n]*\n/), /instName\(instSheet\.it\.n\)/, 'expanded chart title');
  assert.match(src, /return \{title:instName\(it\.n\)\+' · '/, 'expanded chart title from the workspace instrument');
  assert.match(src, /chartRangeStart, instName,/, 'Compare gets instName');
  assert.match(src, /<div class="n">\$\{esc\(it\.disp\|\|it\.name\)\}<\/div>/, 'the add-a-tile dropdown shows the translated label');
  assert.match(src, /function idxDisplayName\(x\)\{[^\n]*:instName\(x\.n\); \}/, 'Indices tiles translate the stored name');
  assert.match(src, /add\(f\.q,f\.n,'מט״ח',f\.code\+' · '\+instName\(f\.n\)\)/, 'the tile search keeps the stored name and translates only the label');
  const cmp = read('compare.js');
  assert.match(cmp, /const N = n => \(D\.instName \? D\.instName\(n\) : D\.I18n\.t\(n\)\)/, 'Compare has one display-name helper');
  assert.match(cmp, /'<\/b><small>' \+ D\.esc\(N\(r\.name \|\| ''\)\) \+ '<\/small>' \+/, 'Compare rows show the translated name');
  assert.match(cmp, /name: x\.n, type/, 'the Compare picker keeps the stored catalog name');
  assert.ok(!/D\.I18n\.t\(x\.n\)|D\.I18n\.t\(f\.n/.test(cmp), 'the picker no longer bakes a translation into the saved item');
  console.log('PASS card title, tiles, Watchlist, expanded chart title and Compare all translate at display time');
}

/* pieces of index.html, cut out and run as the app runs them */
const cut = (start, end, keepEnd) => {
  const i = src.indexOf(start);
  assert.ok(i >= 0, 'found ' + start);
  const j = src.indexOf(end, i);
  assert.ok(j >= 0, 'found the end of ' + start);
  return src.slice(i, keepEnd ? j + end.length : j);
};
const nameSrc = cut('function instName(n){', '\n// v506: an Israeli index reached');
const titleSrc = cut('function instTitle(it){', '\nconst MKT_CAT = [');
const indexSrc = cut('const ISRAEL_INDICES = [', '\nconst israelSearchKey');

// 5. an Israeli index opened from another list (global indices, tile search) shows its English name on the card
{
  const ctx = page('en');
  const api = vm.runInNewContext(indexSrc + '\n' + titleSrc + '\n({ instTitle, ISRAEL_INDICES })', ctx);
  const t = it => api.instTitle(it);
  assert.equal(t({ sym: '.TA35', n: 'ת"א 35' }), 'TA-35', 'TA-35 from the global list');
  assert.equal(t({ sym: '.TA125', n: 'ת"א 125' }), 'TA-125');
  assert.equal(t({ sym: '.TA90', n: 'ת"א 90' }), 'TA-90');
  assert.equal(t({ sym: '.TASME60', n: 'ת"א SME60 מודל רווחיות משקל שווה' }), 'TA-SME 60 · equal-weight profitability model');
  assert.equal(t({ sym: '.TAALLSHARE', n: 'ת"א All-Share' }), 'TASE ALLSHARE IDX', 'a catalog name with no English entry falls back to the index directory');
  assert.equal(t({ sym: '.NDX', n: 'נאסד"ק 100' }), 'Nasdaq 100', 'a non-Israeli catalog index still translates');
  assert.equal(t({ sec: true, sym: 'NVDA', n: 'NVIDIA Corp' }), 'NVDA', 'a security keeps its ticker');
  const bad = Array.from(api.ISRAEL_INDICES).map(x => ({ sym: x.sym, n: x.he })).filter(it => HEBREW.test(t(it)));
  assert.equal(bad.length, 0, 'no Israeli index keeps Hebrew on the card in English mode: ' + bad.map(x => x.sym).join(','));

  const heApi = vm.runInNewContext(indexSrc + '\n' + titleSrc + '\n({ instTitle })', page('he'));
  assert.equal(heApi.instTitle({ sym: '.TA35', n: 'ת"א 35' }), 'ת"א 35', 'Hebrew mode is unchanged');
  assert.equal(heApi.instTitle({ sym: '.NDX', n: 'נאסד"ק 100' }), 'נאסד"ק 100');
  console.log('PASS Israeli indices show TA-35 / TA-125 / TA-90 / TA-SME 60 on the card, Hebrew mode unchanged');
}

// 6. the tile search shows the translated label and stores the catalog's own name
{
  const ctx = { console, I18n: en.I18n, fxSearch: () => [], MKT_CAT: cat.MKT_CAT, COM_CAT: cat.COM_CAT, GLB_CAT: cat.GLB_CAT };
  ctx.window = ctx;
  vm.runInNewContext(nameSrc + '\n' + cut('function idxDbSearch(q){', '\nfunction idxDisplayName'), ctx);
  const by = q => ctx.idxDbSearch(q);
  const gold = by('gold').find(r => r.sym === '@GC.1');
  assert.ok(gold, 'gold is found');
  assert.equal(gold.disp, 'Gold', 'searching "gold" shows Gold, not זהב');
  assert.equal(gold.name, 'זהב', 'the name kept for the tile is still the catalog name');
  const wti = by('נפט').find(r => r.sym === '@CL.1');
  assert.ok(wti && wti.disp === 'WTI crude oil', 'a Hebrew query finds the crude and shows its English name');
  const mktOnly = by('s&p').find(r => r.sym === '.SPX');
  assert.ok(mktOnly && !HEBREW.test(mktOnly.disp), 'an MKT_CAT result carries a translated label');
  const glb = by('קוריאה').find(r => r.sym === '.KS11');
  assert.ok(glb && !HEBREW.test(glb.disp), 'a GLB_CAT result carries a translated label and country');
  const bad = ['gold', 'נפט', 'נאסד', 'קוריאה', 'סעודית'].flatMap(q => Array.from(by(q))).filter(r => HEBREW.test(r.disp));
  assert.equal(bad.length, 0, 'no tile-search label keeps Hebrew in English mode: ' + bad.map(r => r.sym).join(','));
  console.log('PASS the tile search shows translated labels for COM_CAT, MKT_CAT and GLB_CAT and stores the catalog name');
}
