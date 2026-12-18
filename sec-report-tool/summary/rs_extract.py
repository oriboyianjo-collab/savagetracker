"""Fact extraction from an earnings exhibit (EX-99.x) or a 10-Q/10-K body.

Only facts the text states explicitly are returned. Nothing is guessed and no industry-typical
figure is filled in. Headline company revenue, EPS and company-wide YoY are never emitted.
Each block is structured data (ids, label keys, short values); no long excerpts are kept.
"""
import re
from datetime import date
from bs4 import BeautifulSoup

import rs_dictionary as D

BANNED_ROW = re.compile(r'^(total\s+)?(net\s+)?(adjusted\s+)?(revenues?|sales|income|eps|earnings( per share)?|diluted|net income|operating income|ebitda|gaap|non-gaap)$', re.I)
MONTHS = D.MONTHS_EN
MON_RX = '|'.join(MONTHS)
BULLETS = ('\u2022', '\u25e6', '\u25aa', '-', '\u25cf', '\u2043')
UNIT = r'(?:GWs?|MWs?|gigawatts?|megawatts?)'

# closed customer-name list for name lines (never guessed beyond it); output follows this order
CUSTOMERS = ['OpenAI', 'Perplexity', 'Cohere', 'Jane Street', 'Meta', 'Microsoft', 'Google', 'Anthropic', 'IBM', 'Mistral AI',
             'Canva', 'Substack', 'Wayve', 'Oracle', 'xAI', 'Poolside']
CONTRACT_CUSTOMERS = ['Meta', 'OpenAI', 'Microsoft', 'Google', 'Anthropic', 'Oracle']
BRAND_STOP = {'EBITDA', 'GAAP', 'NYSE', 'TASE', 'ADS', 'ADR', 'USD', 'EPS', 'FDA', 'NDA', 'BLA', 'EMA', 'IPR', 'API', 'R&D', 'MSA'}


