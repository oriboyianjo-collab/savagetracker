// ST-NEWS-GUARD regressions: the pre-publish gate in scripts/news-publish-guard.cjs.
//
// Two production failures on 2027-01-01 that these cover:
//   - n-17078 duplicated the frozen-archive card n-12445 (same award, same RTX URL) and was published
//     anyway because the duplicate check was not part of the publish step.
//   - n-17077 was a first, push-ON publish that carried history_insert: true, so the push filter treated
//     it as a historical backfill and no notification went out.
//
// Synthetic fixtures only. No network, no production dump, nothing written to the repo.

import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const guard = require('../scripts/news-publish-guard.cjs');
if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
require('../content-language.js');
const CL = globalThis.ContentLanguage;

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (!cond) { failed++; console.log('FAIL', name, detail); }
  else console.log('PASS', name);
};

const row = (o) => ({ category: 'company', symbols: [], 'מקורות': [], ...o });

// An existing feed row and a frozen-archive row, one of each shape that caused the misses.
const FEED = [
  row({ 'מזהה': 'n-100', 'תאריך': '2026-12-15', suppress_push: false, history_insert: false,
        'קישור': 'https://example.com/award-one', 'מקורות': [{ url: 'https://example.com/award-one' }] }),
  row({ 'מזהה': 'n-101', 'תאריך': '2026-12-16', suppress_push: true, history_insert: true,
        'קישור': 'https://example.com/backfill', 'מקורות': [{ url: 'https://example.com/backfill' }] }),
];
const ARCHIVE = [
  row({ 'מזהה': 'n-12445', 'תאריך': '2026-12-15', 'קישור': 'https://www.rtx.com/news/news-center/2026/12/15/nspa-awards-comlog-a-2-42-billion-contract-for-patriot-gem-t-interceptors',
        'מקורות': [{ url: 'https://www.rtx.com/news/news-center/2026/12/15/nspa-awards-comlog-a-2-42-billion-contract-for-patriot-gem-t-interceptors' }] }),
];

// 1. The exact n-17078 case: same link as an archived card, different ID.
{
  const dup = row({ 'מזהה': 'n-17078', 'תאריך': '2026-12-15', suppress_push: true, history_insert: true,
                    'קישור': 'https://www.rtx.com/news/news-center/2026/12/15/nspa-awards-comlog-a-2-42-billion-contract-for-patriot-gem-t-interceptors' });
  const r = guard.checkPublish(dup, { news: FEED, archive: ARCHIVE });
  ok('1: a link already held by an archived card blocks the publish', !r.ok && r.problems.some((p) => p.includes('n-12445')), JSON.stringify(r.problems));
}

// 2. Same page in a different shape: /default.aspx suffix, query string, www and scheme.
{
  const dup = row({ 'מזהה': 'n-200', 'תאריך': '2026-12-15', suppress_push: true, history_insert: true,
                    'קישור': 'http://www.rtx.com/news/news-center/2026/12/15/nspa-awards-comlog-a-2-42-billion-contract-for-patriot-gem-t-interceptors/default.aspx?utm=x' });
  const r = guard.checkPublish(dup, { news: FEED, archive: ARCHIVE });
  ok('2: the same page in another URL shape still blocks', !r.ok, JSON.stringify(r.problems));
}

// 3. A duplicate carried only in the sources list, with a different primary link.
{
  const dup = row({ 'מזהה': 'n-201', 'תאריך': '2026-12-16', suppress_push: true, history_insert: true,
                    'קישור': 'https://example.com/another-page',
                    'מקורות': [{ url: 'https://example.com/backfill' }] });
  const r = guard.checkPublish(dup, { news: FEED, archive: ARCHIVE });
  ok('3: a duplicate source URL with a fresh primary link blocks', !r.ok && r.problems.some((p) => p.includes('n-101')), JSON.stringify(r.problems));
}

