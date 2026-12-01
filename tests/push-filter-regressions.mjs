// ST-PUSH-FILTER regressions: feed safety (news.json count + content unchanged, scorer failure
// never a feed problem) and scoring behavior spot checks. Synthetic fixtures only. No network,
// no secrets, no portfolio data. Nothing here rewrites any repo fixture.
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
const MON = new Date('2026-11-30T12:00:00Z'); // Monday, Israel weekday

// --- 4.1 feed safety: news.json count and content are unchanged ---
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pushfilter-'));
  const file = path.join(dir, 'news.json');
  fs.writeFileSync(file, JSON.stringify(FIXTURE, null, 1));
  const beforeBytes = fs.readFileSync(file, 'utf8');
  const articles = JSON.parse(beforeBytes);
  const snapshot = JSON.stringify(articles);

  const r = pn.scoreNewsForPush(articles, { rank: RANK, now: MON });
  const afterBytes = fs.readFileSync(file, 'utf8');
  ok('4.1: fixture file byte-identical after the scoring pass', afterBytes === beforeBytes);
  ok('4.1: article array deep-equal after the pass (count + content)',
    JSON.stringify(articles) === snapshot && articles.length === FIXTURE.length);
  ok('4.1: no scoring keys leaked onto the published records',
    articles.every((a) => !('score' in a) && !('push_title' in a) && !('score_type' in a) && !('suppress_push' in a)));
  ok('4.1: intent payload carries score fields on COPIES only',
    r.news.some((x) => typeof x.score === 'number' && typeof x.push_title === 'string')
    && r.news.every((x) => !FIXTURE.includes(x)));
  ok('4.1: push-news.cjs never writes or renames news.json (static source check)',
    !/(writeFile|writeFileSync|appendFile|appendFileSync|rename|renameSync|unlink|rm|rmSync|truncate)\s*\(/.test(read('scripts/push-news.cjs')));
  ok('4.1: push-score.cjs has no write calls at all (static source check)',
    !/(writeFile|writeFileSync|appendFile|appendFileSync|rename|renameSync|unlink|rm|rmSync|truncate)\s*\(/.test(read('scripts/push-score.cjs')));
  fs.rmSync(dir, { recursive: true, force: true });
}

// --- 4.2 scorer failure does not affect the feed ---
{
  const articles = JSON.parse(JSON.stringify(FIXTURE));
  const snapshot = JSON.stringify(articles);
  const boom = new Error('synthetic scorer explosion');
  let calls = 0;
  const throwOne = (sa, ctx) => { calls++; if (calls === 3) throw boom; return ps.score(sa, ctx); };
  const r1 = pn.scoreNewsForPush(articles, { rank: RANK, now: MON, _score: throwOne, warn: () => {} });
  ok('4.2: one scorer throw does not throw out of the pass', r1.errors === 1);
  ok('4.2: the failed item is still sent (unscored fallback), others continue',
    r1.news.length > 0 && r1.news.some((x) => x['מזהה'] === 'n-3' && !('score' in x))
    && r1.news.some((x) => typeof x.score === 'number'));
  ok('4.2: records unchanged after a scorer failure', JSON.stringify(articles) === snapshot);
  const r2 = pn.scoreNewsForPush(articles, { rank: RANK, now: MON, _score: () => { throw boom; }, warn: () => {} });
  ok('4.2: scorer throwing on EVERY item still yields all items unscored, none removed or retitled',
    r2.errors === FIXTURE.length && r2.news.length === FIXTURE.length
    && r2.news.every((x, i) => x['מזהה'] === FIXTURE[i]['מזהה'] && x['כותרת'] === FIXTURE[i]['כותרת'] && !('score' in x)));
  ok('4.2: records unchanged when the scorer always throws', JSON.stringify(articles) === snapshot);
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
  console.log('sample titles:');
  for (const x of titles) console.log('  ' + x.id + ' -> [' + x.t.length + '] ' + x.t);
  console.log('  beat -> ' + tBeat);
  console.log('  nobeat -> ' + tNoBeat);

  // floor by day
  ok('4.3: fixed floor 13 on a weekday, 15 on a weekend (Part B deferred)',
    ps.floorFor(new Date('2026-11-30T12:00:00Z')) === 13 && ps.floorFor(new Date('2026-11-28T12:00:00Z')) === 15);
  ok('4.3: weekday eligibility uses the floor (12 is in on Monday only below 13? no: 12 is out)',
    !ps.pushable({ score: 12, type: 'other' }, {}, MON) && ps.pushable({ score: 13, type: 'other' }, {}, MON));
}

console.log(failed ? failed + ' FAILURES' : 'ALL PASS');
process.exit(failed ? 1 : 0);
