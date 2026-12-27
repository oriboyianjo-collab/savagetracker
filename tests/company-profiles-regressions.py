#!/usr/bin/env python3
"""Offline tests for company-profile extraction and inventory. No network, no secrets."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from urllib.error import HTTPError
from io import BytesIO

ROOT = Path(__file__).resolve().parents[1]
HERE = ROOT / "scripts" / "company-profiles"
FIXT = ROOT / "tests" / "fixtures" / "company-profiles"
sys.path.insert(0, str(HERE))

from extract import EXTRACTOR_VERSION, extract_profile_text, has_dropped_periods, html_to_text, item_body, is_boilerplate_text  # noqa: E402
from inventory import collect, infer_form, is_annual, is_current, latest_annual  # noqa: E402
from sec_http import HardStop, SecClient, TransientDefer  # noqa: E402


class ExtractTests(unittest.TestCase):
    def test_annual_first_actual_paragraph_is_not_filtered(self):
        from extract import report_profile_text
        filing = b"""<h2>Item 1. Business</h2><h3>Business Overview</h3>
        <div>Our mission is to improve outcomes. Our solutions deliver value.</div>
        <div>Example Labs operates hospital imaging clinics.
        It also supplies equipment to independent hospitals.</div>
        <div>Example Labs develops software for its suppliers and distributors.</div>
        <h2>Item 1A. Risk Factors</h2><div>Our results may vary.</div>"""
        text = report_profile_text(filing, '10-K')
        expected = 'Our mission is to improve outcomes. Our solutions deliver value.'
        self.assertEqual(text['short_en'], expected)
        self.assertEqual(text['full_en'], expected)

    def test_annual_keeps_complete_first_paragraph(self):
        from extract import report_profile_text
        first = 'Example Labs is a provider of medical imaging equipment.'
        second = 'Example Labs develops software for its suppliers and distributors.'
        third = 'Markets ' + 'and equipment ' * 48 + 'need testing.'
        filing = f'<h2>Item 1. Business</h2><p>{first} {second} {third}</p>'
        text = report_profile_text(filing, '10-K')
        self.assertEqual(text['short_en'], first+' '+second+' '+third)
        self.assertEqual(text['full_en'], first+' '+second+' '+third)

    def test_split_real_heading_and_one_sentence_overview(self):
        from extract import report_profile_text
        raw = b"""<html><table><tr><td>Item 1.</td><td>Business</td><td>1</td></tr>
        <tr><td>Item 1A.</td><td>Risk Factors</td><td>3</td></tr></table>
        <h2><b>It</b><b>em 1. Business.</b></h2><p>Text before the overview.</p>
        <h3>Overview</h3><div style='font-weight: bold'>A Long Structural Subheading Does Not Become the Company Description</div>
        <p>We serve hospitals.</p><p>We build a different product for clinics.</p>
        <h2>It <b>em</b> 1A. Risk Factors.</h2><p>Never extract this.</p></html>"""
        body = report_profile_text(raw, '10-K')
        self.assertEqual(body['short_en'], 'We serve hospitals.')
        self.assertEqual(body['short_en'], body['full_en'])
        self.assertNotIn('Never extract', body['item_text'])

    def test_running_business_header_does_not_override_actual_opening(self):
        from extract import report_profile_text
        raw = b"""<table><tr><td><a href='#body'>Item 1. Business</a></td><td>10</td></tr></table>
        <ix:hidden><h2>Item 1. Business</h2><p>Hidden filing text is not a description.</p></ix:hidden>
        <h2 id='body'>Item 1. Business</h2><h3>Overview</h3><p>We serve hospitals.</p>
        <h2>Item 1. Business</h2><p>We sell a different product.</p><h2>Item 1A. Risk Factors</h2>"""
        self.assertEqual(report_profile_text(raw,'10-K')['short_en'], 'We serve hospitals.')

    def test_positioned_line_wraps_preserve_the_whole_paragraph(self):
        from extract import report_profile_text
        def line(top,left,text):
            return f'<div style="position:var(--p);line-height:10pt;top:{top}pt"><span style="position:var(--p);left:{left}pt">{text}</span></div>'
        raw='<h2>Item 4. Information on the Company</h2><h3>4.B Business Overview</h3>'
        raw+=line(10,85,'We help hospitals with their')+line(22,58,'equipment. We also train clinicians.')+line(34,85,'This is a second paragraph.')
        self.assertEqual(report_profile_text(raw,'20-F')['short_en'],'We help hospitals with their equipment. We also train clinicians.')

    def test_crossreference_is_not_itself_an_annual_description(self):
        from extract import report_profile_text
        raw='<table><tr><td>Item 4.</td><td>Information on the Company</td></tr><tr><td>B. Business Overview</td><td>2; 3.4 - 3.14; see Notes to the Consolidated Statements.</td></tr></table>'
        self.assertEqual(report_profile_text(raw,'20-F')['short_en'],'')
        extra='<tr><td>C. Organizational Structure</td><td>Company subsidiary tables and disclosures are provided here.</td></tr>'
        self.assertEqual(report_profile_text(raw.replace('</table>',extra+'</table>'),'20-F')['short_en'],'')

    def test_only_in_document_business_target_can_supply_an_opening(self):
        from extract import report_profile_text
        body='<div id="actual"></div><h2>Business</h2><h3>Overview</h3><p>We serve hospitals.</p>'
        toc='<table><tr><td><a href="#actual">Business</a></td></tr></table>'
        self.assertEqual(report_profile_text(toc+body,'10-K')['short_en'],'We serve hospitals.')
        self.assertEqual(report_profile_text(toc.replace('#actual','archive.htm#actual')+body,'10-K')['short_en'],'')
        self.assertEqual(report_profile_text(toc+body.replace('<h2>Business</h2>','<h2>Financial Notes</h2>'),'10-K')['short_en'],'')
        duplicate=body.replace('id="actual"','id="other"').replace('serve hospitals','sell products')
        self.assertEqual(report_profile_text(toc+toc.replace('#actual','#other')+body+duplicate,'10-K')['short_en'],'')

    def test_indexed_10k_business_summary_requires_two_matching_visible_section_references(self):
        from extract import report_profile_text
        first = '<tr><td>Business Summary</td><td><a href="#target">3</a></td></tr>'
        second = '<tr><td>Item 1</td><td>Business</td><td>Page <a href="#target">3</a></td></tr>'
        body = ("<div id='target'></div><p>References herein refer to the issuer and its subsidiaries.</p>"
                '<h2>Business Summary</h2><h3>General</h3><p>There were no material changes this year.</p>'
                '<h3>Description of the Business</h3><p>We operate and franchise restaurants nationwide.</p>'
                '<h2>Item 1A. Risk Factors</h2><p>We depend on consumer spending.</p>')
        def filing(a=first,b=second,c=body):
            risk = '<tr><td>Item 1A.</td><td>Risk Factors</td><td>Page 7</td></tr>'
            return '<table>'+a+b+risk+'</table>'+c
        found=report_profile_text(filing(), '10-K')
        self.assertEqual(found['short_en'], 'We operate and franchise restaurants nationwide.')
        self.assertEqual(found['full_en'], found['short_en'])
        self.assertEqual(report_profile_text(filing(), '20-F')['short_en'], '')
        for raw in (filing(a=''), filing(b=''), filing(a=first.replace('#target','other.htm#target')),
                    filing(a=first.replace('>3<','>4<')), filing(b=second+second.replace('#target','#other')),
                    filing(c=body.replace('Description of the Business','Company Mission')),
                    filing(c=body.replace('<h3>Description','<h2>Item 1A. Risk Factors</h2><h3>Description')),
                    filing(c=body.replace("id='target'","id='missing'"))):
            with self.subTest(raw=raw):
                self.assertEqual(report_profile_text(raw, '10-K')['short_en'], '')
        conventional='<h2>Item 1. Business</h2><p>We sell medical supplies nationwide.</p><h2>Item 1A. Risk Factors</h2>'
        self.assertEqual(report_profile_text(conventional+filing(), '10-K')['short_en'],
                         'We sell medical supplies nationwide.')

    def test_20f_cross_reference_requires_matching_document_page_and_heading(self):
        from extract import report_profile_text
        table = ('<table><tr><td>Item 4. Information on the Company</td></tr>'
                 '<tr><td>B.</td><td>Business overview</td><td>13-30, 45-88</td></tr>'
                 '<tr><td>C.</td><td>Organizational structure</td></tr></table>')
        toc = '<table><tr><td>This is Acme</td><td>17</td></tr></table>'
        para = 'Acme is an energy producer that develops and operates natural gas wells and markets its output to customers.'
        content = '<p>Strategic Report | Strategy</p><h3>This is Acme</h3><p>'+para+'</p><p>17</p><p>Acme</p><p>Form 20-F 2025</p>'
        self.assertEqual(report_profile_text(toc+table+content,'20-F')['short_en'],para)
        for raw in (table+content, toc+content, toc+table.replace('13-30','20-30')+content,
                    toc+table+content.replace('<p>17</p>','<p>18</p>'),
                    toc+table+content.replace('Strategic Report | Strategy','Risk Review'),
                    toc+table+content.replace(para,'Subsidiary is an operator that builds and sells power plants.'),
                    toc+table+content+content):
            self.assertEqual(report_profile_text(raw,'20-F')['short_en'],'')

    def test_20f_strategic_report_reference_requires_declared_range_and_issuer(self):
        from extract import report_profile_text
        table = ('<table><tr><td>4. Information on the Company</td></tr>'
                 '<tr><td>B. Business review</td><td>Strategic Report</td><td>4-31</td></tr>'
                 '<tr><td>C. Organisational Structure</td></tr></table>')
        labels = ['Acme Holdings Annual Report on Form 20-F','7','Strategic report','ESG review',
                  'Financial review','Risk review','Governance Report of the Directors','Financial statements',
                  'Additional information','Who we are']
        para = 'Founded in 1901, Acme is a banking and financial services group that serves retailers and households.'
        raw = table + ''.join('<p>'+x+'</p>' for x in labels+[para,'Our strategy'])
        self.assertEqual(report_profile_text(raw,'20-F')['short_en'],para)
        for bad in (raw.replace('4-31','8-31'), raw.replace('Acme is','Other is'),
                    raw.replace('Our strategy','Risk factors'), raw.replace('Business review','Company history')):
            self.assertEqual(report_profile_text(bad,'20-F')['short_en'],'')

    def test_combined_business_and_properties_is_valid(self):
        from extract import report_profile_text
        raw='<h2>Items 1 and 2. Business and Properties</h2><h3>Corporate Structure</h3><p>We serve hospitals.</p><h2>Item 1A. Risk Factors</h2>'
        self.assertEqual(report_profile_text(raw,'10-K')['short_en'],'We serve hospitals.')

    def test_earlier_business_intro_wins_over_later_strategy_or_products(self):
        from extract import report_profile_text
        raw='<h2>Item 1. Business</h2><h3>Introduction</h3><p>We serve hospitals.</p><h3>Our Business</h3><h4>Our strategy</h4><p>Our longer strategy is to buy more factories and expand distribution.</p>'
        self.assertEqual(report_profile_text(raw,'10-K')['short_en'],'We serve hospitals.')
        raw='<h2>Item 1. Business</h2><p>We make medical devices.</p><h3>Our Business</h3><h4>Products</h4><p>Here is a later product detail.</p>'
        self.assertEqual(report_profile_text(raw,'10-K')['short_en'],'We make medical devices.')

    def test_glossary_not_selected_as_business_prose(self):
        from extract import report_profile_text
        raw='<h2>Item 1. Business</h2><p>In this Annual Report, (i) references to “we” refer to Company and its subsidiaries, and (ii) references to “acquisition” refer to our acquisition of all outstanding shares of a third party.</p><h3>General</h3><p>We serve hospitals.</p>'
        self.assertEqual(report_profile_text(raw,'10-K')['short_en'],'We serve hospitals.')

    def test_first_incorporation_paragraph_before_overview_is_retained(self):
        from extract import report_profile_text
        raw='<h2>Item 1. Business</h2><p>We incorporated in California in 1985. Our fiscal year ends in September.</p><h3>Overview</h3><p>We serve hospitals.</p>'
        self.assertEqual(report_profile_text(raw,'10-K')['short_en'],'We incorporated in California in 1985. Our fiscal year ends in September.')

    def test_foreign_b_takes_precedence_over_history_overview(self):
        from extract import report_profile_text
        raw='<h2>Item 4. Information on the Company</h2><h3>A. History and Development</h3><h4>Overview</h4><p>We were founded in 1950.</p><h3>B. Business Overview</h3><p>We serve hospitals.</p><h3>C. Organizational Structure</h3>'
        self.assertEqual(report_profile_text(raw,'20-F')['short_en'],'We serve hospitals.')

    def test_toc_only_and_item4_mine_safety_do_not_count(self):
        from extract import report_profile_text
        raw = 'Item 1. Business\n\n1\n\nItem 1A. Risk Factors\n\n4\n\nItem 4.\n\nMine Safety Disclosures\n\nWe operate a dangerous mine.'
        self.assertEqual(report_profile_text(raw, '10-K')['short_en'], '')

    def test_business_list_preserves_operating_words_instead_of_listing_or_definition(self):
        from extract import report_profile_text
        lead = 'The primary activities in which we are engaged are as follows:'
        bullets = ['• freight transportation;', '◦ regional rail operations; and', '• warehouse and logistics services.']
        raw = ('<h2>Item 1. Business</h2><h3>Overview</h3>'
               '<p>Example Transport LP is a Delaware limited partnership with common units publicly traded on the NYSE under the ticker symbol EXMP.</p>'
               '<p>Unless the context requires otherwise, references to “we” refer to Example Transport.</p><p>'+lead+'</p>'
               + ''.join('<p>'+b+'</p>' for b in bullets)
               + '<h2>Item 1A. Risk Factors</h2><p>Do not select this.</p>')
        self.assertEqual(report_profile_text(raw, '10-K')['short_en'], ' '.join([lead,*bullets]))

    def test_ownership_only_and_context_prefaces_do_not_supersede_operating_prose(self):
        from extract import report_profile_text
        actual = 'We distribute motor fuel and provide storage services to commercial customers.'
        for preface in ('We are a Delaware master limited partnership. We are managed by our General Partner.',
                        'Unless the context otherwise requires, references to “we” refer to the company.'):
            raw = '<h2>Item 1. Business</h2><h3>Overview</h3><p>'+preface+'</p><p>'+actual+'</p>'
            self.assertEqual(report_profile_text(raw, '10-K')['short_en'], actual)
        both = 'The Company manufactures medical devices. Its shares are publicly traded on the NYSE under the ticker symbol EXMP.'
        self.assertEqual(report_profile_text('<h2>Item 1. Business</h2><p>'+both+'</p>','10-K')['short_en'], both)

    def test_aapl_item1_opening(self):
        raw = (FIXT / "aapl-item1-snippet.html").read_text(encoding="utf-8")
        out = extract_profile_text(raw, "10-K")
        self.assertTrue(out["short_en"], out)
        self.assertIn("designs, manufactures and markets", out["short_en"])
        self.assertIn("smartphones", out["short_en"])
        # Extractive: keep the filing's wording, not a rewrite.
        self.assertTrue(out["short_en"].startswith("The Company") or "The Company designs" in out["short_en"])
        self.assertGreaterEqual(len(out["full_en"]), len(out["short_en"]))
        self.assertNotIn("Risk Factors", out["short_en"])
        # short stays a few lines, not the whole Item 1
        self.assertLess(len(out["short_en"]), 700)

    def test_skips_toc_and_hidden_ixbrl(self):
        raw = (FIXT / "aapl-10k-toc-and-item1.html").read_text(encoding="utf-8")
        out = extract_profile_text(raw, "10-K")
        self.assertIn("designs, manufactures and markets", out["short_en"])
        self.assertTrue(out["short_en"].startswith("The Company") or "The Company designs" in out["short_en"])
        self.assertNotIn("hidden copy should not be used", out["short_en"])
        self.assertNotIn("Risk Factors", out["short_en"])
        self.assertGreater(len(out["item_text"]), 300)
        # The body is the real Item 1, not the one-line TOC stub.
        self.assertIn("Company Background", out["item_text"])
        self.assertNotEqual(out["item_text"].strip().splitlines()[0].strip(), "Item 1.")

    def test_skips_toc_and_officer_headings(self):
        text = (
            "Item 1. Business\n\n"
            "• How We Generate Revenues and Profitability 4\n\n"
            "Information about our Executive Officers 19\n\n"
            "The Company designs, manufactures and markets smartphones and related services.\n\n"
            "Item 1A. Risk Factors\n\nMany risks.\n"
        )
        out = extract_profile_text(text, "10-K")
        self.assertIn("designs, manufactures and markets", out["short_en"])
        self.assertNotIn("Executive Officers", out["short_en"])
        self.assertNotIn("How We Generate", out["short_en"])

    def test_skips_forward_looking_preamble(self):
        raw = (FIXT / "amzn-item1-preamble.html").read_text(encoding="utf-8")
        out = extract_profile_text(raw, "10-K")
        self.assertIn("e-commerce and cloud computing", out["short_en"])
        self.assertTrue(out["short_en"].startswith("Amazon") or "Amazon is a leading" in out["short_en"])
        self.assertNotIn("forward-looking", out["short_en"].lower())
        self.assertNotIn("This Annual Report", out["short_en"])
        self.assertFalse(is_boilerplate_text(out["short_en"]))
        self.assertTrue(is_boilerplate_text(
            "This Annual Report on Form 10-K contains forward-looking statements based on expectations."
        ))

    def test_strips_inc_abbreviation_and_keeps_business(self):
        raw = """
        <html><body>
        <h1>Item 1. Business</h1>
        <p>As used herein, “Amazon.com,” “we,” “our,” and similar terms include Amazon.com, Inc. and its subsidiaries, unless the context indicates otherwise. We seek to be Earth’s most customer-centric company. We are guided by four principles: customer obsession rather than competitor focus.</p>
        <h1>Item 1A. Risk Factors</h1>
        <p>Should not be included.</p>
        </body></html>
        """
        out = extract_profile_text(raw, "10-K")
        self.assertIn("Earth’s most customer-centric company", out["short_en"])
        self.assertTrue(out["short_en"].startswith("We seek") or "We seek to be" in out["short_en"])
        self.assertRegex(out["short_en"], r"company\. We are guided")
        self.assertNotIn("company We are", out["short_en"])
        self.assertNotIn("subsidiaries", out["short_en"])
        self.assertFalse(is_boilerplate_text(out["short_en"]))
        self.assertTrue(is_boilerplate_text("and its subsidiaries, unless the context indicates otherwise. We seek to be Earth’s most customer-centric company."))

    def test_business_overview_of_the_company(self):
        text = (
            "Item 4. Information on the Company\n\n"
            "Our History and Structure Our legal and commercial name is Example Foundry Inc.\n\n"
            "Business Overview of the Company As a foundry, we manufacture semiconductors using our manufacturing processes for our customers.\n\n"
            "Item 5. Operating and Financial Review\n\nShould not be included.\n"
        )
        out = extract_profile_text(text, "20-F")
        self.assertIn("manufacture semiconductors", out["short_en"])
        self.assertNotIn("legal and commercial name", out["short_en"])

    def test_20f_business_overview_not_toc(self):
        raw = (FIXT / "sample-20f-item4-overview.html").read_text(encoding="utf-8")
        out = extract_profile_text(raw, "20-F")
        self.assertIn("semiconductor foundry", out["short_en"])
        self.assertNotIn("Should not be included", out["short_en"])
        self.assertNotIn("Risk Factors", out["short_en"])
        # History subsection is skipped in favor of Business Overview.
        self.assertNotIn("was incorporated in 1987", out["short_en"])

    def test_item4_fallback_when_form_looks_like_10k(self):
        raw = (FIXT / "sample-20f-item4-overview.html").read_text(encoding="utf-8")
        out = extract_profile_text(raw, "10-K")
        self.assertIn("semiconductor foundry", out["short_en"])

    def test_item1_loose_heading(self):
        text = (
            "PART I\n\nItem 1.\n\n   \nBUSINESS\n\n"
            "The Company develops and licenses software platforms for enterprises worldwide.\n\n"
            "Item 1A. Risk Factors\n\nMany risks.\n"
        )
        out = extract_profile_text(text, "10-K")
        self.assertIn("develops and licenses software", out["short_en"])
        self.assertNotIn("Many risks", out["short_en"])

    def test_20f_item4(self):
        raw = (FIXT / "sample-20f-item4.html").read_text(encoding="utf-8")
        out = extract_profile_text(raw, "20-F")
        self.assertIn("designs, manufactures and sells industrial machinery", out["short_en"])
        self.assertIn("designs, manufactures and sells industrial machinery", out["full_en"])
        self.assertNotIn("Business Overview", out["short_en"])  # headings are skipped
        self.assertNotIn("Should not be included", out["short_en"])
        self.assertNotIn("Should not be included", out["full_en"])

    def test_item_body_stops_at_1a(self):
        text = "Intro\n\nItem 1. Business\n\nThe Company makes widgets.\n\nItem 1A. Risk Factors\n\nMany risks.\n"
        body = item_body(text, "10-K")
        self.assertIn("makes widgets", body)
        self.assertNotIn("Many risks", body)


    def test_skips_amd_style_disclosure(self):
        raw = (FIXT / "amd-item1-disclosure.html").read_text(encoding="utf-8")
        out = extract_profile_text(raw, "10-K")
        self.assertIn("global semiconductor company", out["short_en"])
        self.assertTrue(
            out["short_en"].startswith("Advanced Micro Devices")
            or "Advanced Micro Devices, Inc. is a global" in out["short_en"]
        )
        self.assertNotIn("methodological", out["short_en"].lower())
        self.assertNotIn("independently verify", out["short_en"].lower())
        self.assertNotIn("methodological", out["full_en"].lower())
        self.assertFalse(is_boilerplate_text(out["short_en"]))
        self.assertTrue(is_boilerplate_text(
            "Furthermore, much of this information is subject to methodological considerations or information, including from third-parties, that is still evolving."
        ))

    def test_20f_item4b_skips_regulation(self):
        raw = (FIXT / "baba-20f-item4b.html").read_text(encoding="utf-8")
        out = extract_profile_text(raw, "20-F")
        self.assertIn("e-commerce and cloud computing platform", out["short_en"])
        self.assertIn("merchants", out["short_en"])
        self.assertNotIn("regulatory inquiries", out["short_en"].lower())
        self.assertNotIn("rectification", out["short_en"].lower())
        self.assertNotIn("regulatory inquiries", out["full_en"].lower())
        self.assertNotIn("Organizational Structure", out["short_en"])
        self.assertNotIn("was founded in 1999", out["short_en"])
        self.assertFalse(is_boilerplate_text(out["short_en"]))

    def test_20f_information_on_named_company(self):
        raw = (FIXT / "asml-20f-item4.html").read_text(encoding="utf-8")
        out = extract_profile_text(raw, "20-F")
        self.assertIn("lithography systems", out["short_en"])
        self.assertIn("semiconductor industry", out["short_en"])
        self.assertNotIn("incorporated in the Netherlands", out["short_en"])
        self.assertNotIn("Should not be included", out["short_en"])
        self.assertFalse(is_boilerplate_text(out["short_en"]))

    def test_skips_item10_and_lowercase_fragments(self):
        text = (
            "Item 1. Business\n\n"
            "Any information required by this Item 10 regarding compliance with Section 16(a) of the Exchange Act of 1934 included under the caption “Delinquent Section 16(a) Reports” in our Proxy Statement is incorporated herein by reference.\n\n"
            "on Private Education—Regulations on After-school Tutoring Institutions and Online Education” for more details. The Alleviating Burden Opinion Regarding Compulsory Education also provides that administration over academic tutoring services shall be implemented by local authorities.\n\n"
            "The Company operates a nationwide tutoring and learning-services platform for students and families.\n\n"
            "Item 1A. Risk Factors\n\nMany risks.\n"
        )
        out = extract_profile_text(text, "10-K")
        self.assertIn("tutoring and learning-services platform", out["short_en"])
        self.assertNotIn("Item 10", out["short_en"])
        self.assertNotIn("for more details", out["short_en"])
        self.assertFalse(out["short_en"][0].islower())

    def test_dropped_periods_are_detected_and_repaired(self):
        broken = (
            "We seek to be Earth’s most customer-centric company We are guided by four principles: "
            "customer obsession rather than competitor focus."
        )
        self.assertTrue(has_dropped_periods(broken))
        self.assertTrue(is_boilerplate_text(broken))
        raw = """
        <html><body>
        <h1>Item 1. Business</h1>
        <p>As used herein, “Amazon.com,” “we,” “our,” and similar terms include Amazon.com, Inc. and its subsidiaries, unless the context indicates otherwise. We seek to be Earth’s most customer-centric company. We are guided by four principles: customer obsession rather than competitor focus, passion for invention, commitment to operational excellence, and long-term thinking.</p>
        <h1>Item 1A. Risk Factors</h1>
        <p>Should not be included.</p>
        </body></html>
        """
        out = extract_profile_text(raw, "10-K")
        self.assertIn("company. We are guided", out["short_en"])
        self.assertIn("thinking.", out["full_en"])
        self.assertFalse(has_dropped_periods(out["short_en"]))
        self.assertFalse(is_boilerplate_text(out["short_en"]))


    def test_skips_tax_and_license_leftovers_for_business_overview(self):
        text = (
            "Item 4. Information on the Company\n\n"
            "B. Business Overview\n\n"
            "Moreover, taxing authorities in many jurisdictions in which we operate may adopt and enforce more stringent tax rules. For example, the OECD has introduced a global minimum tax of 15%.\n\n"
            "We operate a leading e-commerce and cloud computing platform that connects merchants and consumers in China and internationally.\n\n"
            "We are required to obtain various operating licenses and permits and to make registrations and filings for our current business in China; failure to comply with these requirements may materially and adversely affect our business and results of operations.\n\n"
            "C. Organizational Structure\n\nShould not be included.\n\n"
            "Item 5. Operating and Financial Review\n\nShould not be included.\n"
        )
        out = extract_profile_text(text, "20-F")
        self.assertIn("e-commerce and cloud computing platform", out["short_en"])
        self.assertNotIn("taxing authorities", out["short_en"].lower())
        self.assertNotIn("global minimum tax", out["full_en"].lower())
        self.assertNotIn("operating licenses", out["full_en"].lower())
        self.assertFalse(is_boilerplate_text(out["short_en"]))
        self.assertTrue(is_boilerplate_text(
            "Moreover, taxing authorities in many jurisdictions in which we operate may adopt and enforce more stringent tax rules."
        ))
        self.assertTrue(is_boilerplate_text(
            "We are required to obtain various operating licenses and permits and to make registrations and filings for our current business in China; failure to comply with these requirements may materially and adversely affect our business and results of operations."
        ))

    def test_skips_all_other_item10_information(self):
        text = (
            "Item 1. Business\n\n"
            "All other information required by this Item 10 contained in the Proxy Statement is incorporated herein by reference.\n\n"
            "The Company operates a consumer lending and financial-services platform in the United States.\n\n"
            "Item 1A. Risk Factors\n\nMany risks.\n"
        )
        out = extract_profile_text(text, "10-K")
        self.assertIn("consumer lending and financial-services platform", out["short_en"])
        self.assertNotIn("Item 10", out["short_en"])
        self.assertNotIn("Proxy Statement", out["short_en"])


class InventoryTests(unittest.TestCase):
    def test_latest_annual_and_form(self):
        ledger = [
            {"slot": "2025-Q3", "form": "10-Q", "filing_date": "2025-08-01", "url": "https://www.sec.gov/q.htm"},
            {"slot": "2025-FY", "filing_date": "2025-10-31", "period_end": "2025-09-27",
             "url": "https://www.sec.gov/Archives/edgar/data/1/a.htm", "body_sha256": "aaa"},
            {"slot": "2026-FY", "filing_date": "2026-11-03", "period_end": "2026-09-26",
             "url": "https://www.sec.gov/Archives/edgar/data/1/b.htm", "body_sha256": "bbb"},
        ]
        latest = latest_annual(ledger)
        self.assertEqual(latest["filing_date"], "2026-11-03")
        self.assertEqual(infer_form(latest), "10-K")
        self.assertTrue(is_annual(latest))
        self.assertFalse(is_annual(ledger[0]))

    def test_20f_from_url(self):
        e = {"slot": "2024-FY", "filing_date": "2025-03-31",
             "url": "https://www.sec.gov/Archives/edgar/data/1/0001/form20-f.htm"}
        self.assertEqual(infer_form(e), "20-F")
        self.assertEqual(infer_form({"url": "https://www.sec.gov/x/d38065d20f.htm"}), "20-F")
        self.assertEqual(infer_form({"url": "https://www.sec.gov/x/beke-20251231x20f.htm"}), "20-F")
        self.assertEqual(infer_form({"url": "https://www.sec.gov/x/valeform20f_2025.htm"}), "20-F")
        self.assertEqual(infer_form({"url": "https://www.sec.gov/x/qh-20241231x20fa.htm"}), "20-F/A")
        self.assertEqual(infer_form({"url": "https://www.sec.gov/x/tsm-20251231.htm"}), "10-K")

    def test_form_from_pass_state_when_url_is_plain(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            links = d / "links"
            pas = d / "pass"
            links.mkdir(); pas.mkdir()
            annual = {"slot": "2025-FY", "filing_date": "2026-04-16",
                      "url": "https://www.sec.gov/Archives/edgar/data/1/tsm-20251231.htm",
                      "body_sha256": "x"}
            (links / "TSM.a.json").write_text(json.dumps({"symbols": {"TSM": {"cik": "1", "ledger": [annual]}}}))
            (pas / "TSM.b.json").write_text(json.dumps({
                "row": {"cik": "1", "ledger": [{**annual, "form": "20-F"}]}
            }))
            items = collect(links, pass_dir=pas)
            self.assertEqual(items[0]["form"], "20-F")

    def test_boilerplate_with_current_extractor_is_current(self):
        rec = {"url": "https://www.sec.gov/a.htm", "filing_date": "2026-11-03", "form": "10-K", "doc_sha256": "abc"}
        boiler = "This Annual Report on Form 10-K contains forward-looking statements."
        self.assertTrue(is_boilerplate_text(boiler))
        # Same extractor version: a refetch gives the same text, so it counts as current.
        self.assertTrue(is_current({"short_en": boiler, "doc_sha256": "abc", "extractor": EXTRACTOR_VERSION}, rec))
        # Older extractor: retried once the extractor is bumped.
        self.assertFalse(is_current({"short_en": boiler, "doc_sha256": "abc", "extractor": EXTRACTOR_VERSION - 1}, rec))
        # No stamp at all counts as older.
        self.assertFalse(is_current({"short_en": boiler, "doc_sha256": "abc"}, rec))

    def test_is_current_matches_hash_and_skips_empty_stub(self):
        rec = {"url": "https://www.sec.gov/a.htm", "filing_date": "2026-11-03", "form": "10-K", "doc_sha256": "abc"}
        self.assertFalse(is_current(None, rec))
        # A real description stays current even without a version stamp.
        self.assertTrue(is_current({"short_en": "The Company designs widgets for industry use worldwide.", "doc_sha256": "abc"}, rec))
        self.assertTrue(is_current({"short_en": "The Company designs widgets for industry use worldwide.", "doc_sha256": "abc", "extractor": EXTRACTOR_VERSION}, rec))
        # Preamble-only fills and empty stubs from an older extractor are retried.
        self.assertFalse(is_current({"short_en": "This Annual Report on Form 10-K contains forward-looking statements.", "doc_sha256": "abc", "extractor": 2}, rec))
        self.assertFalse(is_current({"short_en": "We seek to be Earth’s most customer-centric company We are guided by four principles.", "doc_sha256": "abc", "extractor": 4}, rec))
        self.assertFalse(is_current({"short_en": "Furthermore, much of this information is subject to methodological considerations or information, including from third-parties.", "doc_sha256": "abc", "extractor": 4}, rec))
        self.assertFalse(is_current({"short_en": "Certain of our platform businesses face regulatory inquiries and investigations on involutionary competition, including pricing practices.", "doc_sha256": "abc", "extractor": 4}, rec))
        self.assertFalse(is_current({"short_en": "Moreover, taxing authorities in many jurisdictions in which we operate may adopt and enforce more stringent tax rules.", "doc_sha256": "abc", "extractor": 5}, rec))
        self.assertFalse(is_current({"short_en": "on Private Education—Regulations on After-school Tutoring for more details.", "doc_sha256": "abc", "extractor": 4}, rec))
        self.assertFalse(is_current({"empty": True, "short_en": "", "doc_sha256": "abc"}, rec))
        self.assertFalse(is_current({"short_en": "Hello", "doc_sha256": "zzz", "url": "x", "filing_date": "x", "form": "10-K", "extractor": EXTRACTOR_VERSION}, rec))
        self.assertTrue(is_current({"empty": True, "short_en": "", "doc_sha256": "abc", "extractor": EXTRACTOR_VERSION}, rec))

    def test_collect_from_shards(self):
        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            shard = {
                "symbols": {
                    "ZZZ": {"cik": "1", "ledger": [
                        {"slot": "2026-FY", "filing_date": "2026-01-01",
                         "url": "https://www.sec.gov/Archives/edgar/data/1/z.htm", "body_sha256": "z"}
                    ]},
                    "AAA": {"cik": "2", "ledger": [
                        {"slot": "2026-FY", "filing_date": "2026-02-01",
                         "url": "https://www.sec.gov/Archives/edgar/data/2/a.htm", "body_sha256": "a"}
                    ]},
                }
            }
            (d / "AAA.x.json").write_text(json.dumps(shard))
            rank = d / "rank.json"
            rank.write_text(json.dumps({"ranked": [["AAA", 1, "A"], ["ZZZ", 2, "Z"]]}))
            items = collect(d, rank)
            self.assertEqual([x["symbol"] for x in items], ["AAA", "ZZZ"])
            self.assertEqual(items[0]["form"], "10-K")


class FakeResp:
    def __init__(self, status, body=b"ok"):
        self.status = status
        self._body = body
    def read(self):
        return self._body
    def getcode(self):
        return self.status
    def __enter__(self):
        return self
    def __exit__(self, *a):
        return False


class FakeOpener:
    def __init__(self, handler):
        self.handler = handler
    def open(self, req, timeout=45):
        return self.handler(req)


class CanadianAnnualTests(unittest.TestCase):
    def test_annual_business_opening_ignores_toc_risks_and_incorporation(self):
        from canada import aif_profile_text
        expected = 'Example operates regional communications networks and provides broadband services.'
        cover = '<h1>Annual Information Form</h1>'
        raw = (cover+'<table><tr><td>3 Description of our business</td><td>8</td></tr></table>'
               '<h2>Corporate Structure</h2><p>Example was incorporated in Ontario.</p>'
               '<h2>3. Description of our business</h2>'
               '<p><b>This section contains forward-looking statements about the network.</b></p>'
               '<h3>3.1 General Summary</h3><p>'+expected+'</p>'
               '<p>Later business sentence should not be appended.</p>')
        self.assertEqual(aif_profile_text(raw),expected)
        self.assertEqual(aif_profile_text(raw.replace(cover,'')),'')
        self.assertEqual(aif_profile_text(cover+'<h2>Description of the business</h2><p>8</p>'
                         '<h3>Risk Factors</h3><p>'+expected+'</p>'),'')
        self.assertEqual(aif_profile_text(cover+'<h2>Description of the business</h2><p>'+expected+'</p>'
                         '<h2>Description of the business</h2><p>Example provides clinical equipment and hospital supplies.</p>'),'')

    def test_40f_development_overview_requires_both_same_document_targets(self):
        from canada import aif_profile_text
        first='<tr><td><a href="#development">13</a></td><td>Development of the Business</td></tr>'
        second='<tr><td><a href="#overview">15</a></td><td>Overview</td></tr>'
        text='Example operates several copper mines and produces zinc for industrial markets in three countries.'
        body=('<div id="development"></div><p>Annual Information Form</p>'
              '<table><tr><td><b>DEVELOPMENT OF THE BUSINESS</b></td></tr></table>'
              '<div id="overview"></div><h3>OVERVIEW</h3><p>'+text+'</p>')
        raw='<h1>Annual Information Form</h1><table>'+first+second+'</table>'+body
        self.assertEqual(aif_profile_text(raw),text)
        table_bridge = raw.replace(text, text+" We have interests in the following operations:")
        self.assertEqual(aif_profile_text(table_bridge+"<table><tr><td>Type of Operation</td></tr></table>"),text)
        self.assertNotEqual(aif_profile_text(table_bridge),text)
        for bad in (raw.replace('#development','earlier.htm#development'),raw.replace('#overview','#development'),
                    raw.replace(second,''),raw.replace(first,''),raw.replace('<h3>OVERVIEW</h3>','<h3>RISK FACTORS</h3>'),
                    raw.replace(text,'See the following pages for additional information on these operations.'),
                    raw.replace('<div id="overview"></div>','')+'<div id="overview"></div>'+body):
            with self.subTest(bad=bad):
                self.assertEqual(aif_profile_text(bad),'')

    def test_titleless_40f_business_layout_requires_verified_exhibit_and_two_matching_links(self):
        from canada import aif_profile_text
        def toc(title, ref='page', page='7'):
            return f'<tr><td><a href="#{ref}">{title}</a></td><td><a href="#{ref}">{page}</a></td></tr>'
        first = toc('Development of our Business')
        second = toc('Business, Purpose &amp; Strategy')
        text = 'We are a copper-focused mining company operating three mines and developing new projects.'
        body = ('<div id="page"></div><h2>Development of our Business</h2>'
                '<h3>Business, Purpose &amp; Strategy</h3><h4>Our Business</h4><p>'+text+'</p>')
        raw = '<table>'+first+second+'</table>'+body
        self.assertEqual(aif_profile_text(raw, verified_exhibit=True), text)
        self.assertEqual(aif_profile_text(raw), '')
        variants = [raw.replace(first, ''), raw.replace(second, ''),
                    raw.replace(second,toc('Business, Purpose &amp; Strategy',page='8')),
                    raw.replace(second,toc('Business, Purpose &amp; Strategy',ref='elsewhere')),
                    raw.replace(second,second.replace('#page','prior.htm#page',1)),
                    raw.replace('<h4>Our Business</h4>', '<h4>Our Purpose</h4>'),
                    raw.replace(text,'See the following section for additional information on our operations.')]
        for bad in variants:
            with self.subTest(bad=bad):
                self.assertEqual(aif_profile_text(bad, verified_exhibit=True), '')

    def test_verified_numbered_aif_needs_both_linked_business_targets(self):
        from canada import aif_profile_text
        def row(cells, ref):
            return '<tr>'+''.join(f'<td><a href="#{ref}">{x}</a></td>' for x in cells)+'<td>9</td></tr>'
        text = 'The issuer is in the business of acquiring, exploring and advancing copper properties.'
        cases = (
            ('<p>ANNUAL</p><p>INFORMATION</p><p>FORM</p>',
             ['ITEM 3: DESCRIPTION OF THE ISSUER’S BUSINESS'], ['General'],
             'ITEM 3: DESCRIPTION OF THE ISSUER’S BUSINESS', 'General'),
            ('<h1>Revised Annual Information Form</h1>',
             ['ITEM 4', 'DESCRIPTION OF THE BUSINESS'], ['4.1', 'General'],
             'ITEM 4DESCRIPTION OF THE BUSINESS', '4.1General'),
        )
        for title, head, sub, body_head, body_sub in cases:
            first, second = row(head,'head'), row(sub,'sub')
            body = f'<h2 id="head">{body_head}</h2><h3 id="sub">{body_sub}</h3><p>{text}</p>'
            raw = title+'<table>'+first+second+'</table>'+body
            with self.subTest(head=head):
                self.assertEqual(aif_profile_text(raw, verified_exhibit=True), text)
                self.assertEqual(aif_profile_text(raw), '')
                for bad in (raw.replace(first,''),raw.replace(second,''),raw.replace('#head','archive.htm#head'),
                            raw.replace(second,second.replace('>9<','>10<')),
                            raw.replace(body_sub+'</h3>','Risk Factors</h3>'),
                            raw.replace('id="sub"','id="not-linked"')):
                    self.assertEqual(aif_profile_text(bad, verified_exhibit=True), '')

    def test_40f_cannot_fall_back_to_obsolete_period_but_keeps_same_period_original(self):
        from datetime import date
        from discovery import resolve_profile
        from extract import report_profile_text
        root='https://www.sec.gov/Archives/edgar/data/7/'
        ordinary='000000000726000001/'
        f=['40-F/A','40-F','40-F','10-Q','40-F/A']
        r={'form':f,'filingDate':['2026-04-30','2026-03-15','2025-03-15','2026-10-31','2026-06-15'],
           'reportDate':['2025-12-31','2025-12-31','2024-12-31','2026-09-30','2024-12-31'],
           'accessionNumber':['0000000007-26-000003','0000000007-26-000001','0000000007-25-000001','0000000007-26-000004','0000000007-26-000005'],
           'primaryDocument':['amend.htm','cover.htm','obsolete.htm','quarter.htm','old-amend.htm']}
        sub='https://data.sec.gov/submissions/CIK0000000007.json'
        data={sub:json.dumps({'cik':7,'filings':{'recent':r}}).encode(),
              root+'000000000726000003/amend.htm':b'<p>Technical amendment with no business description.</p>',
              root+'000000000726000003/0000000007-26-000003-index.html':b'<table></table>',
              root+ordinary+'cover.htm':b'<table><tr><td>99.1</td><td>Annual Information Form</td></tr></table>',
              root+ordinary+'0000000007-26-000001-index.html':b'<table><tr><td>2</td><td>Exhibit</td><td><a href="aif.htm">doc</a></td><td>EX-99.1</td><td>500</td></tr></table>',
              root+ordinary+'aif.htm':b'<h1>Annual Information Form</h1><h2>Description of the Business</h2><p>Example operates several copper mines and produces zinc for industrial markets in three countries.</p>',
              root+'000000000726000004/quarter.htm':b'<h2>About Example</h2><p>Example operates several copper mines and produces zinc for industrial markets in North America.</p>'}
        seen=[]
        class Client:
            def get(self,url): seen.append(url);return data[url]
        old={'form':'40-F','source_kind':'annual','source_section':'annual_information_form','accession':r['accessionNumber'][2],
             'period_end':r['reportDate'][2],'short_en':'Obsolete text','full_en':'Obsolete text'}
        item=resolve_profile(Client(),'7',old,date(2026,12,26),report_profile_text)
        self.assertEqual(item['url'],root+ordinary+'aif.htm')
        data[root+ordinary+'aif.htm']=b'<h1>Annual Information Form</h1><p>Unusable.</p>'
        item=resolve_profile(Client(),'7',old,date(2026,12,26),report_profile_text)
        self.assertEqual(item['source_kind'],'quarterly')
        self.assertFalse(any('000000000725000001' in u or 'old-amend.htm' in u for u in seen))

    def test_40f_follows_named_aif_only_within_same_accession(self):
        from canada import annual_information_exhibit
        root='https://www.sec.gov/Archives/edgar/data/7/000000000726000001/'
        cover=b'<table><tr><td>Annual Information Form for the year</td><td>Exhibit 99.7</td></tr></table>'
        row={'url':root+'cover.htm','index':root+'0000000007-26-000001-index.html'}
        def doc(num,filename,description='Exhibit'):
            return f'<tr><td>2</td><td>{description}</td><td><a href="{filename}">doc</a></td><td>EX-{num}</td><td>5000</td></tr>'
        class Client:
            def __init__(self, rows): self.rows = rows
            def get(self,url): self.actual_url=url; return self.rows.encode()
        self.assertEqual(annual_information_exhibit(Client(doc('99.1','other.htm')+doc('99.7','aif.htm')),row,cover),root+'aif.htm')
        self.assertEqual(annual_information_exhibit(Client(doc('99.7','aif.htm','Annual Information Form')),row,b''),root+'aif.htm')
        self.assertIsNone(annual_information_exhibit(Client(doc('99.7','https://example.org/aif.htm')),row,cover))
        self.assertIsNone(annual_information_exhibit(Client(doc('99.7','../aif.htm')),row,cover))
        self.assertIsNone(annual_information_exhibit(Client(doc('99.7','aif.htm')),row,b''))
        self.assertIsNone(annual_information_exhibit(Client(doc('99.7','aif.htm')+doc('99.7','alt.htm')),row,cover))

    def test_40f_annual_exhibit_precedes_quarterly_and_caches_same_accession(self):
        from datetime import date
        from discovery import resolve_profile
        from extract import report_profile_text, EXTRACTOR_VERSION
        root='https://www.sec.gov/Archives/edgar/data/7/000000000726000001/'
        records = {'form':['10-Q','40-F'],'filingDate':['2026-10-31','2026-03-15'],
                   'reportDate':['2026-09-30','2025-12-31'],'accessionNumber':['0000000007-26-000002','0000000007-26-000001'],
                   'primaryDocument':['quarter.htm','cover.htm']}
        data = {'https://data.sec.gov/submissions/CIK0000000007.json':json.dumps({'cik':7,'filings':{'recent':records}}).encode(),
                root+'cover.htm':b'<table><tr><td>99.1</td><td>Annual Information Form</td></tr></table>',
                root+'0000000007-26-000001-index.html':b'<table><tr><td>2</td><td>Exhibit</td><td><a href="aif.htm">doc</a></td><td>EX-99.1</td><td>500</td></tr></table>',
                root+'aif.htm':b'<h1>Annual Information Form</h1><h2>Description of the Business</h2><p>Example designs diagnostic devices and operates several medical research facilities.</p>'}
        seen=[]
        class Client:
            def get(self,url): seen.append(url);return data[url]
        result=resolve_profile(Client(),'7',None,date(2026,12,26),report_profile_text)
        self.assertEqual((result['form'],result['source_kind'],result['url']),('40-F','annual',root+'aif.htm'))
        self.assertEqual((result['filing_date'],result['period_end']),('2026-03-15','2025-12-31'))
        self.assertIn('designs diagnostic devices',result['short_en'])
        self.assertNotIn('quarter.htm',' '.join(seen))
        count=len(seen)
        previous={k:v for k,v in result.items() if k!='body'}
        self.assertEqual(resolve_profile(Client(),'7',{**previous,'extractor':EXTRACTOR_VERSION},date(2026,12,26),report_profile_text)['short_en'],result['short_en'])
        self.assertEqual(len(seen),count+1)


class HttpTests(unittest.TestCase):
    def test_refuses_non_sec_host(self):
        c = SecClient(min_interval=0)
        with self.assertRaises(ValueError):
            c.get("https://example.com/10k.htm")

    def test_403_is_hard_stop(self):
        def handler(req):
            raise HTTPError(req.full_url, 403, "Forbidden", hdrs=None, fp=BytesIO(b"no"))
        c = SecClient(min_interval=0, opener=FakeOpener(handler))
        with self.assertRaises(HardStop) as e:
            c.get("https://www.sec.gov/x.htm")
        self.assertEqual(e.exception.status, 403)

    def test_429_is_hard_stop(self):
        def handler(req):
            raise HTTPError(req.full_url, 429, "Too Many", hdrs=None, fp=BytesIO(b"no"))
        c = SecClient(min_interval=0, opener=FakeOpener(handler))
        with self.assertRaises(HardStop):
            c.get("https://data.sec.gov/x.htm")

    def test_503_is_transient(self):
        def handler(req):
            raise HTTPError(req.full_url, 503, "Unavailable", hdrs=None, fp=BytesIO(b"no"))
        c = SecClient(min_interval=0, opener=FakeOpener(handler))
        with self.assertRaises(TransientDefer) as e:
            c.get("https://www.sec.gov/x.htm")
        self.assertEqual(e.exception.status, 503)

    def test_200_ok(self):
        def handler(req):
            self.assertEqual(req.get_header("User-agent") or req.get_header("User-Agent"), "SavageTracker Savtra12@gmail.com")
            return FakeResp(200, b"<html>ok</html>")
        c = SecClient(min_interval=0, opener=FakeOpener(handler))
        self.assertEqual(c.get("https://www.sec.gov/x.htm"), b"<html>ok</html>")


class DiscoveryTests(unittest.TestCase):
    def test_catalog_aliases_group_by_cik_and_do_not_guess(self):
        from discovery import catalog_groups, ticker_map
        data={'fields':['cik','name','ticker','exchange'],'data':[[7,'Foo','FOO','Nasdaq'],[7,'Foo','FOO-A','Nasdaq'],[9,'Conflict','DUP','NYSE'],[10,'Conflict','DUP','NYSE'],[11,'Over counter','OTCX','OTC']]}
        catalog={'d':[['FOO','Foo',0],['FOO.A','Foo A',0],['DUP','Dup',0],['OTCX','OTC',0],['FOO-W','Warrant',0],['FOO','fund',1]]}
        self.assertEqual(catalog_groups(catalog,ticker_map(data)),({'7':['FOO','FOO.A']},3))

    def test_txse_accepts_exact_registrants_without_widening_to_otc(self):
        from discovery import catalog_groups, ticker_map
        data = {'fields':['cik','name','ticker','exchange'], 'data':[
            [7,'Transport','TRAN','TXSE'], [8,'Off market','OTCX','OTC'],
            [9,'Conflict A','DUP','TXSE'], [10,'Conflict B','DUP','NYSE'],
        ]}
        catalog = {'d':[['TRAN','Transport',0],['OTCX','Off market',0],['DUP','Conflict',0]]}
        self.assertEqual(catalog_groups(catalog, ticker_map(data)), ({'7':['TRAN']},2))

    def test_authorized_national_exchange_excludes_explicit_trust_or_etn_descriptions(self):
        from discovery import catalog_groups, ticker_map
        data = {'fields':['cik','name','ticker','exchange'],'data':[
            [7,'Retail','RETL','TXSE'], [7,'Retail','RETC','TXSE'], [8,'Bank','BNK','NYSE'], [8,'Bank','LVRG','NYSE'],
        ]}
        catalog={'d':[['RETL','Retail',0],['RETC','Retail Capital Trust I',0],['BNK','Bank',0],
                      ['LVRG','Leveraged Index ETNs due 2040',0]]}
        self.assertEqual(catalog_groups(catalog, ticker_map(data)), ({'7':['RETL'],'8':['BNK']},0))

    def run_lookup(self, annual, quarterly, rejected=False, corrupt=False, quarter_form='6-K'):
        from datetime import date
        from discovery import resolve_profile
        from extract import report_profile_text
        a='https://www.sec.gov/Archives/edgar/data/7/000000000726000001/'
        q='https://www.sec.gov/Archives/edgar/data/7/000000000726000002/'
        sub='https://data.sec.gov/submissions/CIK0000000007.json'
        payload={sub:json.dumps({'cik':8 if corrupt else 7,'filings':{'recent':{'form':[quarter_form,'10-K'],'filingDate':['2026-11-02','2026-03-20'],'reportDate':['2026-09-30','2025-12-31'],'primaryDocument':['q.htm','a.htm'],'accessionNumber':['0000000007-26-000002','0000000007-26-000001']}}}).encode()}
        payload.update({a+'a.htm':annual,q+'q.htm':quarterly, q+'0000000007-26-000002-index.html':b'<tr><td><a href="/unneeded/e.htm">e.htm</a></td><td>EX-99.1</td></tr>',q+'e.htm':b'<p>Investor conference announcement only.</p>' if rejected else quarterly})
        class Client:
            def get(self,url): return payload[url]
        return resolve_profile(Client(),'7',None,date(2026,12,10),report_profile_text)

    def test_annual_first_quarterly_fallback_and_reject_non_earnings(self):
        annual=(FIXT/'aapl-item1-snippet.html').read_bytes()
        q=b'<h1>Company reports its third quarter financial results</h1><p>The announcement reports revenue and net income.</p><h2>About Sample Corporation</h2><p>Sample Corporation develops cybersecurity software for enterprise networks and workspaces.</p>'
        self.assertEqual(self.run_lookup(annual,q)['source_kind'],'annual')
        fallback=self.run_lookup(b'<p>Unusable annual report.</p>',q)
        self.assertEqual(fallback['source_kind'],'quarterly')
        self.assertIn('cybersecurity',fallback['short_en'])
        self.assertIsNone(self.run_lookup(b'',q.replace(b'third quarter financial results',b'investor conference'),rejected=True))
        with self.assertRaises(TransientDefer): self.run_lookup(annual,q,corrupt=True)

    def test_quarterly_10q_uses_explicit_business_section(self):
        q=b'<p>Forward-Looking Statements</p><p>We operate under uncertainties about future results.</p><h2>Nature of Business</h2><p>The Company manufactures medical testing devices for hospitals and research laboratories.</p>'
        result=extract_profile_text(q,'10-Q')
        self.assertIn('medical testing devices',result['short_en'])
        self.assertEqual(extract_profile_text(q.replace(b'Nature of Business',b'Other information'),'10-Q')['short_en'],'')

    def test_10q_operating_note_uses_verified_filing_in_annual_first_resolver(self):
        q = (FIXT / 'vgnt-10q-operating-note.html').read_bytes()
        annual = (FIXT / 'aapl-item1-snippet.html').read_bytes()
        self.assertEqual(self.run_lookup(annual, q, quarter_form='10-Q')['source_kind'], 'annual')
        out = self.run_lookup(b'<p>No annual overview.</p>', q, quarter_form='10-Q')
        self.assertEqual((out['source_kind'], out['form']), ('quarterly', '10-Q'))
        self.assertEqual(out['url'], 'https://www.sec.gov/Archives/edgar/data/7/000000000726000002/q.htm')
        self.assertEqual(out['short_en'], out['full_en'])
        self.assertTrue(out['short_en'].startswith('We are a global supplier of optimized vehicle architecture solutions'))
        self.assertIn('Our products provide the signal, power and data distribution', out['short_en'])
        self.assertNotIn('global leader', out['short_en'])
        self.assertNotIn('Spin-Off', out['short_en'])
        self.assertNotIn('historical financial statements', out['short_en'])

    def test_10q_operating_note_generalizes_to_other_formats_and_industries(self):
        from extract import report_profile_text
        products = 'The Company provides diagnostic testing services for hospitals and independent clinics.'
        services = 'We operate regional fiber networks and provide internet access to homes and businesses.'
        cases = [
            ('<h2>Note 1 - Organization and Nature of Operations</h2>'
             '<p><strong>Business Overview:</strong> ' + products + '</p>', products),
            ('<h2>1.Description of Business and Basis of Presentation</h2>'
             '<p><b>Company Overview</b></p><p>' + services + '</p>', services),
        ]
        for raw, expected in cases:
            with self.subTest(expected=expected):
                self.assertEqual(report_profile_text(raw, '10-Q')['short_en'], expected)
                self.assertEqual(report_profile_text(raw, '10-Q/A')['short_en'], expected)
                self.assertEqual(report_profile_text(raw, '6-K')['short_en'], '')

    def test_numbered_10q_operating_note_can_use_direct_prose_after_identity(self):
        from extract import report_profile_text
        first = 'The Company designs and operates distributed power generation systems for industrial customers.'
        second = 'Its offerings include the installation and maintenance of modular power systems.'
        identity = 'Example Power Inc. (the “Company”) was incorporated as a Delaware corporation. Its name was changed after the reorganization.'
        headings = [
            '<div><b>1.</b></div><div><b>NATURE OF OPERATIONS</b></div>',
            '<h2>Note 1 – Nature of Business and Basis of Presentation</h2><h3>Overview</h3>',
        ]
        for heading in headings:
            for opening in ('<p>'+identity+'</p><p>'+first+' '+second+'</p>',
                            '<p>'+identity+' '+first+' '+second+'</p>'):
                with self.subTest(heading=heading, opening=opening):
                    raw = heading + opening + '<h2>Note 2. Accounting Policies</h2><p>Ignored.</p>'
                    actual = report_profile_text(raw, '10-Q')
                    self.assertEqual(actual['short_en'], first+' '+second)
                    self.assertEqual(actual['full_en'], actual['short_en'])
                    self.assertEqual(report_profile_text(raw, '6-K')['short_en'], '')

    def test_numbered_10q_note_rejects_contents_and_other_sections(self):
        from extract import report_profile_text
        heading = '<h2>1. Nature of Operations</h2>'
        body = '<p>The Company develops imaging technology for clinics and diagnostic laboratories.</p>'
        other = '<p>The Company operates a grocery delivery service throughout metropolitan areas.</p>'
        cases = (
            '<h2>Nature of Operations</h2>'+body,
            '<table><tr><td>'+heading+'</td></tr></table>'+body,
            '<a href="#later">'+heading+'</a>'+body,
            heading+'<h3>Initial Public Offering</h3>'+body,
            heading+'<h2>2. Accounting Policies</h2>'+body,
            heading+'<p>The Company provides consolidated financial statements prepared on a combined basis.</p>',
            heading+body+heading+other,
        )
        for raw in cases:
            with self.subTest(raw=raw):
                self.assertEqual(report_profile_text(raw,'10-Q')['short_en'],'')

    def test_10q_keeps_successful_primary_extraction(self):
        from extract import report_profile_text
        existing = 'The Company operates grocery stores and provides home delivery in three states.'
        q = '<h2>Nature of Business</h2><p>' + existing + '</p>' + (
            FIXT / 'vgnt-10q-operating-note.html').read_text(encoding='utf-8')
        self.assertEqual(report_profile_text(q, '10-Q')['short_en'], existing)

    def test_10q_operating_note_does_not_stitch_across_a_rejected_sentence(self):
        from extract import report_profile_text
        first = 'We operate regional fiber networks and provide internet access to homes and businesses.'
        later = 'We provide network equipment and related support to regional broadband operators.'
        raw = ('<h2>1. Business and Basis of Presentation</h2><p>Nature of Operations: '
               + first + ' We are the global leader in this business. ' + later + '</p>')
        self.assertEqual(report_profile_text(raw, '10-Q')['short_en'], first)

    def test_10q_operating_note_rejects_unanchored_hidden_toc_and_nonbusiness(self):
        from extract import report_profile_text
        note = '<h2>1. Business and Basis of Presentation</h2>'
        first = '<p>Nature of operations&mdash;We manufacture medical imaging equipment for hospitals and independent clinics.</p>'
        other = '<p>Nature of operations&mdash;We offer residential internet access to homes and small businesses in rural areas.</p>'
        for raw in (
            first,
            '<table><tr><td>' + note + '</td></tr></table>' + first,
            '<a href="#note">' + note + '</a>' + first,
            note + '<div style="display:none">' + first + '</div>',
            note + '<h2>2. Accounting Policies</h2>' + first,
            note + '<p>Basis of presentation: The accompanying statements are unaudited.</p>' + first,
            note + '<p>Nature of operations:</p><h2>2. Accounting Policies</h2>' + first,
            note + '<p>Nature of operations: The Company is a global leader that provides diagnostic testing services.</p>',
            note + '<p>Nature of operations: The Company provides consolidated financial statements prepared on a combined basis.</p>',
            note + first + note + other,
            note + first + '<div style="position:absolute;line-height:10pt;top:1..2pt">Broken markup</div>',
        ):
            with self.subTest(raw=raw):
                self.assertEqual(report_profile_text(raw, '10-Q')['short_en'], '')


class AutomaticProfileTests(unittest.TestCase):
    def test_profile_migrations_recheck_recent_failures_but_not_current_annual(self):
        import cli
        from canada import AIF_EXTRACTOR_VERSION
        from structural import INDEXED_ITEM1_EXTRACTOR_VERSION
        from foreign import CROSS_REFERENCE_EXTRACTOR_VERSION
        from unittest.mock import patch
        from contextlib import redirect_stdout
        from io import StringIO
        from datetime import datetime, timezone
        from extract import QUARTERLY_EXTRACTOR_VERSION

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2026, 12, 26, 13, tzinfo=timezone.utc)

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            out = root/'company-profiles'
            names = ['NOFILING', 'QUARTER', 'ANNUAL', 'CURRENT', 'AIFDUE', 'INDEXDUE', 'FOREIGNDUE']
            cli.write_json(root/'securities-us.json', {'f':['sym','name','etf'], 'd':[[s,s,0] for s in names]})
            checks = {str(i): {'date':'2026-12-26', 'language':'en', 'symbols':[sym],
                       'annual_extractor':EXTRACTOR_VERSION, 'quarterly_extractor':QUARTERLY_EXTRACTOR_VERSION-1,
                       'aif_extractor':AIF_EXTRACTOR_VERSION, 'indexed_item1_extractor':INDEXED_ITEM1_EXTRACTOR_VERSION,
                       'foreign_reference_extractor':CROSS_REFERENCE_EXTRACTOR_VERSION, 'state':'ready', 'source_kind':'annual'} for i,sym in enumerate(names, 1)}
            checks['1'].update(state='no_usable_filing',source_kind=None)
            checks['2'].update(source_kind='quarterly')
            checks['4'].update(state='no_usable_filing',source_kind=None,quarterly_extractor=QUARTERLY_EXTRACTOR_VERSION)
            checks['5'].update(state='no_usable_filing',source_kind=None,quarterly_extractor=QUARTERLY_EXTRACTOR_VERSION,
                               aif_extractor=AIF_EXTRACTOR_VERSION-1)
            checks['6'].update(state='no_usable_filing',source_kind=None,quarterly_extractor=QUARTERLY_EXTRACTOR_VERSION,
                               indexed_item1_extractor=INDEXED_ITEM1_EXTRACTOR_VERSION-1)
            checks['7'].update(state='no_usable_filing',source_kind=None,quarterly_extractor=QUARTERLY_EXTRACTOR_VERSION,
                               foreign_reference_extractor=CROSS_REFERENCE_EXTRACTOR_VERSION-1)
            cli.write_json(out/'_discovery.json', {'map_date':'2026-12-26', 'map':{'fields':['cik','name','ticker','exchange'],
                'data':[[i,s,s,'Nasdaq'] for i,s in enumerate(names,1)]}, 'checks':checks})
            with patch.object(cli,'datetime',Clock), patch.object(cli,'resolve_profile',return_value=None) as resolve:
                with redirect_stdout(StringIO()):
                    self.assertEqual(cli.main(['--root',d]),0)
                    self.assertEqual(cli.main(['--root',d]),0)
                self.assertEqual([call.args[1] for call in resolve.call_args_list], ['1','2','5','6','7'])

    def test_new_link_requeues_recent_issuer_and_budget_resumes(self):
        import cli
        from unittest.mock import patch
        from contextlib import redirect_stdout
        from io import StringIO
        from datetime import datetime, timezone

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2026, 12, 11, 7, tzinfo=timezone.utc)

        def result(cik):
            return dict(cik=cik, form='10-K', filing_date='2026-03-10', accession='0000000007-26-000007',
                        url='https://www.sec.gov/Archives/edgar/data/7/000000000726000007/a.htm',
                        source_kind='annual', short_en='We make widgets.', full_en='We make widgets.', body=b'fixture')

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            out = root/'company-profiles'
            out.mkdir()
            cli.write_json(root/'securities-us.json', {'f':['sym','name','etf'], 'd':[['FRESH','New link',0],['WAIT','Backlog',0]]})
            cli.write_json(out/'_discovery.json', {'map_date':'2026-12-11', 'map':{'fields':['cik','name','ticker','exchange'],
                'data':[[7,'New link','FRESH','Nasdaq'],[8,'Backlog','WAIT','Nasdaq']]}, 'checks':{
                '7':{'date':'2026-12-11','annual_extractor':EXTRACTOR_VERSION,'symbols':['FRESH'],'state':'ready'}}})
            cli.write_json(root/'report-links-live.json', {'schema_version':1,'symbols':{'FRESH':{'cik':'0000000007', 'ledger':[
                {'slot':'2026-Q3', 'filing_date':'2026-12-02','url':'https://www.sec.gov/Archives/edgar/data/7/000000000726000007/q.htm'},
                {'slot':'2026-Q4', 'filing_date':'2026-12-02','url':'https://www.sec.gov/Archives/edgar/data/9/000000000926000009/q.htm'}]}}})
            calls = []
            def resolve(client, cik, old, today, extract):
                calls.append(cik)
                if cik == '8' and calls.count('8') == 1:
                    raise cli.BudgetReached('fixture midway through issuer')
                return result(cik)

            def run():
                with redirect_stdout(StringIO()):
                    rc = cli.main(['--root',d])
                return rc, cli.load_json(out/'status.json'), cli.load_json(out/'_discovery.json')

            with patch.object(cli,'datetime',Clock), patch.object(cli,'resolve_profile',resolve):
                rc, status, state = run()
                self.assertEqual(calls, ['7','8'])
                self.assertEqual((rc,status['pending'],status['deferred'],state['resume_cik']), (0,1,1,'8'))
                self.assertEqual(state['checks']['7']['filings'], ['2026-12-02:000000000726000007'])
                self.assertNotIn('8',state['checks'])
                record=cli.load_json(out/'FRESH.json')
                self.assertEqual((record['language'],record['short_en'],record['full_en']), ('en','We make widgets.','We make widgets.'))
                self.assertNotIn('short_he',record)
                self.assertNotIn('full_he',record)
                self.assertEqual(state['checks']['7']['language'],'en')
                self.assertFalse((out/'WAIT.json').is_file())
                rc, status, state = run()
                self.assertEqual(calls, ['7','8','8'])
                self.assertEqual((rc,status['pending'],state['resume_cik']), (0,0,None))
                self.assertTrue((out/'WAIT.json').is_file())
                run()
                self.assertEqual(calls, ['7','8','8'])


    def test_outdated_filled_aif_is_rechecked_before_recent_ready_issuers(self):
        import cli
        from unittest.mock import patch
        from contextlib import redirect_stdout
        from io import StringIO
        from datetime import datetime, timezone
        from extract import QUARTERLY_EXTRACTOR_VERSION
        class Clock(datetime):
            @classmethod
            def now(cls,tz=None):return cls(2026,12,26,13,tzinfo=timezone.utc)
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); out=root/'company-profiles'; names=['OLD','CONTROL','FRESH']
            cli.write_json(root/'securities-us.json', {'f':['sym','name','etf'], 'd':[[s,s,0] for s in names]})
            checks={str(i):{'date':'2026-12-26','language':'en','symbols':[s],'state':'ready','source_kind':'annual',
                    'annual_extractor':EXTRACTOR_VERSION,'quarterly_extractor':QUARTERLY_EXTRACTOR_VERSION,
                    'aif_extractor':1} for i,s in enumerate(names,1)}
            checks['3'].update(date='2026-12-01')
            cli.write_json(out/'_discovery.json',{'resume_cik':'3','map_date':'2026-12-26','map':
                      {'fields':['cik','name','ticker','exchange'],'data':[[i,s,s,'NYSE'] for i,s in enumerate(names,1)]},'checks':checks})
            cli.write_json(out/'OLD.json',{'cik':'1','source_section':'annual_information_form','aif_extractor':1,'short_en':'old'})
            cli.write_json(out/'CONTROL.json',{'cik':'2','source_section':'item_1','short_en':'current'})
            with patch.object(cli,'datetime',Clock), patch.object(cli,'resolve_profile',return_value=None) as resolve:
                with redirect_stdout(StringIO()):
                    self.assertEqual(cli.main(['--root',tmp]),0)
                self.assertEqual([call.args[1] for call in resolve.call_args_list], ['1','3'])

class Linked40FOverviewTests(unittest.TestCase):
    def test_business_overview_requires_both_verified_toc_links_and_actual_body(self):
        from canada import verified_aif_linked_business_overview
        def row(title, ref, num):
            return f'<tr><td><a href="#{ref}">{title}</a></td><td><a href="#{ref}">{num}</a></td></tr>'
        a = 'GENERAL DEVELOPMENT OF THE BUSINESS'
        b = 'DESCRIPTION OF THE BUSINESS'
        first, second = row(a,'development',11), row(b,'business',14)
        prior = 'Example produces and sells iron concentrate at its original operation in Chile.'
        current = 'Example produces and sells lithium concentrate to battery makers from its operating mine in Brazil.'
        body = (f'<p id="development">{a}</p><p>Overview</p><p>{prior}</p>'
                f'<p id="business">{b}</p><p>Overview</p><p>{current}</p>')
        raw = '<p>TABLE OF CONTENTS</p><table>'+first+second+'</table>'+body
        self.assertEqual(verified_aif_linked_business_overview(raw), current)
        for bad in (raw.replace(first, ''),raw.replace(second, ''),
                    raw.replace(second, second.replace('#business','older.html#business',1)),
                    raw.replace(second, row(b,'business',10)),
                    raw.replace(second, second+row(b,'development',14)),
                    raw.replace(f'{b}</p><p>Overview',f'{b}</p><p>Risk Factors'),
                    raw.replace(current,'The following disclosures refer to previous annual reports and financial statements.')):
            self.assertEqual(verified_aif_linked_business_overview(bad), '')


if __name__ == "__main__":
    r = unittest.main(verbosity=2, exit=False)
    sys.exit(0 if r.result.wasSuccessful() else 1)