def html_to_text(html):
    """Flat text; table rows become 'a | b | c' lines."""
    soup = BeautifulSoup(html, 'html.parser')
    for t in soup(['script', 'style']):
        t.decompose()
    for tr in soup.find_all('tr'):
        cells = [' '.join(c.get_text(' ').split()) for c in tr.find_all(['td', 'th'])]
        merged = []
        for c in cells:
            if c in ('', '$'):
                continue
            if c in (')', '%', ')%', '%)') and merged:
                merged[-1] += c
            else:
                merged.append(c)
        tr.replace_with(soup.new_string('\n' + ' | '.join(merged) + '\n'))
    for br in soup.find_all(['br']):
        br.replace_with('\n')
    for b in soup.find_all(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4']):
        b.insert_after('\n')
    text = soup.get_text().replace('\xa0', ' ').replace('\u2019', "'")
    return '\n'.join(' '.join(l.split()) for l in text.split('\n') if l.strip())


def paragraphs(text):
    """Join wrapped lines into paragraphs. A paragraph ends at a line ending in . : ; or when the next line starts a bullet,
    or when a short line without end punctuation is followed by a line that starts a new capitalised/numbered line (heading)."""
    lines = [l for l in text.split('\n') if l.strip()]
    paras, cur = [], []
    for i, l in enumerate(lines):
        if ' | ' in l:
            if cur:
                paras.append(' '.join(cur))
                cur = []
            continue
        if cur and l.startswith(BULLETS):
            paras.append(' '.join(cur))
            cur = []
        cur.append(l)
        nxt = lines[i + 1] if i + 1 < len(lines) else ''
        ends = l.rstrip()[-1:] in '.:;' or l.rstrip()[-1:] == ')' and len(l) > 90 and l.rstrip().endswith('.)')
        heading = len(l) < 90 and l.rstrip()[-1:] not in '.:;,' and bool(nxt) and (nxt[0].isupper() or nxt[0].isdigit() or nxt.startswith(BULLETS))
        if ends or heading or not nxt or ' | ' in nxt:
            paras.append(' '.join(cur))
            cur = []
    if cur:
        paras.append(' '.join(cur))
    return paras


def clean_marks(s):
    return re.sub(r'(?<=[a-z])\d(?=\s)', '', s)


def sentences(text):
    out = []
    for p in paragraphs(text):
        p = clean_marks(p)
        out += [s.strip() for s in re.split(r'(?<=[A-Za-z0-9%)])\.\s+(?=[A-Z])', p) if s.strip()]
    return out


def table_lines(text):
    return [l for l in text.split('\n') if ' | ' in l]


def _num(s):
    return s.replace(',', '')


def _unit(u):
    return 'GW' if u.lower().startswith('g') else 'MW'


def _qtys(s):
    out = []
    for m in re.finditer(r'(more than|over|exceeding|approximately|about|~|>)?\s*([\d][\d,.]*)\s*(%s)\b' % UNIT, s, re.I):
        pre = (m.group(1) or '').lower()
        sym = '>' if pre in ('more than', 'over', 'exceeding', '>') else ('~' if pre else '')
        out.append({'sym': sym, 'n': _num(m.group(2)), 'u': _unit(m.group(3)), 'start': m.start(), 'end': m.end()})
    return out


def _fq(q, plain=False):
    return '%s%s%s' % ('' if plain else q['sym'], q['n'], q['u'])


def level_delta(s):
    """Level and delta of a power sentence. The delta is the first quantity after added/grew/increased; the level is the
    quantity after 'to (reach)', else the first quantity that is not the delta."""
    qs = _qtys(s)
    if not qs:
        return None, None
    delta = None
    m = re.search(r'\b(?:added|grew|increased?|an increase of|growth of)\b[^\d]{0,60}$', s[:qs[0]['start']], re.I)
    for q in qs:
        if re.search(r'\b(?:added|grew|increased?|increase of|growth of)\b[^\d]{0,60}$', s[:q['start']], re.I):
            delta = q
            break
    level = None
    for q in qs:
        if re.search(r'\bto\s+(?:reach\s+)?$', s[:q['start']], re.I) and q is not delta:
            level = q
            break
    if level is None:
        level = next((q for q in qs if q is not delta), None)
    return level, delta


def _money(n, unit):
    n = _num(n)
    if re.fullmatch(r'\d+\.0+', n):
        n = n.split('.')[0]
    return '$%s%s' % (n, 'B' if unit.lower().startswith('b') else 'M')


def _mm(amount_text, factor=1.0):
    v = float(amount_text.replace(',', '')) * factor
    if v >= 1000:
        return '$%sB' % ('%.2f' % (v / 1000)).rstrip('0').rstrip('.')
    return '$%sM' % ('%d' % v if v == int(v) else '%.1f' % v)


def _range(a, ua, b, ub):
    ua, ub = ('B' if ua.lower().startswith('b') else 'M'), ('B' if ub.lower().startswith('b') else 'M')
    a, b = a.rstrip('0').rstrip('.') if re.fullmatch(r'\d+\.0+', a) else a, b
    return '$%s\u2013%s%s' % (a, b, ub) if ua == ub else '$%s%s\u2013$%s%s' % (a, ua, b, ub)


def period_end(text):
    m = re.search(r'(?:quarter|three months|year|fiscal year|twelve months)\s+ended\s+(%s)\s+(\d{1,2}),\s+(20\d\d)' % MON_RX, text, re.I)
    if not m:
        return None
    mon = [x.lower() for x in MONTHS].index(m.group(1).lower()) + 1
    return '%s-%02d-%02d' % (m.group(3), mon, int(m.group(2)))


def _group(paras, head_rx):
    """Sub-bullet paragraphs under the first top-level bullet paragraph that matches head_rx."""
    out = []
    for i, p in enumerate(paras):
        if p.startswith('\u2022') and re.search(head_rx, p, re.I):
            for q in paras[i + 1:]:
                if q.startswith('\u2022'):
                    break
                out.append(q)
            break
    return out


def _names(sentence_text):
    return [c for c in CUSTOMERS if re.search(r'\b%s\b' % re.escape(c), sentence_text)]


def extract_cloud(text, x, ctx=None):
    ctx = dict(ctx or {})
    pe = period_end(text)
    if not ctx.get('year') and pe:
        ctx['year'] = pe[:4]
    blocks, paras = [], paragraphs(text)
    sents = sentences(text)
    for s in sents:
        m = re.search(r'\bbacklog\b[^.$]{0,80}?\$\s*([\d.]+)\s*billion', s, re.I)
        if m:
            blocks.append({'k': 'sentence', 'id': 'backlog', 'slots': {'amount': '$' + m.group(1)}, 'x': x})
            break
    rows, doubled, countries = [], False, None
    for key, rx in (('active', r'active (?:power|footprint)'), ('contracted', r'contracted power')):
        for s in sents:
            if re.search(rx, s, re.I) and not re.search(r'international|outside', s, re.I) and not re.search(r'\b(?:expect|target|plan|goal)', s, re.I):
                lv, dl = level_delta(s)
                if lv:
                    rows.append({'key': key, 'v': _fq(lv), 'd': ('+' + _fq(dl, True)) if dl else '', 'x': x})
                    break
    for s in sents:
        if re.search(r'doubl(?:ed|ing)', s, re.I) and re.search(r'active (?:power|footprint)', s, re.I) and re.search(r'since the start of the year', s, re.I):
            doubled = True
            break
    for s in sents:
        if re.search(r'international footprint|outside (?:of )?the (?:US|U\.S\.|United States)', s, re.I):
            lv, _d = level_delta(s)
            if lv:
                rows.append({'key': 'outside_us', 'v': _fq(lv), 'x': x})
                m = re.search(r'\bincluding\s+(.+?)(?:[.;]|$)', s)
                if m:
                    found = [c.strip() for c in re.split(r',\s*(?:and\s+)?|\s+and\s+', m.group(1)) if c.strip()]
                    if found and all(c in D.COUNTRIES for c in found):
                        countries = found
                break
    for s in sents:
        if re.search(r'year-end', s, re.I) and re.search(r'active power', s, re.I) and re.search(r'expect|target|plan', s, re.I):
            qs = _qtys(s)
            y = re.search(r'\b(20\d\d)\b', s)
            year = y.group(1) if y else ctx.get('year')
            if qs and year:
                rows.append({'key': 'ye_target', 'slots': {'year': year}, 'v': _fq(qs[0]), 'x': x})
                break
    if rows:
        blocks.append({'k': 'rows', 'lab': 'power', 'rows': rows, 'x': x})
    if doubled:
        blocks.append({'k': 'sentence', 'id': 'power_doubled', 'slots': {}, 'x': x})
    if countries:
        blocks.append({'k': 'sentence', 'id': 'intl_countries', 'slots': {'countries': countries}, 'x': x})
    grp = _group(paras, r'customer wins')
    for p in grp:
        if re.search(r'^\W*expanded relationships', p, re.I):
            n = _names(clean_marks(p))
            if n:
                blocks.append({'k': 'names', 'lab': 'expanded', 'names': n, 'x': x})
        elif re.search(r'^\W*(partner of choice|new customers|new logos)', p, re.I):
            n = _names(clean_marks(p))
            if n:
                blocks.append({'k': 'names', 'lab': 'newcust', 'names': n, 'x': x})
    prod = []
    for s in sents:
        m = re.search(r'\bLaunched\s+((?:[A-Z][A-Za-z0-9]*)(?:\s+[A-Z][A-Za-z0-9]*){0,2})', s)
        if m and not any(r['key'] == 'launched' for r in prod):
            prod.append({'key': 'launched', 'v': m.group(1), 'x': x})
        m = re.search(r'[Bb]rought\s+(?:online|into production)\s+(?:multi-rack\s+)?((?:[A-Z][A-Za-z0-9]*)(?:\s+[A-Z][A-Za-z0-9]*){0,4})', s) \
            or re.search(r'[Bb]rought\s+((?:[A-Z][A-Za-z0-9]*)(?:\s+[A-Z][A-Za-z0-9]*){0,4})\s+(?:online|into production)', s)
        if m and not any(r['key'] == 'in_production' for r in prod):
            prod.append({'key': 'in_production', 'v': m.group(1), 'x': x})
    if prod:
        blocks.append({'k': 'rows', 'lab': 'products', 'rows': prod, 'x': x})
    return blocks


def contracts_from_10q(text, x):
    """Named customer contract dollars and dates, only from the 10-Q/10-K body."""
    rows, sents_out = [], []
    sents = sentences(text)
    for c in CONTRACT_CUSTOMERS:
        for s in sents:
            if not re.search(r'\b%s\b' % re.escape(c), s) or 'committed to pay' not in s:
                continue
            seg = s[re.search(r'\b%s\b' % re.escape(c), s).start():]
            m = re.search(r'committed to pay[^$]{0,40}\$\s*([\d.]+)\s*billion(\s+through\s+(%s)\s+\d{1,2},\s+(20\d\d))?' % MON_RX, seg)
            if not m:
                continue
            rows.append({'nm': c, 'v': '~' + _money(m.group(1), 'billion'), 'x': x})
            if m.group(2):
                sents_out.append({'k': 'sentence', 'id': 'commit_until', 'slots': {'name': c, 'month': MONTHS.index(m.group(3)) + 1, 'year': m.group(4)}, 'x': x})
            else:
                head = s[:re.search(r'\b%s\b' % re.escape(c), s).start()]
                o = re.findall(r'in\s+(%s)\s+(20\d\d),\s+we entered into an order form' % MON_RX, head)
                if o:
                    sents_out.append({'k': 'sentence', 'id': 'order_from', 'slots': {'name': c, 'month': MONTHS.index(o[-1][0]) + 1, 'year': o[-1][1]}, 'x': x})
            break
    out = []
    if rows:
        out.append({'k': 'rows', 'lab': 'contracts', 'rows': rows, 'x': x})
    return out + sents_out


def _pct(cell):
    m = re.search(r'(\()?\s*(-|\u2212)?\s*(\d+(?:\.\d+)?)\s*\)?\s*%', cell)
    if not m:
        return None
    neg = bool(m.group(1) or m.group(2))
    return '%s%s%%' % ('\u2212' if neg else '+', m.group(3))


def _region_row(name, value, x):
    rid = D.REGIONS.get(name)
    return {'key': 'reg.' + rid, 'v': value, 'x': x} if rid else {'nm': name, 'v': value, 'x': x}


def _regions(text, sents, x):
    reg, seen = [], set()
    for s in sents:
        m = re.search(r'Revenues from our ([A-Z][A-Za-z ]{2,30}?) segment in the (?:first|second|third|fourth) quarter of 20\d\d were \$\s*([\d,.]+) (million|billion),? (?:an? )?(increase|decrease) of (\d+(?:\.\d+)?)%', s)
        if m and m.group(1) not in seen and not m.group(1).startswith('Other'):
            seen.add(m.group(1))
            amt = _mm(m.group(2), 1000.0 if m.group(3) == 'billion' else 1.0)
            reg.append(_region_row(m.group(1), '%s %s%s%%' % (amt, '\u2212' if m.group(4) == 'decrease' else '+', m.group(5)), x))
    if reg:
        return reg
    lines = text.split('\n')
    for i, l in enumerate(lines):
        cells = [c.strip() for c in l.split('|')]
        if len(cells) >= 2 and all(c in D.REGIONS for c in cells):
            unit = None
            for j in range(i + 1, min(i + 4, len(lines))):
                m = re.search(r'in (millions|thousands)', lines[j], re.I)
                if m:
                    unit = 1.0 if m.group(1).lower() == 'millions' else 0.001
                if unit and lines[j].startswith('Revenues |'):
                    nums = [c.strip() for c in lines[j].split('|')[1:] if re.fullmatch(r'\$?\s*[\d,]+(?:\.\d+)?', c.strip())]
                    if len(nums) == 2 * len(cells):
                        for k, name in enumerate(cells):
                            cur, pri = float(nums[2 * k].replace('$', '').replace(',', '')), float(nums[2 * k + 1].replace('$', '').replace(',', ''))
                            if pri:
                                pc = int(round(abs((cur / pri - 1) * 100) + 1e-9))
                                reg.append(_region_row(name, '%s %s%d%%' % (_mm(nums[2 * k].replace('$', ''), unit), '\u2212' if cur < pri else '+', pc), x))
                    break
            break
    return reg


def extract_pharma(text, x, ctx=None):
    ctx = dict(ctx or {})
    if not ctx.get('end'):
        ctx['end'] = period_end(text)
    blocks, sents = [], sentences(text)
    brands, outlook, year = [], [], None
    for i, s in enumerate(sents):
        m = re.match(r'(?:[A-Z][A-Za-z ]{0,40}:\s*)?([A-Z][A-Z0-9]{3,})\u00ae?\s+(?:global\s+)?revenues were \$\s*([\d.,]+) (million|billion),?\s+(increasing|decreasing|an increase of|a decrease of)\s+(\d+(?:\.\d+)?)%[^.]*?in local currency', s)
        if not m or re.search(r'segment', s, re.I) or m.group(1) in BRAND_STOP or any(b['nm'] == m.group(1) for b in brands):
            continue
        sign = '\u2212' if m.group(4) in ('decreasing', 'a decrease of') else '+'
        brands.append({'nm': m.group(1), 'v': '%s %s%s%%' % (_money(m.group(2), m.group(3)), sign, m.group(5)), 'x': x})
        nxt = sents[i + 1] if i + 1 < len(sents) else ''
        o = re.search(r'(?:raising|raised|increased?)\s+its\s+(20\d\d)\s+revenue outlook\s+to\s+\$\s*([\d.,]+)\s*(million|billion)?\s*[\u2013-]\s*\$\s*([\d.,]+)\s*(million|billion)', nxt, re.I)
        if o:
            outlook.append({'nm': m.group(1), 'v': _range(o.group(2), o.group(3) or o.group(5), o.group(4), o.group(5)), 'x': x})
            year = year or o.group(1)
    for s in sents:
        m = re.search(r'innovative (?:brands|portfolio)[^.]{0,200}?approximately \$\s*([\d.]+)\s*(billion|million)[^.]{0,100}?(?:growing|grew|increas\w+)\s+(\d+(?:\.\d+)?)%[^.]{0,40}local currency', s, re.I)
        if m and brands:
            brands.append({'key': 'combined', 'v': '~%s +%s%%' % (_money(m.group(1), m.group(2)), m.group(3)), 'x': x})
            break
    if brands:
        blocks.append({'k': 'rows', 'lab': 'brands', 'rows': brands, 'x': x})
    if outlook and year:
        blocks.append({'k': 'rows', 'lab': 'outlook', 'slots': {'year': year}, 'rows': outlook, 'x': x})
    reg = _regions(text, sents, x)
    if reg:
        blocks.append({'k': 'rows', 'lab': 'regions', 'rows': reg, 'x': x})
    end = ctx.get('end')
    for s in sents:
        m = re.search(r'(?:FDA approved|FDA approval for|received FDA approval for)\s+([A-Z][A-Z0-9-]{3,})\u2122?\u00ae?(\s*\([a-z]+-[a-z]{4}\))?', s)
        d = re.search(r'(%s)\s+(?:\d{1,2},\s+)?(20\d\d)' % MON_RX, s)
        if not m or m.group(2) or not d:
            continue
        mon = MONTHS.index(d.group(1)) + 1
        if end:
            ev = date.fromisoformat(end)
            if abs((date(int(d.group(2)), mon, 1) - ev).days) > 200:
                continue
        blocks.append({'k': 'sentence', 'id': 'fda_approved', 'slots': {'drug': m.group(1), 'month': mon, 'year': d.group(2)}, 'x': x})
        break
    for s in sents:
        m = re.search(r"FDA accepted\s+(?:the\s+)?([A-Za-z][A-Za-z0-9-]*?)(?:'s)?(?:\s+\([A-Z0-9-]+\))?\s+(?:New Drug Application|NDA)\b", s)
        if not m or not re.search(r'expected', s) or not re.search(r'Tourette', s):
            continue
        q = re.search(r'\bQ([1-4])\s+(20\d\d)|(first|second|third|fourth) quarter of (20\d\d)', s)
        if q:
            qn = q.group(1) or {'first': '1', 'second': '2', 'third': '3', 'fourth': '4'}[q.group(3)]
            blocks.append({'k': 'sentence', 'id': 'nda_accepted', 'slots': {'drug': m.group(1), 'ind': 'tourette', 'quarter': qn, 'year': q.group(2) or q.group(4)}, 'x': x})
            break
    for s in sents:
        m = re.search(r'peak sales[^$]{0,80}?\$\s*([\d.]+)\s*(billion|million)\s*[\u2013-]\s*\$\s*([\d.]+)\s*(billion|million)', s, re.I)
        if m and re.search(r'schizophrenia', s, re.I):
            blocks.append({'k': 'sentence', 'id': 'peak_sales', 'slots': {'area': 'schizophrenia', 'amount': _range(m.group(1), m.group(2), m.group(3), m.group(4))}, 'x': x})
            break
    return blocks


_NUMBER = r'\d+(?:,\d{3})*(?:\.\d+)?'
_DOLLARS = rf'\$\s*({_NUMBER})\s*(billion|million)\b'
_GAAP_WORD = r'(?<![\w\-‐‑–])(?<!non )GAAP'
_MARGIN = (rf'{_GAAP_WORD} gross margin\s*(?:was\s+|of\s+|:\s*)?(\d+(?:\.\d+)?)\s*%'
           rf'|(?<![\d.])(\d+(?:\.\d+)?)\s*%\s+{_GAAP_WORD} gross margin\b')
_QUARTER_RESULTS = (r'^(?:First|Second|Third|Fourth) Quarter (?:of )?Fiscal (?:Year )?20\d{2} '
                    r'Results$')
_FQ = r'FQ([1-4])[- ](\d{2})'
_GAAP_HEADER = r'GAAP(?:\s*\(\d+\))?'


def _semis_table_facts(text):
    """Read only explicitly identified GAAP columns in a quarterly results/outlook layout.

    Require the current/previous/prior-year period labels and a next-quarter header,
    so a historical column, non-GAAP reconciliation or annual outlook cannot stand in.
    """
    lines = text.splitlines()
    current = None
    for i, line in enumerate(lines):
        if line == 'Quarterly Financial Results' and i + 2 < len(lines):
            headers = lines[i + 1].split(' | ')[-2:]
            periods = lines[i + 2].split(' | ')
            if (len(headers) != 2 or not re.fullmatch(_GAAP_HEADER, headers[0], re.I)
                    or not re.fullmatch('Non-' + _GAAP_HEADER, headers[1], re.I)
                    or len(periods) != 6 or periods[:3] != periods[3:]):
                continue
            qs = [re.fullmatch(_FQ, period, re.I) for period in periods[:3]]
            if not all(qs):
                continue
            quarter, year = map(int, qs[0].groups())
            prior_q = (quarter - 1, year) if quarter > 1 else (4, (year - 1) % 100)
            if tuple(map(int, qs[1].groups())) != prior_q or tuple(map(int, qs[2].groups())) != (quarter, (year - 1) % 100):
                continue
            current = (quarter, year)
            for j in range(i + 3, len(lines) - 1):
                cells = lines[j].split(' | ')
                if len(cells) != 7:
                    break
                if cells[0] == 'Gross margin':
                    rates = lines[j + 1].split(' | ')
                    if len(rates) == 7 and rates[0] == 'Percent of revenue' and re.fullmatch(r'\d+(?:\.\d+)?%', rates[1]):
                        yield 'GAAP gross margin: ' + rates[1]
                    break
        if line not in ('Business Outlook', 'Financial Outlook') or not current:
            continue
        quarter, year = current
        next_q = (quarter + 1, year) if quarter < 4 else (1, (year + 1) % 100)
        # At most one introductory line before the table, and explicitly labelled basis.
        for j in range(i + 1, min(i + 3, len(lines))):
            head = re.fullmatch(rf'{_FQ} \| {_GAAP_HEADER} Outlook \| Non-{_GAAP_HEADER} Outlook', lines[j], re.I)
            if not head or tuple(map(int, head.groups())) != next_q:
                continue
            for row in lines[j + 1:]:
                cells = row.split(' | ')
                if len(cells) != 3:
                    break
                metric, gaap, _non_gaap = cells
                if metric == 'Revenue':
                    yield 'GAAP next-quarter revenue guidance: ' + gaap
                elif metric == 'Diluted earnings per share':
                    yield 'GAAP next-quarter diluted EPS guidance: ' + gaap
            break


_KPI = {
    'banks': [('nim', r'net interest margin[^.%]{0,60}?(\d+\.\d+)\s*%')],
    'insurance': [('combined_ratio', r'combined ratio[^.%]{0,60}?(\d+(?:\.\d+)?)\s*%')],
    'retail': [('comp_sales', r'(?:comparable|same[- ]store)\s+(?:store\s+)?sales[^.%]{0,60}?((?:increase|decrease|up|down|grew|declined)[^.%]{0,20})?\(?(-|\u2212)?(\d+(?:\.\d+)?)\s*%')],
    'reit': [('occupancy', r'(?:occupancy|leased)[^.%]{0,60}?(\d+(?:\.\d+)?)\s*%')],
    'software_saas': [('rpo', r'remaining performance obligations?[^.$]{0,60}?\$\s*([\d.]+)\s*(billion|million)'),
                      ('arr', r'annual recurring revenue[^.$]{0,60}?\$\s*([\d.]+)\s*(billion|million)')],
    'industrials': [('book_to_bill', r'book[- ]to[- ]bill[^.]{0,40}?(\d+\.\d+)'), ('backlog', r'backlog[^.$]{0,60}?\$\s*([\d.]+)\s*(billion|million)')],
    'autos': [('deliveries', r'deliver(?:ed|ies)[^.]{0,40}?([\d,]{4,})\s*vehicles')],
    'telecom': [('subscribers', r'(?:total )?subscribers[^.]{0,40}?([\d.]+)\s*(million)')],
    'semis': [
        ('gaap_gross_margin', _MARGIN),
        ('next_quarter_revenue', rf'\bGAAP next-quarter revenue guidance: {_DOLLARS}\s*±\s*{_DOLLARS}$'),
        ('next_quarter_gaap_eps', rf'\bGAAP next-quarter diluted EPS guidance: \$\s*({_NUMBER})\s*±\s*\$\s*({_NUMBER})$'),
        ('data_center_revenue', rf'\bdata cent(?:er|re) revenue\s+(?:was|of|reached)\s+{_DOLLARS}'),
        ('hbm_revenue', rf'\bHBM revenue\s+(?:was|of|reached)\s+{_DOLLARS}'),
        ('dram_revenue', rf'\bDRAM revenue\s+(?:was|of|reached)\s+{_DOLLARS}'),
        ('nand_revenue', rf'\bNAND revenue\s+(?:was|of|reached)\s+{_DOLLARS}'),
        ('inventory_days', r'\b(?:days of inventory|inventory days)\s+(?:was|were)\s+(\d+)\b(?![.,]\d)'),
        ('net_capex', rf'\bcapital expenditures,? net(?:\(\d+\))?\s+(?:was|were|of|totaled)\s+{_DOLLARS}'),
        ('capex', rf'\bcapital expenditures\s+(?:was|were|of|totaled)\s+{_DOLLARS}'),
    ],
}


def extract_kpis(tpl, text, x):
    patterns = _KPI.get(tpl)
    if not patterns:
        return []
    rows = []
    if tpl == 'semis':
        # Prefer basis/period-labelled table values. For prose, do not treat guidance or
        # a prior-year comparison as a reported current-quarter metric.
        current_text = re.split(r'^\s*(?:Forward[- ]Looking Statements|Safe Harbor)\s*$', text, maxsplit=1, flags=re.I | re.M)[0]
        # Full-year releases can list a full-year capex first. When a distinct
        # quarterly results subsection is present, only use its prose actuals.
        qsec = re.split(_QUARTER_RESULTS, current_text, maxsplit=1, flags=re.I | re.M)
        actual_text = current_text if len(qsec) == 1 else re.split(
            r'^(?:First|Second|Third|Fourth) Quarter[^\n]*(?:Guidance|Outlook)\s*$|^Conference Call\s*$',
            qsec[1], maxsplit=1, flags=re.I | re.M)[0]
        # Some exhibits use two-cell layout tables for headings and bullets.
        # Rejoin only a bullet marker and its single prose cell; keep actual data tables excluded.
        actual_text = re.sub(r'^[•·◦▪●⁃] \| ([^|\n]+)$', r'• \1', actual_text, flags=re.M)
        actuals = [s for s in sentences(actual_text) if not re.search(
            r'\b(?:expect\w*|estimat\w*|guidance|forecast\w*|project\w*|target\w*|would|will|prior[- ]year|year ago)\b', s, re.I)]
        candidates = list(_semis_table_facts(current_text)) + actuals
    else:
        candidates = sentences(text)
    for key, rx in patterns:
        for s in candidates:
            m = re.search(rx, s, re.I)
            if not m:
                continue
            g = [v for v in m.groups() if v]
            if key in ('nim', 'combined_ratio', 'occupancy', 'gaap_gross_margin'):
                v = '%s%%' % g[0]
            elif key == 'comp_sales':
                neg = bool(m.group(2)) or bool(m.group(1) and re.search(r'decreas|down|declin', m.group(1), re.I))
                v = '%s%s%%' % ('\u2212' if neg else '+', m.group(3))
            elif key in ('rpo', 'arr', 'backlog', 'data_center_revenue', 'hbm_revenue', 'dram_revenue', 'nand_revenue', 'net_capex', 'capex'):
                v = _money(g[0], g[1])
            elif key == 'next_quarter_revenue':
                v = '%s ± %s' % (_money(g[0], g[1]), _money(g[2], g[3]))
            elif key == 'next_quarter_gaap_eps':
                v = '$%s ± $%s' % (g[0], g[1])
            elif key == 'inventory_days':
                v = g[0]  # The label says days in both languages.
            elif key == 'subscribers':
                v = '%sM' % g[0]
            else:
                v = g[0]
            rows.append({'key': key, 'v': v, 'x': x})
            break
    return [{'k': 'rows', 'lab': 'kpis', 'rows': rows, 'x': x}] if rows else []


def extract(tpl, text, x, ctx=None):
    if tpl == 'cloud_data_center':
        return extract_cloud(text, x, ctx)
    if tpl == 'pharma_biotech':
        return extract_pharma(text, x, ctx)
    return extract_kpis(tpl, text, x)


ORDER = {'cloud_data_center': ['backlog', 'power', 'power_doubled', 'intl_countries', 'contracts', 'order_from', 'commit_until', 'expanded', 'newcust', 'products'],
         'pharma_biotech': ['brands', 'outlook', 'regions', 'fda_approved', 'nda_accepted', 'peak_sales']}


def order_blocks(tpl, blocks):
    ranks = {k: i for i, k in enumerate(ORDER.get(tpl, []))}
    return sorted(blocks, key=lambda b: ranks.get(b.get('id') if b['k'] == 'sentence' else b.get('lab'), 99))


def valid_item(blocks):
    """Drop headline-company rows and empty blocks; return the blocks that remain."""
    out = []
    for b in blocks:
        if b['k'] == 'rows':
            rows = [r for r in b['rows'] if not BANNED_ROW.match(str(r.get('nm') or r.get('key') or '').strip())]
            if not rows:
                continue
            b = dict(b, rows=rows)
        if b['k'] == 'names' and not b['names']:
            continue
        out.append(b)
    return out
