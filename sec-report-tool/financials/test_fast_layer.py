#!/usr/bin/env python3
"""Tests for the 8-K press-release fast layer (offline)."""
import json
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(DIR))
import press_release as pr  # noqa: E402
from fast_layer import apply_release, merge_press_records, quarter_records  # noqa: E402

NVDA_PRIOR = {'2026': {'Q3': {'f': '10-Q', 'd': '2025-11-19', 'e': '2025-10-26', 'a': 'x',
                              'r': 57006000000, 'o': 36010000000, 'n': 31910000000, 'da': 751000000},
                       'Q4': {'f': '10-K', 'd': '2026-02-25', 'e': '2026-01-25', 'a': 'y', 'x': 'derived',
                              'r': 68127000000, 'o': 44299000000, 'n': 42960000000}},
              '2027': {'Q2': {'f': '10-Q', 'd': '2026-08-26', 'e': '2026-07-26', 'a': 'z',
                              'r': 96221000000, 'o': 63734000000, 'n': 59688000000}}}


def shard(p=None):
    return {'v': 1, 'sym': 'NVDA', 'cik': '0001045810', 'cur': 'USD', 'latest': ['2027', 'Q2'],
            'p': json.loads(json.dumps(p or NVDA_PRIOR))}


def table(title, header_rows, rows):
    h = ''.join('<tr>%s</tr>' % ''.join('<td>%s</td>' % c for c in r) for r in header_rows)
    b = ''.join('<tr>%s</tr>' % ''.join('<td>%s</td>' % c for c in r) for r in rows)
    return '<p>%s</p><table>%s%s</table>' % (title, h, b)


SIMPLE_HDR = [['', 'Three Months Ended', 'Nine Months Ended'],
              ['', 'October 25,', 'October 26,', 'October 25,', 'October 26,'],
              ['', '2026', '2025', '2026', '2025']]


class NvdaFixture(unittest.TestCase):
    def test_nvda_release(self):
        html = (DIR / 'fixtures' / 'nvda-q3fy27-pr-slim.html').read_text()
        notes = []
        got = pr.extract(html, quarter_records(shard()), notes)
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['e'], '2026-10-25')
        self.assertEqual(got['slot'], ('2026', 'Q3'))
        self.assertEqual(got['r'], 115844e6)
        self.assertEqual(got['o'], 77520e6)
        self.assertEqual(got['n'], 65287e6)
        self.assertEqual(got['da'], 1254e6)  # three-month cash-flow column

    def test_apply_and_supersede(self):
        html = (DIR / 'fixtures' / 'nvda-q3fy27-pr-slim.html').read_text()
        got = pr.extract(html, quarter_records(shard()))
        new = apply_release(shard(), got, '0001045810-26-000088', '2026-11-17')
        rec = new['p']['2027']['Q3']
        self.assertEqual(new['latest'], ['2027', 'Q3'])
        self.assertEqual((rec['f'], rec['src'], rec['eb']), ('8-K', 'pr', 77520000000 + 1254000000))
        self.assertIsNone(apply_release(new, got, '0001045810-26-000088', '2026-11-17'))
        # companyfacts rebuild without the quarter keeps the press-release record
        kept = merge_press_records(new, shard())
        self.assertEqual(kept['latest'], ['2027', 'Q3'])
        self.assertEqual(kept['p']['2027']['Q3']['src'], 'pr')
        # once the 10-Q is in companyfacts, the XBRL record wins
        xb = shard()
        xb['p']['2027']['Q3'] = {'f': '10-Q', 'd': '2026-11-25', 'e': '2026-10-25', 'a': 'q', 'r': 1}
        xb['latest'] = ['2027', 'Q3']
        out = merge_press_records(new, xb)
        self.assertEqual(out['p']['2027']['Q3']['f'], '10-Q')
        self.assertIsNone(apply_release(xb, got, '0001045810-26-000088', '2026-11-17'))


class December17HeaderFixtures(unittest.TestCase):
    def test_micron_release_merges_into_current_fiscal_quarter(self):
        # Prior quarter figures from the pre-existing XBRL-backed MU shard, not the exhibit.
        mu = {'v': 1, 'sym': 'MU', 'cik': '0000723125', 'cur': 'USD', 'latest': ['2026', 'Q4'], 'p': {'2026': {
            'Q1': {'f': '10-Q', 'd': '2025-12-18', 'e': '2025-11-27', 'a': '0000723125-25-000046',
                   'r': 13643e6, 'o': 6136e6, 'n': 5240e6, 'da': 2212e6},
            'Q4': {'f': '10-K', 'd': '2026-10-09', 'e': '2026-09-03', 'r': 54229e6},
        }}}
        html = (DIR / 'fixtures' / 'mu-q1fy27-ex991-slim.html').read_text(encoding='utf-8')
        notes = []
        parsed = pr.extract(html, quarter_records(mu), notes)
        self.assertIsNotNone(parsed, notes)
        self.assertEqual(parsed['scale'], 1e6)
        updated = apply_release(mu, parsed, '0000723125-26-000042', '2026-12-17')
        self.assertEqual(updated['latest'], ['2027', 'Q1'])
        rec = updated['p']['2027']['Q1']
        self.assertEqual((rec['e'], rec['r'], rec['o'], rec['n']), ('2026-12-03', 63613e6, 52763e6, 47211e6))
        mu['p']['2026']['Q1'].update(r=12000e6, n=4200e6)
        self.assertIsNone(pr.extract(html, quarter_records(mu)))

    def test_more_quarter_header_notations(self):
        self.assertTrue(pr._is_header_row(['1st Qtr.', '4th Qtr.', 'first quarter']))
        self.assertTrue(pr._is_header_row(['', 'FQ 1 – 2027', "FQ4'26", 'FQ 1 26']))
        self.assertFalse(pr._is_header_row(['Revenue', '1st Qtr.', '13,643']))
        self.assertEqual([m[0] for m in pr.GROUP_RE.finditer('1st Qtr. 4th Qtr Qtr.')],
                         ['1st Qtr.', '4th Qtr', 'Qtr.'])

    def test_slash_date_layouts_preserve_quarter_ytd_and_unit_guards(self):
        rows = [['Revenue', '$572.9', '$551.1', '4%', '$789.7', '$776.7', '2%'],
                ['Operating income (loss)', '85.5', '82.9', '3%', '(6.7)', '(9.3)', '28%'],
                ['Net income (loss)', '$62.7', '$55.9', '12%', '$(8.5)', '$(15.2)', '44%']]
        prior = [('2026', 'Q2', {'e': '2025-11-30', 'r': 551.1e6, 'o': 82.9e6, 'n': 55.9e6})]
        # The two real header dialects: mixed quarter/YTD with or without Change columns.
        for dates in (['11/30/2026', '11/30/2025', 'Change', '11/30/2026', '11/30/2025', 'Change'],
                      ['11/30/26', '11/30/25', '11/30/26', '11/30/25']):
            with self.subTest(dates=dates):
                hdr = [['Three months ended', 'Six months ended'], dates]
                html = table('Consolidated Statements of Operations (In $ Millions)', hdr, rows)
                got = pr.extract(html, prior)
                self.assertIsNotNone(got)
                self.assertEqual((got['e'], got['r'], got['o'], got['n']), ('2026-11-30', 572.9e6, 85.5e6, 62.7e6))
                self.assertIsNone(pr.extract(html.replace('$ Millions', '$ Thousands'), prior))
        self.assertFalse(pr._is_header_row(['Operating income', '11/30/26', '11/30/25', '123']))
        self.assertIsNone(pr._slash_dates(['2/30/26', '11/30/25']))


