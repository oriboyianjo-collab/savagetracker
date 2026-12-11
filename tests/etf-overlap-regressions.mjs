// Fund Overlap regressions (approved by Ori 2026-12-10): shared holdings, overlap %, sector overlap.
// Pure functions are cut from index.html and run in a vm; the rest are source invariants.
import fs from 'node:fs'; import vm from 'node:vm'; import assert from 'node:assert/strict';
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const en = fs.readFileSync(new URL('../i18n-en.js', import.meta.url), 'utf8');

// ---------- cut the pure functions from the app source ----------
const cut = (start, end) => {
  const i = html.indexOf(start), j = html.indexOf(end, i);
  assert.ok(i >= 0 && j > i, 'source anchor missing: ' + start.slice(0, 40));
  return html.slice(i, j);
};
const src = cut('function ovCalc(', 'const ovHave =');
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(src + '; this.ovCalc = ovCalc; this.ovSector = ovSector;', sandbox);
const { ovCalc, ovSector } = sandbox;

// ---------- fixtures: BUG/HACK-like rows ([sym, name, w]) ----------
const A = [['PANW','Palo Alto Networks',6.7],['NET','Cloudflare',6.9],['CRWD','CrowdStrike',5.3],['FTNT','Fortinet',6.7],['ONLY_A','Only In A',10]];
const B = [['PANW','Palo Alto',5.9],['NET','',5.6],['CRWD','CrowdStrike Holdings',6.3],['FTNT','Fortinet Inc',5.2],['ONLY_B','Only In B',20]];

const R = ovCalc(A, B);
assert.equal(R.rows.length, 4, 'only the 4 shared names, never one-sided rows');
assert.ok(Math.abs(R.ov - (Math.min(6.7,5.9)+Math.min(6.9,5.6)+Math.min(5.3,6.3)+Math.min(6.7,5.2))) < 1e-9, 'overlap = sum of min weights');
assert.ok(R.ov <= 100 && R.ov > 0);
for (let i = 1; i < R.rows.length; i++) assert.ok(R.rows[i-1][4] >= R.rows[i][4], 'sorted by shared weight desc');
assert.equal(R.rows[1][1], 'Cloudflare', 'name from A wins when present');
const empty = ovCalc(A, [['ZZZ','None',50]]);
assert.equal(empty.rows.length, 0); assert.equal(empty.ov, 0, 'no shared companies = 0%, never an error');

// ---------- sector overlap ----------
const SA = { technology: 92.84, industrials: 1.03 }, SB = { technology: 84.72, industrials: 11.41 };
const S = ovSector({ sectors: SA, noSector: 6.1 }, { sectors: SB, noSector: 3.8 });
assert.ok(Math.abs(S.ov - (84.72 + 1.03)) < 1e-9, 'sector overlap = sum of per-sector min');
assert.equal(S.rows.length, 2);
assert.equal(S.noA, 6.1); assert.equal(S.noB, 3.8, 'unclassified shares pass through for the footer line');
const oneSided = ovSector({ sectors: SA }, { sectors: { energy: 30 } });
assert.equal(oneSided.rows.length, 3, 'sectors present in only one fund still listed (min 0)');
assert.equal(ovSector({ sectors: SA }, {}), null, 'missing sector data -> null -> honest "no data" note, never 0%');
assert.equal(ovSector(null, { sectors: SB }), null);

// ---------- source invariants ----------
assert.ok(/ETF_SCHEMA = (?:[5-9]|[1-9]\d+);/.test(html), 'schema bumped so cached holdings refetch and gain cadence metadata');
assert.ok(html.includes('d.sectors = a.j.breakdown.sectors_pct'), 'etfLoad keeps the TickerInside sector split (same response, no new request)');
assert.ok(html.includes("d.noSector = +a.j.breakdown.no_sector_pct||0"), 'unclassified share kept');
const drawSel = cut('function drawEtfSel(){', 'function drawEtf(){');
assert.ok(drawSel.includes('if(ovUi.open){ renderOv(); return; }'), 'drawEtfSel hands the card to the overlap screen while open');
const drawF = cut('function drawEtf(){', '// ---- Fund overlap');
assert.ok(drawF.includes('if(ovUi.open){ renderOv(); return; }'), 'live refreshes (drawEtf) never clobber the overlap screen');
assert.ok(html.includes("if(e.target.closest('[data-ovopen]')){ ovEnter(); return; }"), 'entry button wired');
assert.ok(html.includes("if(ovUi.open) return; const r = e.target.closest('[data-es]')"), 'instrument-sheet taps disabled while the overlap screen owns the card');
assert.ok(html.includes('data-ovopen'), 'overlap entry in the funds bar');
assert.ok(html.includes('attachAutocomplete(inp'), 'fund search reuses the existing autocomplete');
assert.ok(html.includes("it.type==='etf' || it.type==='fund'"), 'search offers funds only, not stocks');
assert.ok(html.includes("portfolioTracker.etfOv.v2"), 'the chosen pair persists on the device (v2 key: the v405 auto-saved BUG/HACK default does not carry over)');
assert.ok(!html.includes("portfolioTracker.etfOv.v1"), 'v1 storage key retired');

