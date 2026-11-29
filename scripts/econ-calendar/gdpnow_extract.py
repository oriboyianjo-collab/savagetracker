#!/usr/bin/env python3
"""Extract the latest Atlanta Fed GDPNow nowcast from GDPTrackingModelDataAndForecasts.xlsx.

Standard library only (zipfile + xml.etree). Reads the sheet "CurrentQtrEvolution":
column A = Date (Excel serial), B = "Major Releases", C = "GDP*".
The first data row's B text looks like "Initial GDPNow 26:Q4 forecast" and gives the quarter.
The latest nowcast is the last row with a numeric C.

Prints {"quarter":"2026Q4","asof":"2026-11-25","value":2.9019} and exits 0.
Exits non-zero on any parse problem.
"""

import datetime
import json
import re
import sys
import xml.etree.ElementTree as ET
import zipfile

MAIN = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
REL = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
EXCEL_EPOCH = datetime.date(1899, 12, 30)  # Excel's 1900 date system, including its leap-year bug


def fail(msg):
    sys.stderr.write('gdpnow_extract: %s\n' % msg)
    sys.exit(1)


def cell_text(cell, shared):
    t = cell.get('t')
    v = cell.find(MAIN + 'v')
    if t == 's':
        if v is None or v.text is None:
            return None
        i = int(v.text)
        return shared[i] if 0 <= i < len(shared) else None
    if t == 'inlineStr':
        return ''.join(x.text or '' for x in cell.iter(MAIN + 't')) or None
    return v.text if v is not None else None


def main(path):
    try:
        z = zipfile.ZipFile(path)
    except Exception as e:
        fail('not an xlsx: %s' % e)

    try:
        wb = ET.fromstring(z.read('xl/workbook.xml'))
        rid = None
        for s in wb.iter(MAIN + 'sheet'):
            if s.get('name') == 'CurrentQtrEvolution':
                rid = s.get(REL + 'id')
        if not rid:
            fail('sheet CurrentQtrEvolution not found')

        rels = ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))
        target = None
        for r in rels:
            if r.get('Id') == rid:
                target = r.get('Target')
        if not target:
            fail('relationship for CurrentQtrEvolution not found')
        sheet_path = 'xl/' + target.lstrip('/')

        shared = []
        if 'xl/sharedStrings.xml' in z.namelist():
            root = ET.fromstring(z.read('xl/sharedStrings.xml'))
            for si in root.iter(MAIN + 'si'):
                shared.append(''.join(t.text or '' for t in si.iter(MAIN + 't')))

        sheet = ET.fromstring(z.read(sheet_path))
    except KeyError as e:
        fail('missing part %s' % e)
    except ET.ParseError as e:
        fail('bad xml: %s' % e)

    rows = []
    for r in sheet.iter(MAIN + 'row'):
        cells = {}
        for c in r.iter(MAIN + 'c'):
            ref = c.get('r') or ''
            m = re.match(r'[A-Z]+', ref)
            if m:
                cells[m.group(0)] = cell_text(c, shared)
        rows.append(cells)

    quarter = None
    for cells in rows:
        b = cells.get('B')
        if not b:
            continue
        m = re.search(r'(\d{2}):Q([1-4])', b)
        if m:
            quarter = '20%sQ%s' % (m.group(1), m.group(2))
            break
    if not quarter:
        fail('quarter not found in column B')

    last = None
    for cells in rows:
        a, c = cells.get('A'), cells.get('C')
        if a is None or c is None:
            continue
        try:
            serial = float(a)
            value = float(c)
        except ValueError:
            continue
        last = (serial, value)
    if not last:
        fail('no numeric GDP value in column C')

    asof = (EXCEL_EPOCH + datetime.timedelta(days=last[0])).isoformat()
    print(json.dumps({'quarter': quarter, 'asof': asof, 'value': last[1]}))


if __name__ == '__main__':
    if len(sys.argv) != 2:
        fail('usage: gdpnow_extract.py FILE.xlsx')
    main(sys.argv[1])
