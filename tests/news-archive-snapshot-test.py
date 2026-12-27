#!/usr/bin/env python3
"""Tests for automation/news_archive_snapshot.py (paginated archive consistency).

Run: python3 tests/news-archive-snapshot-test.py
No network: every read goes through an injected fetch.
"""

import hashlib
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "automation"))

import news_archive_snapshot as nas  # noqa: E402

BASE = "https://site.test/"
SHA = "a" * 40


def sha(data):
    return hashlib.sha256(data).hexdigest()


def page_bytes(page_no, items):
    return json.dumps({"version": 1, "page": page_no, "count": len(items), "items": items},
                      ensure_ascii=False).encode("utf-8")


def item(n, uploaded=None):
    row = {"מזהה": "n-%d" % n, "כותרת": "כותרת %d" % n, "קישור": "https://example.test/%d" % n}
    row["הועלה"] = uploaded or ("2026-12-%02d 10:00" % ((n % 27) + 1))
    return row


def build_pages(items, size=3):
    """The deploy's shape: pages numbered from the oldest, newest page first in the manifest."""
    ascending = list(reversed(items))                 # oldest first
    pages = []
    for start in range(0, len(ascending), size):
        chunk = ascending[start:start + size]
        pages.append(list(reversed(chunk)))           # newest first inside a page
    pages.reverse()                                   # manifest lists the newest page first
    return pages


def archive(pages, archive_sha="v1"):
    """Manifest bytes plus page bytes for a list of item lists."""
    entries, bodies = [], {}
    for number, items in enumerate(pages, 1):
        body = page_bytes(number, items)
        name = "news-archive/p%05d.json" % number
        entries.append({"id": "p%05d" % number, "file": name, "count": len(items), "sha256": sha(body)})
        bodies[name] = body
    manifest = {"version": 1, "archive_sha256": archive_sha, "page_size": 300,
                "total": sum(len(p) for p in pages), "pages": entries}
    return json.dumps(manifest).encode("utf-8"), bodies


def frozen_archive(frozen_items, order=None):
    """The frozen archive as it lives in git: manifest with an order list plus pages."""
    entries, bodies = [], {}
    for number, items in enumerate(build_pages(frozen_items), 1):
        body = page_bytes(number, items)
        name = "news-archive-frozen/p%05d.json" % number
        entries.append({"id": "p%05d" % number, "file": name, "count": len(items), "sha256": sha(body),
                        "min_id": 1, "max_id": len(frozen_items)})
        bodies[name] = body
    entries.reverse()
    manifest = {"version": 1, "page_size": 300, "total": len(frozen_items), "max_id": len(frozen_items),
                "pages": entries, "order": order if order is not None else [row["מזהה"] for row in frozen_items]}
    return json.dumps(manifest).encode("utf-8"), bodies


class FakeSite:
    """Serves a manifest and pages, with hooks to simulate a rollover mid-read."""

    def __init__(self, manifest, bodies, manifest_reads_before_change=None, changed=None):
        self.manifest = manifest
        self.bodies = bodies
        self.manifest_reads_before_change = manifest_reads_before_change
        self.changed = changed
        self.manifest_reads = 0
        self.urls = []

    def __call__(self, url):
        self.urls.append(url)
        if url.endswith("index.json") or url.endswith("manifest.json"):
            self.manifest_reads += 1
            if (self.manifest_reads_before_change is not None and self.changed
                    and self.manifest_reads > self.manifest_reads_before_change):
                return self.changed[0]
            return self.manifest
        for name, body in self.bodies.items():
            if url.endswith(name):
                return body
        raise AssertionError("unexpected url %s" % url)


class FakeRepo(FakeSite):
    """Commit mode: raw URLs pinned to one SHA, serving frozen pages and news.json."""

    def __init__(self, frozen_manifest, frozen_bodies, news_items):
        super().__init__(frozen_manifest, dict(frozen_bodies))
        self.news = json.dumps(news_items, ensure_ascii=False).encode("utf-8")

    def __call__(self, url):
        if url.endswith("/news.json"):
            self.urls.append(url)
            return self.news
        return super().__call__(url)