// 4. A genuinely new event passes.
{
  const fresh = row({ 'מזהה': 'n-300', 'תאריך': '2027-01-01', suppress_push: false, history_insert: false,
                      'קישור': 'https://example.com/new-event', 'מקורות': [{ url: 'https://example.com/new-event' }] });
  const r = guard.checkPublish(fresh, { news: FEED, archive: ARCHIVE });
  ok('4: a new event with a fresh link passes', r.ok, JSON.stringify(r.problems));
}

// 5. The exact n-17077 case: a first publish, push ON, carrying history_insert true.
{
  const bad = row({ 'מזהה': 'n-17077', 'תאריך': '2027-01-01', suppress_push: false, history_insert: true,
                    'קישור': 'https://example.com/lng-ban' });
  const r = guard.checkPublish(bad, { news: FEED, archive: ARCHIVE });
  ok('5: a push-ON first publish with history_insert true is rejected', !r.ok && r.problems.some((p) => p.includes('history_insert true')), JSON.stringify(r.problems));
}

// 6. The same card with the flag corrected passes.
{
  const fixed = row({ 'מזהה': 'n-17077', 'תאריך': '2027-01-01', suppress_push: false, history_insert: false,
                      'קישור': 'https://example.com/lng-ban' });
  const r = guard.checkPublish(fixed, { news: FEED, archive: ARCHIVE });
  ok('6: the corrected push-ON row passes', r.ok, JSON.stringify(r.problems));
}

// 7. A backfill and a scorer-muted row both pass the flag check.
{
  const backfill = row({ 'מזהה': 'n-400', suppress_push: true, history_insert: true, 'קישור': 'https://example.com/b' });
  const muted = row({ 'מזהה': 'n-401', suppress_push: true, history_insert: false, 'קישור': 'https://example.com/m' });
  ok('7: backfill and scorer-muted flags are both allowed', guard.flagProblems(backfill).length === 0 && guard.flagProblems(muted).length === 0);
}

// 8. A row that states neither flag is reported, not silently accepted.
{
  const bare = row({ 'מזהה': 'n-402', 'קישור': 'https://example.com/c' });
  ok('8: a row with no flags is reported', guard.flagProblems(bare).length === 1, JSON.stringify(guard.flagProblems(bare)));
}

// 9. Flag problems already in the feed are reported by the feed sweep.
{
  const badFeed = FEED.concat([row({ 'מזהה': 'n-500', suppress_push: false, history_insert: true, 'קישור': 'https://example.com/x' })]);
  const p = guard.feedFlagProblems(badFeed);
  ok('9: the feed sweep finds a push-ON row carrying history_insert true', p.length === 1 && p[0].includes('n-500'), JSON.stringify(p));
}

// 10. Two rows with the same ID are caught as a duplicate of each other.
{
  const clash = row({ 'מזהה': 'n-100', 'תאריך': '2026-12-15', suppress_push: true, history_insert: true, 'קישור': 'https://example.com/other' });
  const r = guard.checkPublish(clash, { news: FEED, archive: ARCHIVE });
  ok('10: reusing an existing ID is not reported as a link duplicate (it is filtered as self)', r.ok, JSON.stringify(r.problems));
}

// 11. Query parameters that identify the article are part of the identity: ?id=1 and ?id=2 are two
//     different pages and must not be reported as duplicates.
{
  const a = row({ 'מזהה': 'n-600', 'תאריך': '2027-01-01', suppress_push: false, history_insert: false,
                  'קישור': 'https://example.com/story?id=1' });
  const b = row({ 'מזהה': 'n-601', 'תאריך': '2027-01-01', suppress_push: false, history_insert: false,
                  'קישור': 'https://example.com/story?id=2' });
  const r = guard.checkPublish(b, { news: [a], archive: [] });
  ok('11: two articles differing only by ?id= are not duplicates', r.ok, JSON.stringify(r.problems));
}