// ---------- keyboard-close fix: redraws never destroy the focused search input ----------
assert.ok(html.includes("if(!$('ovChipsWrap'))"), 'stable wrappers guard');
assert.ok(html.includes('id="ovChipsWrap"') && html.includes('id="ovSearchWrap"') && html.includes('id="ovResWrap"'), 'chips/search/results render into stable wrappers');
assert.ok(html.includes("const searchH = ovPick ?"), 'search markup built separately from results');
assert.ok(html.includes("if(!$('ovSearchIn')) ovSw.innerHTML = searchH;"), 'the search input is created once and then left alone');
assert.ok(!html.includes('body.innerHTML = h;'), 'no wholesale rewrite of the overlap body while open');

// ---------- empty default entry state (Ori 2026-12-10) ----------
assert.ok(html.includes("String(ovUi.a||'').toUpperCase()"), 'no fund preselected by default');
assert.ok(html.includes("if(!t) return;"), 'no data fetch for an empty side');
assert.ok(html.includes('ui-1635') && html.includes('ui-1636'), 'empty-state + placeholder strings present');

// ---------- numbered columns and bottom-tab navigation ----------
assert.match(html, /\.ov-wts,\.ov-colh\{display:grid;grid-template-columns:/, 'weights and labels use the same grid');
assert.equal((html.match(/class="ltr ov-colh"/g)||[]).length, 3, 'Shared, existing sector and SEC sector sections use the same labels');
assert.ok(html.includes('${r[2].toFixed(2)}%</span><span>${r[3].toFixed(2)}%'), 'both columns use the same percent format');
assert.ok(!html.includes('data-ovclose'), 'standalone Overlap tab has no Back button');

// ---------- i18n: every new id registered in English ----------
for (const k of ['ui-1615','ui-1616','ui-1617','ui-1618','ui-1619','ui-1620','ui-1623','ui-1624','ui-1625','ui-1627','ui-1628','ui-1629','ui-1630','ui-1631','ui-1632','ui-1633','ui-1634','ui-1635','ui-1636'])
  assert.ok(en.includes(`"${k}":`), 'i18n-en.js registers ' + k);

assert.ok(html.includes("classList.toggle('overlap-route', tab==='ov')"), 'route styling uses the real Overlap selection, not the shared market section');
assert.ok(html.includes('body.overlap-route #mktMode{display:none}'), 'only Overlap hides the Markets mode switcher');
assert.ok(html.includes('const info = ib(explanation, I18n.p("ui-1639"'), 'the heading uses the shared accessible info popup');
for (const key of ['ui-1639','ui-1640','ui-1641']) assert.ok(en.includes(`"${key}"`), `missing English string ${key}`);

assert.ok(html.includes('canFold = rows.length>8'), 'only show toggles when more than eight shared holdings exist');
assert.ok(html.includes("ovAll ? rows : rows.slice(0,8)"), 'collapsed view shows only the top eight');
assert.ok(html.includes("e.target.closest('[data-ovfold],[data-ovmore]')"), 'heading and footer both toggle the list');
assert.ok(html.includes('aria-controls="ovSharedRows"'), 'both buttons reference the controlled rows');
assert.ok(en.includes('"ui-1642":"Show fewer"'), 'expanded footer is localized');

// ---------- company profile from a holding, never from a sector ----------
vm.runInContext(cut('function ovCompanyCopy(', 'function ovCompanyOpen(') + '; this.ovCompanyCopy = ovCompanyCopy;', sandbox);
const company=sandbox.ovCompanyCopy;
const filing={symbol:'PANW',url:'https://www.sec.gov/Archives/example',form:'10-K',filing_date:'2026-09-10',
  short_en:'We supply cybersecurity services.',short_he:'ספקית שירותי אבטחת מידע.',
  full_en:'Intro. Our platforms and services help secure computers, applications, and cloud networks worldwide.'};
assert.match(company(filing,'PANW',true).body,/^Our platforms and services/);
assert.equal(company(filing,'PANW',false).lang,'he');
assert.equal(company({...filing,short_he:''},'PANW',false).lang,'en');
assert.equal(company({...filing,short_en:'',full_en:''},'PANW',true).body,'');
assert.equal(company(filing,'OTHER',true),null);
assert.equal(company({...filing,url:'https://www.sec.gov.example.com/fake'},'PANW',true),null);
assert.equal(company({...filing,form:'8-K'},'PANW',true),null);
assert.match(html,/return sec \|\| .*data-ovcompany=/,'holding links do not alter sector rows');
assert.match(html,/txt\.textContent=copy\?\.body/,'filing text is treated as text, never markup');

console.log('etf-overlap regressions: all assertions passed');
