#!/usr/bin/env python3
"""Offline tests for the report-summary generator and its UI block. No SEC requests."""
import json
import re
import subprocess
import sys
import tempfile
from datetime import date
import unittest
from pathlib import Path

TESTS = Path(__file__).resolve().parent
SUM = TESTS.parent
REPO = SUM.parents[1]
sys.path.insert(0, str(SUM))
import build as B  # noqa: E402
import rs_classify as C  # noqa: E402
import rs_dictionary as D  # noqa: E402
import rs_extract as X  # noqa: E402
import gen_ui_strings as G  # noqa: E402
from summary_transport import AccessHeld, MIN_INTERVAL_SEC, SummaryTransport  # noqa: E402


def fx(name):
    return X.html_to_text((TESTS / 'fixtures' / name).read_text(encoding='utf-8'))


def rows(blocks, lab):
    for b in blocks:
        if b['k'] == 'rows' and b['lab'] == lab:
            return {(r.get('nm') or r.get('key')): r for r in b['rows']}
    return {}


class Classification(unittest.TestCase):
    def test_crwv_exhibit_beats_software_sic(self):
        self.assertEqual(C.classify(7372, fx('crwv_ex991.html'), 'software platform'), ('cloud_data_center', 'exhibit'))

    def test_teva_pharma(self):
        self.assertEqual(C.classify(2834, fx('teva_ex991.html'), 'some wrong legislative paragraph')[0], 'pharma_biotech')

    def test_bad_profile_never_overrides_sic(self):
        self.assertEqual(C.classify(2834, 'quarter results', 'we are a bank holding company with deposits and loans')[0], 'pharma_biotech')

    def test_bank_retail_saas(self):
        self.assertEqual(C.classify(6022, fx('bank.html'))[0], 'banks')
        self.assertEqual(C.classify(5311, fx('retailer.html'))[0], 'retail')
        self.assertEqual(C.classify(7372, fx('saas.html'))[0], 'software_saas')

    def test_no_signal_generic(self):
        self.assertEqual(C.classify(None, fx('headline_only.html'), '')[0], 'generic')

    def test_cloud_override_needs_mw_near_operator_cue(self):
        far = 'We signed agreements for 2 GW of data center load. ' + 'x' * 400 + ' our GPU fleet grew.'
        self.assertNotEqual(C.classify(7372, far, '')[0], 'cloud_data_center')
        near = 'Added 200 MWs of active power to reach over 1.7 GW.'
        self.assertEqual(C.classify(7372, near, '')[0], 'cloud_data_center')

    def test_utility_and_equipment_never_cloud(self):
        txt = 'We signed agreements for 2 GW of data center load and expanded contracted power.'
        self.assertEqual(C.classify(4911, txt, '')[0], 'generic')
        self.assertNotEqual(C.classify(3585, txt, '')[0], 'cloud_data_center')
        self.assertEqual(C.classify(7372, txt, '')[0], 'cloud_data_center')


def blocks_of(tpl, name, end='2026-09-30', extra=None):
    b = X.extract(tpl, fx(name), 'x', {'year': end[:4], 'end': end})
    return X.order_blocks(tpl, X.valid_item(b + (extra or [])))


def sent(blocks, sid):
    for b in blocks:
        if b['k'] == 'sentence' and b['id'] == sid:
            return b['slots']
    return None


