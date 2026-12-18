"""Fail-safe parser for 8-K Item 2.02 earnings press releases (EX-99.x HTML).

Extracts GAAP revenue (r), operating income (o), net income (n) and, when a
three-month cash-flow column exists, D&A (da) for the current quarter and
the prior-year quarter.

Fail safe: every step that is not unambiguous returns None. The prior-year
column must match the company's existing XBRL figures (from companyfacts)
before anything is accepted; this verifies columns, units, sign and the
fiscal slot in one go. Non-GAAP / reconciliation tables are ignored.
"""
from __future__ import annotations

import re
from datetime import date
from typing import Optional

from bs4 import BeautifulSoup

MONTHS = {m: i for i, m in enumerate(
    ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
     'september', 'october', 'november', 'december'], 1)}
MON_ABBR = {k[:3]: v for k, v in MONTHS.items()}
MON_RE = r'(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?'
DATE_RE = re.compile(MON_RE + r'\s+(\d{1,2})\s*,?\s*((?:19|20)\d{2})?', re.I)
SLASH_DATE = re.compile(r'(\d{1,2})/(\d{1,2})/((?:19|20)\d{2}|\d{2})')
YEAR_RE = re.compile(r'(?<![\d,.$])((?:19|20)\d{2})(?![\d,.%])')
NUM_RE = re.compile(r'(\(\s*)?\$?\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*(\))?|(?<![\w.])([—–\-]+)(?![\w.])')
_ORDINAL = r'(?:1st|2nd|3rd|4th|first|second|third|fourth)'
QUARTER_HDR = re.compile(
    rf"(?:{_ORDINAL}\s+(?:qtr|quarter)\.?|FQ\s*[1-4]\s*[-–’' ]\s*\d{{2,4}})", re.I)
GROUP_RE = re.compile(
    rf'{_ORDINAL}\s+(?:qtr\b\.?|quarter\b)|\bqtr\b\.?|'
    r'(three|3)[\s-]+months?|quarters?\s+ended|q[1-4]\b|13[\s-]+weeks?|twelve[\s-]+weeks?|12[\s-]+weeks?|sixteen[\s-]+weeks?|16[\s-]+weeks?'
    r'|thirteen[\s-]+weeks?|fourteen[\s-]+weeks?|14[\s-]+weeks?|three[\s-]+month[\s-]+periods?'
    r'|(?P<long>(six|nine|twelve|6|9|12)[\s-]+months?|(twenty|thirty|forty|fifty)[\s-]+\w+[\s-]+weeks?|years?\s+ended|fiscal\s+years?|year[\s-]+to[\s-]+date|ytd|(26|39|40|52|53)[\s-]+weeks?|twenty|thirty|fifty|full[\s-]+year)',
    re.I)
# Footnote markers a year-header cell may carry: "(1)", "(a)", "*", daggers, superscript digits.
FOOTNOTE_MARK_RE = re.compile(r'\(\s*(?:\d{1,2}|[a-z])\s*\)|[*\u2020\u2021\u00b9\u00b2\u00b3\u2074-\u2079]')


def _header_cell(c):
    """Header cell text for the year-row test only: footnote markers removed."""
    return FOOTNOTE_MARK_RE.sub('', c)


UNIT_RE = re.compile(r'in\s+(?:\$\s*)?(thousands|millions|billions)|\(\s*(thousands|millions|billions)\b(?=\s*[,)])|\(\s*(000)\s*\'?s?\s*\)|000\'?s?\s+omitted|\$\s*(000)\'?s|\(\s*\$\s*(000)\b|(thousands|millions)\s+of\s+(?:u\.?s\.?\s+)?dollars', re.I)
SCALE = {'thousands': 1e3, '000': 1e3, 'millions': 1e6, 'billions': 1e9}
NON_GAAP = re.compile(r'non[\s-]*gaap|reconciliation|adjusted|pro\s*forma|segment', re.I)

_TRAIL = re.compile(r'(\s*\(\s*(?:\d|[a-z]|note \d+)\s*\))+$|[\s*:†‡]+$', re.I)


def norm_label(s: str) -> str:
    s = s.replace('\u2019', "'").replace('\xa0', ' ').lower()
    s = re.sub(r'\s+', ' ', s).strip()
    prev = None
    while prev != s:
        prev = s
        s = _TRAIL.sub('', s).strip()
    return s


