#!/usr/bin/env node
// Sends the news / reports that just changed to the Savage Tracker alerts Worker (POST /push/news) so alerts queue until exact public availability is verified
// Public data only: original bilingual news records and changed report rows.
// No secrets in this file: the shared key comes from the env var PUSH_NEWS_KEY (GitHub Actions secret, or a local file outside the repo).
// Usage: node scripts/push-news.cjs [--before <sha>] [--after <sha=HEAD>] [--test "title"]
// Fails loudly if queue acknowledgement is unavailable. Durable Object alarms own readiness/delivery retries.
const { execFileSync } = require('child_process');
const fs = require('fs');
const { createHash } = require('node:crypto');
const path = require('path');
require('../alerts-core.js');
const pushScore = require('./push-score.cjs');
const URL_ = process.env.PUSH_NEWS_URL || 'https://savage-orderbook.oriboyianjo.workers.dev/push/v2/news';
const arg = (n) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : ''; };
const warn = (m) => console.log('::warning::push-news: ' + m);
let key = process.env.PUSH_NEWS_KEY || '';
if (!key && process.env.PUSH_NEWS_KEY_FILE) { try { key = fs.readFileSync(process.env.PUSH_NEWS_KEY_FILE, 'utf8').trim(); } catch (e) {} }
const git = (...a) => { try { return execFileSync('git', a, { encoding: 'utf8', maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return null; } };
const show = (sha, f) => { if (!sha || /^0+$/.test(sha)) return null; const t = git('show', sha + ':' + f); if (t == null) return null; try { return JSON.parse(t); } catch (e) { return null; } };

// Every queued report row costs the Worker KV list/read operations (free plan: 1,000 lists/day), so only rows that can raise a
// NEW alert are sent: results that just appeared (released today or in the last 3 days, as detect() alerts on), and an existing
// row without results whose date moved onto today/tomorrow. Brand-new calendar rows are not queued (the app shows them). Estimate tweaks, SEC time/link
// confirmations, notes and backfills of older rows are published on the site but not queued. Biggest companies first, capped.
const has_ = (v) => v != null && String(v).trim() !== '';
const pubOf = (x) => has_(x['בפועל_EPS']) || has_(x['הכנסות_בפועל']);
function alertReports(r0, r1, now = Date.now(), cap = 120) {
  const ilDay = (off) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(now + off * 864e5));
  const today = ilDay(0), tmr = ilDay(1), old = ilDay(-3);
  const byId = new Map(), byKey = new Map(), k = (x) => x['סימול'] + '|' + x['תאריך'];
  for (const x of r0) { if (x['מזהה']) byId.set(x['מזהה'], x); byKey.set(k(x), x); }
  let rank = {}; try { (JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'mcap-rank.json'), 'utf8')).ranked || []).forEach((z, i) => { rank[z[0]] = i + 1; }); } catch (e) {}
  const out = r1.filter((x) => {
    const p = (x['מזהה'] && byId.get(x['מזהה'])) || byKey.get(k(x));
    if (p && JSON.stringify(p) === JSON.stringify(x)) return false;
    const d = String(x['תאריך'] || '').slice(0, 10);
    // A first EPS on a row that had none raises the alert even if revenue was published earlier; an EPS that only replaces another EPS
    // (Alpha Vantage street figure -> company SEC figure) is a quiet update (Ori, 4.12.2026).
    if (pubOf(x)) return (!(p && pubOf(p)) || (has_(x['בפועל_EPS']) && !has_(p['בפועל_EPS']))) && d >= old && d <= today;
    return (d === today || d === tmr) && !!p && String(p['תאריך'] || '').slice(0, 10) !== d;   // an existing row moved onto today/tomorrow
  });
  out.sort((a, b) => (rank[a['סימול']] || 1e9) - (rank[b['סימול']] || 1e9));
  if (out.length > cap) warn('reports: ' + out.length + ' alert-worthy rows, sending the ' + cap + ' biggest companies');
  return out.slice(0, cap);
}

// Use the exact commit range, not a refreshed timestamp, to find public-text changes anywhere in the feed.
// Formatting, source metadata, blanks filled by a backfill, and array order alone aren't update alerts.
const newsId = (item) => item && item['מזהה'];
const REVISION_CAP = 3;
const publicText = (item) => ['כותרת', 'כותרת_en', 'summary', 'summary_en', 'טקסט', 'טקסט_en']
  .map((field) => String(item[field] ?? '').trim());
