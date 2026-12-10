#!/usr/bin/env python3
"""Fill company-profiles/ from official issuer submissions. SEC rules as in the workflow comment."""
from __future__ import annotations

import argparse
import hashlib
from urllib.error import HTTPError
import json
import os
import sys
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from extract import EXTRACTOR_VERSION, QUARTERLY_EXTRACTOR_VERSION, report_profile_text  # noqa: E402
from sec_http import HardStop, SecClient, TransientDefer  # noqa: E402
from inventory import load_rank_order, profile_path
from discovery import TICKERS, catalog_groups, get_json, resolve_profile, ticker_map  # noqa: E402
from translate import Translator  # noqa: E402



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
    p.add_argument("--no-translate", action="store_true")
    p.add_argument("--symbols", default="", help="Comma-separated symbol list (test/manual)")
    return p.parse_args(argv)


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
                raise TransientDefer("profile run budget",url)
            return super().get(url,timeout=min(timeout,remaining-1))

    client = BudgetClient()
    translator = None
    pause = None
    rc = 0
    want = {s.strip().upper() for s in args.symbols.split(",") if s.strip()}
    done = 0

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
        due = []
        for cik, syms in groups.items():
            if want and not want.intersection(syms):
                continue
            rec = checks.get(cik,{})
            # Recheck weekly. New issuers and not-yet-migrated aliases are always eligible.
            if not want and (rec.get("date") or "") > (now.date()-timedelta(days=1 if rec.get("state")=="translation_pending" else 7)).isoformat() and sorted(syms)==rec.get("symbols") and rec.get("state") in {"ready","no_usable_filing","translation_pending"}:
                continue
            due.append((cik,syms))
        due.sort(key=lambda x:(checks.get(x[0],{}).get("date",""),min(rank.get(s,10**9) for s in x[1]),x[0]))
        report["pending"] = len(due)
        if due and not args.no_translate and not args.dry_run:
            translator=Translator()
            try:
                translator.load()
            except Exception as e:
                report["last_error"] = f"Translator unavailable: {e}"
                translator=None
        # Existing schedule supplies this budget and the EDGAR shared lock. No workflow edits.
        for cik, syms in due:
            if done >= max(0,args.max_fetch) or time.monotonic()>=deadline:
                break
            keys = sorted(syms)
            files = {sym: load_json(profile_path(out_dir,sym)) for sym in keys}
            old = next((obj for obj in files.values() if obj and obj.get("short_en") and obj.get("short_he") and str(obj.get("cik") or cik)==cik),None)
            result = resolve_profile(client,cik,old,now.date(),report_profile_text)
            ready = False
            if result:
                body=result.pop("body",None)
                if body is not None:
                    result["doc_sha256"] = hashlib.sha256(body).hexdigest()
                    result["extracted_at"] = now_iso()
                    result["extractor"] = EXTRACTOR_VERSION if result["source_kind"] == "annual" else QUARTERLY_EXTRACTOR_VERSION
                    if translator:
                        try:
                            result["short_he"] = translator.translate(result["short_en"])
                            result["full_he"] = translator.translate(result["full_en"]) if result["full_en"] != result["short_en"] else result["short_he"]
                        except Exception as e:
                            report["last_error"] = f"{cik} translation: {e}"
                ready = bool(result.get("short_he") and result.get("full_he"))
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
                         "state":"ready" if ready else "translation_pending" if result else "no_usable_filing"}
            done += 1
            report["pending"] -= 1
            if not ready and result:
                # Retry translation on a future scheduled run; avoid a chain solely for an unavailable model.
                report["last_error"] = report["last_error"] or f"{cik}: translation pending"
    except HardStop as e:
        pause=(datetime.now(timezone.utc)+timedelta(hours=24)).strftime("%Y-%m-%dT%H:%M:%SZ")
        report["last_error"]=str(e)
        rc=20
    except (HTTPError,TransientDefer) as e:
        report["last_error"]=str(e)
        # Leave the unfinished issuer for the next cron, rather than an immediate retry loop.
        rc=10
        report["deferred"]=report["pending"]
        report["pending"]=0
    if not args.dry_run:
        state["checks"]=checks
        if state != (load_json(state_path) or {}):
            write_json(state_path,state)
        report["filled"] = sum(1 for p in out_dir.glob("*.json") if not p.name.startswith("_") and (load_json(p) or {}).get("short_en"))
        write_json(status_path(out_dir), {"updated":now_iso(),"hard_stop_until":pause,**report})
    print(json.dumps(report,ensure_ascii=False))
    return rc


if __name__ == "__main__":
    sys.exit(main())
