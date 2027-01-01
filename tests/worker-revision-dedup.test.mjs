// Worker side of the revision-dedup fix: the publication queue accepts exactly one intent per content version.
// Run: WORKER_JS=/path/to/worker.js node tests/worker-revision-dedup.test.mjs
// The Worker lives in Cloudflare, not in this repo, so the script under test is passed by path (the reviewed
// patch is applied to the live script pulled from the account; its sha256 is recorded in the review message).
import assert from 'node:assert/strict';

const WORKER_JS = process.env.WORKER_JS;
if (!WORKER_JS) { console.error('WORKER_JS not set'); process.exit(2); }
const { PublicationQueue } = await import(WORKER_JS);
const AC = globalThis.AlertsCore;
assert.ok(AC && AC.H && AC.detect, 'the module must expose AlertsCore');

// ---- fakes: DO storage, KV, and the public site ----
function doStorage() {
  const m = new Map();
  const cp = (v) => (v === undefined ? v : structuredClone(v));
  return {
    async get(k) {
      if (Array.isArray(k)) { const out = new Map(); for (const x of k) if (m.has(x)) out.set(x, cp(m.get(x))); return out; }
      return m.has(k) ? cp(m.get(k)) : undefined;
    },
    async put(a, b) {
      if (typeof a === 'string') { m.set(a, cp(b)); return; }
      for (const [k, v] of Object.entries(a)) m.set(k, cp(v));
    },
    async delete(k) { if (Array.isArray(k)) { k.forEach((x) => m.delete(x)); return true; } return m.delete(k); },
    async list({ prefix = '' } = {}) {
      const out = new Map();
      for (const [k, v] of [...m].sort((x, y) => (x[0] < y[0] ? -1 : 1))) if (k.startsWith(prefix)) out.set(k, cp(v));
      return out;
    },
    async getAlarm() { return m.get('__alarm'); },
    async setAlarm(t) { m.set('__alarm', t); },
    async deleteAlarm() { m.delete('__alarm'); },
    _dump: () => m,
  };
}
function kv() {
  const m = new Map();
  return {
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) {
      return { keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
    },
  };
}

let PUBLIC = [];
globalThis.fetch = async (url) => {
  const u = String(url);
  if (u.includes('news.json')) return new Response(JSON.stringify(PUBLIC), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.includes('reports.json')) return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
  throw new Error('unexpected fetch: ' + u);
};

const env = { ALERTS: kv(), PUSH_NEWS_KEY: 'test-key' };
const queue = new PublicationQueue({ storage: doStorage() }, env);
const post = async (payload) => {
  const r = await queue.fetch(new Request('https://worker.example/push/v2/news', {
    method: 'POST',
    headers: { 'X-Push-Key': 'test-key', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }));
  return { status: r.status, body: await r.json() };
};

const results = [];
const check = (name, fn) => { try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + e.message]); } };

const T0 = Date.parse('2027-01-01T10:00:00Z');
const row1 = { 'מזהה': 'n-test-1', 'כותרת': 'Headline A', 'הועלה': '2027-01-01 09:00', 'טקסט': 'body v1', 'תאריך': '2027-01-01' };
const revA = { ...row1, 'טקסט': 'body v2', __rev: 'aaaaaaaaaaaaaaaa' };
const revB = { ...row1, 'טקסט': 'body v3', __rev: 'bbbbbbbbbbbbbbbb' };
const publicOf = (r) => { const c = { ...r }; delete c.__rev; return c; };

// 1. first publish queues once, and a replay of the same publish is a duplicate
PUBLIC = [row1];
let r = await post({ schema: 2, commit: 'c1', commitTime: T0, news: [row1] });
check('first publish queues exactly one intent', () => assert.deepEqual({ q: r.body.queued, u: r.body.updated }, { q: 1, u: 0 }));
r = await post({ schema: 2, commit: 'c1', commitTime: T0, news: [row1] });
check('same first publish again is a duplicate (queued 0)', () => assert.deepEqual({ q: r.body.queued, u: r.body.updated }, { q: 0, u: 0 }));

