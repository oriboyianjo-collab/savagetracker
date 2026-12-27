#!/usr/bin/env python3
"""Tests for automation/index_membership.py (S&P 500 / Nasdaq-100 membership check).

Run: python3 tests/index-membership-test.py
No network: every fetch goes through an injected fetch and every cache lives in a temp file.
"""

import io
import json
import os
import sys
import tempfile
import unittest
import zipfile
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "automation"))

import index_membership as im  # noqa: E402

ET = ZoneInfo("America/New_York")
AFTER_CLOSE = datetime(2026, 12, 27, 17, 30, tzinfo=ET)


def tickers(count, prefix="T", anchors=("AAPL", "MSFT", "NVDA")):
    out = list(anchors)
    while len(out) < count:
        out.append("%s%03d" % (prefix, len(out)))
    return out[:count]


def make_xlsx(rows):
    """A minimal .xlsx workbook holding one string-only sheet."""
    shared, index = [], {}

    def sref(text):
        if text not in index:
            index[text] = len(shared)
            shared.append(text)
        return index[text]

    sheet_rows = []
    for r, row in enumerate(rows, 1):
        cells = "".join('<c r="%s%d" t="s"><v>%d</v></c>' % (chr(65 + c), r, sref(str(value)))
                        for c, value in enumerate(row))
        sheet_rows.append('<row r="%d">%s</row>' % (r, cells))
    sheet = ('<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/'
             'spreadsheetml/2006/main"><sheetData>%s</sheetData></worksheet>' % "".join(sheet_rows))
    strings = ('<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/'
               'spreadsheetml/2006/main" count="%d" uniqueCount="%d">%s</sst>'
               % (len(shared), len(shared),
                  "".join("<si><t>%s</t></si>" % text.replace("&", "&amp;") for text in shared)))
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as book:
        book.writestr("xl/sharedStrings.xml", strings)
        book.writestr("xl/worksheets/sheet1.xml", sheet)
    return buffer.getvalue()


def spy_file(listed, as_of="23-Dec-2026"):
    rows = [["Fund Name:", "State Street SPDR S&P 500 ETF Trust"],
            ["Ticker Symbol:", "SPY"],
            ["Holdings:", "As of %s" % as_of],
            ["Name", "Ticker", "Identifier", "Weight"]]
    rows += [["COMPANY %s" % symbol, symbol, "000000000", "0.1"] for symbol in listed]
    rows += [["US DOLLAR", "-", "", "0.05"]]
    return make_xlsx(rows)


def qqq_file(listed):
    lines = ["Invesco QQQ Trust", "Holdings", "As of Dec 26, 2026", "",
             "Holding Name,Holding Ticker,Weight,Sector"]
    lines += ["Company %s,%s,0.1,Technology" % (symbol, symbol) for symbol in listed]
    return ("\n".join(lines) + "\n").encode("utf-8")


def wiki_file(listed, header="Ticker", revision="21 December 2026"):
    rows = "".join("<tr><td>%s</td><td>Company %s</td></tr>" % (symbol, symbol) for symbol in listed)
    footer = ("<div>This page was last edited on %s.</div>" % revision) if revision else ""
    return ("<html><body><table><tr><th>%s</th><th>Company</th></tr>%s</table>%s</body></html>"
            % (header, rows, footer)).encode("utf-8")


class FakeFetch:
    def __init__(self, payloads=None, fail=None):
        self.payloads = payloads or {}
        self.fail = fail or {}
        self.calls = []

    def __call__(self, url, headers=None, **kwargs):
        self.calls.append((url, headers or {}))
        if url in self.fail:
            raise self.fail[url]
        if url not in self.payloads:
            raise OSError("connection reset")
        return self.payloads[url]

    @property
    def urls(self):
        return [url for url, _ in self.calls]

    def headers_for(self, url):
        for called, headers in self.calls:
            if called == url:
                return headers
        return {}


