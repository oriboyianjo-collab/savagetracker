"""Changes here affect speech only. The editorial feed keeps its written text."""
import re
from decimal import Decimal, ROUND_HALF_UP
from num2words import num2words

NUMBER = r'(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?'
PERIOD = r'[ \t]*([ap])\.?[ \t]*m\b\.?'
CLOCK = re.compile(r'(?<![\w:])(?:(0?[1-9]|1[0-2]):([0-5]\d)' + PERIOD +
                   r'|([01]\d|2[0-3]):([0-5]\d)(?!' + PERIOD.replace('([ap])', '[ap]') +
                   r'))(?![\w:])', re.I)
LINK = re.compile(r'\[([^\]\n]+)\]\((?:[^()\n]|\([^()\n]*\))*\)')
DIRECTION = re.compile(r'\b(?:down|fell|fallen|dropped|declined|decreased|slipped|lost|lower)'
                       r'(?:[ \t]+by)?[ \t]+$', re.I)
MONEY = re.compile(r'(?<![\w.])(?P<sign>[-−+]?)\$\s*(?P<n>' + NUMBER +
                   r')(?![\d.,]\d)(?:\s+(?P<scale>trillion|billion|million|thousand)\b)?', re.I)
PERCENT = re.compile(r'(?<![\w.])(?P<sign>[-−+]?)(?P<n>' + NUMBER + r')\s*%')


def words(n):
    return num2words(int(n), lang='en')


def quantity(n):
    """Sound approximate without reversing the sign or turning a small move into zero."""
    if n < 1:
        if Decimal('0.4') <= n <= Decimal('0.6'):
            return ('', 'half a') if n == Decimal('0.5') else ('about ', 'half a')
        return '', 'less than one' if n else 'zero'
    nearest = n.quantize(Decimal(1), rounding=ROUND_HALF_UP)
    delta = n - nearest
    if abs(delta) <= Decimal('0.05'):
        return '', words(nearest)
    if delta < 0 and abs(delta) <= Decimal('0.25'):
        return 'nearly ', words(nearest)
    return 'about ', words(nearest)


def financial(match, currency=False):
    n = Decimal(match['n'].replace(',', ''))
    sign = {'-': 'minus ', '−': 'minus ', '+': 'plus ', '': ''}[match['sign']]
    scale = (match['scale'] or '').lower() if currency else ''
    if currency and not scale and n < 1 and n != 0:
        cents = int((n * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))
        if cents == 0:
            return sign + 'less than one cent'
        if cents == 100:
            return sign + 'about one dollar'
        return sign + words(cents) + (' cent' if cents == 1 else ' cents')
    if currency and not scale:
        rounded = n.quantize(Decimal(1), rounding=ROUND_HALF_UP)
        qualifier, value = '', words(rounded)
    else:
        qualifier, value = quantity(n)
    unit = ((' ' + scale) if scale else '') + (' dollar' if value in ('one', 'less than one') and not scale else ' dollars') if currency else ' percent'
    return qualifier + sign + value + unit


def normalize(text, *, ticker=''):
    if ticker:
        text = re.sub(r'\s*\(' + re.escape(ticker) + r'\)\s*$', '', text, flags=re.I)
    text = re.sub(r'(?m)^\s{0,3}#{1,6}\s+', '', text).replace('**', '')
    text = re.sub(r'(?m)^[ \t]*>[ \t]?', '', text)
    text = re.sub(r'(?m)^[ \t]*[-*+][ \t]+', '', text)
    text = LINK.sub(r'\1', text)
    text = re.sub(r'(?<!\*)\*([^*\n]+)\*(?!\*)', r'\1', text)
    text = re.sub(r'(`+)([^`\n]+)\1', r'\2', text)
    text = re.sub(r'\bS\s*&\s*P\b', 'S and P', text, flags=re.I)

    def clock(match):
        hour12, min12, period, hour24, min24 = match.groups()
        hour = int(hour24) if hour24 else int(hour12) % 12 + (12 if period.lower() == 'p' else 0)
        minute = int(min24 or min12)
        # Keep a sentence pause when the last period also ends a sentence or paragraph.
        rest = text[match.end():]
        stop = '.' if match[0].endswith('.') and (not rest or re.match(r'[ \t]+[A-Z]|[ \t]*\n', rest)) else ''
        if not minute and hour in (0, 12):
            return ('midnight' if hour == 0 else 'noon') + stop
        spoken = '' if not minute else (' oh ' if minute < 10 else ' ') + words(minute)
        part = 'morning' if hour < 12 else ('afternoon' if hour < 18 else 'evening')
        return words(hour % 12 or 12) + spoken + ' in the ' + part + stop

    text = CLOCK.sub(clock, text)
    text = MONEY.sub(lambda m: financial(m, currency=True), text)

    def percent(match):
        n = Decimal(match['n'].replace(',', ''))
        if match['sign'] in ('-', '−') and 0 < n < 1:
            if DIRECTION.search(text[max(0, match.start() - 48):match.start()]):
                qualifier, value = quantity(n)
                return qualifier + value + ' percent'
            digits = format(n.normalize(), 'f').partition('.')[2]
            return 'negative zero point ' + ' '.join(words(digit) for digit in digits) + ' percent'
        return financial(match)

    text = PERCENT.sub(percent, text)
    return '\n'.join(re.sub(r'\s+', ' ', line).strip() for line in text.splitlines() if line.strip())


def scripts(row):
    title = normalize(row['title'], ticker=row.get('ticker') or '')
    if not title.endswith(('.', '?', '!')):
        title += '.'
    body = row['body']
    if isinstance(body, list):
        body = '\n'.join(body)
    values = {key: normalize(text) for key, text in (('summary', row['summary']), ('full', body))}
    if title == '.' or not all(values.values()):
        raise ValueError('title, summary and full body must contain spoken text')
    return {key: title + '\n' + text for key, text in values.items()}
