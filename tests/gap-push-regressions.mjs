/* v517: The Gap push, one alert per review. Opt-in, ticker only, no company name, no price, no action word.
   Run: node tests/gap-push-regressions.mjs */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const G = require('../scripts/push-gap.cjs');
require('../alerts-core.js');
const A = globalThis.AlertsCore;
const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');

const row = (id, ticker, status = 'active', extra = {}) => Object.assign(
  { id, ticker, name: ticker + ' Holdings', status, status_date: '2027-01-01', status_note: 'Initial publication',
    published_at: '2027-01-01T16:45:00+02:00', fair_value: 100, method: '30x FCF', confidence: 'medium-high', horizon: 'Quarters to 1 year',
    price_at_publication: 80, gap_pct: 25, key_numbers: [{ label: 'X', value: '1' }] }, extra);
const index = (...rows) => rows;
const NOW = '2027-01-01T16:00:00.000Z';
const counts = (events, reviews = 0) => ({ new: events.added.length, status: events.updated.length, reviews });
const seeded = (...rows) => G.readSeen(JSON.parse(G.seenBody(new Map(), G.readIndex(index(...rows)), new Date(NOW))));
const send = (events) => G.plan(events).map(s => G.payloadFor({ ...s, items: itemsFor(s, events) }, NOW, counts(events)));
const itemsFor = (step, events) => {
  const all = [...(events.added || []), ...(events.updated || [])];
  const by = new Map(all.map(e => [e.id, e]));
  return (step.ids || []).map(id => by.get(id) || { id, hash: '' });
};

// 1. a new review is one push carrying its ticker
{
  const before = [row('2026-12-31-AAA', 'AAA')];
  const events = G.diffSeen(seeded(...before), G.readIndex(index(...before, row('2027-01-01-BBB', 'BBB'))));
  assert.deepEqual(events.added.map(e => e.id), ['2027-01-01-BBB']);
  const out = send(events);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, 'The Gap');
  assert.equal(out[0].body, 'New research in The Gap: BBB');
  assert.equal(G.payloadProblem(out[0]), null);
  assert.equal(out[0].key, 'gap|2027-01-01-BBB|' + G.contentHash(row('2027-01-01-BBB', 'BBB')).slice(0, 12), 'single key = id + content hash');
  console.log('PASS a new review sends one push with its ticker');
}

// 2. a missing or unusable ticker never blocks the run: that event goes out in the count shape
{
  const before = [row('2026-12-31-AAA', 'AAA')];
  for (const bad of ['', 'not a ticker', 'A B', '$AAPL', '1234', 'WAY-TOO-LONG-TICKER-NAME']) {
    const events = G.diffSeen(seeded(...before), G.readIndex(index(...before, row('2027-01-01-BBB', bad))));
    assert.equal(events.added.length, 1, 'the event still exists');
    const out = send(events);
    assert.equal(out.length, 1);
    assert.equal(out[0].body, '1 new review in The Gap', 'count shape for ' + JSON.stringify(bad));
    assert.equal(G.payloadProblem(out[0]), null, 'and it passes the Worker contract');
  }
  // a lower-case ticker in the index is normalised, not rejected
  assert.equal(G.diffSeen(seeded(), G.readIndex(index(row('2027-01-01-CCC', 'aaa')))).added[0].ticker, 'AAA');
  console.log('PASS a missing ticker goes out as "1 new review in The Gap" instead of blocking the run');
}

// 3. a row removed and added back with identical content never pushes again
{
  const bbb = row('2027-01-01-BBB', 'BBB');
  const base = seeded(bbb);
  assert.deepEqual(G.diffSeen(base, G.readIndex(index(bbb))).added, []);
  assert.deepEqual(G.diffSeen(base, G.readIndex(index(row('2027-01-01-CCC', 'CCC')))).removed, ['2027-01-01-BBB']);
  assert.deepEqual(G.diffSeen(base, G.readIndex(index(bbb))).added, [], 'still not new after it left the index');
  console.log('PASS a re-added identical row does not push');
}

// 4. a status change is one push, with the ticker
{
  const before = [row('2026-12-31-AAA', 'AAA')];
  const events = G.diffSeen(seeded(...before), G.readIndex(index(row('2026-12-31-AAA', 'AAA', 'invalidated', { status_note: 'Thesis invalidated' }))));
  assert.deepEqual(events.updated.map(e => e.id), ['2026-12-31-AAA']);
  const out = send(events);
  assert.equal(out.length, 1);
  assert.equal(out[0].body, 'A review in The Gap was updated: AAA');
  console.log('PASS a status change sends one updated push with its ticker');
}

