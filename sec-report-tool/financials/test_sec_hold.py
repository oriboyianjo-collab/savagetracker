"""Tests for the SEC block rules (403 control request, escalating hold). Synthetic only; no network, no real SEC access."""
import io
import json
import sys
import tempfile
import unittest
import urllib.error
from datetime import date, datetime, timezone
from pathlib import Path
from unittest import mock

DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(DIR))
import sec_hold  # noqa: E402
import fast_layer  # noqa: E402
from transport import AccessHeld, MissingFile, SecTransport  # noqa: E402

OK = 'https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/form.20261201.idx'
MISSING = 'https://www.sec.gov/Archives/edgar/daily-index/2026/QTR4/form.20261202.idx'


class Resp:
    def __init__(self, status, body=b'x'):
        self.status, self._b = status, body
    def read(self, n=-1): return self._b
    def getcode(self): return self.status
    def __enter__(self): return self
    def __exit__(self, *a): return False


def scripted(codes):
    """urlopen stand-in: returns/raises per URL status list; records calls."""
    calls = []
    def fake(req, timeout=0):
        calls.append(req.full_url)
        c = codes[req.full_url].pop(0) if isinstance(codes[req.full_url], list) else codes[req.full_url]
        if c == 200:
            return Resp(200)
        raise urllib.error.HTTPError(req.full_url, c, 'x', {}, io.BytesIO(b''))
    return fake, calls


def transport():
    t = SecTransport(user_agent='SavageTracker test@example.com', min_interval=0.0)
    return t


class ControlRequest(unittest.TestCase):
    def run_case(self, codes, last_ok=OK):
        t = transport(); t.last_ok_index = last_ok
        fake, calls = scripted(codes)
        with mock.patch('urllib.request.urlopen', fake), mock.patch('time.sleep'):
            try:
                t.get_bytes(MISSING); exc = None
            except Exception as e:  # noqa: BLE001
                exc = e
        return t, exc, calls

    def test_403_control_200_no_hold(self):
        t, exc, calls = self.run_case({MISSING: [403], OK: [200]})
        self.assertIsInstance(exc, MissingFile); self.assertNotIsInstance(exc, AccessHeld)
        self.assertFalse(t.stopped); self.assertEqual(calls, [MISSING, OK])

    def test_403_control_403_is_block(self):
        t, exc, calls = self.run_case({MISSING: [403], OK: [403]})
        self.assertIsInstance(exc, AccessHeld); self.assertTrue(t.stopped)
        self.assertEqual(t.last_block, ('403', MISSING)); self.assertEqual(len(calls), 2)

    def test_403_control_429_is_block(self):
        t, exc, calls = self.run_case({MISSING: [403], OK: [429]})
        self.assertIsInstance(exc, AccessHeld); self.assertTrue(t.stopped)

    def test_429_always_block_no_control(self):
        t, exc, calls = self.run_case({MISSING: [429], OK: [200]})
        self.assertIsInstance(exc, AccessHeld); self.assertEqual(calls, [MISSING]); self.assertEqual(t.last_block[0], '429')

    def test_403_without_control_url_is_block(self):
        t, exc, calls = self.run_case({MISSING: [403]}, last_ok=None)
        self.assertIsInstance(exc, AccessHeld); self.assertEqual(calls, [MISSING])

    def test_403_on_non_index_url_is_block(self):
        u = 'https://data.sec.gov/submissions/CIK0000000001.json'
        t = transport(); t.last_ok_index = OK
        fake, calls = scripted({u: [403], OK: [200]})
        with mock.patch('urllib.request.urlopen', fake), mock.patch('time.sleep'):
            with self.assertRaises(AccessHeld):
                t.get_bytes(u)
        self.assertEqual(calls, [u])

    def test_200_index_remembered(self):
        t = transport(); fake, _ = scripted({OK: [200]})
        with mock.patch('urllib.request.urlopen', fake):
            t.get_bytes(OK)
        self.assertEqual(t.last_ok_index, OK)

    def test_control_waits_at_least_1s(self):
        t = transport(); t.last_ok_index = OK; fake, _ = scripted({MISSING: [403], OK: [200]})
        with mock.patch('urllib.request.urlopen', fake), mock.patch('time.sleep') as sl:
            with self.assertRaises(MissingFile):
                t.get_bytes(MISSING)
        self.assertTrue(any(c.args[0] >= 0.99 for c in sl.call_args_list))

    def test_daily_index_8k_missing_day_returns_empty_without_hold(self):
        t = transport(); t.last_ok_index = OK; fake, _ = scripted({'*': 0})
        calls = []
        def fake2(req, timeout=0):
            calls.append(req.full_url)
            if req.full_url == OK: return Resp(200)
            raise urllib.error.HTTPError(req.full_url, 403, 'x', {}, io.BytesIO(b''))
        with mock.patch('urllib.request.urlopen', fake2), mock.patch('time.sleep'):
            self.assertEqual(fast_layer.daily_index_8k(t, date(2026, 12, 2)), [])
        self.assertFalse(t.stopped)

    def test_daily_index_8k_skips_holiday_and_weekend(self):
        t = transport()
        with mock.patch('urllib.request.urlopen', side_effect=AssertionError('no request expected')):
            self.assertEqual(fast_layer.daily_index_8k(t, date(2026, 11, 26)), [])   # Thanksgiving
            self.assertEqual(fast_layer.daily_index_8k(t, date(2026, 12, 5)), [])    # Saturday
            self.assertEqual(fast_layer.daily_index_8k(t, date(2026, 12, 25)), [])   # Christmas

    def test_holidays_include_thanksgiving_2026(self):
        self.assertIn('2026-11-26', fast_layer.US_FULL_HOLIDAYS)


