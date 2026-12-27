#!/usr/bin/env python3
"""Tests for automation/pipeline_hooks.py (the wiring seam).

Run: python3 tests/pipeline-hooks-test.py
No network, no real sleeping: the archive and the holdings come from an injected fetch.
"""

import hashlib
import io
import json
import os
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "automation"))

import fetch_retry  # noqa: E402
import index_membership as im  # noqa: E402
import pipeline_hooks  # noqa: E402


def sha(data):
    return hashlib.sha256(data).hexdigest()


def item(n):
    return {"מזהה": "n-%d" % n, "כותרת": "c %d" % n, "הועלה": "2026-12-2%d 10:00" % (n % 9)}


def archive():
    body = json.dumps({"version": 1, "page": 1, "count": 2, "items": [item(2), item(1)]},
                      ensure_ascii=False).encode("utf-8")
    manifest = {"version": 1, "archive_sha256": "v1", "page_size": 300, "total": 2,
                "pages": [{"id": "p00001", "file": "news-archive/p00001.json", "count": 2,
                           "sha256": sha(body)}]}
    return json.dumps(manifest).encode("utf-8"), {"news-archive/p00001.json": body}


def xlsx(rows):
    shared, index = [], {}

    def sref(text):
        if text not in index:
            index[text] = len(shared)
            shared.append(text)
        return index[text]

    body = "".join('<row r="%d">%s</row>' % (r, "".join(
        '<c r="%s%d" t="s"><v>%d</v></c>' % (chr(65 + c), r, sref(str(value)))
        for c, value in enumerate(row))) for r, row in enumerate(rows, 1))
    sheet = ('<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/'
             'spreadsheetml/2006/main"><sheetData>%s</sheetData></worksheet>' % body)
    strings = ('<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/'
               'spreadsheetml/2006/main">%s</sst>'
               % "".join("<si><t>%s</t></si>" % text for text in shared))
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as book:
        book.writestr("xl/sharedStrings.xml", strings)
        book.writestr("xl/worksheets/sheet1.xml", sheet)
    return buffer.getvalue()


def spy(listed):
    rows = [["Holdings:", "As of 23-Dec-2026"], ["Name", "Ticker"]]
    rows += [["Company %s" % symbol, symbol] for symbol in listed]
    return xlsx(rows)


def tickers(count, prefix="T", anchors=("AAPL", "MSFT", "NVDA")):
    out = list(anchors)
    while len(out) < count:
        out.append("%s%03d" % (prefix, len(out)))
    return out[:count]


class FakeFetch:
    def __init__(self, payloads):
        self.payloads = payloads
        self.urls = []

    def __call__(self, url, headers=None, **kwargs):
        self.urls.append(url)
        for suffix, body in self.payloads.items():
            if url.endswith(suffix):
                return body
        raise OSError("connection reset")


class HooksTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.manifest, pages = archive()
        payloads = {"news-archive/index.json": self.manifest}
        payloads.update({name: body for name, body in pages.items()})
        payloads[im.SPY_XLSX] = spy(tickers(502) + ["BRK.B"])
        payloads[im.QQQ_CSV] = ("Holdings\nHolding Ticker\n" + "\n".join(tickers(101, "Q")) + "\n").encode()
        self.fetch = FakeFetch(payloads)
        self.hooks = pipeline_hooks.PipelineHooks(
            cache_path=os.path.join(self.tmp, "membership.json"), fetch=self.fetch,
            log=lambda *_: None, now=lambda: __import__("datetime").datetime(
                2026, 12, 27, 17, 30, tzinfo=__import__("zoneinfo").ZoneInfo("America/New_York")))

    def test_archive_opens_as_one_snapshot(self):
        snapshot = self.hooks.open_archive()
        self.assertEqual(snapshot.ids, ["n-2", "n-1"])
        self.assertEqual(snapshot.version.archive_sha256, "v1")

    def test_before_publish_returns_the_comparison_for_the_same_snapshot(self):
        snapshot = self.hooks.open_archive()
        same, result = self.hooks.before_publish(snapshot, lambda snap: snap.ids)
        self.assertIs(same, snapshot)
        self.assertEqual(result, ["n-2", "n-1"])

    def test_membership_gate(self):
        self.hooks.refresh_indexes()
        self.assertEqual(self.hooks.may_publish([]), (True, "no-symbols"))
        self.assertTrue(self.hooks.may_publish(["AAPL"])[0])
        self.assertTrue(self.hooks.may_publish(["BRK.B"])[0])
        eligible, reason = self.hooks.may_publish(["ZZZZ"])
        self.assertFalse(eligible)
        self.assertIn("outside-universe", reason)

    def test_membership_gate_is_open_when_a_list_is_missing(self):
        empty = pipeline_hooks.PipelineHooks(
            cache_path=os.path.join(self.tmp, "none.json"), fetch=FakeFetch({}),
            log=lambda *_: None)
        self.assertTrue(empty.may_publish(["ZZZZ"])[0])

    def test_scan_retries_only_the_failed_query(self):
        sleep = []
        hooks = pipeline_hooks.PipelineHooks(
            cache_path=os.path.join(self.tmp, "membership.json"), fetch=self.fetch,
            log=lambda *_: None, policy=fetch_retry.RetryPolicy())
        seen = []

        def run_one(query):
            seen.append(query)
            if query == "b":
                raise OSError(111, "Connection refused")
            return query.upper()

        result = fetch_retry.run_batch(["a", "b", "c"], run_one, policy=hooks.policy,
                                       sleep=sleep.append, rand=lambda: 0.5)
        self.assertEqual(result.ok, {"a": "A", "c": "C"})
        self.assertEqual(list(result.failed), ["b"])
        self.assertEqual(seen.count("a"), 1)
        self.assertEqual(seen.count("b"), 4)


if __name__ == "__main__":
    unittest.main(verbosity=2)
