# Report summary ("תקציר הדוח")

Generator for the structured facts shown on the Financials > Reports card. Output (new dataset, `reports.json`, `news.json` and `calendar.json` are never touched):

- `report-summaries.json`: tiny index `{"v":1,"months":{"2026-11":{"n":count,"u":hash}}}`
- `report-summaries/YYYY-MM.json`: `{"v":1,"u":hash,"items":{"SYMBOL|YYYY-MM-DD":{t,p,s,b}}}`
  - `t` template, `p` period `{end}`, `s` sources per form `{acc,ex,filed}`, `b` blocks (sentence id + slots, rows, name lists), each with `x` = form/exhibit.
- `report-summaries-resume.json`: checkpoint, no secrets. Keys: `done`, `sic`, `hold`, `complete`, `backfill{since,until}`, `inc{tried}`, `enriched`.

Only structured facts are stored. Hebrew and English text is a closed dictionary in `rs_dictionary.py` (sentences, labels, rows, regions, countries, months); `gen_ui_strings.py` emits the matching I18n tables that live in `index.html` / `i18n-en.js` (a test fails if they drift). No translation API, no AI, no headline revenue, EPS or company-wide YoY.

## Rollout

1. The first backfill chunk is started only by a manual `workflow_dispatch` (mode=backfill, since/until), after 02:00 Israel time, once the workflow is on main and reviewed. Never on the night of the universal EDGAR restart.
2. After that, the nightly run (00:15 UTC = 02:15 Israel in winter, 03:15 in summer; the cron is fixed, do not shift it for DST) continues an incomplete stored backfill first, then runs the incremental pass, then enrich.
3. Until a backfill window is stored, nightly runs only the incremental and enrich passes.
4. `one-symbol` never touches the stored backfill window; its since/until are a local filter only.

## Modes

`python3 sec-report-tool/summary/build.py --mode nightly|backfill|enrich|one-symbol [--since --until --symbol --budget-min]`

- `nightly` (the scheduled run, about 02:15 Israel time, no dates in the cron): 1) one backfill chunk while the stored backfill is incomplete, 2) the incremental pass, 3) the cloud 10-Q enrich pass. One shared time budget, one gate, one hold.
- `backfill --since --until`: a manual dispatch stores its window in the resume state; later chunks (nightly or chained) reuse it. The incremental pass never resets or clears it.
- Incremental pass: report events dated yesterday back 3 days (4 calendar days inclusive) with no summary yet. A missing filing is retried once per night, at most 3 times. Events that already have a summary are skipped.
- Enrich pass: cloud items without 10-Q facts whose 10-Q now appears in `report-links-all` get the 10-Q-only contract facts (one SEC request each, local ledger check first).

## SEC rules (enforced in code, `summary_transport.py` and `build.py`)

User-Agent `SavageTracker Savtra12@gmail.com`, at least 1.0 s between requests, official sec.gov hosts only, no redirects. HTTP 403/429, any redirect, or a SEC block page served with 200 sets a persistent `hold` in the resume state. Every pass and every later run stops at once while a hold is set; no code clears it (clear it by hand after review). Transient transport errors (timeouts, incomplete reads, bad JSON, network) are not recorded as skips; more than 20 in a chunk ends it with `status transient`. Any other exception on one event is a final `skip:error:<Type>` for that event only; the chunk continues and the event is not requested again. The live-window gate fails closed: any exit other than a clean 0/1, or stderr output, counts as inside the window.

Live window: no SEC traffic in the earnings-live window (US trading days 10:00-02:00 Israel time, `scripts/earnings-live-window.cjs`). The workflow gate sets go=0 inside the window and between 09:45 and 10:00; the budget is the minutes to the next 09:45 (go=0 under 5). `build.py` re-checks the gate before the first request and every 10 events with a 15-minute lookahead and stops with `status window`.

A coverage summary (written, skipped by reason, per template, transport errors) is printed at the end of every chunk.

## Tests

Offline: `cd sec-report-tool && python3 -m unittest summary.tests.test_summary -v` (includes `ui_rsum.test.cjs`). Real SEC excerpts for CoreWeave and Teva are in `tests/fixtures` (see its README for accessions and hashes); `tests/make_fixtures.py` shows how they were cut.

## Known limits

Extraction knows `cloud_data_center` and `pharma_biotech` in depth; other templates only emit a few explicitly stated KPIs. Anything not stated is omitted, never filled in. Optional items (generics, biosimilars, BXCL-501) are not extracted. The workflow file needs to be committed by someone with Workflows permission.
