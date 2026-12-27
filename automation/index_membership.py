#!/usr/bin/env python3
"""S&P 500 / Nasdaq-100 membership check for publishing decisions.

Ori, 2026-12-27, item 2. The coverage universe is the S&P 500 plus the Nasdaq-100, so an
item about a company outside those indexes should not be published as a new card.

- The constituent lists are cached and refreshed at most once a day per index, on the
  first run after the US close, from free public ETF daily holdings files: SPY (State
  Street) for the S&P 500 and QQQ (Invesco) for the Nasdaq-100, both fetched with
  browser-like headers. Free public Wikipedia constituent lists are the fallback, and
  the source used is recorded in the cache.
- The two indexes are independent: one index refreshing does not mark the other as done,
  and a failed index is retried after 30 minutes. The attempt time is written to the
  cache even when no list changed, so the backoff survives separate runs.
- The cache is replaced only when the new file parses cleanly and the ticker count is in
  a sane range (495-510 for the S&P 500, 98-105 for the Nasdaq-100) and the usual anchor
  names are present. Otherwise yesterday's list is kept and a warning is logged.
- Tickers are normalised (``BRK.B`` and ``BRK-B`` are the same) and the explicit alias
  table below covers the dual share classes that are not derivable from the ticker
  (GOOG/GOOGL, FOX/FOXA, NWS/NWSA, BRK-A/BRK-B, BF-A/BF-B). Nothing else is guessed.
- If only one of the two lists is cached, the missing index is unknown: a company that
  is not in the cached list is let through with a warning rather than rejected, and with
  no list at all the check stays inactive. A broken source never stops the feed.
- Index changes take effect on the effective date: the daily holdings refresh is what
  makes a removed company stop qualifying and a newly added one start qualifying. Only
  new publications are gated here; the module never touches the archive or any existing
  card.
Standard library only.
"""

import csv
import io
import json
import os
import re
import time
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from fetch_retry import DEFAULT_POLICY, DEFAULT_USER_AGENT, fetch as default_fetch

SP500 = "sp500"
NDX = "ndx"
INDEXES = {
    SP500: {"label": "S&P 500", "min": 495, "max": 510, "anchors": ("AAPL", "MSFT", "NVDA")},
    NDX: {"label": "Nasdaq-100", "min": 98, "max": 105, "anchors": ("AAPL", "MSFT")},
}

SPY_XLSX = ("https://www.ssga.com/us/en/intermediary/library-content/products/"
            "fund-data/etfs/us/holdings-daily-us-en-spy.xlsx")
QQQ_CSV = ("https://www.invesco.com/us/financial-products/etfs/holdings/main/holdings/0"
           "?audienceType=Investor&action=download&ticker=QQQ")
WIKI_SP500 = "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies"
WIKI_NDX = "https://en.wikipedia.org/wiki/List_of_NASDAQ-100_companies"

DEFAULT_CACHE = os.environ.get(
    "SAVAGE_INDEX_CACHE",
    os.path.join(os.path.expanduser("~"), ".cache", "savagetracker", "index-membership.json"))

BROWSER_UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
              "Chrome/120.0 Safari/537.36")
HOLDINGS_HEADERS = {
    "User-Agent": BROWSER_UA,
    "Accept": "text/csv,application/csv,text/plain,application/vnd.openxmlformats-officedocument"
              ".spreadsheetml.sheet,*/*",
    "Accept-Language": "en-US,en;q=0.9",
}
WIKI_HEADERS = {"User-Agent": DEFAULT_USER_AGENT, "Accept": "text/html,*/*"}

# Share classes that are not derivable from the ticker alone.
CLASS_ALIASES = (
    ("GOOG", "GOOGL"),
    ("FOX", "FOXA"),
    ("NWS", "NWSA"),
    ("BRK-A", "BRK-B"),
    ("BF-A", "BF-B"),
)

XLSX_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


class MembershipError(Exception):
    """A constituent file could not be parsed into a usable list."""