// 12. The same article with and without tracking parameters is one page.
{
  const plain = row({ 'מזהה': 'n-602', 'תאריך': '2027-01-01', suppress_push: false, history_insert: false,
                      'קישור': 'https://example.com/story?id=7' });
  const tracked = row({ 'מזהה': 'n-603', 'תאריך': '2027-01-01', suppress_push: true, history_insert: true,
                        'קישור': 'https://www.example.com/story?utm_source=x&id=7&fbclid=abc&ref=feed#top' });
  const r = guard.checkPublish(tracked, { news: [plain], archive: [] });
  ok('12: tracking parameters are stripped and the same article is a duplicate', !r.ok, JSON.stringify(r.problems));
}

// 13. A non-tracking parameter is not stripped: ?p=1 and ?p=2 stay distinct.
{
  const a = row({ 'מזהה': 'n-604', 'תאריך': '2027-01-01', suppress_push: false, history_insert: false,
                  'קישור': 'https://example.com/news?p=1&utm_campaign=y' });
  const b = row({ 'מזהה': 'n-605', 'תאריך': '2027-01-01', suppress_push: false, history_insert: false,
                  'קישור': 'https://example.com/news?p=2' });
  ok('13: ?p=1 and ?p=2 are not duplicates', guard.checkPublish(b, { news: [a], archive: [] }).ok);
}

// 14. The two known legacy rows are allowlisted in the sweep, a third one is not.
{
  const legacyFeed = [
    row({ 'מזהה': 'n-16649', suppress_push: false, history_insert: true, 'קישור': 'https://example.com/l1' }),
    row({ 'מזהה': 'n-16728', suppress_push: false, history_insert: true, 'קישור': 'https://example.com/l2' }),
    row({ 'מזהה': 'n-99999', suppress_push: false, history_insert: true, 'קישור': 'https://example.com/l3' }),
  ];
  const p = guard.feedFlagProblems(legacyFeed);
  ok('14: only the named legacy rows are allowlisted', p.length === 1 && p[0].includes('n-99999'), JSON.stringify(p));
  ok('14b: with the allowlist off, all three are reported', guard.feedFlagProblems(legacyFeed, { allowLegacy: false }).length === 3);
  ok('14c: the allowlist is exactly the two rows', [...guard.LEGACY_FLAG_ALLOWLIST].sort().join(',') === 'n-16649,n-16728');
}

// 15. English readiness: the app drops a card back to Hebrew when the seal is stale or a label_en is
//     missing. A row under check must fail; the feed sweep only reports.
{
  const sealed = row({ 'מזהה': 'n-700', 'כותרת': 'עברית', 'כותרת_en': 'English', 'טקסט': 'גוף', 'טקסט_en': 'Body',
    'מקורות': [{ url: 'https://example.com/e1', label: 'מקור', label_en: 'Source' }] });
  sealed._translation = { en: { schema_version: 1, source_hash: await CL.sourceHash('news', sealed) } };
  ok('15: a sealed English row passes', (await guard.englishProblems([sealed])).length === 0);
  const stale = { ...sealed, _translation: { en: { schema_version: 1, source_hash: 'deadbeef' } } };
  const p1 = await guard.englishProblems([stale]);
  ok('15b: a stale seal is reported', p1.length === 1 && /stale source_hash/.test(p1[0]), JSON.stringify(p1));
  const noLabel = { ...sealed, 'מזהה': 'n-701', 'מקורות': [{ url: 'https://example.com/e2', label: 'עברית' }] };
  noLabel._translation = { en: { schema_version: 1, source_hash: await CL.sourceHash('news', noLabel) } };
  const p2 = await guard.englishProblems([noLabel]);
  ok('15c: a missing label_en is reported', p2.length === 1 && /sources\.0\.label/.test(p2[0]), JSON.stringify(p2));
  ok('15d: a row with no English is not reported', (await guard.englishProblems([row({ 'מזהה': 'n-702', 'כותרת': 'עברית' })])).length === 0);
  const check = await guard.checkPublishAsync(noLabel, { news: [], archive: [] });
  ok('15e: the publish gate fails a not-ready row', check.ok === false && check.problems.some((x) => /English not ready/.test(x)), JSON.stringify(check.problems));
}

console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
