"""Locate an issuer's Annual Information Form within the same SEC 40-F accession."""
from __future__ import annotations

from html import unescape
import re
from urllib.error import HTTPError
from urllib.parse import urljoin

from structural import document_blocks, is_body, META, NOISE

AIF_EXTRACTOR_VERSION = 2
_AIF_TITLE = re.compile(r'^(?:\{[^}]{1,25}\}\s*)?(?:20\d\d\s+)?annual information form\b', re.I)
_EXHIBIT = re.compile(r'^(?:EX(?:HIBIT)?[-\s]*)?(99\.\d{1,3})\.?$', re.I)
_DOC = re.compile(r'^[\w.-]+\.html?$', re.I | re.ASCII)
_HEADING = re.compile(
    r'^(?:\d+(?:\.\d+)*\.?\s+)?(?:(?:narrative\s+)?description of (?:the |our )?business|'
    r'general development of (?:the )?business)[.:]?$', re.I,
)
_SUBHEADING = re.compile(
    r'^(?:\d+(?:\.\d+)*\.?\s+)?(?:business|business overview|overview(?: of (?:the |our )?business)?|'
    r'general(?: summary)?|our business|history)[.:]?$', re.I,
)
_ACTUAL_BUSINESS = re.compile(
    r'\b(?:is engaged in|is in the business of|we (?:are|operate|offer|provide|sell|produce|design|develop)|'
    r'(?:operat(?:es|ing)|provid(?:es|ing)|produc(?:es|ing)|develop(?:s|ed|ing)|'
    r'manufactur(?:es|ing)|sells?|owns?|delivers?)\b|'
    r'(?:miner|mining company|producer|provider|manufacturer|distributor|retailer|operator|communications company)\b)', re.I,
)
_SKIP = re.compile(
    r'^(?:as at|on [A-Z][a-z]+ \d|in 20\d\d|during|for the (?:fiscal )?year|'
    r'see |the following |this section|forward[- ]looking|additional information)|'
    r'\b(?:head and registered office|as defined (?:herein|below)|operating results|audited financial statements)\b', re.I,
)


def _rows(raw):
    raw = raw.decode('utf-8','replace') if isinstance(raw, bytes) else raw
    for tr in re.findall(r'<tr\b[^>]*>.*?</tr>', raw, re.I | re.S):
        cells = re.findall(r'<td\b[^>]*>(.*?)</td>', tr, re.I | re.S)
        texts = [' '.join(unescape(re.sub(r'<[^>]*>', ' ', c)).replace('\u200b', '').split()) for c in cells]
        links = [unescape(x) for x in re.findall(r'href=["\']([^"\']+)["\']', tr, re.I)]
        yield texts, links


def _cover_numbers(cover):
    return {match[1] for texts, _ in _rows(cover) if any(_AIF_TITLE.search(t) for t in texts)
            for t in texts if (match := _EXHIBIT.fullmatch(t))}


def annual_information_exhibit(client, row, cover):
    """Require an explicit AIF title in EDGAR metadata or the SEC-filed cover exhibit table."""
    established = _cover_numbers(cover or b'')
    try:
        index = client.get(row['index'])
    except HTTPError as e:
        if e.code in (404, 410):
            return None
        raise
    prefix = row['url'].rsplit('/', 1)[0] + '/'
    choices = set()
    for texts, links in _rows(index):
        if len(texts) != 5 or not (no := _EXHIBIT.fullmatch(texts[3])):
            continue
        if no[1] not in established and not _AIF_TITLE.search(texts[1]):
            continue
        # Follow only the exact SEC Archives accession path, not a viewer or third-party URL.
        for link in links:
            url = urljoin(prefix, link)
            if url.startswith(prefix) and _DOC.fullmatch(url[len(prefix):]):
                choices.add(url)
    return next(iter(choices)) if len(choices) == 1 else None


def _development_overview(raw, blocks, links, anchors):
    """Require both TOC targets and the adjacent visible headings in the AIF body."""
    titles = ('development of the business', 'overview')
    choices = {title: set() for title in titles}
    table_entries = {(blocks[i][0], blocks[i+1][0].casefold()) for i in range(len(blocks)-1)
                     if blocks[i][1] > .8 and blocks[i][3] > .8 and blocks[i+1][3] > .8}
    for cells, hrefs in _rows(raw):
        if len(cells) != 2 or len(hrefs) != 1:
            continue
        number, title = cells[0], cells[1].casefold()
        href = hrefs[0]
        if (title in choices and (number, title) in table_entries and re.fullmatch(r'\d{1,3}', number)
                and href.startswith('#') and (number, href[1:]) in links and href[1:] in anchors):
            choices[title].add((href, anchors[href[1:]]))
    if any(len(refs) != 1 for refs in choices.values()):
        return ''
    (dev_ref, dev), (overview_ref, overview) = (next(iter(choices[title])) for title in titles)
    if dev_ref == overview_ref:
        return ''
    for i in range(dev, min(dev+3, len(blocks)-2)):
        head, href_weight, emphasis, _, _ = blocks[i]
        sub, sub_link, sub_emph, table, _ = blocks[i+1]
        if not (head.casefold() == titles[0] and not href_weight and emphasis>.75 and sub.casefold() == titles[1]
                and not sub_link and sub_emph>.75 and table<.25 and overview==i+1):
            continue
        body = blocks[i+2]
        text = body[0]
        if i+3 < len(blocks) and blocks[i+3][3] > .8:
            # Suppress only the trailing bridge into a table the app does not show.
            text = re.sub(r'(?<=\.)\s+We have interests in the following operations:$', '', text, flags=re.I)
        if (55 <= len(text) <= 1600 and not body[1] and body[3]<.25 and is_body(body)
                and not _SKIP.search(text) and _ACTUAL_BUSINESS.search(text)):
            return text
    return ''


def aif_profile_text(raw):
    """Take the first descriptive prose paragraph under an actual AIF company-business section."""
    blocks, links, anchors = document_blocks(raw, with_refs=True)
    if not any(_AIF_TITLE.search(x[0]) for x in blocks[:225]):
        return ''
    candidates = {0: set(), 1: set()}
    for i, (head, linked, strong, table, _) in enumerate(blocks):
        if linked > .3 or not _HEADING.fullmatch(head):
            continue
        priority = int('general development' in head.lower())
        for block in blocks[i+1:i+9]:
            text, links, strong_body, table_body, _ = block
            if re.fullmatch(r'\d+(?:\.\d+)+\.?', text) or _SUBHEADING.fullmatch(text) or text == head:
                continue
            if re.fullmatch(r'\d+', text):
                break  # Untagged contents entries often lead directly into the page number.
            if META.search(text) or (strong_body > .5 and re.match(r'^this section contains forward',text,re.I)):
                continue
            if links > .3 or table_body > .5 or NOISE.fullmatch(text) or _HEADING.fullmatch(text):
                break
            if 55 <= len(text) <= 1600 and is_body(block) and not _SKIP.search(text) and _ACTUAL_BUSINESS.search(text):
                candidates[priority].add(text)
            # Do not hunt further down a section when the opening is substantive but unusable.
            break
    for found in candidates.values():
        if found:
            return next(iter(found)) if len(found) == 1 else ''
    return _development_overview(raw, blocks, links, anchors)
