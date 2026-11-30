#!/usr/bin/env python3
"""Generate report-summaries.json + report-summaries/YYYY-MM.json (app-facing structured facts).

Reads reports.json (never writes it), reuses report-links-all.json for CIKs and 10-Q/10-K pointers
and company-profiles/<SYM>.json for the description fallback. SEC access: official endpoints only,
User-Agent SavageTracker Savtra12@gmail.com, at most 1 request per second, stop on 403/429 with no
retry. Refuses to start inside the earnings-live window (node scripts/earnings-live-window.cjs).
Resume state: report-summaries-resume.json (no secrets).
"""
from __future__ import annotations

import argparse
import http.client
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / 'financials'))
import rs_classify as C  # noqa: E402
import rs_extract as X  # noqa: E402
from summary_transport import AccessHeld  # noqa: E402

ROOT = HERE.parents[1]
SUBS_URL = 'https://data.sec.gov/submissions/CIK{cik}.json'
TICKERS_URL = 'https://www.sec.gov/files/company_tickers_exchange.json'
FILING_IDX = 'https://www.sec.gov/Archives/edgar/data/{cik}/{accnd}/{acc}-index.htm'
RETRY_REASONS = ('no_earnings_filing', 'no_exhibit', 'no_submissions', 'empty_exhibit')
INC_BACK_DAYS = 4          # yesterday back 3 days, inclusive
INC_MAX_TRIES = 3
GATE_EVERY = 10            # events between live-window re-checks
GATE_AHEAD_MIN = 15
TRANSIENT_MAX = 20
RESUME = 'report-summaries-resume.json'
INDEX = 'report-summaries.json'
SHARDS = 'report-summaries'


def log(*a):
    print(*a, flush=True)


def atomic_write(path, obj):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(',', ':')) + '\n', encoding='utf-8')
    os.replace(tmp, path)


def _gate_inside(gate, when):
    """True when SEC traffic is not allowed at `when`. Exit 0 = inside, exit 1 with no stderr = outside; anything else
    (crash, other exit code, stderr output, timeout) fails closed as inside."""
    r = subprocess.run(['node', str(gate), when.strftime('%Y-%m-%dT%H:%M:%SZ')], capture_output=True, timeout=20)
    if r.returncode == 0:
        return True
    return not (r.returncode == 1 and not r.stderr.strip())


def in_live_window(root, ahead_min=0):
    """True when SEC traffic is not allowed now or within ahead_min minutes. Fails closed if the gate cannot run."""
    gate = Path(root) / 'scripts' / 'earnings-live-window.cjs'
    try:
        return any(_gate_inside(gate, datetime.now(timezone.utc) + timedelta(minutes=m)) for m in sorted({0, ahead_min}))
    except (OSError, subprocess.SubprocessError):
        return True


def load_events(root, since, until):
    rows = json.loads((Path(root) / 'reports.json').read_text(encoding='utf-8'))
    seen, out = set(), []
    for r in rows:
        sym, d = str(r.get('סימול') or '').strip().upper(), str(r.get('תאריך') or '')[:10]
        if not sym or not re.fullmatch(r'\d{4}-\d\d-\d\d', d) or not (since <= d <= until):
            continue
        k = '%s|%s' % (sym, d)
        if k not in seen:
            seen.add(k)
            out.append((sym, d))
    return sorted(out, key=lambda e: (e[1], e[0]))


def month_of(key):
    return key.split('|')[1][:7]


def resolve_cik(sym, links, tickers):
    ent = (links.get('symbols') or {}).get(sym)
    if ent and ent.get('cik'):
        return str(ent['cik']).zfill(10)
    t = tickers()
    return t.get(sym)


def make_tickers_loader(transport):
    cache = {}

    def load():
        if 'm' not in cache:
            m = {}
            data = transport.get_json(TICKERS_URL) or {}
            for row in data.get('data', []):
                if row and len(row) >= 3 and row[2]:
                    m.setdefault(str(row[2]).upper(), str(row[0]).zfill(10))
            cache['m'] = m
        return cache['m']
    return load


