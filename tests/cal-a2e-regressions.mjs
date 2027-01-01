// ST-CAL-A2E regressions: workflow crons, JOLTS timing, C30 construction actuals,
// ISM / S&P schedule-only rows, Fed speakers, official-report chip UI, repo hygiene.
// Synthetic or saved official fixtures only. No network, no secrets, no portfolio data.
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const time = require('../scripts/econ-calendar/time.cjs');
const format = require('../scripts/econ-calendar/format.cjs');
const { CATALOG, byId } = require('../scripts/econ-calendar/catalog.cjs');
const { mom } = require('../scripts/econ-calendar/sources/util.cjs');
const bls = require('../scripts/econ-calendar/sources/bls.cjs');
const census = require('../scripts/econ-calendar/sources/census.cjs');
const fed = require('../scripts/econ-calendar/sources/fed.cjs');
const pmi = require('../scripts/econ-calendar/sources/pmi.cjs');

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (!cond) { failed++; console.log('FAIL', name, detail); }
  else console.log('PASS', name);
};

// --- A. workflow crons ---
{
  const yml = read('.github/workflows/econ-calendar.yml');
  const crons = ["'0 5 * * *'", "'5 15 * * 1-5'", "'20 15 * * 1-5'", "'45 15 * * 1-5'", "'5 18,19 * * 1-5'", "'25 20,21 * * 1-5'"];
  ok('A: six exact crons present', crons.every((c) => yml.includes(`cron: ${c}`)));
  ok('A: high-frequency */15 12-17 cron removed', !yml.includes('*/15 12-17'));
  ok('A: ECON_FULL=1 on workflow_dispatch and daily full run',
    /ECON_FULL: \$\{\{ \(github\.event_name == 'workflow_dispatch' \|\| github\.event\.schedule == '0 5 \* \* \*'\) && '1' \|\| '0' \}\}/.test(yml));
  ok('A: job log prints the schedule string and ECON_FULL',
    yml.includes("github.event.schedule") && /echo "schedule=.*ECON_FULL=\$\{ECON_FULL\}"/.test(yml));
}

// --- B. JOLTS: values from the official API at the new 15:05 UTC slot; quota saver intact ---
{
  const icsText = ['BEGIN:VCALENDAR',
    'BEGIN:VEVENT', 'DTSTART;TZID=US-Eastern:20261201T100000', 'SUMMARY:Job Openings and Labor Turnover Survey', 'END:VEVENT',
    'END:VCALENDAR'].join('\r\n');
  const joltsObs = [['2026M10', '7739'], ['2026M09', '7525'], ['2026M08', '7400'], ['2025M10', '7170']]
    .map(([yp, value]) => ({ year: yp.slice(0, 4), period: yp.slice(4), value }));
  const api = { status: 'REQUEST_SUCCEEDED', Results: { series: [{ seriesID: 'JTS000000000000000JOL', data: joltsObs }] } };
  let apiCalls = 0;
  const http = {
    isBlocked: () => null,
    getText: async () => icsText,
    get: async () => { apiCalls++; return { text: () => JSON.stringify(api) }; },
  };
  // 15:05 UTC on release day: inside the 3-hour window of the 15:00 UTC JOLTS print -> keyless API queried.
  const light = await bls.ingest(http, { from: '2026-12-01', to: '2026-12-01', lookbackFrom: '2026-11-17', full: false, now: new Date('2026-12-01T15:05:00Z') });
  ok('B: light run 5 min after the JOLTS print queries the keyless API', apiCalls === 1, `apiCalls=${apiCalls}`);
  const jolts = light.candidates.find((c) => c._meta.series === 'JTS000000000000000JOL');
  ok('B: JOLTS fills בפועל 7.739 מיליון / קודם 7.525 מיליון, October',
    jolts && jolts['בפועל'] === '7.739 מיליון' && jolts['קודם'] === '7.525 מיליון' && jolts['תאריך'] === '2026-12-01' && jolts['תקופה'] === 'אוקטובר · חודשי', JSON.stringify(jolts));
  ok('B: JOLTS candidate never carries צפי', jolts && !('צפי' in jolts) && !('הערה' in jolts));
  apiCalls = 0;
  const late = await bls.ingest(http, { from: '2026-12-01', to: '2026-12-01', lookbackFrom: '2026-11-17', full: false, now: new Date('2026-12-01T19:30:00Z') });
  ok('B: light run >3h from any BLS release skips the keyless API (quota saver)',
    apiCalls === 0 && late.skipped.some((x) => /quota/.test(x.reason)), `apiCalls=${apiCalls}`);
}

