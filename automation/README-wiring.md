# Wiring the three consistency modules into the pipeline (proposal, nothing connected)

Status: **proposal only**. Nothing imports anything here, no running step changed, and
nothing was pushed. This is the diff to review before any step is connected.

The seam is `automation/pipeline_hooks.py`, a thin pass-through around the three modules
already on main (`news_archive_snapshot`, `index_membership`, `fetch_retry`). Each call
point needs one call, and every behaviour stays in the reviewed modules.

**The call points run outside this repository.** The steps that scan, compare and publish
are not part of this repo, so this diff cannot show their exact lines; it adds the seam and
the contract, and each call below is written as a generic before/after that the owner of
that step can drop in.

## 1. Scanning step: retry only what failed

Before: each query runs once; one connection drop loses the rest of the round.

After:

```python
from pipeline_hooks import PipelineHooks

hooks = PipelineHooks(log=log)
result = hooks.scan(queries, run_one_query)      # result.ok, result.failed
```

- Only the failed query is retried (4 attempts: 3 s, 8 s, 20 s, +/-20%); a query that
  succeeded is never run again.
- After two consecutive queries fail with the same connection error, one shared pause of
  5-10 s runs before the rest of the round.
- A query that still fails is reported and left for the next round: no change to scan
  frequency and no extra queries.
- Where a step shells out to a search command, `hooks.search(command)` gives the same
  treatment, including a command that fails with a connection message on stderr.

## 2. Comparison step: one archive version

Before: the archive is read ad hoc while deciding what is new.

After:

```python
hooks = PipelineHooks(repo="oriboyianjo-collab/savagetracker")
snapshot = hooks.open_archive()                  # one version, every page hash-verified

def whats_new(snap):
    return compare_with_saved_scan_results(snap)  # unchanged comparison

snapshot, new_items = hooks.before_publish(snapshot, whats_new)
```

- `open_archive()` reads the archive index before the pages and again after all of them
  and accepts the snapshot only when the shared version is identical at both ends.
- `before_publish()` is the last check before the write: if the version moved, only the
  archive is re-read and the comparison is re-run against the results already saved. No
  re-scanning, and the write waits instead of shipping a mixed read.
- With `PipelineHooks(mode="commit")` everything is pinned to one main commit and the
  archive is rebuilt from `news.json` plus the frozen archive.

## 3. Publishing step: index membership gate

Before: a new card is written without checking the coverage universe.

After:

```python
hooks.refresh_indexes()                          # once a day, after the US close

ok, reason = hooks.may_publish(card.get("symbols"))
if not ok:
    skip_card(card, reason)                      # new card only; the archive is untouched
```

- A card with no symbols (macro, geopolitics) is always allowed.
- A company outside both indexes is refused for new cards; existing cards and archived
  articles are never touched.
- A list that could not be refreshed counts as unknown, not as a refusal; with no list at
  all the gate is inactive, so a broken source never stops publishing.

The same one call can optionally sit in the selection step as well, so a card that will
not be published is dropped before it is prepared. Publishing is the required place; the
selection step is optional and the reviewer can leave it out.

## What this diff does not do

- It does not touch any step, workflow file, `news.json`, the archive or the app.
- It adds no dependency: standard library only, same as the modules.