class FailSafe(unittest.TestCase):
    ROWS = [['Revenue', '$', '115,844', '$', '57,006', '$', '293,681', '$', '147,811'],
            ['Operating income', '77,520', '36,010', '194,791', '86,088'],
            ['Net income', '$', '65,287', '$', '31,910', '$', '183,297', '$', '77,107']]

    def run_one(self, html, p=None):
        notes = []
        return pr.extract(html, quarter_records(shard(p)), notes), notes

    def test_ok_simple(self):
        got, notes = self.run_one(table('Condensed Consolidated Statements of Income (In millions, except per share data)', SIMPLE_HDR, self.ROWS))
        self.assertIsNotNone(got, notes)

    def test_no_units(self):
        got, _ = self.run_one(table('Condensed Consolidated Statements of Income', SIMPLE_HDR, self.ROWS))
        self.assertIsNone(got)

    def test_wrong_units_fail_crosscheck(self):
        got, _ = self.run_one(table('Statements of Income (In thousands)', SIMPLE_HDR, self.ROWS))
        self.assertIsNone(got)

    def test_non_gaap_table_ignored(self):
        got, _ = self.run_one(table('Reconciliation of GAAP to Non-GAAP Financial Measures (In millions)', SIMPLE_HDR, self.ROWS))
        self.assertIsNone(got)

    def test_prior_year_mismatch(self):
        rows = [list(r) for r in self.ROWS]
        rows[2][4] = '30,000'
        got, notes = self.run_one(table('Statements of Income (In millions)', SIMPLE_HDR, rows))
        self.assertIsNone(got)
        self.assertTrue(any('mismatch' in n for n in notes))

    def test_no_group_header(self):
        hdr = [['', 'October 25, 2026', 'October 26, 2025']]
        rows = [[r[0]] + [c for c in r[1:] if c != '$'][:2] for r in self.ROWS]
        got, _ = self.run_one(table('Statements of Income (In millions)', hdr, rows))
        self.assertIsNone(got)

    def test_parentheses_and_percent_columns(self):
        p = json.loads(json.dumps(NVDA_PRIOR))
        p['2026']['Q3'].update({'o': -36010000000, 'n': -31910000000})
        hdr = [['', 'Three Months Ended'], ['', 'October 25, 2026', 'October 26, 2025', '% Change']]
        rows = [['Total revenues', '$', '115,844', '$', '57,006', '103', '%'],
                ['Loss from operations', '(77,520', ')', '(36,010', ')', '115', '%'],
                ['Net loss', '$', '(65,287)', '$', '(31,910)', 'n/m']]
        got, notes = self.run_one(table('Statements of Operations (in millions)', hdr, rows), p)
        self.assertIsNotNone(got, notes)
        self.assertEqual((got['o'], got['n']), (-77520e6, -65287e6))

    def test_no_prior_xbrl(self):
        got, _ = self.run_one(table('Statements of Income (In millions)', SIMPLE_HDR, self.ROWS), {'2027': NVDA_PRIOR['2027']})
        self.assertIsNone(got)


class FootnoteYearHeader(unittest.TestCase):
    """ORCL Q2 FY27 (8-K 0001193125-26-495937, filed 2026-12-14): the year-header row carries a footnote
    marker ("in Constant Currency (1)") and must still be accepted; a stray non-footnote digit still rejects it."""
    HDR = [['', 'Three Months Ended November 30,'],
           ['', '2026', '% of Revenues', '2025', '% of Revenues', '(Decrease) in US $', 'in Constant Currency (1)']]
    ROWS = [['Total revenues', '$', '22,089', '100.0', '%', '$', '16,058', '100.0', '%', '6,031', '5,899'],
            ['Operating income', '$', '7,430', '33.6', '%', '$', '4,731', '29.5', '%', '2,699', '2,620'],
            ['Net income', '$', '4,958', '22.4', '%', '$', '6,135', '38.2', '%', '(1,177)', '(1,184)']]
    PRIOR = {'2026': {'Q2': {'f': '10-Q', 'd': '2026-12-10', 'e': '2025-11-30', 'a': 'x',
                             'r': 16058000000, 'o': 4731000000, 'n': 6135000000}}}

    def run_one(self, hdr):
        html = table('Condensed Consolidated Statements of Income (In millions)', hdr, self.ROWS)
        notes = []
        return pr.extract(html, quarter_records(shard(self.PRIOR)), notes), notes

    def test_year_header_with_footnote_markers(self):
        got, notes = self.run_one(self.HDR)
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['e'], '2026-11-30')
        self.assertEqual(got['slot'], ('2026', 'Q2'))
        self.assertEqual((got['r'], got['o'], got['n']), (22089e6, 7430e6, 4958e6))
        self.assertEqual(got['pr'], 16058e6)

    def test_non_footnote_digit_still_rejects(self):
        hdr = [self.HDR[0], ['', '2026', '% of Revenues', '2025', '% of Revenues', '(Decrease) in US $',
                             'in Constant Currency, 2026 basis']]
        got, _ = self.run_one(hdr)
        self.assertIsNone(got)