REV = re.compile(r'^(total )?(net )?(revenues?|sales)(, net)?$|^total (net )?(revenues?|sales)( and other income)?$|^(net )?sales and (other )?(operating )?revenues?$|^total (net )?sales and (other )?(operating )?revenues?$|^revenues?, net$|^(total )?(net )?operating revenues?$')
OPI = re.compile(r'^(total )?(segment )?operating (income|profit|earnings|loss|income \(loss\)|\(loss\) income|profit \(loss\)|income/\(loss\)|\(loss\)/income)$|^(income|earnings|loss|income \(loss\)|\(loss\) income|earnings \(loss\)|\(loss\) earnings|income/\(loss\)|\(loss\)/income) from operations$')
NET = re.compile(r'^(consolidated )?net (income|earnings|loss|income \(loss\)|\(loss\) income|earnings \(loss\)|\(loss\) earnings|income/\(loss\)|\(loss\)/income)( attributable to .+)?$')
DA = re.compile(r'^depreciation(,| and| &) (and )?amortization( expense)?$|^depreciation, depletion and amortization$|^depreciation and amortization of property(, plant)? and equipment$')
LOSS_ONLY = re.compile(r'^(net loss|operating loss|loss from operations)')
# Per-share rows (values are NOT scaled by the table unit).
EPS_LAB = re.compile(r'dilut')
EPS_NOT = re.compile(r'shares|weighted|average|number|outstanding|count|basic and diluted share|dilutive (effect|securities)|anti')
# "class b" alone is a class-specific row; "class a and class b" is the combined (company-wide) per-share row and stays.
EPS_AVOID = re.compile(r'continuing|discontinued|before|(?<!and )class [b-z]\b|preferred')
SHARES_LAB = re.compile(r'(weighted|average|shares).*dilut|dilut.*(shares|weighted)|^diluted$')
ADJ_EPS = re.compile(r'(non[\s-]*gaap|adjusted|core)\b.*(dilut|per share|per ads\b|per american depositary|eps\b|per diluted)|(dilut|eps\b|per share|per ads\b|per american depositary).*(non[\s-]*gaap|adjusted|excluding certain items)')
ADJ_NOT = re.compile(r'shares|weighted|average|guidance|outlook|basic(?! and dilut)|tax|impact|adjustments?$|excluding (?!certain items)|attributable to non|53\s*rd|week')
# Does the release report a non-GAAP / adjusted EPS? Only per-share wording counts: a release whose only non-GAAP measure is
# e.g. adjusted EBITDA (UTI) reports GAAP diluted EPS as its EPS.
_NG = r'(?:non[\s\u2010-\u2013-]*gaap|adjusted|core)'
NON_GAAP_EPS_TEXT = re.compile(
    _NG + r'\s+(?:diluted\s+)?(?:eps\b|earnings\s+per|net\s+(?:income|earnings|loss)\s+per|(?:net\s+)?(?:income|earnings)\b(?:[^.;]|\.(?=\d)){0,80}?\bper\s+(?:diluted\s+)?(?:share|ADS|American\s+Depositary\s+Share))'
    r'|' + _NG + r'\s+(?:net\s+)?(?:income|earnings|loss)\s+per\s+(?:diluted\s+)?(?:share|ADS|American\s+Depositary\s+Share)'
    r'|\b(?:eps|earnings\s+per\s+(?:diluted\s+)?(?:share|ADS|American\s+Depositary\s+Share))\b[^.;]{0,30}?(?:\(\s*)?(?:non[\s\u2010-\u2013-]*gaap|as\s+adjusted)'
    r'|eps\s+excluding\s+certain\s+items', re.I)
SUMMARY_Q = re.compile(r'(?:first|second|third|fourth|1st|2nd|3rd|4th)\s+quarter|\bq[1-4]\b|three\s+months|quarter\s+ended', re.I)
SUMMARY_L = re.compile(r'fiscal\s+year|full[\s-]+year|year\s+ended|twelve\s+months|nine\s+months|six\s+months|year[\s-]+to[\s-]+date|\bytd\b', re.I)
_MONEY_CELL = re.compile(r'^\s*\$?\s*(\(?-?\d{1,3}\.\d{1,4}\)?)\s*(?:[,;]|$|\s)')


def _cell_texts(tr):
    out = []
    for td in tr.find_all(['td', 'th']):
        t = td.get_text(' ', strip=True).replace('\xa0', ' ')
        t = re.sub(r'[\u200b\u200c\u200d\ufeff]', '', t)
        t = re.sub(r'\s+', ' ', t).strip()
        if t:
            out.append(t)
    return out


def _numbers(cells):
    """Numeric tokens of a data row (after the label)."""
    text = ' '.join(cells)
    # drop percentages / points (ratio columns), keep placeholders for n/m
    text = re.sub(r'\(?\s*[-+]?\d[\d,]*(?:\.\d+)?\s*\)?\s*(%|pts?\b|bps\b|basis points)', ' ', text, flags=re.I)
    text = re.sub(r'(?<![\w/])(n/?m|n/?a|nmf|not meaningful)(?![\w/])', ' \x00 ', text, flags=re.I)
    toks = []
    for m in re.finditer(NUM_RE.pattern + r'|(\x00)', text):
        if m.group(5):
            toks.append(None)
            continue
        if m.group(4):
            toks.append(0.0)
            continue
        v = float(m.group(2).replace(',', ''))
        if m.group(1) and m.group(3):
            v = -v
        elif m.group(1) or m.group(3):
            # split parenthesis: "(1,234" + ")"
            v = -v if m.group(1) else v
        toks.append(v)
    return toks


def _preceding_text(table, limit=400):
    acc = []
    n = 0
    for s in table.find_all_previous(string=True):
        p = s.find_parent('table')
        if p is not None and p is not table:
            break
        t = str(s).strip()
        if not t:
            continue
        acc.append(t)
        n += len(t)
        if n >= limit:
            break
    return ' '.join(reversed(acc))


