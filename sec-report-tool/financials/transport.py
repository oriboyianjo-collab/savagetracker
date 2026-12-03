"""Fair-access HTTP for official SEC endpoints only.

User-Agent: SavageTracker Savtra12@gmail.com
At most 2 requests per second.
On HTTP 403 or 429: stop immediately, no retry and no circumvention.
On HTTP 404: return None (caller skips that company).
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request

SEC_USER_AGENT = 'SavageTracker Savtra12@gmail.com'
MIN_INTERVAL_SEC = 0.5
ALLOWED_HOSTS = frozenset({'data.sec.gov', 'www.sec.gov'})
_MAX_BODY = 40 * 1024 * 1024


class AccessHeld(RuntimeError):
    """SEC access is blocked (403/429) or a previous hold is still in effect."""


class MissingFile(RuntimeError):
    """A daily-index 403 confirmed by a control request to be a missing file (not a block). Callers that treat
    RuntimeError as an empty day need no change; it is never an AccessHeld."""


_DAILY_IDX_RE = re.compile(r'/Archives/edgar/daily-index/\d{4}/QTR\d/form\.(\d{4})(\d{2})(\d{2})\.idx$')


class SecTransport:
    def __init__(self, user_agent=SEC_USER_AGENT, min_interval=MIN_INTERVAL_SEC):
        if not user_agent or '@' not in user_agent or 'SavageTracker' not in user_agent or 'Mozilla' in user_agent:
            raise ValueError('genuine declared SavageTracker contact identity required')
        self.user_agent = user_agent
        self.min_interval = max(float(min_interval), 0.5)
        self._next = 0.0
        self._stop_reason = None
        self.last_ok_index = None     # URL of the last daily index that answered 200 (control-request target; kept in the cache state)
        self.last_block = None        # (cause '403'|'429', url) of the block that stopped this transport

    @property
    def stopped(self):
        return self._stop_reason is not None

    def _check_url(self, url: str) -> None:
        from urllib.parse import urlparse
        u = urlparse(url)
        if u.scheme != 'https' or u.hostname not in ALLOWED_HOSTS or u.username or u.password:
            raise ValueError('only official https SEC endpoints are allowed')

    def get_json(self, url: str):
        body = self.get_bytes(url)
        if body is None:
            return None
        return json.loads(body.decode('utf-8'))

    def get_text(self, url: str):
        body = self.get_bytes(url)
        if body is None:
            return None
        return body.decode('utf-8', errors='replace')

    def get_bytes(self, url: str):
        if self._stop_reason:
            raise AccessHeld('SEC acquisition disabled: prior access hold unresolved; no request sent')
        self._check_url(url)
        wait = self._next - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        req = urllib.request.Request(
            url,
            headers={
                'User-Agent': self.user_agent,
                'Accept-Encoding': 'identity',
                'Accept': 'application/json, text/plain, */*',
            },
            method='GET',
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                status = getattr(resp, 'status', None) or resp.getcode()
                if status in (403, 429):
                    self._blocked(status, url)
                if status == 404:
                    self._next = time.monotonic() + self.min_interval
                    return None
                if status != 200:
                    self._next = time.monotonic() + self.min_interval
                    raise RuntimeError('unexpected HTTP %s from %s' % (status, url))
                body = resp.read(_MAX_BODY + 1)
                self._next = time.monotonic() + self.min_interval
                if len(body) > _MAX_BODY:
                    raise RuntimeError('response exceeded size budget')
                if _DAILY_IDX_RE.search(url):
                    self.last_ok_index = url
                return body
        except AccessHeld:
            raise
        except urllib.error.HTTPError as e:
            self._next = time.monotonic() + self.min_interval
            if e.code in (403, 429):
                self._blocked(e.code, url)
            if e.code == 404:
                return None
            raise
        except urllib.error.URLError as e:
            self._next = time.monotonic() + self.min_interval
            raise RuntimeError('network error: %s' % e.reason)

    def _control_status(self, url: str):
        """ONE control GET (>= 1 s after the last request) to a file known to exist. Returns the HTTP status, or None on a network error."""
        wait = max(self._next, time.monotonic() + max(self.min_interval, 1.0)) - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        req = urllib.request.Request(url, headers={'User-Agent': self.user_agent, 'Accept-Encoding': 'identity',
                                                   'Accept': 'application/json, text/plain, */*'}, method='GET')
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                resp.read(1024)
                return getattr(resp, 'status', None) or resp.getcode()
        except urllib.error.HTTPError as e:
            return e.code
        except urllib.error.URLError:
            return None
        finally:
            self._next = time.monotonic() + max(self.min_interval, 1.0)

    def _blocked(self, status: int, url: str):
        """403/429. A 429 is always a real block. A 403 on a daily-index file is confirmed with one control request to the
        last index that answered 200: control 200 = the file does not exist (EDGAR answers 403 for a missing index), no hold."""
        m = _DAILY_IDX_RE.search(url)
        if status == 403 and m and self.last_ok_index and self.last_ok_index != url:
            c = self._control_status(self.last_ok_index)
            if c == 200:
                print('sec: index not published %s-%s-%s (403 = missing file), skipping' % m.groups(), flush=True)
                raise MissingFile('index not published %s-%s-%s' % m.groups())
            if c is None:
                raise RuntimeError('control request failed after a 403 on %s; not treated as a block' % url)
            self._hold('HTTP %s from %s' % (status, url), cause=str(status), url=url, note='control request answered %s' % c)
        self._hold('HTTP %s from %s' % (status, url), cause=str(status), url=url)

    def _hold(self, reason: str, cause: str = '', url: str = '', note: str = ''):
        self._stop_reason = reason
        self.last_block = (cause or (re.search(r'HTTP (\d+)', reason) or [None, ''])[1], url)
        raise AccessHeld(reason + ((' (' + note + ')') if note else ''))
