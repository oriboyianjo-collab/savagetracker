#!/usr/bin/env python3
"""Plan and validate unattended ETF holdings refreshes against the app's public catalog.

The existing scheduled job calls this from its legacy adapter entry point.
New fetch/validation and reporting are Python, without account or portfolio data.
"""
import argparse
import csv
import datetime as dt
import json
import http.cookiejar
import io
import math
import re
import sys
import urllib.request
import urllib.parse
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from html.parser import HTMLParser
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
TICKER = re.compile(r"[A-Z0-9][A-Z0-9.\-]{0,11}\Z")
INVS = {"QQQ": "46090E103", "QQQM": "46138G649"}
# Explicit identities for the first wave. A similar fund name is not proof of
# an issuer, ticker identity, publication window, or supported exposure model.
FIRST_WAVE = {"QQQ": "invesco", "QQQM": "invesco", "SPY": "ssga",
              "ARKK": "ark", "VOO": "vanguard-monthly", "SMH": "vaneck"}
# Explicit, tested direct-equity issuer batches. Bond/derivative/multi-asset ETFs
# are not admitted by product-directory membership alone.
WAVE_TWO = {**dict.fromkeys(('ARKG','ARKQ','ARKX'),'ark'),
            **dict.fromkeys(('DIA','MDY','SPYM','SPYG','SPYV','SPSM'),'ssga'),
            **dict.fromkeys(('IVV','IWM','IWF','IWD','IJR','IJH','IWB','IWR'),'ishares')}
# Floors leave room for portfolio changes but reject previews at rollout.
WAVE_TWO_MIN = {"ARKG":20,"ARKQ":20,"ARKX":20,"DIA":28,"MDY":350,"SPYM":470,"SPYG":110,"SPYV":350,"SPSM":500,
                "IVV":470,"IWM":1200,"IWF":240,"IWD":650,"IJR":500,"IJH":350,"IWB":750,"IWR":650}