// 5. updated wording: 1 / 2-4 / 5+, never a partial list
{
  const five = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'].map(t => row('2026-12-31-' + t, t));
  const base = seeded(...five.map(r => ({ ...r })));
  const changed = five.map((r, i) => (i < 5 ? row(r.id, r.ticker, 'active', { status_note: 'Note ' + i }) : r));
  const events = G.diffSeen(base, G.readIndex(index(...changed)));
  assert.equal(events.updated.length, 5);
  const out = send(events);
  assert.equal(out.length, 1, 'one combined push');
  assert.equal(out[0].body, '5 reviews in The Gap were updated', 'never a partial list');
  // the plural wording is the combined form: two updates together with two new reviews makes a four-event run
  const twoBase = seeded(...five.slice(0, 2).map(r => ({ ...r })));
  const twoEvents = G.diffSeen(twoBase, G.readIndex(index(
    row(five[0].id, 'AAA', 'active', { status_note: 'N0' }), row(five[1].id, 'BBB', 'active', { status_note: 'N1' }),
    row('2027-01-01-XXX', 'XXX'), row('2027-01-01-YYY', 'YYY'))));
  const twoOut = send(twoEvents);
  assert.equal(twoOut.length, 2, 'one combined push per kind');
  assert.equal(twoOut[1].body, 'Reviews in The Gap were updated: AAA, BBB');
  // two updates alone are two individual pushes, each with the single sentence
  assert.deepEqual(send(G.diffSeen(twoBase, G.readIndex(index(row(five[0].id, 'AAA', 'active', { status_note: 'N0' }), row(five[1].id, 'BBB', 'active', { status_note: 'N1' }))))).map(x => x.body),
    ['A review in The Gap was updated: AAA', 'A review in The Gap was updated: BBB']);
  const one = G.diffSeen(seeded(...five.slice(0, 1).map(r => ({ ...r }))), G.readIndex(index(row(five[0].id, 'AAA', 'active', { status_note: 'changed' }))));
  assert.equal(send(one)[0].body, 'A review in The Gap was updated: AAA');
  console.log('PASS updated wording: one, two to four, five or more');
}

// 6. more than three events in a run: one combined push per kind; four new still lists the tickers
{
  const four = ['AAA', 'BBB', 'CCC', 'DDD'].map(t => row('2027-01-01-' + t, t));
  const events = G.diffSeen(seeded(), G.readIndex(index(...four)));
  const out = send(events);
  assert.equal(out.length, 1);
  assert.equal(out[0].body, 'New research in The Gap: AAA, BBB, CCC, DDD', 'four tickers still list, not a count');
  const five = [...four, row('2027-01-01-EEE', 'EEE')];
  assert.equal(send(G.diffSeen(seeded(), G.readIndex(index(...five))))[0].body, '5 new reviews in The Gap');
  const three = send(G.diffSeen(seeded(), G.readIndex(index(...four.slice(0, 3)))));
  assert.equal(three.length, 3, 'three goes out one by one');
  console.log('PASS 4+ in a run is one combined push, 3 is three pushes');
}

// 7. night hold 23:00-07:00 Israel: one combined push per kind in the morning
{
  const before = [row('2026-12-31-AAA', 'AAA')];
  const tonight = G.diffSeen(seeded(...before), G.readIndex(index(...before, row('2027-01-01-TRU', 'TRU'), row('2027-01-01-GDDY', 'GDDY'))));
  assert.equal(G.decide({ seeded: true, events: tonight, night: true }).action, 'hold');
  const morning = G.diffSeen(seeded(...before), G.readIndex(index(...before, row('2027-01-01-TRU', 'TRU'), row('2027-01-01-GDDY', 'GDDY'), row('2027-01-01-ADSK', 'ADSK'))));
  const merged = G.mergeEvents(tonight, morning);
  const out = G.nightPlan(merged).map(s => G.payloadFor({ ...s, items: itemsFor(s, merged) }, NOW, counts(merged)));
  assert.equal(out.length, 1);
  assert.equal(out[0].body, 'New research in The Gap: TRU, GDDY, ADSK');
  assert.match(out[0].key, /^gap\|c\|[a-f0-9]{16}$/, 'combined key = hash of the id:hash pairs');
  // a mixed night is two pushes, one per kind
  const mixed = G.mergeEvents(merged, { added: [], updated: [{ id: '2026-12-31-AAA', ticker: 'AAA', hash: 'h', reason: 'status' }] });
  assert.equal(G.nightPlan(mixed).length, 2);
  // five new at night is the count form
  const five = G.mergeEvents({ added: ['A', 'B', 'C', 'D', 'E'].map(t => ({ id: '2027-01-01-' + t, ticker: t, hash: t })), updated: [] }, { added: [], updated: [] });
  assert.equal(G.payloadFor({ ...G.nightPlan(five)[0], items: five.added }, NOW, counts(five)).body, '5 new reviews in The Gap');
  console.log('PASS night hold, then combined morning pushes');
}