def reader(fetch, **kwargs):
    return nas.ArchiveReader(mode="manifest", base_url=BASE, fetch=fetch,
                             log=lambda *_: None, **kwargs)


class ReadTests(unittest.TestCase):
    def test_reads_every_page_into_one_snapshot(self):
        manifest, bodies = archive([[item(1), item(2)], [item(3), item(4)]])
        snap = reader(FakeSite(manifest, bodies)).read()
        self.assertEqual(len(snap.items), 4)
        self.assertEqual(len(snap.pages), 2)
        self.assertEqual(snap.ids, ["n-1", "n-2", "n-3", "n-4"])
        self.assertEqual(snap.version.archive_sha256, "v1")

    def test_manifest_is_read_before_and_after_the_pages(self):
        manifest, bodies = archive([[item(1)]])
        site = FakeSite(manifest, bodies)
        reader(site).read()
        manifest_reads = [u for u in site.urls if u.endswith("index.json")]
        self.assertEqual(len(manifest_reads), 2)

    def test_version_change_mid_read_is_rejected_then_retried(self):
        old_manifest, old_bodies = archive([[item(1)]], archive_sha="v1")
        new_manifest, new_bodies = archive([[item(1), item(2)]], archive_sha="v2")
        # First read sees v1 at the start, v2 at the end; the retry sees v2 twice.
        site = FakeSite(old_manifest, dict(old_bodies, **new_bodies),
                        manifest_reads_before_change=1, changed=(new_manifest, None))
        snap = reader(site).read()
        self.assertEqual(snap.version.archive_sha256, "v2")
        self.assertEqual(len(snap.items), 2)

    def test_version_that_never_settles_raises(self):
        manifest, bodies = archive([[item(1)]])

        class AlwaysChanging(FakeSite):
            def __call__(self, url):
                if url.endswith("index.json"):
                    self.manifest_reads += 1
                    other, _ = archive([[item(1)]], archive_sha="v%d" % self.manifest_reads)
                    return other
                return super().__call__(url)

        with self.assertRaises(nas.SnapshotUnstable):
            reader(AlwaysChanging(manifest, bodies)).read()

    def test_page_that_does_not_match_its_manifest_hash_is_refetched_then_fails(self):
        manifest, bodies = archive([[item(1)]])
        broken = {name: page_bytes(1, [item(9)]) for name in bodies}

        class Corrupt(FakeSite):
            def __call__(self, url):
                for name, body in broken.items():
                    if url.endswith(name):
                        self.urls.append(url)
                        return body
                return super().__call__(url)

        with self.assertRaises(nas.SnapshotError):
            reader(Corrupt(manifest, bodies), page_retries=1).read()


class CommitModeTests(unittest.TestCase):
    def test_commit_mode_rebuilds_frozen_plus_news_json(self):
        frozen = [item(n) for n in range(1, 8)]
        live = [item(n) for n in range(8, 13)]
        frozen_manifest, frozen_bodies = frozen_archive(frozen)
        repo = FakeRepo(frozen_manifest, frozen_bodies, live)
        snap = nas.ArchiveReader(mode="commit", repo="owner/repo", fetch=repo,
                                 resolve_commit=lambda: SHA, log=lambda *_: None).read()
        self.assertEqual(snap.frozen_count, len(frozen))
        self.assertEqual(len(snap.items), len(frozen) + len(live))     # the old bug returned frozen only
        self.assertEqual(set(snap.ids), {row["מזהה"] for row in frozen + live})
        self.assertEqual(len(snap.ids), len(set(snap.ids)))            # no duplicates
        for url in repo.urls:
            self.assertIn("/%s/" % SHA, url)                           # every read pinned to one SHA

    def test_commit_mode_matches_the_live_archive_item_for_item(self):
        frozen = [item(n) for n in range(1, 8)]
        live = [item(n) for n in range(8, 13)]
        frozen_manifest, frozen_bodies = frozen_archive(frozen)
        repo = FakeRepo(frozen_manifest, frozen_bodies, live)
        commit_snap = nas.ArchiveReader(mode="commit", repo="owner/repo", fetch=repo,
                                        resolve_commit=lambda: SHA, log=lambda *_: None).read()

        # The deploy builds the live archive from the same union; serve it as the live site would.
        expected = nas.order_newest_first(nas.union_with_frozen(live, frozen))
        live_manifest, live_bodies = archive(build_pages(expected))
        live_snap = reader(FakeSite(live_manifest, live_bodies)).read()
        self.assertEqual(commit_snap.ids, live_snap.ids)

    def test_conflicting_duplicate_between_news_json_and_the_frozen_archive_raises(self):
        frozen = [item(1), item(2)]
        frozen_manifest, frozen_bodies = frozen_archive(frozen)
        changed = dict(frozen[0], כותרת="כותרת אחרת")
        repo = FakeRepo(frozen_manifest, frozen_bodies, [changed])
        with self.assertRaises(nas.SnapshotError):
            nas.ArchiveReader(mode="commit", repo="owner/repo", fetch=repo,
                              resolve_commit=lambda: SHA, log=lambda *_: None).read()