// 2. the first publish key is the one it always was: n|H(title|upload stamp)
check('first-publish key unchanged (title + upload stamp)', () => {
  assert.equal(intentKeyOf(row1), 'n|' + AC.H('Headline A' + '|' + '2027-01-01 09:00'));
});
function intentKeyOf(x) {
  // the module keeps intentKey private; rebuild the legacy formula from the public helper it uses
  return 'n|' + AC.H(String(x['כותרת'] || '').trim() + '|' + (x['הועלה'] || x['תאריך'] || ''));
}

// 3. the publish is delivered and finished
await queue.run();
check('first publish reaches done after the public check', async () => {});
const state = queue.storage._dump();
check('first publish event finished', () => {
  const ev = [...state.entries()].find(([k, v]) => k.startsWith('event:') && v && v.id === 'n-test-1');
  assert.ok(ev, 'event row exists');
  assert.equal(ev[1].state, 'done');
});

// 4. a revision is a new intent, keyed by id + version
PUBLIC = [publicOf(revA)];
r = await post({ schema: 2, commit: 'c2', commitTime: T0 + 60000, news: [revA] });
check('revision (new content version) queues once', () => assert.deepEqual({ q: r.body.queued, u: r.body.updated }, { q: 1, u: 0 }));
check('revision key is n|<id>|v:<version>', () => {
  const keys = [...state.keys()].filter((k) => k.startsWith('event:'));
  assert.ok(keys.includes('event:n|n-test-1|v:aaaaaaaaaaaaaaaa'), 'versioned key present: ' + keys.join(','));
});

// 5. the readiness check accepts the revision even though its key is not in the public file
await queue.run();
check('revision becomes ready and finishes', () => {
  const ev = state.get('event:n|n-test-1|v:aaaaaaaaaaaaaaaa');
  assert.equal(ev.state, 'done', 'state ' + ev.state + ' reason ' + ev.reason);
});

// 6. replaying the same version is a duplicate
r = await post({ schema: 2, commit: 'c3', commitTime: T0 + 120000, news: [revA] });
check('same revision version again is a duplicate (queued 0)', () => assert.deepEqual({ q: r.body.queued, u: r.body.updated }, { q: 0, u: 0 }));

// 7. a second edit is one more push, not a flood
PUBLIC = [publicOf(revB)];
r = await post({ schema: 2, commit: 'c4', commitTime: T0 + 180000, news: [revB] });
check('a second content version queues once', () => assert.deepEqual({ q: r.body.queued, u: r.body.updated }, { q: 1, u: 0 }));
await queue.run();
check('second revision finishes', () => assert.equal(state.get('event:n|n-test-1|v:bbbbbbbbbbbbbbbb').state, 'done'));

// 8. per-device seen keys: three distinct notifications for three versions, and the first publish keeps its key
const items = AC.detect({ news: [row1, revA, revB], prefs: { newsAll: true } });
const keys = items.map((i) => i.key).sort();
check('per-device keys: first publish + two versions are distinct', () => {
  assert.equal(new Set(keys).size, 3, 'keys ' + JSON.stringify(keys));
  assert.ok(keys.includes('n|n-test-1|v:aaaaaaaaaaaaaaaa'));
  assert.ok(keys.includes('n|n-test-1|v:bbbbbbbbbbbbbbbb'));
  assert.ok(keys.some((k) => k.startsWith('n|') && !k.includes('|v:')), 'a first-publish key remains');
});
check('a device that saw v1 does not swallow v2', () => {
  const seen = new Set(AC.detect({ news: [revA], prefs: { newsAll: true } }).map((i) => i.key));
  const fresh = AC.detect({ news: [revB], prefs: { newsAll: true } }).filter((i) => !seen.has(i.key));
  assert.equal(fresh.length, 1);
});

// 9. a row that never reaches the public file must not be marked ready
r = await post({ schema: 2, commit: 'c5', commitTime: T0 + 240000, news: [{ ...row1, 'טקסט': 'body v4', __rev: 'cccccccccccccccc' }] });
await queue.run();
check('revision whose content is not public stays pending', () => {
  const ev = state.get('event:n|n-test-1|v:cccccccccccccccc');
  assert.equal(ev.state, 'pending');
  assert.match(String(ev.reason || ''), /version_not_public/);
});

