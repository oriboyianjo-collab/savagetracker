#!/usr/bin/env python3
"""SEC access hold with escalation (earnings-live). State files live in the earnings-live Actions-cache directory.

Strikes are counted per Israel calendar day (reset at 00:00 Israel): strike 1 -> 1 hour, strike 2 and later the same day -> 6 hours,
never more. The hold file is JSON with an explicit until-time. A hold file written by the old rule (plain epoch seconds) is still
honoured as 24 hours from that epoch, so a hold that is already in force is never shortened or cleared by this code.

  sec_hold.py record --dir DIR --cause 403|429 [--url URL]   write the hold, print the log line
  sec_hold.py check  --dir DIR                               exit 0 = held (prints until), exit 1 = not held
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

IL = ZoneInfo('Asia/Jerusalem')
HOLD_FILE, STRIKE_FILE = 'sec-hold', 'sec-strikes.json'
LEGACY_SECONDS = 24 * 3600
FIRST_STRIKE_SECONDS, LATER_STRIKE_SECONDS = 3600, 6 * 3600


def _il(ts: float) -> datetime:
    return datetime.fromtimestamp(ts, tz=timezone.utc).astimezone(IL)


def hold_until(d: Path):
    """Epoch seconds the hold lasts until, or None when there is no (readable) hold."""
    f = Path(d) / HOLD_FILE
    try:
        raw = f.read_text().strip()
    except OSError:
        return None
    try:
        j = json.loads(raw)
        if isinstance(j, dict) and isinstance(j.get('until_epoch'), (int, float)):
            return float(j['until_epoch'])
    except ValueError:
        pass
    digits = ''.join(ch for ch in raw.splitlines()[0] if ch.isdigit()) if raw else ''
    return float(int(digits) + LEGACY_SECONDS) if digits else 0.0     # legacy plain-epoch file: 24 h from that time


def is_held(d: Path, now: float | None = None) -> bool:
    u = hold_until(d)
    return u is not None and (time.time() if now is None else now) < u


def record(d: Path, cause: str, url: str = '', now: float | None = None) -> str:
    d = Path(d); d.mkdir(parents=True, exist_ok=True)
    now = time.time() if now is None else now
    day = _il(now).date().isoformat()
    try:
        s = json.loads((d / STRIKE_FILE).read_text())
        n = int(s['n']) if s.get('day') == day else 0
    except (OSError, ValueError, KeyError, TypeError):
        n = 0
    n += 1
    secs = FIRST_STRIKE_SECONDS if n == 1 else LATER_STRIKE_SECONDS
    until = now + secs
    (d / STRIKE_FILE).write_text(json.dumps({'day': day, 'n': n}))
    (d / HOLD_FILE).write_text(json.dumps({'until_epoch': until, 'until_il': _il(until).isoformat(timespec='seconds'),
                                           'strike': n, 'day': day, 'cause': cause, 'url': url}))
    return 'sec-hold: strike %d today, holding until %s (%s), cause %s %s' % (
        n, _il(until).isoformat(timespec='seconds'), '1h' if secs == FIRST_STRIKE_SECONDS else '6h', cause, url or 'n/a')


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=('record', 'check'))
    ap.add_argument('--dir', required=True)
    ap.add_argument('--cause', default='403/429')
    ap.add_argument('--url', default='')
    a = ap.parse_args(argv)
    if a.cmd == 'record':
        print(record(Path(a.dir), a.cause, a.url), flush=True)
        return 0
    u = hold_until(Path(a.dir))
    if u is not None and time.time() < u:
        print('held until %s' % _il(u).isoformat(timespec='seconds'))
        return 0
    return 1


if __name__ == '__main__':
    sys.exit(main())
