import csv
import datetime as dt
import io
import zipfile
import xml.etree.ElementTree as ET
import importlib.util
import pathlib
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('coverage', ROOT/'scripts/etf-holdings-coverage.py')
C = importlib.util.module_from_spec(spec)
spec.loader.exec_module(C)


def invesco(ticker='QQQ'):
    rows = [{"ticker": f"T{i}", "issuerName": f"Company {i}", "percentageOfTotalNetAssets": 0.99,
             "securityTypeCode": "COM"} for i in range(101)]
    rows.append({"ticker": "USD", "percentageOfTotalNetAssets": 0.01, "securityTypeCode": "CURR"})
    rows.append({"ticker": "NQZ6", "percentageOfTotalNetAssets": 0.01, "securityTypeCode": "IFUT"})
    return {"cusip": C.INVS[ticker], "effectiveDate": "2026-12-09", "effectiveBusinessDate": "2026-12-09",
            "totalNumberOfHoldings": len(rows), "holdings": rows}


def vanguard():
    rows = [{"ticker": f"T{i}", "asOfDate":"2026-10-31", "longName":f"Company {i}", "percentWeight":"0.2"} for i in range(503)]
    rows[-1]["ticker"] = "BRK B"
    def page(start, part, next_page):
        return {"size":len(rows), "asOfDate":"2026-10-31T00:00:00-04:00", "fund":{"entity":part},
            "self":{"href":f"http://api.vanguard.com/rs/ire/01/ind/fund/VOO/portfolio-holding/stock?start={start}"},
            "next":next_page}
    return [page(1, rows[:500], {'ref':'next'}),page(501,rows[500:],None)]


def vaneck(key="SMH_asof_20261209", n=25, stamp="12/09/2026"):
    ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    grid = [{'A':f'Daily Holdings (%)  {stamp}'}, {'A':'Number','B':'Ticker','C':'Holding Name','F':'Asset Class','I':'% of Net Assets'}]
    grid += [dict(A=str(i),B=f'T{i}',C=f'Company {i}',F='Stock',I='3.99%') for i in range(1,n+1)]
    grid.append(dict(A=str(n+1),B='-USD CASH-',F='Cash Bal',I='.25%'))
    worksheet = ET.Element('worksheet',xmlns=ns); data=ET.SubElement(worksheet,'sheetData')
    for i,line in enumerate(grid,1):
        row=ET.SubElement(data,'row',r=str(i))
        for col,v in line.items():
            cell=ET.SubElement(row,'c',r=col+str(i),t='inlineStr'); ET.SubElement(ET.SubElement(cell,'is'),'t').text=v
    fp=io.BytesIO()
    with zipfile.ZipFile(fp,'w') as z:
        z.writestr('xl/workbook.xml',f'<workbook xmlns="{ns}"><sheets><sheet name="{key}"/></sheets></workbook>')
        z.writestr('xl/worksheets/sheet1.xml',ET.tostring(worksheet))
    return fp.getvalue()


