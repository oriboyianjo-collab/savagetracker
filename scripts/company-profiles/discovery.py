"""Company-profile-only SEC discovery. Never writes report-link inventories."""
from __future__ import annotations

import json
import re
from datetime import date
from urllib.error import HTTPError

from canada import AIF_EXTRACTOR_VERSION, aif_profile_text, annual_information_exhibit, verified_aif_linked_business_overview
from extract import EXTRACTOR_VERSION, QUARTERLY_EXTRACTOR_VERSION, html_to_text, is_boilerplate_text
from inventory import ANNUAL_FORMS
from sec_http import TransientDefer

TICKERS = 'https://www.sec.gov/files/company_tickers_exchange.json'
US_PROFILE_EXCHANGES = frozenset({'nasdaq', 'nyse', 'cboe', 'nyse american', 'nyse arca', 'nyse national', 'iex', 'txse'})
NON_COMPANY_SECURITY = re.compile(r'\b(?:(?-i:ETNs?)|exchange[- ]traded notes?|capital trust\s+(?:[ivxlcdm]+|\d+))\b', re.I)
QUARTER_FORMS = {'10-Q', '10-Q/A', '6-K', '6-K/A'}
DATE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
ACCESSION = re.compile(r'^\d{10}-\d{2}-\d{6}$')
DOC = re.compile(r'^[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.html?$')
QUARTER_HEADING = re.compile(r'\b(?:first|second|third|fourth|1st|2nd|3rd|4th|three months ended)\b.{0,90}\b(?:quarter|results?|earnings|financial)\b|\bquarter(?:ly)?\b.{0,45}\b(?:financial results?|results?|earnings)\b', re.I)

def get_json(client, url):
    try:
        data = json.loads(client.get(url))
    except (ValueError, TypeError) as e:
        raise TransientDefer('invalid SEC JSON', url) from e
    if not isinstance(data, dict):
        raise TransientDefer('unexpected SEC JSON', url)
    return data


def ticker_map(data):
    fields = data.get('fields') or []
    if not {'cik', 'ticker', 'exchange'} <= set(fields):
        raise TransientDefer('invalid SEC ticker fields', TICKERS)
    ci, ti, ei = (fields.index(k) for k in ('cik','ticker','exchange'))
    pairs = {}
    for row in data.get('data') or []:
        if not isinstance(row, list) or len(row) != len(fields) or not str(row[ci]).isdigit():
            continue
        if str(row[ei]).strip().lower() not in US_PROFILE_EXCHANGES:
            continue
        pairs.setdefault(str(row[ti]).upper(), set()).add(str(int(row[ci])))
    if not pairs:
        raise TransientDefer('empty SEC ticker map', TICKERS)
    return pairs


def catalog_groups(catalog, mapping):
    groups = {}; unmatched = 0
    seen = set()
    for row in catalog.get('d') or []:
        if not isinstance(row, list) or len(row)<3 or row[2] != 0 or NON_COMPANY_SECURITY.search(str(row[1])):
            continue
        sym = str(row[0]).upper()
        if sym in seen or not re.fullmatch(r'[A-Z0-9][A-Z0-9.\-]{0,14}',sym):
            continue
        seen.add(sym)
        ciks = mapping.get(sym, set()) | mapping.get(sym.replace('.','-'),set()) | mapping.get(sym.replace('-','.'),set())
        if len(ciks) != 1:
            unmatched += 1
            continue
        groups.setdefault(next(iter(ciks)), []).append(sym)
    return groups, unmatched


def filing_rows(data, cik):
    recent = data.get('filings',{}).get('recent',{})
    keys = ('form','filingDate','reportDate','accessionNumber','primaryDocument')
    if not isinstance(recent,dict) or any(not isinstance(recent.get(k),list) for k in keys) or len({len(recent[k]) for k in keys})!=1:
        raise TransientDefer('invalid SEC submissions', cik)
    root = f'https://www.sec.gov/Archives/edgar/data/{cik}/'
    out = []
    for row in zip(*(recent.get(k,[]) for k in keys)):
        form, filed, period, acc, doc = (str(v or '') for v in row)
        if form not in ANNUAL_FORMS | QUARTER_FORMS or not DOC.fullmatch(doc) or not ACCESSION.fullmatch(acc) or not DATE.fullmatch(filed):
            continue
        try:
            date.fromisoformat(filed)
            if period: date.fromisoformat(period)
        except ValueError:
            continue
        prefix = root + acc.replace('-','') + '/'
        out.append(dict(cik=cik,form=form,filing_date=filed,period_end=period,accession=acc,url=prefix+doc,index=prefix+acc+'-index.html'))
    return sorted(out,key=lambda r:(r['filing_date'],r['period_end'],r['accession']),reverse=True)


def earnings_exhibits(client, rec):
    """Only 99-series documents from this exact accession; contents must separately qualify."""
    index = client.get(rec['index']).decode('utf-8','replace')
    prefix = rec['index'].rsplit('/',1)[0]+'/'
    docs = []
    for row in re.findall(r'<tr\b[^>]*>.*?</tr>',index,re.I|re.S):
        if not re.search(r'>\s*EX-99(?:\.[0-9]+)?\s*<',row,re.I):
            continue
        for h in re.findall(r'href=[\"\']([^\"\']+)[\"\']',row,re.I):
            doc = h.rsplit('/',1)[-1]
            if DOC.fullmatch(doc) and doc not in docs:
                docs.append(doc)
    return [prefix+doc for doc in docs[:3]]