// 8. no daily cap: two runs on the same Israel day both send
{
  const one = G.diffSeen(seeded(), G.readIndex(index(row('2027-01-01-AAA', 'AAA'))));
  const two = G.diffSeen(seeded(), G.readIndex(index(row('2027-01-01-BBB', 'BBB'))));
  assert.equal(G.decide({ seeded: true, events: one, night: false }).action, 'send');
  assert.equal(G.decide({ seeded: true, events: two, night: false }).action, 'send');
  assert.equal(G.decide.toString().includes('sentToday'), false, 'the cap parameter is gone');
  console.log('PASS every run with events sends: the one-a-day cap is gone');
}

// 9. first run seeds, and a baseline written under an older field set is backfilled silently
{
  const rows = [row('2026-12-31-AAA', 'AAA'), row('2027-01-01-BBB', 'BBB')];
  assert.equal(G.decide({ seeded: false, events: G.diffSeen(new Map(), G.readIndex(index(...rows))), night: false }).action, 'seed');
  const body = JSON.parse(G.seenBody(new Map(), G.readIndex(index(...rows)), new Date(NOW)));
  assert.equal(body.version, 2);
  assert.equal(body.hash_version, G.HASH_VERSION);
  assert.equal(typeof body.reviews['2027-01-01-BBB'].hash, 'string');
  // an entry with an older hash version (or none) must not raise an "updated" push
  const old = G.readSeen({ reviews: { '2026-12-31-AAA': { status: 'active', hash: 'deadbeef', hv: 1, ticker: 'AAA' } } });
  const ev = G.diffSeen(old, G.readIndex(index(row('2026-12-31-AAA', 'AAA', 'active', { fair_value: 120 }))));
  assert.deepEqual(ev.updated, [], 'no updated event from the field-set change');
  assert.deepEqual(ev.stale, ['2026-12-31-AAA'], 'but it is marked for a silent backfill');
  console.log('PASS seed, and the field-set migration never alerts');
}

// 10. content hash: the conclusion counts, recalculated numbers do not
{
  const base = row('2026-12-31-AAA', 'AAA');
  const base2 = seeded(base);
  const h = r => G.diffSeen(base2, G.readIndex(index(r))).updated.length;
  for (const f of ['fair_value', 'method', 'confidence', 'horizon']) assert.equal(h({ ...base, [f]: 'changed' }), 1, f + ' is content');
  for (const f of ['price_at_publication', 'gap_pct', 'key_numbers']) assert.equal(h({ ...base, [f]: 'changed' }), 0, f + ' is not content');
  console.log('PASS fair value, method, confidence and horizon alert; price, gap and key numbers do not');
}

// 11. deterministic keys: the same events always produce the same key, and two different sets never collide
{
  const rows = ['AAA', 'BBB'].map(t => row('2027-01-01-' + t, t));
  const events = G.diffSeen(seeded(), G.readIndex(index(...rows)));
  const a = send(events), b = send(events);
  assert.deepEqual(a.map(x => x.key), b.map(x => x.key), 're-running the same events cannot produce a new key');
  assert.equal(a[0].key, 'gap|2027-01-01-AAA|' + G.contentHash(rows[0]).slice(0, 12));
  const combined = send(G.diffSeen(seeded(), G.readIndex(index(...rows, row('2027-01-01-CCC', 'CCC'), row('2027-01-01-DDD', 'DDD')))));
  assert.equal(combined.length, 1);
  assert.match(combined[0].key, /^gap\|c\|[a-f0-9]{16}$/);
  assert.equal(combined[0].key, send(G.diffSeen(seeded(), G.readIndex(index(...rows, row('2027-01-01-CCC', 'CCC'), row('2027-01-01-DDD', 'DDD')))))[0].key);
  console.log('PASS keys are deterministic and content-derived');
}

