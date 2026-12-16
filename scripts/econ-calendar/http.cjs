'use strict';

const UA = 'SavageTracker Savtra12@gmail.com';
const MIN_GAP_MS = 1000;

/** Never let an API key reach a log, report or error message. */
function redact(u) {
  return String(u || '').replace(/([?&](?:UserID|registrationkey|api_key|key)=)[^&#\s]*/gi, '$1***');
}

function createHttp() {
  let lastAt = 0;
  const blockedHosts = new Map(); // hostname -> { status, url, at }; a 403/429 blocks only that host, never the process
  const log = [];

  function hostOf(u) {
    try { return new URL(String(u)).hostname.toLowerCase(); } catch { return String(u || ''); }
  }

  // Per-host stop: with a URL, says whether THAT host is stopped; without one, returns
  // the first block (callers that only ask "did anything stop"). The stop rule is per host:
  // no more requests to the blocked host, no retry, no alternative route - other official hosts proceed.
  function isBlocked(url) {
    if (url == null) return blockedHosts.size ? blockedHosts.values().next().value : null;
    return blockedHosts.get(hostOf(url)) || null;
  }

  async function waitGap() {
    const wait = lastAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  async function get(url, opts = {}) {
    const prior = blockedHosts.get(hostOf(url));
    if (prior) {
      const err = new Error(`http blocked after ${prior.status} from ${prior.url}`);
      err.code = 'HTTP_BLOCKED';
      err.status = prior.status;
      throw err;
    }
    await waitGap();
    lastAt = Date.now();
    const headers = { 'User-Agent': UA, Accept: opts.accept || '*/*', ...(opts.headers || {}) };
    let res;
    try {
      res = await fetch(url, { method: opts.method || 'GET', headers, body: opts.body, redirect: opts.redirect || 'follow', signal: opts.signal });
    } catch (e) {
      throw new Error(`fetch failed for ${redact(url)}: ${redact(e.message)}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const rec = { url: redact(url), status: res.status, bytes: buf.length };
    log.push(rec);
    if (res.status === 403 || res.status === 429) {   // always stop this host on 403/429; allowStatuses only ever applies to other non-OK statuses
      blockedHosts.set(hostOf(url), { status: res.status, url: redact(url), at: new Date().toISOString() });
      const err = new Error(`Stopped after HTTP ${res.status} from ${redact(url)} (no retry/workaround)`);
      err.code = 'HTTP_STOP';
      err.status = res.status;
      err.url = redact(url);
      throw err;
    }
    if (!res.ok && !opts.allowStatuses?.includes(res.status)) {
      const err = new Error(`HTTP ${res.status} ${redact(url)}`);
      err.status = res.status;
      err.url = redact(url);
      err.body = buf.slice(0, 400).toString('utf8');
      throw err;
    }
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, buf, text: () => buf.toString('utf8'), contentType: ct, url: redact(res.url || url) };
  }

  async function getText(url, opts) {
    const r = await get(url, opts);
    return r.text();
  }

  return { UA, get, getText, isBlocked, log, waitGap };
}

module.exports = { UA, createHttp, redact };
