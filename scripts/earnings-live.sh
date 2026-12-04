#!/usr/bin/env bash
# Earnings board "live" loop (earnings-live workflow): every 10 minutes on every US trading day from 10:00 Israel time
# until 02:00 Israel time the following night (fixed in Israel time; NYSE holidays skipped). One iteration =
#   1. sec-report-tool/financials/fast_layer.py: EDGAR "latest 8-K" feed -> Item 2.02 filings; the EX-99 press release of
#      covered companies is parsed (GAAP figures verified against the prior-year XBRL quarter) -> financials/<SYM>.json
#      and a feed file with acceptance time, revenue and EPS for the board.
#   2. scripts/earnings-board.cjs --live: release confirmed / time / link, EPS and revenue (sanity-checked against the estimate)
#      written to reports.json. Notes (הערה / הערה_en) are never written.
#   3. commit + push only on a change, then dispatch Pages publication and (only for rows with new results) push-news.
# SEC fair access: User-Agent "SavageTracker Savtra12@gmail.com", 1 request/second in this job (the universal EDGAR pass uses
# the other 1/s of the 2/s budget); no SEC request while the financials (2/s), financials-fast or earnings-board jobs run;
# official sec.gov endpoints only; a REAL block (429, or a 403 confirmed by a control request to a known-good file) stops all SEC requests here,
# no retry: strike 1 of the Israel day holds 1 hour, strike 2+ holds 6 hours (sec-report-tool/financials/sec_hold.py). A 403 on a daily index
# that does not exist (control request 200) is a missing file, not a block.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd); cd "$ROOT"
STATE=${EARNINGS_LIVE_STATE:-/tmp/earnings-live}; mkdir -p "$STATE/board"
FEED="$STATE/feed.json"
MAX_MIN=${MAX_MIN:-320}                 # stay inside the 6-hour job limit, then hand off to a fresh run
T0=$(date +%s)
log() { echo "[earnings-live] $(date -u +%H:%M:%SZ) $*"; }

in_window() {   # every US trading day 10:00 -> 02:00 (next night), Israel time (scripts/earnings-live-window.cjs)
  node scripts/earnings-live-window.cjs
}
SEC_HOLD_PY=sec-report-tool/financials/sec_hold.py
held() {        # a real block is still in force (1h / 6h hold; an old plain-epoch hold file counts as 24h from its time)
  [ -f "$STATE/sec-hold" ] || return 1
  python3 "$SEC_HOLD_PY" check --dir "$STATE" >/dev/null
}
sec_block() {   # $1 = where the block was seen; writes the escalating hold and logs the strike line (cause/url from fast_layer's $SEC_BLOCK_OUT)
  local cause url; cause=$(jq -r '.cause // empty' "$STATE/sec-block.json" 2>/dev/null); url=$(jq -r '.url // empty' "$STATE/sec-block.json" 2>/dev/null)
  rm -f "$STATE/sec-block.json"
  python3 "$SEC_HOLD_PY" record --dir "$STATE" --cause "${cause:-403/429}" --url "${url:-$1}"
}
busy() {        # other SEC jobs: never overlap them (keeps the project total <= 2 requests/second)
  [ -n "${GITHUB_REPOSITORY:-}" ] || return 1
  gh run list -R "$GITHUB_REPOSITORY" --status in_progress --json workflowName,databaseId \
    --jq ".[] | select(.databaseId != ${GITHUB_RUN_ID:-0}) | .workflowName" 2>/dev/null | grep -Ex 'financials|financials-fast|earnings-board|company-profiles' || true
}

add_live_links() {   # report-links-live.json only when it exists or is tracked ("git add" of a missing path adds nothing at all)
  if [ -e report-links-live.json ] || git ls-files --error-unmatch report-links-live.json >/dev/null 2>&1; then git add -A -- report-links-live.json; fi
}

