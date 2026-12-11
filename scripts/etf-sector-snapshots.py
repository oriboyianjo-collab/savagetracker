#!/usr/bin/env python3
"""Build a dated, SEC-only sector shard from a locally saved filing and vetted identities.

Discovery, rights checks and identity evidence are upstream. This tool does not
fetch, schedule, publish, infer identifiers from names, or use issuer/provider rows.
"""
import argparse
import json
import re
import xml.etree.ElementTree as ET
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path

SECTORS = set('technology industrials communication_services consumer_discretionary consumer_staples health_care utilities materials energy financials real_estate unclassified'.split())


def non_equity_evidence(node, iso_date, rules):
    """Only an exact documented, non-common-stock residual can override filed EC."""
    if (node.findtext('cusip') or '').strip() not in ('', 'N/A', '000000000') or node.find('./identifiers/isin') is not None:
        return None
    filed_faids = {v.get('value') for v in node.findall('./identifiers/other') if v.get('otherDesc') == 'FAID'}
    for rule in rules:
        if (node.findtext('title'), node.findtext('name'), node.findtext('lei'), filed_faids) == (rule['title'], rule['name'], rule['lei'], {rule['faid']}) and rule['first'] <= iso_date <= rule['last']:
            if all(re.fullmatch(r'https://www[.]sec[.]gov/Archives/edgar/data/\d+/\d{18}/[a-zA-Z0-9._-]+[.]html?', rule[k]) for k in ('issuerForm', 'agreement')):
                return rule


def verify_fund_identity(symbol, meta, xml, registrant):
    if (xml.findtext('.//regCik') or '').lstrip('0') != registrant.lstrip('0'):
        raise ValueError('filing registrant differs from the SEC archive path')
    trust = meta.get('verifiedUnitTrust')
    if trust is not None:
        source = re.fullmatch(r'https://www[.]sec[.]gov/Archives/edgar/data/(\d+)/(\d{18})/[A-Za-z0-9._-]+[.]html?',trust['issuerReport'])
        latest, index = meta.get('url',''), trust.get('index','')
        ix = re.fullmatch(r'https://www[.]sec[.]gov/Archives/edgar/data/(\d+)/(\d{18})/(\d{10})-(\d{2})-(\d{6})-index[.]html?', index)
        if not ix or ix[2] != ix[3]+ix[4]+ix[5] or latest != f'https://www.sec.gov/Archives/edgar/data/{ix[1]}/{ix[2]}/primary_doc.xml':
            raise ValueError('verified trust index and original filing do not match')
        if (not source or source[1].lstrip('0') != registrant.lstrip('0') or trust['cik'] != registrant.lstrip('0') or ix[1].lstrip('0') != registrant.lstrip('0') or xml.find('.//seriesId') is not None or xml.find('.//classId') is not None or xml.findtext('.//seriesName') != 'N/A' or not re.fullmatch(r'[0-9A-Z]{20}',trust['lei'])):
            raise ValueError('filing does not match a verified single-class unit investment trust')
        if (xml.findtext('.//regName'), xml.findtext('.//regFileNumber'), xml.findtext('.//regLei'), xml.findtext('.//seriesLei')) != (trust['name'],trust['fileNumber'],trust['lei'],trust['lei']):
            raise ValueError('filing does not match the verified trust registrant, file or LEI')
        return
    if not re.fullmatch(r'S\d{9}', meta.get('series','')) or not re.fullmatch(r'C\d{9}', meta.get('shareClass','')):
        raise ValueError('SEC series and share class are required')
    if xml.findtext('.//seriesId') != meta['series'] or meta['shareClass'] not in {x.text for x in xml.findall('.//classId')}:
        raise ValueError('filing does not match the approved series and share class')


