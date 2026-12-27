#!/usr/bin/env python3
"""Read the paginated news archive as one consistent snapshot.

Ori, 2026-12-27, item 1. The archive is published as fixed 300-item pages plus one
index/manifest that carries the version. Reading pages while a rollover lands can mix
two versions: an item that moved from news.json into the archive (or a page that was
rebuilt) shows up twice or not at all, and a "what's new" check built on that read is
wrong.

Two modes, both supported here:

- ``mode="commit"`` (reading from Git/GitHub): resolve the current ``main`` commit SHA
  once, then read everything from URLs pinned to that exact SHA - ``news.json``, the
  frozen manifest ``news-archive-frozen/manifest.json`` and every frozen page. The
  archive itself (``news-archive/``) is not in git: it is generated at Pages deploy by
  ``scripts/build-news-recent.cjs`` from ``news.json`` plus the frozen archive, so this
  mode rebuilds the same union with the same rules (``scripts/news-frozen.cjs``
  ``unionInOriginalOrder``, then the deploy's newest-first ordering) instead of reading
  only the frozen part. The moving branch is never read.
- ``mode="manifest"`` (static files): the index file carries one shared version
  (``archive_sha256`` in the live ``news-archive/index.json``). The manifest is read
  before the pages and again after all pages; the snapshot is accepted only when the
  version is identical at both ends. Otherwise only the archive is re-read, up to
  three attempts.

``gate_before_publish`` is the last check before publishing: it re-reads the manifest,
and when the version moved it re-reads the archive only and re-runs the "what's new"
comparison against the saved scan results (no re-scanning), then allows the publish.

``--verify`` compares the two modes for the same revision (same item IDs, same order).
Standard library only.
"""

import argparse
import calendar
import hashlib
import json
import os
import re
import subprocess
import urllib.parse

from fetch_retry import DEFAULT_POLICY, fetch as default_fetch

LIVE_BASE = "https://oriboyianjo-collab.github.io/savagetracker/"
LIVE_MANIFEST = "news-archive/index.json"
GIT_MANIFEST = "news-archive-frozen/manifest.json"
GIT_NEWS = "news.json"
RAW_BASE = "https://raw.githubusercontent.com/%s/%s/"


class SnapshotError(Exception):
    """The archive could not be read as one consistent snapshot."""


class SnapshotUnstable(SnapshotError):
    """The version kept changing between the first and last read."""


def _sha256(data):
    return hashlib.sha256(data).hexdigest()


def _join(base, path):
    return urllib.parse.urljoin(base, path)


def _row_id(row):
    value = row.get("מזהה") if isinstance(row, dict) else None
    return value if isinstance(value, str) and value else None


def _pick(row, keys):
    for key in keys:
        value = row.get(key)
        if value is not None and str(value).strip():
            return str(value).strip()
    return ""


def _time(value):
    """Milliseconds since the epoch for a news date, or None (port of build-news-recent's time())."""
    text = str(value or "")
    match = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?", text)
    if match:
        year, month, day, hour, minute = match.groups()
        return calendar.timegm((int(year), int(month), int(day), int(hour or 0), int(minute or 0), 0)) * 1000
    match = re.match(r"^(\d{1,2})[./](\d{1,2})[./](\d{2,4})(?:\s+(\d{1,2}):(\d{2}))?", text)
    if match:
        day, month, year, hour, minute = match.groups()
        full_year = 2000 + int(year) if len(year) == 2 else int(year)
        return calendar.timegm((full_year, int(month), int(day), int(hour or 0), int(minute or 0), 0)) * 1000
    return None


def order_newest_first(items):
    """The deploy's display order: uploaded (else date), newest first, ties by original position."""
    keyed = []
    for position, row in enumerate(items):
        date = _time(_pick(row, ("date", "תאריך")))
        uploaded = _time(_pick(row, ("uploaded", "הועלה")))
        keyed.append((row, position, date, uploaded))

    def key(entry):
        _, position, date, uploaded = entry
        primary = uploaded if uploaded is not None else (date if date is not None else 0)
        secondary = date if date is not None else float("-inf")
        return (-primary, -secondary, position)

    return [row for row, *_ in sorted(keyed, key=key)]