function newsCandidates(before, after, log = console.log) {
  const previous = new Map((Array.isArray(before) ? before : []).filter(newsId).map(item => [newsId(item), item]));
  const revised = after.filter(item => {
    const prior = previous.get(newsId(item));
    if (!prior) return false;
    const text = publicText(item);
    return publicText(prior).some((value, i) => value !== '' && value !== text[i]);
  });
  const newestNews = globalThis.AlertsCore.newestNews;
  const selected = newestNews(revised, REVISION_CAP);
  const skipped = revised.length - selected.length;
  if (skipped) log(skipped + ' revisions skipped (cap)');
  // Content version = hash of the public text in both languages. It is the only thing that separates two versions of
  // the same card: the Worker keys a revision as id + version, so one edit pushes once and a replay of the same edit
  // is dropped. versions is the transport half of that (attached to the posted copy as __rev); a first publish has none.
  const versions = new Map();
  const updates = new Map(selected.map(item => {
    const id = newsId(item);
    const hash = createHash('sha256').update(JSON.stringify(publicText(item))).digest('hex');
    versions.set(id, hash.slice(0, 16));
    return [id, 'revision:' + id + ':' + hash];
  }));
  // Keep explicit revisions separate. The ordinary newest-80 lane may only alert on IDs
  // first published in this verified commit range; a lower score floor must not replay older IDs.
  const freshIds = freshNewsIds(before, after);
  return { items: [...selected, ...newestNews(after).filter(item => freshIds.has(newsId(item)))], updates, versions };
}

function freshNewsIds(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after)) return new Set();
  const had = new Set(before.filter(newsId).map(newsId));
  return new Set(after.filter(newsId).map(newsId).filter(id => !had.has(id)));
}

// ST-PUSH-FILTER (Part A, review v1): score the newest-80 list plus same-ID revisions and attach
// score/type/push_title to COPIES for transport metadata, separate from public rows. The
// array read from news.json and the file on disk are never mutated, nothing is written back, and
// items below the bar are omitted from the POST body only (they stay published in the app).
// Fail-safe: a scorer exception is logged, the push for THAT item is skipped, the rest continue,
// and the process / publish path never fails. A scorer bug must not restore "every item is a
// push" - if every item throws, none is sent. The feed is never affected either way.
//
// Volume controls (still no Worker change): a daily budget with a pace-based dynamic floor up to a
// hard cap, a light night bar (23:00-07:00 Israel) with up to 12 held items released from 07:00,
// and a 6-hour one-push-per-(ticker+type) window for tight event types. State is notification-only
// (day count, recent ids, tight-type times, hold list) in a small local file - /tmp/push-news/
// by default so an Actions cache step can persist it exactly like earnings-board's state; override
// with PUSH_STATE_FILE. If the file is missing the run starts fresh; if it is corrupt the run falls
// back to the fixed 13/15 floor (and still skips on a scorer throw). A torn write self-heals the
// same way. Never news.json; no portfolio data.
const STATE_FILE = process.env.PUSH_STATE_FILE || '/tmp/push-news/state.json';
function freshState(day) { return { day, count: 0, ids: [], story: {}, holds: [] }; }
function loadPushState(now) {
  const day = pushScore.ilParts(now).day;
  let raw = null;
  try { raw = fs.readFileSync(STATE_FILE, 'utf8'); } catch (e) { return freshState(day); }   // missing: first run on this runner
  try {
    const s = JSON.parse(raw);
    if (!s || typeof s !== 'object' || typeof s.day !== 'string' || typeof s.count !== 'number'
      || !Array.isArray(s.ids) || !Array.isArray(s.holds) || !s.story || typeof s.story !== 'object') throw new Error('unexpected shape');
    return s;
  } catch (e) {
    warn('push state file unreadable (' + e.message + '); fixed 13/15 floor for this run, state left untouched');
    return null;   // corrupt: fixed-floor fallback, and never overwrite the evidence
  }
}
function savePushState(s) {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(s));   // notification state only; a torn file falls back to the fixed floor next run
  } catch (e) { warn('push state save failed: ' + e.message); }
}
const pushMuted = (item) => item && (item.suppress_push === true || item.history_insert === true);

