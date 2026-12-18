"""Closed bilingual dictionary. No translation API, no generated prose.

Every Hebrew/English string the summary can show is in this file. Section titles and row
labels are keyed; sentences are fixed templates with slots. The app wires the same strings
through I18n.p (Hebrew default, English in i18n-en.js); build_i18n_ids() lists them.
"""
MONTHS_HE = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר']
MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

TITLE = ('תקציר הדוח', 'Report summary')
SOURCE = ('מקור: דוח רשמי ב־{src}', 'Source: official {src} filing')

# section labels: key -> (he, en)
LABELS = {
    'power': ('הספק', 'Power'),
    'contracts': ('חוזים בולטים', 'Notable contracts'),
    'expanded': ('חוזים שהורחבו ברבעון', 'Relationships expanded this quarter'),
    'newcust': ('לקוחות חדשים, בין היתר', 'New customers, among others'),
    'brands': ('מותגים חדשניים (שינוי במטבע מקומי)', 'Innovative brands (local-currency change)'),
    'outlook': ('תחזית {year} שהועלתה', 'Raised {year} outlook'),
    'regions': ('מכירות לפי אזור', 'Sales by region'),
    'products': ('מוצרים וקיבולת', 'Products and capacity'),
    'kpis': ('מדדים עיקריים', 'Key metrics'),
}
# row labels: key -> (he, en, kind) kind 'he' = Hebrew label column, 'ltr' = Latin label column
ROWS = {
    'active': ('פעיל', 'Active', 'he'),
    'contracted': ('חוזי', 'Contracted', 'he'),
    'outside_us': ('מחוץ לארה״ב', 'Outside the US', 'he'),
    'ye_target': ('יעד פעיל לסוף {year}', 'Year-end active target', 'he'),
    'combined': ('יחד', 'Combined', 'he'),
    'nim': ('מרווח ריבית נטו', 'Net interest margin', 'he'),
    'comp_sales': ('מכירות בחנויות זהות', 'Comparable sales', 'he'),
    'combined_ratio': ('יחס משולב', 'Combined ratio', 'he'),
    'occupancy': ('תפוסה', 'Occupancy', 'he'),
    'ffo': ('FFO', 'FFO', 'ltr'),
    'rpo': ('RPO', 'RPO', 'ltr'),
    'arr': ('ARR', 'ARR', 'ltr'),
    'book_to_bill': ('יחס הזמנות למכירות', 'Book-to-bill', 'he'),
    'backlog': ('צבר הזמנות', 'Backlog', 'he'),
    'deliveries': ('מסירות', 'Deliveries', 'he'),
    'launched': ('הושק ברבעון', 'Launched this quarter', 'he'),
    'in_production': ('הופעל בייצור', 'Brought into production', 'he'),
    'reg.us': ('ארה״ב', 'United States', 'he'),
    'reg.eu': ('אירופה', 'Europe', 'he'),
    'reg.intl': ('שווקים בינלאומיים', 'International Markets', 'he'),
    'subscribers': ('מנויים', 'Subscribers', 'he'),
    'gaap_gross_margin': ('שיעור רווח גולמי (GAAP)', 'Gross margin (GAAP)', 'he'),
    'next_quarter_revenue': ('תחזית הכנסות לרבעון הבא (GAAP)', 'Next-quarter revenue guidance (GAAP)', 'he'),
    'next_quarter_gaap_eps': ('תחזית רווח מדולל למניה לרבעון הבא (GAAP)', 'Next-quarter diluted EPS guidance (GAAP)', 'he'),
    'data_center_revenue': ('הכנסות ממרכזי נתונים', 'Data center revenue', 'he'),
    'hbm_revenue': ('הכנסות מ־HBM', 'HBM revenue', 'he'),
    'dram_revenue': ('הכנסות מ־DRAM', 'DRAM revenue', 'he'),
    'nand_revenue': ('הכנסות מ־NAND', 'NAND revenue', 'he'),
    'inventory_days': ('ימי מלאי', 'Days of inventory', 'he'),
    'net_capex': ('השקעות הוניות נטו', 'Net capital expenditures', 'he'),
    'capex': ('השקעות הוניות', 'Capital expenditures', 'he'),
}
# regions: the filing's own names stay Latin; they are never translated
# sentence templates: id -> (he, en); slots in {braces}; Latin/number slots are wrapped in <bdi> by the renderer
SENTENCES = {
    'backlog': ('צבר הכנסות כ־{amount} מיליארד לסוף הרבעון.', 'Revenue backlog of about {amount} billion at quarter end.'),
    'fda_approved': ('ה־FDA אישר את {drug} בארה״ב ב{month} {year}.', 'FDA approved {drug} in the US in {month} {year}.'),
    'power_doubled': ('ההספק הפעיל הוכפל מתחילת השנה.', 'Active power has doubled since the start of the year.'),
    'intl_countries': ('מחוץ לארה״ב נכללות {countries}.', 'Outside the US this includes {countries}.'),
    'order_from': ('הזמנת {name} היא מ{month} {year}.', 'The {name} order dates from {month} {year}.'),
    'commit_until': ('התחייבות {name} היא עד {month} {year}.', 'The {name} commitment runs through {month} {year}.'),
    'nda_accepted': ('ה־FDA קיבל לסקירה את {drug} {ind}. החלטה צפויה ב{quarter} של {year}.', 'FDA accepted {drug} {ind} for review. Decision expected in {quarter} {year}.'),
    'peak_sales': ('יעד השיא של {area} הוא {amount} במכירות.', 'Peak sales target for {area} is {amount}.'),
}
AREAS = {'schizophrenia': ('תיק הטיפול בסכיזופרניה', 'the schizophrenia portfolio')}
# closed indication phrases for nda_accepted (he phrase already carries its preposition)
INDICATIONS = {'tourette': ('לטורט בילדים', 'for Tourette syndrome in children')}
# region names as the filing states them -> id (filing names not listed here keep their Latin name)
REGIONS = {'United States': 'us', 'Europe': 'eu', 'International Markets': 'intl'}
# closed country dictionary for intl_countries; a country not listed drops the whole sentence
COUNTRIES = {'India': ('הודו', 'India'), 'Indonesia': ('אינדונזיה', 'Indonesia'), 'Spain': ('ספרד', 'Spain'),
             'Norway': ('נורווגיה', 'Norway'), 'Sweden': ('שוודיה', 'Sweden'), 'United Kingdom': ('בריטניה', 'United Kingdom'),
             'Canada': ('קנדה', 'Canada'), 'Japan': ('יפן', 'Japan'), 'Germany': ('גרמניה', 'Germany'), 'France': ('צרפת', 'France')}