# ---------------------------------------------------------------- normalisation

def normalize(symbol):
    """Upper-case, trimmed, dot/slash/space share-class separators become '-'."""
    text = str(symbol or "").strip().upper()
    text = re.sub(r"[\s/._]+", "-", text)
    return text.strip("-")


def equivalents(symbol):
    """Every spelling that means the same listed security (normalisation plus the alias table)."""
    base = normalize(symbol)
    out = {base}
    for left, right in CLASS_ALIASES:
        if base == left:
            out.add(right)
        elif base == right:
            out.add(left)
    return out


def is_member(symbol, members):
    """True when the symbol is in the set, in any equivalent spelling or listed share class.

    `members` is normally already normalised (the cache stores normalised tickers); a set
    that still holds raw spellings such as ``BRK.B`` is normalised once on the slow path.
    """
    if not members:
        return False
    spellings = equivalents(symbol)
    if spellings & members:
        return True
    return bool(spellings & {normalize(member) for member in members})


# ------------------------------------------------------------------- parsing

def parse_xlsx_rows(data):
    """Rows of the first worksheet in a minimal .xlsx, as lists of strings."""
    try:
        book = zipfile.ZipFile(io.BytesIO(data))
        shared = []
        if "xl/sharedStrings.xml" in book.namelist():
            root = ET.fromstring(book.read("xl/sharedStrings.xml"))
            for si in root.findall(XLSX_NS + "si"):
                shared.append("".join(t.text or "" for t in si.iter(XLSX_NS + "t")))
        sheet_names = [n for n in book.namelist() if re.match(r"xl/worksheets/sheet\d+\.xml$", n)]
        if not sheet_names:
            raise MembershipError("workbook has no worksheet")
        sheet = ET.fromstring(book.read(sorted(sheet_names)[0]))
    except (zipfile.BadZipFile, KeyError, ET.ParseError) as exc:
        raise MembershipError("not a readable .xlsx: %s" % exc)
    rows = []
    for row in sheet.iter(XLSX_NS + "row"):
        values = []
        for cell in row.findall(XLSX_NS + "c"):
            kind = cell.get("t")
            value = cell.find(XLSX_NS + "v")
            inline = cell.find(XLSX_NS + "is")
            if value is not None:
                text = shared[int(value.text)] if kind == "s" and value.text else (value.text or "")
            elif inline is not None:
                text = "".join(t.text or "" for t in inline.iter(XLSX_NS + "t"))
            else:
                text = ""
            values.append(text)
        rows.append(values)
    return rows


def _find_header(rows, names):
    for index, row in enumerate(rows):
        cells = [str(c).strip().lower() for c in row]
        for name in names:
            if name in cells:
                return index, cells.index(name)
    return None, None


def parse_spy_holdings(data):
    """S&P 500 constituents from the SPY daily holdings .xlsx."""
    rows = parse_xlsx_rows(data)
    header, column = _find_header(rows, ("ticker",))
    if header is None:
        raise MembershipError("SPY holdings has no Ticker column")
    tickers = []
    for row in rows[header + 1:]:
        if len(row) <= column:
            continue
        symbol = row[column].strip()
        if not symbol or symbol == "-" or not re.match(r"^[A-Za-z][A-Za-z0-9.\-]{0,6}$", symbol):
            continue
        tickers.append(normalize(symbol))
    return tickers


def parse_holdings_csv(data):
    """Constituents from an ETF holdings CSV (Invesco QQQ), tolerant of the preamble rows."""
    text = data.decode("utf-8", "replace") if isinstance(data, bytes) else data
    rows = list(csv.reader(io.StringIO(text)))
    header, column = _find_header(rows, ("holding ticker", "ticker", "symbol"))
    if header is None:
        raise MembershipError("holdings CSV has no ticker column")
    tickers = []
    for row in rows[header + 1:]:
        if len(row) <= column:
            continue
        symbol = row[column].strip()
        if not symbol or not re.match(r"^[A-Za-z][A-Za-z0-9.\-]{0,6}$", symbol):
            continue
        tickers.append(normalize(symbol))
    return tickers