def _units(text):
    # "except ..." strips are bounded to one parenthetical (no sentence hop): a disclaimer like
    # "Except as required by law ..." must not swallow a later "(In millions, except per share data)".
    text = re.sub(r'except[^)(.]{0,120}', ' ', text, flags=re.I)
    money, share = set(), set()
    for m in UNIT_RE.finditer(text):
        key = next(g for g in m.groups() if g)
        ctx = text[max(0, m.start() - 14):m.end() + 14].lower()
        target = share if re.search(r'\bshares?\b', ctx) and not re.search(r'per\s+share|dollar|usd|\$', ctx) else money
        target.add(SCALE[key.lower()])
    # Two units ("dollars in millions, shares in thousands"): the money unit wins.
    return money or share


def _mkdate(mon, day, year):
    try:
        m = MONTHS.get(mon.lower().rstrip('.')) or MON_ABBR[mon.lower()[:3]]
        return date(int(year), m, int(day))
    except (KeyError, ValueError):
        return None


PERIOD_HDR = re.compile(r'^\s*(?:\d{1,2}|[a-z]+)[\s-]+(?:weeks?|months?)\s+ended\b[^\d]*$', re.I)


def _slash_dates(cells):
    # Require at least two complete US-style date cells and no other numeric cells.
    # Text-only labels such as "Change" are allowed between date columns.
    matches = [SLASH_DATE.fullmatch(c.strip()) for c in cells if re.search(r'\d', c)]
    if len(matches) < 2 or not all(matches):
        return None
    dates = []
    try:
        for m in matches:
            month, day, year = map(int, m.groups())
            if len(m.group(3)) == 2:
                year += 2000 if year < 70 else 1900
            dates.append(date(year, month, day))
    except ValueError:
        return None
    return dates


def _is_header_row(r):
    lab = r[0].strip()
    cells = [c.strip() for c in r if c.strip()]
    # Some period labels contain digits that would otherwise look like data.
    if cells and all(PERIOD_HDR.match(c) or QUARTER_HDR.fullmatch(c) for c in cells):
        return True
    if _slash_dates(cells) or YEAR_RE.fullmatch(lab) or DATE_RE.search(' '.join(r)) or re.match(r'^[\d$(),.\s—–-]+$', lab):
        return True
    rest = [c for c in r[1:] if not YEAR_RE.fullmatch(c.strip())]
    text = re.sub(r'\(\s*\d\s*\)', ' ', ' '.join(rest))
    text = re.sub(r'(?<=[a-z])\s+\d(?![\d.,%])', ' ', text, flags=re.I)     # footnote marker after a word ("Tax 1")
    nums = _numbers([text]) if text.strip() else None
    return not nums or all(v is None for v in nums)


def parse_table(table):
    """Return dict(label -> list of values), column model, unit scale; or None."""
    rows = [_cell_texts(tr) for tr in table.find_all('tr')]
    rows = [r for r in rows if r]
    if len(rows) < 4:
        return None
    # header = rows before first labelled numeric row
    hdr, body = [], []
    for r in rows:
        if not body and _is_header_row(r):
            hdr.append(r)
        else:
            body.append(r)
    if not hdr or not body:
        return None
    htext = ' | '.join(' '.join(r) for r in hdr)
    # groups
    groups = []
    for m in GROUP_RE.finditer(htext):
        groups.append('L' if m.group('long') else 'Q')
    # columns: dates/years per column
    cols = None
    md_row = None
    for r in hdr:
        joined = ' '.join(r)
        dates = list(DATE_RE.finditer(joined))
        full = [d for d in dates if d.group(3)]
        rest = DATE_RE.sub(' ', joined)
        years = YEAR_RE.findall(rest)
        slash_dates = _slash_dates(r)
        if slash_dates:
            cols = slash_dates
        elif full and not years and len(full) >= 2:
            cols = [_mkdate(d.group(1), d.group(2), d.group(3)) for d in full]
        elif years and not dates and len(years) >= 2 and all(
                YEAR_RE.fullmatch(_header_cell(c).strip()) or not re.search(r'\d', _header_cell(c)) for c in r):
            cols = [int(y) for y in years]
        elif dates and not full:
            md_row = [(d.group(1), d.group(2)) for d in dates]
    if not cols:
        return None
    N = len(cols)
    if any(c is None for c in cols):
        return None
    if isinstance(cols[0], int):
        if not md_row:
            return None
        if len(md_row) == N:
            mds = md_row
        elif groups and len(md_row) == len(groups) and N % len(groups) == 0:
            k = N // len(groups)
            mds = [md for md in md_row for _ in range(k)]
        elif len(md_row) == 1:
            mds = md_row * N
        else:
            return None
        cols = [_mkdate(md[0], md[1], y) for md, y in zip(mds, cols)]
        if any(c is None for c in cols):
            return None
    if not groups:
        return None
    if N % len(groups) == 0:
        k = N // len(groups)
        kinds = [g for g in groups for _ in range(k)]
    elif groups == ['Q', 'L'] and N in (3, 5):
        # e.g. three months: current, prior quarter, prior year | YTD: current, prior year
        kq = N - N // 2
        kinds = ['Q'] * kq + ['L'] * (N - kq)
    else:
        return None
    layout = _value_layout(hdr, N)
    data = {}
    for r in body:
        lab = norm_label(r[0])
        if not lab or re.search(r'\d', lab[:1]):
            continue
        nums = _numbers(r[1:])
        if not nums:
            continue
        if len(nums) > N and layout and len(nums) == len(layout):
            nums = [v for v, keep in zip(nums, layout) if keep]      # interleaved "% of sales" / "change" columns
        elif len(nums) > N and re.search(r'change|variance|%|increase|decrease|vs\.?', htext, re.I):
            nums = nums[:N]
        if len(nums) != N:
            continue
        data.setdefault(lab, []).append(nums)
    return {'cols': cols, 'kinds': kinds, 'data': data, 'htext': htext}