def join_countries(keys, lang):
    names = [COUNTRIES[k][0 if lang == 'he' else 1] for k in keys]
    if len(names) == 1:
        return names[0]
    return ', '.join(names[:-1]) + (' ו' if lang == 'he' else ' and ') + names[-1]


QUARTERS = {'1': ('רבעון הראשון', 'Q1'), '2': ('רבעון השני', 'Q2'), '3': ('רבעון השלישי', 'Q3'), '4': ('רבעון הרביעי', 'Q4')}

HE_TITLE_SRC = 'SEC'


def label(key, lang, **slots):
    he, en = LABELS[key]
    return (he if lang == 'he' else en).format(**slots)


def row_label(key, lang, **slots):
    he, en, _k = ROWS[key]
    return (he if lang == 'he' else en).format(**slots)


def sentence(sid, lang, **slots):
    he, en = SENTENCES[sid]
    return (he if lang == 'he' else en).format(**slots)


def all_strings():
    """Every fixed (he, en) pair, for the I18n id table."""
    out = [TITLE, SOURCE]
    out += list(LABELS.values())
    out += [(he, en) for he, en, _k in ROWS.values()]
    out += list(SENTENCES.values())
    out += list(AREAS.values())
    out += list(INDICATIONS.values())
    out += list(COUNTRIES.values())
    return out