def candidate_filings(subs, event_date):
    """8-K Item 2.02 or 6-K filings within one calendar day of the event date."""
    rec = ((subs or {}).get('filings') or {}).get('recent') or {}
    ev = date.fromisoformat(event_date)
    out = []
    for i, form in enumerate(rec.get('form', [])):
        if form not in ('8-K', '6-K'):
            continue
        fd = rec['filingDate'][i]
        if abs((date.fromisoformat(fd) - ev).days) > 1:
            continue
        items = (rec.get('items') or [''] * (i + 1))[i] or ''
        if form == '8-K' and '2.02' not in items:
            continue
        out.append({'acc': rec['accessionNumber'][i], 'form': form, 'filed': fd})
    return sorted(out, key=lambda f: (abs((date.fromisoformat(f['filed']) - ev).days), f['acc']))


def exhibit_urls(transport, cik, acc):
    """EX-99.* html exhibits of a filing, in order (parsed from the filing index page)."""
    body = transport.get_text(FILING_IDX.format(cik=int(cik), accnd=acc.replace('-', ''), acc=acc))
    if not body:
        return []
    out = []
    for row in re.findall(r'<tr[^>]*>(.*?)</tr>', body, re.S):
        cells = re.findall(r'<td[^>]*>(.*?)</td>', row, re.S)
        if len(cells) < 4:
            continue
        typ = re.sub(r'<[^>]+>', '', cells[3]).strip().upper()
        href = re.search(r'href="([^"]+)"', cells[2])
        if typ.startswith('EX-99') and href and re.search(r'\.html?$', href.group(1), re.I):
            h = href.group(1)
            h = h[len('/ix?doc='):] if h.startswith('/ix?doc=') else h
            out.append((typ, 'https://www.sec.gov' + h if h.startswith('/') else h))
    return out


period_end = X.period_end


def periodic_url(root, links, sym, end, event_date):
    """A 10-Q/10-K for the same period already listed in report-links-all (never invented)."""
    ent = (links.get('symbols') or {}).get(sym)
    if not ent or not end or not ent.get('sha256'):
        return None
    f = Path(root) / 'report-links-all' / ('%s.%s.json' % (sym, ent['sha256']))
    try:
        led = (json.loads(f.read_text(encoding='utf-8')).get('symbols') or {}).get(sym, {}).get('ledger') or []
    except (OSError, ValueError):
        return None
    for e in led:
        if e.get('period_end') == end and e.get('filing_date', '') >= event_date and not re.search(r'ex-?99|a8-?k|8k', e.get('url', ''), re.I):
            return e
    return None


def sic_of(subs):
    try:
        return int(subs.get('sic'))
    except (TypeError, ValueError, AttributeError):
        return None


def profile_text(root, sym):
    try:
        d = json.loads((Path(root) / 'company-profiles' / ('%s.json' % sym)).read_text(encoding='utf-8'))
        return ' '.join(str(d.get(k) or '') for k in ('short_en', 'full_en'))
    except (OSError, ValueError):
        return ''


def process_event(transport, root, links, tickers, state, sym, d, subs_cache, allow_periodic=True):
    """Returns ('ok', item) or ('skip', reason). item only when verified facts exist."""
    cik = resolve_cik(sym, links, tickers)
    if not cik:
        return 'skip', 'no_cik'
    if sym not in subs_cache:
        subs_cache[sym] = transport.get_json(SUBS_URL.format(cik=cik))
    subs = subs_cache[sym]
    if not subs:
        return 'skip', 'no_submissions'
    state['sic'][sym] = sic_of(subs)
    cands = candidate_filings(subs, d)
    if not cands:
        return 'skip', 'no_earnings_filing'
    f = cands[0]
    ex = exhibit_urls(transport, cik, f['acc'])
    if not ex:
        return 'skip', 'no_exhibit'
    text, used = '', None
    for typ, url in ex[:2]:
        body = transport.get_text(url)
        t = X.html_to_text(body) if body else ''
        if re.search(r'quarter|year|results', t, re.I):
            text, used = t, typ
            break
    if not text:
        return 'skip', 'empty_exhibit'
    end = period_end(text)
    tpl, why = C.classify(state['sic'].get(sym), text, profile_text(root, sym))
    xlab = '%s %s' % (f['form'], used)
    blocks = X.valid_item(X.extract(tpl, text, xlab, {'year': end[:4] if end else None, 'end': end}))
    src = {f['form']: {'acc': f['acc'], 'ex': used, 'filed': f['filed']}}
    if allow_periodic and tpl == 'cloud_data_center':
        more, s10 = tenq_blocks(transport, root, links, sym, end, d)
        blocks += more
        src.update(s10)
    blocks = X.order_blocks(tpl, blocks)
    if not blocks:
        return 'skip', 'no_verified_facts'
    return 'ok', {'t': tpl, 'p': {'end': end} if end else {}, 's': src, 'b': blocks}