class _TableParser:
    """Collect the rows of every <table> in an HTML page."""

    def __init__(self):
        self.tables = []
        self._rows = None
        self._row = None
        self._cell = None

    def feed(self, html):
        from html.parser import HTMLParser

        parser = self

        class _P(HTMLParser):
            def handle_starttag(self, tag, attrs):
                if tag == "table":
                    parser._rows = []
                elif tag == "tr" and parser._rows is not None:
                    parser._row = []
                elif tag in ("td", "th") and parser._row is not None:
                    parser._cell = []

            def handle_endtag(self, tag):
                if tag in ("td", "th") and parser._cell is not None:
                    parser._row.append("".join(parser._cell).strip())
                    parser._cell = None
                elif tag == "tr" and parser._row is not None:
                    parser._rows.append(parser._row)
                    parser._row = None
                elif tag == "table" and parser._rows is not None:
                    parser.tables.append(parser._rows)
                    parser._rows = None

            def handle_data(self, data):
                if parser._cell is not None:
                    parser._cell.append(data)

        _P().feed(html)
        return self


def parse_wikipedia_table(data, min_rows=50):
    """Constituents from a Wikipedia list page's ticker/symbol table."""
    html = data.decode("utf-8", "replace") if isinstance(data, bytes) else data
    tables = _TableParser().feed(html).tables
    for table in tables:
        if len(table) < min_rows:
            continue
        header, column = _find_header(table[:1], ("ticker", "symbol"))
        if header is None:
            continue
        tickers = [normalize(row[column]) for row in table[1:]
                   if len(row) > column and re.match(r"^[A-Za-z][A-Za-z0-9.\-]{0,6}$", row[column].strip())]
        if tickers:
            return tickers
    raise MembershipError("no constituent table found")


def wikipedia_revision_date(data):
    """The page's last-edited date, or 'unknown' when the page does not state one."""
    html = data.decode("utf-8", "replace") if isinstance(data, bytes) else data
    match = re.search(r"This page was last edited on (\d{1,2} [A-Za-z]+ \d{4})", html)
    if match:
        try:
            return datetime.strptime(match.group(1), "%d %B %Y").date().isoformat()
        except ValueError:
            pass
    return "unknown"


# --------------------------------------------------------------------- cache

def _today_et(now):
    return now.astimezone(ZoneInfo("America/New_York")).date()