PCT_COL = re.compile(r'%|percent|change|variance|increase|decrease|\bvs\.?$|^b/\(?w\)?$|basis points|\bbps\b', re.I)


def _value_layout(hdr, n):
    """Column mask (True = amount, False = ratio column) from a header row that interleaves amounts with
    "% of sales" / "change" columns (e.g. Lowe's "Amount | % Sales", Target's "date | date | Change").
    Only returned when exactly n amount columns remain; otherwise None (the row lengths decide)."""
    for r in hdr:
        for cells in (r[1:], r):
            if not cells:
                continue
            mask = [not PCT_COL.search(c) for c in cells]
            if sum(mask) == n and not all(mask):
                return mask
    return None


def _pick(data, rx, prefer=None, avoid=None):
    hits = [(lab, vals) for lab, vals in data.items() if rx.match(lab) and not (avoid and avoid.search(lab))]
    if not hits:
        return None, None
    if prefer:
        pref = [h for h in hits if prefer.search(h[0])]
        if pref:
            hits = pref
    lab, vals = hits[0]
    return lab, vals[0]


def _resolve_scale(data, prior_rec, cur, pri):
    """No unit phrase anywhere (whole-dollar statements): try scale 1, then 1,000, and accept only the
    scale whose prior-year column reproduces the XBRL record (revenue, else net income). None unless
    exactly one scale fits."""
    good = []
    for sc in (1.0, 1000.0):
        ok = False
        for rx, ref in ((REV, prior_rec.get('r')), (NET, prior_rec.get('n'))):
            if ref is None or ok:
                continue
            ok = any(v[pri] is not None and _close(v[pri] * sc, ref, sc)
                     for lab, rows in data.items() if rx.match(lab) for v in rows)
        if ok:
            good.append(sc)
    return good[0] if len(good) == 1 else None


def _exact(a, b):
    """Literal equality of dollar amounts after scaling (float-repr safe): 177,769 * 1e6 is exactly
    177769000000.0, while a decimal-parsed value lands within a dollar of its true integer."""
    return int(round(a)) == int(b)


def _pick_verified(data, rx, prefer, avoid, cur, pri, sc, ref):
    """Revenue / net-income rows in preference order (preferred labels first): the first row whose
    prior-year column matches the XBRL record wins (a loss-only row matches with its sign flipped).
    The FIRST candidate in preference order keeps the existing _close acceptance; any ALTERNATE row
    is accepted only on a literal prior-year match after scaling/sign normalization (_exact).
    Returns (lab, vals, flipped, verified). verified=False on the best row when rows exist but none
    match, so the caller reports the mismatch exactly as before."""
    hits = [(lab, rows) for lab, rows in data.items() if rx.match(lab) and not (avoid and avoid.search(lab))]
    if prefer:
        pref = [h for h in hits if prefer.search(h[0])]
        hits = pref + [h for h in hits if h not in pref]
    for i, (lab, rows) in enumerate(hits):
        vals = rows[0]
        if vals[cur] is None or vals[pri] is None:
            continue
        p = vals[pri] * sc
        if _close(p, ref, sc) and (i == 0 or _exact(p, ref)):
            return lab, vals, False, True
        if LOSS_ONLY.match(lab) and _close(-p, ref, sc) and vals[cur] >= 0 and p >= 0 and (i == 0 or _exact(-p, ref)):
            return lab, vals, True, True
    if not hits:
        return None, None, False, False
    lab0, vals0 = hits[0]
    return lab0, vals0[0], False, False


def _qcols(cols, kinds):
    q = [i for i, kd in enumerate(kinds) if kd == 'Q']
    if not q:
        return None
    cur = max(q, key=lambda i: cols[i])
    if sum(1 for i in q if cols[i] == cols[cur]) != 1:
        return None
    prior = [i for i in q if 330 <= (cols[cur] - cols[i]).days <= 400]
    if len(prior) != 1:
        return None
    return cur, prior[0]


def _close(a, b, scale):
    return abs(a - b) <= max(scale * 1.01, abs(b) * 0.001)


