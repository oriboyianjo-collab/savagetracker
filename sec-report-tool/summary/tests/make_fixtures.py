#!/usr/bin/env python3
"""Cut frozen excerpts (original HTML markup of the relevant blocks) out of the full SEC files.
Usage: make_fixtures.py SRC_DIR OUT_DIR   (SRC_DIR holds crwv-ex99.htm, crwv-10q.htm, teva-ex99.htm). Offline."""
import re
import sys
from pathlib import Path
from bs4 import BeautifulSoup, NavigableString

CRWV = r'CoreWeave Reports Strong|quarter ended September|^Revenue$|Diluted net loss|Revenue backlog|Customer Wins|Partner of choice|Expanded relationships|Added more than|Grew total|Broadened our|Launched CoreWeave|Brought online|expect more than 1\.85|^Business Outlook$|Third Quarter 2026 Highlights|Continued Rapid Scaling|Key Technology Leadership|Additional Third Quarter|Revenue backlog includes|Financial Highlights'
TEVA = r'AUSTEDO|AJOVY|UZEDY|innovative brands|WELTRUZA|ecopipam|peak sales|EBITDA|COPAXONE|Revenues from our (United States|Europe|International Markets) segment|^Revenues$|quarter ended|three months ended|diluted earnings per share|4,395|Generics and biosimilars|BXCL'
Q10 = r'committed to pay us up to approximately'


def excerpt(path, rx, tag_pat=('li', 'p', 'div', 'tr', 'h1', 'h2', 'h3', 'h4')):
    soup = BeautifulSoup(Path(path).read_text(encoding='utf-8', errors='replace'), 'html.parser')
    rx = re.compile(rx, re.I | re.M)
    chosen = []
    for node in soup.find_all(string=True):
        txt = ' '.join(str(node).split())
        if not txt or not rx.search(txt) or isinstance(node, NavigableString) and node.parent.name in ('script', 'style', 'title'):
            continue
        el = node.find_parent('tr') or node.find_parent(tag_pat)
        if el is None or el.name in ('body', 'html'):
            continue
        if el.name == 'div' and len(str(el)) > 12000:   # a wrapper div, not the block itself
            el = node.parent
        if el not in chosen and not any(a in chosen for a in el.parents):
            chosen = [c for c in chosen if el not in c.parents] + [el]
    out = []
    for el in chosen:
        h = str(el)
        out.append('<table>%s</table>' % h if el.name == 'tr' else h)
    return '<html><body>\n%s\n</body></html>\n' % '\n'.join(out)


if __name__ == '__main__':
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    (out / 'crwv_ex991.html').write_text(excerpt(src / 'crwv-ex99.htm', CRWV), encoding='utf-8')
    (out / 'teva_ex991.html').write_text(excerpt(src / 'teva-ex99.htm', TEVA), encoding='utf-8')
    (out / 'crwv_10q.html').write_text(excerpt(src / 'crwv-10q.htm', Q10), encoding='utf-8')
