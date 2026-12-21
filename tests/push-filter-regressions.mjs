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
  ok('same-ID: include English-body-only edits beyond 80, excluding unchanged, metadata-only and new archive rows',
    items.length === 82 && updates.size === 2 && updates.has('old') && updates.has('quiet')
    && !items.some(x => ['untouched', 'source-only', 'new-but-old'].includes(x['מזהה'])));
  ok('same-ID: a revision already within the 80 appears once, and missing baseline never treats the archive as revised',
    pn.newsCandidates(before, [...before, { ...revised, 'הועלה': '2026-12-02' }].filter(x => x !== old)).items.filter(x => x['מזהה'] === 'old').length === 1
    && pn.newsCandidates(null, after).items.length === 80);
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

console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