class Extraction(unittest.TestCase):
    """Strict expected values on real SEC excerpts (see fixtures/README.md), with negative asserts."""

    def test_micron_verified_semis_metrics(self):
        exhibit = REPO / 'sec-report-tool/financials/fixtures/mu-q1fy27-ex991-slim.html'
        text = X.html_to_text(exhibit.read_text(encoding='utf-8'))
        # SEC inline footnote markup becomes spaced when html_to_text joins text nodes.
        self.assertIn('GAAP (1) | Non-GAAP (2)', text)
        self.assertIn('FQ2-27 | GAAP (1) Outlook | Non-GAAP (2) Outlook', text)
        self.assertEqual(C.classify(3674, text)[0], 'semis')
        source = '8-K EX-99.1'
        got = rows(X.valid_item(X.extract('semis', text, source)), 'kpis')
        self.assertEqual(got, {
            k: {'key': k, 'v': v, 'x': source} for k, v in {
                'gaap_gross_margin': '86.7%', 'next_quarter_revenue': '$68B ± $1.5B',
                'next_quarter_gaap_eps': '$43.15 ± $1.00', 'net_capex': '$11.73B',
            }.items()
        })
        # An annual or skipped-quarter outlook, or non-GAAP-first table, cannot fill GAAP guidance.
        for altered in (text.replace('FQ2-27 | GAAP', 'FQ3-27 | GAAP'),
                        text.replace('FQ2-27 | GAAP (1) Outlook | Non-GAAP (2) Outlook',
                                     'FQ2-27 | Non-GAAP (2) Outlook | GAAP (1) Outlook')):
            bad = rows(X.extract('semis', altered, source), 'kpis')
            self.assertNotIn('next_quarter_gaap_eps', bad)
            self.assertNotIn('next_quarter_revenue', bad)

    def test_semis_does_not_swap_guidance_prior_or_non_gaap_for_actuals(self):
        text = ('Non-GAAP gross margin was 78%. GAAP gross margin is expected to be 68%.\n'
                'Prior-year HBM revenue was $10 billion. We estimate NAND revenue was $9 billion.\n'
                'GAAP diluted earnings per share was $2.04. Revenue was $60 billion.')
        self.assertEqual(X.extract('semis', text, '8-K'), [])
        self.assertEqual(rows(X.extract('semis', 'Q3 Gross Margin: 52.8% GAAP gross margin; 58.4% non-GAAP gross margin.', '8-K'), 'kpis')
                         ['gaap_gross_margin']['v'], '52.8%')
        text = ('Full Year Fiscal 2026 Results\nCapital expenditures were $257.6 million.\n'
                'Fourth Quarter Fiscal 2026 Results\nCapital expenditures were $127.2 million.\n'
                'First Quarter Fiscal 2027 Guidance\nCapital expenditures were $80 million.')
        self.assertEqual(rows(X.extract('semis', text, '8-K'), 'kpis')['capex']['v'], '$127.2M')

    def test_semis_reads_two_cell_bullet_layout_but_not_data_tables(self):
        marvell = X.html_to_text("""<table>
          <tr><td>·</td><td>Q3 gross margin: 52.8% GAAP gross margin; 58.4% non-GAAP gross margin.</td></tr>
          <tr><td>·</td><td>GAAP gross margin is expected to be 55.3%.</td></tr>
          <tr><td>GAAP gross margin</td><td>52.7%</td><td>50.8%</td></tr>
        </table>""")
        self.assertIn('· | Q3 gross margin:', marvell)
        got = rows(X.valid_item(X.extract('semis', marvell, '8-K EX-99.1')), 'kpis')
        self.assertEqual({k: r['v'] for k, r in got.items()}, {'gaap_gross_margin': '52.8%'})

        photronics = X.html_to_text("""<p>Full Year Fiscal 2026 Results</p>
          <table><tr><td>•</td><td>Capital expenditures were $257.6 million.</td></tr></table>
          <p>Fourth Quarter Fiscal 2026 Results</p>
          <table><tr><td>•</td><td>Capital expenditures were $127.2 million.</td></tr></table>
          <p>First Quarter Fiscal 2027 Guidance</p>
          <table><tr><td>•</td><td>Capital expenditures are expected to be $80 million.</td></tr></table>""")
        self.assertIn('• | Capital expenditures were $127.2 million.', photronics)
        got = rows(X.valid_item(X.extract('semis', photronics, '8-K EX-99.1')), 'kpis')
        self.assertEqual({k: r['v'] for k, r in got.items()}, {'capex': '$127.2M'})

        not_prose = '• | GAAP gross margin was 17% | 22%\nGAAP gross margin | 44% | 40%\n• | GAAP gross margin is expected to be 30%.'
        self.assertEqual(X.extract('semis', not_prose, '8-K'), [])

    def test_crwv_exact(self):
        b = blocks_of('cloud_data_center', 'crwv_ex991.html')
        self.assertEqual(sent(b, 'backlog'), {'amount': '$132.5'})
        p = {r['key']: r for r in next(x for x in b if x.get('lab') == 'power')['rows']}
        self.assertEqual(p['active']['v'], '>1.7GW')
        self.assertEqual(p['active']['d'], '+200MW')
        self.assertEqual(p['contracted']['v'], '>4.6GW')
        self.assertEqual(p['contracted']['d'], '+900MW')
        self.assertEqual(p['outside_us']['v'], '>1.3GW')
        self.assertNotIn('d', p['outside_us'])
        self.assertEqual((p['ye_target']['v'], p['ye_target']['slots']), ('>1.85GW', {'year': '2026'}))
        self.assertEqual(list(p), ['active', 'contracted', 'outside_us', 'ye_target'])
        self.assertEqual(sent(b, 'power_doubled'), {})
        self.assertEqual(sent(b, 'intl_countries'), {'countries': ['India', 'Indonesia', 'Spain']})
        names = {x['lab']: x['names'] for x in b if x['k'] == 'names'}
        self.assertEqual(names['expanded'], ['OpenAI', 'Perplexity', 'Cohere', 'Jane Street'])
        self.assertEqual(names['newcust'], ['Canva', 'Substack', 'Wayve'])
        prod = {r['key']: r['v'] for r in next(x for x in b if x.get('lab') == 'products')['rows']}
        self.assertEqual(prod, {'launched': 'CoreWeave Forge', 'in_production': 'NVIDIA Vera Rubin NVL72'})

    def test_crwv_negatives(self):
        b = blocks_of('cloud_data_center', 'crwv_ex991.html')
        blob = json.dumps(b, ensure_ascii=False)
        for bad in ('3.66', '3,661', '1.27', '168', '"+1.7GW"', '+4.6GW', 'data cent', '"nm": "Meta"'):
            self.assertNotIn(bad, blob)
        p = {r['key']: r for r in next(x for x in b if x.get('lab') == 'power')['rows']}
        self.assertNotIn('+1.7', p['active']['d'])            # level is not a delta
        self.assertNotEqual(p['contracted']['v'], '>900MW')   # delta is not the level
        self.assertFalse(any(x.get('lab') == 'contracts' for x in b))   # 8-K has no contract dollars

    def test_crwv_year_end_year_comes_from_the_period(self):
        b = blocks_of('cloud_data_center', 'crwv_ex991.html', end='2027-03-31')
        p = {r['key']: r for r in next(x for x in b if x.get('lab') == 'power')['rows']}
        self.assertEqual(p['ye_target']['slots'], {'year': '2027'})
        b = X.extract('cloud_data_center', fx('crwv_ex991.html'), 'x', {})     # year taken from the exhibit's own period
        p = {r['key']: r for r in next(x for x in b if x.get('lab') == 'power')['rows']}
        self.assertEqual(p['ye_target']['slots'], {'year': '2026'})
        t = 'Active power was over 1.7 GW. We expect more than 1.85 gigawatts of active power at year-end.'
        self.assertFalse(any(r['key'] == 'ye_target' for x in X.extract('cloud_data_center', t, 'x', {}) for r in x.get('rows', [])))   # no year known, nothing invented

    def test_crwv_10q_contracts(self):
        c = X.contracts_from_10q(fx('crwv_10q.html'), '10-Q')
        rws = {r['nm']: r['v'] for r in next(x for x in c if x.get('lab') == 'contracts')['rows']}
        self.assertEqual(rws, {'Meta': '~$21B', 'OpenAI': '~$6.5B'})
        self.assertEqual(sent(c, 'order_from'), {'name': 'Meta', 'month': 3, 'year': '2026'})
        self.assertEqual(sent(c, 'commit_until'), {'name': 'OpenAI', 'month': 5, 'year': '2031'})
        self.assertNotIn('.0', json.dumps(c))
        self.assertEqual(X.contracts_from_10q(fx('crwv_ex991.html'), '10-Q'), [])

    def test_teva_exact(self):
        b = blocks_of('pharma_biotech', 'teva_ex991.html')
        self.assertEqual([x.get('lab') or x.get('id') for x in b], ['brands', 'outlook', 'regions', 'fda_approved', 'nda_accepted', 'peak_sales'])
        br = [(r.get('nm') or r['key'], r['v']) for r in b[0]['rows']]
        self.assertEqual(br, [('AUSTEDO', '$751M +21%'), ('AJOVY', '$269M +61%'), ('UZEDY', '$85M +96%'), ('combined', '~$1.1B +33%')])
        o = [(r['nm'], r['v']) for r in b[1]['rows']]
        self.assertEqual(o, [('AUSTEDO', '$2.55\u20132.65B'), ('AJOVY', '$930\u2013960M'), ('UZEDY', '$290\u2013310M')])
        self.assertEqual(b[1]['slots'], {'year': '2026'})
        reg = [(r['key'], r['v']) for r in b[2]['rows']]
        self.assertEqual(reg, [('reg.us', '$1.87B \u221211%'), ('reg.eu', '$1.32B +7%'), ('reg.intl', '$592M +6%')])
        self.assertEqual(sent(b, 'fda_approved'), {'drug': 'WELTRUZA', 'month': 10, 'year': '2026'})
        self.assertEqual(sent(b, 'nda_accepted'), {'drug': 'ecopipam', 'ind': 'tourette', 'quarter': '1', 'year': '2027'})
        self.assertEqual(sent(b, 'peak_sales'), {'area': 'schizophrenia', 'amount': '$1.5\u20132.0B'})

    def test_teva_negatives(self):
        b = blocks_of('pharma_biotech', 'teva_ex991.html')
        blob = json.dumps(b, ensure_ascii=False)
        for bad in ('COPAXONE', 'EBITDA', '4.4', '4,395', '0.86', '0.20', '$38M', 'AUSTEDO XR', '"May"', '1.5B +7%'):
            self.assertNotIn(bad, blob)
        self.assertEqual(len([r for r in b[0]['rows'] if r.get('nm')]), 3)
        self.assertNotIn("combined", [r.get('nm') for r in b[0]['rows']])

    def test_teva_old_approval_is_rejected(self):
        t = 'The FDA approved AUSTEDO XR in May 2024 for adults. Teva received FDA approval for WELTRUZA in the U.S. in October 2026 for adults.'
        self.assertEqual(sent(X.extract('pharma_biotech', t, 'x', {'end': '2026-09-30'}), 'fda_approved')['drug'], 'WELTRUZA')
        t = 'The FDA approved AUSTEDO XR in May 2024 for adults.'
        self.assertIsNone(sent(X.extract('pharma_biotech', t, 'x', {'end': '2026-09-30'}), 'fda_approved'))

    def test_teva_regions_from_column_header_table(self):
        b = X.extract('pharma_biotech', fx('layout_regions.html'), 'x', {})
        reg = [(r['key'], r['v']) for r in next(x for x in b if x.get('lab') == 'regions')['rows']]
        self.assertEqual(reg, [('reg.us', '$1.87B \u221211%'), ('reg.eu', '$1.32B +7%'), ('reg.intl', '$592M +6%')])
        # no unit line, no regions
        self.assertFalse(any(x.get('lab') == 'regions' for x in X.extract('pharma_biotech', fx('layout_regions.html').replace('(U.S. $ in millions)', ''), 'x', {})))

    def test_wrapped_lines_and_footnotes(self):
        self.assertEqual(X.sentences('Revenue backlog1 was approximately $132.5\nbillion as of Sept. 30. Next one.')[0], 'Revenue backlog was approximately $132.5 billion as of Sept. 30')
        self.assertEqual(X.clean_marks('Revenue backlog1 was'), 'Revenue backlog was')

    def test_power_units(self):
        for txt, v, d in (('Added more than 200 megawatts of active power to reach over 1.7 gigawatts.', '>1.7GW', '+200MW'),
                          ('Added 300 MWs of active power to reach approximately 2.1 GWs.', '~2.1GW', '+300MW')):
            row = next(r for r in next(x for x in X.extract_cloud(txt, 'x') if x.get('lab') == 'power')['rows'] if r['key'] == 'active')
            self.assertEqual((row['v'], row['d']), (v, d))

    def test_power_doubled_needs_all_cues(self):
        self.assertIsNotNone(sent(X.extract_cloud('Added 200 MW of active power, doubling our active footprint since the start of the year.', 'x'), 'power_doubled'))
        self.assertIsNone(sent(X.extract_cloud('Added 200 MW of active power, doubling our active footprint.', 'x'), 'power_doubled'))
        self.assertIsNone(sent(X.extract_cloud('Revenue doubled since the start of the year. Active power was 1.7 GW.', 'x'), 'power_doubled'))

    def test_countries_closed_dictionary(self):
        ok = 'Broadened our international footprint to more than 1.3 GW of contracted power including India, Indonesia, and Spain.'
        self.assertEqual(sent(X.extract_cloud(ok, 'x'), 'intl_countries'), {'countries': ['India', 'Indonesia', 'Spain']})
        bad = ok.replace('Spain', 'Atlantis')
        self.assertIsNone(sent(X.extract_cloud(bad, 'x'), 'intl_countries'))      # whole sentence dropped

    def test_newcust_only_under_customer_wins(self):
        t = '\u2022Platform news\n\u25e6Partner of choice for leading enterprises, including Canva and Wayve\n'
        self.assertFalse(any(x.get('lab') == 'newcust' for x in X.extract_cloud(t, 'x')))

    def test_ye_target_without_year_in_sentence(self):
        t = 'We continue to expect more than 1.85 gigawatts of active power at year-end.'
        row = next(x for x in X.extract_cloud(t, 'x', {'year': '2026'}) if x.get('lab') == 'power')['rows'][0]
        self.assertEqual((row['key'], row['v'], row['slots']), ('ye_target', '>1.85GW', {'year': '2026'}))

    def test_no_headline_numbers(self):
        for name, tpl in (('crwv_ex991.html', 'cloud_data_center'), ('teva_ex991.html', 'pharma_biotech')):
            for blk in blocks_of(tpl, name):
                for r in blk.get('rows', []):
                    self.assertFalse(X.BANNED_ROW.match(str(r.get('nm') or r.get('key'))))

    def test_banned_rows_are_dropped(self):
        b = X.valid_item([{'k': 'rows', 'lab': 'kpis', 'rows': [{'key': 'revenue', 'v': '1'}, {'nm': 'EPS', 'v': '2'}], 'x': 'x'}])
        self.assertEqual(b, [])

    def test_other_templates(self):
        self.assertEqual(rows(X.extract('banks', fx('bank.html'), 'x'), 'kpis')['nim']['v'], '3.21%')
        self.assertEqual(rows(X.extract('retail', fx('retailer.html'), 'x'), 'kpis')['comp_sales']['v'], '+2.4%')
        self.assertEqual(rows(X.extract('software_saas', fx('saas.html'), 'x'), 'kpis')['rpo']['v'], '$4.2B')

    def test_headline_only_gives_nothing(self):
        for tpl in ('generic', 'banks', 'retail', 'pharma_biotech', 'cloud_data_center'):
            self.assertEqual(X.valid_item(X.extract(tpl, fx('headline_only.html'), 'x')), [])
        self.assertEqual(X.valid_item(X.extract('cloud_data_center', '', 'x')), [])