# Only domestic sleeves that passed full-file and all-row security checks.
ISHARES_DOMESTIC = {
    'HDV': ('239563', 'iShares Core High Dividend ETF', 55),
    'ILCG': ('239580', 'iShares Morningstar Growth ETF', 270),
    'ILCV': ('239581', 'iShares Morningstar Value ETF', 310),
    'IMCG': ('239583', 'iShares Morningstar Mid-Cap Growth ETF', 210),
    'IMCV': ('239584', 'iShares Morningstar Mid-Cap Value ETF', 220),
    'IVW': ('239725', 'iShares S&P 500 Growth ETF', 120),
    'MTUM': ('251614', 'iShares MSCI USA Momentum Factor ETF', 100),
    'QUAL': ('256101', 'iShares MSCI USA Quality Factor ETF', 100),
    'SUSA': ('239692', 'iShares ESG Optimized MSCI USA ETF', 160),
    'USMV': ('239695', 'iShares MSCI USA Min Vol Factor ETF', 140),
}
ISHARES_MARKETS = {'NASDAQ', 'NYSE', 'TXE', 'Nyse Mkt Llc', 'Cboe BZX'}
NAMES = {"QQQ": "Invesco QQQ Trust, Series 1", "QQQM": "Invesco NASDAQ 100 ETF"}
HOLD = {"DRNZ": "complete-daily-issuer-source-unverified", "PRAM": "derivative-exposure-not-mapped"}
# Conservative: only verified daily families are judged on a daily date.
DAILY = {"invesco", "ssga", "ishares", "ishares-domestic", "roundhill", "defiance", "ark", "vaneck"}
SEC_TYPES = {"COM", "ADR", "DRNY"}
MONTHLY = {"vanguard-monthly"}
VANGUARD = "https://investor.vanguard.com/vmf/api/VOO/portfolio-holding/stock"
REX_DRNZ = "https://www.rexshares.com/drnz/"
VANECK = "https://www.vaneck.com/us/en/investments/semiconductor-etf-smh/downloads/holdings/"
NON_STOCK_TYPES = {"IFUT", "CURR", "CURRCOL", "MMT", "UCURR", "SYN"}


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def date(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return None
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        return None


def last_expected(now, holidays):
    """Allow through 11 ET for the prior completed US business day's file.

    Before that window require only the preceding business day's snapshot. This
    is a monitoring threshold, not a forged source date or valuation market day.
    """
    us = now.astimezone(ZoneInfo("America/New_York"))
    d = us.date()
    def prev(day):
        day -= dt.timedelta(days=1)
        while day.weekday() >= 5 or day in holidays:
            day -= dt.timedelta(days=1)
        return day
    p = prev(d)
    return prev(p) if us.hour < 11 and d.weekday() < 5 and d not in holidays else p


def catalog(root):
    us = read(root / "securities-us.json")
    rows = [{"market": "US", "symbol": r[0], "securityId": r[0]} for r in us["d"] if r[2] == 1]
    if len({r["securityId"] for r in rows}) != len(rows):
        raise ValueError("non-unique US ETF identity in catalog")
    return {"US": us["date"]}, rows


def plan(root, builtin, extras):
    dates, etfs = catalog(root)
    us = {r["symbol"] for r in etfs if r["market"] == "US"}
    # Keep the prior explicit roster (including newly listed funds pending the
    # next directory build) but do not make arbitrary names into issuer matches.
    roster = dict.fromkeys(extras, "")
    roster.update(builtin)
    for ticker in ("DRNZ", "PRAM"):
        if ticker in roster:
            roster[ticker] = None  # known access/exposure gaps, not blind vendor probes
    roster.update({t: a for t, a in {**FIRST_WAVE, **WAVE_TWO}.items() if t in us})
    roster.update({t: "ishares-domestic" for t in ISHARES_DOMESTIC if t in us})
    return {"catalogAsOf": dates, "catalog": etfs, "roster": roster}


def invesco_url(ticker):
    return (f"https://dng-api.invesco.com/cache/v1/accounts/en_US/shareclasses/{INVS[ticker]}"
            "/holdings/fund?idType=cusip&interval=monthly&productType=ETF")


def invesco_parse(ticker, payload):
    if payload.get("cusip") != INVS[ticker]:
        raise ValueError("fund identity mismatch")
    asof = payload.get("effectiveDate")
    if not date(asof) or payload.get("effectiveBusinessDate") != asof:
        raise ValueError("missing or conflicting issuer dates")
    raw = payload.get("holdings")
    if not isinstance(raw, list) or len(raw) != payload.get("totalNumberOfHoldings") or not 85 <= len(raw) <= 140:
        raise ValueError("preview, truncated or unexpected Invesco file")
    rows = []
    for row in raw:
        typ = row.get("securityTypeCode")
        if typ in NON_STOCK_TYPES:
            continue
        if typ not in SEC_TYPES:
            raise ValueError("unrecognized line class")
        s, n, w = (row.get(k) for k in ("ticker", "issuerName", "percentageOfTotalNetAssets"))
        if not isinstance(s, str) or not TICKER.fullmatch(s) or not isinstance(n, str) or not n.strip() or not weight(w):
            raise ValueError("invalid listed line")
        rows.append([s, n.strip(), round(w, 4)])
    if not 90 <= len(rows) <= 110 or len({r[0] for r in rows}) != len(rows) or not 95 <= sum(r[2] for r in rows) <= 103:
        raise ValueError("incomplete equity weights or duplicated ticker")
    rows.sort(key=lambda r: (-r[2], r[0]))
    return {"adapter": "invesco", "issuer": "Invesco", "src": invesco_url(ticker),
            "asOf": asof, "name": NAMES[ticker], "n": len(rows), "rows": rows}


def weight(w):
    return type(w) in (int, float) and math.isfinite(w) and 0 < w <= 100


def read_url(url, opener=None, limit=2*1024*1024):
    request = urllib.request.Request(url, headers={"User-Agent": "SavageTracker holdings", "Accept": "*/*"})
    opening = opener.open if opener else urllib.request.urlopen
    with opening(request, timeout=12) as response:
        final, first = urllib.parse.urlparse(response.geturl()), urllib.parse.urlparse(url)
        if final.scheme != "https" or final.netloc != first.netloc or final.path != first.path:
            raise ValueError("unexpected issuer redirect")
        raw = response.read(limit+1)
    if len(raw) > limit:
        raise ValueError("oversize issuer response")
    return raw


def fetch_invesco(ticker):
    return invesco_parse(ticker, json.loads(read_url(invesco_url(ticker))))


def issuer_snapshot(adapter, issuer, source, name, asof, rows):
    if not date(asof) or len({r[0] for r in rows}) != len(rows):
        raise ValueError("missing date or duplicate issuer ticker")
    rows.sort(key=lambda r: (-r[2], r[0]))
    snapshot = {"adapter": adapter, "issuer": issuer, "src": source, "asOf": asof,
                "name": name, "n": len(rows), "rows": rows}
    if adapter in MONTHLY:
        snapshot["cadence"] = "monthly"
    return snapshot


def equity_symbols(root):
    rows = read(root / "securities-us.json")["d"]
    counts = Counter(str(r[0]).replace("-", ".") for r in rows)
    return {str(r[0]).replace("-", ".") for r in rows
            if r[2] == 0 and counts[str(r[0]).replace("-", ".")] == 1}


def ishares_domestic_url(ticker):
    return f"https://www.ishares.com/us/products/{ISHARES_DOMESTIC[ticker][0]}/x/latest-holdings.csv"


def ishares_domestic_parse(ticker, raw, known):
    _, name, minimum = ISHARES_DOMESTIC[ticker]
    sheet = list(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
    if not sheet or len(sheet[0]) != 1 or sheet[0][0].strip() != name:
        raise ValueError("iShares fund identity mismatch")
    hi = next((i for i, row in enumerate(sheet) if row and row[0] == "Ticker"), -1)
    if hi < 2:
        raise ValueError("missing iShares holdings header")
    headers = sheet[hi]
    if len(set(headers)) != len(headers):
        raise ValueError("ambiguous iShares holdings header")
    fields = {k:headers.index(k) for k in ("Ticker", "Name", "Asset Class", "Exchange", "Market Currency")}
    w = next((headers.index(k) for k in ("Weight (%)", "Market Weight") if k in headers), None)
    if w is None:
        raise ValueError("missing iShares portfolio weight")
    stamps = [r[1] for r in sheet[:hi] if len(r) == 2 and r[0] == "Fund Holdings as of"]
    if len(stamps) != 1:
        raise ValueError("missing or ambiguous iShares holdings date")
    day = dt.datetime.strptime(stamps[0], "%b %d, %Y").date().isoformat()
    out = []
    for r in sheet[hi+1:]:
        if not r or not any(r):
            break
        if len(r) != len(headers):
            raise ValueError("truncated iShares holdings row")
        if r[fields["Asset Class"]] != "Equity":
            continue
        n = r[fields["Name"]].strip()
        value = float(r[w].replace(",", ""))
        if value == 0:
            continue
        sym = re.sub(r"[ -]", ".", r[fields["Ticker"]].strip())
        if (not n or not weight(value) or not TICKER.fullmatch(sym) or sym not in known
            or r[fields["Exchange"]] not in ISHARES_MARKETS or r[fields["Market Currency"]] != "USD"):
            raise ValueError("unmapped iShares equity identity or weight")
        out.append([sym, n, value])
    if len(out) < minimum or not 95 <= sum(r[2] for r in out) <= 103:
        raise ValueError("incomplete iShares equity file")
    return issuer_snapshot("ishares-domestic", "iShares", ishares_domestic_url(ticker), name, day, out)


def vanguard_parse(pages):
    all_rows, asof, count = [], None, None
    for i, page in enumerate(pages):
        start = 1+500*i
        link = urllib.parse.urlparse(page.get("self", {}).get("href", ""))
        if (link.netloc != "api.vanguard.com" or link.path != "/rs/ire/01/ind/fund/VOO/portfolio-holding/stock"
                or urllib.parse.parse_qs(link.query).get("start") != [str(start)]):
            raise ValueError("Vanguard identity or page start mismatch")
        this_date = str(page.get("asOfDate", ""))[:10]
        asof = asof or this_date
        count = count or page.get("size")
        part = page.get("fund", {}).get("entity")
        if this_date != asof or page.get("size") != count or not isinstance(part, list) or not part:
            raise ValueError("Vanguard pagination dates or counts disagree")
        if bool(page.get("next")) != (i<len(pages)-1):
            raise ValueError("Vanguard incomplete pagination")
        for line in part:
            t, n, w = line.get("ticker"), line.get("longName"), float(line.get("percentWeight", "nan"))
            # Vanguard spells US class tickers with a space (e.g. BRK B).
            if isinstance(t, str) and re.fullmatch(r"[A-Z]{1,5} [A-Z]", t):
                t = t.replace(" ", ".")
            if (not isinstance(t, str) or not TICKER.fullmatch(t) or not isinstance(n,str) or not n.strip()
                    or not weight(w) or str(line.get("asOfDate", ""))[:10] != asof):
                raise ValueError("invalid Vanguard stock row")
            all_rows.append([t,n.strip(),round(w,4)])
    if not 480 <= len(all_rows) <= 550 or len(all_rows) != count or not 95 <= sum(r[2] for r in all_rows) <= 101:
        raise ValueError("incomplete Vanguard equity weights")
    return issuer_snapshot("vanguard-monthly", "Vanguard", VANGUARD, "Vanguard S&P 500 ETF", asof, all_rows)


def fetch_vanguard(_ticker):
    first = json.loads(read_url(VANGUARD))
    pages = [first]
    if first.get("next"):
        # Validate identity in parser; do not follow the response's non-HTTPS link.
        pages.append(json.loads(read_url(VANGUARD+"?start=501&count=500")))
    return vanguard_parse(pages)


def vaneck_parse(raw):
    ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(io.BytesIO(raw)) as book:
        def xml(name):
            if book.getinfo(name).file_size > 2*1024*1024:
                raise ValueError("oversize workbook member")
            return ET.fromstring(book.read(name))
        sheet = xml("xl/workbook.xml").find("s:sheets/s:sheet",ns)
        key = re.fullmatch(r"SMH_asof_(\d{8})",sheet.get("name","") if sheet is not None else "")
        if not key:
            raise ValueError("VanEck workbook fund identity mismatch")
        shared = ["".join(si.itertext()) for si in xml("xl/sharedStrings.xml").findall("s:si",ns)] if "xl/sharedStrings.xml" in book.namelist() else []
        def values(row):
            out = {}
            for cell in row.findall("s:c",ns):
                col = re.match(r"[A-Z]+",cell.get("r", ""))
                if not col: continue
                v = cell.findtext("s:v",default="",namespaces=ns)
                typ = cell.get("t")
                if typ == "s": v = shared[int(v)]
                if typ == "inlineStr": v = "".join(cell.find("s:is",ns).itertext())
                out[col.group()] = v.strip()
            return out
        grid = [values(row) for row in xml("xl/worksheets/sheet1.xml").findall("s:sheetData/s:row",ns)]
    hdr_at = next((i for i,r in enumerate(grid) if r.get("B")=="Ticker" and r.get("C")=="Holding Name" and r.get("F")=="Asset Class" and r.get("I")=="% of Net Assets"),None)
    if hdr_at is None or not grid or not grid[0].get("A","").startswith("Daily Holdings (%)"):
        raise ValueError("not the US full holdings workbook")
    asof = dt.datetime.strptime(grid[0]["A"].split()[-1],"%m/%d/%Y").date().isoformat()
    if asof.replace("-","") != key[1]:
        raise ValueError("VanEck workbook date mismatch")
    stocks = []
    for line in grid[hdr_at+1:]:
        if not line.get("A", "").isdigit(): continue
        kind = line.get("F")
        if kind in ("Cash","Cash Bal"): continue
        t,n,w = line.get("B", ""),line.get("C", ""),line.get("I", "")
        if kind != "Stock" or not TICKER.fullmatch(t) or not n or not w.endswith("%") or not weight(float(w[:-1])):
            raise ValueError("invalid VanEck holdings line")
        stocks.append([t,n,float(w[:-1])])
    if not 24 <= len(stocks) <= 27 or not 97 <= sum(r[2] for r in stocks) <= 101:
        raise ValueError("incomplete VanEck holdings file")
    return issuer_snapshot("vaneck", "VanEck", VANECK, "VanEck Semiconductor ETF", asof, stocks)


def fetch_vaneck(_ticker):
    # The public endpoint sets its ordinary region cookies on redirects.
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    return vaneck_parse(read_url(VANECK, opener))


PY_ADAPTERS = {"invesco": fetch_invesco, "vanguard-monthly": fetch_vanguard, "vaneck": fetch_vaneck}


class RexTopTen(HTMLParser):
    """Read only the issuer's explicitly scoped top-ten table."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack, self.rows, self.dates = [], [], []
        self.found = 0

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag != "div": return
        if a.get("id") == "top-ten-holdings":
            self.found += 1
            self.stack.append(("table", []))
        elif self.stack:
            classes = set(a.get("class", "").split())
            key = next((x for x in ("as_of_date", "t-row", "t-col") if x in classes), "other")
            self.stack.append((key, []))

    def handle_data(self, text):
        if self.stack and self.stack[-1][0] in ("as_of_date", "t-col"):
            self.stack[-1][1].append(text)

    def handle_endtag(self, tag):
        if tag != "div" or not self.stack: return
        key, value = self.stack.pop()
        if key == "t-col" and self.stack and self.stack[-1][0] == "t-row":
            self.stack[-1][1].append(" ".join(" ".join(value).split()))
        elif key == "t-row": self.rows.append(value)
        elif key == "as_of_date": self.dates.append("".join(value).strip())


def rex_top_ten_parse(raw):
    if not re.search(r"<title>[^<]*\bDRNZ\b[^<]*</title>", raw, re.I) or not re.search(r"\b761562503\b", raw):
        raise ValueError("REX fund identity mismatch")
    parser = RexTopTen(); parser.feed(raw); parser.close()
    if parser.found != 1 or parser.stack or len(parser.dates) != 1 or len(parser.rows) != 11:
        raise ValueError("REX did not return exactly ten holdings and a date")
    if parser.rows[0] != ["Symbol", "Name", "Security Identifier", "Weighting", "Net Value", "Shares Held"]:
        raise ValueError("unexpected REX holdings columns")
    asof = dt.datetime.strptime(parser.dates[0], "As of %m/%d/%Y").date().isoformat()
    rows = []
    for row in parser.rows[1:]:
        if len(row) != 6: raise ValueError("incomplete REX row")
        t, n, _ident, pct, _value, _shares = row
        if not re.fullmatch(r"[A-Z0-9][A-Z0-9.\-]{0,11}(?: [A-Z]{1,4})?", t) or not n or not re.fullmatch(r"\d{1,2}(?:\.\d+)?%", pct):
            raise ValueError("invalid REX holding")
        w = float(pct[:-1])
        if not weight(w): raise ValueError("invalid REX weight")
        rows.append([t,n,w])  # display only; never guess international exchange identities
    if not 0 < sum(r[2] for r in rows) <= 100:
        raise ValueError("invalid REX top-ten aggregate weight")
    return issuer_snapshot("rex-top-ten", "REX Shares", REX_DRNZ, "REX Drone ETF", asof, rows)


def validate(candidate, old, today):
    if not isinstance(candidate, dict):
        return "no-file"
    day = date(candidate.get("asOf"))
    if not day or day > today:
        return "invalid-as-of"
    if old and date(old.get("asOf")) and day < date(old["asOf"]):
        return "backward-date"
    if not re.match(r"^https://[^ /]+/", candidate.get("src", "")) or not candidate.get("issuer") or not candidate.get("adapter"):
        return "unverified-source"
    rows = candidate.get("rows")
    if not isinstance(rows, list) or not rows or len(rows) != candidate.get("n") or any(
        not isinstance(r, list) or len(r) != 3 or not isinstance(r[0], str) or not isinstance(r[1], str)
        or not (r[0] or r[1]) or not weight(r[2]) for r in rows):
        return "invalid-rows"
    if old and old.get("adapter") == candidate["adapter"] and old.get("rows") and date(old.get("asOf")):
        prior = old["rows"]
        if (len(prior) >= 10 and len(rows) < len(prior) * 0.65
                or sum(r[2] for r in rows) < sum(r[2] for r in prior) * 0.65):
            return "suspect-partial"
    return None


def wave_two_fault(ticker, candidate, today):
    if not candidate or ticker not in WAVE_TWO and ticker not in ISHARES_DOMESTIC:
        return None
    adapter = WAVE_TWO.get(ticker, "ishares-domestic")
    if candidate["adapter"] != adapter:
        return "wrong-issuer-batch-adapter"
    if (today-date(candidate["asOf"])).days > 7:
        return "outside-issuer-batch-max-age"
    rows = candidate["rows"]
    minimum = WAVE_TWO_MIN[ticker] if ticker in WAVE_TWO_MIN else ISHARES_DOMESTIC[ticker][2]
    if len(rows) < minimum or not 95 <= sum(r[2] for r in rows) <= 103:
        return "incomplete-issuer-batch-file"
    return None


def finalize(p, previous, candidates, attempted, expected, today, details=None, partial=None):
    funds = dict(previous)
    errors = dict(details or {})
    for ticker in attempted:
        candidate = candidates.get(ticker)
        fault = validate(candidate, previous.get(ticker), today) or wave_two_fault(ticker, candidate, today)
        if fault:
            errors.setdefault(ticker, fault)
            if ticker == "NCLD" and errors[ticker] == "swap-mapping-rejected" and ticker in funds:
                funds[ticker] = {**funds[ticker], "stale": True, "mappingIssue": "NCLD swap mapping rejected"}
        else:
            funds[ticker] = candidate
            errors.pop(ticker, None)
    counts = {"US": Counter()}
    entries = {}
    for entry in p["catalog"]:
        market, symbol = entry["market"], entry["symbol"]
        fund = funds.get(symbol) if market == "US" else None
        rostered = market == "US" and symbol in p["roster"]
        adapter = (fund or {}).get("adapter") or (p["roster"].get(symbol) if rostered else None)
        asof = (fund or {}).get("asOf")
        daily = adapter in DAILY
        if fund and not date(asof):
            status = "unknown-date"
        elif fund and (fund.get("stale") or (daily and date(asof) < expected) or (adapter in MONTHLY and (today-date(asof)).days > 40)):
            status = "stale"
        elif fund:
            status = "dated-issuer" if daily else "dated-monthly-issuer" if adapter in MONTHLY else "dated-cadence-unverified"
        elif symbol in HOLD and market == "US":
            status = HOLD[symbol]
        elif rostered:
            status = "missing-issuer-file"
        else:
            status = "not-in-refresh-batch"
        counts[market][status] += 1
        if rostered or fund:
            entries[f"{market}:{entry['securityId']}"] = {"status": status, "asOf": asof, "adapter": adapter or None,
                                                         "refreshError": errors.get(symbol)}
    report = {"version": 1, "checkedOn": today.isoformat(), "expectedDailyAsOf": expected.isoformat(),
              "catalogAsOf": p["catalogAsOf"], "counts": counts, "tracked": entries,
              "displayOnly": {"US:DRNZ": {"kind": "issuer-top-ten", "asOf": partial.get("asOf")}} if partial else {},
              "outsideCatalog": sorted(set(p["roster"]) - {r["symbol"] for r in p["catalog"] if r["market"] == "US"}),
              "note": "Coverage of validated issuer holdings, not quotes or fallback-provider availability."}
    return {"funds": funds, "report": report, "errors": errors}


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("mode", choices=("plan", "finalize"))
    cli.add_argument("--root", type=Path, default=ROOT)
    cli.add_argument("--without-network", action="store_true")
    args = cli.parse_args()
    request = json.load(sys.stdin)
    p = plan(args.root, request["builtin"], request["extras"])
    if args.mode == "plan":
        json.dump({"roster": p["roster"], "pythonAdapters": [*PY_ADAPTERS, "ishares-domestic"]}, sys.stdout, separators=(",", ":"))
        return
    attempted = request["attempted"]
    candidates = request["candidates"]
    detail = dict(request.get("legacyErrors", {}))
    if not args.without_network:
        adapters = dict(PY_ADAPTERS)
        if any(p["roster"].get(t) == "ishares-domestic" for t in attempted):
            known = equity_symbols(args.root)
            adapters["ishares-domestic"] = lambda t: ishares_domestic_parse(t, read_url(ishares_domestic_url(t)), known)
        targets = [t for t in attempted if p["roster"].get(t) in adapters]
        def load(t):
            try:
                return t, adapters[p["roster"][t]](t), None
            except (OSError, ValueError, TypeError, KeyError, IndexError, ET.ParseError, zipfile.BadZipFile) as exc:
                return t, None, str(exc)[:120]
        with ThreadPoolExecutor(max_workers=2) as jobs:
            for t, snapshot, error in jobs.map(load, targets):
                if error:
                    detail[t] = error
                else:
                    candidates[t] = snapshot
    previous_top = request.get("previousTopTen", {}).get("DRNZ")
    top = previous_top
    if not args.without_network and request.get("fetchTopTen"):
        try:
            candidate = rex_top_ten_parse(read_url(REX_DRNZ).decode("utf-8"))
            if validate(candidate, previous_top, dt.date.today()):
                raise ValueError("invalid or older REX top-ten snapshot")
            top = candidate
        except (OSError, ValueError, TypeError) as exc:
            print("DRNZ top ten: " + str(exc)[:120], file=sys.stderr)
    now = dt.datetime.now(dt.timezone.utc)
    holidays = {d for s in request.get("usHolidays", []) if (d := date(s))}
    result = finalize(p, request["previous"], candidates, attempted, last_expected(now, holidays),
                      now.astimezone(ZoneInfo("America/New_York")).date(), detail, top)
    result["topTenOnly"] = {"DRNZ": top} if top else {}
    json.dump(result, sys.stdout, ensure_ascii=False, separators=(",", ":"))


if __name__ == "__main__":
    main()