class ChangeSUnitsAndFallback(unittest.TestCase):
    """CHANGE S regression tests: units handling (A1-A6) and revenue/net-income row fallback (B7).
    Each test failed before the corresponding fix."""

    def run_one(self, html, p=None):
        notes = []
        return pr.extract(html, quarter_records(shard(p)), notes), notes

    def test_a1_except_strip_bounded_to_parenthetical(self):
        # INTU 0000896878-26-000043: a disclaimer sentence must not swallow "(In millions, ...)".
        html = ('<p>Except as required by law, the company assumes no obligation to update any forward-looking statement.</p>'
                + table('Condensed Consolidated Statements of Operations (In millions, except per share data)', SIMPLE_HDR, FailSafe.ROWS))
        got, notes = self.run_one(html)
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['scale'], 1e6)
        self.assertEqual(got['r'], 115844e6)

    def test_a2_unit_phrase_from_short_table_above(self):
        # HPQ 0000047217-26-000054 / S 0001583708-26-000062: a small table above the statement carries the units.
        cover = ('<table><tr><td>Condensed Consolidated Statements of Income</td></tr>'
                 '<tr><td>(In millions)</td></tr></table>')
        got, notes = self.run_one(cover + table('Condensed Consolidated Statements of Income', SIMPLE_HDR, FailSafe.ROWS))
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['scale'], 1e6)

    KROWS = [['Revenue', '$', '115,844,000', '$', '57,006,000', '$', '293,681,000', '$', '147,811,000'],
             ['Operating income', '77,520,000', '36,010,000', '194,791,000', '86,088,000'],
             ['Net income', '$', '65,287,000', '$', '31,910,000', '$', '183,297,000', '$', '77,107,000']]

    def test_a3_dollar_000_units(self):
        # ROST 0000745732-26-000047: "($000, except per share data)".
        got, notes = self.run_one(table('Condensed Consolidated Statements of Income ($000, except per share data)', SIMPLE_HDR, self.KROWS))
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['scale'], 1e3)
        self.assertEqual(got['r'], 115844e6)

    def test_a4_money_unit_preferred_over_share_unit(self):
        # OKTA: "(dollars in millions, shares in thousands)".
        got, notes = self.run_one(table('Condensed Consolidated Statements of Income (dollars in millions, shares in thousands)', SIMPLE_HDR, FailSafe.ROWS))
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['scale'], 1e6)

    DROWS = [['Revenue', '$', '115,844,000,000', '$', '57,006,000,000', '$', '293,681,000,000', '$', '147,811,000,000'],
             ['Operating income', '77,520,000,000', '36,010,000,000', '194,791,000,000', '86,088,000,000'],
             ['Net income', '$', '65,287,000,000', '$', '31,910,000,000', '$', '183,297,000,000', '$', '77,107,000,000']]

    def test_a5_no_unit_phrase_whole_dollars(self):
        # DUOT 0001079973-26-001549 / AIDX 0001213900-26-120734: no unit phrase, whole-dollar statement.
        got, notes = self.run_one(table('Condensed Consolidated Statements of Income', SIMPLE_HDR, self.DROWS))
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['scale'], 1.0)
        self.assertEqual(got['r'], 115844e6)

    def test_a5_no_unit_phrase_thousands(self):
        got, notes = self.run_one(table('Condensed Consolidated Statements of Income', SIMPLE_HDR, self.KROWS))
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['scale'], 1e3)

    def test_a5_no_unit_phrase_no_xbrl_scale_still_rejects(self):
        # No unit phrase and neither scale reproduces the XBRL prior year: still rejected.
        rows = [list(r) for r in FailSafe.ROWS]
        got, notes = self.run_one(table('Condensed Consolidated Statements of Income', SIMPLE_HDR, rows),
                                  {'2026': {'Q3': dict(NVDA_PRIOR['2026']['Q3'], r=12345000.0),
                                            'Q4': NVDA_PRIOR['2026']['Q4']}})
        self.assertIsNone(got)

    def test_a6_non_gaap_paragraph_is_not_a_title(self):
        # PATH: "...non-GAAP reconciliations can also be found..." in a preceding paragraph leaked into the title check.
        html = ('<p>The company reminds readers that non-GAAP reconciliations can also be found later in this release '
                'and should be read together with these results</p>'
                + table('Condensed Consolidated Statements of Income (In millions)', SIMPLE_HDR, FailSafe.ROWS))
        got, notes = self.run_one(html)
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['r'], 115844e6)

    def test_a6_long_reconciliation_paragraph_is_not_a_title(self):
        # PATH 0001734722-26-000053: the sentence before the GAAP statement is a full paragraph
        # (>120 chars) mentioning non-GAAP reconciliations - not the table's title.
        html = ('<p>This earnings press release and any future releases containing such non-GAAP reconciliations can '
                'also be found on the Investor Relations page of the company at https://ir.example.com</p>'
                '<table><tr><td>Three Months Ended</td></tr><tr><td>October 25, 2026</td><td>October 26, 2025</td></tr>'
                '<tr><td>Revenue</td><td>$</td><td>115,844</td><td>$</td><td>57,006</td></tr>'
                '<tr><td>Operating income</td><td>77,520</td><td>36,010</td></tr>'
                '<tr><td>Net income</td><td>$</td><td>65,287</td><td>$</td><td>31,910</td></tr></table>')
        got, notes = self.run_one(html)
        # no unit phrase anywhere: whole-dollar scale is not confirmed (values are millions), so still None -
        # but the table must be a CANDIDATE (the paragraph did not disqualify it).
        self.assertIsNone(got)
        self.assertTrue(any('scale not confirmed' in n for n in notes), notes)

    WMT_PRIOR = {'2026': {'Q3': {'f': '10-Q', 'd': '2026-12-01', 'e': '2025-10-31', 'a': 'x',
                                 'r': 169336000000, 'o': 6000000000, 'n': 5000000000}}}

    def test_b7_revenue_row_fallback(self):
        # WMT: "total revenues" 179,496 fails the XBRL prior-year check; "net sales" 177,769/169,336 matches.
        rows = [['Total revenues', '$', '179,496', '$', '171,000', '$', '540,000', '$', '510,000'],
                ['Net sales', '177,769', '169,336', '535,000', '505,000'],
                ['Operating income', '6,500', '6,000', '19,000', '18,000'],
                ['Net income', '5,500', '5,000', '16,000', '15,000']]
        got, notes = self.run_one(table('Consolidated Statements of Income (In millions)', SIMPLE_HDR, rows), self.WMT_PRIOR)
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['r'], 177769e6)
        self.assertEqual(got['rows']['r'], 'net sales')

    def test_b7_revenue_fallback_no_match_still_rejects(self):
        rows = [['Total revenues', '$', '179,496', '$', '171,000', '$', '540,000', '$', '510,000'],
                ['Net sales', '177,769', '168,000', '535,000', '505,000'],
                ['Operating income', '6,500', '6,000', '19,000', '18,000'],
                ['Net income', '5,500', '5,000', '16,000', '15,000']]
        got, notes = self.run_one(table('Consolidated Statements of Income (In millions)', SIMPLE_HDR, rows), self.WMT_PRIOR)
        self.assertIsNone(got)

    def test_b7_alternate_within_close_tolerance_but_unequal_rejected(self):
        # An alternate row merely inside _close tolerance (177,700 vs XBRL 177,769: within 0.1%) is NOT
        # a literal prior-year match and must not be accepted; only an exactly equal alternate is.
        prior = {'2026': {'Q3': {'f': '10-Q', 'd': '2026-12-01', 'e': '2025-10-31', 'a': 'x',
                                 'r': 177769000000, 'o': 6696000000, 'n': 6143000000}}}
        rows = [['Total revenues', '$', '188,835', '$', '179,496', '$', '554,523', '$', '522,507'],
                ['Net sales', '186,757', '177,700', '548,541', '517,500'],
                ['Operating income', '7,770', '6,696', '24,646', '21,117'],
                ['Net income', '4,945', '6,143', '16,641', '17,656']]
        got, notes = self.run_one(table('Consolidated Statements of Income (In millions)', SIMPLE_HDR, rows), prior)
        self.assertIsNone(got)
        self.assertTrue(any('mismatch' in n for n in notes), notes)
        rows[1][2] = '177,769'
        got, notes = self.run_one(table('Consolidated Statements of Income (In millions)', SIMPLE_HDR, rows), prior)
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['rows']['r'], 'net sales')
        self.assertEqual(got['r'], 186757e6)

    def test_b7_consolidated_net_income_label(self):
        # WMT: "consolidated net income attributable to Walmart" is the XBRL net income (6,143); the
        # non-attributable "consolidated net income" (6,088) does not match.
        prior = {'2026': {'Q3': {'f': '10-Q', 'd': '2026-11-30', 'e': '2025-10-31', 'a': 'x',
                                 'r': 177769000000, 'o': 6696000000, 'n': 6143000000}}}
        rows = [['Net sales', '$', '186,757', '$', '177,769', '$', '548,541', '$', '517,500'],
                ['Operating income', '7,770', '6,696', '24,646', '21,117'],
                ['Consolidated net income', '5,095', '6,088', '17,114', '17,878'],
                ['Consolidated net income attributable to Walmart', '4,945', '6,143', '16,641', '17,656']]
        got, notes = self.run_one(table('Consolidated Statements of Income (In millions)', SIMPLE_HDR, rows), prior)
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['n'], 4945e6)
        self.assertEqual(got['rows']['n'], 'consolidated net income attributable to walmart')

    def test_b7_net_income_row_fallback(self):
        # BOX: "net income attributable to common stockholders" fails; plain "net income" matches the XBRL prior year.
        rows = [['Revenue', '$', '115,844', '$', '57,006', '$', '293,681', '$', '147,811'],
                ['Operating income', '77,520', '36,010', '194,791', '86,088'],
                ['Net income attributable to common stockholders', '64,000', '31,500', '182,000', '76,000'],
                ['Net income', '65,287', '31,910', '183,297', '77,107']]
        got, notes = self.run_one(table('Condensed Consolidated Statements of Income (In millions)', SIMPLE_HDR, rows))
        self.assertIsNotNone(got, notes)
        self.assertEqual(got['n'], 65287e6)
        self.assertEqual(got['rows']['n'], 'net income')


class EpsFromRelease(unittest.TestCase):
    """Board EPS: GAAP diluted EPS only from the verified income statement (share count reproduces it);
    company-labelled adjusted EPS from clearly labelled rows / sentences; anything unclear -> None."""

    def test_nvda_gaap_eps_and_share_row_not_confused(self):
        html = (DIR / 'fixtures' / 'nvda-q3fy27-pr-slim.html').read_text()
        got = pr.extract(html, quarter_records(shard()), [])
        self.assertEqual((got['eps'], got['peps']), (2.7, 1.3))   # not the 24,186 diluted share row

    def test_gaap_eps_needs_consistent_share_count(self):
        d = {'diluted': [[2.7, 1.3], [24186.0, 24483.0]]}
        self.assertEqual(pr.gaap_eps(d, 0, 1, 1e6, 65287e6, 31910e6), (2.7, 1.3))
        self.assertIsNone(pr.gaap_eps({'diluted': [[5.7, 1.3], [24186.0, 24483.0]]}, 0, 1, 1e6, 65287e6, 31910e6))
        self.assertIsNone(pr.gaap_eps({'basic': [[2.7, 1.3]]}, 0, 1, 1e6, 65287e6, 31910e6))

    def test_adjusted_eps_prose_needs_matching_gaap(self):
        html = '<p>GAAP and non-GAAP earnings per diluted share were $2.70 and $2.68, respectively.</p>'
        self.assertEqual(pr.adjusted_eps(html, '2026-10-25', 2.7), (2.68, True))
        self.assertEqual(pr.adjusted_eps(html, '2026-10-25', 2.5), (None, True))

    def test_adjusted_eps_prose_guidance_and_year_ignored(self):
        html = ('<p>Non-GAAP net income was $118 million or $1.25 per diluted share, compared to $96 million or '
                '$0.99 per diluted share for the fourth quarter of fiscal 2025.</p><p>Fiscal 2026 adjusted EPS was $4.36.</p>'
                '<p>Full-year adjusted EPS guidance of $5.00 to $5.20.</p>')
        self.assertEqual(pr.adjusted_eps(html, '2026-09-25', 0.86), (1.25, True))

    def test_conflicting_adjusted_values_none(self):
        html = '<p>Adjusted EPS was $1.10.</p><p>Adjusted EPS was $1.30.</p>'
        self.assertEqual(pr.adjusted_eps(html, '2026-09-30', 1.0), (None, True))

    def test_no_non_gaap_mention(self):
        self.assertEqual(pr.adjusted_eps('<p>Diluted EPS was $1.10.</p>', '2026-09-30', 1.1), (None, False))