class Dictionary(unittest.TestCase):
    def test_every_block_id_is_in_dictionary(self):
        blocks = X.extract('cloud_data_center', fx('crwv_ex991.html'), 'x') + X.extract('pharma_biotech', fx('teva_ex991.html'), 'x')
        for b in blocks:
            if b['k'] == 'sentence':
                self.assertIn(b['id'], D.SENTENCES)
            if b['k'] in ('rows', 'names'):
                self.assertIn(b['lab'], D.LABELS)
            for r in b.get('rows', []):
                if 'key' in r:
                    self.assertIn(r['key'], D.ROWS)

    def test_no_sentence_ends_with_ltr_then_period(self):
        for sid, (he, en) in D.SENTENCES.items():
            self.assertFalse(re.search(r'\{(?:drug|name\d?|amount)\}\.$', he), sid)

    def test_index_html_and_english_are_in_sync(self):
        html = (REPO / 'index.html').read_text(encoding='utf-8')
        en = (REPO / 'i18n-en.js').read_text(encoding='utf-8')
        self.assertIn(G.js_block(), html)
        for i, (k, he, en_s) in {v: (k, h, e) for k, (v, h, e) in G.ids().items()}.items() if False else []:
            pass
        for k, (i, he, e) in G.ids().items():
            self.assertIn(json.dumps(i) + ': ' + json.dumps(e, ensure_ascii=False), en)