def candidate_tables(html):
    soup = BeautifulSoup(html, 'lxml')
    out = []
    for t in soup.find_all('table'):
        pt = parse_table(t)
        if not pt:
            continue
        pre = _preceding_text(t)
        chunks = [c for c in re.split(r'[.:;]\s+(?=[A-Z(])|[.:;]\s*$', pre) if c.strip()]
        title = chunks[-1][-250:] if chunks else ''
        # The title check applies to the table title only (the last ~120 chars): a longer trailing chunk is a
        # preceding paragraph (PATH: "...non-GAAP reconciliations can also be found..."), not a title.
        title = title if len(title) <= 120 else ''
        head = title + ' ' + pt['htext']
        if NON_GAAP.search(head):
            continue
        units = _units(pt['htext']) or _units(pre[-300:])
        if not units:
            prev_t = t.find_previous('table')            # a short table above the statement may carry the unit phrase
            if prev_t is not None:
                ptxt = re.sub(r'\s+', ' ', prev_t.get_text(' ', strip=True))
                if len(ptxt) <= 300:
                    units = _units(ptxt)
        if len(units) > 1:
            continue
        pt['scale'] = units.pop() if units else None     # None: no unit phrase; extract() resolves 1 vs 1,000 via XBRL
        out.append(pt)
    return out


def current_quarter_end(html):
    """Quarter-end date (ISO) of the release's current three-month column, from its GAAP tables; None if the
    tables disagree. Used to read the company-labelled adjusted EPS when the GAAP verification failed."""
    ends = set()
    for t in BeautifulSoup(html, 'lxml').find_all('table'):
        pt = parse_table(t)
        if not pt:
            continue
        qc = _qcols(pt['cols'], pt['kinds'])
        if qc:
            ends.add(pt['cols'][qc[0]])
    if not ends:
        return None
    latest = max(ends)
    return latest.isoformat() if all((latest - e).days <= 7 or (latest - e).days >= 60 for e in ends) else None


def gaap_diluted_current(html, end):
    """GAAP diluted EPS of the release's current three-month column (quarter ending `end`), read from a table row labelled
    diluted EPS. Used for Form 6-K releases (no SEC prior-year data to verify against, so the value is flagged unverified by
    the caller). None unless exactly one such value exists: nine-month / YTD columns are never read, no guessing."""
    if not end:
        return None
    found = set()
    for t in BeautifulSoup(html, 'lxml').find_all('table'):
        pt = parse_table(t)
        if not pt:
            continue
        idx = [i for i, (c, k) in enumerate(zip(pt['cols'], pt['kinds'])) if k == 'Q' and c.isoformat() == end]
        if len(idx) != 1:
            continue
        i = idx[0]
        for lab, rows in pt['data'].items():
            if not EPS_LAB.search(lab) or EPS_NOT.search(lab) or EPS_AVOID.search(lab) or SHARES_LAB.search(lab) or ADJ_EPS.search(lab) or NON_GAAP.search(lab):
                continue
            if not re.search(r'per\s+(?:share|ads|american)|\beps\b|earnings.*dilut|dilut.*(?:earnings|income|loss)', lab, re.I):
                continue
            for vals in rows:
                v = vals[i]
                if v is not None and abs(v) < 1000:
                    found.add(round(v, 4))
    return found.pop() if len(found) == 1 else None