def union_with_frozen(live, frozen_items, order=None):
    """Port of scripts/news-frozen.cjs unionInOriginalOrder.

    Frozen rows and live rows are merged once each, following the frozen display order
    for the ids it lists, then the live rows that are not listed yet, in live order.
    """
    live_by = {}
    for row in live:
        rid = _row_id(row)
        if rid:
            live_by[rid] = row
    frozen_by = {}
    for row in frozen_items:
        rid = _row_id(row)
        if not rid:
            continue
        if rid in frozen_by:
            raise SnapshotError("duplicate id %s in the frozen archive" % rid)
        frozen_by[rid] = row
        if rid in live_by and json.dumps(row, sort_keys=True) != json.dumps(live_by[rid], sort_keys=True):
            raise SnapshotError("conflicting frozen duplicate: %s" % rid)
    if order is None:                       # no stored display order: fall back to the frozen order
        order = [_row_id(row) for row in frozen_items]
    idless = [row for row in live if _row_id(row) is None]
    rows, used = [], set()
    blank = 0
    for rid in (order or []):
        if rid is None:
            row = idless[blank] if blank < len(idless) else None
            blank += 1
        else:
            row = live_by.get(rid) or frozen_by.get(rid)
        if row is not None:
            rows.append(row)
            used.add(id(row))
    for row in live:
        if id(row) not in used:
            rows.append(row)
    return rows


class ArchiveVersion:
    """One archive version: a commit SHA in git mode, a manifest digest otherwise."""

    def __init__(self, kind, value, pages, archive_sha256=None, label=None):
        self.kind = kind
        self.value = value
        self.pages = tuple(pages)          # ((page_id, path, sha256, count), ...)
        self.archive_sha256 = archive_sha256
        self.label = label or value

    def key(self):
        """Everything that must be identical for two reads to belong to the same snapshot."""
        return (self.kind, self.value, self.pages)

    def __eq__(self, other):
        return isinstance(other, ArchiveVersion) and self.key() == other.key()

    def __repr__(self):
        return "ArchiveVersion(%s=%s, pages=%d)" % (self.kind, self.value, len(self.pages))


class ArchiveSnapshot:
    """A consistent read of the whole archive."""

    def __init__(self, version, items, pages, read_at=None, source=None, frozen_count=None):
        self.version = version
        self.items = items
        self.pages = pages
        self.read_at = read_at
        self.source = source
        self.frozen_count = frozen_count

    @property
    def ids(self):
        return [row.get("מזהה") for row in self.items if isinstance(row, dict) and row.get("מזהה")]

    @property
    def links(self):
        out = set()
        for row in self.items:
            if not isinstance(row, dict):
                continue
            for url in [row.get("קישור")] + [s.get("url") for s in (row.get("מקורות") or []) if isinstance(s, dict)]:
                if url:
                    out.add(url)
        return out

    def summary(self):
        return {"version": self.version.label, "pages": len(self.pages),
                "items": len(self.items), "frozen_items": self.frozen_count,
                "source": self.source}