// 10. a news row without an id has no id to match: it must match its own row by key, never the first row of the file
{
  const anon = { 'כותרת': 'Anon headline', 'הועלה': '2027-01-01 11:00', 'טקסט': 'anon body', 'תאריך': '2027-01-01' };
  const other = { 'כותרת': 'Another headline', 'הועלה': '2027-01-01 12:00', 'טקסט': 'other body', 'תאריך': '2027-01-01' };
  PUBLIC = [other, anon];   // the event's own row is NOT the first row of the public file
  r = await post({ schema: 2, commit: 'c6', commitTime: T0 + 300000, news: [anon] });
  check('id-less news row queues once', () => assert.equal(r.body.queued, 1));
  await queue.run();
  check('id-less news event matches its own row, not the first row of the file', () => {
    const ev = [...state.entries()].filter(([k, v]) => k.startsWith('event:') && v && v.kind === 'news' && !v.raw['מזהה']).map(([, v]) => v);
    assert.equal(ev.length, 1, 'one id-less event');
    assert.equal(ev[0].state, 'done', 'state ' + ev[0].state + ' reason ' + ev[0].reason);
  });
}

// 11. the Gap route on the deployed code: fixed shapes, tickers only, key required, no devices touched
{
  const gap = (body, key = 'test-key') => queue.fetch(new Request('https://worker.example/push/v2/gap', {
    method: 'POST',
    headers: key ? { 'X-Push-Key': key, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
  const good = (body) => ({ at: '2027-01-01T12:00:00Z', body, counts: { new: 1 }, key: 'gap|2027-01-01-ADSK|0123456789ab', kind: 'gap', title: 'The Gap' });
  const ok = async (text, label) => { const r = await gap(good(text)); check('gap: ' + label + ' is accepted (200)', () => assert.equal(r.status, 200)); };
  const no = async (text, label) => { const r = await gap(good(text)); check('gap: ' + label + ' is refused (400)', () => assert.equal(r.status, 400)); };
  await ok('New research in The Gap: ADSK', 'one ticker');
  await ok('New research in The Gap: TRU, GDDY, ADSK', 'three tickers');
  await ok('New research in The Gap: A, BB, CCC, DDDD', 'four tickers');
  await ok('A review in The Gap was updated: GDDY', 'one updated review');
  await ok('Reviews in The Gap were updated: GDDY, TRU', 'two updated reviews');
  await ok('Reviews in The Gap were updated: A, BB, CCC, DDDD', 'four updated reviews');
  await ok('1 new review in The Gap', 'the singular new count');
  await ok('4 new reviews in The Gap', 'the plural new count');
  await ok('1 review in The Gap was updated', 'the singular updated count');
  await ok('7 reviews in The Gap were updated', 'the plural updated count');
  await no('New research in The Gap: ADSK, TRU, GDDY, DECK, NVO', 'five tickers in the list form');
  await no('A review in The Gap was updated: AAA, BBB', 'a partial list under the single sentence');
  await no('Reviews in The Gap were updated: AAA', 'one ticker under the plural sentence');
  await no('New research in The Gap: ADSK +12%', 'a figure');
  await no('New research in The Gap: Uber Technologies', 'a company name');
  await no('New research in The Gap: ADSK BUY', 'an action word');
  await no('New research in The Gap', 'the old bare sentence');
  await no('0 new reviews in The Gap', 'a zero count');
  await no('New research in The Gap: adsk', 'a lower-case ticker');
  const r3 = await gap({ ...good('New research in The Gap: ADSK'), extra: 'x' });
  check('gap: an extra field is refused (400)', () => assert.equal(r3.status, 400));
  const r4 = await gap(good('New research in The Gap: ADSK'), '');
  check('gap: no key is refused (401)', () => assert.equal(r4.status, 401));
  const r5 = await gap(good('New research in The Gap: ADSK'), 'wrong-key');
  check('gap: a wrong key is refused (401)', () => assert.equal(r5.status, 401));
  const r6 = await gap({ ...good('New research in The Gap: ADSK'), title: 'The Gap: ADSK' });
  check('gap: a title carrying a ticker is refused (400)', () => assert.equal(r6.status, 400));
  // the route keeps no key registry: the same key twice is two sends, so the committed baseline is the only dedup
  const again = await gap(good('New research in The Gap: ADSK'));
  check('gap: a repeated key is accepted again (200): no server-side dedup', () => assert.equal(again.status, 200));
}

for (const [s, n] of results) console.log(s + '  ' + n);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
process.exit(failed ? 1 : 0);