def extract(html, quarters, notes=None):
    """Parse a press release.

    quarters: existing XBRL quarterly records [(year, period, rec), ...]
    (rec has e, r, o, n, da). The prior-year column of the release must line
    up (period end within 7 days) with one of them and its values must match.
    Returns dict(e, slot=(year, period) of the matched prior-year record,
    r/o/n[/da] current values, pr/po/pn prior values, rows) or None."""
    notes = notes if notes is not None else []
    # A prior-year quarter without SEC revenue (e.g. a fourth quarter derived from the 10-K) still verifies the
    # release through net income: its revenue is then taken from the release, flagged 'r_nv' (not verified).
    qs = [(y, per, rec) for y, per, rec in quarters
          if rec.get('e') and (rec.get('r') is not None or rec.get('n') is not None) and rec.get('src') != 'pr']
    if not qs:
        notes.append('no XBRL quarterly records to verify against')
        return None
    results = []
    o_alt = []
    da_found = None
    for pt in candidate_tables(html):
        qc = _qcols(pt['cols'], pt['kinds'])
        if not qc:
            continue
        cur, pri = qc
        m = [q for q in qs if abs((date.fromisoformat(q[2]['e']) - pt['cols'][pri]).days) <= 7]
        if len(m) != 1:
            if not m:
                notes.append('prior-year column %s has no XBRL quarter' % pt['cols'][pri])
            continue
        prior_rec = m[0][2]
        d = pt['data']
        sc = pt['scale']
        if sc is None:
            sc = _resolve_scale(d, prior_rec, cur, pri)
            if sc is None:
                notes.append('no unit phrase; scale not confirmed against XBRL')
                continue
        out = {'e': pt['cols'][cur].isoformat(), 'scale': sc, 'rows': {}, 'slot': (m[0][0], m[0][1])}
        _, dav = _pick(d, DA)
        if dav is not None and dav[cur] is not None and dav[pri] is not None and da_found is None and prior_rec.get('da') is not None:
            if _close(dav[pri] * sc, prior_rec['da'], sc) and dav[cur] > 0:
                da_found = (dav[cur] * sc, dav[pri] * sc, pt['cols'][cur].isoformat())
        if _pick(d, REV)[1] is None:
            continue
        ok = True
        o_missing = False
        for key, rx, prefer, avoid in (
                ('r', REV, re.compile(r'^total'), None),
                ('n', NET, re.compile(r'attributable to (?!non)'), re.compile(r'noncontrolling|non-controlling|minority|per share|per unit|available|before|discontinued|continuing')),
                ('o', OPI, re.compile(r'^(total )?operating'), None)):
            if key in ('r', 'n') and prior_rec.get(key) is not None:
                # Fallback: the preferred row may not be the XBRL one (WMT "total revenues" vs "net sales",
                # BOX "net income attributable to common" vs "net income"); a row is accepted only when its
                # prior-year column matches the XBRL record - the check itself is unchanged.
                lab, vals, flip, verified = _pick_verified(d, rx, prefer, avoid, cur, pri, sc, prior_rec[key])
            else:
                lab, vals, flip, verified = _pick(d, rx, prefer, avoid) + (False, False)
            if vals is not None and (vals[cur] is None or vals[pri] is None):
                vals = None
            if vals is None:
                if key == 'o':
                    # Operating income is optional when revenue AND net income both matched the SEC prior year
                    # (e.g. Disney's statement of operations has no operating-income line).
                    if prior_rec.get('o') is None or out.get('n') is not None:
                        o_missing = True
                        continue
                    ok = False
                    notes.append('operating income row not found')
                    break
                if key == 'n' and out.get('r') is not None:
                    # no net income here: keep the table only as a source for a verified operating income
                    out['_no_n'] = True
                    continue
                ok = False
                notes.append('%s row not found' % key)
                break
            c, p = vals[cur] * sc, vals[pri] * sc
            ref = prior_rec.get(key)
            if ref is None and key == 'r' and prior_rec.get('n') is not None:
                out['r'], out['pr'], out['rows']['r'] = c, p, lab
                out['r_nv'] = True          # accepted only if net income matches the SEC prior year (checked below)
                continue
            if ref is None:
                if key == 'o':
                    o_missing = True
                    continue
                ok = False
                notes.append('%s: no XBRL prior-year value' % key)
                break
            if not _close(p, ref, sc):
                if flip or (LOSS_ONLY.match(lab) and _close(-p, ref, sc) and c >= 0 and p >= 0):
                    c, p = -c, -p
                elif key == 'o' and out.get('n') is not None and not out.get('_no_n'):
                    o_missing = True           # an operating line that is not the SEC one: dropped, r and n verified
                    notes.append('o prior-year mismatch dropped (row "%s")' % lab)
                    continue
                else:
                    ok = False
                    notes.append('%s prior-year mismatch: parsed %s vs XBRL %s (row "%s")' % (key, p, ref, lab))
                    break
            out[key] = c
            out['p' + key] = p
            out['rows'][key] = lab
        if ok and out.get('r_nv') and (out.get('n') is None or out.get('_no_n')):
            ok = False
            notes.append('r: no XBRL prior-year revenue and net income not verified')
        if ok and out.pop('_no_n', False):
            # revenue + operating income verified, no net income: only an operating-income source for another table
            if out.get('o') is not None:
                o_alt.append((out['e'], out['o'], out['po'], sc))
            continue
        if not ok:
            continue
        if out.get('r') is None or out['r'] <= 0:
            notes.append('non-positive revenue')
            continue
        if out.get('o') is not None and abs(out['o']) > max(5 * out['r'], 1e9):
            notes.append('operating income implausible vs revenue')
            continue
        eps = gaap_eps(d, cur, pri, sc, out.get('n'), out.get('pn'))
        if eps:
            out['eps'], out['peps'] = eps
        results.append(out)
    if not results:
        return None
    best_scale = min(r['scale'] for r in results)
    results = [r for r in results if r['scale'] == best_scale]
    first = results[0]
    for r in results[1:]:
        if r['e'] != first['e'] or r['slot'] != first['slot'] or any(abs((r.get(k) or 0) - (first.get(k) or 0)) > best_scale * 1.01 for k in ('r', 'o', 'n')):
            notes.append('conflicting GAAP tables')
            return None
    if first.get('o') is None:
        alts = {round(o) for e, o, po, sc in o_alt if e == first['e']}
        if len(alts) == 1:     # e.g. "total segment operating income" that matched the SEC prior-year operating income
            first['o'] = float(alts.pop())
            first['rows']['o'] = 'verified operating income (other table)'
    if any(r.get('eps') != first.get('eps') for r in results[1:]):
        first.pop('eps', None)
        first.pop('peps', None)
    if da_found and da_found[2] == first['e']:
        first['da'] = da_found[0]
        first['pda'] = da_found[1]
    return first


