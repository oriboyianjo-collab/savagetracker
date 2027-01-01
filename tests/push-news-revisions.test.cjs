// Sender side of the revision-dedup fix: push-news attaches the content version (__rev) to the copy it posts,
// only for a same-ID revision, and keeps every existing limit (3 revisions per run, daily cap, night hold,
// score bar, suppress_push).
// Run: node tests/push-news-revisions.test.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const S = require(path.join(__dirname, '..', 'scripts', 'push-news.cjs'));
const pushScore = require(path.join(__dirname, '..', 'scripts', 'push-score.cjs'));

const results = [];
const check = (name, fn) => { try { fn(); results.push(['PASS', name]); } catch (e) { results.push(['FAIL', name + ' :: ' + e.message]); } };

const row = (id, over = {}) => ({
  'מזהה': id, 'כותרת': 'Headline ' + id, 'כותרת_en': 'Headline ' + id, 'summary': 'sum', 'summary_en': 'sum',
  'טקסט': 'body ' + id, 'טקסט_en': 'body ' + id, 'תאריך': '2027-01-01', 'הועלה': '2027-01-01 10:00', ...over,
});
const text = (r, field, v) => ({ ...r, [field]: v });

// --- 1. a revision carries a version, a first publish does not
{
  const before = [row('n-1'), row('n-2')];
  const after = [text(row('n-1'), 'טקסט', 'body n-1 edited'), row('n-2')];
  const c = S.newsCandidates(before, after, () => {});
  check('revision: one candidate and one version', () => {
    assert.equal(c.items.length, 1);
    assert.equal(c.items[0]['מזהה'], 'n-1');
    assert.match(c.versions.get('n-1'), /^[a-f0-9]{16}$/);
  });
  check('revision: the update id is version-scoped too', () => {
    assert.ok(c.updates.get('n-1').startsWith('revision:n-1:'));
  });
}
{
  const c = S.newsCandidates([], [row('n-9')], () => {});
  check('first publish: no version, no update id', () => {
    assert.equal(c.versions.size, 0);
    assert.equal(c.updates.size, 0);
  });
}

// --- 2. the posted copy: __rev only on a revision, and it is the version the key is built from
const day = pushScore.ilParts(new Date('2027-01-01T09:00:00Z')).day;   // 11:00 Israel, day
const st = S.freshState(day);
const now = new Date('2027-01-01T09:00:00Z');
const opts = { now, state: st, rank: {}, _score: () => ({ score: 40, type: 'news' }), warn: () => {} };
{
  const before = [row('n-1')];
  const after = [text(row('n-1'), 'טקסט', 'body n-1 edited')];
  const c = S.newsCandidates(before, after, () => {});
  const s = S.scoreNewsForPush(c.items, { ...opts, state: S.freshState(day), updates: c.updates, versions: c.versions });
  check('revision payload carries __rev', () => {
    assert.equal(s.news.length, 1);
    assert.equal(s.news[0].__rev, c.versions.get('n-1'));
  });
}
{
  const c = S.newsCandidates([], [row('n-9')], () => {});
  const s = S.scoreNewsForPush(c.items, { ...opts, state: S.freshState(day), updates: c.updates, versions: c.versions });
  check('first publish payload carries no __rev', () => {
    assert.equal(s.news.length, 1);
    assert.equal(s.news[0].__rev, undefined);
    assert.ok(!('__rev' in s.news[0]));
  });
}

// --- 3. limits unchanged
{
  const before = [1, 2, 3, 4, 5].map((i) => row('n-' + i));
  const after = [1, 2, 3, 4, 5].map((i) => text(row('n-' + i), 'טקסט', 'edited ' + i));
  const c = S.newsCandidates(before, after, () => {});
  check('at most 3 revisions per run', () => {
    assert.equal(c.items.length, 3, 'got ' + c.items.length);
    assert.equal(c.versions.size, 3);
  });
}
{
  // night in Israel: a score that clears the day floor but not the night bar is held, and keeps its version
  const night = new Date('2027-01-01T21:30:00Z');   // 23:30 Israel
  const c = S.newsCandidates([row('n-1')], [text(row('n-1'), 'טקסט', 'body v2')], () => {});
  const stN = S.freshState(pushScore.ilParts(night).day);
  const s = S.scoreNewsForPush(c.items, { now: night, state: stN, rank: {}, _score: () => ({ score: 15, type: 'news' }), warn: () => {}, updates: c.updates, versions: c.versions });
  check('night hold still holds a revision, version intact', () => {
    assert.equal(s.news.length, 0);
    assert.equal(stN.holds.length, 1);
    assert.equal(stN.holds[0].payload.__rev, c.versions.get('n-1'));
  });
}
{
  // daily cap reached: below the bypass score nothing goes out
  const cap = pushScore.targetsFor(false).cap;
  const stC = { ...S.freshState(day), count: cap };
  const c = S.newsCandidates([row('n-1')], [text(row('n-1'), 'טקסט', 'body v2')], () => {});
  const s = S.scoreNewsForPush(c.items, { now, state: stC, rank: {}, _score: () => ({ score: 40, type: 'news' }), warn: () => {}, updates: c.updates, versions: c.versions });
  check('daily cap still stops a revision', () => {
    assert.equal(s.news.length, 0);
    assert.equal(s.capped, 1);
  });
}
{
  const c = S.newsCandidates([row('n-1')], [text(row('n-1'), 'טקסט', 'body v2')], () => {});
  const items = c.items.map((i) => ({ ...i, suppress_push: true }));
  const s = S.scoreNewsForPush(items, { ...opts, state: S.freshState(day), updates: c.updates, versions: c.versions });
  check('suppress_push still mutes a revision', () => {
    assert.equal(s.news.length, 0);
    assert.equal(s.omitted, 1);
  });
}
{
  // the same version twice in one run is one payload, because the state id is version-scoped
  const c = S.newsCandidates([row('n-1')], [text(row('n-1'), 'טקסט', 'body v2')], () => {});
  const st2 = S.freshState(day);
  S.scoreNewsForPush(c.items, { ...opts, state: st2, updates: c.updates, versions: c.versions });
  const again = S.scoreNewsForPush(c.items, { now, state: st2, rank: {}, _score: () => ({ score: 40, type: 'news' }), warn: () => {}, updates: c.updates, versions: c.versions });
  check('replaying the same version in a later run sends nothing', () => {
    assert.equal(again.news.length, 0);
    assert.equal(again.seen, 1);
  });
}

for (const [s, n] of results) console.log(s + '  ' + n);
const failed = results.filter(([s]) => s === 'FAIL').length;
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed');
process.exit(failed ? 1 : 0);