def membership(sp500=None, ndx=None, now=AFTER_CLOSE, cache=None, fail=None):
    payloads = {}
    if sp500 is not None:
        payloads[im.SPY_XLSX] = sp500
    if ndx is not None:
        payloads[im.QQQ_CSV] = ndx
    fetch = FakeFetch(payloads, fail)
    logs = []
    instance = im.IndexMembership(cache_path=cache, fetch=fetch, now=lambda: now,
                                  log=logs.append, sleep=lambda s: None)
    return instance, logs, fetch


class NormalisationTests(unittest.TestCase):
    def test_same_company_different_spelling_matches(self):
        self.assertEqual(im.normalize(" brk.b "), "BRK-B")
        self.assertTrue(im.is_member("BRK.B", {"BRK-B"}))
        self.assertTrue(im.is_member("BRK-B", {"BRK.B"}))

    def test_alias_table_covers_the_listed_dual_classes(self):
        for left, right in im.CLASS_ALIASES:
            self.assertTrue(im.is_member(left, {right}), (left, right))
            self.assertTrue(im.is_member(right, {left}), (right, left))

    def test_nothing_is_stripped_beyond_the_alias_table(self):
        self.assertFalse(im.is_member("MSFTX", {"MSFT"}))
        self.assertFalse(im.is_member("AAPLX", {"AAPL"}))
        self.assertFalse(im.is_member("AEP", {"AE"}))
        self.assertFalse(im.is_member("AEP", {"AAPL", "MSFT"}))
        self.assertFalse(im.is_member("XYZ", {"AAPL", "MSFT"}))


class ParserTests(unittest.TestCase):
    def test_spy_holdings_xlsx(self):
        parsed = im.parse_spy_holdings(spy_file(tickers(503)))
        self.assertEqual(len(parsed), 503)
        self.assertIn("AAPL", parsed)
        self.assertNotIn("-", parsed)          # the cash row is not a ticker

    def test_qqq_holdings_csv_with_preamble(self):
        parsed = im.parse_holdings_csv(qqq_file(tickers(101, prefix="Q")))
        self.assertEqual(len(parsed), 101)
        self.assertIn("AAPL", parsed)

    def test_wikipedia_constituent_table(self):
        parsed = im.parse_wikipedia_table(wiki_file(tickers(101, prefix="W")))
        self.assertEqual(len(parsed), 101)

    def test_wikipedia_revision_date(self):
        self.assertEqual(im.wikipedia_revision_date(wiki_file(tickers(101))), "2026-12-21")
        self.assertEqual(im.wikipedia_revision_date(wiki_file(tickers(101), revision=None)), "unknown")


class RefreshTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.cache = os.path.join(self.tmp, "membership.json")

    def test_full_lists_are_cached_with_their_sources(self):
        instance, logs, _ = membership(spy_file(tickers(503)), qqq_file(tickers(101, prefix="Q")),
                                       cache=self.cache)
        instance.ensure_fresh()
        self.assertEqual(len(instance.members(im.SP500)), 503)
        self.assertEqual(len(instance.members(im.NDX)), 101)
        self.assertEqual(instance.as_of(im.SP500), "2026-12-23")      # the file's own date
        self.assertEqual(instance.as_of(im.NDX), "unknown")           # the CSV states no parseable date
        with open(self.cache, encoding="utf-8") as handle:
            saved = json.load(handle)
        self.assertEqual(saved["source"][im.SP500], "spy_xlsx")
        self.assertEqual(saved["source"][im.NDX], "qqq_csv")
        self.assertFalse([line for line in logs if line.startswith("warning")])

    def test_truncated_file_keeps_yesterdays_list(self):
        membership(spy_file(tickers(503)), qqq_file(tickers(101, prefix="Q")),
                   cache=self.cache)[0].ensure_fresh()
        before = im.IndexMembership(cache_path=self.cache).members(im.SP500)
        truncated, logs, _ = membership(spy_file(tickers(120)), qqq_file(tickers(101, prefix="Q")),
                                        now=AFTER_CLOSE + timedelta(days=1), cache=self.cache)
        truncated.ensure_fresh()
        self.assertEqual(truncated.members(im.SP500), before)
        self.assertTrue(any("outside the sane range" in line for line in logs))

    def test_unreachable_source_keeps_the_list_and_does_not_hammer(self):
        membership(spy_file(tickers(503)), qqq_file(tickers(101, prefix="Q")),
                   cache=self.cache)[0].ensure_fresh()
        next_day = AFTER_CLOSE + timedelta(days=1)
        failing, logs, _ = membership(None, None, now=next_day, cache=self.cache,
                                      fail={im.SPY_XLSX: OSError("connection reset"),
                                            im.QQQ_CSV: OSError("connection reset")})
        failing.ensure_fresh()
        self.assertEqual(len(failing.members(im.SP500)), 503)
        self.assertTrue(any("keeping the cached list" in line for line in logs))
        with open(self.cache, encoding="utf-8") as handle:
            saved = json.load(handle)
        self.assertIn(im.SP500, saved["last_attempt_at"])
        self.assertIn(im.NDX, saved["last_attempt_at"])
        self.assertFalse(failing._due(failing._cache, im.SP500, next_day + timedelta(minutes=5)))
        self.assertTrue(failing._due(failing._cache, im.SP500, next_day + timedelta(minutes=31)))

    def test_one_index_refreshing_does_not_mark_the_other_done(self):
        instance, logs, fetch = membership(spy_file(tickers(503)), None, cache=self.cache,
                                           fail={im.QQQ_CSV: OSError("connection reset")})
        instance.ensure_fresh()
        self.assertEqual(len(instance.members(im.SP500)), 503)        # the S&P 500 refreshed
        self.assertEqual(instance.members(im.NDX), set())             # the Nasdaq-100 did not
        with open(self.cache, encoding="utf-8") as handle:
            saved = json.load(handle)
        self.assertIn(im.SP500, saved["refreshed_at"])
        self.assertNotIn(im.NDX, saved["refreshed_at"])
        self.assertIn(im.NDX, saved["last_attempt_at"])               # persisted across processes

        # Ten minutes later the failed index is still in its backoff.
        quiet, _, fetch_quiet = membership(spy_file(tickers(503)), qqq_file(tickers(101, prefix="Q")),
                                           now=AFTER_CLOSE + timedelta(minutes=10), cache=self.cache)
        quiet.ensure_fresh()
        self.assertEqual(fetch_quiet.urls, [])

        # After the 30 minutes it is retried, and only that index is fetched.
        retry, _, fetch_retry = membership(spy_file(tickers(503)), qqq_file(tickers(101, prefix="Q")),
                                           now=AFTER_CLOSE + timedelta(minutes=31), cache=self.cache)
        retry.ensure_fresh()
        self.assertEqual(fetch_retry.urls, [im.QQQ_CSV])
        self.assertEqual(len(retry.members(im.NDX)), 101)

    def test_falls_back_to_the_free_public_list_and_records_it(self):
        fetch = FakeFetch(fail={im.SPY_XLSX: OSError("403"), im.QQQ_CSV: OSError("406")})
        fetch.payloads[im.WIKI_SP500] = wiki_file(tickers(503), header="Symbol")
        fetch.payloads[im.WIKI_NDX] = wiki_file(tickers(101, prefix="W"))
        instance = im.IndexMembership(cache_path=self.cache, fetch=fetch, now=lambda: AFTER_CLOSE,
                                      log=lambda m: None, sleep=lambda s: None)
        instance.ensure_fresh()
        self.assertEqual(len(instance.members(im.SP500)), 503)
        self.assertEqual(instance._cache["source"][im.NDX], "wikipedia")
        self.assertEqual(instance.as_of(im.NDX), "2026-12-21")        # the page revision, not today

    def test_holdings_files_are_fetched_with_browser_like_headers(self):
        instance, _, fetch = membership(spy_file(tickers(503)), qqq_file(tickers(101, prefix="Q")),
                                        cache=self.cache)
        instance.ensure_fresh()
        for url in (im.SPY_XLSX, im.QQQ_CSV):
            headers = fetch.headers_for(url)
            self.assertIn("Mozilla/5.0", headers.get("User-Agent", ""), url)
            self.assertIn("Accept", headers, url)

    def test_refresh_happens_once_a_day_and_only_after_the_close(self):
        # No cache yet: the first run fills it at any hour, otherwise the check stays inactive.
        first, _, fetch = membership(spy_file(tickers(503)), qqq_file(tickers(101, prefix="Q")),
                                     now=datetime(2026, 12, 27, 9, 0, tzinfo=ET), cache=self.cache)
        first.ensure_fresh()
        self.assertEqual(len(first.members(im.SP500)), 503)
        self.assertEqual(len(fetch.urls), 2)

        # Later the same day, and the next morning: nothing is fetched again.
        for moment in (datetime(2026, 12, 27, 12, 0, tzinfo=ET), datetime(2026, 12, 28, 9, 0, tzinfo=ET)):
            quiet, _, quiet_fetch = membership(spy_file(tickers(503)),
                                               qqq_file(tickers(101, prefix="Q")),
                                               now=moment, cache=self.cache)
            quiet.ensure_fresh()
            self.assertEqual(quiet_fetch.urls, [])

        # After the next US close it refreshes once, then stays quiet until forced.
        evening, _, evening_fetch = membership(spy_file(tickers(503)),
                                               qqq_file(tickers(101, prefix="Q")),
                                               now=datetime(2026, 12, 28, 17, 30, tzinfo=ET),
                                               cache=self.cache)
        evening.ensure_fresh()
        self.assertEqual(len(evening_fetch.urls), 2)
        evening.ensure_fresh()
        self.assertEqual(len(evening_fetch.urls), 2)
        evening.ensure_fresh(force=True)
        self.assertEqual(len(evening_fetch.urls), 4)


class CheckTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.cache = os.path.join(self.tmp, "membership.json")

    def test_member_and_non_member(self):
        listed = tickers(502) + ["BRK.B"]
        instance, _, _ = membership(spy_file(listed), qqq_file(tickers(101, prefix="Q")),
                                    cache=self.cache)
        instance.ensure_fresh()
        self.assertEqual(instance.check("AAPL")[2], "member:sp500,ndx")
        self.assertEqual(instance.check("BRK.B")[2], "member:sp500")
        self.assertFalse(instance.publishable("ZZZZ"))

    def test_one_missing_index_makes_the_answer_unknown_not_a_rejection(self):
        instance, logs, _ = membership(spy_file(tickers(503)), None, cache=self.cache,
                                       fail={im.QQQ_CSV: OSError("406")})
        instance.ensure_fresh()
        self.assertEqual(instance.check("AAPL")[2], "member:sp500")
        eligible, indexes, reason = instance.check("ZZZZ")
        self.assertTrue(eligible)                       # a Nasdaq-100 name must not be rejected
        self.assertEqual(reason, "unknown-index:ndx")
        self.assertTrue(any("unknown rather than out of universe" in line for line in logs))

    def test_check_is_fail_open_without_any_list(self):
        instance = im.IndexMembership(cache_path=os.path.join(self.tmp, "none.json"))
        eligible, indexes, reason = instance.check("AAPL")
        self.assertTrue(eligible)
        self.assertEqual(reason, "no-constituent-list")

    def test_removed_company_stops_qualifying_and_added_company_starts(self):
        listed = tickers(503)
        membership(spy_file(listed), qqq_file(tickers(101, prefix="Q")), cache=self.cache)[0].ensure_fresh()
        self.assertTrue(im.IndexMembership(cache_path=self.cache).publishable("T010"))

        next_list = [symbol for symbol in listed if symbol != "T010"] + ["NEWCO"]
        instance, logs, _ = membership(spy_file(next_list, as_of="24-Dec-2026"),
                                       qqq_file(tickers(101, prefix="Q")),
                                       now=AFTER_CLOSE + timedelta(days=1), cache=self.cache)
        instance.ensure_fresh()
        self.assertFalse(instance.publishable("T010"))
        self.assertTrue(instance.publishable("NEWCO"))
        self.assertTrue(any("removed" in line for line in logs))
        self.assertTrue(any("added" in line for line in logs))


if __name__ == "__main__":
    unittest.main(verbosity=2)