class IndexMembership:
    """Cached constituent lists with a guarded daily refresh per index after the US close."""

    def __init__(self, cache_path=DEFAULT_CACHE, fetch=None, log=print, now=None,
                 sleep=time.sleep, policy=DEFAULT_POLICY, refresh_after="16:15",
                 retry_after_minutes=30):
        self.cache_path = cache_path
        self.fetch = fetch or (lambda url, **kw: default_fetch(url, policy=policy, **kw))
        self.log = log or (lambda *_: None)
        self._now = now or (lambda: datetime.now(timezone.utc))
        self.sleep = sleep
        self.retry_after_minutes = retry_after_minutes
        self.refresh_after = tuple(int(part) for part in refresh_after.split(":"))
        self._cache = self._load()

    # -- storage

    def _load(self):
        try:
            with open(self.cache_path, "r", encoding="utf-8") as handle:
                cache = json.load(handle)
        except (OSError, ValueError):
            return None
        if not isinstance(cache, dict) or not isinstance(cache.get("members"), dict):
            return None
        for key in ("previous", "source", "as_of", "refreshed_at", "last_attempt_at", "last_error"):
            cache.setdefault(key, {})
        if cache.get("version") != 2:                    # older cache: one shared timestamp
            stamp = cache.get("updated_at")
            for index in (SP500, NDX):
                if cache["members"].get(index) and stamp:
                    cache["refreshed_at"].setdefault(index, stamp)
            cache["version"] = 2
        return cache

    def _blank(self):
        return {"version": 2, "members": {}, "previous": {}, "source": {}, "as_of": {},
                "refreshed_at": {}, "last_attempt_at": {}, "last_error": {}}

    def _save(self, cache):
        directory = os.path.dirname(self.cache_path)
        if directory:
            os.makedirs(directory, exist_ok=True)
        temp = self.cache_path + ".tmp"
        with open(temp, "w", encoding="utf-8") as handle:
            json.dump(cache, handle, ensure_ascii=False, indent=1, sort_keys=True)
        os.replace(temp, self.cache_path)

    # -- refresh policy

    def _due(self, cache, index, now):
        cache = cache or {}
        last_attempt = cache.get("last_attempt_at", {}).get(index)
        if last_attempt:                                 # the backoff applies to a missing list too
            try:
                if (now - datetime.fromisoformat(last_attempt)).total_seconds() < self.retry_after_minutes * 60:
                    return False
            except ValueError:
                pass
        if not cache.get("members", {}).get(index):
            return True                                  # nothing cached for this index
        refreshed = cache.get("refreshed_at", {}).get(index)
        if not refreshed:
            return True
        try:
            refreshed_at = datetime.fromisoformat(refreshed)
        except ValueError:
            return True
        local = now.astimezone(ZoneInfo("America/New_York"))
        if local.hour * 60 + local.minute < self.refresh_after[0] * 60 + self.refresh_after[1]:
            return False                                 # before the US close: yesterday's list stands
        if _today_et(refreshed_at) >= _today_et(now):
            return False                                 # this index is already fresh today
        return True

    def ensure_fresh(self, force=False):
        """Refresh whichever index is due (or both when forced). Returns the cache in use."""
        now = self._now()
        cache = self._cache or self._blank()
        attempted = False
        for index in (SP500, NDX):
            if not force and not self._due(cache, index, now):
                continue
            attempted = True
            cache["last_attempt_at"][index] = now.isoformat()
            try:
                tickers, source, as_of = self._download(index)
            except Exception as exc:  # noqa: BLE001 - a failed refresh keeps yesterday's list
                cache["last_error"][index] = "%s: %s" % (type(exc).__name__, exc)
                self.log("warning: %s constituent refresh failed (%s: %s); keeping the cached list"
                         % (INDEXES[index]["label"], type(exc).__name__, exc))
                continue
            ok, reason = self._guard(index, tickers)
            if not ok:
                cache["last_error"][index] = reason
                self.log("warning: %s holdings rejected (%s); keeping the cached list"
                         % (INDEXES[index]["label"], reason))
                continue
            old = set(cache["members"].get(index) or [])
            new = sorted(set(tickers))
            if old:
                cache["previous"][index] = sorted(old)
                added = sorted(set(new) - old)
                removed = sorted(old - set(new))
                if added:
                    self.log("%s added: %s" % (INDEXES[index]["label"], ", ".join(added)))
                if removed:
                    self.log("%s removed (effective from this update): %s"
                             % (INDEXES[index]["label"], ", ".join(removed)))
            cache["members"][index] = new
            cache["source"][index] = source
            cache["as_of"][index] = as_of
            cache["refreshed_at"][index] = now.isoformat()
            cache["last_error"].pop(index, None)
        if attempted:
            # Written even when a list did not change, so the 30-minute backoff survives
            # separate runs and processes.
            self._save(cache)
            self._cache = cache
        if not self.members():
            self.log("warning: no constituent list available; membership check is inactive")
        return self._cache

    def _download(self, index):
        """First free source that parses wins; the source and its own date are recorded."""
        attempts = (
            (SP500, "spy_xlsx", SPY_XLSX, parse_spy_holdings, HOLDINGS_HEADERS, "xlsx"),
            (SP500, "wikipedia", WIKI_SP500, parse_wikipedia_table, WIKI_HEADERS, "wiki"),
            (NDX, "qqq_csv", QQQ_CSV, parse_holdings_csv, HOLDINGS_HEADERS, "csv"),
            (NDX, "wikipedia", WIKI_NDX, parse_wikipedia_table, WIKI_HEADERS, "wiki"),
        )
        errors = []
        for wanted, source, url, parser, headers, kind in attempts:
            if wanted != index:
                continue
            try:
                data = self.fetch(url, headers=headers)
                tickers = parser(data)
                return tickers, source, self._as_of(data, kind)
            except Exception as exc:  # noqa: BLE001 - fall through to the next free source
                errors.append("%s: %s" % (source, exc))
        raise MembershipError("; ".join(errors) or "no source configured")

    def _as_of(self, data, kind):
        """The date the list itself is dated; 'unknown' when the source does not say."""
        if kind == "wiki":
            return wikipedia_revision_date(data)
        text = data.decode("utf-8", "replace") if isinstance(data, bytes) else str(data)
        if kind == "xlsx":
            try:                                  # the date lives in a cell, not in the raw bytes
                text = " ".join(" ".join(row) for row in parse_xlsx_rows(data))
            except MembershipError:
                return "unknown"
        match = re.search(r"As of\s+(\d{1,2}-[A-Za-z]{3}-\d{4})", text)
        if match:
            try:
                return datetime.strptime(match.group(1), "%d-%b-%Y").date().isoformat()
            except ValueError:
                pass
        return "unknown"

    def _guard(self, index, tickers):
        spec = INDEXES[index]
        unique = {normalize(t) for t in tickers if t}
        count = len(unique)
        if count < spec["min"] or count > spec["max"]:
            return False, "%d tickers outside the sane range %d-%d" % (count, spec["min"], spec["max"])
        missing = [anchor for anchor in spec["anchors"] if not is_member(anchor, unique)]
        if missing:
            return False, "anchor names missing: %s" % ", ".join(missing)
        return True, "ok"

    # -- queries

    def members(self, index=None):
        cache = self._cache or {}
        if index:
            return set(cache.get("members", {}).get(index) or [])
        out = set()
        for name in (SP500, NDX):
            out |= set(cache.get("members", {}).get(name) or [])
        return out

    def as_of(self, index=None):
        cache = self._cache or {}
        if index:
            return cache.get("as_of", {}).get(index)
        return cache.get("as_of", {})

    def check(self, symbol):
        """Return (eligible, indexes, reason) for one ticker.

        A company that is in a cached list qualifies. A company that is in neither list
        qualifies only when both lists are cached; with one list missing the answer is
        unknown, so it is let through with a warning instead of being rejected.
        """
        available = [index for index in (SP500, NDX) if self.members(index)]
        if not available:
            return True, [], "no-constituent-list"       # fail open: never stop publishing
        matched = [index for index in available if is_member(symbol, self.members(index))]
        if matched:
            return True, matched, "member:" + ",".join(matched)
        missing = [index for index in (SP500, NDX) if index not in available]
        if missing:
            self.log("warning: %s list missing; treating %s as unknown rather than out of universe"
                     % (", ".join(INDEXES[index]["label"] for index in missing), symbol))
            return True, [], "unknown-index:" + ",".join(missing)
        return False, [], "not-member"

    def publishable(self, symbol):
        return self.check(symbol)[0]


def main(argv=None):
    import argparse
    parser = argparse.ArgumentParser(description="Refresh and inspect the index membership cache")
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--symbol", action="append", default=[])
    parser.add_argument("--cache", default=DEFAULT_CACHE)
    args = parser.parse_args(argv)
    membership = IndexMembership(cache_path=args.cache, log=lambda m: print(m, flush=True))
    membership.ensure_fresh(force=args.force)
    print(json.dumps({"sp500": len(membership.members(SP500)), "ndx": len(membership.members(NDX)),
                      "as_of": membership.as_of()}, indent=1))
    for symbol in args.symbol:
        print(symbol, membership.check(symbol))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