class ArchiveReader:
    """Read the archive pages as one snapshot and verify the version before publishing."""

    def __init__(self, mode="manifest", base_url=LIVE_BASE, manifest_path=None,
                 repo=None, ref="main", fetch=None, resolve_commit=None,
                 max_retries=3, page_retries=2, log=print, policy=DEFAULT_POLICY):
        if mode not in ("manifest", "commit"):
            raise ValueError("mode must be 'manifest' or 'commit'")
        if mode == "commit" and not (repo or resolve_commit):
            raise ValueError("commit mode needs a repo or a resolve_commit callable")
        self.mode = mode
        self.base_url = base_url
        self.manifest_path = manifest_path or (GIT_MANIFEST if mode == "commit" else LIVE_MANIFEST)
        self.repo = repo
        self.ref = ref
        self.fetch = fetch or (lambda url: default_fetch(url, policy=policy))
        self._resolve = resolve_commit
        self.max_retries = max(1, max_retries)
        self.page_retries = max(0, page_retries)
        self.log = log or (lambda *_: None)

    # ---- version resolution -------------------------------------------------

    def resolve_commit(self):
        """Resolve the current main SHA once (never re-resolve mid-read)."""
        if self._resolve is not None:
            return self._resolve()
        out = subprocess.run(["git", "ls-remote", "https://github.com/%s.git" % self.repo,
                              "refs/heads/%s" % self.ref],
                             capture_output=True, text=True, timeout=60)
        if out.returncode != 0:
            raise SnapshotError("git ls-remote failed: %s" % (out.stderr or "").strip())
        for line in out.stdout.splitlines():
            sha, _, refname = line.partition("\t")
            if refname.strip() == "refs/heads/%s" % self.ref:
                return sha.strip()
        raise SnapshotError("refs/heads/%s not found on %s" % (self.ref, self.repo))

    def _root(self, version):
        if self.mode == "commit":
            ref = version.value if isinstance(version, ArchiveVersion) else version
            return RAW_BASE % (self.repo, ref)
        return self.base_url

    def _manifest_url(self, version):
        return _join(self._root(version), self.manifest_path)

    def _read_manifest(self, version):
        raw = self.fetch(self._manifest_url(version))
        try:
            manifest = json.loads(raw)
        except ValueError as exc:
            raise SnapshotError("manifest is not valid JSON: %s" % exc)
        if not isinstance(manifest, dict) or not isinstance(manifest.get("pages"), list) or not manifest["pages"]:
            raise SnapshotError("manifest has no page list")
        pages = []
        for entry in manifest["pages"]:
            if not isinstance(entry, dict) or not entry.get("file") or not entry.get("sha256"):
                raise SnapshotError("manifest page entry is incomplete: %r" % (entry,))
            pages.append((entry.get("id"), entry["file"], entry["sha256"], entry.get("count")))
        archive_sha = manifest.get("archive_sha256")
        if self.mode == "commit":
            label = "commit:%s" % version
            value = version
        else:
            # The manifest itself is the shared version: any rebuild, rollover or page
            # rewrite changes its bytes, so two identical digests mean the same archive.
            label = "manifest:%s" % _sha256(raw)[:12]
            value = _sha256(raw)
        return ArchiveVersion(self.mode, value, pages, archive_sha256=archive_sha, label=label), manifest

    # ---- page reads ---------------------------------------------------------

    def _read_page(self, version, page_id, path, sha, count):
        url = _join(self._root(version), path)
        last = None
        for _ in range(self.page_retries + 1):
            raw = self.fetch(url)
            if _sha256(raw) == sha:
                try:
                    body = json.loads(raw)
                except ValueError as exc:
                    last = SnapshotError("page %s is not valid JSON: %s" % (page_id, exc))
                    continue
                items = body.get("items") if isinstance(body, dict) else None
                if not isinstance(items, list):
                    last = SnapshotError("page %s has no item list" % page_id)
                    continue
                if count is not None and len(items) != count:
                    last = SnapshotError("page %s has %d items, manifest says %s"
                                         % (page_id, len(items), count))
                    continue
                return items
            last = SnapshotError("page %s does not match its manifest SHA-256" % page_id)
        raise last or SnapshotError("page %s could not be read" % page_id)

    def _read_all_pages(self, version):
        items, pages = [], []
        for page_id, path, sha, count in version.pages:
            page_items = self._read_page(version, page_id, path, sha, count)
            pages.append({"id": page_id, "count": len(page_items), "sha256": sha})
            items.extend(page_items)
        return items, pages

    def _read_news(self, version):
        raw = self.fetch(_join(self._root(version), GIT_NEWS))
        try:
            body = json.loads(raw)
        except ValueError as exc:
            raise SnapshotError("news.json is not valid JSON: %s" % exc)
        items = body if isinstance(body, list) else (body or {}).get("items")
        if not isinstance(items, list):
            raise SnapshotError("news.json has no item list")
        return items

    # ---- public API ---------------------------------------------------------

    def read(self):
        """Read the whole archive as one snapshot, or raise SnapshotUnstable."""
        if self.mode == "commit":
            return self._read_commit()
        return self._read_live()

    def _read_commit(self):
        """Rebuild what the deploy builds: news.json plus the frozen archive, at one SHA."""
        last_error = None
        for attempt in range(1, self.max_retries + 1):
            # Resolve the moving branch once per attempt, then read only URLs pinned to it.
            commit = self.resolve_commit()
            try:
                version, manifest = self._read_manifest(commit)
                frozen_items, pages = self._read_all_pages(version)
                live = self._read_news(commit)
                items = order_newest_first(union_with_frozen(live, frozen_items, manifest.get("order")))
                total = manifest.get("total")
                if isinstance(total, int) and total != len(frozen_items):
                    raise SnapshotError("frozen archive read %d items, manifest says %d"
                                        % (len(frozen_items), total))
                return ArchiveSnapshot(version, items, pages, source=self._root(commit),
                                       frozen_count=len(frozen_items))
            except SnapshotError as exc:
                last_error = exc
                self.log("archive read attempt %d failed: %s" % (attempt, exc))
        raise last_error or SnapshotError("archive could not be read")

    def _read_live(self):
        last_error = None
        for attempt in range(1, self.max_retries + 1):
            try:
                version, manifest = self._read_manifest(None)
                items, pages = self._read_all_pages(version)
                end_version, _ = self._read_manifest(None)
                if end_version.key() != version.key():
                    last_error = SnapshotUnstable(
                        "archive version changed while reading pages (%s -> %s), attempt %d"
                        % (version.label, end_version.label, attempt))
                    self.log(str(last_error))
                    continue
                total = manifest.get("total")
                if isinstance(total, int) and total != len(items):
                    last_error = SnapshotError("archive read %d items, manifest says %d"
                                               % (len(items), total))
                    self.log(str(last_error))
                    continue
                return ArchiveSnapshot(version, items, pages, source=self._root(version))
            except SnapshotError as exc:
                last_error = exc
                self.log("archive read attempt %d failed: %s" % (attempt, exc))
        raise last_error or SnapshotError("archive could not be read")

    def check_unchanged(self, snapshot):
        """Cheap last look at the manifest before publishing. One small request."""
        if self.mode == "commit":
            return self.resolve_commit() == snapshot.version.value
        current, _ = self._read_manifest(None)
        return current.key() == snapshot.version.key()

    def gate_before_publish(self, snapshot, whats_new):
        """Last check before publishing.

        Returns ``(snapshot, whats_new(snapshot))``. When the archive version moved since
        the scan, only the archive is re-read (never re-scanned) and ``whats_new`` runs
        again on the saved scan results. Raises SnapshotUnstable when the version keeps
        moving, so the publish waits for the next slot instead of shipping a mixed read.
        """
        if self.check_unchanged(snapshot):
            return snapshot, whats_new(snapshot)
        last_error = None
        for attempt in range(1, self.max_retries + 1):
            self.log("archive changed before publish; re-reading the archive only (attempt %d)" % attempt)
            try:
                fresh = self.read()
            except SnapshotError as exc:
                last_error = exc
                continue
            result = whats_new(fresh)
            if self.check_unchanged(fresh):
                return fresh, result
            last_error = SnapshotUnstable("archive version moved again after re-read (attempt %d)" % attempt)
            self.log(str(last_error))
        raise last_error or SnapshotUnstable("archive version kept changing before publish")