def tenq_blocks(transport, root, links, sym, end, d):
    """Contract facts from the 10-Q listed in report-links-all for this period (one SEC request), else nothing."""
    per = periodic_url(root, links, sym, end, d)
    if not per:
        return [], {}
    body = transport.get_text(per['url'])
    more = X.valid_item(X.contracts_from_10q(X.html_to_text(body), '10-Q')) if body else []
    acc = per['url'].split('/')[-2]
    src = {'10-Q': {'acc': '%s-%s-%s' % (acc[:10], acc[10:12], acc[12:]), 'filed': per.get('filing_date')}}
    return more, (src if more else {})


def load_shards(root):
    out = {}
    d = Path(root) / SHARDS
    if d.is_dir():
        for f in sorted(d.glob('????-??.json')):
            out[f.stem] = json.loads(f.read_text(encoding='utf-8')).get('items', {})
    return out


def write_outputs(root, items_by_month):
    index = {'v': 1, 'months': {}}
    for m, items in sorted(items_by_month.items()):
        if not items:
            continue
        u = hashlib.sha1(json.dumps(items, sort_keys=True, ensure_ascii=False).encode('utf-8')).hexdigest()[:12]
        atomic_write(Path(root) / SHARDS / ('%s.json' % m), {'v': 1, 'u': u, 'items': dict(sorted(items.items()))})
        index['months'][m] = {'n': len(items), 'u': u}
    atomic_write(Path(root) / INDEX, index)