class DisneyStyle(unittest.TestCase):
    """No operating-income line in the statement of operations; segment operating income in the summary table;
    adjusted EPS labelled "excluding certain items" (real DIS Q4 FY26 release)."""
    Q = [('2025', 'Q4', {'e': '2025-09-27', 'r': 22464000000, 'o': 3480000000, 'n': 1313000000}),
         ('2025', 'Q3', {'e': '2025-06-28', 'r': 23650000000, 'o': 4575000000, 'n': 5262000000})]

    def test_dis_release(self):
        html = (DIR / 'fixtures' / 'dis-q4fy26-pr.html').read_text()
        notes = []
        got = pr.extract(html, self.Q, notes)
        self.assertIsNotNone(got, notes)
        self.assertEqual((got['e'], got['slot']), ('2026-10-03', ('2025', 'Q4')))
        self.assertEqual((got['r'], got['o'], got['n'], got['eps']), (25947e6, 4970e6, 2612e6, 1.51))
        self.assertEqual(pr.adjusted_eps(html, got['e'], got['eps']), (1.77, True))

    def test_operating_income_optional_only_with_net_income(self):
        rows = [SIMPLE_HDR[0], SIMPLE_HDR[1], SIMPLE_HDR[2], ['Revenues', '120', '100', '300', '250'],
                ['Net income', '12', '10', '30', '25'], ['Other', '1', '1', '1', '1']]
        html = '<p>(in millions)</p><table>' + ''.join('<tr>' + ''.join('<td>%s</td>' % c for c in r) + '</tr>' for r in rows) + '</table>'
        q = [('2025', 'Q3', {'e': '2025-10-26', 'r': 100e6, 'o': 20e6, 'n': 10e6})]
        got = pr.extract(html, q, [])
        self.assertIsNotNone(got)
        self.assertNotIn('o', got)
        q2 = [('2025', 'Q3', {'e': '2025-10-26', 'r': 100e6, 'o': 20e6, 'n': 15e6})]   # net income does not match -> nothing
        self.assertIsNone(pr.extract(html, q2, []))


class SixK(unittest.TestCase):
    def test_results_detection(self):
        import fast_layer as fl
        yes = 'Pony AI Inc. Reports Third Quarter 2026 Unaudited Financial Results. Total revenues were US$25.4 million.'
        no = "Hafnia's Q3 2026 financial results presentation to be held on 18 November 2026."
        self.assertTrue(fl.RESULTS_RE.search(yes) and fl.MONEY_RE.search(yes))
        self.assertFalse(fl.RESULTS_RE.search(no) and fl.MONEY_RE.search(no))


def fx(name):
    return (DIR / 'fixtures' / (name + '.html')).read_text()


class FakeSec:
    """Offline stand-in for SecTransport: a filing index page and the documents it lists."""
    def __init__(self, docs, index_rows, items='Item 2.02'):
        self.docs, self.rows, self.items, self.calls = docs, index_rows, items, []

    def get_text(self, url):
        self.calls.append(url)
        if url.endswith('-index.htm'):
            rows = ''.join('<tr><td>%d</td><td>d</td><td><a href="%s">x</a></td><td>%s</td></tr>' % (i, h, t)
                           for i, (h, t) in enumerate(self.rows, 1))
            return ('<div class="infoHead">Accepted</div>\n<div class="info">2026-11-18 07:00:00</div>'
                    '<table>%s</table> %s' % (rows, self.items))
        return self.docs.get(url.rsplit('/', 1)[-1], '')


class Nov18Releases(unittest.TestCase):
    """Real 8-K / 6-K filings of 18.11.2026 that the live board missed (before-open reporters)."""
    TGT = [('2025', 'Q3', {'e': '2025-11-01', 'r': 25270000000, 'o': 948000000, 'n': 689000000})]
    LOW = [('2025', 'Q3', {'e': '2025-10-31', 'r': 20813000000, 'o': 2481000000, 'n': 1616000000})]
    TJX = [('2026', 'Q3', {'e': '2025-11-01', 'n': 1442000000})]                      # no SEC revenue in the shard
    BRBR = [('2025', 'Q4', {'e': '2025-09-30', 'o': 102200000, 'n': 59600000, 'x': 'derived'})]   # Q4 derived from the 10-K
    JJSF = [('2025', 'Q4', {'e': '2025-09-27', 'o': 11467000, 'n': 11381000, 'x': 'derived'})]

    def test_tgt_millions_header_and_change_columns(self):
        # "(millions, except per share data)" + a "Change" column after each date pair
        html = fx('tgt-q3fy26-pr')
        got = pr.extract(html, self.TGT, [])
        self.assertEqual((got['e'], got['r'], got['n'], got['o'], got['eps']), ('2026-10-31', 27067e6, 1211e6, 1672e6, 2.65))
        self.assertNotIn('r_nv', got)
        self.assertEqual(pr.adjusted_eps(html, got['e'], got['eps']), (2.65, True))

    def test_low_percent_of_sales_columns_skipped(self):
        # "Amount | % Sales" pairs: revenue was read as 100.00 (the % column) before
        html = fx('low-q3fy26-pr')
        got = pr.extract(html, self.LOW, [])
        self.assertEqual((got['r'], got['pr'], got['n'], got['eps']), (22756e6, 20813e6, 1673e6, 2.98))
        # header "Pre-Tax Earnings | Tax 1 | Net Earnings" is a header (footnote 1), not a data row of 1.0s
        self.assertEqual(pr.adjusted_eps(html, got['e'], got['eps']), (3.1, True))

    def test_tjx_revenue_fallback_through_net_income(self):
        html = fx('tjx-q3fy27-pr')
        got = pr.extract(html, self.TJX, [])
        self.assertTrue(got['r_nv'])
        self.assertEqual((got['r'], got['n'], got['pn'], got['eps']), (15952e6, 1543e6, 1442e6, 1.39))
        self.assertEqual(pr.adjusted_eps(html, got['e'], got['eps']), (1.34, True))
        wrong = [('2026', 'Q3', {'e': '2025-11-01', 'n': 1500000000})]        # net income does not match -> nothing
        self.assertIsNone(pr.extract(html, wrong, []))

    def test_brbr_derived_q4_without_revenue(self):
        html = fx('brbr-q4fy26-pr')
        got = pr.extract(html, self.BRBR, [])
        self.assertTrue(got['r_nv'])
        self.assertEqual((got['e'], got['r'], got['n']), ('2026-09-30', 692e6, 35.6e6))
        self.assertEqual(pr.adjusted_eps(html, got['e'], got['eps']), (0.22, True))

    def _filing(self, name, sym, quarters):
        import fast_layer as fl
        import tempfile
        d = Path(tempfile.mkdtemp())
        p = {}
        for y, per, rec in quarters:
            p.setdefault(y, {})[per] = dict(rec, f='10-K', a='prior')
        (d / (sym + '.json')).write_text(json.dumps({'sym': sym, 'cik': '1', 'cur': 'USD', 'p': p}))
        sec = FakeSec({'ex99.htm': fx(name)}, [('/Archives/edgar/data/1/x/ex99.htm', 'EX-99.1')])
        out = {}
        st, detail = fl.process_filing(sec, d, [sym], {'cik': '1', 'acc': 'A', 'filed': '2026-11-18'}, True, dry=True,
                                       need_parse=True, out=out)
        return st, detail, out, sec

    def test_jjsf_no_unit_phrase_parses_via_xbrl_scale(self):
        # CHANGE S: no unit statement in the GAAP table -> the scale is confirmed against XBRL (net income)
        # and the filing parses; revenue stays flagged r_nv because the shard has no prior-year revenue.
        # (Before CHANGE S this was the eps_only nopr case: adjusted EPS to the board, no GAAP record.)
        st, detail, out, sec = self._filing('jjsf-q4fy26-pr', 'JJSF', self.JJSF)
        self.assertEqual(st, 'ok')
        self.assertEqual((out['r'], out['e'], out['r_nv']), (406017e3, '2026-09-26', True))
        self.assertIn('n=33588000.0', detail)
        self.assertEqual(out['adj_eps'], 1.39)
        self.assertEqual(len(sec.calls), 2)                     # index + exhibit: no extra fetch
        st, detail, out, sec = self._filing('tgt-q3fy26-pr', 'TGT', self.TGT)
        self.assertEqual((st, out['adj_eps'], out['r'], out['r_nv']), ('ok', 2.65, 27067e6, False))

    def test_6k_results_wording(self):
        import fast_layer as fl
        for name in ('iccm-6k-9m2026-ex991', 'pre-6k-q32026-ex991'):
            sec = FakeSec({'ex99.htm': fx(name)}, [('/Archives/edgar/data/1/x/ex99.htm', 'EX-99.1')], items='')
            rec = fl.process_6k(sec, {'cik': '1', 'acc': 'A', 'filed': '2026-11-18'})
            self.assertTrue(rec['results'], name)
            self.assertTrue(rec['url'].endswith('ex99.htm'))
        # KNDI: release in the body of the 6-K itself, no EX-99 exhibit
        sec = FakeSec({'main.htm': fx('kndi-6k-9m2026-main')}, [('/Archives/edgar/data/1/x/main.htm', '6-K')], items='')
        rec = fl.process_6k(sec, {'cik': '1', 'acc': 'A', 'filed': '2026-11-18'})
        self.assertTrue(rec['results'])
        self.assertTrue(rec['url'].endswith('main.htm'))
        self.assertNotIn('eps', rec)
        # the 8-K path never reads a main document as a press release
        self.assertEqual(fl.filing_index(sec, '1', 'A')[1], [])
        no = "Hafnia's Q3 2026 financial results presentation to be held on 18 November 2026."
        self.assertFalse(fl.RESULTS_RE.search(no) and fl.MONEY_RE.search(no))