class Transport(unittest.TestCase):
    def test_interval_is_one_second(self):
        self.assertGreaterEqual(MIN_INTERVAL_SEC, 1.0)
        self.assertGreaterEqual(SummaryTransport().min_interval, 1.0)
        self.assertIn('Savtra12@gmail.com', SummaryTransport().user_agent)


class FakeTransport:
    def __init__(self, docs, hold_on=None):
        self.docs, self.calls, self.hold_on = docs, [], hold_on

    def _get(self, url):
        self.calls.append(url)
        if self.hold_on and self.hold_on in url:
            raise AccessHeld('HTTP 429')
        return self.docs.get(url)

    def get_json(self, url):
        v = self._get(url)
        return json.loads(v) if v else None

    def get_text(self, url):
        return self._get(url)


def make_repo(tmp, events, docs_per):
    root = Path(tmp)
    (root / 'reports.json').write_text(json.dumps([{'סימול': s, 'תאריך': d} for s, d in events], ensure_ascii=False), encoding='utf-8')
    (root / 'report-links-all.json').write_text(json.dumps({'symbols': {'CRWV': {'cik': '0001769628'}, 'TEVA': {'cik': '0000818686'}}}), encoding='utf-8')
    (root / 'scripts').mkdir()
    (root / 'scripts' / 'earnings-live-window.cjs').write_text('process.exit(1)\n')   # outside the window
    return root