def _implied_ok(n, eps, shares):
    """n / eps must equal the diluted share count (EPS is rounded to cents)."""
    if not eps or n is None or not shares or shares <= 0:
        return False
    implied = n / eps
    tol = 0.02 + 0.006 / abs(eps)
    return implied > 0 and abs(implied / shares - 1) <= tol


def gaap_eps(d, cur, pri, sc, n, pn):
    """GAAP diluted EPS (current, prior) from the verified income-statement
    table. A row is accepted only when net income / EPS reproduces the diluted
    share count (when the table has one) or the current and prior implied
    share counts agree; any ambiguity returns None."""
    if n is None or pn is None:
        return None
    shares = None
    shares_raw = None
    cands = []
    for lab, rows in d.items():
        if not EPS_LAB.search(lab):
            continue
        for vals in rows:
            c, p = vals[cur], vals[pri]
            if c is None or p is None:
                continue
            if SHARES_LAB.search(lab) and abs(c) >= 1 and float(c).is_integer() and float(p).is_integer() and abs(c) > 50:
                if shares is None:
                    shares = (c * sc, p * sc)
                    shares_raw = (c, p)         # releases that state the share count in units while the table is in thousands/millions
                continue
            if EPS_NOT.search(lab) or EPS_AVOID.search(lab) or abs(c) >= 1000 or abs(p) >= 1000:
                continue
            cands.append((lab, c, p))
    good = []
    for lab, c, p in cands:
        if shares:
            ok = (_implied_ok(n, c, shares[0]) and _implied_ok(pn, p, shares[1])) \
                or (_implied_ok(n, c, shares_raw[0]) and _implied_ok(pn, p, shares_raw[1]))
        else:
            ok = bool(c and p) and n / c > 0 and pn / p > 0 and 0.75 <= (n / c) / (pn / p) <= 1.33
        if ok:
            good.append((c, p))
    vals = {(round(c, 4), round(p, 4)) for c, p in good}
    if len(vals) != 1:
        return None
    return vals.pop()


# One to four decimals; "$0.44", "$(0.44)", "($0.44)", "(0.44)", "-$0.44", "$-0.44". A figure followed by million/billion is not per share.
_D = r'(-?\s?(?:US)?\$\s?-?\(?\d{1,3}\.\d{1,4}\)?|\(\s?(?:US)?\$?\s?\d{1,3}\.\d{1,4}\s?\))(?!\d)(?!\s*(?:million|billion|thousand|m\b|bn\b|%|x\b|times\b))'
_SH = r'(?:diluted\s+)?(?:share|ADS|American\s+Depositary\s+Share)'
PROSE_BOTH = re.compile(r'gaap and (?:non[\s-]*gaap|adjusted) (?:diluted )?(?:earnings|net income|eps)(?: per ' + _SH + r')?'
                        r'(?: for the (?:quarter|period))? (?:were|was) ' + _D + r' and ' + _D + r',? respectively', re.I)
PROSE_ONE = re.compile(r'(?:non[\s-]*gaap|adjusted) (?:diluted )?(?:eps|earnings per ' + _SH + r'|net (?:income|loss) per ' + _SH + r'|'
                       r'(?:net )?earnings per ' + _SH + r')(?:,? diluted)?(?: for the (?:(?:first|second|third|fourth) )?(?:quarter|period))? (?:was|were|of|totaled|came in at) ' + _D + r'(?! (?:to|and|-))(?!\s*(?:-|\u2013|\u2014)\s*(?:US)?\$?\s?\(?\d)', re.I)
PROSE_NI = re.compile(r'(?:non[\s-]*gaap|adjusted) net (?:income|earnings) (?:was|of|totaled) \$\s?[\d.,]+ (?:million|billion),? or ' + _D + r' per ' + _SH, re.I)
PROSE_CTX = re.compile(r'outlook|guidance|expect|anticipat|forecast|full[\s-]+year|year[\s-]+to[\s-]+date|nine[\s-]+months|six[\s-]+months|twelve[\s-]+months|fiscal year|for the year|annual|range', re.I)
PROSE_SOFT = re.compile(r'fiscal 20\d\d|prior[\s-]+year|last year|a year ago|compared (?:to|with)|versus|vs\.', re.I)


def _pnum(t):
    """'$0.44' -> 0.44; '(0.44)', '($0.44)', '$(0.44)', '-$0.44', '$-0.44' -> -0.44."""
    neg = '(' in t or '-' in t
    v = float(re.search(r'\d{1,3}\.\d{1,4}', t).group(0))
    return -v if neg else v


def _prose_adjusted(text, gaap=None):
    vals = set()
    for sent in re.split(r'(?<=[.;])\s+|\s+[\u2022\u25cf\u25aa]\s*', text):
        for m in PROSE_BOTH.finditer(sent):
            g, a = _pnum(m.group(1)), _pnum(m.group(2))
            if gaap is not None and abs(g - gaap) <= 0.005:
                vals.add(round(a, 4))
        if PROSE_CTX.search(sent):
            continue
        for rx in (PROSE_ONE, PROSE_NI):
            for m in rx.finditer(sent):
                soft = PROSE_SOFT.search(sent)
                if soft and soft.start() < m.start():
                    continue
                vals.add(round(_pnum(m.group(1)), 4))
    return vals.pop() if len(vals) == 1 else None