def gate_decision(now_il, inside_window):
    """(go, budget_minutes) for the workflow. now_il is an aware datetime in Asia/Jerusalem.
    go=0 inside the live window, between 09:45 and 10:00 (quiet period), or when under 5 minutes remain before the next 09:45."""
    stop = now_il.replace(hour=9, minute=45, second=0, microsecond=0)
    if stop <= now_il:
        stop += timedelta(days=1)
    budget = int((stop - now_il).total_seconds() // 60)
    quiet = now_il.replace(hour=9, minute=45, second=0, microsecond=0) <= now_il < now_il.replace(hour=10, minute=0, second=0, microsecond=0)
    go = 0 if inside_window or quiet or budget < 5 else 1
    return go, min(90, budget)


class Ctx:
    """One chunk: shared budget, hold, gate and counters for the backfill, incremental and enrich passes."""

    def __init__(self, root, transport, state, budget_min, max_events, gate, today):
        self.root, self.transport, self.state, self.gate, self.today = Path(root), transport, state, gate, today
        self.links = json.loads((self.root / 'report-links-all.json').read_text(encoding='utf-8'))
        self.tickers = make_tickers_loader(transport)
        self.items = load_shards(self.root)
        self.subs_cache, self.t0, self.budget, self.max_events = {}, time.monotonic(), budget_min * 60, max_events
        self.n_ok = self.n_skip = self.n_req_events = self.transient = 0
        self.skips, self.templates, self.status = {}, {}, None

    def halt(self):
        """Reason to stop before the next event, or None. Re-checks the live-window gate (15 min lookahead) every 10 events."""
        if self.state.get('hold'):
            return 'access_held'
        if self.max_events is not None and self.n_ok + self.n_skip >= self.max_events:
            return 'budget'
        if time.monotonic() - self.t0 > self.budget:
            return 'budget'
        if self.transient > TRANSIENT_MAX:
            return 'transient'
        if self.n_req_events % GATE_EVERY == 0 and self.gate(self.root, GATE_AHEAD_MIN):
            return 'window'
        return None

    def call(self, fn, key=None):
        """Run one SEC-touching step. Returns (result, stop_status). AccessHeld stops everything (hold). Transient transport
        errors are counted and not recorded. Any other exception is a final per-event skip 'error:<Type>' and the chunk goes on."""
        self.n_req_events += 1
        try:
            return fn(), None
        except AccessHeld as e:
            self.state['hold'] = str(e)
            log('SEC access hold, stopping with no retry: %s' % e)
            return None, 'access_held'
        except (RuntimeError, OSError, http.client.HTTPException, json.JSONDecodeError, UnicodeDecodeError) as e:
            self.transient += 1
            log('transport error (not recorded): %s %s' % (type(e).__name__, key or ''))
            return None, None
        except Exception as e:    # noqa: BLE001 - one bad event must not end the chunk
            log('event error (final skip): %s %s' % (type(e).__name__, key or ''))
            return ('error', type(e).__name__), None

    def flush(self):
        write_outputs(self.root, self.items)
        atomic_write(self.root / RESUME, self.state)

    def record(self, key, res, val, count_skip=True):
        if res == 'ok':
            self.items.setdefault(month_of(key), {})[key] = val
            self.state['done'][key] = 'ok'
            self.n_ok += 1
            self.templates[val['t']] = self.templates.get(val['t'], 0) + 1
        else:
            self.state['done'][key] = 'skip:' + val
            self.n_skip += 1
            self.skips[val] = self.skips.get(val, 0) + 1


def _events_loop(ctx, events, accept):
    """Process events in order. Returns a stop status or None when the list is finished."""
    for sym, d in events:
        key = '%s|%s' % (sym, d)
        if not accept(key):
            continue
        stop = ctx.halt()
        if stop:
            return stop
        out, stop = ctx.call(lambda: process_event(ctx.transport, ctx.root, ctx.links, ctx.tickers, ctx.state, sym, d, ctx.subs_cache), key)
        if stop:
            return stop
        if out is None:
            continue
        if out[0] == 'error':
            out = ('skip', 'error:' + out[1])
        ctx.record(key, *out)
        if ctx.n_req_events % 25 == 0:
            ctx.flush()
    return None


def backfill_pass(ctx, symbol=None, local=None):
    """Works through the stored backfill window. `local` (one-symbol only) is a since/until filter that is never persisted;
    with no stored window it is the window itself."""
    bf = ctx.state.get('backfill') or {}
    since, until = bf.get('since'), bf.get('until')
    if local:
        since, until = (max(since, local[0]), min(until, local[1])) if since and until else local
    if not since or not until:
        return None
    events = load_events(ctx.root, since, until)
    if symbol:
        events = [e for e in events if e[0] == symbol.upper()]
    stop = _events_loop(ctx, events, lambda k: k not in ctx.state['done'])
    if stop is None and not symbol and not local:
        ctx.state['complete'] = all('%s|%s' % e in ctx.state['done'] for e in events)
    return stop


def incremental_pass(ctx):
    """Report events dated yesterday back 3 days that have no summary yet. Never touches the backfill state."""
    today = ctx.today
    lo, hi = (today - timedelta(days=INC_BACK_DAYS)).isoformat(), (today - timedelta(days=1)).isoformat()
    tried = ctx.state.setdefault('inc', {}).setdefault('tried', {})
    for k in [k for k, v in tried.items() if v.get('last', '') < (today - timedelta(days=30)).isoformat()]:
        del tried[k]

    def accept(k):
        if any(k in items for items in ctx.items.values()) or ctx.state['done'].get(k) == 'ok':
            return False
        prev = ctx.state['done'].get(k, '')
        if prev.startswith('skip:') and prev[5:] not in RETRY_REASONS:
            return False
        t = tried.get(k, {})
        return not (t.get('last') == today.isoformat() or t.get('n', 0) >= INC_MAX_TRIES)

    events = load_events(ctx.root, lo, hi)
    stop = None
    for sym, d in events:
        key = '%s|%s' % (sym, d)
        if not accept(key):
            continue
        stop = _events_loop(ctx, [(sym, d)], lambda k: True)
        if stop:
            break
        if ctx.state['done'].get(key) != 'ok':
            t = tried.setdefault(key, {'n': 0})
            t.update(n=t['n'] + 1, last=today.isoformat(), r=ctx.state['done'].get(key, ''))
    return stop


def enrich_pass(ctx):
    """Cloud names whose 10-Q has since appeared in report-links-all: add the 10-Q-only contract facts."""
    done = ctx.state.setdefault('enriched', {})
    for m, items in sorted(ctx.items.items()):
        for key, it in sorted(items.items()):
            if it.get('t') != 'cloud_data_center' or '10-Q' in it.get('s', {}) or key in done:
                continue
            sym, d = key.split('|')
            end = (it.get('p') or {}).get('end')
            if not periodic_url(ctx.root, ctx.links, sym, end, d):    # local ledger only, no SEC request
                continue
            stop = ctx.halt()
            if stop:
                return stop
            out, stop = ctx.call(lambda: tenq_blocks(ctx.transport, ctx.root, ctx.links, sym, end, d), key)
            if stop:
                return stop
            if out is None:
                continue
            if out[0] == 'error':
                done[key] = 'error:' + out[1]
                continue
            more, src = out
            if more:
                it['b'] = X.order_blocks('cloud_data_center', it['b'] + more)
                it['s'].update(src)
                ctx.n_ok += 1
            done[key] = (src.get('10-Q') or {}).get('acc', 'none')
    return None


def run(root, transport, since=None, until=None, symbol=None, budget_min=60, max_events=None, gate=in_live_window, today=None, mode='backfill'):
    """mode: backfill (since/until stored as the backfill window), nightly (backfill chunk, then incremental, then enrich),
    enrich, one-symbol (reads the stored backfill window). A hold set by any pass stops all passes and is never cleared here."""
    root = Path(root)
    today = today or datetime.now(timezone.utc).date()
    rp = root / RESUME
    state = json.loads(rp.read_text(encoding='utf-8')) if rp.exists() else {}
    state.setdefault('v', 2)
    for k in ('done', 'sic', 'enriched', 'inc'):
        state.setdefault(k, {})
    if state.get('hold'):
        log('persistent SEC hold is set (%s): no SEC requests. Clear it by hand after review.' % state['hold'])
        return {'status': 'access_held', 'ok': 0, 'skipped': 0, 'remaining': None}
    if gate(root, GATE_AHEAD_MIN):
        log('earnings-live window (or within %d minutes of it): no SEC requests this run' % GATE_AHEAD_MIN)
        return {'status': 'window', 'ok': 0, 'skipped': 0, 'remaining': None}
    if mode == 'backfill' and since and until:     # only a real backfill dispatch writes or resets the stored window
        if state.get('backfill') != {'since': since, 'until': until}:
            state['backfill'] = {'since': since, 'until': until}
            state['complete'] = False
    ctx = Ctx(root, transport, state, budget_min, max_events, gate, today)
    stop = None
    if mode in ('backfill', 'nightly', 'one-symbol') and not state.get('complete') or symbol:
        stop = backfill_pass(ctx, symbol, (since, until) if mode == 'one-symbol' and since and until else None)
    if not stop and mode in ('nightly',):
        stop = incremental_pass(ctx)
    if not stop and mode in ('nightly', 'enrich'):
        stop = enrich_pass(ctx)
    status = stop or 'complete'
    ctx.flush()
    state['updated'] = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    bf = state.get('backfill')
    left = sum(1 for e in load_events(root, bf['since'], bf['until']) if '%s|%s' % e not in state['done']) if bf else 0
    atomic_write(rp, state)
    log('coverage: written %d, skipped %d %s, by template %s, remaining %d, transport errors %d' % (
        ctx.n_ok, ctx.n_skip, json.dumps(ctx.skips, sort_keys=True), json.dumps(ctx.templates, sort_keys=True), left, ctx.transient))
    log('status %s' % status)
    return {'status': status, 'ok': ctx.n_ok, 'skipped': ctx.n_skip, 'remaining': left, 'skips': ctx.skips, 'templates': ctx.templates}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--mode', choices=['backfill', 'nightly', 'enrich', 'one-symbol'], default='nightly')
    ap.add_argument('--since', default='')
    ap.add_argument('--until', default='')
    ap.add_argument('--symbol', default='')
    ap.add_argument('--budget-min', type=float, default=60)
    ap.add_argument('--root', default=str(ROOT))
    ap.add_argument('--gate', action='store_true', help='print go=/budget= lines for the workflow and exit')
    a = ap.parse_args(argv)
    if a.gate:
        from zoneinfo import ZoneInfo
        inside = in_live_window(a.root, 0)
        go, budget = gate_decision(datetime.now(ZoneInfo('Asia/Jerusalem')), inside)
        print('go=%d\nbudget=%d' % (go, budget))
        return 0
    if a.mode == 'one-symbol' and not a.symbol:
        ap.error('--symbol is required for one-symbol')
    if a.mode == 'backfill' and not (a.since and a.until) and not (Path(a.root) / RESUME).exists():
        ap.error('--since and --until are required for the first backfill chunk')
    from summary_transport import SummaryTransport
    r = run(a.root, SummaryTransport(), a.since or None, a.until or None, a.symbol or None, a.budget_min, mode=a.mode)
    return 0 if r['status'] in ('complete', 'budget', 'window', 'access_held', 'transient') else 2


if __name__ == '__main__':
    sys.exit(main())