// 12. the payload contract: six fields, the fixed shapes, nothing else
{
  const events = G.diffSeen(seeded(), G.readIndex(index(row('2027-01-01-AAA', 'AAA'))));
  const body = send(events)[0];
  assert.deepEqual(Object.keys(body).sort(), ['at', 'body', 'counts', 'key', 'kind', 'title'],
    'exactly the six fields the Worker accepts, and no device, portfolio, watchlist or symbol field');
  assert.equal(G.payloadProblem(body), null);
  assert.equal(G.bodyProblem('New research in The Gap: AAA, BBB, CCC, DDD'), null);
  assert.equal(G.bodyProblem('New research in The Gap: AAA, BBB, CCC, DDD, EEE'), 'text', 'five tickers in the list form');
  assert.equal(G.bodyProblem('A review in The Gap was updated: AAA, BBB'), 'text', 'a partial list under the single sentence');
  assert.equal(G.bodyProblem('Reviews in The Gap were updated: AAA'), 'text', 'one ticker under the plural sentence');
  assert.equal(G.bodyProblem('Reviews in The Gap were updated: AAA, BBB'), null);
  assert.equal(G.bodyProblem('1 new review in The Gap'), null);
  assert.equal(G.bodyProblem('0 new reviews in The Gap'), 'text');
  assert.equal(G.bodyProblem('1 review in The Gap was updated'), null);
  assert.equal(G.bodyProblem('3 reviews in The Gap were updated'), null);
  assert.equal(G.bodyProblem('New research in The Gap: AAA +12%'), 'text', 'a figure');
  assert.equal(G.bodyProblem('New research in The Gap: Uber Technologies'), 'text', 'a company name');
  assert.equal(G.bodyProblem('New research in The Gap: AAA BUY'), 'text', 'an action word');
  assert.equal(G.bodyProblem('New research in The Gap'), 'text', 'the old bare sentence');
  assert.equal(G.bodyProblem('New research in The Gap: aaa'), 'text', 'a lower-case ticker');
  assert.equal(G.payloadProblem({ ...body, title: 'The Gap: AAA' }), 'title');
  assert.equal(G.payloadProblem({ ...body, reason: 'new' }), 'fields');
  assert.equal(G.payloadProblem({ ...body, counts: { new: -1 } }), 'counts');
  assert.equal(G.payloadProblem({ ...body, key: 'gap|with space' }), 'key');
  console.log('PASS the payload is one of the fixed shapes and nothing else');
}

// 13. tickers are the only index identifier allowed; names and ids are still caught by the log-only guard
{
  const raw = index(row('2027-01-01-RDDT', 'RDDT', 'active', { name: 'Reddit' }));
  const body = send(G.diffSeen(seeded(), G.readIndex(raw)))[0];
  assert.deepEqual(G.leakCheck([body], raw), [], 'the ticker in the text is expected and not flagged');
  assert.deepEqual(G.leakCheck([{ ...body, body: 'Reddit is cheap' }], raw), ['reddit'], 'a name is caught');
  assert.deepEqual(G.leakCheck([body], raw), [], 'the id inside the key is not scanned: only the title and the body are');
  console.log('PASS tickers pass, names are flagged');
}

// 14. --combine-once sends one push listing the tickers, never the count
{
  const rows = ['ADSK', 'GDDY', 'TRU'].map(t => row('2027-01-01-' + t, t));
  const events = G.diffSeen(seeded(), G.readIndex(index(...rows)));
  const combined = G.nightPlan(events).map(s => G.payloadFor({ ...s, items: itemsFor(s, events) }, NOW, counts(events)));
  assert.equal(combined.length, 1);
  assert.equal(combined[0].body, 'New research in The Gap: ADSK, GDDY, TRU');
  assert.equal(G.plan(events).length, 3, 'without the switch the same three events are three pushes');
  console.log('PASS combine_once lists the tickers in one push');
}

// 15. opt-in off by default, the toggle exists, and the app builds the same texts the sender does
{
  const html = read('index.html');
  assert.match(html, /var AL_DEF = \{on:false, gap:false,/, 'The Gap is off by default');
  assert.match(html, /data-al="gap" aria-label="The Gap"/, 'the settings toggle exists');
  assert.match(html, /kind==='gap'[\s\S]{0,200}setTab\('gap'\)/, 'tapping the push opens The Gap list');
  assert.equal(A.GAP_PUSH.title, 'The Gap');
  assert.equal(A.gapBody('newMany', ['TRU']), 'New research in The Gap: TRU');
  assert.equal(A.gapBody('status', ['GDDY']), 'A review in The Gap was updated: GDDY');
  assert.equal(A.gapBody('statusMany', ['GDDY', 'TRU']), 'Reviews in The Gap were updated: GDDY, TRU');
  assert.equal(A.gapBody('newCount', null, 1), '1 new review in The Gap');
  assert.equal(A.gapBody('newCount', null, 6), '6 new reviews in The Gap');
  assert.equal(A.gapBody('statusCount', null, 4), '4 reviews in The Gap were updated');
  console.log('PASS off by default, and the app builds the same texts the sender does');
}

console.log('\nAll The Gap push checks passed.');
