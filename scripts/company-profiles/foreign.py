"""Bounded 20-F in-document cross-references for verified annual-report layouts."""
import re

CROSS_REFERENCE_EXTRACTOR_VERSION = 1


def _item_four_map(blocks):
    """Read only an actual table mapping Item 4.B to printed pages."""
    text = [b[0] for b in blocks]
    results = []
    for i, label in enumerate(text):
        if blocks[i][3] < .8:
            continue
        together = ' '.join(text[i:i+2])
        if re.fullmatch(r'Item\s*4[.]?\s*Information on the Company', label, re.I) or re.fullmatch(r'Item\s*4[.]?\s*Information on the Company', together, re.I):
            end = min(i+28, len(text))
        elif re.fullmatch(r'4[.]?\s*Information on the Company', label, re.I):
            end = min(i+34, len(text))
        else:
            continue
        for j in range(i+1, end):
            if blocks[j][3] < .8:
                break
            if re.fullmatch(r'C[.]?(?:\s+Organi[sz]ational Structure)?', text[j], re.I):
                break
            if text[j:j+2] == ['B.', 'Business overview'] and j+2 < end and blocks[j+2][3] > .8:
                pages = text[j+2]
                if re.fullmatch(r'\d{1,3}-\d{1,3}(?:,\s*\d{1,3}-\d{1,3})*', pages):
                    results.append(('overview', pages))
            elif text[j:j+2] == ['B. Business review', 'Strategic Report'] and j+2 < end and blocks[j+2][3] > .8:
                if re.fullmatch(r'\d{1,3}-\d{1,3}', text[j+2]):
                    results.append(('strategic', text[j+2]))
    return results[0] if len(results) == 1 else None


def _in_range(page, pages):
    return any(1 <= int(lo) <= page <= int(hi) <= 999 for lo, hi in re.findall(r'(\d+)-(\d+)', pages))


def cross_referenced_opening(blocks, is_body):
    """Fail closed unless one mapped heading, page and complete opening corroborate each other."""
    ref = _item_four_map(blocks)
    if ref is None:
        return None
    scheme, pages = ref
    text = [b[0] for b in blocks]
    candidates = []
    for i, label in enumerate(text[:-2]):
        if blocks[i][1] or blocks[i][3] or blocks[i+1][1] or blocks[i+1][3] or not is_body(blocks[i+1]):
            continue
        if not text[i+1].endswith('.'):
            continue
        if scheme == 'overview' and (m := re.fullmatch(r'This is ([A-Za-z][A-Za-z0-9 &.-]{1,55})', label)):
            brand = m[1]
            if not text[i+1].startswith(brand+' is ') or not i or not text[i-1].startswith('Strategic Report | '):
                continue
            toc = {int(text[j+1]) for j in range(i) if text[j] == label and blocks[j][3]>.8 and text[j+1].isdigit()}
            if len(toc) != 1:
                continue
            page = next(iter(toc))
            after = next((j for j in range(i+2, min(i+100, len(text)-2)) if text[j].isdigit() and text[j+1]==brand and re.fullmatch(r'Form 20-F 20\d\d',text[j+2])), None)
            if after is not None and int(text[after])==page and _in_range(page, pages):
                candidates.append((i,i+1))
        elif scheme == 'strategic' and label == 'Who we are' and text[i+2] == 'Our strategy':
            if i<9 or text[i-7:i] != ['Strategic report','ESG review','Financial review','Risk review','Governance Report of the Directors','Financial statements','Additional information']:
                continue
            footer = re.fullmatch(r'([A-Za-z0-9 &.-]{2,80}) Annual Report on Form 20-F', text[i-9])
            if not footer or not text[i-8].isdigit() or not _in_range(int(text[i-8]), pages):
                continue
            issuer = footer[1].split()[0]
            if re.match(r'Founded in \d{4}, '+re.escape(issuer)+r' is\b',text[i+1]):
                candidates.append((i,i+1))
    return candidates[0] if len(candidates)==1 else None