class Nov18AfterClose(unittest.TestCase):
    """Real 18.11.2026 after-close releases with gaps on the board (fixed 19.11.2026)."""
    PANW = [('2026', 'Q1', {'e': '2025-10-31', 'r': 2474000000, 'o': 309000000, 'n': 334000000})]
    WWD = [('2025', 'Q4', {'e': '2025-09-30', 'r': 995264000, 'n': 137623000, 'x': 'derived'})]
    UTI = [('2025', 'Q4', {'e': '2025-09-30', 'r': 222442000, 'o': 24986000, 'n': 18756000, 'x': 'derived'})]

    def test_panw_adjusted_eps(self):
        html = fx('panw-q1fy27-pr')
        got = pr.extract(html, self.PANW, [])
        self.assertEqual((got['e'], got['r'], got['eps']), ('2026-10-31', 3445e6, 0.57))
        self.assertEqual(pr.adjusted_eps(html, got['e'], got['eps']), (1.05, True))

    def test_wwd_summary_table_adjusted_eps(self):
        # "| Fourth Quarter 2026 | Fiscal Year 2026" / "Adjusted EPS 1 | $2.83, +35% | $9.78, +42%"; the guidance
        # "Adjusted EPS 3 | $10.20 - $10.70" table has no quarter column and is ignored
        html = fx('wwd-q4fy26-pr')
        got = pr.extract(html, self.WWD, [])
        self.assertEqual((got['r'], got['eps']), (1160198000, 2.74))
        self.assertEqual(pr.adjusted_eps(html, got['e'], got['eps']), (2.83, True))

    def test_uti_ebitda_only_is_not_non_gaap_eps(self):
        html = fx('uti-q4fy26-pr')
        got = pr.extract(html, self.UTI, [])
        self.assertEqual((got['r'], got['eps']), (235883000, 0.32))
        self.assertEqual(pr.adjusted_eps(html, got['e'], got['eps']), (None, False))   # -> GAAP diluted EPS on the board

    def test_eps_wording(self):
        yes = ['Non-GAAP net income per share, diluted $ 1.05', 'Adjusted EPS of $2.83', 'adjusted diluted earnings per share were $1.34',
               'Non-GAAP net income was $118 million or $1.25 per diluted share', 'EPS excluding certain items', 'EPS (non-GAAP) of $1.10']
        no = ['Adjusted EBITDA was $40 million', 'This release contains non-GAAP financial measures', 'non-GAAP operating income of $345 million']
        for t in yes:
            self.assertTrue(pr.NON_GAAP_EPS_TEXT.search(t), t)
        for t in no:
            self.assertFalse(pr.NON_GAAP_EPS_TEXT.search(t), t)

    def test_summary_table_needs_one_quarter_column(self):
        two = ('<table><tr><td></td><td>Third Quarter 2026</td><td>Third Quarter 2025</td></tr>'
               '<tr><td>Adjusted EPS</td><td>$1.10</td><td>$0.90</td></tr></table>')
        self.assertEqual(pr.adjusted_eps(two, '2026-09-30', None), (None, True))
        one = ('<table><tr><td>Third Quarter 2026</td><td>Nine Months 2026</td></tr>'
               '<tr><td>Adjusted EPS 1</td><td>$1.10, +22%</td><td>$3.00</td></tr></table>')
        self.assertEqual(pr.adjusted_eps(one, '2026-09-30', None), (1.1, True))


class PeriodicFeed(unittest.TestCase):
    """10-Q / 10-K watch: exact forms only, one record per accession, no CIK filter here (universal.live maps CIKs)."""
    @staticmethod
    def entry(form, cik, acc, upd='2026-11-26T20:00:00-05:00'):
        return ('<entry><title>%s - Example Corp (%s) (Filer)</title><updated>%s</updated>'
                '<summary type="html">&lt;b&gt;Filed:&lt;/b&gt; 2026-11-26 &lt;b&gt;AccNo:&lt;/b&gt; %s</summary>'
                '<link href="https://www.sec.gov/Archives/edgar/data/1/x-index.htm?accession-number=%s"/></entry>' % (form, cik, upd, acc, acc))

    class Feed:
        def __init__(self, pages):
            self.pages, self.urls = pages, []

        def get_text(self, url):
            self.urls.append(url)
            for form, body in self.pages.items():
                if 'type=' + form + '&' in url:
                    return body if 'start=0' in url else ''
            return ''

    def test_exact_forms_only(self):
        from fast_layer import periodic_filings
        q = ''.join([self.entry('10-Q', '0000001111', '0000001111-26-000001'),
                     self.entry('10-Q/A', '0000002222', '0000002222-26-000001'),
                     self.entry('10-Q', '0000001111', '0000001111-26-000001'),
                     self.entry('NT 10-Q', '0000003333', '0000003333-26-000001')])
        k = self.entry('10-K', '0000004444', '0000004444-26-000001') + self.entry('10-K/A', '0000005555', '0000005555-26-000001')
        t = self.Feed({'10-Q': '<feed>' + q + '</feed>', '10-K': '<feed>' + k + '</feed>'})
        got = periodic_filings(t, datetime(2026, 11, 26, tzinfo=timezone.utc))
        self.assertEqual(sorted(got), ['0000001111-26-000001', '0000004444-26-000001'])
        self.assertEqual(got['0000004444-26-000001']['form'], '10-K')
        self.assertEqual(got['0000001111-26-000001']['cik'], '0000001111')
        self.assertLessEqual(len(t.urls), 6)

    def test_access_held_propagates(self):
        from fast_layer import periodic_filings
        from transport import AccessHeld

        class Blocked:
            def get_text(self, url):
                raise AccessHeld('403')
        with self.assertRaises(AccessHeld):
            periodic_filings(Blocked(), datetime(2026, 11, 26, tzinfo=timezone.utc))