class CoverageTests(unittest.TestCase):
    def test_catalog_markets_and_first_wave(self):
        p = C.plan(ROOT, {'XLK': 'ssga'}, ['LOCAL-NEW'])
        self.assertEqual(p['roster']['QQQ'], 'invesco')
        self.assertEqual(p['roster']['QQQM'], 'invesco')
        self.assertEqual(p['roster']['SPY'], 'ssga')
        self.assertEqual(p['roster']['VOO'], 'vanguard-monthly')
        self.assertEqual(p['roster']['SMH'], 'vaneck')
        self.assertEqual(p['roster']['LOCAL-NEW'], '')
        self.assertEqual(set(p['catalogAsOf']), {'US'})
        self.assertEqual({r['market'] for r in p['catalog']}, {'US'})
        self.assertEqual(sum(r['market'] == 'US' for r in p['catalog']), 5787)

    def test_invesco_keeps_full_direct_equity_only(self):
        for t in ('QQQ', 'QQQM'):
            out = C.invesco_parse(t, invesco(t))
            self.assertEqual(out['n'], 101)
            self.assertEqual(out['asOf'], '2026-12-09')
            self.assertNotIn('NQZ6', [r[0] for r in out['rows']])
            self.assertNotIn('USD', [r[0] for r in out['rows']])

    def test_rex_top_ten_is_display_only(self):
        def row(values):
            return '<div class="t-row">'+''.join(f'<div class="t-col">{c}</div>' for c in values)+'</div>'
        head='<title>DRNZ official ETF</title><div>761562503</div><div id="top-ten-holdings"><div class="as_of_date">As of 12/08/2026</div>'
        cols=row(['Symbol','Name','Security Identifier','Weighting','Net Value','Shares Held'])
        holdings=[row([f'T{i}',f'Company {i}','','7%','$40','4']) for i in range(10)]
        top=C.rex_top_ten_parse(head+cols+''.join(holdings)+'</div>')
        p=C.plan(ROOT, {'DRNZ':''}, [])
        report=C.finalize(p, {}, {}, [], C.date('2026-12-09'), C.date('2026-12-10'),partial=top)
        self.assertNotIn('DRNZ',report['funds'])
        self.assertEqual(report['report']['displayOnly']['US:DRNZ']['asOf'],'2026-12-08')
        for bad in (head.replace('DRNZ','MSTZ')+cols+''.join(holdings)+'</div>', head+cols+''.join(holdings[:9])+'</div>'):
            with self.assertRaises(ValueError): C.rex_top_ten_parse(bad)

    def test_wave_two_rejects_stale_partial_or_wrong_issuer_files(self):
        p = C.plan(ROOT, {}, [])
        self.assertEqual(p['roster']['IVV'], 'ishares')
        self.assertNotIn('ARKF',p['roster'])
        self.assertNotIn('ARKW',p['roster'])
        self.assertEqual(set(C.WAVE_TWO),set(C.WAVE_TWO_MIN))
        asof = C.date('2026-12-10')
        rows = [[f'T{i}',f'Company {i}',0.2] for i in range(500)]
        valid = {'adapter':'ishares','issuer':'iShares','src':'https://www.ishares.com/us/products/239726/x/latest-holdings.csv','asOf':'2026-12-09','rows':rows,'n':len(rows)}
        for fixture,expected in ((valid,None),({**valid,'adapter':'ssga'},'wrong-issuer-batch-adapter'),
            ({**valid,'asOf':'2026-11-30'},'outside-issuer-batch-max-age'),
            ({**valid,'rows':rows[:10],'n':10},'incomplete-issuer-batch-file')):
            r = C.finalize(p, {}, {'IVV':fixture}, ['IVV'], C.date('2026-12-09'), asof)
            self.assertEqual(r['errors'].get('IVV'),expected)
            self.assertEqual('IVV' in r['funds'],expected is None)

    def test_ishares_domestic_complete_and_known_us_listings(self):
        ticker = 'HDV'
        names = ['Ticker','Name','Asset Class','Exchange','Market Currency','Market Weight','Notional Weight']
        rows = [[f'T{i}', f'Company {i}', 'Equity', 'NASDAQ', 'USD', '1.65','1.64'] for i in range(60)]
        rows[0][0] = 'BRK B'
        known = {r[0] for r in rows[1:]} | {'BRK.B'}
        def file(lines, cols=names, name=C.ISHARES_DOMESTIC[ticker][1]):
            buf = io.StringIO()
            csv.writer(buf).writerows([[name], ['Fund Holdings as of','Dec 09, 2026'], cols, *lines, [], ['disclaimer']])
            return buf.getvalue().encode()
        raw = file(rows + [['CASH','US Dollar','Cash','-','USD','1','1']])
        got = C.ishares_domestic_parse(ticker, raw, known)
        self.assertEqual((got['n'], got['asOf'], got['adapter']), (60,'2026-12-09','ishares-domestic'))
        self.assertEqual(got['rows'][0], ['BRK.B','Company 0',1.65])
        self.assertEqual(C.plan(ROOT,{},[])['roster'][ticker], 'ishares-domestic')
        for bad in (file(rows[:12]), file(rows,name='Wrong ETF'), file(rows,cols=[*names[:-2],'Notional Weight','Other']),
                    file([['OTHER',*rows[0][1:]],*rows[1:]]), file([[*rows[0][:3],'XETRA',*rows[0][4:]],*rows[1:]]),
                    file([[*rows[0][:4],'CAD',*rows[0][5:]],*rows[1:]]), file([[*rows[0][:5],'-','1'],*rows[1:]]),
                    file([rows[1],*rows[1:]]), file([rows[0][:4],*rows[1:]])):
            with self.assertRaises(ValueError):
                C.ishares_domestic_parse(ticker, bad, known)

    def test_vanguard_full_pagination_and_monthly_status(self):
        pages = vanguard()
        out = C.vanguard_parse(pages)
        self.assertEqual((out['n'], out['asOf'], out['cadence']), (503, '2026-10-31', 'monthly'))
        self.assertIn('BRK.B', [r[0] for r in out['rows']])
        p = C.plan(ROOT, {}, [])
        for now,status in [('2026-12-10','dated-monthly-issuer'),('2026-12-11','stale')]:
            r = C.finalize(p, {}, {'VOO':out}, ['VOO'], C.date('2026-12-09'), C.date(now))
            self.assertEqual(r['report']['tracked']['US:VOO']['status'],status)
        for fixture in (pages[:1], [pages[0],{**pages[1],'asOfDate':'2026-10-30'}], [pages[0],{**pages[1],'size':500}]):
            with self.assertRaises(ValueError): C.vanguard_parse(fixture)

    def test_vaneck_workbook_requires_us_schema_full_rows_and_consistent_stamp(self):
        out = C.vaneck_parse(vaneck())
        self.assertEqual((out['n'], out['asOf'],out['issuer']), (25, '2026-12-09','VanEck'))
        self.assertNotIn('-USD CASH-', [r[0] for r in out['rows']])
        for fixture in (vaneck(key='SMH UCITS'), vaneck(n=10), vaneck(stamp='12/08/2026')):
            with self.assertRaises(ValueError): C.vaneck_parse(fixture)

    def test_rejects_preview_wrong_identity_unknown_types_failed_dates(self):
        for change in ({'cusip':'QQQM'}, {'effectiveDate':'2026-12-32'}, {'effectiveBusinessDate':'2026-12-08'},
                       {'totalNumberOfHoldings':10}, {'holdings':invesco()['holdings'][:10]}):
            with self.subTest(change=list(change.keys())), self.assertRaises(ValueError):
                C.invesco_parse('QQQ', {**invesco(), **change})
        broken = invesco()
        broken['holdings'][2]['securityTypeCode'] = 'UNKNOWN'
        with self.assertRaises(ValueError):
            C.invesco_parse('QQQ', broken)
        duplicate = invesco()
        duplicate['holdings'][2]['ticker'] = duplicate['holdings'][1]['ticker']
        with self.assertRaises(ValueError):
            C.invesco_parse('QQQ', duplicate)

    def test_freshness_cutoff_and_market_holiday(self):
        day = C.date
        tz = C.ZoneInfo('America/New_York')
        self.assertEqual(C.last_expected(dt.datetime(2026, 12, 10, 10, 59, tzinfo=tz), set()), day('2026-12-08'))
        self.assertEqual(C.last_expected(dt.datetime(2026, 12, 10, 11, 0, tzinfo=tz), set()), day('2026-12-09'))
        self.assertEqual(C.last_expected(dt.datetime(2026, 12, 28, 12, tzinfo=tz), {day('2026-12-25')}), day('2026-12-24'))

    def test_retains_last_good_and_reports_market_gaps(self):
        p = C.plan(ROOT, {'PRAM':'defiance','DRNZ':'','NCLD':'roundhill'}, [])
        old = C.invesco_parse('QQQ', invesco())
        previous = {'QQQ': old, 'NCLD': {**old, 'adapter':'roundhill'}}
        new = {**old, 'asOf':'2026-12-08'}
        r = C.finalize(p, previous, {'QQQ':new}, ['QQQ','NCLD'], C.date('2026-12-10'), C.date('2026-12-10'), {'NCLD':'swap-mapping-rejected'})
        self.assertEqual(r['funds']['QQQ'], old)
        self.assertEqual(r['errors']['QQQ'], 'backward-date')
        self.assertEqual(r['report']['tracked']['US:QQQ']['status'], 'stale')
        self.assertTrue(r['funds']['NCLD']['stale'])
        self.assertEqual(r['report']['tracked']['US:PRAM']['status'], 'derivative-exposure-not-mapped')
        self.assertEqual(set(r['report']['counts']), {'US'})
        self.assertEqual(r['report']['tracked']['US:DRNZ']['status'], 'complete-daily-issuer-source-unverified')
        partial = {**old, 'n':2, 'rows':old['rows'][:2]}
        self.assertEqual(C.validate(partial, old, C.date('2026-12-10')), 'suspect-partial')
        self.assertEqual(C.validate({**old,'asOf':'2026-12-13'}, old, C.date('2026-12-10')), 'invalid-as-of')
        self.assertEqual(C.validate(old, {**old,'asOf':None}, C.date('2026-12-10')), None)


if __name__ == '__main__':
    unittest.main()
