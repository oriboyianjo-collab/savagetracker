/* v511: The Gap push. One generic notification per Israel day, opt-in, never about a specific company.
   Run: node tests/gap-push-regressions.mjs */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const G = require('../scripts/push-gap.cjs');
require('../alerts-core.js');
const A = globalThis.AlertsCore;
const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');

const row = (id, status = 'active', extra = {}) => Object.assign({ id, ticker: 'TST', name: 'Test Co', status }, extra);
const index = (...rows) => rows;
const DAY = '2027-01-01';

// 1. a new review raises the "new research" push, and only once per run
{
  const seen = G.readIndex(index(row('2027-01-01-AAA')));
  const current = G.readIndex(index(row('2027-01-01-AAA'), row('2027-01-02-BBB')));
  const events = G.diffSeen(seen, current);
  assert.deepEqual(events.added, ['2027-01-02-BBB']);
  assert.deepEqual(events.statusChanged, []);
  assert.equal(G.decide({ seeded: true, events, night: false, sentToday: false }).action, 'send');
  const body = G.payloadFor(events, DAY, { new: 1, status: 0, reviews: 2 });
  assert.equal(body.title, 'The Gap');
  assert.equal(body.body, 'New research in The Gap');
  assert.equal(body.kind, 'gap');
  console.log('PASS a new review sends one generic "new research" push');
}

// 2. a status change raises the "updated" push, and outranks a new review in the same run
{
  const seen = G.readIndex(index(row('2026-12-31-AAA'), row('2026-12-31-CCC')));
  const current = G.readIndex(index(row('2026-12-31-AAA', 'invalidated'), row('2026-12-31-CCC'), row('2027-01-01-DDD')));
  const events = G.diffSeen(seen, current);
  assert.deepEqual(events.statusChanged, [{ id: '2026-12-31-AAA', from: 'active', to: 'invalidated' }]);
  assert.deepEqual(events.added, ['2027-01-01-DDD']);
  const body = G.payloadFor(events, DAY, { new: 1, status: 1, reviews: 3 });
  assert.equal(body.body, 'A review in The Gap was updated');
  assert.equal(G.decide({ seeded: true, events, night: false, sentToday: false }).action, 'send');
  console.log('PASS a status change sends the generic "updated" push');
}

// 3. the first run only seeds: nothing is sent, and the baseline holds every current review
{
  const current = G.readIndex(index(row('2026-12-31-AAA'), row('2027-01-01-BBB')));
  const events = G.diffSeen({}, current);
  assert.equal(events.added.length, 2, 'against an empty baseline everything looks new');
  assert.equal(G.decide({ seeded: false, events, night: false, sentToday: false }).action, 'seed');
  console.log('PASS the first run seeds the seen-state and sends nothing');
}

// 4. edits that are not a new id or a status change never raise an event
{
  const seen = G.readIndex(index(row('2026-12-31-AAA', 'active', { key_numbers: [], gap_pct: 30, fair_value: 10 })));
  const current = G.readIndex(index(row('2026-12-31-AAA', 'active', { key_numbers: [{ label: 'TEST', value: '$1.0B TEST' }], gap_pct: 44, fair_value: 12, horizon: 'changed' })));
  const events = G.diffSeen(seen, current);
  assert.deepEqual(events.added, []);
  assert.deepEqual(events.statusChanged, []);
  assert.equal(G.decide({ seeded: true, events, night: false, sentToday: false }).action, 'none');
  console.log('PASS key numbers, prices, gaps and other edits raise nothing');
}

// 5. night hold 23:00-07:00 Israel: hold tonight, one push in the morning carrying both nights
{
  const seen = G.readIndex(index(row('2026-12-31-AAA')));
  const tonight = G.diffSeen(seen, G.readIndex(index(row('2026-12-31-AAA'), row('2027-01-01-BBB'))));
  assert.equal(G.decide({ seeded: true, events: tonight, night: true, sentToday: false }).action, 'hold');
  const held = tonight;
  const morning = G.diffSeen(seen, G.readIndex(index(row('2026-12-31-AAA'), row('2027-01-01-BBB'), row('2027-01-01-CCC'))));
  assert.equal(G.decide({ seeded: true, events: morning, night: false, sentToday: false }).action, 'send');
  const merged = G.mergeEvents(held, morning);
  assert.deepEqual(merged.added.sort(), ['2027-01-01-BBB', '2027-01-01-CCC'], 'the morning push carries what the night held');
  const body = G.payloadFor(merged, DAY, { new: 2, status: 0, reviews: 3 });
  assert.equal(body.body, 'New research in The Gap');
  assert.equal(body.counts.new, 2);
  console.log('PASS night hold, then one morning push with everything the night held');
}

// 6. daily cap: one Gap push per Israel day, the rest folds into the next day
{
  const events = G.diffSeen(G.readIndex(index(row('2026-12-31-AAA'))), G.readIndex(index(row('2026-12-31-AAA'), row('2027-01-01-BBB'))));
  assert.equal(G.decide({ seeded: true, events, night: false, sentToday: true }).action, 'fold');
  console.log('PASS a second event on the same day does not send a second push');
}