def ts(y, m, d, h, mi=0):
    from zoneinfo import ZoneInfo
    return datetime(y, m, d, h, mi, tzinfo=ZoneInfo('Asia/Jerusalem')).timestamp()


class Escalation(unittest.TestCase):
    def setUp(self):
        self.d = Path(tempfile.mkdtemp())

    def hold(self): return json.loads((self.d / 'sec-hold').read_text())

    def test_strike_1_is_1h_and_log_line(self):
        now = ts(2026, 12, 3, 8, 0)
        line = sec_hold.record(self.d, '403', 'http://u', now)
        self.assertEqual(line, 'sec-hold: strike 1 today, holding until 2026-12-03T09:00:00+02:00 (1h), cause 403 http://u')
        self.assertTrue(sec_hold.is_held(self.d, now + 3599)); self.assertFalse(sec_hold.is_held(self.d, now + 3601))

    def test_strike_2_and_3_are_6h_never_more(self):
        now = ts(2026, 12, 3, 8, 0)
        sec_hold.record(self.d, '403', 'u', now)
        l2 = sec_hold.record(self.d, '429', 'u', now + 4000)
        l3 = sec_hold.record(self.d, '429', 'u', now + 30000)
        self.assertIn('strike 2 today', l2); self.assertIn('(6h)', l2); self.assertIn('strike 3 today', l3); self.assertIn('(6h)', l3)
        self.assertEqual(self.hold()['until_epoch'], now + 30000 + 6 * 3600)

    def test_counter_resets_at_israel_midnight(self):
        sec_hold.record(self.d, '403', 'u', ts(2026, 12, 3, 23, 30))
        l = sec_hold.record(self.d, '403', 'u', ts(2026, 12, 4, 0, 5))
        self.assertIn('strike 1 today', l); self.assertIn('(1h)', l)

    def test_legacy_epoch_hold_still_honoured_24h(self):
        t0 = ts(2026, 12, 2, 10, 51) - 0
        (self.d / 'sec-hold').write_text('%d\n' % t0)
        self.assertTrue(sec_hold.is_held(self.d, t0 + 86399)); self.assertFalse(sec_hold.is_held(self.d, t0 + 86401))
        self.assertEqual(sec_hold.main(['check', '--dir', str(self.d)]) in (0, 1), True)

    def test_no_file_not_held(self):
        self.assertFalse(sec_hold.is_held(self.d))


if __name__ == '__main__':
    unittest.main()