def read_filing(symbol, meta, data, identities, today):
    if not re.fullmatch(r'[A-Z][A-Z0-9.-]{0,14}', symbol) or symbol == 'DRNZ':
        raise ValueError('not an eligible fund symbol')
    taxonomy = meta['taxonomy']
    if not re.fullmatch(r'[a-z0-9.-]{1,50}', taxonomy):
        raise ValueError('taxonomy version is required')
    url = meta['url']
    suffix = r'/Archives/edgar/data/(\d+)/(\d{18})/primary_doc\.xml'
    source = re.fullmatch(r'https://www\.sec\.gov'+suffix, url)
    if not source or len(data)>10_000_000 or b'<!doctype' in data.lower():
        raise ValueError('unexpected filing origin or format')
    xml = ET.fromstring(data)
    for node in xml.iter():
        node.tag = node.tag.split('}')[-1]
    verify_fund_identity(symbol, meta, xml, source[1])
    stamp = date.fromisoformat(xml.findtext('.//repPdDate') or '')
    if stamp.isoformat() != meta['asOf'] or stamp > today or (today-stamp).days>180:
        raise ValueError('filing date mismatch or future portfolio date')
    seen = set()
    rows = []
    total = Decimal(0)
    zero_value_rows = 0
    verified_contract_rows = 0
    verified_contract_weight = Decimal(0)
    net = Decimal(xml.findtext('.//netAssets') or '0')
    if not net.is_finite() or net <= 0:
        raise ValueError('invalid reported net assets')
    for x in xml.findall('.//invstOrSec'):
        if x.findtext('assetCat') != 'EC':
            continue
        if x.findtext('payoffProfile') != 'Long':
            raise ValueError('short or ambiguous equity exposure')
        w = Decimal(x.findtext('pctVal') or '')
        value = Decimal(x.findtext('valUSD') or '')
        if w.is_finite() and value.is_finite() and w == 0 and value == 0:
            zero_value_rows += 1
            continue  # No positive equity exposure to add to a sector.
        if (not w.is_finite() or not value.is_finite() or w <= 0 or value <= 0
                or abs(value / net * 100 - w) > Decimal('.01')):
            raise ValueError('equity weight does not reconcile to filed net assets')
        if non_equity_evidence(x, stamp.isoformat(), meta.get('verifiedNonEquity', [])):
            verified_contract_rows += 1
            verified_contract_weight += w
            continue
        cusip = (x.findtext('cusip') or '').strip()
        kind, sec = ('cusip', cusip)
        node = x.find('./identifiers/isin')
        isin = (node.get('value') or '') if node is not None else ''
        match = identities.get(f'{kind}:{sec}')
        other = identities.get('isin:'+isin) if isin else None
        if match and other and (match['symbol'], match['sector']) != (other['symbol'], other['sector']):
            raise ValueError('conflicting accepted identity')
        match = match or other
        if not match or not match.get('evidence'):
            raise ValueError(f'unresolved equity identifier {cusip or isin}')
        ticker, sector = match['symbol'], match['sector']
        name = ' '.join((x.findtext('name') or '').split())
        if ticker in seen or not re.fullmatch(r'[A-Z0-9][A-Z0-9.-]{0,14}',ticker) or sector not in SECTORS or not name:
            raise ValueError('duplicate or invalid equity row')
        seen.add(ticker)
        total += w
        rows.append([ticker, name, str(w.quantize(Decimal('.00000001'))), sector])
    if not 90<=total<=105 or len(rows)<2:
        raise ValueError('not a complete, predominantly direct long-equity portfolio')
    return {'version':1,'symbol':symbol,'basis':'sec-direct-equity','asOf':stamp.isoformat(),'url':url,
            'taxonomy':taxonomy,'full':True,'weightBasis':'net-assets','reportedEquityPct':float(total),
            'zeroValueEquityRowsExcluded':zero_value_rows,
            'verifiedNonEquityRowsExcluded':verified_contract_rows,
            'verifiedNonEquityPctExcluded':str(verified_contract_weight),
            'rows':sorted(rows,key=lambda r: -Decimal(r[2]))}


def main():
    p=argparse.ArgumentParser(description=__doc__)
    for arg in ('symbol','metadata','filing','identities'):
        p.add_argument(arg)
    a=p.parse_args()
    try:
        obj=read_filing(a.symbol,json.loads(Path(a.metadata).read_text()),Path(a.filing).read_bytes(),json.loads(Path(a.identities).read_text()),date.today())
    except (ValueError,KeyError,TypeError,InvalidOperation,ET.ParseError) as exc:
        p.exit(2,f'Not publishable: {exc}\n')
    print(json.dumps(obj,ensure_ascii=False,separators=(',',':')))


if __name__=='__main__':
    main()