class DailyIndexPeriodic(unittest.TestCase):
    """daily_index_periodic: exact 10-Q / 10-K index lines only (backfill source for universal.live)."""
    IDX = ('10-Q   Alpha Corp   0000001111   20261116   edgar/data/1111/0000001111-26-000001.txt\n'
           '10-K   Beta Corp   0000002222   20261116   edgar/data/2222/0000002222-26-000002.txt\n'
           '10-Q/A   Gamma Corp   0000003333   20261116   edgar/data/3333/0000003333-26-000003.txt\n'
           '10-K/A   Delta Corp   0000004444   20261116   edgar/data/4444/0000004444-26-000004.txt\n'
           '8-K   Epsilon Corp   0000005555   20261116   edgar/data/5555/0000005555-26-000005.txt\n'
           '10-K405   Zeta Corp   0000006666   20261116   edgar/data/6666/0000006666-26-000006.txt\n'
           'NT 10-Q   Eta Corp   0000007777   20261116   edgar/data/7777/0000007777-26-000007.txt\n')

    class T:
        def __init__(self, body):
            self.body = body

        def get_text(self, url):
            if isinstance(self.body, Exception):
                raise self.body
            return self.body

    def test_exact_forms_only(self):
        from fast_layer import daily_index_periodic
        got = daily_index_periodic(self.T(self.IDX), date(2026, 11, 16))
        self.assertEqual([r['acc'] for r in got], ['0000001111-26-000001', '0000002222-26-000002'])
        self.assertEqual(got[0], {'cik': '0000001111', 'acc': '0000001111-26-000001', 'form': '10-Q',
                                  'filed': '2026-11-16', 'updated': None})
        self.assertEqual(got[1]['form'], '10-K')

    def test_missing_index_is_an_empty_day(self):
        from fast_layer import daily_index_periodic
        self.assertEqual(daily_index_periodic(self.T(RuntimeError('404')), date(2026, 11, 17)), [])

    def test_holiday_index_is_never_requested(self):
        from fast_layer import daily_index_periodic
        from transport import AccessHeld

        class T:
            stopped = False

            def __init__(self):
                self.urls = []

            def get_text(self, url):
                self.urls.append(url)
                if 'form.20261126.idx' in url:
                    raise AccessHeld('403')
                return ''
        t = T()
        self.assertEqual(daily_index_periodic(t, date(2026, 11, 26)), [])
        self.assertFalse(any('form.20261126.idx' in u for u in t.urls))
        self.assertEqual(t.urls, [])
        self.assertFalse(t.stopped)

    def test_403_on_a_trading_day_still_raises_access_held(self):
        from fast_layer import daily_index_periodic
        from transport import AccessHeld
        with self.assertRaises(AccessHeld):
            daily_index_periodic(self.T(AccessHeld('403')), date(2026, 11, 17))

    def test_python_holiday_set_matches_window_js(self):
        import re
        import fast_layer
        js = (fast_layer.ROOT.parent / 'scripts' / 'earnings-live-window.cjs')
        if not js.exists():
            js = Path(fast_layer.ROOT) / 'scripts' / 'earnings-live-window.cjs'
        text = js.read_text()
        m = re.search(r'US_HOLIDAYS\s*=\s*new Set\(\[(.*?)\]\)', text, re.S)
        self.assertIsNotNone(m)
        self.assertEqual(frozenset(re.findall(r"'(\d{4}-\d{2}-\d{2})'", m.group(1))), fast_layer.US_FULL_HOLIDAYS)