function scoreNewsForPush(items, opts = {}) {
  const rank = opts.rank || pushScore.loadRank(opts.rankFile);
  const now = opts.now != null ? new Date(opts.now) : new Date();
  const scoreFn = opts._score || pushScore.score;
  const warnFn = opts.warn || warn;
  const out = []; let omitted = 0, errors = 0, held = 0, capped = 0, folded = 0, released = 0, seen = 0, ineligible = 0;
  const relIds = new Set();
  const il = pushScore.ilParts(now);
  const st = opts.state === undefined ? undefined : opts.state;
  const updates = opts.updates || new Map();
  const versions = opts.versions || new Map();   // revision id -> content version (becomes __rev on the posted copy)
  if (st) {
    // Drop an obsolete overnight payload rather than send both versions or release a now-quiet edit.
    st.holds = st.holds.filter(h => {
      const id = newsId(h.payload);
      if (pushMuted(h.payload) || opts.mutedHoldIds?.has(id)) return false;
      const current = updates.get(id);
      return !current || h.id === current;
    });
    if (st.day !== il.day) {   // Israel-midnight rollover: the count restarts, recent ids stay (re-sends must not double-count), holds survive
      st.day = il.day; st.count = 0; st.ids = st.ids.slice(-500); st.story = {};
    }
    // release fires on the first run after 07:00 Israel, whenever that run happens (there is no 07:00 cron): holds survive
    // the Israel-midnight rollover above and go out once it is no longer night, counted against the new day, up to 12
    if (!pushScore.isNightIL(il.minutes) && st.holds.length) {   // from 07:00: release up to 12, one by one; the rest never push (they stay in the feed)
      const rel = st.holds.splice(0, pushScore.NIGHT_RELEASE_MAX);
      for (const h of rel) {
        out.push(h.payload); st.count++;
        if (h.id) { st.ids.push(h.id); relIds.add(h.id); }
        const baseId = newsId(h.payload);
        if (baseId && baseId !== h.id && !st.ids.includes(baseId)) st.ids.push(baseId);
      }
      released = rel.length;
      if (st.holds.length) { warnFn('overnight hold overflow: ' + st.holds.length + ' held item(s) not released (feed unchanged)'); st.holds = []; }
    }
    const cut = now.getTime() - pushScore.STORY_WINDOW_MS;
    for (const k of Object.keys(st.story)) if (!(st.story[k] > cut)) delete st.story[k];
  }
  const openingCount = st ? st.count : null;
  for (const item of items) {
    let r = null, title = null;
    try {
      const sa = pushScore.toScorerArticle(item);
      r = scoreFn(sa, { rank });
      title = globalThis.AlertsCore.newsNotificationTitle(item);
    } catch (e) {
      errors++;
      warnFn('scorer failed for ' + ((item && item['מזהה']) || '?') + ': ' + e.message + '; push skipped for this item');
      continue;
    }
    if (r.ineligible) { ineligible++; continue; }   // class hard-out (analyst, macro_statement, pr under $28, ...): never notifies, day or night
    const baseId = newsId(item), id = updates.get(baseId) || baseId;
    const rev = versions.get(baseId);
    // __rev travels only in the POST body, never in news.json: the Worker uses it for the intent key and the
    // per-device key, and strips it from every digest and readiness comparison.
    const payload = () => ({ ...item, ...(rev ? { __rev: rev } : {}), score: r.score, score_type: r.type, push_title: title });
    if (!st) {   // no usable state: fixed 13/15 floor only
      if (!pushMuted(item) && pushScore.pushable(r, item, now)) out.push(payload()); else omitted++;
      continue;
    }
    if (id && relIds.has(id)) continue;                             // just released from the overnight hold; already in the payload
    if (id && st.ids.includes(id)) { seen++; continue; }                // v2: already sent in a previous run; only NEW items go in the payload (state is saved only after a successful POST, so a failed run re-sends them)
    if (pushMuted(item)) { omitted++; continue; }   // Explicit suppression and historical backfills never push.
    if (id && st.holds.some((h) => h.id === id || (!updates.has(baseId) && newsId(h.payload) === baseId))) continue;              // already held from tonight; it releases in the morning once
    if (pushScore.isFollowUp(item || {}) && r.score < pushScore.DUP_BYPASS) { omitted++; continue; }   // one story, one push
    const p = pushScore.targetsFor(il.weekend);
    if (st.count >= p.cap && r.score < pushScore.DUP_BYPASS) { capped++; continue; }   // hard cap: a full stop below 80; score >= 80 still goes (and counts, so the day may close slightly over the cap)
    const T = pushScore.dynamicFloor(st.count, now);
    if (pushScore.isNightIL(il.minutes) && r.score < pushScore.DUP_BYPASS) {
      const nf = Math.max(T, p.nbar);                                    // night bar = max(T, 17 weekday / 19 weekend) = the old T0 + 4
      if (r.score < nf) {
        if (r.score >= T) { st.holds.push({ id, at: now.getTime(), payload: payload() }); held++; }   // cleared the day bar: held for 07:00
        else omitted++;
        continue;
      }
    }
    if (r.score < T) { omitted++; continue; }                             // below the day's dynamic floor
    const tk = pushScore.tickersOf(item)[0] || '';
    const skey = tk && pushScore.TIGHT_TYPES.has(r.type) ? tk + '|' + r.type : '';
    if (skey && r.score < pushScore.DUP_BYPASS && st.story[skey] != null && now.getTime() - st.story[skey] < pushScore.STORY_WINDOW_MS) { folded++; continue; }
    out.push(payload());
    st.count++; if (id) st.ids.push(id);
    if (baseId && baseId !== id && !st.ids.includes(baseId)) st.ids.push(baseId);
    if (skey) st.story[skey] = now.getTime();
  }
  return { news: out, omitted, errors, held, capped, folded, released, seen, ineligible, openingCount };
}
// ---- live-feed readiness before POST (Ori, 2.1.2027) ----
// GitHub Pages deploys behind the commit, so a push event can fire before the new news.json is public: the run then
// posts an item the app does not show yet (the n-17122 run saw "0 new items" for exactly this reason). Before POSTing,
// wait until the live feed carries the IDs this commit publishes: poll every 15 s for up to 180 s (Ori, 2.1.2027). An
// ID still missing after that is skipped for this run and left for the next one; it is never pushed late outside the
// existing freshness window. A revision's ID is already public - only a first publish needs the wait.
const LIVE_NEWS_URL = process.env.PUSH_LIVE_URL || 'https://oriboyianjo-collab.github.io/savagetracker/news.json';
async function waitForLiveNews(ids, opts = {}) {
  const want = [...new Set((ids || []).filter(Boolean))];
  if (!want.length) return { live: [], missing: [], attempts: 0 };
  const url = opts.url || LIVE_NEWS_URL;
  const intervalMs = opts.intervalMs != null ? opts.intervalMs : Number(process.env.PUSH_LIVE_INTERVAL_MS || 15000);
  const maxWaitMs = opts.maxWaitMs != null ? opts.maxWaitMs : Number(process.env.PUSH_LIVE_MAX_WAIT_MS || 180000);   // 180 s (Ori, 2.1.2027)
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const fetchFn = opts.fetch || ((...a) => fetch(...a));
  const warnFn = opts.warn || warn;
  const maxAttempts = Math.max(1, Math.floor(maxWaitMs / Math.max(1, intervalMs)) + 1);
  const pending = new Set(want), live = new Set();
  let attempts = 0;
  for (let i = 0; i < maxAttempts; i++) {
    attempts++;
    try {
      const res = await fetchFn(url + (url.includes('?') ? '&' : '?') + 'cb=' + Date.now(), { signal: AbortSignal.timeout(20000) });
      if (res && res.ok) {
        const feed = await res.json();
        if (Array.isArray(feed)) {
          const have = new Set(feed.filter(newsId).map(newsId));
          for (const id of [...pending]) if (have.has(id)) { pending.delete(id); live.add(id); }
        } else warnFn('live feed check returned an unexpected payload');
      } else if (res) warnFn('live feed check HTTP ' + res.status);
    } catch (e) { warnFn('live feed check failed: ' + e.message); }
    if (!pending.size) break;
    if (i < maxAttempts - 1) await sleep(intervalMs);
  }
  return { live: [...live], missing: [...pending], attempts };
}
// The items whose ID is still not public are dropped from this run; the rest go out normally.
function applyLiveReadiness(items, res) {
  const missing = new Set((res && res.missing) || []);
  if (!missing.size) return { items, dropped: [] };
  const dropped = items.filter((it) => missing.has(newsId(it))).map(newsId);
  return { items: items.filter((it) => !missing.has(newsId(it))), dropped };
}
module.exports = { freshNewsIds, footnoteCandidates, frontierCandidates, publicationPayload, newsCandidates, alertReports, scoreNewsForPush, loadPushState, savePushState, freshState, waitForLiveNews, applyLiveReadiness, STATE_FILE };