def verify(repo, base_url=LIVE_BASE, attempts=3, sleep=None, log=print):
    """Compare commit mode and manifest mode for the same revision (same IDs, same order)."""
    import time as _time
    sleep = sleep or _time.sleep
    for attempt in range(1, attempts + 1):
        commit_reader = ArchiveReader(mode="commit", repo=repo, log=log)
        live_reader = ArchiveReader(mode="manifest", base_url=base_url, log=log)
        commit_snapshot = commit_reader.read()
        live_snapshot = live_reader.read()
        commit_ids, live_ids = commit_snapshot.ids, live_snapshot.ids
        same_set = set(commit_ids) == set(live_ids)
        same_order = commit_ids == live_ids
        if same_set and same_order:
            return {"match": True, "attempt": attempt,
                    "commit": commit_snapshot.version.value,
                    "items": len(commit_ids), "frozen_items": commit_snapshot.frozen_count,
                    "live_items": len(live_ids)}
        if attempt < attempts:
            log("commit mode %d ids vs live %d ids, set match=%s, order match=%s; retrying in 60s"
                % (len(commit_ids), len(live_ids), same_set, same_order))
            sleep(60)
    only_commit = [i for i in commit_ids if i not in set(live_ids)]
    only_live = [i for i in live_ids if i not in set(commit_ids)]
    return {"match": False, "commit": commit_snapshot.version.value,
            "items": len(commit_ids), "live_items": len(live_ids),
            "set_match": same_set, "order_match": same_order,
            "only_in_commit": only_commit[:20], "only_in_live": only_live[:20]}


def main(argv=None):
    """CLI: read the archive once and print a summary; --verify compares both modes."""
    parser = argparse.ArgumentParser(description="Read the news archive as one snapshot")
    parser.add_argument("--mode", default=os.environ.get("ARCHIVE_MODE", "manifest"),
                        choices=("manifest", "commit"))
    parser.add_argument("--base-url", default=os.environ.get("ARCHIVE_BASE_URL", LIVE_BASE))
    parser.add_argument("--repo", default=os.environ.get("ARCHIVE_REPO"))
    parser.add_argument("--ref", default="main")
    parser.add_argument("--verify", action="store_true",
                        help="compare commit mode with the live archive for the same revision")
    args = parser.parse_args(argv)
    if args.verify:
        if not args.repo:
            parser.error("--verify needs --repo")
        print(json.dumps(verify(args.repo, args.base_url), ensure_ascii=False, indent=1))
        return 0
    reader = ArchiveReader(mode=args.mode, base_url=args.base_url, repo=args.repo, ref=args.ref)
    snap = reader.read()
    print(json.dumps(snap.summary(), ensure_ascii=False, indent=1))
    print("archive_sha256:", snap.version.archive_sha256)
    print("unchanged after read:", reader.check_unchanged(snap))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
