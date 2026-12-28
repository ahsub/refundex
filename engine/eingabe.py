"""
eingabe.py — Einziger Weg der Engine, eine Flex-Query-XML zu öffnen.

Datumsangaben werden vereinheitlicht (yyyy-MM-dd;HH:mm:ss, gleiche Regeln wie leseFlexXML in modules/ko-flex.js).
Was nur die App richtig lesen kann, lehnt die Engine ab, statt damit falsch zu rechnen:
Tagesauszüge, Cash Transactions ohne „Summary“, Kurs 1 bei Fremdwährung, fremde oder unbekannte Basiswährung.
"""
import re
import sys
import xml.etree.ElementTree as ET
from datetime import datetime

DATUM = ('fromDate', 'toDate', 'tradeDate', 'dateTime', 'reportDate', 'settleDate', 'date', 'expiry')
MIT_DATUM = {'FlexStatement', 'Trade', 'OptionEAE', 'CashTransaction', 'CorporateAction', 'StatementOfFundsLine', 'OpenPosition', 'PriorPeriodPosition', 'ConversionRate'}
MUSTER = re.compile(r'([0-9]{4})(-?)([0-9]{2})\2([0-9]{2})(?:[;, T]?([0-9]{2})(:?)([0-9]{2})\6([0-9]{2}))?')


class EingabeFehler(ValueError):
    pass


def datum(v):
    """Einheitliche Schreibweise oder None, wenn das Format oder das Kalenderdatum nicht stimmt."""
    t = MUSTER.fullmatch(v)
    if not t or v < '1000': return None
    j, _, m, d, h, _, mi, s = t.groups()
    try: datetime(int(j), int(m), int(d), int(h or 0), int(mi or 0), int(s or 0))
    except ValueError: return None
    return f'{j}-{m}-{d}' + (f';{h}:{mi}:{s}' if h else '')


def _zahl(e, k):
    try: return float((e.get(k) or '0').replace(',', ''))
    except ValueError: return 0.0


_gemeldet = set()   # je Datei nur einmal auf der Konsole


def lies(pfad, hinweise=None):
    """XML-Wurzel mit einheitlichen Datumsangaben. EingabeFehler bei nicht unterstützten Dateien.
    Unsicherheiten landen in der Liste hinweise. Ohne Liste stehen sie auf der Konsole (stderr)."""
    root = ET.parse(pfad).getroot()
    def ab(text): raise EingabeFehler(f'{pfad}: {text}')
    for e in root.iter():
        if e.tag not in MIT_DATUM: continue
        for k in DATUM:
            v = (e.get(k) or '').strip()
            if any(c.isdigit() for c in v):
                neu = datum(v)
                if neu is None: ab(f'Datumsformat nicht erkannt ({e.tag}, {k}: „{v}“)')
                e.set(k, neu)
    if len(root.findall('.//FlexStatement')) > 1:
        ab('Die Datei enthält mehrere Auszüge (Tagesauszüge oder mehrere Konten). „Breakout by Day“ ausschalten und neu abrufen')
    bar = root.findall('.//CashTransaction')
    if bar and not any(c.get('levelOfDetail', 'SUMMARY') == 'SUMMARY' for c in bar):
        ab('Cash Transactions ohne Ebene „Summary“, Dividenden und Quellensteuer würden fehlen')
    lines = root.findall('.//StatementOfFundsLine')
    basis = {e.get('currency') for e in root.iter('AccountInformation')} | {l.get('currency') for l in lines if l.get('levelOfDetail') == 'BaseCurrency'}
    if basis - {None, '', 'EUR'}: ab('Basiswährung ist nicht EUR')
    geld = [e for t in ('Trade', 'CashTransaction', 'CorporateAction', 'StatementOfFundsLine') for e in root.iter(t) if e.get('currency') and any(_zahl(e, k) for k in ('amount', 'netCash', 'proceeds'))]
    if any(e.get('currency') == 'EUR' and _zahl(e, 'fxRateToBase') not in (0.0, 1.0) for e in geld): ab('Basiswährung ist nicht EUR (Kurs für EUR ungleich 1)')
    kurse = {(k.get('fromCurrency'), k.get('reportDate')): _zahl(k, 'rate') for k in root.iter('ConversionRate') if k.get('toCurrency') == 'EUR'}
    for e in geld:
        if e.get('currency') != 'EUR' and _zahl(e, 'fxRateToBase') == 1:
            d = (e.get('tradeDate') or e.get('reportDate') or e.get('date') or e.get('dateTime') or '')[:10]
            if kurse.get((e.get('currency'), d)) != 1: ab(f'Umrechnungskurs 1 bei {e.get("currency")} am {d} ({e.tag})')
    unsicher = []
    if not basis - {None, ''}:
        unsicher.append('Die Basiswährung des Kontos ist aus der Datei nicht erkennbar. Die Werte stimmen nur bei Basiswährung EUR')
    if any(not c.get('levelOfDetail') for c in bar):
        unsicher.append('Cash Transactions ohne Feld „Level of Detail“. Dividenden, Zinsen und Quellensteuer können doppelt gezählt sein')
    for u in unsicher:
        if hinweise is not None: hinweise.append(f'{pfad}: {u}')
        elif (pfad, u) not in _gemeldet: print(f'Hinweis: {pfad}: {u}', file=sys.stderr)
        _gemeldet.add((pfad, u))
    return root