def subs(cik, filed, form='8-K', items='2.02,9.01', sic=7372):
    return json.dumps({'sic': sic, 'filings': {'recent': {'form': [form], 'filingDate': [filed], 'accessionNumber': ['0001769628-26-000461'], 'items': [items]}}})


INDEX_HTML = '<table><tr><td>1</td><td>d</td><td><a href="/Archives/edgar/data/1769628/000176962826000461/ex991.htm">ex991.htm</a></td><td>EX-99.1</td></tr></table>'


class Generator(unittest.TestCase):
    def docs(self, fixture='crwv_ex991.html'):
        base = 'https://www.sec.gov/Archives/edgar/data/1769628/000176962826000461/'
        return {
            'https://data.sec.gov/submissions/CIK0001769628.json': subs('1769628', '2026-11-10'),
            base + '0001769628-26-000461-index.htm': INDEX_HTML,
            base + 'ex991.htm': (TESTS / 'fixtures' / fixture).read_text(encoding='utf-8'),
        }

    def test_writes_item_shard_and_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
            t = FakeTransport(self.docs())
            r = B.run(root, t, '2026-10-01', '2026-11-30')
            self.assertEqual((r['ok'], r['skipped']), (1, 0))
            shard = json.loads((root / 'report-summaries' / '2026-11.json').read_text(encoding='utf-8'))
            it = shard['items']['CRWV|2026-11-10']
            self.assertEqual(it['t'], 'cloud_data_center')
            self.assertEqual(it['s']['8-K'], {'acc': '0001769628-26-000461', 'ex': 'EX-99.1', 'filed': '2026-11-10'})
            self.assertEqual(it['p'], {'end': '2026-09-30'})
            idx = json.loads((root / 'report-summaries.json').read_text(encoding='utf-8'))
            self.assertEqual(idx['months']['2026-11']['n'], 1)
            self.assertNotIn('<', json.dumps(it))   # no raw HTML stored
            self.assertTrue(all(len(json.dumps(b)) < 500 for b in it['b']))   # no long excerpts
            st = json.loads((root / 'report-summaries-resume.json').read_text(encoding='utf-8'))
            self.assertEqual(st['done']['CRWV|2026-11-10'], 'ok')

    def test_headline_only_emits_no_item(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
            r = B.run(root, FakeTransport(self.docs('headline_only.html')), '2026-10-01', '2026-11-30')
            self.assertEqual((r['ok'], r['skipped']), (0, 1))
            self.assertFalse((root / 'report-summaries' / '2026-11.json').exists())

    def test_filing_must_be_within_one_day(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
            d = self.docs()
            d['https://data.sec.gov/submissions/CIK0001769628.json'] = subs('1769628', '2026-11-13')
            r = B.run(root, FakeTransport(d), '2026-10-01', '2026-11-30')
            self.assertEqual(r['skipped'], 1)

    def test_403_429_stops_and_checkpoints_without_retry(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10'), ('TEVA', '2026-11-11')], None)
            t = FakeTransport(self.docs(), hold_on='ex991.htm')
            r = B.run(root, t, '2026-10-01', '2026-11-30')
            self.assertEqual(r['status'], 'access_held')
            self.assertEqual(sum(1 for c in t.calls if 'ex991.htm' in c), 1)   # no retry
            self.assertFalse(any('CIK0000818686' in c for c in t.calls))       # nothing after the hold
            st = json.loads((root / 'report-summaries-resume.json').read_text(encoding='utf-8'))
            self.assertIn('hold', st)
            self.assertNotIn('CRWV|2026-11-10', st['done'])

    def test_resume_skips_done_events(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
            B.run(root, FakeTransport(self.docs()), '2026-10-01', '2026-11-30')
            t2 = FakeTransport(self.docs())
            B.run(root, t2, '2026-10-01', '2026-11-30')
            self.assertEqual(t2.calls, [])

    def test_refuses_inside_live_window(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
            (root / 'scripts' / 'earnings-live-window.cjs').write_text('process.exit(0)\n')
            t = FakeTransport(self.docs())
            self.assertEqual(B.run(root, t, '2026-10-01', '2026-11-30')['status'], 'window')
            self.assertEqual(t.calls, [])

    def test_never_writes_reports_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
            before = (root / 'reports.json').read_bytes()
            B.run(root, FakeTransport(self.docs()), '2026-10-01', '2026-11-30')
            self.assertEqual(before, (root / 'reports.json').read_bytes())

    def test_window_range_filters_events(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-09-30'), ('CRWV', '2026-10-01'), ('TEVA', '2026-12-01')], None)
            self.assertEqual(B.load_events(root, '2026-10-01', '2026-11-30'), [('CRWV', '2026-10-01')])


NO_WINDOW = staticmethod(lambda root, ahead=0: False)


def read_state(root):
    return json.loads((Path(root) / 'report-summaries-resume.json').read_text(encoding='utf-8'))


def shard_items(root):
    out = {}
    for f in (Path(root) / 'report-summaries').glob('*.json'):
        out.update(json.loads(f.read_text(encoding='utf-8'))['items'])
    return out


class Nightly(unittest.TestCase):
    TODAY = date(2026, 11, 11)     # an event dated 2026-11-10 is "yesterday"

    def docs(self, fixture='crwv_ex991.html'):
        return Generator().docs(fixture)

    def test_yesterday_is_picked_up(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
            r = B.run(root, FakeTransport(self.docs()), mode='nightly', gate=lambda *a: False, today=self.TODAY)
            self.assertEqual(r['ok'], 1)
            self.assertIn('CRWV|2026-11-10', shard_items(root))

    def test_window_is_yesterday_back_three_days_inclusive(self):
        with tempfile.TemporaryDirectory() as tmp:
            ev = [('CRWV', '2026-11-10'), ('CRWV', '2026-11-07'), ('CRWV', '2026-11-06'), ('CRWV', '2026-11-11')]
            root = make_repo(tmp, ev, None)
            t = FakeTransport({})
            B.run(root, t, mode='nightly', gate=lambda *a: False, today=self.TODAY)
            self.assertEqual(sorted(k for k in read_state(root)['done']), ['CRWV|2026-11-07', 'CRWV|2026-11-10'])

    def test_event_with_a_summary_is_skipped(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
            B.run(root, FakeTransport(self.docs()), mode='nightly', gate=lambda *a: False, today=self.TODAY)
            t2 = FakeTransport(self.docs())
            B.run(root, t2, mode='nightly', gate=lambda *a: False, today=self.TODAY)
            self.assertEqual(t2.calls, [])

    def test_retries_a_missing_filing_once_per_night_up_to_three_times(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
            d = self.docs()
            d['https://data.sec.gov/submissions/CIK0001769628.json'] = subs('1769628', '2026-11-20')   # not filed yet
            counts = []
            for day in (11, 11, 12, 13, 14):
                t = FakeTransport(d)
                B.run(root, t, mode='nightly', gate=lambda *a: False, today=date(2026, 11, day))
                counts.append(len(t.calls))
            self.assertEqual(counts, [1, 0, 1, 1, 0])    # same night: no second try; fourth try: capped

    def test_incremental_does_not_clear_backfill_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10'), ('TEVA', '2026-10-05')], None)
            B.run(root, FakeTransport({}), '2026-10-01', '2026-10-31', mode='backfill', gate=lambda *a: False, today=self.TODAY)
            before = read_state(root)
            B.run(root, FakeTransport(self.docs()), mode='nightly', gate=lambda *a: False, today=self.TODAY)
            st = read_state(root)
            self.assertEqual(st['backfill'], before['backfill'])
            self.assertTrue(st['done']['TEVA|2026-10-05'].startswith('skip:'))
            self.assertEqual(st['complete'], before['complete'])

    def test_hold_from_either_pass_stops_both(self):
        for hold_on in ('submissions/CIK0001769628', 'ex991.htm'):
            with tempfile.TemporaryDirectory() as tmp:
                root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
                t = FakeTransport(self.docs(), hold_on=hold_on)
                r = B.run(root, t, mode='nightly', gate=lambda *a: False, today=self.TODAY)
                self.assertEqual(r['status'], 'access_held')
                self.assertIn('hold', read_state(root))
                t2 = FakeTransport(self.docs())
                for mode, kw in (('backfill', {'since': '2026-10-01', 'until': '2026-11-30'}), ('nightly', {}), ('enrich', {})):
                    r2 = B.run(root, t2, mode=mode, gate=lambda *a: False, today=self.TODAY, **kw)
                    self.assertEqual(r2['status'], 'access_held')
                self.assertEqual(t2.calls, [])
                self.assertIn('hold', read_state(root))      # never cleared by a run

    def test_backfill_hold_blocks_incremental_in_the_same_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('TEVA', '2026-10-05'), ('CRWV', '2026-11-10')], None)
            B.run(root, FakeTransport({}), '2026-10-01', '2026-10-31', mode='backfill', gate=lambda *a: False, today=self.TODAY)
            st = read_state(root); st['complete'] = False; st['done'] = {}
            (root / 'report-summaries-resume.json').write_text(json.dumps(st), encoding='utf-8')
            t = FakeTransport({}, hold_on='CIK0000818686')
            r = B.run(root, t, mode='nightly', gate=lambda *a: False, today=self.TODAY)
            self.assertEqual(r['status'], 'access_held')
            self.assertFalse(any('CIK0001769628' in c for c in t.calls))

    def test_enrich_adds_10q_facts_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
            B.run(root, FakeTransport(self.docs()), mode='nightly', gate=lambda *a: False, today=self.TODAY)
            self.assertFalse(any(b.get('lab') == 'contracts' for b in shard_items(root)['CRWV|2026-11-10']['b']))
            # the 10-Q shows up in report-links-all
            (root / 'report-links-all.json').write_text(json.dumps({'symbols': {'CRWV': {'cik': '0001769628', 'sha256': 'abc'}}}), encoding='utf-8')
            (root / 'report-links-all').mkdir()
            url = 'https://www.sec.gov/Archives/edgar/data/1769628/000176962826000465/crwv-20260930.htm'
            (root / 'report-links-all' / 'CRWV.abc.json').write_text(json.dumps({'symbols': {'CRWV': {'ledger': [{'period_end': '2026-09-30', 'filing_date': '2026-11-10', 'url': url}]}}}), encoding='utf-8')
            d = self.docs(); d[url] = (TESTS / 'fixtures' / 'crwv_10q.html').read_text(encoding='utf-8')
            t = FakeTransport(d)
            B.run(root, t, mode='nightly', gate=lambda *a: False, today=self.TODAY)
            self.assertEqual(t.calls, [url])
            it = shard_items(root)['CRWV|2026-11-10']
            self.assertEqual(it['s']['10-Q']['acc'], '0001769628-26-000465')
            labs = [b.get('lab') or b.get('id') for b in it['b']]
            self.assertEqual(labs, ['backlog', 'power', 'power_doubled', 'intl_countries', 'contracts', 'order_from', 'commit_until', 'expanded', 'newcust', 'products'])
            t2 = FakeTransport(d)
            B.run(root, t2, mode='nightly', gate=lambda *a: False, today=self.TODAY)
            self.assertEqual(t2.calls, [])


class EventErrors(unittest.TestCase):
    """R1: one bad event never ends the chunk."""

    def run_case(self, exc, final):
        import http.client
        events = [('CRWV', '2026-11-10'), ('TEVA', '2026-11-10')]
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, events, None)
            d = Generator().docs()

            class Bad(FakeTransport):
                def _get(self, url):
                    self.calls.append(url)
                    if 'CIK0001769628' in url:
                        raise exc
                    return self.docs.get(url)
            t = Bad(d)
            r = B.run(root, t, '2026-10-01', '2026-11-30', gate=lambda *a: False, today=date(2026, 11, 20))
            self.assertTrue((root / 'report-summaries-resume.json').exists())
            st = read_state(root)
            self.assertIn('TEVA|2026-11-10', st['done'])           # the next event was still processed
            if final:
                self.assertEqual(st['done']['CRWV|2026-11-10'], 'skip:error:' + type(exc).__name__)
                t2 = Bad(d)
                B.run(root, t2, mode='nightly', gate=lambda *a: False, today=date(2026, 11, 21))
                self.assertFalse(any('CIK0001769628' in c for c in t2.calls))      # not requested again
            else:
                self.assertNotIn('CRWV|2026-11-10', st['done'])      # transient: not recorded

    def test_timeout_error(self):
        self.run_case(TimeoutError('read timed out'), False)

    def test_incomplete_read(self):
        import http.client
        self.run_case(http.client.IncompleteRead(b'x'), False)

    def test_json_decode_error(self):
        self.run_case(json.JSONDecodeError('bad', 'x', 0), False)

    def test_value_error_from_url_check_is_a_final_skip(self):
        self.run_case(ValueError('only official https SEC endpoints are allowed'), True)

    def test_unexpected_exception_is_a_final_skip(self):
        self.run_case(KeyError('x'), True)

    def test_gate_script_crash_fails_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [], None)
            g = root / 'scripts' / 'earnings-live-window.cjs'
            g.write_text('process.exit(1)\n'); self.assertFalse(B.in_live_window(root, 15))
            g.write_text('throw new Error("boom")\n'); self.assertTrue(B.in_live_window(root, 15))
            g.write_text('console.error("x"); process.exit(1)\n'); self.assertTrue(B.in_live_window(root, 15))
            g.write_text('process.exit(2)\n'); self.assertTrue(B.in_live_window(root, 15))


class OneSymbol(unittest.TestCase):
    def test_one_symbol_never_touches_the_stored_backfill_window(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-05'), ('CRWV', '2026-11-10'), ('TEVA', '2026-11-12')], None)
            d = Generator().docs()
            B.run(root, FakeTransport(d), '2026-10-01', '2026-11-30', mode='backfill', gate=lambda *a: False, today=date(2026, 12, 1), max_events=1)
            st = read_state(root)
            self.assertEqual(st['backfill'], {'since': '2026-10-01', 'until': '2026-11-30'})
            self.assertFalse(st['complete'])
            self.assertNotIn('TEVA|2026-11-12', st['done'])      # still pending
            B.run(root, FakeTransport(d), '2026-11-10', '2026-11-10', symbol='CRWV', mode='one-symbol', gate=lambda *a: False, today=date(2026, 12, 1))
            st = read_state(root)
            self.assertEqual(st['backfill'], {'since': '2026-10-01', 'until': '2026-11-30'})
            self.assertFalse(st['complete'])
            self.assertNotIn('TEVA|2026-11-12', st['done'])
            t = FakeTransport(d)
            B.run(root, t, mode='nightly', gate=lambda *a: False, today=date(2026, 12, 1))
            self.assertIn('TEVA|2026-11-12', read_state(root)['done'])         # the next nightly processes it

    def test_one_symbol_without_stored_window_uses_dates_as_a_local_window(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, [('CRWV', '2026-11-10')], None)
            B.run(root, FakeTransport(Generator().docs()), '2026-11-10', '2026-11-10', symbol='CRWV', mode='one-symbol', gate=lambda *a: False, today=date(2026, 12, 1))
            st = read_state(root)
            self.assertNotIn('backfill', st)
            self.assertEqual(st['done']['CRWV|2026-11-10'], 'ok')


class GateAndErrors(unittest.TestCase):
    def test_gate_is_rechecked_every_ten_events_with_lookahead(self):
        events = [('S%02d' % i, '2026-11-10') for i in range(25)]
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, events, None)
            seen = []

            def gate(r, ahead):
                seen.append(ahead)
                return len(seen) > 2          # checks: before the run, before event 1, before event 11 (closes)
            t = FakeTransport({})
            res = B.run(root, t, '2026-10-01', '2026-11-30', gate=gate, today=date(2026, 11, 11))
            self.assertEqual(res['status'], 'window')
            self.assertTrue(all(a == 15 for a in seen))
            self.assertEqual(len(seen), 3)
            self.assertEqual(res['skipped'], 10)   # 10 events processed, then the gate closed before event 11

    def test_live_window_gate_with_lookahead_uses_the_real_script(self):
        gate = REPO / 'scripts' / 'earnings-live-window.cjs'
        self.assertTrue(gate.exists())
        script = "const w=require(process.argv[1]);const d=s=>w.inWindow(new Date(s));console.log(JSON.stringify([d('2026-12-01T08:00:00Z'),d('2026-12-01T07:59:59Z')]))"
        out = subprocess.run(['node', '-e', script, str(gate)], capture_output=True, text=True).stdout
        self.assertEqual(json.loads(out), [True, False])      # 10:00:00 IL is inside, 09:59:59 IL is not

    def test_transport_errors_are_not_recorded_and_stop_after_twenty(self):
        events = [('S%02d' % i, '2026-11-10') for i in range(30)]
        with tempfile.TemporaryDirectory() as tmp:
            root = make_repo(tmp, events, None)
            (root / 'report-links-all.json').write_text(json.dumps({'symbols': {e[0]: {'cik': '%010d' % (i + 1)} for i, e in enumerate(events)}}), encoding='utf-8')

            class Boom(FakeTransport):
                def _get(self, url):
                    self.calls.append(url)
                    raise RuntimeError('network error: timed out')
            t = Boom({})
            r = B.run(root, t, '2026-10-01', '2026-11-30', gate=lambda *a: False, today=date(2026, 11, 11))
            self.assertEqual(r['status'], 'transient')
            self.assertEqual(len(t.calls), 21)
            self.assertEqual(read_state(root)['done'], {})        # nothing recorded as skipped


class GateDecision(unittest.TestCase):
    def il(self, h, m):
        from zoneinfo import ZoneInfo
        from datetime import datetime
        return datetime(2026, 12, 2, h, m, tzinfo=ZoneInfo('Asia/Jerusalem'))

    def test_quiet_period_and_window(self):
        self.assertEqual(B.gate_decision(self.il(9, 44), False)[0], 0)    # 1 minute to 09:45: under 5 minutes
        self.assertEqual(B.gate_decision(self.il(9, 45), False)[0], 0)
        self.assertEqual(B.gate_decision(self.il(9, 59), False)[0], 0)
        self.assertEqual(B.gate_decision(self.il(10, 0), True)[0], 0)
        self.assertEqual(B.gate_decision(self.il(2, 15), False)[0], 1)    # nightly start
        self.assertEqual(B.gate_decision(self.il(2, 15), True)[0], 0)

    def test_budget_is_minutes_to_next_0945(self):
        self.assertEqual(B.gate_decision(self.il(2, 15), False), (1, 90))   # 450 min, capped at 90
        self.assertEqual(B.gate_decision(self.il(9, 20), False), (1, 25))
        self.assertEqual(B.gate_decision(self.il(9, 40), False)[0], 1)      # exactly 5 minutes: go
        self.assertEqual(B.gate_decision(self.il(9, 41), False)[0], 0)      # 4 minutes: no go


class RealTransport(unittest.TestCase):
    class Resp:
        def __init__(self, status=200, body=b'{}'):
            self.status, self.body = status, body

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def getcode(self):
            return self.status

        def read(self, n=-1):
            return self.body

    def tr(self, *resps):
        calls = []
        it = iter(resps)

        def opener(req, timeout=0):
            calls.append(req.full_url)
            r = next(it)
            if isinstance(r, Exception):
                raise r
            return r
        t = SummaryTransport(opener=opener)
        t.min_interval = 0
        return t, calls

    def test_block_page_with_200_holds(self):
        t, calls = self.tr(self.Resp(200, b'<html>Request Rate Threshold Exceeded</html>'), self.Resp())
        with self.assertRaises(AccessHeld):
            t.get_bytes('https://www.sec.gov/x')
        with self.assertRaises(AccessHeld):
            t.get_bytes('https://www.sec.gov/y')
        self.assertEqual(len(calls), 1)

    def test_undeclared_tool_page_holds(self):
        t, _ = self.tr(self.Resp(200, b'<p>Your Request Originates from an Undeclared Automated Tool</p>'))
        with self.assertRaises(AccessHeld):
            t.get_bytes('https://www.sec.gov/x')

    def test_403_429_and_redirect_hold(self):
        import urllib.error
        for resp in (self.Resp(429), self.Resp(403), self.Resp(302), urllib.error.HTTPError('u', 429, 'x', {}, None), AccessHeld('redirect (HTTP 301)')):
            t, calls = self.tr(resp, self.Resp())
            with self.assertRaises(AccessHeld):
                t.get_bytes('https://data.sec.gov/x')
            with self.assertRaises(AccessHeld):
                t.get_bytes('https://data.sec.gov/y')
            self.assertEqual(len(calls), 1)

    def test_ok_and_404(self):
        t, _ = self.tr(self.Resp(200, b'abc'), self.Resp(404))
        self.assertEqual(t.get_bytes('https://www.sec.gov/a'), b'abc')
        self.assertIsNone(t.get_bytes('https://www.sec.gov/b'))

    def test_only_sec_hosts(self):
        t, _ = self.tr(self.Resp())
        with self.assertRaises(ValueError):
            t.get_bytes('https://example.com/a')


class UiBlock(unittest.TestCase):
    def test_node_ui(self):
        r = subprocess.run(['node', str(TESTS / 'ui_rsum.test.cjs')], capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


if __name__ == '__main__':
    unittest.main()