// A complete pair is one publication. Missing/unavailable snapshots never replay the archive.
function footnoteCandidates(before,after){
  if(!Array.isArray(before?.items)||!Array.isArray(after?.items))return [];
  const pair=globalThis.AlertsCore.footnotePairs;
  const had=new Set(pair(before.items).map(row=>row.id));
  return pair(after.items).filter(row=>!had.has(row.id));
}

// Only pairs that become complete in the exact triggering commit range. No snapshot, no replay.
function frontierCandidates(before,after){
  if(!Array.isArray(before?.items)||!Array.isArray(after?.items))return [];
  const pair=globalThis.AlertsCore.frontierPairs;
  const had=new Set(pair(before.items).map(row=>row.id));
  return pair(after.items).filter(row=>!had.has(row.id));
}

// Keep notification metadata beside the exact public rows; schema 2 hashes each row as-is.
function publicationPayload(commit,commitTime,news,reports,footnotes=[],frontiers=[]){
  const newsMeta=[];
  const publicNews=news.map(({score,score_type,push_title:_,...item})=>{
    newsMeta.push({id:newsId(item),score,score_type,push_title:globalThis.AlertsCore.newsNotificationTitle(item)});
    return item;
  });
  return {schema:2,commit,commitTime,news:publicNews,reports,newsMeta,footnotes,...(frontiers.length?{frontiers}:{})};
}

