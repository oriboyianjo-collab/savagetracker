import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import census from '../scripts/econ-calendar/sources/census.cjs';
import merge from '../scripts/econ-calendar/merge.cjs';
import { CATALOG } from '../scripts/econ-calendar/catalog.cjs';
import { candidate } from '../scripts/econ-calendar/sources/util.cjs';

const text = readFileSync(new URL('./fixtures/econ-retail-marts-table.txt', import.meta.url), 'utf8');
const date = '2026-12-16';
const names = ['census-retail-mm','census-retail-yy','census-retail-core-mm'];
const values = Object.fromEntries(names.map((name, i) => [name, { actual: ['+0.6%', '+4.3%', '-0.4%'][i], previous: ['-0.2%', '+3.9%', '+0.8%'][i] }]));
assert.deepEqual(census.parseRetailRelease(text), { releaseDate: date, periodYm: '2026-11', values });
const missing = census.parseRetailRelease(text.replace('3.9', '(S)')).values['census-retail-yy'];
assert.deepEqual(missing, { actual: '+4.3%', previous: undefined });
assert.deepEqual(census.parseRetailRelease(text.replace('Sep. 2026       Oct. 2025', 'Aug. 2026       Oct. 2025')).values, {});
assert.deepEqual(census.parseRetailRelease(text.replace('Oct. 2026 Preliminary', 'Oct. 2026 Something else')).values, {});

const entries = names.map((name) => CATALOG.find((entry) => entry.id === name));
const schedule = `<tr></tr><tr><td>Advance Monthly Sales for Retail and Food Services</td><td>December 16, 2026</td><td>8:30 AM</td><td>November 2026</td></tr>`;
const opts = { from: date, to: date, now: new Date(`${date}T13:29:59Z`) };
let requests = 0;
const mock = (err) => ({
  getText: async (url) => url === census.LIST ? schedule : '',
  get: async () => { requests++; throw err; },
});
const stopped = Object.assign(new Error('blocked'), { status: 403, code: 'HTTP_STOP' });
const early = await census.ingest(mock(stopped), opts);
assert.equal(requests, 0);
assert.equal(early.candidates.length, 3);
assert.deepEqual(early.candidates.map((c) => c['תקופה_en']), ['November · monthly', 'November · annual', 'November · monthly']);
assert.ok(early.candidates.every((c) => c['שעה'] === '15:30' && !('בפועל' in c)));
const late = await census.ingest(mock(stopped), { ...opts, now: new Date(`${date}T13:31:00Z`) });
assert.equal(requests, 1);
assert.ok(late.skipped.some((s) => s.source === 'census-retail' && s.date === date));

const retailSchedule = `<h2><strong>Advance Monthly Retail Trade Report</strong></h2><table>
<tr><td>Data Month</td><td>Release Date at 8:30 am</td></tr>
<tr><td>December 2026</td><td>January 15, 2027</td></tr></table>
<h2>Monthly Retail Trade Report</h2><table><tr><td>November 2026</td><td>January 15, 2027</td></tr></table>`;
const nextYear = await census.ingest({ getText: async (url) => url === census.RETAIL_SCHEDULE ? retailSchedule : '' },
  { from: '2027-01-14', to: '2027-01-16', now: new Date('2027-01-14T13:30:00Z') });
assert.equal(nextYear.candidates.length, 3);
assert.ok(nextYear.candidates.every((c) => c['תאריך'] === '2027-01-15' && c['שעה'] === '15:30' && c['תקופה_en'].startsWith('December · ')));

const patches = entries.map((entry) => candidate(entry, { date, time: '15:30', url: census.RETAIL_PDF,
  ...values[entry.id], meta: { strictOwnership: true } }));
const oldAnnual = { ...early.candidates[1], 'מזהה': 'c-0002', 'תקופה': 'נובמבר · חודשי', 'תקופה_en': 'November · monthly' };
for (const field of Object.keys(oldAnnual).filter((k) => k.startsWith('_'))) delete oldAnnual[field];
const annotated = { ...oldAnnual, 'הערה_en': 'Human note' };
const autoEn = { 'מזהה': 'c-0003', 'בפועל': '+1.1 מיליון חביות', 'אוטומציה': { 'בפועל': { by: merge.AUTOMATION, last: '+1.1 מיליון חביות' } } };
const human = { 'מזהה': 'c-0001', 'תאריך': date, 'מדינה': 'US', 'אירוע': entries[0].he,
  'בפועל': '8.0%', 'אוטומציה': { 'בפועל': { by: merge.AUTOMATION, agency: 'census', series: names[0], last: '+0.5%' } },
  'קודם_en': 'Human translation', 'צפי': 'Human forecast' };
const result = merge.applyCandidates([human, oldAnnual, autoEn], [...early.candidates, ...patches], { now: opts.now }).rows;
const [month, annual, oil, core] = result;
assert.equal(month['בפועל'], '8.0%');
assert.equal(month['בפועל_en'], undefined);
assert.equal(month['קודם_en'], 'Human translation');
assert.equal(month['צפי_en'], undefined);
assert.equal(annual['תקופה_en'], 'November · annual');
assert.equal(annual['בפועל_en'], '+4.3%');
assert.equal(oil['בפועל_en'], '+1.1 million barrels');
assert.equal(core['בפועל_en'], '-0.4%');
assert.equal(core['קודם_en'], '+0.8%');
assert.equal(core['מקור_בפועל'], census.RETAIL_PDF);
assert.equal(core['צפי'], undefined);
assert.equal(merge.applyCandidates([annotated], [early.candidates[1]], { now: opts.now }).rows[0]['תקופה_en'], 'November · monthly');
assert.equal(merge.applyCandidates(result, [...early.candidates, ...patches], { now: opts.now }).stats.filled, 0);
console.log('Retail regressions passed: six published values, ambiguous columns, missing data, release and HTTP guards, precise row match, provenance, human preservation, idempotence.');
