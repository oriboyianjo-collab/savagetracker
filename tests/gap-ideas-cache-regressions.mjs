/* v510: The Gap content lives on this same origin (…/savagetracker-ideas/) but is written outside the app.
   The service worker must never serve it cache-first: that froze index.json and reviews/*.md at the first copy.
   Run: node tests/gap-ideas-cache-regressions.mjs */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const src = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://oriboyianjo-collab.github.io';
const IDEAS = ORIGIN + '/savagetracker-ideas/index.json';
const REVIEW = ORIGIN + '/savagetracker-ideas/reviews/2026-12-31-INTU.md';
const SHELL_FILE = ORIGIN + '/savagetracker/sc-charts.js';

function env({ online = true } = {}) {
  const handlers = {}, store = new Map(), calls = { fetch: [], match: [] };
  const response = body => ({ ok: true, body, clone: () => response(body) });
  const cache = {
    async put(req, res) { store.set(String(req.url || req), res); },
    async match(req) { return store.get(String(req.url || req)); },
    async keys() { return [...store.keys()].map(url => ({ url })); },
    async delete(req) { return store.delete(String(req.url || req)); },
    async add() { return null; }
  };
  const caches = {
    async open() { return cache; },
    async keys() { return ['portfolio-shell-v510', 'portfolio-logos-v1', 'savage-alerts-v1']; },
    async delete() { return true; },
    async match(req) { calls.match.push(String(req.url || req)); return store.get(String(req.url || req)); }
  };
  const self = {
    location: { origin: ORIGIN, scope: ORIGIN + '/savagetracker/' },
    registration: { showNotification() {}, scope: ORIGIN + '/savagetracker/' },
    clients: { claim() {}, matchAll: async () => [], openWindow: async () => {} },
    skipWaiting() {},
    addEventListener(type, fn) { handlers[type] = fn; }
  };
  const fetch = async (req, opts) => {
    const url = String(req && req.url || req);
    calls.fetch.push({ url, opts });
    if (!online) throw new Error('offline');
    return response('NETWORK ' + url);
  };
  const sandbox = {
    self, caches, fetch, console, URL, Promise, Object, Array, String, Math, JSON, Date, RegExp, Set, Map, isFinite,
    Request: class { constructor(url) { this.url = String(url); } },
    Response: class { constructor(body) { this.body = body; } async json() { return JSON.parse(this.body); } },
    crypto: { subtle: { async digest() { return new ArrayBuffer(32); } } },
    importScripts() { throw new Error('no importScripts in tests'); }
  };
  vm.runInNewContext(src, sandbox);
  const event = (url, extra = {}) => {
    const req = { method: 'GET', url, mode: 'cors', headers: { get: () => null }, ...extra };
    let promised;
    handlers.fetch({ request: req, respondWith(p) { promised = p; } });
    return promised;
  };
  return { handlers, store, calls, event, response };
}

// 1. a stale copy in the cache must not win: the ideas index always comes from the network
{
  const e = env();
  e.store.set(IDEAS, e.response('CACHED stale list'));
  const out = await e.event(IDEAS);
  assert.equal(out.body, 'NETWORK ' + IDEAS, 'index.json is served from the network even when a cached copy exists');
  assert.equal(e.calls.fetch.length, 1);
  assert.equal(e.calls.fetch[0].opts.cache, 'no-cache', 'the network read bypasses the HTTP cache');
  assert.deepEqual(e.calls.match, [], 'the cached copy is not consulted before the network');
  console.log('PASS index.json: network-first, a stale cached copy never wins');
}

// 2. a review body behaves the same way
{
  const e = env();
  e.store.set(REVIEW, e.response('CACHED old review text'));
  const out = await e.event(REVIEW);
  assert.equal(out.body, 'NETWORK ' + REVIEW);
  console.log('PASS reviews/<id>.md: network-first');
}

// 3. offline: the cached copy is the fallback, so a review already read stays readable
{
  const e = env({ online: false });
  e.store.set(IDEAS, e.response('CACHED last good'));
  const out = await e.event(IDEAS);
  assert.equal(out.body, 'CACHED last good', 'no network falls back to the cached copy');
  assert.equal(e.calls.fetch.length, 1);
  assert.equal(e.calls.match.length, 1);
  console.log('PASS offline: cached ideas copy is served as the fallback');
}

// 4. the rest of the shell is still cache-first (the fix must not slow the app down)
{
  const e = env();
  e.store.set(SHELL_FILE, e.response('CACHED shell file'));
  const out = await e.event(SHELL_FILE);
  assert.equal(out.body, 'CACHED shell file', 'a shell file is still served from the cache');
  assert.equal(e.calls.fetch.length, 0, 'a cached shell file is not re-fetched');
  console.log('PASS a normal shell file is still cache-first');
}

// 5. activate drops whatever the old cache-first rule left behind, in every cache
{
  const e = env();
  e.store.set(IDEAS, e.response('CACHED stale'));
  e.store.set(REVIEW, e.response('CACHED stale'));
  e.store.set(SHELL_FILE, e.response('CACHED shell file'));
  let waited;
  e.handlers.activate({ waitUntil(p) { waited = p; } });
  await waited;
  assert.equal(e.store.has(IDEAS), false, 'the stale index copy is deleted on activate');
  assert.equal(e.store.has(REVIEW), false, 'the stale review copy is deleted on activate');
  assert.equal(e.store.has(SHELL_FILE), true, 'the shell cache is left alone');
  console.log('PASS activate purges …/savagetracker-ideas/ copies and keeps the shell');
}

// 6. the rule is scoped: another origin's lookalike path is not intercepted
{
  const e = env();
  const out = e.event('https://example.com/savagetracker-ideas/index.json');
  assert.equal(out, undefined, 'a different origin is not handled by the worker at all');
  assert.equal(e.calls.fetch.length, 0);
  console.log('PASS another origin with the same path is untouched');
}

console.log('\nAll The Gap service-worker cache checks passed.');