def adjusted_eps(html, end, gaap=None):
    """Company-labelled non-GAAP / adjusted diluted EPS for the quarter ending
    `end` (ISO date), from clearly labelled table rows only. Returns
    (value or None, non_gaap_mentioned)."""
    soup = BeautifulSoup(html, 'lxml')
    text = soup.get_text(' ', strip=True)
    section = _nongaap_section_eps(soup)       # "Non-GAAP" titled summary table (NVDA layout): its diluted EPS row is the adjusted EPS
    mentioned = bool(NON_GAAP_EPS_TEXT.search(text)) or bool(section)
    if not mentioned:
        return None, False
    found = set()
    for t in soup.find_all('table'):
        pt = parse_table(t)
        if not pt:
            continue
        idx = [i for i, (c, k) in enumerate(zip(pt['cols'], pt['kinds'])) if k == 'Q' and c.isoformat() == end]
        if len(idx) != 1:
            continue
        i = idx[0]
        for lab, rows in pt['data'].items():
            if not ADJ_EPS.search(lab) or ADJ_NOT.search(lab):
                continue
            for vals in rows:
                v = vals[i]
                if v is not None and abs(v) < 1000:
                    found.add(round(v, 4))
    if not found:
        found = _summary_adjusted(soup)
    if not found:
        found = section
    if len(found) == 1:
        return found.pop(), True
    if found:
        return None, True
    return _prose_adjusted(text, gaap), True


_QFY = re.compile(r'^\s*q([1-4])\s*fy\s*\'?(\d{2,4})\b', re.I)


def _nongaap_section_eps(soup):
    """Summary table headed by a lone "Non-GAAP" cell, then a header row whose quarter columns read "Q3 FY27 | Q2 FY27 | Q3 FY26"
    (the leftmost is the current quarter) and a "Diluted earnings per share" row. Returns {value} for the current-quarter
    column, else an empty set. The header must really be latest-first, otherwise nothing is read."""
    found = set()
    for t in soup.find_all('table'):
        if parse_table(t):
            continue
        rows = [r for r in (_cell_texts(tr) for tr in t.find_all('tr')) if r]
        if not rows or not any(len(r) == 1 and re.fullmatch(r'non[\s-]*gaap', r[0].strip(), re.I) for r in rows[:3]):
            continue
        hdr = next((r for r in rows if len(r) >= 3 and _QFY.match(r[1] or '')), None)
        if not hdr:
            continue
        keys = []
        for c in hdr[1:]:
            m = _QFY.match(c or '')
            if not m:
                break
            y = int(m.group(2)); y = y + 2000 if y < 100 else y
            keys.append((y, int(m.group(1))))
        if len(keys) < 2 or keys[0] != max(keys) or keys.count(keys[0]) != 1:
            continue
        for r in rows:
            lab = norm_label(r[0])
            if not re.search(r'dilut', lab) or not re.search(r'earnings|eps|income', lab) or re.search(r'shares|weighted|average|guidance|outlook|expect', lab):
                continue
            if len(r) < 2:
                continue
            m = _MONEY_CELL.match(r[1])
            if m and not re.search(r'\d\s*[-\u2013]\s*\$?\d', r[1]):
                found.add(round(_pnum(m.group(1)), 4))
    return found


def _summary_adjusted(soup):
    """Highlights tables without dates, e.g. Woodward's
         | Fourth Quarter 2026 | Fiscal Year 2026
         Adjusted EPS 1 | $2.83, +35% | $9.78, +42%
    Only tables whose header names exactly one quarter column (the current quarter; no prior-year quarter beside it)."""
    found = set()
    for t in soup.find_all('table'):
        if parse_table(t):
            continue
        rows = [r for r in (_cell_texts(tr) for tr in t.find_all('tr')) if r]
        hdr = None
        for r in rows[:4]:
            kinds = ['Q' if SUMMARY_Q.search(c) and not SUMMARY_L.search(c) else 'L' if SUMMARY_L.search(c) else None for c in r]
            if kinds.count('Q') == 1 and all(k for k in kinds if k is not None) and len([k for k in kinds if k]) == len(r):
                hdr = kinds
                break
        if not hdr:
            continue
        qi = hdr.index('Q')
        for r in rows:
            lab = norm_label(re.sub(r'\s+\d$', '', r[0]))          # "Adjusted EPS 1" (footnote marker)
            if not ADJ_EPS.search(lab) or ADJ_NOT.search(lab) or re.search(r'guidance|outlook|range|expect', lab):
                continue
            vals = r[1:]
            if len(vals) != len(hdr):
                continue
            m = _MONEY_CELL.match(vals[qi])
            if m and not re.search(r'\d\s*[-–]\s*\$?\d', vals[qi]):     # a range is guidance, not a result
                v = _pnum(m.group(1).replace('-', '')) * (-1 if m.group(1).startswith('-') else 1)
                if abs(v) < 1000:
                    found.add(round(v, 4))
    return found