// --- C. Construction spending (C30) ---
{
  const sentence = 'Construction spending during October 2026 was estimated at a seasonally adjusted annual rate of $2,215,704 million, 1.7 percent (±0.8 percent) above the revised September estimate of $2,179,689 million.';
  const p1 = census.parseConstructionSpending(`<p>${sentence}</p>`);
  ok('C: headline sentence -> actual 1.7%', p1 && p1.actual === '1.7%', JSON.stringify(p1));
  ok('C: sentence alone leaves קודם empty (no invention)', p1 && p1.previous == null);
  const below = sentence.replace('1.7 percent (±0.8 percent) above', '1.1 percent (±0.9 percent) below');
  const p2 = census.parseConstructionSpending(below);
  ok('C: "below" wording comes out negative', p2 && p2.actual === '-1.1%', JSON.stringify(p2));
  // Official Table 1 (seasonally adjusted annual rate, $millions), latest month first.
  const table = `Table 1. Value of Construction Put in Place in the United States, Seasonally Adjusted Annual Rate
                                       Oct 2026      Sep 2026(r)   Aug 2026(r)   Jul 2026
Total Construction                     2,215,704     2,179,689     2,207,003     2,184,026
Total Private Construction             1,700,000     1,680,000     1,690,000     1,670,000`;
  const t1 = census.parseConstructionTable1(table);
  ok('C: Table 1 SAAR levels parsed', t1 && t1.levels.cur === 2215704 && t1.levels.prev === 2179689 && t1.levels.prev2 === 2207003, JSON.stringify(t1));
  ok('C: קודם from official levels = -1.2%', t1 && format.formatPct(mom(t1.levels.prev, t1.levels.prev2)) === '-1.2%');
  ok('C: Table 1 cur/prev matches the 1.7% headline', t1 && Math.abs(mom(t1.levels.cur, t1.levels.prev) - 1.7) <= 0.15);
  // pdftotext -layout indents body rows; the parser must still find the official row.
  const t1i = census.parseConstructionTable1(table.replace(/\nTotal Construction/, '\n   Total Construction'));
  ok('C: Table 1 parsed with leading whitespace (indented official row)',
    t1i && t1i.levels.cur === 2215704 && format.formatPct(mom(t1i.levels.prev, t1i.levels.prev2)) === '-1.2%', JSON.stringify(t1i));
  ok('C: sources are census.gov, never FRED',
    /^https:\/\/www\.census\.gov\//.test(census.C30_HTML) && /^https:\/\/www\.census\.gov\//.test(census.C30_PDF) && !/fred/i.test(census.C30_HTML + census.C30_PDF));
  // End-to-end: schedule row from the official listview + headline from the C30 page; PDF unavailable -> קודם empty.
  const list = '<table><tr><td>Construction Spending (C30)</td><td>December 1, 2026</td><td>10:00 AM</td><td>October 2026</td></tr></table>';
  const pages = { [census.LIST]: list, [census.C30_HTML]: `<html><body>${sentence}</body></html>` };
  const http = {
    isBlocked: () => null,
    getText: async (u) => pages[u] || '',
    get: async () => { throw new Error('PDF not in fixture'); },
  };
  const r = await census.ingest(http, { from: '2026-12-01', to: '2026-12-01', lookbackFrom: '2026-12-01', keys: {}, now: new Date('2026-12-01T16:00:00Z') });
  const c30 = r.candidates.find((c) => /בנייה|Construction/i.test(c['אירוע']) && /Construction/i.test(c['אירוע_en'] || ''));
  ok('C: ingest writes actual 1.7% on the Dec 1 17:00 row, October period',
    c30 && c30['בפועל'] === '1.7%' && c30['תאריך'] === '2026-12-01' && c30['שעה'] === '17:00' && c30['תקופה'] === 'אוקטובר · חודשי', JSON.stringify(c30));
  ok('C: without Table 1, קודם stays empty and צפי untouched', c30 && !('קודם' in c30) && !('צפי' in c30));
  ok('C: official source link on the row', c30 && /^https:\/\/www\.census\.gov\/construction\/c30\//.test(c30['מקור'] || ''));
}

// --- D. ISM + S&P Global US PMI: schedule + official link, never numbers ---
{
  ok('D: catalog entries are private schedule-only',
    ['ism-mfg', 'ism-svcs', 'spg-mfg-final', 'spg-svcs-final', 'spg-comp-final'].every((id) => {
      const e = byId(id); return e && e.private === true && ['ism', 'spglobal'].includes(e.agency);
    }));
  ok('D: rule dates: Dec 2026 mfg 1st, svcs 3rd business day',
    pmi.nthBusinessDay(2026, 12, 1) === '2026-12-01' && pmi.nthBusinessDay(2026, 12, 3) === '2026-12-03');
  const ismHtml = '<table><tr><td>Manufacturing PMI</td><td>December 1, 2026</td></tr><tr><td>Services PMI</td><td>December 3, 2026</td></tr></table>';
  const ismParsed = pmi.parseIsmCalendar(ismHtml);
  ok('D: ISM calendar fixture parsed', ismParsed.mfg.includes('2026-12-01') && ismParsed.svcs.includes('2026-12-03'), JSON.stringify(ismParsed));
  const spgHtml = '<table><tr><td>US Manufacturing PMI</td><td>1 Dec 2026</td></tr><tr><td>US Services PMI</td><td>3 Dec 2026</td></tr><tr><td>US Composite PMI</td><td>3 Dec 2026</td></tr><tr><td>Eurozone Composite PMI</td><td>4 Dec 2026</td></tr></table>';
  const spgParsed = pmi.parseSpgCalendar(spgHtml);
  ok('D: S&P calendar fixture parsed, US rows only',
    spgParsed.mfg.includes('2026-12-01') && spgParsed.svcs.includes('2026-12-03') && spgParsed.comp.includes('2026-12-03')
    && !spgParsed.mfg.concat(spgParsed.svcs, spgParsed.comp).includes('2026-12-04'), JSON.stringify(spgParsed));
  const http = {
    isBlocked: () => null,
    getText: async () => ismHtml,
    get: async () => ({ status: 200, text: () => spgHtml }),
  };
  const r = await pmi.ingest(http, { from: '2026-12-01', to: '2026-12-04', lookbackFrom: '2026-12-01' });
  const bySeries = (s) => r.candidates.find((c) => c._meta.series === s);
  const m = bySeries('ism-mfg'), sv = bySeries('ism-svcs'), sm = bySeries('spg-mfg-final'), ss = bySeries('spg-svcs-final'), sc = bySeries('spg-comp-final');
  ok('D: ISM manufacturing Tue Dec 1 17:00 Israel, November monthly',
    m && m['תאריך'] === '2026-12-01' && m['שעה'] === '17:00' && m['תקופה'] === 'נובמבר · חודשי' && m['אירוע'] === 'מדד ISM ייצור', JSON.stringify(m));
  ok('D: ISM services Thu Dec 3 17:00 Israel', sv && sv['תאריך'] === '2026-12-03' && sv['שעה'] === '17:00');
  ok('D: S&P finals at 16:45 Israel with סופי period',
    sm && sm['תאריך'] === '2026-12-01' && sm['שעה'] === '16:45' && sm['תקופה'] === 'נובמבר · סופי'
    && ss && ss['תאריך'] === '2026-12-03' && ss['שעה'] === '16:45'
    && sc && sc['תאריך'] === '2026-12-03' && sc['אירוע'] === 'מדד מנהלי הרכש המשוקלל S&P Global - סופי');
  ok('D: every row carries an official קישור', [m, sv, sm, ss, sc].every((c) => c && /^https:\/\/(www\.ismworld\.org|www\.pmi\.spglobal\.com)\//.test(c['קישור'] || '')));
  ok('D: never writes בפועל/קודם/צפי/הערה', r.candidates.every((c) => !('בפועל' in c) && !('קודם' in c) && !('צפי' in c) && !('הערה' in c)));
  // A calendar page that leaks a PMI figure into its text must not poison any field.
  const poisoned = {
    isBlocked: () => null,
    getText: async () => '<div>Manufacturing PMI at 52.1 in November December 1, 2026</div>',
    get: async () => ({ status: 200, text: () => '<div>US Manufacturing PMI 52.1 1 Dec 2026</div>' }),
  };
  const rp = await pmi.ingest(poisoned, { from: '2026-12-01', to: '2026-12-04', lookbackFrom: '2026-12-01' });
  ok('D: a fixture with a PMI figure still writes no figure',
    rp.candidates.length > 0 && !JSON.stringify(rp.candidates).includes('52.1'));
  // S&P page blocked (CloudFront 403): the client stops (HTTP_STOP) and the source writes
  // NO S&P rows - never a rule-date fallback after a stop.
  const stopErr = Object.assign(new Error('Stopped after HTTP 403 from https://www.pmi.spglobal.com/Public/Release/ReleaseDates (no retry/workaround)'), { code: 'HTTP_STOP', status: 403 });
  const blockedHttp = {
    isBlocked: () => ({ status: 403, url: 'https://www.pmi.spglobal.com/Public/Release/ReleaseDates' }),
    getText: async () => ismHtml,
    get: async () => { throw stopErr; },
  };
  const rb = await pmi.ingest(blockedHttp, { from: '2026-12-01', to: '2026-12-04', lookbackFrom: '2026-12-01' });
  ok('D: S&P 403 -> no S&P rows, no rule-date bypass, stop recorded',
    !rb.candidates.some((c) => c._meta && c._meta.agency === 'spglobal')
    && rb.skipped.some((x) => x.source === 'spg-calendar' && /403/.test(x.reason) && !/rule dates used/.test(x.reason)), JSON.stringify(rb));
  ok('D: ISM rows fetched before the S&P stop are still written',
    rb.candidates.some((c) => c._meta && c._meta.agency === 'ism' && c['תאריך'] === '2026-12-01'), JSON.stringify(rb.candidates));
  // The shared client itself: 403/429 always stop; allowStatuses can never bypass them.
  const { createHttp } = require('../scripts/econ-calendar/http.cjs');
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => ({ status: 429, ok: false, headers: { get: () => 'text/plain' }, arrayBuffer: async () => new ArrayBuffer(0), url: String(u) });
  try {
    const h = createHttp();
    let err = null;
    try { await h.get('https://example.com/calendar', { allowStatuses: [429] }); } catch (e) { err = e; }
    ok('D: http client stops on 429 even with allowStatuses (HTTP_STOP + isBlocked)',
      !!err && err.code === 'HTTP_STOP' && !!h.isBlocked() && h.isBlocked().status === 429, err && String(err.message));
    let err2 = null;
    try { await h.get('https://example.com/other'); } catch (e) { err2 = e; }
    ok('D: after a stop, later calls to the SAME host throw HTTP_BLOCKED without a new request', !!err2 && err2.code === 'HTTP_BLOCKED', err2 && String(err2.message));
  } finally { globalThis.fetch = realFetch; }
}

// --- D2. per-host stop: an S&P 403 blocks only pmi.spglobal.com; other official hosts proceed ---
{
  const { createHttp } = require('../scripts/econ-calendar/http.cjs');
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (u) => {
    const url = String(u);
    calls.push(url);
    if (url.includes('pmi.spglobal.com')) return { status: 403, ok: false, headers: { get: () => 'text/html' }, arrayBuffer: async () => new ArrayBuffer(0), url };
    return { status: 200, ok: true, headers: { get: () => 'text/plain' }, arrayBuffer: async () => new TextEncoder().encode('ok').buffer, url };
  };
  try {
    const h = createHttp();
    let stop = null;
    try { await h.get('https://www.pmi.spglobal.com/Public/Release/ReleaseDates'); } catch (e) { stop = e; }
    ok('D2: S&P 403 -> HTTP_STOP', !!stop && stop.code === 'HTTP_STOP' && stop.status === 403, stop && String(stop.message));
    const after = calls.length;
    let again = null;
    try { await h.get('https://www.pmi.spglobal.com/Public/Release/ReleaseDates'); } catch (e) { again = e; }
    ok('D2: second call to pmi.spglobal.com blocked with NO new request',
      !!again && again.code === 'HTTP_BLOCKED' && calls.length === after, again && String(again.message));
    ok('D2: host-scoped isBlocked: pmi blocked, treasury not',
      !!h.isBlocked('https://www.pmi.spglobal.com/x') && !h.isBlocked('https://home.treasury.gov/x'));
    const r = await h.getText('https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2026/all?type=daily_treasury_yield_curve&field_tdr_date_value=2026&page&_format=csv');
    ok('D2: another official host is still fetched after the S&P 403',
      r === 'ok' && calls.some((u) => u.includes('home.treasury.gov')), JSON.stringify(calls));
  } finally { globalThis.fetch = realFetch; }
}

// --- D3. collect(): a stopped host never skips unrelated runners; pmi runs last ---
{
  const cal = require('../scripts/econ-calendar.cjs');
  const calls = [];
  const stopErr = (host) => Object.assign(new Error(`Stopped after HTTP 403 from https://${host} (no retry/workaround)`), { code: 'HTTP_STOP', status: 403 });
  const http = {
    isBlocked: (u) => (u && String(u).includes('pmi.spglobal.com') ? { status: 403, url: 'https://www.pmi.spglobal.com/' } : null),
    log: [],
    getText: async (u) => { calls.push(String(u)); if (String(u).includes('pmi.spglobal.com')) throw stopErr('www.pmi.spglobal.com'); return '<html></html>'; },
    get: async (u) => {
      calls.push(String(u));
      if (String(u).includes('pmi.spglobal.com')) throw stopErr('www.pmi.spglobal.com');
      return { status: 200, buf: Buffer.from('{}'), text: () => '{}', contentType: 'application/json', url: String(u) };
    },
  };
  const keys = { BLS_API_KEY: '', BEA_API_KEY: '', CENSUS_API_KEY: '', EIA_API_KEY: '' };
  const r = await cal.collect(http, { from: '2026-12-01', to: '2026-12-05', lookbackFrom: '2026-11-17', keys, log: () => {}, now: new Date('2026-12-01T12:00:00Z'), full: false }, () => {});
  const hosts = (frag) => calls.some((u) => u.includes(frag));
  ok('D3: pmi stop recorded, no S&P rows',
    r.skipped.some((x) => x.source === 'spg-calendar' && /403/.test(x.reason) && !/rule dates used/.test(x.reason)) && !r.candidates.some((c) => c._meta && c._meta.agency === 'spglobal'), JSON.stringify(r.skipped.filter((x) => /spg|pmi/.test(x.source))));
  ok('D3: unrelated official hosts still fetched despite the pmi stop (treasury + eurostat + fed)',
    hosts('fiscaldata.treasury.gov') && hosts('ec.europa.eu') && hosts('federalreserve.gov'), JSON.stringify(calls.slice(0, 40)));
  ok('D3: pmi-schedule ran LAST (its host appears only after the other hosts)',
    calls.length > 0 && calls.findIndex((u) => u.includes('pmi.spglobal.com')) > calls.findIndex((u) => u.includes('federalreserve.gov'))
      && calls.findIndex((u) => u.includes('pmi.spglobal.com')) > calls.findIndex((u) => u.includes('fiscaldata.treasury.gov')),
    JSON.stringify(calls.slice(0, 40)));
}

// --- E. Fed speakers from the official Board month page ---
{
  const FED_DEC = `
<div class="row cal-nojs__rowTitle"><h4 class="col-md-12">Testimony </h4></div>
<div class="row"><div class="panel border panel-unstyled col-xs-12 col-sm-12 col-md-12"><div class="panel-body"><div class="row">
<div class="col-xs-2"><p>10:00 a.m.</p></div>
<div class="col-xs-7">
<p>Testimony - Vice Chair for Supervision Michelle W. Bowman</p>
<p><a class='watchLive' href="https://financialservices.house.gov/" title="Watch Live" aria-hidden="true"><span class="icon-label">Watch Live</span></a></p>
<p class='calendar__title'><em>Hearing on Oversight of Prudential Regulators</em></p>
<p>Before the U.S. House Financial Services Committee</p>
</div>
<div class="col-xs-3"><p>1</p></div>
</div></div></div></div>
<div class="row cal-nojs__rowTitle"><h4 class="col-md-12">Speeches </h4></div>
<div class="row"><div class="panel panel-unstyled col-xs-12 col-sm-12 col-md-12"><div class="panel-body"><div class="row">
<div class="col-xs-2"><p>1:00 p.m.</p></div>
<div class="col-xs-7">
<p><a href="/newsevents/speech/powell20261203a.htm">Speech - Economic outlook</a></p>
<p></p>
</div>
<div class="col-xs-3"><p>3</p></div>
</div></div></div></div>
<div class="row"><div class="panel panel-unstyled col-xs-12 col-sm-12 col-md-12"><div class="panel-body"><div class="row">
<div class="col-xs-7"><p>Messy block with neither time nor day</p></div>
</div></div></div></div>
<div class="row cal-nojs__rowTitle"><h4 class="col-md-12">FOMC Meetings </h4></div>
<div class="row"><div class="panel panel-unstyled col-xs-12 col-sm-12 col-md-12"><div class="panel-body"><div class="row">
<div class="col-xs-2"><p>2:00 p.m.</p></div>
<div class="col-xs-7"><p>FOMC Minutes</p><p></p></div>
<div class="col-xs-3"><p>30</p></div>
</div></div></div></div>
<div class="row cal-nojs__rowTitle"><h4 class="col-md-12">Statistical Releases </h4></div>
<div class="row"><div class="panel panel-unstyled col-xs-12 col-sm-12 col-md-12"><div class="panel-body"><div class="row">
<div class="col-xs-2"><p>4:15 p.m.</p></div>
<div class="col-xs-7"><p>H.15 - Selected Interest Rates</p><p></p></div>
<div class="col-xs-3"><p>1</p></div>
</div></div></div></div>`;
  const { events, skipped: parseSkips } = fed.parseEventsPage(FED_DEC, 2026, 12);
  ok('E: Bowman testimony parsed with committee', events.some((e) => e.category === 'Testimony' && e.day === 1 && e.timeText === '10:00 a.m.' && e.committeeHe === 'ועדת השירותים הפיננסיים'));
  ok('E: messy block is skipped, not invented', parseSkips.some((x) => /Speeches/.test(x.reason)));
  const pages = {
    'https://www.federalreserve.gov/newsevents/2026-december.htm': FED_DEC,
    'https://www.federalreserve.gov/newsevents/2026-november.htm': '',
  };
  const http = { isBlocked: () => null, getText: async (u) => pages[u] || '<html></html>' };
  const r = await fed.ingest(http, { from: '2026-12-01', to: '2026-12-05', lookbackFrom: '2026-11-17', now: new Date('2026-12-01T12:00:00Z') });
  const bowman = r.candidates.find((c) => /באומן/.test(c['אירוע']));
  ok('E: Bowman testimony at 17:00 Israel on 2026-12-01 with link and committee period',
    bowman && bowman['תאריך'] === '2026-12-01' && bowman['שעה'] === '17:00'
    && bowman['אירוע'] === 'עדות - מישל וו. באומן (פיקוח)' && bowman['חשיבות'] === 2
    && bowman['תקופה'] === 'ועדת השירותים הפיננסיים' && /^https:\/\/www\.federalreserve\.gov\/newsevents\//.test(bowman['קישור'] || ''), JSON.stringify(bowman));
  ok('E: official English title kept verbatim', bowman && bowman['אירוע_en'] === 'Testimony - Vice Chair for Supervision Michelle W. Bowman');
  ok('E: schedule only, no numbers', bowman && !('בפועל' in bowman) && !('קודם' in bowman) && !('צפי' in bowman));
  const powell = r.candidates.find((c) => /פאוול/.test(c['אירוע']));
  ok('E: Powell speech Dec 3 20:00 Israel, importance 1, specific event URL',
    powell && powell['תאריך'] === '2026-12-03' && powell['שעה'] === '20:00' && powell['חשיבות'] === 1
    && powell['קישור'] === 'https://www.federalreserve.gov/newsevents/speech/powell20261203a.htm', JSON.stringify(powell));
  ok('E: no H.15 / FOMC duplication from the events page',
    !r.candidates.some((c) => /H\.15|FOMC Minutes/i.test(c['אירוע_en'] || '')));
  ok('E: excluded categories are listed in skipped[]',
    r.skipped.some((x) => /Statistical Releases/.test(x.reason)) && r.skipped.some((x) => /FOMC Meetings/.test(x.reason)));
}

// --- F. UI: chip in drawCal, grid untouched, sw bumped ---
{
  const html = read('index.html');
  ok('F: CAL_K reads קישור', html.includes("link:['link','url','קישור']"));
  ok('F: מקור fallback limited to http(s)', /if\(!r\.link\)\{ const src=String\(o\['מקור'\]/.test(html) && html.includes('/^https?:\\/\\//i.test(src)'));
  ok('F: chip on the subtitle line with safe link attrs',
    html.includes('class="clink"') && html.includes('target="_blank"') && html.includes('rel="noopener noreferrer"') && html.includes('דוח ↗'));
  ok('F: r.link itself must be http(s) before the chip renders',
    html.includes('${r.link && /^https?:\\/\\//i.test(r.link) ? `<a class="clink"'));
  ok('F: chip ids ui-1611/ui-1612 registered in English and used by the chip (ui-1607..1610 are the ETF fund labels, also present on main)',
    read('i18n-en.js').includes('"ui-1611": "Official report"') && read('i18n-en.js').includes('"ui-1612": "Report ↗"')
    && /class="clink"[^`]*ui-1611/.test(html) && /class="clink"[^`]*ui-1612/.test(html)
    && !/class="clink"[^`]*ui-160[78]/.test(html));
  ok('F: chip style block present, dark + light',
    html.includes('<style id="cal-official-link">') && html.includes('a.clink{') && html.includes('html:not(.dark) a.clink{'));
  ok('F: 5-column grid and 370px tightening unchanged',
    html.includes('.crow{display:grid;grid-template-columns:40px minmax(0,1fr) 48px 48px 48px')
    && html.includes('@media (max-width:370px){.crow{grid-template-columns:38px minmax(0,1fr) 44px 44px 44px'));
}

// --- G/H. repo hygiene ---
{
  const mb = execSync('git merge-base origin/main HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
  const changed = execSync(`git diff --name-only ${mb} -- calendar.json news.json reports.json`, { cwd: ROOT, encoding: 'utf8' }).trim();   // merge-base: the publisher keeps committing packets to main, so a plain origin/main diff flags main's own news.json commits
  ok('G: no changes to calendar.json / news.json / reports.json', changed === '', changed);
  const shell = (text) => Number(text.match(/const CACHE = 'portfolio-shell-v(\d+)';/)?.[1]);
  const baseSw = execSync(`git show ${mb}:sw.js`, { cwd: ROOT, encoding: 'utf8' });
  const htmlChanged = execSync(`git diff --name-only ${mb} -- index.html`, { cwd: ROOT, encoding: 'utf8' }).trim() !== '';
  const appVer = Number((read('index.html').match(/const APP_VER = (\d+);/) || [])[1]);
  /* v521: the release number is the product version, not a counter, so a branch can move it forward by
     more than one (v520 is a separate approved change). The guard is: it moved, and it matches APP_VER. */
  ok('G: service worker has a valid shell version, moves forward for an unmerged index.html change, and matches APP_VER',
    shell(read('sw.js')) >= 361 && (!htmlChanged || shell(read('sw.js')) > shell(baseSw)) && shell(read('sw.js')) === appVer);
  ok('H: no package.json added (node built-ins only)', !fs.existsSync(path.join(ROOT, 'package.json')));
}

console.log(failed ? `\n${failed} FAILURES` : '\nALL PASS');
process.exit(failed ? 1 : 0);