class OrderTests(unittest.TestCase):
    def test_newest_first_uses_uploaded_then_date(self):
        rows = [{"מזהה": "a", "הועלה": "2026-12-01 10:00"},
                {"מזהה": "b", "תאריך": "2026-12-03 09:00"},
                {"מזהה": "c", "תאריך": "03/12/2026 08:00"}]
        self.assertEqual([row["מזהה"] for row in nas.order_newest_first(rows)], ["b", "c", "a"])

    def test_union_keeps_each_row_once_and_follows_the_frozen_order(self):
        frozen = [item(1), item(2)]
        live = [item(2), item(3)]
        rows = nas.union_with_frozen(live, frozen, [row["מזהה"] for row in frozen])
        self.assertEqual([row["מזהה"] for row in rows], ["n-1", "n-2", "n-3"])
        self.assertIs(rows[1], live[0])            # the live row wins over the frozen copy


class GateTests(unittest.TestCase):
    def test_unchanged_archive_publishes_without_rereading(self):
        manifest, bodies = archive([[item(1)]])
        site = FakeSite(manifest, bodies)
        reader_ = reader(site)
        snap = reader_.read()
        calls = []

        def whats_new(current):
            calls.append(current)
            return ["new"]

        result_snap, result = reader_.gate_before_publish(snap, whats_new)
        self.assertIs(result_snap, snap)
        self.assertEqual(result, ["new"])
        self.assertEqual(len(calls), 1)

    def test_changed_archive_rereads_only_the_archive_and_reruns_whats_new(self):
        manifest, bodies = archive([[item(1)]], archive_sha="v1")
        new_manifest, new_bodies = archive([[item(1), item(2)]], archive_sha="v2")

        class Rollover(FakeSite):
            def __call__(self, url):
                # The scan happened on v1; from the gate onward the site serves v2.
                if self.manifest_reads >= 2:
                    if url.endswith("index.json"):
                        self.urls.append(url)
                        self.manifest_reads += 1
                        return new_manifest
                    for name, body in new_bodies.items():
                        if url.endswith(name):
                            self.urls.append(url)
                            return body
                return super().__call__(url)

        site = Rollover(manifest, bodies)
        reader_ = reader(site)
        snap = reader_.read()
        seen = []

        def whats_new(current):
            seen.append(current.version.archive_sha256)
            return [row["מזהה"] for row in current.items]

        fresh, result = reader_.gate_before_publish(snap, whats_new)
        self.assertEqual(fresh.version.archive_sha256, "v2")
        self.assertEqual(seen, ["v2"])            # what's-new ran again on the new snapshot only
        self.assertEqual(result, ["n-1", "n-2"])

    def test_unstable_archive_blocks_the_publish(self):
        manifest, bodies = archive([[item(1)]])

        class Flapping(FakeSite):
            def __call__(self, url):
                if url.endswith("index.json"):
                    self.manifest_reads += 1
                    other, _ = archive([[item(1)]], archive_sha="v%d" % self.manifest_reads)
                    return other
                return super().__call__(url)

        site = Flapping(manifest, bodies)
        reader_ = reader(site)
        snap = nas.ArchiveSnapshot(nas.ArchiveVersion("manifest", "other", ()), [], [])
        with self.assertRaises(nas.SnapshotError):
            reader_.gate_before_publish(snap, lambda current: [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
