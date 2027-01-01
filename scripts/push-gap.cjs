#!/usr/bin/env node
// The Gap push: one alert per review (v517). A new review, or a review whose content changed, raises a push that
// carries the ticker and nothing else about the research: every text is a fixed sentence plus a validated ticker
// list, or a count, so no company name, price, figure or action word can leave this script even if it is edited.
// Comparison baseline: gap-seen.json, committed in this repo (review id -> {status, hash, hv, ticker, at}). It keeps
// every id it has ever notified, so a row removed from the index and added back with the same content never pushes.
// Notification state (the night hold) lives in /tmp/push-gap/state.json, like push-news.
// Rules: first run seeds and sends nothing; 23:00-07:00 Israel holds and releases as combined pushes in the morning;
// one push per event up to three per run, more than three becomes one combined push per kind. No daily cap.
// Usage: node scripts/push-gap.cjs [--dry-run] [--now <ISO>] [--combine-once]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pushScore = require('./push-score.cjs');

const INDEX_URL = process.env.GAP_INDEX_URL || 'https://oriboyianjo-collab.github.io/savagetracker-ideas/index.json';
const SEEN_FILE = process.env.GAP_SEEN_FILE || path.join(__dirname, '..', 'gap-seen.json');
const STATE_FILE = process.env.GAP_STATE_FILE || '/tmp/push-gap/state.json';
const PUSH_URL = process.env.PUSH_GAP_URL || 'https://savage-orderbook.oriboyianjo.workers.dev/push/v2/gap';
const STATUSES = ['active', 'invalidated', 'closed'];
const HASH_VERSION = 2;   // bump when CONTENT_FIELDS changes: entries with an older version are backfilled silently
const warn = m => console.log('::warning::push-gap: ' + m);

/* The Worker's contract, applied here before anything leaves the runner: exactly six fields, the title exactly
   'The Gap', and a body that is one of the fixed shapes below - a sentence with 1..4 tickers, or a count. A missing
   or unusable ticker never blocks a run: that event goes out in the count shape instead. */
const TEXT = {
  title: 'The Gap',
  newPrefix: 'New research in The Gap: ',
  updatedPrefix: 'A review in The Gap was updated: ',
  updatedManyPrefix: 'Reviews in The Gap were updated: ',
  maxTickers: 4,
  perRun: 3
};
const newCount = n => (n === 1 ? '1 new review in The Gap' : n + ' new reviews in The Gap');
const updatedCount = n => (n === 1 ? '1 review in The Gap was updated' : n + ' reviews in The Gap were updated');
const PAYLOAD_FIELDS = ['at', 'body', 'counts', 'key', 'kind', 'title'];
const AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const TICKER_SRC = '[A-Z][A-Z0-9.\\-]{0,9}';
const TICKER_RE = new RegExp('^' + TICKER_SRC + '$');
const listOf = (min, max) => new RegExp('^' + TICKER_SRC + '(, ' + TICKER_SRC + '){' + (min - 1) + ',' + (max - 1) + '}$');
const NEW_LIST = listOf(1, TEXT.maxTickers), ONE_UPDATED = listOf(1, 1), MANY_UPDATED = listOf(2, TEXT.maxTickers);
const NEW_COUNT = /^1 new review in The Gap$|^[2-9][0-9]{0,2} new reviews in The Gap$/;
const UPDATED_COUNT = /^1 review in The Gap was updated$|^[2-9][0-9]{0,2} reviews in The Gap were updated$/;
function bodyProblem(text) {
  const s = typeof text === 'string' ? text : '';
  if (s.indexOf(TEXT.newPrefix) === 0) return NEW_LIST.test(s.slice(TEXT.newPrefix.length)) ? null : 'text';
  if (s.indexOf(TEXT.updatedPrefix) === 0) return ONE_UPDATED.test(s.slice(TEXT.updatedPrefix.length)) ? null : 'text';
  if (s.indexOf(TEXT.updatedManyPrefix) === 0) return MANY_UPDATED.test(s.slice(TEXT.updatedManyPrefix.length)) ? null : 'text';
  if (NEW_COUNT.test(s) || UPDATED_COUNT.test(s)) return null;
  return 'text';
}
function payloadProblem(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body';
  if (Object.keys(body).sort().join(',') !== PAYLOAD_FIELDS.join(',')) return 'fields';
  if (body.kind !== 'gap') return 'kind';
  if (body.title !== TEXT.title) return 'title';
  const bad = bodyProblem(body.body);
  if (bad) return bad;
  if (typeof body.key !== 'string' || !/^[A-Za-z0-9|._:-]{1,120}$/.test(body.key)) return 'key';
  if (typeof body.at !== 'string' || !AT_RE.test(body.at)) return 'at';
  if (!body.counts || typeof body.counts !== 'object' || Array.isArray(body.counts)) return 'counts';
  for (const v of Object.values(body.counts)) if (typeof v !== 'number' || !isFinite(v) || v < 0) return 'counts';
  return null;
}

