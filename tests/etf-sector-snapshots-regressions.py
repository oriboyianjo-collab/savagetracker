#!/usr/bin/env python3
import importlib.util
from datetime import date
from pathlib import Path
import unittest

SPEC = importlib.util.spec_from_file_location('snapshots',Path(__file__).resolve().parents[1]/'scripts'/'etf-sector-snapshots.py')
APP = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(APP)


def equity(cusip, w, asset='EC', side='Long'):
    return f'<invstOrSec><name>{cusip} Issuer</name><cusip>{cusip}</cusip><valUSD>{w}</valUSD><pctVal>{w}</pctVal><payoffProfile>{side}</payoffProfile><assetCat>{asset}</assetCat></invstOrSec>'


class SectorPublicationTests(unittest.TestCase):
    def setUp(self):
        self.meta = dict(series='S000000001',shareClass='C000000001',asOf='2026-09-30',taxonomy='sec-test-v1',url='https://www.sec.gov/Archives/edgar/data/123/000000000000000001/primary_doc.xml')
        self.ids = {'cusip:IDONE': {'symbol':'ONE','sector':'technology','evidence':'test'},'cusip:IDTWO':{'symbol':'TWO','sector':'unclassified','evidence':'test'}}
        self.equities = equity('IDONE',60)+equity('IDTWO',38)

    def call(self, rows=None, symbol='AAA', today=date(2026,12,11)):
        raw = f'<doc><cik>000123</cik><regCik>000123</regCik><seriesId>S000000001</seriesId><classId>C000000001</classId><repPdDate>2026-09-30</repPdDate><netAssets>100</netAssets>{rows if rows is not None else self.equities}</doc>'
        return APP.read_filing(symbol,self.meta,raw.encode(),self.ids,today)

    def test_equity_only_preserves_filed_weights_and_unknown_sector(self):
        obj = self.call(self.equities+equity('CASH',2,'STIV'))
        self.assertEqual(obj['reportedEquityPct'],98)
        self.assertEqual([r[3] for r in obj['rows']],['technology','unclassified'])
        self.assertTrue(obj['full'])
        self.assertEqual(obj['asOf'],'2026-09-30')

    def test_zero_value_row_is_counted_not_displayed(self):
        obj = self.call(self.equities + equity('UNMAPPEDZERO',0))
        self.assertEqual(obj['zeroValueEquityRowsExcluded'],1)
        self.assertEqual(len(obj['rows']),2)
        self.assertEqual(obj['reportedEquityPct'],98)
        with self.assertRaisesRegex(ValueError,'reconcile'):
            self.call(self.equities + equity('UNMAPPEDZERO',0).replace('<valUSD>0','<valUSD>1'))
        with self.assertRaisesRegex(ValueError,'short'):
            self.call(self.equities + equity('UNMAPPEDZERO',0,side='Short'))

    def test_only_exact_documented_non_equity_contract_is_excluded(self):
        row = '<invstOrSec><name>Fixture Co</name><title>Fixture Co CVR</title><lei>LEI1</lei><cusip>N/A</cusip><identifiers><other otherDesc="FAID" value="CVR1"/></identifiers><valUSD>1.2</valUSD><pctVal>1.2</pctVal><payoffProfile>Long</payoffProfile><assetCat>EC</assetCat></invstOrSec>'
        self.meta['verifiedNonEquity'] = [dict(name='Fixture Co',title='Fixture Co CVR',lei='LEI1',faid='CVR1',first='2026-08-01',last='2026-09-30',issuerForm=self.meta['url'].replace('primary_doc.xml','completion.htm'),agreement=self.meta['url'].replace('primary_doc.xml','agreement.htm'))]
        obj = self.call(self.equities + row)
        self.assertEqual((obj['verifiedNonEquityRowsExcluded'], obj['verifiedNonEquityPctExcluded'], obj['reportedEquityPct']), (1, '1.2', 98))
        for different_row in (row.replace('CVR1','CVR2'), row.replace('N/A','COMMONID'), row.replace('LEI1','LEI2'), row.replace('</identifiers>', '<isin value="US1"/></identifiers>')):
            with self.assertRaisesRegex(ValueError,'unresolved equity'):
                self.call(self.equities + different_row)
        self.meta['verifiedNonEquity'][0]['last'] = '2026-09-29'
        with self.assertRaisesRegex(ValueError,'unresolved equity'):
            self.call(self.equities + row)

    def test_single_class_unit_trust_identity(self):
        run = lambda xml: APP.read_filing('AAA', meta, xml.encode(), self.ids, date(2026,12,11))
        lei='0123456789ABCDEFGHIJ'
        meta=dict(self.meta, verifiedUnitTrust=dict(cik='123',name='Trust Co',fileNumber='811-11111',lei=lei,issuerReport=self.meta['url'].replace('primary_doc.xml','annual.htm'),index=self.meta['url'].replace('primary_doc.xml','0000000000-00-000001-index.html')))
        xml=f'<doc><cik>000123</cik><regCik>000123</regCik><seriesName>N/A</seriesName><regName>Trust Co</regName><regLei>{lei}</regLei><seriesLei>{lei}</seriesLei><regFileNumber>811-11111</regFileNumber><repPdDate>2026-09-30</repPdDate><netAssets>100</netAssets>{self.equities}</doc>'
        self.assertEqual(len(run(xml)['rows']),2)
        for wrong in (xml.replace('Trust Co','Wrong Co'),xml.replace('811-11111','811-99999'),xml.replace('<seriesName>','<classId>C000000001</classId><seriesName>')):
            with self.assertRaises(ValueError):run(wrong)
        meta['verifiedUnitTrust']['index']=meta['verifiedUnitTrust']['index'].replace('000001-index','000002-index')
        with self.assertRaisesRegex(ValueError,'index and original'):run(xml)

    def test_reject_identity_and_partial(self):
        with self.assertRaisesRegex(ValueError,'unresolved equity'): self.call(self.equities+equity('OTHER',1))
        with self.assertRaisesRegex(ValueError,'complete'): self.call(equity('IDONE',60)+equity('IDTWO',20))
        with self.assertRaisesRegex(ValueError,'reconcile'): self.call(self.equities.replace('<valUSD>60','<valUSD>59'))
        with self.assertRaisesRegex(ValueError,'short'): self.call(equity('IDONE',60,side='Short')+equity('IDTWO',38))
        with self.assertRaises(ValueError): self.call(symbol='DRNZ')
        with self.assertRaises(ValueError): self.call(today=date(2027,12,11))
        self.meta['shareClass']='C000000002'
        with self.assertRaisesRegex(ValueError,'share class'): self.call()


if __name__=='__main__':
    unittest.main(verbosity=2)
