"""
quellensteuer.py — anrechenbare ausländische Steuer (Anlage KAP Zeile 41).
Grundlage: CashTransactions der Flex Query. Die Grenze gilt je einzelnem Kapitalertrag
(§ 32d Abs. 5 EStG; BFH VIII R 22/18). Dividende, Steuer und Erstattung gehören über
die actionID zusammen; das Steuerjahr richtet sich nach der Dividende. Erstattungen
aus dem Folgejahr wirken, sobald dessen Datei geladen ist.
Gegenstück im Browser: berechneAnrechenbareQst() in modules/ko-flex.js.
"""
import re
from config import DBA_SAETZE, OHNE_DBA

DIV = ('Dividends', 'Payment In Lieu Of Dividends')


def vereinige(listen):
    """Buchungen mehrerer Dateien zusammenführen. Überlappen sich Dateien, zählt jede
    Buchung einmal; zwei gleiche Buchungen in EINER Datei bleiben zwei Buchungen.
    Gleiche Regel wie vereinigeQstBuchungen() in modules/ko-flex.js."""
    out = {}
    for liste in listen:
        je = {}
        for b in liste:
            je.setdefault((b['datum'], b['gebucht'].replace('-', '')[:8], b['symbol'], b['aktion'], b['steuer'], b['text'], f"{b['eur']:.4f}"), []).append(b)
        for k, v in je.items():
            if len(v) > len(out.get(k, [])): out[k] = v
    return [b for v in out.values() for b in v]


def lies_buchungen(roots):
    listen = []
    for r in roots:
        liste = []; listen.append(liste)
        for e in r.iter('CashTransaction'):
            typ = e.get('type', '')
            if typ not in DIV + ('Withholding Tax',) or e.get('levelOfDetail', 'SUMMARY') != 'SUMMARY' or not e.get('symbol'):
                continue
            liste.append(dict(
                datum=(e.get('settleDate') or e.get('dateTime') or e.get('reportDate') or '').replace('-', '')[:8],
                gebucht=e.get('reportDate', ''), symbol=e.get('symbol'), aktion=e.get('actionID', ''),
                land=e.get('issuerCountryCode') or ''.join(re.findall(r'- ([A-Z]{2}) TAX\b', e.get('description', ''))[:1]),
                steuer=typ == 'Withholding Tax', text=e.get('description', ''),
                eur=float(e.get('amount') or 0) * float(e.get('fxRateToBase') or 1)))
    return vereinige(listen)


def anrechenbar(buchungen, jahr):
    """→ (Betrag, Liste ungeklärter Buchungen, die NICHT angesetzt wurden, Betrag je Symbol)"""
    ev = {}; laender = {}
    for b in buchungen:
        if b['land']: laender[b['symbol']] = b['land']
        e = ev.setdefault(b['aktion'] or b['symbol'] + b['datum'], dict(symbol=b['symbol'], div=0.0, qst=0.0, jahr='', steuerjahr=b['datum'][:4], land=''))
        if b['land']: e['land'] = b['land']
        if b['steuer']: e['qst'] -= b['eur']
        else: e['div'] += b['eur']; e['jahr'] = e['jahr'] or b['datum'][:4]
    je = {}; offen = []
    for e in ev.values():
        if (e['jahr'] or e['steuerjahr']) != str(jahr) or abs(e['qst']) < .005: continue
        land = e['land'] or laender.get(e['symbol'], '')
        satz = DBA_SAETZE.get(land, OHNE_DBA.get(land))
        if not e['jahr']: offen.append(f"{e['symbol']}: Steuer {e['qst']:.2f} EUR ohne zugehörige Dividende")
        elif satz is None: offen.append(f"{e['symbol']}: kein Anrechnungssatz für Land „{land or 'unbekannt'}“")
        else: je[e['symbol']] = je.get(e['symbol'], 0.0) + max(0.0, min(e['qst'], e['div'] * satz))
    return sum(je.values()), offen, je