// ---------------------------------------------------------------- pure logic (tested)
/* What counts as the same review content: the conclusion and the state of the call. Recalculated or live numbers
   (price at publication, gap %, key numbers) are deliberately out, because a republished index must not alert. */
const CONTENT_FIELDS = ['id', 'ticker', 'status', 'status_date', 'status_note', 'published_at', 'fair_value', 'method', 'confidence', 'horizon'];
function contentHash(row) {
  const v = {};
  for (const f of CONTENT_FIELDS) v[f] = row && row[f] != null ? String(row[f]) : '';
  return crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 32);
}
const tickerOf = row => {
  const t = row && typeof row.ticker === 'string' ? row.ticker.trim().toUpperCase() : '';
  return TICKER_RE.test(t) ? t : '';
};

/* index.json -> Map(id -> {status, hash, hv, ticker}). A row without a usable id or status cannot raise an event. */
function readIndex(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = new Map();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const status = typeof row.status === 'string' ? row.status.trim().toLowerCase() : '';
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(id) || !STATUSES.includes(status)) continue;
    out.set(id, { status, hash: contentHash(row), hv: HASH_VERSION, ticker: tickerOf(row) });
  }
  return out;
}

/* gap-seen.json -> Map(id -> {status, hash, hv, ticker, at}). Accepts v1 (id -> status string): such an entry has no
   hash and an older version, so its first sighting only records one and never raises an "updated" push by itself. */
function readSeen(raw) {
  const reviews = raw && typeof raw === 'object' && raw.reviews && typeof raw.reviews === 'object' ? raw.reviews : {};
  const out = new Map();
  for (const [id, v] of Object.entries(reviews)) {
    if (typeof v === 'string') out.set(id, { status: v, hash: null, hv: 0, ticker: '', at: null });
    else if (v && typeof v === 'object') out.set(id, {
      status: typeof v.status === 'string' ? v.status : '',
      hash: typeof v.hash === 'string' ? v.hash : null,
      hv: typeof v.hv === 'number' ? v.hv : (typeof v.hash === 'string' ? 1 : 0),
      ticker: typeof v.ticker === 'string' ? v.ticker : '',
      at: typeof v.at === 'string' ? v.at : null
    });
  }
  return out;
}

/* What changed. An id the baseline has never seen is new; an id whose status moved, or whose content hash moved
   under the current field set, is an update. An entry written under an older field set (hv < HASH_VERSION) is only
   backfilled - the migration itself must not raise a wave of "updated" pushes. */
function diffSeen(seen, current) {
  const before = seen instanceof Map ? seen : new Map(Object.entries(seen || {}));
  const added = [], updated = [], stale = [];
  for (const [id, cur] of current) {
    const was = before.get(id);
    if (!was) { added.push({ id, ticker: cur.ticker, hash: cur.hash }); continue; }
    const statusMoved = was.status !== cur.status;
    const hashMoved = was.hv === HASH_VERSION && was.hash != null && was.hash !== cur.hash;
    if (was.hv !== HASH_VERSION) stale.push(id);
    if (statusMoved || hashMoved) updated.push({ id, ticker: cur.ticker, hash: cur.hash, from: was.status, to: cur.status, reason: statusMoved ? 'status' : 'content' });
  }
  const removed = [...before.keys()].filter(id => !current.has(id));
  return { added, updated, removed, stale };
}

/* The whole decision, so it can be tested without a network or a clock. No daily cap: every run with events sends.
   Night (23:00-07:00 Israel) holds them for the combined pushes in the morning. */
