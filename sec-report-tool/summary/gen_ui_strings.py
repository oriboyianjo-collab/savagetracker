#!/usr/bin/env python3
"""Emit the I18n-wired string tables for index.html and the English entries for i18n-en.js
from dictionary.py (the single source). Used to build, and by tests to verify, the UI block."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rs_dictionary as D  # noqa: E402

FIRST_ID = 1539


def entries():
    """Ordered list of (key, he, en); ids assigned sequentially from ui-1539."""
    out = [('title',) + D.TITLE, ('source',) + D.SOURCE]
    out += [('lab.' + k, he, en) for k, (he, en) in D.LABELS.items()]
    out += [('row.' + k, he, en) for k, (he, en, _kind) in D.ROWS.items()]
    out += [('sent.' + k, he, en) for k, (he, en) in D.SENTENCES.items()]
    out += [('area.' + k, he, en) for k, (he, en) in D.AREAS.items()]
    out += [('ind.' + k, he, en) for k, (he, en) in D.INDICATIONS.items()]
    out += [('cty.' + k, he, en) for k, (he, en) in D.COUNTRIES.items()]
    out += [('qtr.' + k, he, en) for k, (he, en) in D.QUARTERS.items()]
    out += [('mon.%d' % (i + 1), D.MONTHS_HE[i], D.MONTHS_EN[i]) for i in range(12)]
    return out


def ids():
    return {k: ('ui-%04d' % (FIRST_ID + i), he, en) for i, (k, he, en) in enumerate(entries())}


def js_block():
    t = ids()
    lines = ['const RS_STR = {']
    for k, (i, he, en) in t.items():
        lines.append('  %s: () => I18n.p(%s, %s),' % (json.dumps(k), json.dumps(i), json.dumps(he, ensure_ascii=False)))
    lines.append('};')
    kinds = {k: kind for k, (_h, _e, kind) in D.ROWS.items()}
    lines.append('const RS_ROWKIND = %s;' % json.dumps(kinds))
    return '\n'.join(lines)


def en_patch():
    return {i: en for k, (i, he, en) in ids().items()}


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == 'en':
        print(json.dumps(en_patch(), ensure_ascii=False))
    else:
        print(js_block())
