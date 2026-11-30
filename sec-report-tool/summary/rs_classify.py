"""Template classification. Order: (1) strong exhibit keywords, (2) SIC, (3) profile
description keywords, (4) generic. A bad profile never overrides a clear SIC or exhibit signal."""
import re

TEMPLATES = ('cloud_data_center', 'pharma_biotech', 'banks', 'insurance', 'retail', 'semis', 'software_saas',
             'energy', 'reit', 'industrials', 'autos', 'telecom', 'consumer', 'generic')

_MW = r'(?:\bGWs?\b|\bMWs?\b|megawatts?|gigawatts?)'
_CUE = r'(?:active power|contracted power|\bGPUs?\b|AI cloud|AI infrastructure platform|colocation)'
# MW/GW within 200 characters of a cloud-operator cue; a bare "data center" is not enough
_CLOUD = re.compile(r'%s.{0,200}?%s|%s.{0,200}?%s' % (_MW, _CUE, _CUE, _MW), re.I | re.S)
_CLOUD_PROFILE = re.compile(r'\b(ai cloud|gpu cloud|colocation|ai hyperscaler)\b', re.I)

_SIC = [
    (lambda s: s in (2834, 2835, 2836) or s == 8731, 'pharma_biotech'),
    (lambda s: 6000 <= s < 6100 or s == 6712 or s in (6199,), 'banks'),
    (lambda s: 6310 <= s <= 6411, 'insurance'),
    (lambda s: s == 6798, 'reit'),
    (lambda s: s == 3674, 'semis'),
    (lambda s: s in (7372, 7371, 7373, 7374), 'software_saas'),
    (lambda s: 1300 <= s < 1400 or 2900 <= s < 3000, 'energy'),
    (lambda s: 5200 <= s < 6000, 'retail'),
    (lambda s: s in (3711, 3713, 3714, 3716), 'autos'),
    (lambda s: 4810 <= s <= 4899, 'telecom'),
    (lambda s: s in (3510, 3523, 3530, 3560, 3585, 3590, 3720, 3721, 3724, 3728, 3812), 'industrials'),
    (lambda s: 2000 <= s < 2200, 'consumer'),
]

_PROFILE = [
    ('pharma_biotech', r'\b(clinical|pharmaceutical|biotech|therapeutic|drug)'),
    ('banks', r'\b(bank holding|commercial bank|deposits|loans)\b'),
    ('insurance', r'\b(insurance|underwrit|reinsurance)\b'),
    ('reit', r'\b(real estate investment trust|REIT)\b'),
    ('semis', r'\b(semiconductor|wafer|foundry)\b'),
    ('software_saas', r'\b(software|SaaS|subscription platform)\b'),
    ('retail', r'\b(retailer|stores|e-commerce)\b'),
    ('energy', r'\b(oil and gas|exploration and production|refining)\b'),
    ('autos', r'\b(vehicles|automotive)\b'),
    ('telecom', r'\b(wireless|broadband|telecommunications)\b'),
]


def _no_override(sic):
    """Utilities (4900-4999) and equipment makers (3500-3699) never take the cloud-operator override."""
    return sic is not None and (4900 <= sic <= 4999 or 3500 <= sic <= 3699)


def classify(sic=None, exhibit_text='', profile_text=''):
    """Return (template, reason)."""
    try:
        s = int(sic) if sic not in (None, '') else None
    except (TypeError, ValueError):
        s = None
    if exhibit_text and not _no_override(s) and _CLOUD.search(exhibit_text):
        return 'cloud_data_center', 'exhibit'
    if s is not None:
        for pred, tpl in _SIC:
            if pred(s):
                return tpl, 'sic'
    if profile_text:
        if _CLOUD_PROFILE.search(profile_text):
            return 'cloud_data_center', 'profile'
        for tpl, rx in _PROFILE:
            if re.search(rx, profile_text, re.I):
                return tpl, 'profile'
    return 'generic', 'fallback'