function decide({ seeded, events, night }) {
  const any = events.added.length > 0 || events.updated.length > 0;
  if (!seeded) return { action: 'seed' };
  if (!any) return { action: 'none' };
  if (night) return { action: 'hold' };
  return { action: 'send' };
}

/* What tonight held plus what happened since, deduplicated per id. */
function mergeEvents(a, b) {
  const added = new Map(), updated = new Map();
  for (const e of [...(a.added || []), ...(b.added || [])]) added.set(e.id, e);
  for (const e of [...(a.updated || []), ...(b.updated || [])]) updated.set(e.id, e);
  return { added: [...added.values()], updated: [...updated.values()] };
}

/* The new-research half of a combined push: a list of up to four tickers, and the count form when there are more,
   or when any of the events has no usable ticker. */
function newStep(events) {
  if (!events.length) return null;
  const tickers = events.map(e => e.ticker).filter(Boolean);
  const ids = events.map(e => e.id);
  if (tickers.length === events.length && events.length <= TEXT.maxTickers) return { kind: 'newMany', tickers, count: events.length, ids };
  return { kind: 'newCount', tickers: [], count: events.length, ids };
}
/* The updated half: one ticker keeps the single sentence, two to four list them, five or more is the count form.
   A partial list can never be produced here, and the Worker refuses a multi-ticker body under the single sentence. */
function updatedStep(events) {
  if (!events.length) return null;
  const ids = events.map(e => e.id);
  if (events.length === 1) {
    const t = events[0].ticker;
    return t ? { kind: 'status', tickers: [t], count: 1, ids } : { kind: 'statusCount', tickers: [], count: 1, ids };
  }
  const tickers = events.map(e => e.ticker).filter(Boolean);
  if (tickers.length === events.length && events.length <= TEXT.maxTickers) return { kind: 'statusMany', tickers, count: events.length, ids };
  return { kind: 'statusCount', tickers: [], count: events.length, ids };
}

/* One push per event, at most three per run; more than three in a run becomes one combined push per kind. */
function plan(events) {
  const added = events.added || [], updated = events.updated || [];
  if (!added.length && !updated.length) return [];
  if (added.length + updated.length <= TEXT.perRun) {
    const out = [];
    for (const e of added) out.push(newStep([e]));
    for (const e of updated) out.push(updatedStep([e]));
    return out;
  }
  return [newStep(added), updatedStep(updated)].filter(Boolean);
}

/* The night release: one combined push per kind, at 07:00. */
function nightPlan(events) {
  return [newStep(events.added || []), updatedStep(events.updated || [])].filter(Boolean);
}

/* The body for one step. */
function bodyFor(step) {
  if (step.kind === 'newCount') return newCount(step.count);
  if (step.kind === 'statusCount') return updatedCount(step.count);
  const list = (step.tickers || []).slice(0, TEXT.maxTickers).join(', ');
  if (step.kind === 'status') return TEXT.updatedPrefix + list;
  if (step.kind === 'statusMany') return TEXT.updatedManyPrefix + list;
  return TEXT.newPrefix + list;
}

/* A payload per step, with a deterministic key: a single event keys on its own id and content hash, a combined push
   on the hash of the whole set. No timestamp, so re-running the same events cannot produce a second alert with a
   different key. The Worker keeps no key registry (see the note in the report), so this is the only dedup there is. */
function payloadFor(step, nowIso, counts) {
  const items = (step.items || []).slice().sort((a, b) => (a.id < b.id ? -1 : 1));
  const key = items.length === 1
    ? 'gap|' + items[0].id + '|' + String(items[0].hash || '').slice(0, 12)
    : 'gap|c|' + crypto.createHash('sha256').update(items.map(i => i.id + ':' + i.hash).join(',')).digest('hex').slice(0, 16);
  return { kind: 'gap', title: TEXT.title, body: bodyFor(step), key, at: nowIso, counts };
}

// ---------------------------------------------------------------- files
function readJSON(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } }
/* The merged baseline: every id it has ever notified (newest 500 kept by first-notified time), plus the entries that
   were just notified or backfilled. Ids that left the index keep their entry on purpose. */
