#!/usr/bin/env node
// The Gap push: one GENERIC notification when the ideas index gains a review or a review changes status.
// Nothing about the research leaves this script. The push text is two fixed sentences - no company name, no
// ticker, no price, no gap, no fair value, no action word - and it is identical for every opted-in device.
// Comparison baseline: gap-seen.json, committed in this repo (review id -> status). Notification state only
// (Israel day of the last push, the night hold) lives in /tmp/push-gap/state.json, like push-news.
// Rules: first run seeds and sends nothing; 23:00-07:00 Israel holds and releases once in the morning;
// at most one Gap push per Israel day, and anything after it folds into the next day (the seen-state is only
// advanced when a push actually goes out).
// Usage: node scripts/push-gap.cjs [--dry-run] [--force-day] [--now <ISO>]
const fs = require('fs');
const path = require('path');
const pushScore = require('./push-score.cjs');

const INDEX_URL = process.env.GAP_INDEX_URL || 'https://oriboyianjo-collab.github.io/savagetracker-ideas/index.json';
const SEEN_FILE = process.env.GAP_SEEN_FILE || path.join(__dirname, '..', 'gap-seen.json');
const STATE_FILE = process.env.GAP_STATE_FILE || '/tmp/push-gap/state.json';
const PUSH_URL = process.env.PUSH_GAP_URL || 'https://savage-orderbook.oriboyianjo.workers.dev/push/v2/gap';
const STATUSES = ['active', 'invalidated', 'closed'];
const TEXT = {
  new: { title: 'The Gap', body: 'New research in The Gap' },
  status: { title: 'The Gap', body: 'A review in The Gap was updated' }
};
const warn = m => console.log('::warning::push-gap: ' + m);

/* The Worker's own rule, applied here before anything leaves the runner: exactly six fields, the title exactly
   'The Gap', the body exactly one of the two fixed sentences. Nothing else may be sent, so no ticker, name,
   price or figure can reach a device even if this file is edited by mistake. */
const PAYLOAD_FIELDS = ['at', 'body', 'counts', 'key', 'kind', 'title'];
const AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
function payloadProblem(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body';
  if (Object.keys(body).sort().join(',') !== PAYLOAD_FIELDS.join(',')) return 'fields';
  if (body.kind !== 'gap') return 'kind';
  if (body.title !== TEXT.new.title) return 'title';
  if (body.body !== TEXT.new.body && body.body !== TEXT.status.body) return 'text';
  if (typeof body.key !== 'string' || !/^[A-Za-z0-9|._:-]{1,120}$/.test(body.key)) return 'key';
  if (typeof body.at !== 'string' || !AT_RE.test(body.at)) return 'at';
  if (!body.counts || typeof body.counts !== 'object' || Array.isArray(body.counts)) return 'counts';
  for (const v of Object.values(body.counts)) if (typeof v !== 'number' || !isFinite(v) || v < 0) return 'counts';
  return null;
}

// ---------------------------------------------------------------- pure logic (tested)
/* index.json -> Map(id -> status). A row without a usable id or status cannot raise an event. */
function readIndex(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = new Map();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const status = typeof row.status === 'string' ? row.status.trim().toLowerCase() : '';
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(id) || !STATUSES.includes(status)) continue;
    out.set(id, status);
  }
  return out;
}

/* what changed since the baseline. Edits that are not a new id and not a status change never raise an event. */
function diffSeen(seen, current) {
  const before = seen instanceof Map ? seen : new Map(Object.entries(seen || {}));
  const added = [], statusChanged = [];
  for (const [id, status] of current) {
    if (!before.has(id)) added.push(id);
    else if (before.get(id) !== status) statusChanged.push({ id, from: before.get(id), to: status });
  }
  const removed = [...before.keys()].filter(id => !current.has(id));
  return { added, statusChanged, removed };
}

/* one push per run, generic: a status change outranks a new review, because it is the time-sensitive half. */
function payloadFor(events, day, counts) {
  const status = events.statusChanged.length > 0;
  const text = status ? TEXT.status : TEXT.new;
  return {
    kind: 'gap',
    title: text.title,
    body: text.body,
    key: 'gap|' + day + '|' + (status ? 'status' : 'new'),
    at: new Date().toISOString(),
    counts
  };
}

/* the whole decision, so it can be tested without a network or a clock. */
function decide({ seeded, events, night, sentToday }) {
  const any = events.added.length > 0 || events.statusChanged.length > 0;
  if (!seeded) return { action: 'seed' };
  if (!any) return { action: 'none' };
  if (sentToday) return { action: 'fold' };   // one push a day: today's rest waits for tomorrow
  if (night) return { action: 'hold' };
  return { action: 'send' };
}

/* the merged event set: what tonight held plus what happened since. */
function mergeEvents(a, b) {
  return {
    added: [...new Set([...(a.added || []), ...(b.added || [])])],
    statusChanged: [...(a.statusChanged || []), ...(b.statusChanged || [])]
  };
}

