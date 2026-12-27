#!/usr/bin/env python3
"""Fill company-profiles/ from official issuer submissions. SEC rules as in the workflow comment."""
from __future__ import annotations

import argparse
import hashlib
from urllib.error import HTTPError
import json
import os
import re
import sys
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path
from itertools import zip_longest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from canada import AIF_EXTRACTOR_VERSION  # noqa: E402
from extract import EXTRACTOR_VERSION, QUARTERLY_EXTRACTOR_VERSION, report_profile_text  # noqa: E402
from foreign import CROSS_REFERENCE_EXTRACTOR_VERSION  # noqa: E402
from sec_http import HardStop, SecClient, TransientDefer  # noqa: E402
from structural import INDEXED_ITEM1_EXTRACTOR_VERSION  # noqa: E402
from inventory import load_rank_order, profile_path
from discovery import TICKERS, catalog_groups, get_json, resolve_profile, ticker_map  # noqa: E402



def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def load_json(path: Path):
    if not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def write_json(path: Path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    tmp.replace(path)


def status_path(out_dir: Path) -> Path:
    return out_dir / "status.json"


def parse_args(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument("--root", default=str(ROOT))
    p.add_argument("--out", default="")
    p.add_argument("--budget-sec", type=int, default=int(os.environ.get("COMPANY_PROFILES_BUDGET_SEC", "1500")))
    p.add_argument("--max-fetch", type=int, default=int(os.environ.get("COMPANY_PROFILES_MAX_FETCH", "250")))
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--no-translate", action="store_true", help=argparse.SUPPRESS)  # compatibility; all output is English
    p.add_argument("--symbols", default="", help="Comma-separated symbol list (test/manual)")
    return p.parse_args(argv)


class BudgetReached(Exception):
    """The local time budget expired, not a signal that SEC is unavailable."""


def filing_hints(root, groups, today):
    """Use new verified app links to prioritize discovery; SEC still verifies each source."""
    data = load_json(root / "report-links-live.json") or {}
    rows = data.get("symbols") if data.get("schema_version") == 1 else None
    if not isinstance(rows, dict):
        return {}
    hints = {}
    slots = {f"{y}-{x}" for y in (today.year-1,today.year,today.year+1) for x in ("FY","Q1","Q2","Q3","Q4")}
    for sym, row in rows.items():
        if not isinstance(row, dict):
            continue
        cik = str(row.get("cik", "")).lstrip("0")
        if sym not in groups.get(cik, ()):
            continue
        entries = row.get("ledger")
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            url, filed = entry.get("url", ""), entry.get("filing_date", "")
            if not isinstance(url, str) or not isinstance(filed, str):
                continue
            m = re.fullmatch(r"https://www[.]sec[.]gov/Archives/edgar/data/([0-9]+)/([0-9]{18})/[a-zA-Z0-9_.-]+[.]html?", url)
            if not m or m[1] != cik or entry.get("slot") not in slots:
                continue
            try:
                age = (today - datetime.fromisoformat(filed).date()).days
            except ValueError:
                continue
            if 0 <= age <= 220 and re.fullmatch(r"\d{4}-\d{2}-\d{2}", filed):
                hints.setdefault(cik, set()).add(f"{filed}:{m[2]}")
    return {cik: sorted(entries) for cik, entries in hints.items()}


def main(argv=None):
    args = parse_args(argv)
    root = Path(args.root)
    out_dir = Path(args.out) if args.out else root / "company-profiles"
    status = load_json(status_path(out_dir)) or {}
    now = datetime.now(timezone.utc)
    if (status.get("hard_stop_until") or "") > now_iso():
        print(json.dumps({"hard_stop": True, "until": status["hard_stop_until"]}))
        return 20
    catalog = load_json(root / "securities-us.json")
    if not catalog or catalog.get("f") != ["sym", "name", "etf"] or not catalog.get("d"):
        print("Missing or invalid US catalog", file=sys.stderr)
        return 21
    state_path = out_dir / "_discovery.json"
    state = load_json(state_path) or {}
    checks = state.get("checks", {})
    report = {"filled_this_run":0,"pending":0,"unmatched_symbols":0,"last_error":""}
    deadline = time.monotonic() + max(30, args.budget_sec)

    class BudgetClient(SecClient):
        def get(self,url,timeout=45):
            remaining = deadline-time.monotonic()
            if remaining < 3:
                raise BudgetReached(url)
            return super().get(url,timeout=min(timeout,remaining-1))

    client = BudgetClient()
    pause = None
    rc = 0
    want = {s.strip().upper() for s in args.symbols.split(",") if s.strip()}
    done = 0
    remaining = None

    try:
        stamp = state.get("map_date")
        raw = state.get("map")
        if not raw or stamp != now.date().isoformat():
            raw = get_json(client,TICKERS)
            mapping = ticker_map(raw)
            state.update(map=raw,map_date=now.date().isoformat())
        else:
            mapping = ticker_map(raw)
        groups, report["unmatched_symbols"] = catalog_groups(catalog,mapping)
        checks = {cik: obs for cik,obs in checks.items() if cik in groups}
        rank = {sym:i for i,sym in enumerate(load_rank_order(root / "mcap-rank.json"))}
        hints = filing_hints(root, groups, now.date())
        aif_repairs, fresh, backlog = [], [], []
        for cik, syms in groups.items():
            if want and not want.intersection(syms):
                continue
            rec = checks.get(cik,{})
            if rec.get("state") == "ready" and rec.get("source_kind") == "annual" and rec.get("aif_extractor") == 1:
                existing_aifs = [load_json(profile_path(out_dir, sym)) or {} for sym in syms]
                if any(p.get("source_section") == "annual_information_form" and p.get("aif_extractor") == 1
                       and str(p.get("cik")) == cik for p in existing_aifs):
                    aif_repairs.append((cik,syms))
                    continue
            token = hints.get(cik, [])
            newly_linked = bool(set(token) - set(rec.get("filings") or ()))
            migrated = rec.get("annual_extractor") == EXTRACTOR_VERSION and rec.get("language") == "en"
            if rec.get("state") == "no_usable_filing" or rec.get("source_kind") == "quarterly":
                migrated = migrated and rec.get("quarterly_extractor") == QUARTERLY_EXTRACTOR_VERSION
            recently_checked = (rec.get("date") or "") > (now.date()-timedelta(days=7)).isoformat()
            aif_due = rec.get("state") == "no_usable_filing" and rec.get("aif_extractor") != AIF_EXTRACTOR_VERSION
            indexed_item1_due = rec.get("state") == "no_usable_filing" and rec.get("indexed_item1_extractor") != INDEXED_ITEM1_EXTRACTOR_VERSION
            foreign_due = rec.get("state") == "no_usable_filing" and rec.get("foreign_reference_extractor") != CROSS_REFERENCE_EXTRACTOR_VERSION
            if not want and recently_checked and migrated and not newly_linked and not aif_due and not indexed_item1_due and not foreign_due and sorted(syms)==rec.get("symbols") and rec.get("state") in {"ready","no_usable_filing"}:
                continue
            (fresh if newly_linked else backlog).append((cik,syms))
        order = lambda x:(checks.get(x[0],{}).get("date",""),min(rank.get(s,10**9) for s in x[1]),x[0])
        fresh.sort(key=order)
        backlog.sort(key=order)
        # Interleave newly linked filings with the backlog so neither can starve.
        due = sorted(aif_repairs,key=order) + [item for pair in zip_longest(fresh, backlog) for item in pair if item is not None]
        # If a one-issuer budget paused a run, begin with its first remaining issuer.
        resume = state.get("resume_cik") if not want else None
        if resume:
            i = next((i for i, item in enumerate(due) if item[0] == resume), None)
            if i is not None:
                due.insert(0 if i < len(aif_repairs) else len(aif_repairs), due.pop(i))
        remaining = 0
        report["pending"] = len(due)
        # Existing schedule supplies this budget and the EDGAR shared lock.
        for i, (cik, syms) in enumerate(due):
            remaining = i
            if done >= max(0,args.max_fetch) or time.monotonic()>=deadline:
                break
            keys = sorted(syms)
            files = {sym: load_json(profile_path(out_dir,sym)) for sym in keys}
            old = next((obj for obj in files.values() if obj and obj.get("short_en") and str(obj.get("cik") or cik)==cik),None)
            result = resolve_profile(client,cik,old,now.date(),report_profile_text)
            ready = False
            if result:
                body=result.pop("body",None)
                if body is not None:
                    result["doc_sha256"] = hashlib.sha256(body).hexdigest()
                    result["extracted_at"] = now_iso()
                    result["extractor"] = EXTRACTOR_VERSION if result["source_kind"] == "annual" else QUARTERLY_EXTRACTOR_VERSION
                result["language"] = "en"
                result.pop("short_he", None)
                result.pop("full_he", None)
                ready = bool(result.get("short_en", "").strip() and result.get("full_en", "").strip())
                result.pop("index",None)
                result.pop("item_text",None)
                result.pop("paragraphs",None)
                if ready and not args.dry_run:
                    for sym in keys:
                        obj={**result,"symbol":sym}
                        if obj != files[sym]:
                            write_json(profile_path(out_dir,sym),obj)
                            report["filled_this_run"] += 1
            checks[cik]={"date":now.date().isoformat(),"symbols":keys,"ready":ready,
                         "annual_extractor":EXTRACTOR_VERSION,"quarterly_extractor":QUARTERLY_EXTRACTOR_VERSION,
                         "language":"en","filings":hints.get(cik, []),
                         "source_kind":result["source_kind"] if ready else None,
                         "state":"ready" if ready else "no_usable_filing"}
            checks[cik]["aif_extractor"] = AIF_EXTRACTOR_VERSION
            checks[cik]["indexed_item1_extractor"] = INDEXED_ITEM1_EXTRACTOR_VERSION
            checks[cik]["foreign_reference_extractor"] = CROSS_REFERENCE_EXTRACTOR_VERSION
            remaining = i+1
            done += 1
            report["pending"] -= 1
            if args.dry_run and result:
                report["extractable_this_run"] = report.get("extractable_this_run", 0) + len(keys)
        if report["pending"]:
            report["deferred"] = report["pending"]
    except BudgetReached as e:
        report["last_error"] = f"Local profile budget exhausted before {e}"
        report["deferred"] = report["pending"]
        # Keep pending positive for the existing automatic self-chain.
    except HardStop as e:
        pause=(datetime.now(timezone.utc)+timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
        report["last_error"]=str(e)
        rc=20
    except (HTTPError,TransientDefer) as e:
        report["last_error"]=str(e)
        # Leave the unfinished issuer for the next cron, rather than an immediate retry loop.
        rc=10
        report["deferred"]=report["pending"]
    if not args.dry_run:
        state["checks"]=checks
        if not want and remaining is not None:
            state["resume_cik"] = due[remaining][0] if remaining < len(due) else None
        if state != (load_json(state_path) or {}):
            write_json(state_path,state)
        report["filled"] = sum(1 for p in out_dir.glob("*.json") if not p.name.startswith("_") and (load_json(p) or {}).get("short_en"))
        write_json(status_path(out_dir), {"updated":now_iso(),"hard_stop_until":pause,**report})
    print(json.dumps(report,ensure_ascii=False))
    return rc


if __name__ == "__main__":
    sys.exit(main())