publish() {     # commit reports.json / financials shards on change; push without force; dispatch Pages + push-news
  git add reports.json financials/*.json 2>/dev/null
  add_live_links
  if git diff --cached --quiet; then log "no change"; return 0; fi
  local msg; msg="earnings-live: $(node -e "const s=require('$STATE/board/summary.json');const l=s.live||{};console.log((l.secApplied||0)+' SEC confirmations, '+(s.epsFilled||0)+' EPS, '+(s.revFilled||0)+' revenue')" 2>/dev/null || echo update)"
  local nl; nl=$(node -e "const s=require('$STATE/live/summary.json');console.log((s.new_slots||[]).length)" 2>/dev/null || echo 0)
  [ "$(cat scripts/live-links-mode.txt 2>/dev/null || echo off)" = write ] && [ "${nl:-0}" -gt 0 ] && msg="$msg, $nl live report links"
  git commit -q -m "$msg"
  local base pushed="" i; base=$(git rev-parse HEAD~1)
  for i in 1 2 3 4 5; do
    if git push -q origin HEAD:main; then pushed=1; break; fi
    sleep $((i * 5)); git fetch -q origin main
    if git rebase -q origin/main; then continue; fi
    git rebase --abort 2>/dev/null
    # Same file changed upstream: keep our shard files where upstream did not touch them, re-apply the board offline.
    local keep="$STATE/keep"; rm -rf "$keep"; mkdir -p "$keep"
    for f in $(git diff --name-only HEAD~1 HEAD -- financials/); do cp "$f" "$keep/$(basename "$f")"; done
    git reset -q --hard origin/main
    for f in "$keep"/*.json; do [ -e "$f" ] || continue; b=financials/$(basename "$f"); git diff --quiet "$base" origin/main -- "$b" && cp "$f" "$b"; done
    node scripts/earnings-board.cjs --live "$FEED" --apply-only --state "$STATE/board" || return 1
    # live report links: re-apply only the slots this round added onto the upstream overlay (add-only merge, no network)
    if [ -s "$STATE/live/added.json" ] && [ "$(cat scripts/live-links-mode.txt 2>/dev/null || echo off)" = write ]; then
      (cd sec-report-tool && python3 -m universal.live --apply-only --added "$STATE/live/added.json" --inventory universal/universe.json \
         --manifest ../report-links-all.json --shards ../report-links-all --live ../report-links-live.json --state "$STATE/live" --mode write) \
        || echo "::warning::earnings-live: could not re-apply live report links after a push race"
    fi
    git add reports.json financials/*.json 2>/dev/null; add_live_links; if git diff --cached --quiet; then log "already up to date"; return 0; fi
    git commit -q -m "$msg"; base=$(git rev-parse HEAD~1)
  done
  [ -n "$pushed" ] || { echo "::warning::earnings-live: push failed after 5 attempts"; return 1; }
  log "pushed: $msg"
  local after before n; after=$(git rev-parse HEAD); before=$(git rev-parse HEAD~1)
  gh workflow run pages-queued.yml --ref main || echo "::warning::could not dispatch Pages publication"
  n=$(node -e "const {execFileSync}=require('child_process');const s=(c)=>JSON.parse(execFileSync('git',['show',c+':reports.json'],{maxBuffer:1e9}));console.log(require('./scripts/push-news.cjs').alertReports(s('$before'),s('$after')).length)")
  log "alert-worthy report rows: $n"
  if [ "${n:-0}" -gt 0 ]; then gh workflow run push-news.yml --ref main -f before="$before" -f after="$after" || echo "::warning::could not dispatch push-news"; fi
}

iteration() {   # $1 = extra fast_layer args (catch-up), $2 = accessions to (re)process first
  git fetch -q origin main && git reset -q --hard origin/main
  cp .fast-layer-state.json "$STATE/fl-backup.json" 2>/dev/null || rm -f "$STATE/fl-backup.json"
  cp "$STATE/board/reparse-done.json" "$STATE/board/reparse-done.bak" 2>/dev/null || rm -f "$STATE/board/reparse-done.bak"
  local rc=0 a mode
  mode=$(tr -cd 'a-z' < scripts/live-links-mode.txt 2>/dev/null); [ "$mode" = dry ] || [ "$mode" = write ] || mode=off
  mkdir -p "$STATE/live"; cp "$STATE/live/state.json" "$STATE/live/state.bak" 2>/dev/null || rm -f "$STATE/live/state.bak"
  rm -f "$STATE/periodic.json"; rm -rf "$STATE/live/summary.json" "$STATE/live/added.json"
  local pargs=""; [ "$mode" = off ] || pargs="--periodic-out $STATE/periodic.json"
  for a in $(echo "${2:-}" | tr ',' ' '); do
    SEC_BLOCK_OUT="$STATE/sec-block.json" python3 sec-report-tool/financials/fast_layer.py --board-out "$FEED" --accession "$a" || rc=$?
    [ "$rc" -eq 2 ] && break
    sleep 1
  done
  # Board queue (written by earnings-board.cjs --live into $STATE/board/reparse.json): filings whose board row is
  # SEC-confirmed but still has no company EPS (empty or an Alpha Vantage fallback) are re-parsed once (Ori 4.12.2026).
  # Same SEC discipline as every call here: 1 request/second, fair-access UA, a real 403/429 stops the round.
  local rqf="$STATE/board/reparse.json" rqd="$STATE/board/reparse-done.json" acc
  if [ "$rc" -ne 2 ] && [ -s "$rqf" ]; then
    local arc
    for a in $(jq -r '.[]' "$rqf" 2>/dev/null); do
      arc=0
      SEC_BLOCK_OUT="$STATE/sec-block.json" python3 sec-report-tool/financials/fast_layer.py --board-out "$FEED" --accession "$a" || arc=$?
      [ "$arc" -eq 0 ] || rc=$arc
      [ "$arc" -eq 2 ] && break
      if [ "$arc" -eq 0 ]; then   # done only on exit 0: a transient failure is retried next round
        acc=$(echo "$a" | cut -d: -f2)
        [ -f "$rqd" ] || echo '{}' > "$rqd"
        jq --arg acc "$acc" --arg d "$(TZ=Asia/Jerusalem date +%F)" '. + {($acc): $d}' "$rqd" > "$rqd.tmp" && mv "$rqd.tmp" "$rqd"
      fi
      sleep 1
    done
  fi
  # shellcheck disable=SC2086
  [ "$rc" -eq 2 ] || SEC_BLOCK_OUT="$STATE/sec-block.json" python3 sec-report-tool/financials/fast_layer.py --board-out "$FEED" --board-ciks "$STATE/board/board-ciks.json" --budget-min 7 --max-filings 120 $pargs $1 || rc=$?
  if [ "$rc" -eq 2 ]; then sec_block fast_layer; echo "::warning::earnings-live: SEC access held (real 403/429 block) - no SEC requests from this job until the hold ends"; fi
  # Live 10-Q / 10-K report links (scripts/live-links-mode.txt: off | dry | write). off = no extra SEC request at all.
  if [ "$mode" != off ] && [ "$rc" -ne 2 ] && [ -s "$STATE/periodic.json" ]; then
    local lrc=0
    mkdir -p "$STATE/live"
    (cd sec-report-tool && python3 -m universal.live --detected "$STATE/periodic.json" --inventory universal/universe.json \
       --manifest ../report-links-all.json --shards ../report-links-all --live ../report-links-live.json \
       --state "$STATE/live" --mode "$mode" --budget-seconds 150 --max-filings 40) || lrc=$?
    if [ "$lrc" -eq 2 ]; then sec_block universal.live; echo "::warning::earnings-live: SEC access held (403/429) in universal.live - no SEC requests from this job until the hold ends"; fi
    [ "$lrc" -eq 3 ] && echo "::warning::earnings-live: live report links failed (nothing written)"
  fi
  [ -f "$FEED" ] || { log "no feed file"; return 0; }
  node scripts/earnings-board.cjs --live "$FEED" --state "$STATE/board" || { echo "::warning::earnings-live: board update failed"; return 0; }
  [ -f "$STATE/board/sec-hold" ] && sec_block earnings-board
  if ! publish; then   # not pushed: forget this round's processed filings so the next round redoes them
    [ -f "$STATE/fl-backup.json" ] && cp "$STATE/fl-backup.json" .fast-layer-state.json
    if [ -f "$STATE/board/reparse-done.bak" ]; then cp "$STATE/board/reparse-done.bak" "$STATE/board/reparse-done.json"; else rm -f "$STATE/board/reparse-done.json"; fi   # re-parse redone with the rest
    if [ -f "$STATE/live/state.bak" ]; then cp "$STATE/live/state.bak" "$STATE/live/state.json"; else rm -f "$STATE/live/state.json"; fi   # live links redone next round too
    git reset -q --hard origin/main
  fi
}

av_slot() { case "$1" in 14) echo 14 ;; 2) echo 02 ;; *) return 1 ;; esac; }   # Israel hour -> Alpha Vantage slot

av_tick() {     # Alpha Vantage calendar/actuals run of earnings-board at 14:00 and 02:00 Israel time (GitHub schedules get dropped)
  # 14:00 picks up the previous evening's after-close and the morning's pre-market results; 02:00 comes after most after-close
  # reports. Both fall on the same New York date (one 25-call quota). Only within the slot's own hour, so a chain that starts
  # later in the day never fires a missed slot (that budget belongs to the next run). Runs every day, outside the SEC window too.
  [ -n "${GITHUB_REPOSITORY:-}" ] || return 0
  local h d slot; h=$((10#$(TZ=Asia/Jerusalem date +%H))); d=$(TZ=Asia/Jerusalem date +%F)
  slot=$(av_slot "$h") || return 0
  [ "$(cat "$STATE/av-$slot" 2>/dev/null)" = "$d" ] && return 0
  echo "$d" > "$STATE/av-$slot"
  if gh workflow run earnings-board.yml --ref main -f av=true; then log "dispatched the $slot:00 Alpha Vantage earnings-board run"; else echo "::warning::could not dispatch earnings-board"; fi
}

# The run never ends on its own: it waits outside the window and hands off to a fresh run before the 6-hour job
# limit, so the chain does not depend on GitHub's (often dropped) schedules. The workflow gate keeps one chain only.
first=1
while :; do
  if [ $(( ($(date +%s) - T0) / 60 )) -ge "$MAX_MIN" ]; then echo "handoff=1" >> "${GITHUB_OUTPUT:-/dev/null}"; log "time limit - handing off to a new run"; break; fi
  av_tick
  if [ "${FORCE_ONCE:-}" = "1" ] || in_window; then
    if held; then log "SEC access held after a real 403/429 block - no SEC requests until the hold ends ($(python3 "$SEC_HOLD_PY" check --dir "$STATE"))"
    else
      b=$(busy); w=0
      while [ -n "$b" ] && [ "$w" -lt 4 ]; do sleep 60; w=$((w + 1)); b=$(busy); done   # short jobs: wait a little first
      if [ -n "$b" ]; then log "skipping this round, busy: $(echo $b)"
      else
        extra=""; acc=""
        [ "$first" = 1 ] && acc="${ACCESSION:-}"
        if [ "$(TZ=Asia/Jerusalem date +%H)" -ge 10 ] && [ "$(TZ=Asia/Jerusalem date +%H)" -lt 18 ] && [ "$(cat "$STATE/catchup-day" 2>/dev/null)" != "$(TZ=Asia/Jerusalem date +%F)" ]; then
          extra="--catchup 2 --budget-min 15 --max-filings 900"; TZ=Asia/Jerusalem date +%F > "$STATE/catchup-day"    # previous days from the EDGAR daily index, once a day
        fi
        iteration "$extra" "$acc"; first=0
      fi
    fi
  elif [ "$first" = 1 ]; then log "outside the window (US trading days 10:00-02:00 Israel time) - waiting"; first=0
  fi
  [ "${FORCE_ONCE:-}" = "1" ] && break
  # next 10-minute mark (+1 minute so the minute's filings are in the feed)
  now=$(date +%s); next=$(( (now / 600 + 1) * 600 + 60 )); sleep $(( next - now ))
done
exit 0