if (require.main === module) (async () => {
  if (!key)throw new Error('PUSH_NEWS_KEY missing; nothing queued');
  const after = arg('after') || 'HEAD', before = arg('before');
  let news = [], reports = [], footnotes = [], frontiers = [], updates, versions, mutedHoldIds, scoreNews = false, liveWaitIds = [];
  if(arg('test'))throw new Error('Test sends disabled; use local queue tests');
  const changed=before&&git('diff','--name-only',before,after,'--','news.json','reports.json','footnote.json','frontier.json');
  const journalOnly=typeof changed==='string'&&changed.trim()!==''&&changed.trim().split('\n').every(f=>f==='footnote.json'||f==='frontier.json');
  footnotes=footnoteCandidates(show(before,'footnote.json'),show(after,'footnote.json'));
  frontiers=frontierCandidates(show(before,'frontier.json'),show(after,'frontier.json'));
  if(!journalOnly){
    const n = show(after, 'news.json'); if(!Array.isArray(n))throw new Error('Exact triggering news version unavailable; refusing moving-main fallback');
    scoreNews = n.length > 0;   // preserve overnight release even when no new IDs qualify for the candidate list
    // Full original records preserve IDs, clocks, versions and verified translations for public readiness checks.
    const previousNews = show(before, 'news.json');
    if (!Array.isArray(previousNews) && before && !/^0+$/.test(before)) warn('Previous news version unavailable; no same-ID revisions selected');
    ({ items: news, updates, versions } = newsCandidates(previousNews, n));
    // A flag-only edit need not produce a news candidate, but must still mute an existing hold.
    mutedHoldIds = new Set(n.filter(pushMuted).map(newsId));
    // Only first publishes need the live check; a revision's ID is already public and its version is the Worker's job.
    const freshHere = freshNewsIds(previousNews, n);
    liveWaitIds = [...freshHere].filter((id) => news.some((it) => newsId(it) === id));
    const r1 = show(after, 'reports.json'), r0 = show(before, 'reports.json');
    if (Array.isArray(r1) && Array.isArray(r0)) reports = alertReports(r0, r1);   // only rows whose change can raise a new alert

  }
  if (!scoreNews && !reports.length && !footnotes.length && !frontiers.length) { console.log('push-news: nothing to send (0 new items; feed unchanged)'); return; }
  // Live-feed readiness before the POST (Part B): a new ID is only posted once the public feed carries it.
  if (scoreNews && liveWaitIds.length) {
    const ready = await waitForLiveNews(liveWaitIds);
    const applied = applyLiveReadiness(news, ready);
    if (applied.dropped.length) warn('live feed still missing ' + applied.dropped.join(', ') + ' after ' + ready.attempts + ' poll(s); left for the next run');
    console.log('push-news: live feed readiness ' + (liveWaitIds.length - ready.missing.length) + '/' + liveWaitIds.length + ' new id(s) after ' + ready.attempts + ' poll(s)');
    news = applied.items;
  }
  const commit=git('rev-parse',after)?.trim();if(!commit)throw new Error('Exact commit unavailable');
  const commitTime=Number(git('show','-s','--format=%ct',after)?.trim())*1000;
  let st = null;
  if (scoreNews) {
    try {
      st = loadPushState(new Date(commitTime));
      const now = new Date(commitTime), il = pushScore.ilParts(now);
      const s = scoreNewsForPush(news, { now, state: st, updates, versions, mutedHoldIds });
      const weekendPace = il.weekend && pushScore.isNightIL(il.minutes);
      const pace = pushScore.targetsFor(weekendPace);
      const dynamic = pushScore.dynamicFloor(s.openingCount ?? 0, now);
      const effective = st ? (pushScore.isNightIL(il.minutes) ? Math.max(dynamic, pace.nbar) : dynamic) : pushScore.floorFor(now);
      console.log('push-news: score policy ' + (il.weekend ? 'weekend' : 'weekday') + ' ' + (pushScore.isNightIL(il.minutes) ? 'night' : 'day')
        + ' / ' + (st ? (weekendPace ? 'weekend' : 'weekday') + ' pacing / minimum ' + pace.tmin : 'fixed fallback')
        + ' / effective opening floor ' + Number(effective.toFixed(4)) + ' / opening count ' + (s.openingCount ?? 'n/a'));
      // v2: state is saved after the POST succeeds (or when there is nothing to POST), so items of a failed run count as new again next run
      const parts = [];
      if (s.ineligible) parts.push(s.ineligible + ' ineligible by class');
      if (s.omitted) parts.push(s.omitted + ' below the bar');
      if (s.held) parts.push(s.held + ' held for 07:00');
      if (s.released) parts.push(s.released + ' released from overnight');
      if (s.folded) parts.push(s.folded + ' folded by the 6h same-story window');
      if (s.capped) parts.push(s.capped + ' over the daily hard cap');
      if (s.seen) parts.push(s.seen + ' already sent');
      if (s.errors) parts.push(s.errors + ' scorer failures (pushes skipped)');
      if (parts.length) console.log('push-news: scoring kept ' + s.news.length + ' of ' + news.length + ' items for the push intent (feed unchanged): ' + parts.join(', '));
      news = s.news;
      const pt = pushScore.targetsFor(pushScore.ilParts(new Date(commitTime)).weekend);
      console.log('push-news: daily count ' + (st ? st.count : 'n/a (state unreadable)') + ' / target ' + pt.target + ' / cap ' + pt.cap);
    } catch (e) {   // a filter bug mutes pushes; it must never fail the publish path or restore "every item is a push"
      warn('scoring pass failed (' + e.message + '); no news pushes this run (feed unchanged)');
      news = [];
    }
  }
  if (!news.length && !reports.length && !footnotes.length && !frontiers.length) { if (st) savePushState(st); console.log('push-news: nothing to send (0 new items; feed unchanged)'); return; }
  const body = JSON.stringify(publicationPayload(commit, commitTime, news, reports, footnotes, frontiers));
  if(Buffer.byteLength(body)>1000000)throw new Error('Publication intent exceeds safe request size');
  // Retry transient failures (network, 429, 5xx such as a Cloudflare daily-limit 500) with backoff: ~3.5 min in total.
  // Fail fast only on a definite configuration answer from the Worker (401 key, 404 route, JSON 503 "not configured").
  const waits = [5, 15, 30, 60, 90];
  for (let i = 1; i <= waits.length + 1; i++) {
    try {
      const r = await fetch(URL_, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Push-Key': key }, body, signal: AbortSignal.timeout(25000) });
      const t = await r.text();
      if (r.ok) {
        if(frontiers.length){
          let ack;try{ack=JSON.parse(t);}catch(e){}
          if(ack?.frontierAccepted!==frontiers.length)throw Object.assign(new Error('Worker did not confirm all Frontier intents; confirm the deployed Worker version, then retry the exact commit range'),{fatal:true});
        }
        if (st) savePushState(st); console.log('push-news: ok ' + t.slice(0, 300)); return;
      }
      let cfg = r.status === 401 || r.status === 404;
      if (r.status === 503) { try { cfg = !!JSON.parse(t).error; } catch (e) {} }
      if (cfg) throw Object.assign(new Error('Worker rejected queue ingest: '+r.status+' '+t.slice(0,120)), { fatal: true });
      console.log('push-news: attempt ' + i + ' HTTP ' + r.status + ' ' + t.replace(/\s+/g, ' ').slice(0, 120));
    } catch (e) { if (e.fatal) throw e; console.log('push-news: attempt ' + i + ' ' + e.message); }
    if (i <= waits.length) await new Promise((x) => setTimeout(x, waits[i - 1] * 1000));
  }
  throw new Error('Durable queue ingest failed after ' + (waits.length + 1) + ' attempts; event not confirmed queued (rerun this exact commit range to retry same-ID updates)');
})().catch((e) => { warn(e.message); process.exitCode=1; });