class PeriodicBackfillRun(unittest.TestCase):
    """main(): the one-time backfill flag is set only after every weekday's index was read (offline)."""
    @staticmethod
    def fake_transport(idx_body, fail_on_idx=False):
        from transport import AccessHeld

        class T:
            stopped = False

            def __init__(self):
                self.idx_urls = []

            def get_text(self, url):
                if 'daily-index' in url:
                    if fail_on_idx:
                        raise AccessHeld('403')
                    self.idx_urls.append(url)
                    return idx_body
                return ''                                             # feeds: nothing new
        return T()

    @staticmethod
    def run_main(tmp, transport):
        import fast_layer
        with mock.patch.object(fast_layer, 'SecTransport', lambda **kw: transport), \
                mock.patch.object(fast_layer, 'load_universe', lambda d: {}):
            return fast_layer.main(['--fin-dir', str(tmp), '--state', str(tmp / 'state.json'),
                                    '--periodic-out', str(tmp / 'periodic.json'), '--hours', '1'])

    def test_flag_set_only_after_every_day_succeeded(self):
        from fast_layer import PERIODIC_BACKFILL_SINCE, US_FULL_HOLIDAYS
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            t = self.fake_transport(DailyIndexPeriodic.IDX)
            self.assertEqual(self.run_main(tmp, t), 0)
            state = json.loads((tmp / 'state.json').read_text())
            today = datetime.now(timezone.utc).date()
            self.assertEqual(state.get('periodic_backfill_done'), today.isoformat())
            weekdays = [PERIODIC_BACKFILL_SINCE + timedelta(days=i)
                        for i in range((today - timedelta(days=1) - PERIODIC_BACKFILL_SINCE).days + 1)
                        if (PERIODIC_BACKFILL_SINCE + timedelta(days=i)).weekday() < 5
                        and (PERIODIC_BACKFILL_SINCE + timedelta(days=i)).isoformat() not in US_FULL_HOLIDAYS]
            self.assertEqual(len(t.idx_urls), len(weekdays))          # every weekday except holidays since 2026-11-16, once each
            self.assertFalse(any('form.20261126.idx' in u for u in t.idx_urls))
            self.assertNotIn('periodic_backfill_next', state)
            self.assertNotIn('periodic_backfill_found', state)
            out = json.loads((tmp / 'periodic.json').read_text())
            self.assertIn('0000001111-26-000001', {f['acc'] for f in out['filings']})
            t2 = self.fake_transport(DailyIndexPeriodic.IDX)
            self.assertEqual(self.run_main(tmp, t2), 0)
            self.assertEqual(t2.idx_urls, [])                         # flag set: the backfill never runs again
            self.assertTrue((tmp / 'periodic.json').exists())

    def test_access_held_leaves_flag_unset_and_nothing_written(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            t = self.fake_transport(DailyIndexPeriodic.IDX, fail_on_idx=True)
            self.run_main(tmp, t)
            state = json.loads((tmp / 'state.json').read_text())
            self.assertNotIn('periodic_backfill_done', state)         # retried in full on the next run
            self.assertNotIn('feedp', state)
            self.assertFalse((tmp / 'periodic.json').exists())

    @staticmethod
    def scripted_transport(raise_on=None):
        from transport import AccessHeld

        class T:
            stopped = False

            def __init__(self):
                self.idx_urls = []

            def get_text(self, url):
                if 'daily-index' in url:
                    self.idx_urls.append(url)
                    if raise_on and raise_on in url:
                        self.stopped = True
                        raise AccessHeld('403')
                    return DailyIndexPeriodic.IDX
                return ''
        return T()

    @staticmethod
    def expected_days(extra_skip=()):
        from fast_layer import PERIODIC_BACKFILL_SINCE, US_FULL_HOLIDAYS
        today = datetime.now(timezone.utc).date()
        out = []
        d = PERIODIC_BACKFILL_SINCE
        while d <= today - timedelta(days=1):
            if d.weekday() < 5 and d.isoformat() not in US_FULL_HOLIDAYS:
                out.append(d.strftime('%Y%m%d'))
            d += timedelta(days=1)
        return out

    def test_holiday_403_does_not_hold_and_writes_periodic(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            t = self.scripted_transport(raise_on='form.20261126.idx')
            self.assertEqual(self.run_main(tmp, t), 0)               # NOT 2: the holiday is never requested
            self.assertFalse(t.stopped)
            self.assertFalse(any('form.20261126.idx' in u for u in t.idx_urls))
            got = sorted(u.rsplit('form.', 1)[1][:8] for u in t.idx_urls)
            self.assertEqual(got, self.expected_days())
            out = json.loads((tmp / 'periodic.json').read_text())
            self.assertIn('0000001111-26-000001', {f['acc'] for f in out['filings']})
            state = json.loads((tmp / 'state.json').read_text())
            self.assertEqual(state.get('periodic_backfill_done'), datetime.now(timezone.utc).date().isoformat())
            self.assertNotIn('periodic_backfill_next', state)
            self.assertNotIn('periodic_backfill_found', state)

    def test_hold_on_trading_day_resumes_next_run_without_refetching_earlier_days(self):
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            t1 = self.scripted_transport(raise_on='form.20261117.idx')
            self.assertEqual(self.run_main(tmp, t1), 2)
            names1 = [u.rsplit('form.', 1)[1][:8] for u in t1.idx_urls]
            self.assertEqual(names1, ['20261116', '20261117'])       # nothing after the held day
            state = json.loads((tmp / 'state.json').read_text())
            self.assertNotIn('periodic_backfill_done', state)
            self.assertNotIn('feedp', state)
            self.assertFalse((tmp / 'periodic.json').exists())
            self.assertEqual(state['periodic_backfill_next'], '2026-11-17')
            self.assertEqual({r['acc'] for r in state['periodic_backfill_found']},
                             {'0000001111-26-000001', '0000002222-26-000002'})
            t2 = self.scripted_transport()
            self.assertEqual(self.run_main(tmp, t2), 0)
            names2 = [u.rsplit('form.', 1)[1][:8] for u in t2.idx_urls]
            self.assertNotIn('20261116', names2)                     # already read, not requested again
            self.assertEqual(names2, [n for n in self.expected_days() if n != '20261116'])
            out = json.loads((tmp / 'periodic.json').read_text())
            self.assertTrue({'0000001111-26-000001', '0000002222-26-000002'} <= {f['acc'] for f in out['filings']})
            state = json.loads((tmp / 'state.json').read_text())
            self.assertEqual(state.get('periodic_backfill_done'), datetime.now(timezone.utc).date().isoformat())
            self.assertNotIn('periodic_backfill_next', state)
            self.assertNotIn('periodic_backfill_found', state)


class EpsSecActuals(unittest.TestCase):
    """Board EPS from the company's own release (8-K and 6-K), frozen fixtures only (Ori brief 30.11.2026).
    The TEVA excerpt comes from teva-ex99.htm (Form 6-K EX-99, accession 0001171843-26-007054, source sha256
    06550a464b8588ff4070a67521a1f5122c5a9c3308d2ef3d1c43feebf85dcea2); the other fixtures are described in fixtures/."""

    def _pick(self, name, quarters):
        html = fx(name)
        got = pr.extract(html, quarters, [])
        self.assertIsNotNone(got, name)
        adj, mentioned = pr.adjusted_eps(html, got['e'], got.get('eps'))
        return got.get('eps'), adj, mentioned

    def test_company_figures_on_frozen_8k_fixtures(self):
        self.assertEqual(self._pick('dis-q4fy26-pr', DisneyStyle.Q)[:2], (1.51, 1.77))
        self.assertEqual(self._pick('low-q3fy26-pr', Nov18Releases.LOW)[:2], (2.98, 3.1))
        self.assertEqual(self._pick('tgt-q3fy26-pr', Nov18Releases.TGT)[:2], (2.65, 2.65))     # not AV 2.15, not guidance 10.65-11.40
        self.assertEqual(self._pick('tjx-q3fy27-pr', Nov18Releases.TJX)[1], 1.34)
        self.assertEqual(self._pick('brbr-q4fy26-pr', Nov18Releases.BRBR)[1], 0.22)
        self.assertEqual(self._pick('wwd-q4fy26-pr', Nov18AfterClose.WWD)[1], 2.83)
        eps, adj, mentioned = self._pick('uti-q4fy26-pr', Nov18AfterClose.UTI)
        self.assertEqual((eps, adj, mentioned), (0.32, None, False))                           # EBITDA is not EPS
        eps, adj, _ = self._pick('panw-q1fy27-pr', Nov18AfterClose.PANW)
        self.assertEqual((eps, adj), (0.57, 1.05))                                             # not 0.46, not guidance 1.01-1.03
        html = fx('nvda-q3fy27-pr-slim')
        got = pr.extract(html, quarter_records(shard()), [])
        self.assertEqual(pr.adjusted_eps(html, got['e'], got.get('eps'))[0], 2.68)      # "Non-GAAP" summary table, not GAAP 2.70

    def test_jjsf_eps_only(self):
        html = fx('jjsf-q4fy26-pr')
        end = pr.current_quarter_end(html)
        self.assertEqual(pr.adjusted_eps(html, end, None)[0], 1.39)

    def test_teva_6k_current_quarter_non_gaap(self):
        html = fx('teva-6k-q32026-ex991-slim')
        end = pr.current_quarter_end(html)
        self.assertEqual(end, '2026-09-30')
        adj, mentioned = pr.adjusted_eps(html, end, None)
        self.assertEqual((adj, mentioned), (0.86, True))          # not GAAP 0.20, not revenue 4.4, not outlook 1.92-2.11
        self.assertEqual(pr.gaap_diluted_current(html, end), 0.20)

    def test_6k_records(self):
        import fast_layer as fl
        sec = FakeSec({'ex99.htm': fx('teva-6k-q32026-ex991-slim')}, [('/Archives/edgar/data/1/x/ex99.htm', 'EX-99.1')], items='')
        rec = fl.process_6k(sec, {'cik': '1', 'acc': 'A', 'filed': '2026-11-18'})
        self.assertTrue(rec['results'])
        self.assertEqual((rec['adj_eps'], rec['eps'], rec['e'], rec['cur'], rec['eps_unverified']), (0.86, 0.20, '2026-09-30', 'USD', True))
        # ICCM: nine-month exhibit, no current-quarter column -> no figure at all (3.57 is a nine-month net loss per share)
        sec = FakeSec({'ex99.htm': fx('iccm-6k-9m2026-ex991')}, [('/Archives/edgar/data/1/x/ex99.htm', 'EX-99.1')], items='')
        rec = fl.process_6k(sec, {'cik': '1', 'acc': 'A', 'filed': '2026-11-18'})
        self.assertTrue(rec['results'])
        self.assertNotIn('eps', rec); self.assertNotIn('adj_eps', rec)
        # PRE: no usable per-share result
        sec = FakeSec({'ex99.htm': fx('pre-6k-q32026-ex991')}, [('/Archives/edgar/data/1/x/ex99.htm', 'EX-99.1')], items='')
        rec = fl.process_6k(sec, {'cik': '1', 'acc': 'A', 'filed': '2026-11-18'})
        self.assertNotIn('eps', rec); self.assertNotIn('adj_eps', rec)
        # KNDI: release in the 6-K body, nine months only -> no EPS
        sec = FakeSec({'main.htm': fx('kndi-6k-9m2026-main')}, [('/Archives/edgar/data/1/x/main.htm', '6-K')], items='')
        rec = fl.process_6k(sec, {'cik': '1', 'acc': 'A', 'filed': '2026-11-18'})
        self.assertNotIn('eps', rec); self.assertNotIn('adj_eps', rec)

    def test_currency_ambiguous_gives_none(self):
        import fast_layer as fl
        self.assertEqual(fl._exhibit_currency('Revenues were US$4.4 billion'), 'USD')
        self.assertIsNone(fl._exhibit_currency('Revenues were RMB 10 billion (US$1.4 billion)'))
        self.assertEqual(fl._exhibit_currency('EPS was RMB 1.2 per ADS'), 'CNY')
        self.assertIsNone(fl._exhibit_currency('Net income was $5 million'))                    # a bare $ is never enough
        self.assertEqual(fl._exhibit_currency('Net income was C$5 million'), 'OTHER')
        self.assertIsNone(fl._exhibit_currency('Net income was C$5 million (US$4 million)'))
        self.assertEqual(fl._exhibit_currency('(U.S. $ in millions) diluted EPS $0.86'), 'USD')
        self.assertIsNone(fl._exhibit_currency('Diluted EPS was R$ 1.20 (US$0.22)'))
        self.assertNotEqual(fl._exhibit_currency('Diluted EPS was $2.10. All amounts are in Canadian dollars.'), 'USD')
        self.assertNotEqual(fl._exhibit_currency('Diluted EPS was C$2.10'), 'USD')
        self.assertNotEqual(fl._exhibit_currency('Diluted EPS was HK$1.10'), 'USD')
        self.assertIsNone(fl._exhibit_currency('Diluted EPS was $0.86'))
        self.assertEqual(fl._exhibit_currency('Results (U.S. dollars in millions). We will try again.'), 'USD')    # "try" is a word, not TRY

    def test_no_shard_board_parse_uses_no_extra_request(self):
        import fast_layer as fl
        import tempfile
        d = Path(tempfile.mkdtemp())          # empty financials dir: no shard for the company
        usd = fx('jjsf-q4fy26-pr').replace('<p>', '<p>(U.S. dollars in millions, except per share data) </p><p>', 1)
        sec = FakeSec({'ex99.htm': usd}, [('/Archives/edgar/data/1/x/ex99.htm', 'EX-99.1')])
        out = {}
        st, detail = fl.process_filing(sec, d, [], {'cik': '1', 'acc': 'A', 'filed': '2026-11-18'}, True, dry=True, need_parse=True, out=out)
        self.assertEqual(st, 'nopr')
        self.assertEqual((out['adj_eps'], out.get('eps_only'), out['cur']), (1.39, True, 'USD'))
        self.assertEqual(len(sec.calls), 2)                     # filing index + exhibit
        # no explicit USD marker (bare "$" only): currency unknown -> the figure is dropped, EPS stays blank
        sec = FakeSec({'ex99.htm': fx('jjsf-q4fy26-pr')}, [('/Archives/edgar/data/1/x/ex99.htm', 'EX-99.1')])
        out = {}
        fl.process_filing(sec, d, [], {'cik': '1', 'acc': 'A', 'filed': '2026-11-18'}, True, dry=True, need_parse=True, out=out)
        self.assertNotIn('adj_eps', out)
        self.assertIsNone(out['cur'])
        # a Canadian-dollar release: cur is not USD, no EPS
        cad = fx('jjsf-q4fy26-pr').replace('<p>', '<p>All amounts are in Canadian dollars. </p><p>', 1)
        sec = FakeSec({'ex99.htm': cad}, [('/Archives/edgar/data/1/x/ex99.htm', 'EX-99.1')])
        out = {}
        fl.process_filing(sec, d, [], {'cik': '1', 'acc': 'A', 'filed': '2026-11-18'}, True, dry=True, need_parse=True, out=out)
        self.assertNotIn('adj_eps', out)
        self.assertEqual(out['cur'], 'OTHER')
        # without a board `out` the old behaviour holds
        self.assertEqual(fl.process_filing(sec, d, [], {'cik': '1', 'acc': 'A', 'filed': '2026-11-18'}, True, dry=True)[0], 'skip')

    def test_prose_negatives(self):
        def adj(text, gaap=None):
            return pr._prose_adjusted(text, gaap)
        self.assertIsNone(adj('Adjusted EBITDA was $1.5 billion.'))
        self.assertIsNone(adj('Diluted weighted average shares were 1.05 billion.'))
        self.assertIsNone(adj('The company expects Adjusted EPS of $1.00 to $1.10 for the full year.'))
        self.assertIsNone(adj('Adjusted EPS was $1.05 to $1.10 in the guidance range.'))
        self.assertIsNone(adj('Non-GAAP diluted EPS guidance for the quarter was $0.90.'))

    def test_prose_guidance_range_with_dash(self):
        self.assertIsNone(pr._prose_adjusted('Adjusted diluted EPS of $1.00-$1.10 for the quarter.'))
        self.assertIsNone(pr._prose_adjusted('Adjusted EPS was $1.00 \u2013 $1.10.'))

    def test_prose_probes_from_review(self):
        adj = pr._prose_adjusted
        self.assertIsNone(adj('Adjusted EPS of 2.5x the prior year.'))
        self.assertIsNone(adj('Non-GAAP EPS of 1.95 euro.'))
        self.assertIsNone(adj('Adjusted EPS of $1.01-$1.03 for the quarter.'))
        self.assertIsNone(adj('Adjusted EPS was $1.05-1.10.'))
        self.assertEqual(adj('Non-GAAP net income per ADS was US$1.06.'), 1.06)

    def test_prose_positives(self):
        adj = pr._prose_adjusted
        self.assertEqual(adj('Non-GAAP net income was $881 million, or $1.05 per diluted share.'), 1.05)
        self.assertEqual(adj('Adjusted diluted EPS was ($0.44).'), -0.44)
        self.assertEqual(adj('Adjusted diluted EPS was $(0.44).'), -0.44)
        self.assertEqual(adj('Adjusted diluted EPS was (0.44).'), -0.44)
        self.assertEqual(adj('Adjusted diluted EPS was -$0.44.'), -0.44)
        self.assertEqual(adj('Non-GAAP diluted EPS was $0.4.'), 0.4)
        self.assertEqual(adj('Non-GAAP diluted EPS was $0.4412.'), 0.4412)
        self.assertEqual(adj('Non-GAAP diluted earnings per ADS was $0.86.'), 0.86)
        self.assertEqual(adj('Non-GAAP earnings per American Depositary Share was $0.86.'), 0.86)
        self.assertEqual(adj('Non-GAAP net income was $12 million, or $0.31 per ADS.'), 0.31)
        self.assertEqual(adj('GAAP and non-GAAP diluted EPS were $0.57 and $1.05, respectively.', 0.57), 1.05)

    def test_ads_label_in_table(self):
        rows = [['', 'Three Months Ended'], ['', 'September 30,'], ['', '2026', '2025'],
                ['Non-GAAP diluted earnings per ADS', '0.88', '0.70'], ['Guidance non-GAAP earnings per ADS', '3.0', '2.0']]
        html = '<p>Non-GAAP diluted earnings per ADS were shown.</p><table>' + ''.join('<tr>' + ''.join('<td>%s</td>' % c for c in r) + '</tr>' for r in rows) + '</table>'
        self.assertEqual(pr.adjusted_eps(html, '2026-09-30', None), (0.88, True))


class Dec2Releases(unittest.TestCase):
    """Real releases of 2.12.2026 that were SEC-confirmed on the board but got no EPS (slimmed copies of the EX-99 exhibits; the
    prior-year records below are the SEC values printed in the same releases). Currency rule (Ori, 3.12.2026): never convert, never
    write a number in another currency."""
    Q = {
        'ai': [('2026', 'Q2', {'e': '2025-10-31', 'r': 75147000, 'n': -104668000})],
        'ntsk': [('2026', 'Q3', {'e': '2025-10-31', 'r': 184173000, 'n': -453075000})],
        'five': [('2025', 'Q3', {'e': '2025-11-01', 'r': 1038293000, 'n': 36505000})],
        'phr': [('2026', 'Q3', {'e': '2025-10-31', 'r': 120333000, 'n': 4271000})],
        'tlys': [('2025', 'Q3', {'e': '2025-11-01', 'r': 139587000, 'n': -1407000})],
        'sig': [('2026', 'Q3', {'e': '2025-11-01', 'r': 1391800000, 'n': 20000000})],
        'cxm': [('2026', 'Q3', {'e': '2025-10-31', 'r': 219068000, 'n': 2904000})],
    }
    FILES = {'ai': 'ai-q2fy27-pr-slim', 'ntsk': 'ntsk-q3fy27-pr-slim', 'five': 'five-q3fy26-pr-slim', 'phr': 'phr-q3fy27-pr-slim',
             'tlys': 'tlys-q3fy26-pr-slim', 'sig': 'sig-q3fy27-pr-slim', 'cxm': 'cxm-q3fy27-pr-slim'}

    def _pick(self, k):
        html = fx(self.FILES[k])
        got = pr.extract(html, self.Q[k], [])
        self.assertIsNotNone(got, k)
        adj, mentioned = pr.adjusted_eps(html, got['e'], got.get('eps'))
        return got.get('eps'), adj, mentioned

    def test_gaap_and_adjusted_per_ticker(self):
        # share count stated in units while the table is in thousands (FIVE, NTSK, PHR): was rejected by the implied-share check
        self.assertEqual(self._pick('five'), (1.55, None, False))
        self.assertEqual(self._pick('phr'), (0.07, None, False))
        # "Class A and Class B" combined per-share row (AI, TLYS) is the company-wide figure, not a class-specific row
        self.assertEqual(self._pick('tlys'), (0.10, None, False))
        # non-GAAP "net loss per share" prose (AI, NTSK) was not recognised as an adjusted EPS
        self.assertEqual(self._pick('ai'), (-0.52, -0.17, True))
        self.assertEqual(self._pick('ntsk'), (-0.37, -0.01, True))
        # "13 weeks ended | 39 weeks ended" header row (SIG)
        self.assertEqual(self._pick('sig'), (1.30, 1.32, True))
        # "Non-GAAP net income per share, diluted for the third quarter was $0.11" (CXM): the company does report a non-GAAP EPS
        self.assertEqual(self._pick('cxm'), (0.03, 0.11, True))

    def test_class_specific_row_is_still_avoided(self):
        self.assertTrue(pr.EPS_AVOID.search('net income per class b share, diluted'))
        self.assertFalse(pr.EPS_AVOID.search('diluted net income (loss) per share of class a and class b common stock'))

    def test_6k_non_usd_currency_never_usd(self):
        import fast_layer as fl
        import re
        import html as htmlmod
        for name, want in (('vfs-6k-q32026-ex991-slim', None), ('wdh-6k-q32026-ex991-slim', None), ('sy-6k-q32026-ex991-slim', None),
                           ('bns-6k-q42026-ex991-slim', None)):
            html = fx(name)
            text = re.sub(r'\s+', ' ', htmlmod.unescape(re.sub(r'<[^>]+>', ' ', html)))
            self.assertNotEqual(fl._exhibit_currency(text), 'USD', name)       # VND / RMB / CAD issuers with a US$ convenience figure
        rec = fl._eps_fields(fx('bns-6k-q42026-ex991-slim'), '')
        self.assertEqual((rec.get('adj_eps'), rec.get('cur')), (2.16, None))      # figure found, currency unconfirmed: the board refuses it

    def test_6k_vnd_code_is_a_non_usd_family(self):
        import fast_layer as fl
        self.assertNotEqual(fl._exhibit_currency('Revenues reached VND32,103.1 billion (US$1,253 million); US$ and VND'), 'USD')


if __name__ == '__main__':
    unittest.main()
