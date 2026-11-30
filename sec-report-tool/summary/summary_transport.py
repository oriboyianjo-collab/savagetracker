"""SEC transport for the report-summary generator.

Official sec.gov / data.sec.gov HTTPS only, declared User-Agent, at least 1.0 second between requests (never the
0.5 s of the financials default), no redirects, and a persistent hold: HTTP 403/429, any redirect, or a SEC
block/rate-limit page served with a 200 raises AccessHeld and every later request raises it too (no retry).
"""
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'financials'))
from transport import SecTransport, SEC_USER_AGENT, AccessHeld  # noqa: E402,F401
import transport as _base  # noqa: E402

MIN_INTERVAL_SEC = 1.0
BLOCK_MARKERS = (b'Request Rate Threshold Exceeded', b'Undeclared Automated Tool', b'Your Request Originates from an Undeclared')


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise AccessHeld('redirect (HTTP %s) from %s' % (code, req.full_url))


class SummaryTransport(SecTransport):
    def __init__(self, opener=None):
        super().__init__(user_agent=SEC_USER_AGENT, min_interval=MIN_INTERVAL_SEC)
        self.min_interval = max(self.min_interval, MIN_INTERVAL_SEC)
        self._open = opener or urllib.request.build_opener(_NoRedirect).open

    def get_bytes(self, url):
        if self._stop_reason:
            raise AccessHeld('SEC acquisition disabled: prior access hold unresolved; no request sent')
        self._check_url(url)
        wait = self._next - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        req = urllib.request.Request(url, headers={'User-Agent': self.user_agent, 'Accept-Encoding': 'identity',
                                                   'Accept': 'application/json, text/plain, */*'}, method='GET')
        try:
            resp = self._open(req, timeout=60)
            with resp:
                status = getattr(resp, 'status', None) or resp.getcode()
                if status in (403, 429) or 300 <= status < 400:
                    self._hold('HTTP %s from %s' % (status, url))
                if status == 404:
                    return None
                if status != 200:
                    raise RuntimeError('unexpected HTTP %s from %s' % (status, url))
                body = resp.read(_base._MAX_BODY + 1)
                if len(body) > _base._MAX_BODY:
                    raise RuntimeError('response exceeded size budget')
                if any(m in body[:20000] for m in BLOCK_MARKERS):
                    self._hold('SEC block page from %s' % url)
                return body
        except AccessHeld as e:
            self._stop_reason = self._stop_reason or str(e)
            raise
        except urllib.error.HTTPError as e:
            if e.code in (403, 429) or 300 <= e.code < 400:
                self._hold('HTTP %s from %s' % (e.code, url))
            if e.code == 404:
                return None
            raise RuntimeError('HTTP %s from %s' % (e.code, url))
        except urllib.error.URLError as e:
            raise RuntimeError('network error: %s' % e.reason)
        finally:
            self._next = time.monotonic() + self.min_interval