function seenBody(stored, fresh, now) {
  const reviews = {};
  const entries = [...stored.entries()].sort((a, b) => String(a[1].at || '').localeCompare(String(b[1].at || '')));
  for (const [id, v] of entries.slice(-500)) reviews[id] = { status: v.status, hash: v.hash, hv: v.hv, ticker: v.ticker, at: v.at };
  for (const [id, v] of fresh) reviews[id] = { status: v.status, hash: v.hash, hv: v.hv == null ? HASH_VERSION : v.hv, ticker: v.ticker, at: v.at || now.toISOString() };
  return JSON.stringify({ version: 2, hash_version: HASH_VERSION, updated: now.toISOString(), reviews }, null, 1) + '\n';
}
function loadState() {
  const s = readJSON(STATE_FILE);
  if (!s || typeof s !== 'object') return { held: null };
  return { held: s.held && typeof s.held === 'object' ? s.held : null };
}
function saveState(s) {
  try { fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(s)); }
  catch (e) { warn('state save failed: ' + e.message); }
}

// ---------------------------------------------------------------- transport
async function post(body, key, attempts = 3) {
  const waits = [10, 30];
  for (let i = 1; i <= attempts; i++) {
    try {
      const r = await fetch(PUSH_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Push-Key': key }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
      const t = await r.text();
      if (r.ok) return t;
      const fatal = r.status === 400 || r.status === 401 || r.status === 404;
      console.log('push-gap: attempt ' + i + ' HTTP ' + r.status + ' ' + t.replace(/\s+/g, ' ').slice(0, 120));
      if (fatal) throw Object.assign(new Error('Worker rejected the Gap push: ' + r.status + ' ' + t.slice(0, 120)), { fatal: true });
    } catch (e) { if (e.fatal) throw e; console.log('push-gap: attempt ' + i + ' ' + e.message); }
    if (i < attempts) await new Promise(x => setTimeout(x, waits[i - 1] * 1000));
  }
  throw new Error('Gap push was not acknowledged by the Worker');
}

// ---------------------------------------------------------------- run
async function main() {
  const dry = process.argv.includes('--dry-run');
  const nowArg = process.argv.indexOf('--now');
  const now = nowArg > 0 ? new Date(process.argv[nowArg + 1]) : new Date();
  const nowIso = now.toISOString();
  const il = pushScore.ilParts(now);
  const night = pushScore.isNightIL(il.minutes);

  const raw = await fetch(INDEX_URL, { cache: 'no-store', signal: AbortSignal.timeout(20000) }).then(r => { if (!r.ok) throw new Error('index.json HTTP ' + r.status); return r.json(); });
  const current = readIndex(raw);
  if (!current.size) { warn('index.json has no usable review; nothing decided'); return; }

  const seenRaw = readJSON(SEEN_FILE);
  const stored = readSeen(seenRaw);
  const seeded = !!seenRaw && stored.size > 0;
  const events = diffSeen(stored, current);
  // Entries from an older baseline or an older field set are filled in silently, so the migration itself never pushes.
  const backfill = new Map();
  for (const [id, cur] of current) {
    const was = stored.get(id);
    if (!was || was.hv !== HASH_VERSION || was.hash == null) backfill.set(id, cur);
  }
  const state = loadState();
  const merged = mergeEvents(state.held || { added: [], updated: [] }, events);
  const decision = decide({ seeded, events: merged, night });
  const counts = { new: merged.added.length, status: merged.updated.length, reviews: current.size };

  console.log('push-gap: ' + il.day + ' ' + (night ? 'night' : 'day') + ' / seen ' + current.size + ' reviews / new ' + counts.new + ' / updated ' + counts.status + ' / ' + decision.action);

  if (decision.action === 'seed') {
    if (dry) { console.log('push-gap: dry run, would seed ' + current.size + ' reviews and send nothing'); return; }
    fs.writeFileSync(SEEN_FILE, seenBody(new Map(), current, now));
    console.log('push-gap: seeded ' + current.size + ' reviews, nothing sent'); return;
  }
  if (decision.action === 'none') {
    if (state.held) { state.held = null; if (!dry) saveState(state); }
    if (backfill.size && !dry) fs.writeFileSync(SEEN_FILE, seenBody(stored, backfill, now));
    console.log('push-gap: nothing new' + (backfill.size ? ' (' + backfill.size + ' baseline entr(ies) filled in silently)' : '')); return;
  }
  if (decision.action === 'hold') {
    if (dry) { console.log('push-gap: dry run, would hold until 07:00'); return; }
    state.held = merged; saveState(state);
    console.log('push-gap: night hold, ' + counts.new + ' new / ' + counts.status + ' updated held for 07:00'); return;
  }

  // --combine-once: one run goes out as combined pushes even though it has few events (used once after the change to
  // clear the reviews the old one-a-day cap had folded, so they go as one alert, not three).
  const combineOnce = process.argv.includes('--combine-once');
  const steps = state.held ? nightPlan(merged) : (combineOnce ? nightPlan(merged) : plan(events));
  const bodies = steps.map((s, i) => payloadFor({ ...s, items: stepItems(s, events, merged) }, nowIso, counts));
  const bad = bodies.map(payloadProblem).find(Boolean);
  if (bad) { warn('refusing to send: the payload does not match the Worker contract (' + bad + ')'); process.exitCode = 1; return; }
  const names = leakCheck(bodies, raw);   // log only: the shape gate above is what decides
  if (names.length) console.log('push-gap: note - the payload mentions index names (' + names.join(', ') + '); tickers are allowed, names are not, and the shape gate already passed');
  if (dry) { console.log('push-gap: dry run, would send ' + JSON.stringify(bodies)); return; }

  let key = process.env.PUSH_NEWS_KEY || '';
  if (!key && process.env.PUSH_NEWS_KEY_FILE) { try { key = fs.readFileSync(process.env.PUSH_NEWS_KEY_FILE, 'utf8').trim(); } catch (e) {} }
  if (!key) throw new Error('PUSH_NEWS_KEY is missing; the Worker would reject the push');

  // The baseline advances per push, so a run that stops halfway never re-sends what already went out.
  const notified = new Map(backfill);
  for (let i = 0; i < bodies.length; i++) {
    const ack = await post(bodies[i], key);
    let reply = {}; try { reply = JSON.parse(ack); } catch (e) {}
    if (reply && reply.pending === true) {
      warn('partial delivery: ' + (reply.sent || 0) + ' sent of ' + (reply.devices || 0) + ' opted-in device(s), more remain; the baseline for this push is not advanced, the next run retries it');
      if (notified.size) fs.writeFileSync(SEEN_FILE, seenBody(stored, notified, now));
      process.exitCode = 1;
      return;
    }
    console.log('push-gap: ok ' + ack.slice(0, 200));
    for (const id of (steps[i].ids || [])) if (current.has(id)) notified.set(id, current.get(id));
    fs.writeFileSync(SEEN_FILE, seenBody(stored, notified, now));
  }
  state.held = null; saveState(state);
  console.log('push-gap: done, ' + bodies.length + ' push(es), ' + notified.size + ' review(s) in the baseline');
}

/* The id/hash pairs a step covers, for its key. */
function stepItems(step, events, merged) {
  const ids = step.ids || [];
  const pool = [...(merged.added || []), ...(merged.updated || [])];
  const byId = new Map(pool.map(e => [e.id, e]));
  const extra = [...(events.added || []), ...(events.updated || [])];
  for (const e of extra) if (!byId.has(e.id)) byId.set(e.id, e);
  return ids.map(id => byId.get(id) || { id, hash: '' });
}

/* Last line of defence, log only: no company name and no review id from the index may appear in a payload.
   Tickers are expected now, so they are not flagged; a two-letter ticker like IT must not match inside "title". */
function leakCheck(bodies, raw) {
  // Only what a device shows: the key carries the review id by design (it is the dedup identity), so it is not scanned.
  const hay = bodies.map(b => String(b.title || '') + ' ' + String(b.body || '')).join(' ').toLowerCase();
  const hits = new Set();
  const word = s => new RegExp('(^|[^a-z0-9])' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z0-9]|$)');
  for (const row of Array.isArray(raw) ? raw : []) {
    for (const v of [row && row.name, row && row.id]) {
      const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
      if (s.length >= 3 && word(s).test(hay)) hits.add(s);
    }
  }
  return [...hits];
}

module.exports = { readIndex, readSeen, diffSeen, decide, mergeEvents, plan, nightPlan, payloadFor, payloadProblem, bodyProblem, bodyFor, contentHash, leakCheck, seenBody, newCount, updatedCount, TEXT, STATUSES, HASH_VERSION, CONTENT_FIELDS };

if (require.main === module) main().catch(e => { warn(e.message); process.exitCode = 1; });
