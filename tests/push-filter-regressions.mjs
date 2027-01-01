// ST-PUSH-FILTER regressions: feed safety (news.json count + content unchanged, scorer failure
// never a feed problem and never a push-everything problem), scoring behavior spot checks, and
// the review-v1 volume controls (budget / hard cap, night hold+release, 6h same-story window).
// Synthetic fixtures only. No network, no secrets, no portfolio data. Nothing here rewrites any
// repo fixture; the only file written is the throwaway PUSH_STATE_FILE in os.tmpdir().
process.env.PUSH_STATE_FILE = (process.env.TMPDIR || '/tmp') + '/pushfilter-state-' + process.pid + '.json';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const ps = require('../scripts/push-score.cjs');
const pn = require('../scripts/push-news.cjs');

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (!cond) { failed++; console.log('FAIL', name, detail); }
  else console.log('PASS', name);
};

// A synthetic public-shaped fixture (no production dump, no portfolio data).
const FIXTURE = [
  { 'מזהה': 'n-1', category: 'company', symbols: ['CRWD'], 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 18:01', 'כותרת': 'CrowdStrike (CRWD): רוכשת את Zscaler ב-$43.9B בעסקת ענק', 'מקורות': [{ label: 'Reuters' }] },
  { 'מזהה': 'n-2', category: 'company', symbols: ['PCAR'], 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 18:02', 'כותרת': "PACCAR (PCAR): JPMorgan מורידה את מחיר היעד ל-132 דולר", 'מקורות': [{ label: 'MarketBeat' }] },
  { 'מזהה': 'n-3', category: 'company', symbols: ['AMD'], 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 18:03', 'כותרת': 'AMD: משרד Rosen Law Firm מכריז על בדיקת טענות של משקיעים שהפסידו', 'מקורות': [{ label: 'GlobeNewswire' }] },
  { 'מזהה': 'n-4', category: 'company', symbols: ['XYZ'], 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 18:04', 'כותרת': 'XYZ: משיקה מוצר חדש לניהול מלאי לקמעונאים', 'מקורות': [{ label: 'PR Newswire' }] },
  { 'מזהה': 'n-5', category: 'macro', 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 18:05', 'כותרת': 'מפקד הצי האיראני אומר שטהרן תנקוט "בקרוב" צעדים חדשים בים', 'מקורות': [{ label: 'Reuters' }] },
  { 'מזהה': 'n-6', category: 'company', symbols: ['CEG'], 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 18:06', 'כותרת': 'CEG: תוצאות רבעון 3 - הכנסות 1.38 מיליארד דולר מול צפי 1.33 מיליארד', 'מקורות': [{ label: 'דוח החברה' }] },
  { 'מזהה': 'n-7', category: 'company', symbols: ['LDOS'], 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 18:07', 'כותרת': 'פורסם באיחור | LDOS: זכתה בחוזה של עד 395 מיליון דולר לתמיכה בניסויי נשק', 'מקורות': [{ label: 'משרד ההגנה' }] },
  { 'מזהה': 'n-8', category: 'company', symbols: ['TEVA'], 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 18:08', 'כותרת': 'עדכון ל-n-1234 | טבע (TEVA): FDA אישר את התרופה החדשה לטיפול במיגרנה', 'מקורות': [{ label: 'FDA' }] },
];
const RANK = ps.loadRank(path.join(ROOT, 'mcap-rank.json'));
const MON = new Date('2026-11-30T12:00:00Z');   // Monday 14:00 Israel (weekday, inside the publishing day)
const st = (day, over = {}) => Object.assign(pn.freshState(day), over);

// --- 4.1 feed safety: news.json count and content are unchanged ---
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pushfilter-'));
  const file = path.join(dir, 'news.json');
  fs.writeFileSync(file, JSON.stringify(FIXTURE, null, 1));
  const beforeBytes = fs.readFileSync(file, 'utf8');
  const articles = JSON.parse(beforeBytes);
  const snapshot = JSON.stringify(articles);

  const r = pn.scoreNewsForPush(articles, { rank: RANK, now: MON, state: st('2026-11-30') });
  const afterBytes = fs.readFileSync(file, 'utf8');
  ok('4.1: fixture file byte-identical after the scoring pass', afterBytes === beforeBytes);
  ok('4.1: article array deep-equal after the pass (count + content)',
    JSON.stringify(articles) === snapshot && articles.length === FIXTURE.length);
  ok('4.1: no scoring keys leaked onto the published records',
    articles.every((a) => !('score' in a) && !('push_title' in a) && !('score_type' in a) && !('suppress_push' in a)));
  ok('4.1: intent payload carries score fields on COPIES only',
    r.news.some((x) => typeof x.score === 'number' && typeof x.push_title === 'string')
    && r.news.every((x) => !FIXTURE.includes(x)));
  const src = read('scripts/push-news.cjs');
  const writes = src.match(/fs\.writeFileSync\(\s*[^,)]*/g) || [];
  ok('4.1: the only file the wiring ever writes is the notification STATE_FILE (static source check)',
    writes.length > 0 && writes.every((w) => /fs\.writeFileSync\(\s*STATE_FILE$/.test(w)), JSON.stringify(writes));
  ok('4.1: no other file-mutation calls in push-news.cjs (static source check)',
    !/fs\.(appendFileSync|appendFile|renameSync|rename|unlinkSync|unlink|rmSync|rm|truncateSync|truncate|writeFile)\s*\(/.test(src));
  ok('4.1: push-score.cjs has no write calls at all (static source check)',
    !/(writeFile|writeFileSync|appendFile|appendFileSync|rename|renameSync|unlink|rm|rmSync|truncate|mkdir)\s*\(/.test(read('scripts/push-score.cjs')));
  fs.rmSync(dir, { recursive: true, force: true });
}

// --- 4.2 scorer failure: skip that push, never the feed, never the process (review v1 inversion) ---
for (const withState of [false, true]) {
  const tag = withState ? ' (with volume state)' : ' (fixed-floor fallback)';
  const articles = JSON.parse(JSON.stringify(FIXTURE));
  const snapshot = JSON.stringify(articles);
  const boom = new Error('synthetic scorer explosion');
  const mk = (fn) => ({ rank: RANK, now: MON, _score: fn, warn: () => {}, ...(withState ? { state: st('2026-11-30') } : {}) });
  let calls = 0;
  const throwOne = (sa, ctx) => { calls++; if (calls === 3) throw boom; return ps.score(sa, ctx); };
  const r1 = pn.scoreNewsForPush(articles, mk(throwOne));
  ok('4.2: one scorer throw does not throw out of the pass' + tag, r1.errors === 1);
  ok('4.2: the failed item is SKIPPED (not sent unscored), others continue' + tag,
    r1.news.length > 0 && !r1.news.some((x) => x['מזהה'] === 'n-3')
    && r1.news.some((x) => typeof x.score === 'number'), JSON.stringify(r1.news.map((x) => x['מזהה'])));
  ok('4.2: records unchanged after a scorer failure' + tag, JSON.stringify(articles) === snapshot);
  const r2 = pn.scoreNewsForPush(articles, mk(() => { throw boom; }));
  ok('4.2: scorer throwing on EVERY item sends NONE (no fail-open restore), pass completes' + tag,
    r2.errors === FIXTURE.length && r2.news.length === 0);
  ok('4.2: records unchanged when the scorer always throws' + tag, JSON.stringify(articles) === snapshot);
}

// --- 4.3 scoring behavior ---
{
  const S = (a, now = MON) => ps.score(ps.toScorerArticle(a), { rank: RANK });
  const [ma, analyst, law, pr, stmt, earn, late, fup] = FIXTURE.map((a) => S(a));

  ok('4.3: analyst price-target headline is hard-out (<= 6, below the floor)', analyst.type === 'analyst' && analyst.score <= 6 && analyst.score < 12, JSON.stringify(analyst));
  ok('4.3: law-firm investigation notice is hard-out', law.type === 'law_firm' && law.score <= 6, JSON.stringify(law));
  ok('4.3: generic product-launch PR without a $ amount is hard-out', pr.type === 'pr' && pr.score <= 6, JSON.stringify(pr));
  ok('4.3: statement with no decision is hard-out', (stmt.type === 'macro_statement' || stmt.type === 'geo_statement') && stmt.score <= 6, JSON.stringify(stmt));
  ok('4.3: big M&A headline scores well above the floor', ma.type === 'ma' && ma.score >= 40, JSON.stringify(ma));
  ok('4.3: revenue-vs-consensus headline is typed earnings and eligible', earn.type === 'earnings' && earn.score >= 13, JSON.stringify(earn));
  ok('4.3: "פורסם באיחור" row is freshness-penalized (<= 45)', late.score <= 45 && /stale/.test(late.why), JSON.stringify(late));
  ok('4.3: a follow-up (עדכון ל-n-) below 80 is not push-eligible; suppress_push is honored',
    !ps.pushable(S(FIXTURE[7]), FIXTURE[7], MON) || S(FIXTURE[7]).score >= 80
    && !ps.pushable({ score: 90, type: 'fda_approve' }, { suppress_push: true }, MON));
  ok('4.3: a follow-up scoring >= 80 stays eligible (one story, one push exception)',
    ps.pushable({ score: 80, type: 'ma' }, { increment_of: 'n-1' }, MON)
    && !ps.pushable({ score: 79, type: 'ma' }, { increment_of: 'n-1' }, MON));
  ok('4.3: two different "other" stories on one ticker are both eligible (not collapsed)', (() => {
    const a1 = { 'מזהה': 'x1', symbols: ['F'], 'תאריך': '2026-12-01', 'כותרת': 'Ford (F): לפי דיווח, תפסיק את ייצור הרכב במפעל קלן עד אמצע 2028; כ-2,500 משרות' };
    const a2 = { 'מזהה': 'x2', symbols: ['F'], 'תאריך': '2026-12-01', 'כותרת': 'Ford (F): זכתה בחוזה אספקה של 2 מיליארד דולר לצבא ארה"ב' };
    const r = pn.scoreNewsForPush([a1, a2], { rank: RANK, now: MON });
    const ids = r.news.filter((x) => 'score' in x).map((x) => x['מזהה']);
    return ids.includes('x1') && ids.includes('x2');
  })());

  // push titles
  const B = (a) => { const sa = ps.toScorerArticle(a); return ps.build(sa, ps.score(sa, { rank: RANK })); };
  const titles = FIXTURE.map((a) => ({ id: a['מזהה'], t: B(a) }));
  ok('4.3: every built title is <= 60 chars', titles.every((x) => x.t.length <= ps.MAXLEN), JSON.stringify(titles.map((x) => [x.id, x.t.length])));
  const noBeat = { 'מזהה': 'y1', symbols: ['ABC'], 'תאריך': '2026-12-01', 'כותרת': 'ABC: תוצאות רבעון 3 - הכנסות 900 מיליון דולר, גידול של 4%' };
  const tNoBeat = B(noBeat);
  ok('4.3: no beat/miss emoji when the headline states none', !/🟢|🔴/.test(tNoBeat), tNoBeat);
  const tBeat = B({ 'מזהה': 'y2', symbols: ['CEG'], 'תאריך': '2026-12-01', 'כותרת': 'CEG: תוצאות רבעון 3 - EPS של 5.06 דולר מעל הצפי' });
  ok('4.3: a stated beat earns 🟢', /🟢/.test(tBeat), tBeat);
  const tLate = B(FIXTURE[6]);
  ok('4.3: the "פורסם באיחור |" prefix is stripped from the push title', !/פורסם באיחור/.test(tLate), tLate);
  const tFup = B(FIXTURE[7]);
  ok('4.3: the "עדכון ל-n-…" prefix is stripped from the push title', !/עדכון ל-n-/.test(tFup), tFup);
  ok('4.3: FDA title attaches ל with no hyphen and no leading ה (typography review notes v1+v2)', !/ל-/.test(tFup) && !/לה/.test(tFup) && /לתרופה החדשה/.test(tFup), tFup);
  console.log('sample titles:');
  for (const x of titles) console.log('  ' + x.id + ' -> [' + x.t.length + '] ' + x.t);
  console.log('  beat -> ' + tBeat);
  console.log('  nobeat -> ' + tNoBeat);

  // floor by day
  ok('4.3: fixed floor 10 on a weekday, 15 on a weekend (fallback when no usable state; v2: 10)',
    ps.floorFor(new Date('2026-11-30T12:00:00Z')) === 10 && ps.floorFor(new Date('2026-11-28T12:00:00Z')) === 15);
  ok('4.3: weekday eligibility uses the floor (9 is out, 10 is in)',
    !ps.pushable({ score: 9, type: 'other' }, {}, MON) && ps.pushable({ score: 10, type: 'other' }, {}, MON));
}

// --- 4.4 volume controls (review v1): dynamic floor, hard cap, night hold/release, 6h window ---
{
  const eligible = (id, sym = 'CRWD') => ({ 'מזהה': id, category: 'company', symbols: [sym], 'תאריך': '2026-11-30', 'הועלה': '2026-11-30 14:00', 'כותרת': 'CrowdStrike (CRWD): רוכשת את Zscaler ב-$43.9B בעסקת ענק', 'מקורות': [{ label: 'Reuters' }] });   // ma, score >= 40
  const stub = (score, type) => () => ({ score, type, why: 'stub', d: { dir: 0, size: 0 } });

  // dynamic floor: rises toward Tmax as the day's count climbs ahead of pace
  ok('4.4: floor sits at the bottom (6) when the day is behind pace', ps.dynamicFloor(0, MON) === 6, String(ps.dynamicFloor(0, MON)));
  ok('4.4: floor reaches Tmax (28) well ahead of pace', ps.dynamicFloor(140, MON) === 28, String(ps.dynamicFloor(140, MON)));
  {
    const mid = pn.scoreNewsForPush([eligible('v1')], { rank: RANK, now: MON, _score: stub(16, 'other'), warn: () => {}, state: st('2026-11-30') });
    const high = pn.scoreNewsForPush([eligible('v2')], { rank: RANK, now: MON, _score: stub(16, 'other'), warn: () => {}, state: st('2026-11-30', { count: 140 }) });
    ok('4.4: a score-16 item passes early in the day but not once the count is far ahead of pace',
      mid.news.length === 1 && high.news.length === 0 && high.omitted === 1);
  }

  // hard cap: a full stop below 80; score >= 80 still goes past it (review v2, same bypass as the 6h window)
  {
    const s1 = st('2026-11-30', { count: 179 });
    const r = pn.scoreNewsForPush([eligible('c1', 'AAA'), eligible('c2', 'BBB'), eligible('c3', 'CCC')], { rank: RANK, now: MON, _score: stub(60, 'other'), warn: () => {}, state: s1 });   // 60: above the max dynamic floor (28), below the cap bypass
    ok('4.4: the day count stops at the hard cap (1 more in, the rest capped)', r.news.length === 1 && r.capped === 2 && s1.count === 180, JSON.stringify({ n: r.news.length, capped: r.capped, count: s1.count }));
    const r2 = pn.scoreNewsForPush([eligible('c4', 'DDD')], { rank: RANK, now: MON, _score: stub(16, 'other'), warn: () => {}, state: st('2026-11-30', { count: 180 }) });
    ok('4.4: at the cap a score-16 item is dropped', r2.news.length === 0 && r2.capped === 1);
    const s3 = st('2026-11-30', { count: 180 });
    const r3 = pn.scoreNewsForPush([eligible('c5', 'EEE')], { rank: RANK, now: MON, _score: stub(80, 'other'), warn: () => {}, state: s3 });
    ok('4.4: a score-80 item is sent past the cap and counts (no second cap)', r3.news.length === 1 && r3.capped === 0 && s3.count === 181 && r3.news[0].score === 80, JSON.stringify({ n: r3.news.length, capped: r3.capped, count: s3.count }));
  }

  // 6h same-story window, tight types only
  {
    const t0 = MON.getTime();
    const at = (h) => new Date(t0 + h * 3600e3);
    const earn50 = stub(50, 'earnings');
    const s = st('2026-11-30');
    const a = (id) => ({ 'מזהה': id, category: 'company', symbols: ['ABC'], 'תאריך': '2026-11-30', 'הועלה': '2026-11-30 14:00', 'כותרת': 'ABC: תוצאות רבעון 3 - הכנסות 1.2 מיליארד דולר', 'מקורות': [{ label: 'x' }] });
    const r1 = pn.scoreNewsForPush([a('w1')], { rank: RANK, now: at(0), _score: earn50, warn: () => {}, state: s });
    const r2 = pn.scoreNewsForPush([a('w2')], { rank: RANK, now: at(3), _score: earn50, warn: () => {}, state: s });
    ok('4.4: second tight-type story on the same ticker within 6h is folded', r1.news.length === 1 && r2.news.length === 0 && r2.folded === 1);
    const r3 = pn.scoreNewsForPush([a('w3')], { rank: RANK, now: at(7), _score: earn50, warn: () => {}, state: s });
    ok('4.4: the same (ticker,type) pushes again after 6h', r3.news.length === 1 && r3.folded === 0);
    const s2 = st('2026-11-30');
    pn.scoreNewsForPush([a('w4')], { rank: RANK, now: at(0), _score: earn50, warn: () => {}, state: s2 });
    const r4 = pn.scoreNewsForPush([a('w5')], { rank: RANK, now: at(1), _score: stub(80, 'earnings'), warn: () => {}, state: s2 });
    ok('4.4: a score >= 80 follow-up bypasses the 6h window', r4.news.length === 1 && r4.folded === 0);
    const s3 = st('2026-11-30');
    const o = (id) => ({ 'מזהה': id, category: 'company', symbols: ['F'], 'תאריך': '2026-11-30', 'הועלה': '2026-11-30 14:00', 'כותרת': 'Ford (F): לפי דיווח, תפסיק את ייצור הרכב במפעל קלן עד אמצע 2028; כ-2,500 משרות', 'מקורות': [{ label: 'x' }] });
    const r5 = pn.scoreNewsForPush([o('w6'), o('w7')], { rank: RANK, now: at(0), _score: stub(30, 'other'), warn: () => {}, state: s3 });
    ok('4.4: two "other" stories on one ticker are both sent (not collapsed, with state)', r5.news.length === 2 && r5.folded === 0);
  }

  // night bar + hold + morning release
  {
    const NIGHT = new Date('2026-11-30T23:30:00Z');    // Tuesday 01:30 Israel
    const MORNING = new Date('2026-12-01T05:30:00Z');  // Tuesday 07:30 Israel
    const s = st('2026-12-01');
    const articles = [eligible('nt1', 'AAA'), eligible('nt2', 'BBB'), eligible('nt3', 'CCC')];
    const snapshot = JSON.stringify(articles);
    const scores = [stub(16, 'other'), stub(85, 'ma'), stub(10, 'other')];
    let i = 0;
    const r = pn.scoreNewsForPush(articles, { rank: RANK, now: NIGHT, _score: () => scores[i++](), warn: () => {}, state: s });
    ok('4.4: at night a below-night-bar item that cleared the day bar is HELD, not pushed',
      r.held === 1 && s.holds.length === 1 && !r.news.some((x) => x['מזהה'] === 'nt1'), JSON.stringify({ held: r.held, news: r.news.map((x) => x['מזהה']) }));
    ok('4.4: a score >= 80 still goes out at night; below the day bar is simply omitted',
      r.news.some((x) => x['מזהה'] === 'nt2') && r.omitted === 1, JSON.stringify(r.news.map((x) => x['מזהה'])));
    ok('4.4: held/omitted items do not vanish from the feed (records unchanged)', JSON.stringify(articles) === snapshot);
    const rr = pn.scoreNewsForPush([eligible('nt4', 'DDD')], { rank: RANK, now: MORNING, _score: stub(50, 'other'), warn: () => {}, state: s });
    ok('4.4: from 07:00 the held item is released as its own push (and counted, never double-counted)',
      rr.released === 1 && rr.news.some((x) => x['מזהה'] === 'nt1') && rr.news.length === 2 && s.holds.length === 0
      && s.ids.filter((x) => x === 'nt1').length === 1, JSON.stringify({ released: rr.released, news: rr.news.map((x) => x['מזהה']) }));
    const sOver = st('2026-12-01', { holds: Array.from({ length: 13 }, (_, k) => ({ id: 'ov' + k, at: 1, payload: { 'מזהה': 'ov' + k } })) });
    const rOver = pn.scoreNewsForPush([], { rank: RANK, now: MORNING, warn: () => {}, state: sOver });
    ok('4.4: at most 12 held items are released; the overflow never pushes (feed unchanged)',
      rOver.released === 12 && rOver.news.length === 12 && sOver.holds.length === 0 && sOver.count === 12);
  }

  // Israel-midnight rollover: count restarts, ids stay for dedup, holds survive
  {
    const s = st('2026-11-30', { count: 100, ids: ['old1'], holds: [{ id: 'h1', at: 1, payload: { 'מזהה': 'h1' } }] });
    pn.scoreNewsForPush([], { rank: RANK, now: new Date('2026-11-30T22:30:00Z'), warn: () => {}, state: s });   // 00:30 Israel, 1 Dec
    ok('4.4: Israel-midnight rollover restarts the day count but keeps ids and holds',
      s.day === '2026-12-01' && s.count === 0 && s.ids.includes('old1') && s.holds.length === 1, JSON.stringify(s));
  }

  // re-send dedup (v2): an id already sent is dropped from the payload and never double-counted
  {
    const s = st('2026-11-30');
    pn.scoreNewsForPush([eligible('d1', 'EEE')], { rank: RANK, now: MON, warn: () => {}, state: s });
    const c0 = s.count;
    const r = pn.scoreNewsForPush([eligible('d1', 'EEE')], { rank: RANK, now: MON, warn: () => {}, state: s });
    ok('4.4: v2: an id already sent is NOT re-sent and does not inflate the day count (nothing to POST)',
      r.news.length === 0 && r.seen === 1 && s.count === c0, JSON.stringify({ c0, count: s.count }));
  }

  // missing / corrupt state file
  {
    try { fs.unlinkSync(process.env.PUSH_STATE_FILE); } catch (e) {}
    const fresh = pn.loadPushState(MON);
    ok('4.4: a missing state file starts a fresh day', fresh && fresh.day === '2026-11-30' && fresh.count === 0);
    pn.savePushState(st('2026-11-30', { count: 42 }));
    const back = pn.loadPushState(MON);
    ok('4.4: state survives a save/load roundtrip', back && back.count === 42);
    fs.writeFileSync(process.env.PUSH_STATE_FILE, '{not json');
    const corrupt = pn.loadPushState(MON);
    const rawAfter = fs.readFileSync(process.env.PUSH_STATE_FILE, 'utf8');
    ok('4.4: a corrupt state file falls back (null) and is left untouched', corrupt === null && rawAfter === '{not json');
    const rFix = pn.scoreNewsForPush(FIXTURE.map((x) => ({ ...x })), { rank: RANK, now: MON, _score: stub(14, 'other'), warn: () => {}, state: null });
    ok('4.4: fallback sends at the fixed weekday floor (14 >= 13) with no volume state; the follow-up marker still applies',
      rFix.news.length === FIXTURE.length - 1 && !rFix.news.some((x) => x['מזהה'] === 'n-8'), String(rFix.news.length));
    try { fs.unlinkSync(process.env.PUSH_STATE_FILE); } catch (e) {}
  }
}

// Same-ID edits can be older than the normal window. Test selection, suppression and replay locally.
{
  const old = { ...FIXTURE[0], 'מזהה': 'old', 'הועלה': '2026-11-01 10:00', summary: 'Initial summary', 'טקסט_en': 'Proposed terms' };
  const untouched = { ...old, 'מזהה': 'untouched' };
  const quiet = { ...old, 'מזהה': 'quiet' };
  const sourceOnly = { ...old, 'מזהה': 'source-only' };
  const recent = Array.from({ length: 80 }, (_, i) => ({ ...FIXTURE[0], 'מזהה': 'recent-' + i }));
  const before = [old, untouched, quiet, sourceOnly, ...recent];
  const revised = { ...old, 'טקסט_en': 'Completed on revised terms' };
  const after = [...recent, { ...sourceOnly, 'קישור': 'https://example.com/primary' }, untouched,
    { ...old, 'מזהה': 'new-but-old' }, { ...quiet, 'טקסט_en': 'Quiet edit', suppress_push: true }, revised];
  const snapshot = JSON.stringify(after);
  const { items, updates } = pn.newsCandidates(before, after);
  // The ordinary newest-80 lane only carries ids first published in this commit range, so the payload is the two
  // selected revisions - not the 80 recent rows as well. That rule was tightened after this expectation was written;
  // 'new-but-old' is a new id but sits outside the newest 80 by upload stamp, so it is not in the payload either.
  ok('same-ID: include English-body-only edits beyond 80, excluding unchanged, metadata-only and new archive rows',
    items.length === 2 && items.map(x => x['מזהה']).sort().join(',') === 'old,quiet'
    && updates.size === 2 && updates.has('old') && updates.has('quiet')
    && !items.some(x => ['untouched', 'source-only', 'new-but-old'].includes(x['מזהה'])));
  // With no previous news.json there is no verified commit range, so nothing is fresh and no revision can be
  // selected: the payload is empty (never a replay of the archive), which is the safe answer the code documents.
  ok('same-ID: a revision already within the 80 appears once, and missing baseline never treats the archive as revised',
    pn.newsCandidates(before, [...before, { ...revised, 'הועלה': '2026-12-02' }].filter(x => x !== old)).items.filter(x => x['מזהה'] === 'old').length === 1
    && pn.newsCandidates(null, after).items.length === 0);
  const state = st('2026-11-30', { ids: ['old', ...recent.map(x => x['מזהה'])] });
  const opts = { rank: RANK, now: MON, state, updates, _score: () => ({ score: 50, type: 'other' }) };
  const first = pn.scoreNewsForPush(items, opts);
  ok('same-ID: an already-sent ID can send the revised original record, with ID and clocks intact; quiet edit stays quiet',
    first.news.length === 1 && first.news[0]['מזהה'] === 'old' && first.news[0]['תאריך'] === old['תאריך']
    && first.news[0]['הועלה'] === old['הועלה'] && first.news[0]['טקסט_en'] === revised['טקסט_en']
    && state.count === 1 && JSON.stringify(after) === snapshot);
  ok('same-ID: replay of the exact same version neither sends nor double-counts',
    pn.scoreNewsForPush(items, opts).news.length === 0 && state.count === 1);
  const next = pn.newsCandidates(after, after.map(x => x === revised ? { ...x, summary: 'A second update' } : x));
  ok('same-ID: a second content revision of the same ID can send',
    pn.scoreNewsForPush(next.items, { ...opts, updates: next.updates }).news.length === 1 && state.count === 2);
  const overnight = st('2026-11-30', { holds: [{ id: 'old', payload: old }, { id: 'quiet', payload: quiet }] });
  const release = pn.scoreNewsForPush(items.filter(x => updates.has(x['מזהה'])), { ...opts, state: overnight });
  ok('same-ID: old overnight payloads do not precede the revision or escape explicit suppression',
    release.news.length === 1 && release.news[0]['טקסט_en'] === revised['טקסט_en'] && release.released === 0);
  const night = st('2026-11-30');
  const held = pn.scoreNewsForPush([revised], { ...opts, state: night, now: new Date('2026-11-30T21:30:00Z'),
    _score: () => ({ score: 16, type: 'other' }) });
  const released = pn.scoreNewsForPush([revised], { ...opts, state: night });
  ok('same-ID: revision held at night is released once and retains both dedup keys',
    held.held === 1 && released.news.length === 1 && released.released === 1
    && night.ids.includes('old') && night.ids.includes(updates.get('old')));
}

// Filling blank translations is a backfill, not a revision. A real edit still qualifies alongside it.
{
  const old = { ...FIXTURE[0], 'מזהה': 'backfill', 'הועלה': '2026-11-01 10:00',
    'כותרת_en': '', summary_en: '', 'טקסט_en': '' };
  const filled = { ...old, 'כותרת_en': 'Headline', summary_en: 'Summary', 'טקסט_en': 'Body' };
  const recent = Array.from({ length: 80 }, (_, i) => ({ ...FIXTURE[0], 'מזהה': 'new-' + i }));
  const { items, updates } = pn.newsCandidates([old], [...recent, filled]);
  ok('same-ID: filling three previously empty English fields on an old card does not select it',
    items.length === 80 && !items.includes(filled) && updates.size === 0);
  const changed = { ...filled, 'כותרת': 'עדכון מהותי' };
  const mixed = pn.newsCandidates([old], [...recent, changed]);
  ok('same-ID: a real change to previously non-empty text qualifies alongside a translation backfill',
    mixed.items[0] === changed && mixed.updates.has('backfill'));
}

// Cap the same-ID lane, without allowing skipped revisions back in via the newest-80 lane.
{
  const card = (id, stamp) => ({ ...FIXTURE[0], 'מזהה': id, 'הועלה': stamp });
  const before = [card('third', '2026-12-01 09:30'), card('skipped-old', '2026-11-30 23:55'),
    card('first', '2026-12-01T19:00'), card('skipped-recent', '2026-12-01 09:00'), card('second', '2026-12-01 18:00')];
  const added = card('new', '2026-12-01 18:45');
  const after = [added, ...before.map(x => ({ ...x, 'כותרת': 'עדכון מהותי' }))];
  const snapshot = JSON.stringify(after);
  const logs = [];
  const { items, updates } = pn.newsCandidates(before, after, message => logs.push(message));
  ok('same-ID: cap picks the newest three by original upload time and keeps ordinary new items',
    [...updates.keys()].join(',') === 'first,second,third'
    && items.map(x => x['מזהה']).join(',') === 'first,second,third,new'
    && JSON.stringify(after) === snapshot);
  ok('same-ID: cap logs the exact skipped count once', logs.length === 1 && logs[0] === '2 revisions skipped (cap)');
}

// Explicit no-push is binding for fresh items, backfills and existing overnight holds.
{
  const before = [{ ...FIXTURE[0], 'מזהה': 'already-live' }];
  const now = new Date('2026-12-19T17:01:00Z');   // 19:01 Israel, daytime, after the former ST-83 cutoff
  const item = (id, extra = {}) => ({ ...FIXTURE[0], 'מזהה': id, history_insert: false,
    'הועלה': '2026-12-19 19:00', 'תאריך': '2026-12-19 19:00', source_published_date: '2026-12-19', ...extra });
  const suppressed = item('fresh-suppressed', { suppress_push: true });
  const archived = item('fresh-backfill', { history_insert: true, suppress_push: false });
  const unsuppressed = item('fresh-unsuppressed');
  const explicitFalse = item('fresh-explicit-false', { suppress_push: false });
  const after = [...before, suppressed, archived, unsuppressed, explicitFalse];
  const { items, updates } = pn.newsCandidates(before, after);
  const opts = { rank: RANK, now, updates,
    _score: () => ({ score: 90, type: 'other' }) };
  const state = st('2026-12-19');
  const r = pn.scoreNewsForPush(items, { ...opts, state });
  const ids = r.news.map(x => x['מזהה']);
  ok('no-push: fresh same-day explicit suppression cannot be bypassed, even at score 90',
    items.includes(suppressed) && !ids.includes('fresh-suppressed') && !state.ids.includes('fresh-suppressed'));
  ok('no-push: fresh items with an absent or false flag remain eligible',
    ids.includes('fresh-unsuppressed') && ids.includes('fresh-explicit-false'));
  ok('no-push: a historical insert stays muted even with suppress_push=false',
    items.includes(archived) && !ids.includes('fresh-backfill') && !state.ids.includes('fresh-backfill'));
  ok('no-push: only the two eligible fresh items increment the daily count', state.count === 2);
  const fallback = pn.scoreNewsForPush(items, { ...opts, state: null }).news.map(x => x['מזהה']);
  ok('no-push: missing pacing state still honors both flags and passes unsuppressed items',
    fallback.length === 2 && fallback.includes('fresh-unsuppressed') && fallback.includes('fresh-explicit-false'));
  const overnight = st('2026-12-19', { holds: [suppressed, archived, unsuppressed, explicitFalse]
    .map(payload => ({ id: payload['מזהה'], payload })) });
  const release = pn.scoreNewsForPush([], { ...opts, state: overnight, mutedHoldIds: new Set(['fresh-explicit-false']) });
  ok('no-push: overnight release skips previously held suppressed or historical items and a now-muted hold',
    release.released === 1 && release.news[0]?.['מזהה'] === 'fresh-unsuppressed' && overnight.count === 1 && !overnight.holds.length);
  ok('no-push: without a previous news.json nothing is treated as newly added', pn.freshNewsIds(null, before).size === 0);
}

// --- 4.5 push-filter fix (Ori, 30.12.2026): geo statements may notify, class hard-outs never do, data is not a statement ---
{
  const item = (id, over = {}) => ({ 'מזהה': id, category: 'macro', 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 12:00', 'מקורות': [{ label: 'Reuters' }], ...over });
  const S = (a) => ps.score(ps.toScorerArticle(a), { rank: RANK });

  // (1) a geo statement clears the normal day floor and sits under the weekday night bar
  const geo = item('geo1', { 'כותרת': 'הורמוז: משמרות המהפכה טוענים ששתי מכליות "מפרות" עלו באש, אחת ממזרח למצר ואחת ממערב; מזהירים את המפעילים שההשלכות לא יישארו מקומיות' });
  const g = S(geo);
  ok('4.5: a geo statement is typed geo_statement and is not class-ineligible',
    g.type === 'geo_statement' && g.ineligible === false, JSON.stringify(g));
  ok('4.5: a geo statement scores above the day floor (10) and under the night bar (17)',
    g.score >= ps.FLOOR_WEEKDAY && g.score < ps.NIGHT_BAR_WEEKDAY, JSON.stringify({ score: g.score, type: g.type, why: g.why }));

  // night: held for 07:00 (not sent, not dropped), then released at 07:00
  const NIGHT = new Date('2026-11-30T21:00:00Z');    // 23:00 Israel, weekday, night, day behind pace (floor 6)
  const nightState = st('2026-11-30');
  const nightRun = pn.scoreNewsForPush([geo], { rank: RANK, now: NIGHT, state: nightState, warn: () => {} });
  ok('4.5: a geo statement at night is HELD for 07:00 rather than sent or dropped',
    nightRun.held === 1 && nightRun.omitted === 0 && !nightRun.news.length && nightState.holds.length === 1,
    JSON.stringify({ held: nightRun.held, omitted: nightRun.omitted, news: nightRun.news.map((x) => x['מזהה']) }));
  const MORNING = new Date('2026-11-30T05:05:00Z');  // 07:05 Israel
  const morningRun = pn.scoreNewsForPush([], { rank: RANK, now: MORNING, state: nightState, warn: () => {} });
  ok('4.5: the held geo statement is released at 07:00 exactly once',
    morningRun.released === 1 && morningRun.news.some((x) => x['מזהה'] === 'geo1') && nightState.holds.length === 0
    && nightState.ids.filter((x) => x === 'geo1').length === 1, JSON.stringify({ released: morningRun.released, ids: nightState.ids }));
  // day: sent
  const DAY = new Date('2026-11-30T10:00:00Z');      // 12:00 Israel, floor at its minimum 6
  const dayRun = pn.scoreNewsForPush([geo], { rank: RANK, now: DAY, state: st('2026-11-30'), warn: () => {} });
  ok('4.5: a geo statement sends during the day', dayRun.news.some((x) => x['מזהה'] === 'geo1'), JSON.stringify(dayRun.news.map((x) => x['מזהה'])));

  // (2) class hard-outs never notify, even with the dynamic floor at its minimum of 6, before and after midnight
  const macroStmt = item('stmt1', { 'כותרת': 'מפקד הצי האיראני אומר שטהרן תנקוט "בקרוב" צעדים חדשים בים' });
  const analyst = item('an1', { category: 'company', symbols: ['PCAR'], 'כותרת': 'PACCAR (PCAR): JPMorgan מורידה את מחיר היעד ל-132 דולר' });
  const quietEvening = new Date('2026-11-30T21:00:00Z');   // 23:00 Israel: night, floor 6, before midnight
  const afterMidnight = new Date('2026-11-30T22:30:00Z');  // 00:30 Israel: count reset, floor 10
  ok('4.5: the floor really is at its minimum 6 on the quiet-evening fixture',
    Math.abs(ps.dynamicFloor(0, quietEvening) - 6) < 1e-9 && ps.isNightIL(ps.ilParts(quietEvening).minutes), String(ps.dynamicFloor(0, quietEvening)));
  for (const [tag, now] of [['before midnight', quietEvening], ['after midnight', afterMidnight], ['during the day', DAY]]) {
    for (const [label, a] of [['macro_statement', macroStmt], ['analyst', analyst]]) {
      const sc = S(a);
      const r = pn.scoreNewsForPush([a], { rank: RANK, now, state: st(ps.ilParts(now).day), warn: () => {} });
      ok('4.5: ' + label + ' never notifies ' + tag + ' (class-ineligible, independent of the floor)',
        sc.ineligible === true && r.ineligible === 1 && !r.news.some((x) => x['מזהה'] === a['מזהה']),
        JSON.stringify({ score: sc.score, ineligible: sc.ineligible, news: r.news.map((x) => x['מזהה']) }));
    }
  }

  // (3) a published data estimate is data, not a statement
  const api = item('api1', { 'כותרת': 'מלאי הנפט הגולמי בארה״ב: API מעריך עלייה של 8.5 מיליון חביות מול צפי לירידה של 2.1 מיליון; בנזין ירד ב-2.1 מיליון' });
  const ap = S(api);
  ok('4.5: the API inventory headline is not classified as a statement',
    ps.isStatement(api['כותרת']) === false && ap.type !== 'macro_statement' && ap.type !== 'geo_statement', JSON.stringify(ap));
  ok('4.5: the API inventory headline is typed as macro data and is eligible',
    ap.type === 'macro_us' && ap.ineligible === false && ap.score >= ps.FLOOR_WEEKDAY, JSON.stringify({ score: ap.score, type: ap.type, why: ap.why }));
}


// --- 4.6 data vs statement (Ori review 30.12.2026): the DATA_RELEASE exception is publisher-gated ---
{
  const it = (id, over = {}) => ({ 'מזהה': id, category: 'macro', 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 12:00', 'מקורות': [{ label: 'Reuters' }], ...over });
  const S = (a) => ps.score(ps.toScorerArticle(a), { rank: RANK });
  const DAY = new Date('2026-11-30T10:00:00Z');

  // a statement that quotes numbers is still a statement, not a data release
  const stmtCases = [
    ['4.6: Powell "the data shows 3% inflation" stays a macro statement',
      it('s1', { 'כותרת': 'פאוול אומר שהנתונים מראים אינפלציה של 3% בארה״ב' })],
    ['4.6: Trump "the data shows 4% growth" stays a macro statement',
      it('s2', { 'כותרת': 'טראמפ טוען שהנתונים מראים צמיחה של 4% בארה״ב' })],
  ];
  for (const [name, a] of stmtCases) {
    const sc = S(a);
    const r = pn.scoreNewsForPush([a], { rank: RANK, now: DAY, state: st('2026-11-30'), warn: () => {} });
    ok(name, ps.isStatement(a['כותרת']) === true && sc.type === 'macro_statement' && sc.ineligible === true
      && r.ineligible === 1 && !r.news.length,
      JSON.stringify({ type: sc.type, score: sc.score, ineligible: sc.ineligible, run: { ineligible: r.ineligible, news: r.news.length } }));
  }

  // a company statement keeps the statement-8 penalty and is not a macro statement
  const intel = it('s3', { category: 'company', symbols: ['INTC'], 'כותרת': 'מנכ״ל אינטל אומר שהתפוקה תגדל ב-20% ב-2027' });
  const si = S(intel);
  ok('4.6: a company "output will grow" statement keeps the statement-8 penalty and is not class-ineligible',
    ps.isStatement(intel['כותרת']) === true && si.type === 'other' && /statement-8/.test(si.why) && si.ineligible === false,
    JSON.stringify({ type: si.type, score: si.score, why: si.why }));

  // a real published data release stays data
  const api = it('d1', { 'כותרת': 'מלאי הנפט הגולמי בארה״ב: API מעריך עלייה של 8.5 מיליון חביות מול צפי לירידה של 2.1 מיליון; בנזין ירד ב-2.1 מיליון' });
  const sa = S(api);
  ok('4.6: the API inventory headline is data, typed macro_us and eligible',
    ps.isStatement(api['כותרת']) === false && sa.type === 'macro_us' && sa.ineligible === false && sa.score >= ps.FLOOR_WEEKDAY,
    JSON.stringify({ type: sa.type, score: sa.score, why: sa.why }));
  const rig = it('d2', { 'כותרת': 'EIA: ספירת קידוחי האבן בארה״ב ירדה ב-3 ל-412' });
  const sr = S(rig);
  ok('4.6: an EIA rig-count headline is data, not a statement',
    ps.isStatement(rig['כותרת']) === false && sr.type === 'macro_us', JSON.stringify({ type: sr.type, score: sr.score, why: sr.why }));

  // without a named publisher the same nouns do not turn a headline into macro data
  const generic = it('d3', { 'כותרת': 'התפוקה התעשייתית בסין עלתה ב-4.2% בנובמבר' });
  const sg = S(generic);
  ok('4.6: a generic תפוקה headline is not typed as macro data without a publisher',
    !['macro_us', 'macro_us_key', 'macro_other'].includes(sg.type), JSON.stringify({ type: sg.type, score: sg.score, why: sg.why }));
}


// --- 4.7 statement verbs match as words, not substrings (Main review 30.12.2026) ---
{
  const it = (id, over = {}) => ({ 'מזהה': id, category: 'macro', 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 12:00', 'מקורות': [{ label: 'Reuters' }], ...over });
  const S = (a) => ps.score(ps.toScorerArticle(a), { rank: RANK });

  // אמר inside אמריקאי / אמריקה must not turn a US data release into a statement
  const usCases = [
    ['4.7: a US GDP release containing אמריקאי is not a statement', 'התמ״ג האמריקאי צמח ב-3.1% ברבעון השלישי, מעל הצפי'],
    ['4.7: a US CPI release containing אמריקאי is not a statement', 'אינפלציית CPI בארה״ב עלתה ל-3.4%, מעל התחזית; הדולר האמריקאי מתחזק'],
    ['4.7: a BLS payrolls release containing אמריקאי is not a statement', 'BLS: המשק האמריקאי הוסיף 250 אלף משרות, שיעור האבטלה 4.1%'],
  ];
  for (const [name, title] of usCases) {
    const a = it('u' + usCases.findIndex((c) => c[1] === title), { 'כותרת': title });
    const sc = S(a);
    ok(name, ps.isStatement(title) === false && sc.type !== 'macro_statement' && sc.ineligible === false && sc.score >= ps.FLOOR_WEEKDAY,
      JSON.stringify({ type: sc.type, score: sc.score, why: sc.why }));
  }
  const cpi = S(it('u1', { 'כותרת': usCases[1][1] }));
  ok('4.7: the US CPI release is typed macro_us_key and stays eligible', cpi.type === 'macro_us_key' && cpi.ineligible === false,
    JSON.stringify({ type: cpi.type, score: cpi.score }));
  const bls = S(it('u2', { 'כותרת': usCases[2][1] }));
  ok('4.7: the BLS payrolls release is typed macro_us_key and stays eligible', bls.type === 'macro_us_key' && bls.ineligible === false,
    JSON.stringify({ type: bls.type, score: bls.score }));

  // אמריקה/אמריקאי inside a geo headline must not make it a geo_statement
  const geo = it('g1', { 'כותרת': 'תקיפה אמריקאית על מתקן בדרום לבנון' });
  const sg = S(geo);
  ok('4.7: a US strike headline is geo_hard, not geo_statement',
    ps.isStatement(geo['כותרת']) === false && sg.type === 'geo_hard', JSON.stringify({ type: sg.type, score: sg.score }));

  // מאמר is the noun; במאמר stays a reported claim
  ok('4.7: מאמר alone is not a statement verb', ps.isStatement('מאמר: החברה מתכננת פיטורים') === false);
  ok('4.7: במאמר stays a statement', ps.isStatement('במאמר בוול סטריט ג׳ורנל נטען שהחברה תמכור חטיבה') === true);
  ok('4.7: the plain verbs still count as statements',
    ps.isStatement('פאוול אומר שהנתונים מראים אינפלציה של 3% בארה״ב') === true
    && ps.isStatement('טראמפ טוען שהנתונים מראים צמיחה של 4% בארה״ב') === true
    && ps.isStatement('החברה הצהירה כי תסגור מפעל') === true);
}


// --- 4.8 US scope: אמריקאי forms and the named US data publishers (Ori, 30.12.2026) ---
{
  const it = (id, over = {}) => ({ 'מזהה': id, category: 'macro', 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 12:00', 'מקורות': [{ label: 'Reuters' }], ...over });
  const S = (a) => ps.score(ps.toScorerArticle(a), { rank: RANK });

  const us = [
    ['4.8: an אמריקאי GDP headline is US data', 'תמ"ג אמריקאי צמח ב-2.8% ברבעון השלישי, מעל הצפי', 'macro_us_key'],
    ['4.8: an EIA inventory headline is US data', 'EIA: מלאי הנפט ירד ב-3 מיליון חביות', 'macro_us'],
    ['4.8: an API inventory headline is US data', 'API: מלאי הנפט הגולמי עלה ב-1.2 מיליון חביות', 'macro_us'],
    ['4.8: a Census retail sales headline is US data', 'Census: מכירות קמעונאיות בארה"ב עלו ב-0.4% בנובמבר', 'macro_us'],
    ['4.8: a Baker Hughes rig count headline is US data', 'Baker Hughes: מספר אסדות הקידוח ירד ב-2 ל-412', 'macro_us'],
    ['4.8: a DOE inventory headline is US data', 'DOE: מלאי הנפט האסטרטגי ירד ב-1.5 מיליון חביות', 'macro_us'],
  ];
  for (const [name, title, type] of us) {
    const sc = S(it('u', { 'כותרת': title }));
    ok(name, sc.type === type && sc.ineligible === false, JSON.stringify({ type: sc.type, score: sc.score, why: sc.why }));
  }
  const latam = [
    ['4.8: a דרום אמריקאי GDP headline is not US data', 'תמ"ג דרום אמריקאי צמח ב-1.8% ברבעון השלישי'],
    ['4.8: an אמריקה הלטינית inflation headline is not US data', 'האינפלציה באמריקה הלטינית עלתה ל-5% בנובמבר'],
    ['4.8: a מרכז אמריקאי headline is not US data', 'יצוא מרכז אמריקאי עלה ב-6% באוקטובר'],
    ['4.8: a לטינו-אמריקאי headline is not US data', 'המטבע הלטינו-אמריקאי נחלש ב-2% מול הדולר'],
  ];
  for (const [name, title] of latam) {
    const sc = S(it('l', { 'כותרת': title }));
    ok(name, !['macro_us', 'macro_us_key'].includes(sc.type), JSON.stringify({ type: sc.type, score: sc.score }));
  }
  const mixed = [
    ['4.8: a headline naming ארה"ב and אמריקה הלטינית stays US', 'ארה"ב: היצוא לאמריקה הלטינית עלה ב-4% בנובמבר', 'macro_us'],
    ['4.8: a headline naming EIA and דרום אמריקה stays US', 'EIA: מלאי הנפט בדרום אמריקה ירד ב-3 מיליון חביות', 'macro_us'],
  ];
  for (const [name, title, type] of mixed) {
    const sc = S(it('m', { 'כותרת': title }));
    ok(name, sc.type === type, JSON.stringify({ type: sc.type, score: sc.score }));
  }
  const de = S(it('g', { 'כותרת': 'התפוקה התעשייתית בגרמניה עלתה ב-1.1% באוקטובר' }));
  ok('4.8: a non-US data headline is not typed as US data', !['macro_us', 'macro_us_key'].includes(de.type),
    JSON.stringify({ type: de.type, score: de.score }));
}


// --- 4.9 contract without a disclosed amount (Ori, 31.12.2026): UPGRADE ONLY. A no-amount contract that names a
// major counterparty and states a defined term lifts a pr card into contract_major. Every other class keeps today's
// exact type and score, so the rule can only add pushes and never reclassify or lower a card.
{
  const item = (id, over = {}) => ({ 'מזהה': id, category: 'company', 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 12:00', 'מקורות': [{ label: 'Reuters' }], ...over });
  const S = (a) => ps.score(ps.toScorerArticle(a), { rank: RANK });
  const NIGHT = new Date('2026-11-30T21:00:00Z');    // 23:00 Israel, weekday, night
  const MORNING = new Date('2026-11-30T05:05:00Z');  // 07:05 Israel

  // (1) the card that started it: SLB awarded a three-year program, Shell as a Hebrew של, GuruFocus-only
  const slb = item('cm1', { symbols: ['SLB'], 'כותרת': 'SLB: של זכתה בתוכנית תלת-שנתית לטיפול בבארות ולתמיכה בהפקה בוונצואלה', 'מקורות': [{ label: 'GuruFocus, 30 בדצמבר 2026' }] });
  const slbSc = S(slb);
  ok('4.9: SLB three-year award with Shell is contract_major and not class-ineligible',
    slbSc.type === 'contract_major' && slbSc.ineligible === false, JSON.stringify({ type: slbSc.type, score: slbSc.score, why: slbSc.why }));
  ok('4.9: contract_major clears the weekday day floor and stays under the weekday night bar',
    slbSc.score >= ps.FLOOR_WEEKDAY && slbSc.score < ps.NIGHT_BAR_WEEKDAY, JSON.stringify({ score: slbSc.score }));
  const nightState = st('2026-11-30');
  const nightRun = pn.scoreNewsForPush([slb], { rank: RANK, now: NIGHT, state: nightState, warn: () => {} });
  ok('4.9: a contract_major at night is HELD for 07:00, not sent',
    nightRun.held === 1 && !nightRun.news.some((x) => x['מזהה'] === 'cm1') && nightState.holds.length === 1,
    JSON.stringify({ held: nightRun.held, omitted: nightRun.omitted, news: nightRun.news.map((x) => x['מזהה']) }));
  const morningRun = pn.scoreNewsForPush([], { rank: RANK, now: MORNING, state: nightState, warn: () => {} });
  ok('4.9: the held contract_major is released once at 07:00',
    morningRun.released === 1 && morningRun.news.some((x) => x['מזהה'] === 'cm1') && nightState.holds.length === 0,
    JSON.stringify({ released: morningRun.released, ids: nightState.ids }));
  const dayRun = pn.scoreNewsForPush([slb], { rank: RANK, now: MON, state: st('2026-11-30'), warn: () => {} });
  ok('4.9: a contract_major sends during the day', dayRun.news.some((x) => x['מזהה'] === 'cm1'));

  // (2) upgrade control: a pr-shaped no-amount contract with a major counterparty and a term becomes contract_major
  const upgrade = item('cm-up', { symbols: ['MSFT'], 'כותרת': 'מיקרוסופט (MSFT) הודיעה: זכתה בחוזה לשלוש שנים עם משרד ההגנה' });
  const upgradeSc = S(upgrade);
  ok('4.9: a pr card that qualifies is upgraded to contract_major',
    upgradeSc.type === 'contract_major' && upgradeSc.score >= ps.FLOOR_WEEKDAY, JSON.stringify({ type: upgradeSc.type, score: upgradeSc.score }));

  // (3) "multi-year" counts as a defined term (Ori, 31.12.2026), in all three spellings, inside a pr-shaped headline
  const multi = [
    ['4.9: a multi-year agreement (הסכם רב-שנתי) with a major counterparty is contract_major', 'UnitedHealth (UNH) הודיעה: הגיעה להסכם רב-שנתי עם Jefferson Health', 'UNH'],
    ['4.9: a multi-year agreement spelled רב שנתי is contract_major', 'Chevron (CVX) הודיעה על הסכם אספקה רב שנתי', 'CVX'],
    ['4.9: the English multi-year term is recognized', 'מיקרוסופט (MSFT) הודיעה על הסכם multi-year עם אמזון', 'MSFT'],
  ];
  for (const [name, title, sym] of multi) {
    const sc = S(item('cm-multi', { symbols: [sym], 'כותרת': title }));
    ok(name, sc.type === 'contract_major' && sc.score >= ps.FLOOR_WEEKDAY, JSON.stringify({ type: sc.type, score: sc.score }));
  }

  // (4) an MoU or partnership is never contract_major, and a pr-shaped one does not push
  const mou = item('cm-mou', { symbols: ['MSFT'], 'כותרת': 'מיקרוסופט (MSFT) הודיעה על מזכר הבנות עם אמזון (AMZN) בתוכנית לחמש שנים' });
  const mouSc = S(mou);
  ok('4.9: an MoU with a mega counterparty is not contract_major and does not push',
    mouSc.type !== 'contract_major' && ps.pushable(mouSc, mou, MON) === false,
    JSON.stringify({ type: mouSc.type, score: mouSc.score, ineligible: mouSc.ineligible }));
  const partner = item('cm-partner', { symbols: ['AAPL'], 'כותרת': 'אפל (AAPL) הודיעה על שותפות עם גוגל (GOOGL) לשלוש שנים' });
  const partnerSc = S(partner);
  ok('4.9: a partnership with a mega counterparty is not contract_major and does not push',
    partnerSc.type !== 'contract_major' && ps.pushable(partnerSc, partner, MON) === false,
    JSON.stringify({ type: partnerSc.type, score: partnerSc.score }));
  const rawMou = item('cm-mou2', { symbols: ['MSFT'], 'כותרת': 'Microsoft (MSFT) signed an MoU for a 5-year collaboration' });
  const rawSc = S(rawMou);
  ok('4.9: add-only: a non-qualifying MoU keeps today\'s type and score (other 28)',
    rawSc.type === 'other' && rawSc.score === 28, JSON.stringify({ type: rawSc.type, score: rawSc.score }));

  // (5) UPGRADE ONLY: a headline the existing path already types as other or big_contract is never lowered
  const otherKeeps = [
    ['4.9: upgrade-only: the Entergy/Meta 20-year power agreement stays other 28', 'Entergy (ETR): הסכם החשמל לפרויקט Meta (META) בלואיזיאנה כולל חיוב מינימלי ל-20 שנה', ['ETR', 'META'], 'other', 28],
    ['4.9: upgrade-only: the Chevron/Microsoft 20-year power agreement stays other 28', 'Chevron (CVX) חתמה עם Microsoft (MSFT) על הסכם חשמל ל-20 שנה במערב טקסס', ['CVX', 'MSFT'], 'other', 28],
    ['4.9: upgrade-only: the UnitedHealth multi-year card stays other 19', 'UnitedHealth Group (UNH): UnitedHealthcare ו-Jefferson Health הגיעו להסכם רב-שנתי', 'UNH', 'other', 19],
    ['4.9: upgrade-only: an unknown counterparty keeps other 14', 'Acme Widgets (ACME) זכתה בחוזה לאספקת חלקים לשלוש שנים', 'ACME', 'other', 14],
    ['4.9: upgrade-only: a contract without a defined term keeps other 28', 'מיקרוסופט (MSFT) זכתה בחוזה לאספקת שירותי ענן לממשלה', 'MSFT', 'other', 28],
    ['4.9: upgrade-only: a licensing agreement keeps other 23', 'AbbVie (ABBV) חתמה על הסכם רישוי בלעדי עם Guangdong Raynovent Biotech', 'ABBV', 'other', 23],
  ];
  for (const [name, title, sym, type, score] of otherKeeps) {
    const sc = S(item('cm-keep', { symbols: Array.isArray(sym) ? sym : [sym], 'כותרת': title }));
    ok(name, sc.type === type && sc.score === score, JSON.stringify({ type: sc.type, score: sc.score }));
  }
  const withAmount = item('cm-amt', { symbols: ['LMT'], 'כותרת': 'לוקהיד מרטין (LMT) זכתה בחוזה של 1.2 מיליארד דולר לשלוש שנים' });
  const amtSc = S(withAmount);
  ok('4.9: upgrade-only: a contract with a disclosed amount stays big_contract, never contract_major',
    amtSc.type === 'big_contract', JSON.stringify({ type: amtSc.type, score: amtSc.score }));
  const prAmount = item('cm-pramt', { symbols: ['LMT'], 'כותרת': 'לוקהיד מרטין (LMT) הודיעה על חוזה של 1.2 מיליארד דולר לשלוש שנים' });
  const prAmtSc = S(prAmount);
  ok('4.9: upgrade-only: the pr base>=28 exception for a disclosed amount still holds and is never upgraded',
    prAmtSc.type === 'pr' && prAmtSc.ineligible === false, JSON.stringify({ type: prAmtSc.type, score: prAmtSc.score, ineligible: prAmtSc.ineligible }));

  // (6) an English-only major counterparty named in the headline is recognized, and a lowercase one is not
  const english = item('cm-en', { symbols: ['ESLT'], 'כותרת': 'אלביט (ESLT) הודיעה: זכתה בחוזה לשלוש שנים מול Chevron' });
  ok('4.9: an English major counterparty named only in the headline is recognized',
    S(english).type === 'contract_major', JSON.stringify({ type: S(english).type, score: S(english).score }));
  const lower = item('cm-lower', { symbols: ['ACME'], 'כותרת': 'Acme (ACME) הודיעה: זכתה בחוזה לשלוש שנים מול shell company' });
  ok('4.9: a lowercase "shell company" is not read as Shell', S(lower).type !== 'contract_major',
    JSON.stringify({ type: S(lower).type, score: S(lower).score }));

  // (7) three of the cards that pushed before the rule keep exactly their type and score
  const keep = [
    ['4.9: add-only: the J&J licensing card keeps other 23', 'Johnson & Johnson (JNJ): ‏Janssen Biotech חתמה על הסכם פיתוח עם VERAXA Biotech', 'JNJ', 'other', 23],
    ['4.9: add-only: the Merck research card keeps other 19', 'Merck & Co. (MRK): ‏MSD חתמה על הסכם מחקר שני עם Evaxion', 'MRK', 'other', 19],
    ['4.9: add-only: the AbbVie licensing card keeps other 23', 'AbbVie (ABBV) חתמה על הסכם רישוי בלעדי עם Guangdong Raynovent Biotech', 'ABBV', 'other', 23],
  ];
  for (const [name, title, sym, type, score] of keep) {
    const sc = S(item('cm-keep2', { symbols: [sym], 'כותרת': title }));
    ok(name, sc.type === type && sc.score === score, JSON.stringify({ type: sc.type, score: sc.score }));
  }
}


// --- 4.10 the pr "prize" token is a whole word (Ori, 31.12.2026) ---
// The bare substring פרס used to match inside פרסם / פרסום / קומפרסיה / היפרסקיילר and even inside
// "המפרץ הפרסי", typing regulatory notices and power-deal headlines as press releases and silencing them.
{
  const words = [
    ['פרס', true], ['הפרס', true], ['בפרס', true], ['פרסים', true], ['בפרסים', true], ['פרסי', true],
    ['פרסם', false], ['פרסמה', false], ['פרסום', false], ['קומפרסיה', false], ['היפרסקיילר', false],
  ];
  for (const [w, want] of words) {
    ok('4.10: the pr token ' + (want ? 'matches ' : 'does not match ') + w,
      ps.PR_RE.test('חברה מסרה הודעה על ' + w + ' בעניין החוזה') === want, w);
  }
  ok('4.10: "המפרץ הפרסי" is not read as a prize', ps.PR_RE.test('המפרץ הפרסי') === false);
  ok('4.10: "מהמפרץ הפרסי" is not read as a prize', ps.PR_RE.test('מהמפרץ הפרסי') === false);

  // end to end: a regulatory notice that says פרסם is no longer a pr card, and it is eligible
  const item = (id, over = {}) => ({ 'מזהה': id, category: 'company', 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 12:00', 'מקורות': [{ label: 'Reuters' }], ...over });
  const S = (a) => ps.score(ps.toScorerArticle(a), { rank: RANK });
  const notice = item('pr-notice', { symbols: ['DUK'], 'כותרת': 'דיוק אנרג׳י (DUK): ה-NRC פרסם את טיוטת הסקירה הסביבתית להיתר האתר המוקדם בבילוז קריק, וההערות יתקבלו עד 22 בפברואר' });
  const noticeSc = S(notice);
  ok('4.10: an NRC notice headline is no longer typed pr', noticeSc.type !== 'pr', JSON.stringify({ type: noticeSc.type, score: noticeSc.score }));
  ok('4.10: an NRC notice headline is eligible', noticeSc.ineligible === false, JSON.stringify({ type: noticeSc.type, score: noticeSc.score }));

  const prize = item('pr-prize', { symbols: ['PAYX'], 'כותרת': 'Paychex (PAYX): ‏WISE ו-SixFifty זכו בפרסי כסף של Brandon Hall' });
  ok('4.10: a prize headline is still typed pr', S(prize).type === 'pr', JSON.stringify({ type: S(prize).type }));

  const hyperscaler = item('pr-hyp', { symbols: ['XEL'], 'כותרת': 'אקסל אנרג׳י (XEL): הסכם עם היפרסקיילר לאספקת חשמל למרכז נתונים' });
  ok('4.10: a hyperscaler headline is not typed pr', S(hyperscaler).type !== 'pr', JSON.stringify({ type: S(hyperscaler).type }));
}


// --- 4.11 scorer keyword review (Ori, 31.12.2026) ---
// Every keyword below used to be a bare substring. The matches and non-matches are the live-corpus cases that
// motivated each change, plus the two classification rules: an analyst call needs an instrument, and a senior
// foreign official on a geopolitical subject is a geo statement.
{
  const S = (a) => ps.score(ps.toScorerArticle(a), { rank: RANK });
  const item = (id, over = {}) => ({ 'מזהה': id, category: 'company', 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 12:00', 'מקורות': [{ label: 'Reuters' }], ...over });

  // merger: רוכש is the acquirer, רוכשות/רוכשים are buyers
  const buyers = item('k-buyers', { symbols: [], category: 'macro', 'כותרת': 'פטרונט LNG: כוח עליון מול רוכשות הגז ההודיות' });
  ok('4.11: רוכשות (buyers) is not typed ma', S(buyers).type !== 'ma', JSON.stringify({ type: S(buyers).type }));
  const acquirer = item('k-acq', { symbols: ['MSFT'], 'כותרת': 'מיקרוסופט (MSFT) רוכשת את Contoso בעסקה של 2 מיליארד דולר' });
  ok('4.11: רוכשת is still typed ma', S(acquirer).type === 'ma', JSON.stringify({ type: S(acquirer).type }));

  // analyst: a price target needs an instrument, and תיעדה is not a target
  const recorded = item('k-rec', { symbols: [], category: 'macro', 'כותרת': 'Kpler תיעדה לפחות 7,053 מעברים במצר הורמוז ממרץ עד 20 בדצמבר' });
  ok('4.11: תיעדה (recorded) is not typed analyst', S(recorded).type !== 'analyst', JSON.stringify({ type: S(recorded).type }));
  const pt = item('k-pt', { symbols: ['URI'], 'כותרת': 'United Rentals (URI): ברנשטיין העלתה את מחיר היעד ל-1,400 דולר מ-1,258 דולר' });
  ok('4.11: a price target on a ticker is still typed analyst', S(pt).type === 'analyst', JSON.stringify({ type: S(pt).type }));

  // research firm market forecast: not an analyst call, and not a statement either
  const tf = item('k-tf', { symbols: [], category: 'macro', 'כותרת': 'Omdia מעריכה שמחירי ה-DRAM יעלו ב-20% ב-2027' });
  ok('4.11: a research firm forecast is macro_other_item', S(tf).type === 'macro_other_item', JSON.stringify({ type: S(tf).type, why: S(tf).why }));
  ok('4.11: a research firm forecast is eligible', S(tf).ineligible === false, JSON.stringify({ score: S(tf).score }));

  // geo: תקיפות is an attack, בכורה is preferred stock
  const attacks = item('k-att', { symbols: [], category: 'macro', 'כותרת': 'ישראל תקפה גל תקיפות במזרח לבנון' });
  ok('4.11: תקיפות is typed geo', S(attacks).type.startsWith('geo'), JSON.stringify({ type: S(attacks).type }));
  const pref = item('k-pref', { symbols: ['MRVL'], 'כותרת': 'Marvell (MRVL) השלימה מכירת מניות בכורה להמרה ב-2 מיליארד דולר' });
  ok('4.11: בכורה is not typed geo', !S(pref).type.startsWith('geo'), JSON.stringify({ type: S(pref).type }));

  // geo statement without a geo keyword: senior official plus country plus subject
  const fm = item('k-fm', { symbols: [], category: 'macro', 'כותרת': 'רוסיה: שר החוץ לברוב אומר שאין שיחות עם וושינגטון על הפסקת הלחימה' });
  ok('4.11: a foreign minister statement is geo_statement', S(fm).type === 'geo_statement', JSON.stringify({ type: S(fm).type }));

  // legal: חסמה is a decision, הפסקת שירות is not
  const blocked = item('k-block', { symbols: [], category: 'macro', 'כותרת': 'ה-FCC חסמה אישור לחברה לפריסת רשת דור חמישי' });
  ok('4.11: חסמה counts as a legal decision', S(blocked).type === 'legal', JSON.stringify({ type: S(blocked).type }));
  const blocked2 = item('k-block2', { symbols: [], category: 'macro', 'כותרת': 'רגולטור בבריטניה חסם תוכנית תעריפים של חברת האנרגיה' });
  ok('4.11: bare חסם still counts as a legal decision', S(blocked2).type === 'legal', JSON.stringify({ type: S(blocked2).type }));
  const ceased = item('k-cease', { symbols: ['VZ'], 'כותרת': 'Verizon (VZ): ה-FCC עצרה אישור אוטומטי להפסקת שירותי טלפון' });
  ok('4.11: הפסקת is not read as a court ruling', S(ceased).type !== 'legal', JSON.stringify({ type: S(ceased).type }));

  // earnings: דוחה is a rejection, not a report
  const rejects = item('k-rej', { symbols: ['SN'], 'כותרת': 'SharkNinja (SN): בית משפט בקליפורניה נתן פסק דין שדוחה תביעה על פטנט' });
  ok('4.11: דוחה is not typed earnings', !['earnings', 'earnings_headline'].includes(S(rejects).type), JSON.stringify({ type: S(rejects).type }));

  // the three live cards from today
  const mem = item('k-mem', { symbols: [], category: 'macro', 'כותרת': 'זיכרון: מחירי החוזים של DRAM נעצרו בדצמבר אחרי שמונה חודשי עליות, ו-TrendForce הורידה את תחזית הרבעון הראשון ל-0%–5%' });
  const memS = S(mem);
  ok('4.11: n-16977 types macro_other_item, not analyst', memS.type === 'macro_other_item', JSON.stringify({ type: memS.type, why: memS.why }));
  ok('4.11: n-16977 is eligible', memS.ineligible === false && memS.score >= 6, JSON.stringify({ score: memS.score }));
  const iran = item('k-iran', { symbols: [], category: 'macro', 'כותרת': 'איראן: עראג׳צ׳י אומר שהכוחות ״טעונים ונעולים״ ושיש מסלול לסיום המלחמה אם וושינגטון תהיה רצינית' });
  const iranS = S(iran);
  ok('4.11: n-16979 types geo_statement', iranS.type === 'geo_statement', JSON.stringify({ type: iranS.type, why: iranS.why }));
  ok('4.11: n-16979 is eligible', iranS.ineligible === false && iranS.score >= 6, JSON.stringify({ score: iranS.score }));
  const petro = item('k-petro', { symbols: [], category: 'macro', 'כותרת': 'פטרונט LNG: אין מידע מקטאראנרג׳י על משלוחים מינואר 2027, וכוח עליון הוכרז מחדש מול רוכשות הגז ההודיות' });
  ok('4.11: n-16984 is not typed ma', S(petro).type !== 'ma', JSON.stringify({ type: S(petro).type }));
  ok('4.11: n-16984 stays eligible', S(petro).ineligible === false, JSON.stringify({ score: S(petro).score }));
}


// --- 4.12 geo statement lists are whole words (Ori, 31.12.2026, review round two) ---
// A state name, a title or a subject that matches inside a longer word types a headline as geo when it is not:
// ברית inside ארצות הברית, מצר inside מצרים, סין inside סינגפור. A US statement on tariffs or rates stays macro.
{
  const S = (t, cat = 'macro', sym = []) => ps.score(ps.toScorerArticle({ 'מזהה': 'g', category: cat, 'תאריך': '2026-12-01', 'הועלה': '2026-12-01 12:00', 'כותרת': t, symbols: sym, 'מקורות': [{ label: 'Reuters' }] }), { rank: RANK });
  ok('4.12: ברית inside ארצות הברית is not a geo subject', S('ארה״ב: הנשיא טראמפ אומר שהממשל ימשיך במדיניותו הכלכלית').type !== 'geo_statement');
  ok('4.12: מצר inside מצרים is not a strait', S('מצרים: הנשיא א-סיסי אומר שהמדינה תמשיך ברפורמות הכלכליות').type !== 'geo_statement');
  ok('4.12: סין inside סינגפור is not China', S('סינגפור: שר החוץ אומר שהמדינה תארח ועידה אזורית').type !== 'geo_statement');
  ok('4.12: שיחות alone is not a geo subject', S('האיחוד האירופי: שיחות הסחר עם ארה״ב יימשכו בשבוע הבא').type !== 'geo_statement');
  ok('4.12: שיחות next to a state is a geo subject', S('איראן: שר החוץ אומר ששיחות עם ארה״ב יחודשו בשבוע הבא').type === 'geo_statement');
  ok('4.12: a company president is not a head of state', S('חברת אקסל: נשיא החברה אומר שההשקעה תושלם ב-2027').type !== 'geo_statement');
  ok('4.12: vice president never counts', S('ארה״ב: סגן הנשיא אומר שהממשל מתנגד להעלאת הריבית').type !== 'geo_statement');
  const tariff = S('טראמפ אומר שיטיל מכסים על איראן אם השיחות ייכשלו');
  ok('4.12: a Trump tariff line naming a country stays macro_statement', tariff.type === 'macro_statement', JSON.stringify({ type: tariff.type }));
  const fed = S('טראמפ אומר שהפד צריך להוריד את הריבית מהר יותר');
  ok('4.12: a Trump Fed line stays macro_statement', fed.type === 'macro_statement', JSON.stringify({ type: fed.type }));
  const kaf = S('המורדים תקפו את העיר, וכתקיפה השנייה השבוע נפגעו עשרה');
  ok('4.12: a כ-prefixed כתקיפה counts as geo', kaf.type.startsWith('geo'), JSON.stringify({ type: kaf.type }));
  const insider = S('Illinois Tool Works (ITW): דיווח מ-2024 תיעד רכישה של 635 מניות בידי דירקטור', 'company', ['ITW']);
  ok('4.12: an insider share purchase is not typed ma', insider.type !== 'ma', JSON.stringify({ type: insider.type }));
  const cuba = S('קובה: טראמפ אומר שהשיחות עם הוואנה "טובות מאוד" ושארה"ב לא תתנצל; 32 פצצות הוטלו על הנמל');
  ok('4.12: a Trump statement on Cuba with strikes is geo_statement', cuba.type === 'geo_statement', JSON.stringify({ type: cuba.type }));
  const iran = S('איראן: עראג׳צ׳י אומר שהכוחות ״טעונים ונעולים״ ושיש מסלול לסיום המלחמה אם וושינגטון תהיה רצינית');
  ok('4.12: the Araghchi card still types geo_statement', iran.type === 'geo_statement', JSON.stringify({ type: iran.type }));
}

console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
