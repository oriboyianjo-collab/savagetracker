// Live-feed readiness before the POST (Ori, 2.1.2027): a push event can fire before GitHub Pages publishes the new
// news.json, and the run then posts an item the app does not show yet (the n-17122 run saw "0 new items" for exactly
// this reason). Before POSTing, push-news waits until the live feed carries the IDs this commit publishes: poll every
// 15 s for up to 180 s (Ori, 2.1.2027). An ID still missing after that is skipped for this run and left for the next one.
// Run: node tests/push-news-live-readiness.test.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
process.env.PUSH_STATE_FILE = (process.env.TMPDIR || '/tmp') + '/pushlive-state-' + process.pid + '.json';
const S = require(path.join(__dirname, '..', 'scripts', 'push-news.cjs'));

const results = [];
const check = async (name, fn) => { try { await fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + e.message]); } };

const row = (id, over = {}) => ({
  'מזהה': id, 'כותרת': 'Headline ' + id, 'כותרת_en': 'Headline ' + id, 'summary': 's', 'summary_en': 's',
  'טקסט': 'b', 'טקסט_en': 'b', 'תאריך': '2027-01-02', 'הועלה': '2027-01-02 10:00', 'מקורות': [{ label: 'Reuters' }], ...over,
});
// A feed stub: each call returns the next array, and the last one repeats.
const feed = (pages) => {
  let i = 0;
  return async () => ({ ok: true, status: 200, json: async () => pages[Math.min(i++, pages.length - 1)] });
};
const sleepSpy = () => { const calls = []; const fn = async (ms) => { calls.push(ms); }; fn.calls = calls; return fn; };

(async () => {
  await check('every new id already live: one poll, no waiting', async () => {
    const sleep = sleepSpy();
    const r = await S.waitForLiveNews(['n-2', 'n-3'], { fetch: feed([[row('n-1'), row('n-2'), row('n-3')]]), sleep });
    assert.deepEqual(r.live.sort(), ['n-2', 'n-3']);
    assert.deepEqual(r.missing, []);
    assert.equal(r.attempts, 1);
    assert.equal(sleep.calls.length, 0);
  });

  await check('the race case: the id lands on the third poll, and it is kept', async () => {
    const sleep = sleepSpy();
    const r = await S.waitForLiveNews(['n-9'], {
      fetch: feed([[row('n-1')], [row('n-1')], [row('n-1'), row('n-9')]]),
      sleep,
    });
    assert.deepEqual(r.live, ['n-9']);
    assert.deepEqual(r.missing, []);
    assert.equal(r.attempts, 3);
    assert.deepEqual(sleep.calls, [15000, 15000]);
  });

  await check('never live: skipped after 180 s of 15 s polls, and it does not throw', async () => {
    const sleep = sleepSpy();
    const r = await S.waitForLiveNews(['n-9'], { fetch: feed([[row('n-1')]]), sleep });
    assert.deepEqual(r.missing, ['n-9']);
    assert.equal(r.attempts, 13);                       // 0 s, 15 s ... 180 s
    assert.equal(sleep.calls.length, 12);
    assert.ok(sleep.calls.every((ms) => ms === 15000));
  });

  await check('a failing fetch is a skipped id, not a failed run', async () => {
    const sleep = sleepSpy();
    const r = await S.waitForLiveNews(['n-9'], { fetch: async () => { throw new Error('network down'); }, sleep });
    assert.deepEqual(r.missing, ['n-9']);
    assert.equal(r.attempts, 13);
  });

  await check('an HTTP error from the feed is retried, not trusted', async () => {
    const sleep = sleepSpy();
    let n = 0;
    const f = async () => (n++ < 2 ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => [row('n-9')] });
    const r = await S.waitForLiveNews(['n-9'], { fetch: f, sleep });
    assert.deepEqual(r.live, ['n-9']);
    assert.equal(r.attempts, 3);
  });

  await check('no ids means no request at all', async () => {
    let called = 0;
    const r = await S.waitForLiveNews([], { fetch: async () => { called++; return { ok: true, json: async () => [] }; } });
    assert.equal(called, 0);
    assert.deepEqual(r.missing, []);
  });

  await check('only the missing id is dropped from the payload', async () => {
    const items = [row('n-9'), row('n-10')];
    const out = S.applyLiveReadiness(items, { missing: ['n-9'] });
    assert.deepEqual(out.dropped, ['n-9']);
    assert.deepEqual(out.items.map((x) => x['מזהה']), ['n-10']);
    const none = S.applyLiveReadiness(items, { missing: [] });
    assert.equal(none.items.length, 2);
    assert.deepEqual(none.dropped, []);
  });

  await check('a skipped id stays unsent: the state does not record it, so the next run can still send it', async () => {
    const now = new Date('2027-01-02T12:00:00+02:00');
    const st = S.freshState('2027-01-02');
    const wait = await S.waitForLiveNews(['n-9'], { fetch: feed([[row('n-1')]]), sleep: async () => {}, maxWaitMs: 30000, intervalMs: 15000 });
    const applied = S.applyLiveReadiness([row('n-9'), row('n-10')], wait);
    const scored = S.scoreNewsForPush(applied.items, { now, state: st, rank: {}, warn: () => {} });
    assert.deepEqual(scored.news.map((x) => x['מזהה']), ['n-10']);
    assert.ok(!st.ids.includes('n-9'), 'the skipped id must not be recorded as sent');
    assert.deepEqual(applied.dropped, ['n-9']);
  });

  await check('a revision needs no live wait: its id is already public', async () => {
    const c = S.newsCandidates([row('n-1')], [{ ...row('n-1'), 'טקסט': 'b2' }], () => {});
    assert.equal(c.items.length, 1);
    assert.equal(c.updates.size, 1);                    // it travels as a version, not as a new id
    assert.deepEqual([...S.freshNewsIds([row('n-1')], [{ ...row('n-1'), 'טקסט': 'b2' }])], []);
  });

  for (const [state, name] of results) console.log(state, name);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(failed ? `\n${failed} failed` : '\nall passed');
  process.exitCode = failed ? 1 : 0;
})();