def sec_body(client,url):
    try:
        return client.get(url)
    except HTTPError as e:
        if e.code in (404,410):
            return None
        raise TransientDefer(e.code,url) from e


def is_recent_fpi_candidate(rec, now):
    # Upper-bound unrelated 6-Ks, not an assumption that the filing is an earnings release.
    try:
        return 0 <= (now-date.fromisoformat(rec['filing_date'])).days <= 220
    except ValueError:
        return False


def earnings_text(raw):
    """Check a public earnings release as a whole, separately from extracting its About block."""
    opening = ' '.join(html_to_text(raw)[:3800].split())
    return bool(QUARTER_HEADING.search(opening) and re.search(r'\b(?:revenue|net income|earnings per share)\b',opening,re.I)
                and re.search(r'\b(?:announc\w*|report\w*|release\w*)\b',opening,re.I))


def resolve_profile(client, cik, existing, today, extract):
    stamp=f'https://data.sec.gov/submissions/CIK{int(cik):010d}.json'
    data=get_json(client,stamp)
    if str(data.get('cik','')).lstrip('0')!=cik:
        raise TransientDefer('SEC submission CIK mismatch', stamp)
    rows=filing_rows(data,cik)
    annual=[r for r in rows if r['form'] in ANNUAL_FORMS and date.fromisoformat(r['filing_date'])<=today]
    quarterly=[r for r in rows if r['form'] in QUARTER_FORMS and is_recent_fpi_candidate(r,today)]
    # With an identified newer 40-F, an old AIF is not a current business source.
    # Retain same-period originals/amendments; an unreadable current annual falls back to quarterly.
    latest_period = max((r['period_end'] for r in annual), default='')
    if annual and (annual[0]['form'].startswith('40-F') or any(
            r['form'].startswith('40-F') and r['period_end'] == latest_period for r in annual)):
        annual = ([r for r in annual if r['period_end'] == latest_period]
                  if latest_period else annual[:1])
    for group, batch in (('annual',annual[:4]),('quarterly',quarterly[:24])):
        version = EXTRACTOR_VERSION if group == 'annual' else QUARTERLY_EXTRACTOR_VERSION
        for r in batch:
            if (r['form'].startswith('40-F') and existing and existing.get('source_section') == 'annual_information_form'
                    and existing.get('source_kind') == 'annual' and existing.get('extractor') == version
                    and existing.get('aif_extractor') == AIF_EXTRACTOR_VERSION and existing.get('accession') == r['accession']
                    and existing.get('filing_date') == r['filing_date'] and existing.get('form') == r['form']
                    and str(existing.get('url', '')).startswith(r['url'].rsplit('/', 1)[0] + '/')
                    and existing.get('short_en') and existing.get('full_en')):
                return {**existing, 'cik':cik}
            if existing and existing.get('source_kind')==group and existing.get('extractor')==version and (group == 'annual' or not is_boilerplate_text(existing.get('short_en',''))) and (existing.get('url')==r['url'] or (r['form'].startswith('6-K') and existing.get('accession')==r['accession'] and str(existing.get('url','')).startswith(r['url'].rsplit('/',1)[0]+'/'))) and existing.get('form')==r['form'] and existing.get('filing_date')==r['filing_date'] and existing.get('short_en') and existing.get('full_en'):
                return {**existing,'cik':cik,'source_kind':group,'accession':r['accession']}
            body=sec_body(client,r['url']); urls=[(r['url'],body)]
            if r['form'].startswith('6-K'):
                if body is not None and earnings_text(body):
                    text=extract(body,r['form'])
                    if text['short_en']:
                        return {**r,**text,'source_kind':group,'body':body}
                try:
                    urls=[(u,sec_body(client,u)) for u in earnings_exhibits(client,r)]
                except HTTPError as ex:
                    if ex.code not in (404,410):
                        raise TransientDefer(ex.code,r['index']) from ex
            for url,body in urls:
                if not body or (r['form'].startswith('6-K') and not earnings_text(body)):
                    continue
                text=extract(body,r['form'])
                if text['short_en']:
                    return {**r,**text,'url':url,'source_kind':group,'body':body}
            if r['form'].startswith('40-F'):
                # The cover may reference the actual annual business disclosure in an attached AIF.
                try:
                    exhibit = annual_information_exhibit(client, r, body)
                except HTTPError as e:
                    raise TransientDefer(e.code, r['index']) from e
                exhibit_body = sec_body(client, exhibit) if exhibit else None
                if exhibit_body and (para := aif_profile_text(exhibit_body, verified_exhibit=True)):
                    return {**r,'url':exhibit,'body':exhibit_body,'source_kind':'annual',
                            'source_section':'annual_information_form','aif_extractor':AIF_EXTRACTOR_VERSION,
                            'short_en':para,'full_en':para}
                if exhibit_body and (para := verified_aif_linked_business_overview(exhibit_body)):
                    return {**r,'url':exhibit,'body':exhibit_body,'source_kind':'annual',
                            'source_section':'annual_information_form','aif_extractor':AIF_EXTRACTOR_VERSION,
                            'short_en':para,'full_en':para}
    return None