// ---------------------------------------------------------------- files
function readJSON(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } }
function writeSeen(current, now) {
  const reviews = {};
  for (const id of [...current.keys()].sort()) reviews[id] = current.get(id);
  const body = JSON.stringify({ version: 1, updated: now.toISOString(), reviews }, null, 1) + '\n';
  fs.writeFileSync(SEEN_FILE, body);
}
function loadState() {
  const s = readJSON(STATE_FILE);
  if (!s || typeof s !== 'object') return { day: '', held: null };
  return { day: typeof s.day === 'string' ? s.day : '', held: s.held && typeof s.held === 'object' ? s.held : null };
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
      const fatal = r.status === 401 || r.status === 404;
      console.log('push-gap: attempt ' + i + ' HTTP ' + r.status + ' ' + t.replace(/\s+/g, ' ').slice(0, 120));
      if (fatal) throw Object.assign(new Error('Worker rejected the Gap push: ' + r.status), { fatal: true });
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
  const il = pushScore.ilParts(now);
  const night = pushScore.isNightIL(il.minutes);

  const raw = await fetch(INDEX_URL, { cache: 'no-store', signal: AbortSignal.timeout(20000) }).then(r => { if (!r.ok) throw new Error('index.json HTTP ' + r.status); return r.json(); });
  const current = readIndex(raw);
  if (!current.size) { warn('index.json has no usable review; nothing decided'); return; }

  const seeded = fs.existsSync(SEEN_FILE);
  const seenRaw = seeded ? readJSON(SEEN_FILE) : null;
  const baseline = seenRaw && seenRaw.reviews ? seenRaw.reviews : {};
  const events = diffSeen(baseline, current);
  const state = loadState();
  const sentToday = state.day === il.day;
  const held = state.held || { added: [], statusChanged: [] };
  const merged = mergeEvents(held, events);
  const decision = decide({ seeded: seeded && !!seenRaw, events: merged, night, sentToday });

  const counts = { new: merged.added.length, status: merged.statusChanged.length, reviews: current.size };
  console.log('push-gap: ' + il.day + ' ' + (night ? 'night' : 'day') + ' / seen ' + current.size + ' reviews / new ' + counts.new + ' / status ' + counts.status + ' / ' + decision.action);

  if (decision.action === 'seed') {
    if (dry) { console.log('push-gap: dry run, would seed ' + current.size + ' reviews and send nothing'); return; }
    writeSeen(current, now); console.log('push-gap: seeded ' + current.size + ' reviews, nothing sent'); return;
  }
  if (decision.action === 'none') {
    if (state.held) { state.held = null; if (!dry) saveState(state); }
    console.log('push-gap: nothing new'); return;
  }
  if (decision.action === 'fold') { console.log('push-gap: already pushed today, ' + counts.new + '/' + counts.status + ' folded into the next day'); return; }
  if (decision.action === 'hold') {
    if (dry) { console.log('push-gap: dry run, would hold until 07:00'); return; }
    state.held = merged; saveState(state);
    console.log('push-gap: night hold, ' + counts.new + ' new / ' + counts.status + ' status held for 07:00'); return;
  }

  const body = payloadFor(merged, il.day, counts);
  const bad = payloadProblem(body);
  if (bad) { warn('refusing to send: the payload does not match the Worker contract (' + bad + ')'); process.exitCode = 1; return; }
  const leaked = leakCheck(body, raw);   // log only: the fixed-text gate above is what decides
  if (leaked.length) console.log('push-gap: note - the payload mentions index identifiers (' + leaked.join(', ') + '); the fixed-text check already passed, so this is informational');
  if (dry) { console.log('push-gap: dry run, would send ' + JSON.stringify(body)); return; }
  let key = process.env.PUSH_NEWS_KEY || '';
  if (!key && process.env.PUSH_NEWS_KEY_FILE) { try { key = fs.readFileSync(process.env.PUSH_NEWS_KEY_FILE, 'utf8').trim(); } catch (e) {} }
  if (!key) throw new Error('PUSH_NEWS_KEY is missing; the Worker would reject the push');
  const ack = await post(body, key);
  // A reply of pending:true means the Worker stopped at its free-plan send ceiling (40 outgoing requests per
  // invocation) before every opted-in device had the push. That is NOT a delivery: leave the seen-state where it
  // is and do not mark today as pushed, so the next run recomputes the same events and retries. A proper
  // continuation (a second call from the same run, or a queue that drains across invocations) is needed before
  // public launch; at today's device count the ceiling is far away.
  let reply = {}; try { reply = JSON.parse(ack); } catch (e) {}
  if (reply && reply.pending === true) {
    warn('partial delivery: ' + (reply.sent || 0) + ' sent of ' + (reply.devices || 0) + ' opted-in device(s), more remain; seen-state NOT advanced, the next run retries');
    process.exitCode = 1;
    return;
  }
  writeSeen(current, now);
  state.day = il.day; state.held = null; saveState(state);
  console.log('push-gap: ok ' + ack.slice(0, 200));
}

/* last line of defence: no ticker, name or id from the index may appear as a word in the payload.
   Whole words only: a two-letter ticker like IT must not match the "it" inside "title", while a real
   mention ("... UBER", "uber technologies") is still caught. */
function leakCheck(body, raw) {
  const hay = JSON.stringify(body).toLowerCase();
  const hits = new Set();
  const word = s => new RegExp('(^|[^a-z0-9])' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^a-z0-9]|$)');
  for (const row of Array.isArray(raw) ? raw : []) {
    for (const v of [row && row.ticker, row && row.name, row && row.id]) {
      const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
      if (s.length >= 2 && word(s).test(hay)) hits.add(s);
    }
  }
  return [...hits];
}

module.exports = { readIndex, diffSeen, payloadFor, payloadProblem, decide, mergeEvents, leakCheck, TEXT, STATUSES };

if (require.main === module) main().catch(e => { warn(e.message); process.exitCode = 1; });
