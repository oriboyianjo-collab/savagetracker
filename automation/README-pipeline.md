# News pipeline: three consistency fixes (2026-12-27)

Three small, standard-library-only modules, one per item in Ori's brief. They are the
pieces the pipeline calls; nothing here writes `news.json`, the archive or the app.

| Module | Item | Called from |
|---|---|---|
| `news_archive_snapshot.py` | Paginated archive consistency | The check that decides what is new, and the last step before publishing |
| `index_membership.py` | S&P 500 / Nasdaq-100 membership | Before a new card is published |
| `fetch_retry.py` | Retries for brief connection failures | Around every scan query and every archive/holdings fetch |

## 1. Archive snapshot (`news_archive_snapshot.py`)

```python
from news_archive_snapshot import ArchiveReader

reader = ArchiveReader(mode="manifest")          # live pages + news-archive/index.json
snap = reader.read()                             # one consistent version, all pages verified

def whats_new(snapshot):                         # compares the saved scan results with the archive
    ...

snap, new_items = reader.gate_before_publish(snap, whats_new)   # last check before the write
```

- `mode="manifest"` reads `news-archive/index.json` before the pages and again after all of
  them, and accepts the snapshot only when the shared version (`archive_sha256` plus the
  page hashes) is identical at both ends. Otherwise it re-reads only the archive, up to
  three attempts, then raises instead of publishing a mixed read.
- `mode="commit"` resolves the current `main` commit SHA once and reads everything from URLs
  pinned to that SHA: `news.json`, `news-archive-frozen/manifest.json` and every frozen
  page. `news-archive/` is not in git - it is generated at Pages deploy from `news.json`
  plus the frozen archive - so this mode rebuilds the same union with the same rules
  (`scripts/news-frozen.cjs` `unionInOriginalOrder`, then the deploy's newest-first
  ordering) rather than reading the frozen part alone. Reading only the frozen archive is
  the bug the review caught: 14,143 items instead of the full 16,457.
- Every page is verified against the SHA-256 in the manifest, so a half-written page is
  re-fetched instead of being trusted.
- `gate_before_publish` never re-scans: when the version moved it re-reads the archive and
  re-runs the comparison against the scan results already saved.
- `python3 automation/news_archive_snapshot.py --verify --repo oriboyianjo-collab/savagetracker`
  compares both modes for the same revision and reports whether the item IDs and their
  order match.

Live checks on 2026-12-27: manifest mode 55 pages / 16,457 items; commit mode at the same
revision 16,457 items (14,143 frozen + 2,314 in `news.json`); both modes return the same
IDs in the same order.

## 2. Index membership (`index_membership.py`)

```python
from index_membership import IndexMembership

members = IndexMembership()
members.ensure_fresh()                    # once a day per index, after the US close
ok, indexes, reason = members.check("BRK.B")
```

- Sources, free and public: SPY daily holdings `.xlsx` (State Street) for the S&P 500 and
  QQQ daily holdings CSV (Invesco) for the Nasdaq-100, both fetched with browser-like
  headers, each with the Wikipedia constituent list as a fallback. The source used is
  recorded in the cache; a Wikipedia `as_of` is the page's revision date, or `unknown`.
- The two indexes refresh independently. One index succeeding does not mark the other as
  done, and a failed index is retried after 30 minutes; the attempt time is written to the
  cache even when no list changed, so the backoff survives separate runs and processes.
- The cache is replaced only when the file parses cleanly, the ticker count is inside
  495-510 / 98-105 and the usual anchor names are present. Otherwise yesterday's list stays
  and a warning is logged.
- `BRK.B` / `BRK-B` normalise to the same ticker; the dual classes that cannot be derived
  from the ticker are the explicit alias table only (GOOG/GOOGL, FOX/FOXA, NWS/NWSA,
  BRK-A/BRK-B, BF-A/BF-B). Nothing else is stripped or guessed.
- If only one of the two lists is cached, a company that is not in it is *unknown*, not out
  of universe: it is let through with a warning. With no list at all the check stays
  inactive. A broken source never stops the feed.
- Index changes take effect with the daily holdings update: a removed company stops
  qualifying for new cards, an added one starts. Existing cards and the archive are never
  touched.
- Cache: `$SAVAGE_INDEX_CACHE` or `~/.cache/savagetracker/index-membership.json`.

Live check on 2026-12-27: S&P 500 503 tickers as of 2026-12-23 from SPY; Nasdaq-100 101
tickers from the Wikipedia list (Invesco still answers HTTP 406 to a non-browser client, so
the fallback carries it and the cache records `wikipedia`).

## 3. Retries (`fetch_retry.py`)

```python
from fetch_retry import fetch, run_batch, call_command

data = fetch(url)                                  # 4 attempts, 3 s / 8 s / 20 s, +/-20% jitter
result = run_batch(queries, run_one_query)         # only failures retried, successes kept
out = call_command(["tools", "search", ...])       # command failures classified by stderr
```

- Four attempts in total, waits of 3 s, 8 s and 20 s, each jittered by +/-20%.
- Only transient failures are retried: socket/network unavailable, name resolution
  failures, timeouts (including a `subprocess.TimeoutExpired` from `call_command`),
  HTTP 5xx and 429. Local filesystem errors (`FileNotFoundError`, `PermissionError`,
  `NotADirectoryError`, `IsADirectoryError`) are never retried; every other `OSError` is.
- "tools daemon socket is not available" is retried no matter how it is raised: as a
  `CommandError`, a `RuntimeError`, an `OSError`, or any other exception whose message
  carries that text. The message wins over the exception type.
- A batch never re-runs a query that already succeeded, and after two consecutive queries
  fail with the same connection error it applies one shared pause of 5-10 s before the
  remaining queries, so the rest of the batch does not burn its retries into a dead socket.
- An item that still fails is skipped and reported; the next regular scan slot picks it up.
  Scan frequency is unchanged.

## Tests

```bash
python3 tests/fetch-retry-test.py
python3 tests/news-archive-snapshot-test.py
python3 tests/index-membership-test.py
```

54 tests, no network and no real sleeping: every fetch and every clock is injected.