// 7. toggle off = nothing: the pref ships off, the sender has no per-device field, and the alert text is fixed
{
  const html = read('index.html');
  assert.match(html, /var AL_DEF = \{on:false, gap:false,/, 'The Gap is off by default');
  assert.match(html, /data-al="gap" aria-label="The Gap"/, 'the settings toggle exists');
  assert.match(html, /kind==='gap'[\s\S]{0,200}setTab\('gap'\)/, 'tapping the push opens The Gap list');
  const body = G.payloadFor({ added: ['2027-01-01-BBB'], statusChanged: [] }, DAY, { new: 1, status: 0, reviews: 2 });
  assert.deepEqual(Object.keys(body).sort(), ['at', 'body', 'counts', 'key', 'kind', 'title'],
    'the payload carries exactly the six fields the Worker accepts, and no device, portfolio, watchlist or symbol field');
  assert.equal(A.gapNotification('new').body, 'New research in The Gap');
  assert.equal(A.gapNotification('status').body, 'A review in The Gap was updated');
  assert.equal(A.notificationTitle({ kind: 'gap', title: 'The Gap' }), 'The Gap');
  // The Worker refuses anything but these exact texts, so the script must never send a variant of its own.
  assert.equal(body.title, A.GAP_PUSH.new.title, 'the title is the fixed one');
  assert.equal(body.title, A.GAP_PUSH.status.title, 'both texts share one title');
  assert.ok([A.GAP_PUSH.new.body, A.GAP_PUSH.status.body].includes(body.body), 'the body is one of the two fixed sentences');
  const tampered = { ...body, body: body.body + ' UBER' };
  assert.ok(![A.GAP_PUSH.new.body, A.GAP_PUSH.status.body].includes(tampered.body), 'a personalised body fails the same check the Worker applies');
  assert.ok(G.leakCheck(tampered, index(row('2027-01-01-UBER', 'active', { ticker: 'UBER', name: 'Uber Technologies' }))).length > 0, 'the last-line-of-defence guard catches a ticker appended to the text');
  // The gate is the Worker's rule, never a scan of the index: KEY (KeyCorp), AT, GAP (Gap Inc., whose name is in
  // every title and body) and IT (inside the word "title") must all leave a normal push untouched.
  const tricky = index(
    row('2027-01-01-IT', 'active', { ticker: 'IT', name: 'Gartner' }),
    row('2027-01-01-KEY', 'active', { ticker: 'KEY', name: 'KeyCorp' }),
    row('2027-01-01-AT', 'active', { ticker: 'AT', name: 'Atlantic Power' }),
    row('2027-01-01-GAP', 'active', { ticker: 'GAP', name: 'Gap Inc.' })
  );
  assert.equal(G.payloadProblem(body), null, 'the fixed text passes whatever tickers the index holds');
  assert.equal(G.payloadProblem({ ...body, body: body.body + ' UBER' }), 'text', 'a body outside the two fixed sentences is refused');
  assert.equal(G.payloadProblem({ ...body, title: 'The Gap: UBER' }), 'title', 'a title outside the fixed one is refused');
  assert.equal(G.payloadProblem({ ...body, reason: 'new' }), 'fields', 'a seventh field is refused');
  assert.equal(G.payloadProblem({ ...body, counts: { new: -1 } }), 'counts', 'a negative count is refused');
  assert.equal(G.leakCheck(body, tricky).includes('uber'), false, 'the log-only scan never blocks a clean payload');
  console.log('PASS off by default, no per-device payload, one fixed text for everyone');
}

// 8. the push body can never carry a ticker, a name or an id from the index
{
  const raw = index(row('2027-01-01-RDDT', 'active', { ticker: 'RDDT', name: 'Reddit' }), row('2026-12-31-INTU', 'active', { ticker: 'INTU', name: 'Intuit' }));
  const body = G.payloadFor({ added: ['2027-01-01-RDDT'], statusChanged: [] }, DAY, { new: 1, status: 0, reviews: 2 });
  assert.deepEqual(G.leakCheck(body, raw), [], 'the real payload leaks nothing');
  const text = JSON.stringify(body);
  for (const v of ['RDDT', 'INTU', 'Reddit', 'Intuit', '2027-01-01-RDDT']) assert.equal(text.includes(v), false, v + ' must not appear');
  assert.equal([G.TEXT.new.body, G.TEXT.status.body].includes(body.body), true, 'the body is one of the two fixed sentences');
  // and the guard is not a no-op: a body that did name the company is caught
  const leaky = Object.assign({}, body, { body: 'Reddit is cheap' });
  assert.deepEqual(G.leakCheck(leaky, raw), ['reddit'], 'the name is caught');
  console.log('PASS the generic body never contains a ticker, name or id, and the guard catches a leak');
}

console.log('\nAll The Gap push checks passed.');
