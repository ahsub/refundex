#!/usr/bin/env python3
"""
neuberechnung.py — Anlage KAP aus Flex-Query-XML, mit Eingangsprüfung.
Aufruf: python neuberechnung.py 2025 2023.xml 2024.xml 2025.xml
Optionen: Cash-Basis aus Trades (SELL = Einnahme, BUY = Ausgabe), Gegenprobe
gegen Statement of Funds. Bei FEHLER sind die Zahlen nicht verwendbar.
"""
import sys, xml.etree.ElementTree as ET
from collections import defaultdict
from config import DBA_SAETZE
from fifo_fx import fx_fifo_from_lines
from kapmassnm import compute_kapmassnm
from aktien_fifo import compute_aktien_fifo
from verlusttoepfe import KapitaleinkunfteInput, berechne_verlusttoepfe

PFLICHT = {'Trade': ['tradeDate','buySell','quantity','netCash','fxRateToBase','assetCategory','symbol','currency','transactionID'],
           'StatementOfFundsLine': ['date','activityCode','amount','currency','fxRateToBase','assetCategory','issuerCountryCode','tradeQuantity','securityID']}
BEKANNT = {'PIL','BUY','SELL','ASSIGN','DIV','FRTAX','CINT','DINT','FOREX','DEP','WITH','CORP','OFEE','EXE','EXP','STAX','ADJ'}  # STAX/ADJ: Gebührensteuer, Umrechnung — nicht steuerbar
num = lambda e, k: float((e.get(k) or '0').replace(',', ''))

def stufe(lines, name):
    """Nur eine Detailstufe verwenden, sonst zählen EUR-Buchungen doppelt."""
    lv = {l.get('levelOfDetail', '') for l in lines}
    return [l for l in lines if l.get('levelOfDetail', '') == name] if name in lv else lines

def berechne(jahr, pfade):
    jahr = str(jahr); fehler = []; hinweise = []; trades = {}; lines = []; konten = set(); jahre = set(); roots = []
    for p in pfade:
        root = ET.parse(p).getroot(); roots.append(root); st = root.findall('.//FlexStatement')
        if not st: fehler.append(f'{p}: keine Flex-Query-XML'); continue
        for s in st:
            konten.add(s.get('accountId')); a, b = s.get('fromDate',''), s.get('toDate','')
            jahre.add(a[:4])
            if a[:4] == jahr:
                x, y = a.replace('-',''), b.replace('-','')
                if x > jahr+'0102' or y < jahr+'1230': fehler.append(f'{jahr} nicht vollständig: {a} bis {b}')
        for tag, felder in PFLICHT.items():
            els = root.findall('.//'+tag)
            if not els:
                (fehler if tag == 'StatementOfFundsLine' or any(s.get('fromDate','')[:4] == jahr for s in st) else hinweise).append(f'{p}: Abschnitt {tag} fehlt')
                continue
            fehlt = [f for f in felder if not any(f in e.attrib for e in els)]
            if fehlt: fehler.append(f'{p}: {tag} ohne Feld {", ".join(fehlt)}')
        for t in root.findall('.//Trade'):
            if t.get('levelOfDetail','EXECUTION') in ('EXECUTION',''):
                trades[t.get('transactionID') or t.get('tradeID') or id(t)] = t
        if root.find('.//CorporateActions') is None: fehler.append(f'{p}: Abschnitt CorporateActions fehlt')
        lines += root.findall('.//StatementOfFundsLine')
    if len(konten) > 1: fehler.append('Mehrere Konten in den Dateien')
    if jahr not in jahre: fehler.append(f'Keine Datei für {jahr}')

    basis = [l for l in stufe(lines, 'BaseCurrency') if l.get('currency') == 'EUR' and l.get('date','').startswith(jahr)]
    fxl = [l for l in stufe(lines, 'Currency') if l.get('currency') != 'EUR']

    # Optionen aus Trades; Position mitführen, um gekaufte Optionen zu erkennen
    ein = aus = 0.0; pos = defaultdict(float); lang = set()
    # Rückkauf einer Position aus dem Vorjahr ist kein Optionskauf (Vorzeichen fehlt im Export)
    vor = [p for r in roots for p in r.findall('.//PriorPeriodPosition')]
    start = min((p.get('date') for p in vor), default='')
    bestand = {p.get('symbol') for p in vor if p.get('date') == start}
    # nach Kapitalmaßnahme umbenannte Kontrakte: Verfall/Zuteilung ohne Zahlung
    
    for t in sorted(trades.values(), key=lambda t: (t.get('tradeDate',''), t.get('dateTime',''), t.get('transactionID',''))):
        if t.get('assetCategory') not in ('OPT','FOP','WAR','FUT','CFD'): continue
        s = t.get('symbol'); q = num(t,'quantity'); q = abs(q) if t.get('buySell','').startswith('BUY') else -abs(q)
        pos[s] += q; eur = num(t,'netCash') * num(t,'fxRateToBase')
        if t.get('tradeDate','').startswith(jahr):
            if pos[s] > 1e-6 and s not in bestand and abs(num(t,'netCash')) > .005: lang.add(s)
            if t.get('assetCategory') in ('FUT','CFD'): fehler.append(f'{s}: Futures/CFD nicht unterstützt')
            if t.get('buySell','').startswith('SELL'): ein += eur
            else: aus += eur
    if lang: fehler.append(f'Gekaufte Optionen, Einzelprüfung nötig: {", ".join(sorted(lang))}')
    sof = sum(num(l,'amount') for l in basis if l.get('assetCategory') == 'OPT' and l.get('activityCode') in ('BUY','SELL'))
    if abs(sof - (ein+aus)) > 5: fehler.append(f'Optionen: Trades netto {ein+aus:.2f}, Statement of Funds {sof:.2f} EUR')

    codes = defaultdict(float); div = defaultdict(lambda: [0.0,0.0,'','']); zins = syep = soll = 0.0
    for l in basis:
        c = l.get('activityCode',''); a = num(l,'amount'); codes[c] += a
        if c in ('DIV','PIL','FRTAX') and l.get('securityID'):
            d = div[l.get('securityID')]; d[1 if c == 'FRTAX' else 0] += -a if c == 'FRTAX' else a
            d[2] = l.get('issuerCountryCode',''); d[3] = l.get('symbol','')
            if l.get('subCategory') in ('ETF','REIT'): hinweise.append(f'{d[3]}: {l.get("subCategory")} — Anlage KAP-INV prüfen')
        elif c == 'FRTAX': hinweise.append(f'Quellensteuer ohne Wertpapier: {a:.2f} EUR (nicht in Zeile 41)')
        elif c == 'CINT':
            if 'SYEP' in l.get('activityDescription','') or 'Securities' in l.get('activityDescription',''): syep += a
            else: zins += a
        elif c == 'DINT': soll += a
    for c, v in codes.items():
        if c not in BEKANNT and abs(v) > .005: fehler.append(f'Buchungsart „{c}“ nicht verarbeitet: {v:.2f} EUR')
    qst = 0.0
    for b, w, land, sym in div.values():
        if w > .005 and land not in DBA_SAETZE: fehler.append(f'{sym}: kein DBA-Satz für {land}')
        qst += max(0, min(w, b * DBA_SAETZE.get(land, 0)))

    fx = fx_fifo_from_lines(fxl, jahr).values()
    km = compute_kapmassnm(pfade, jahr); akt = compute_aktien_fifo(pfade, jahr); fehler += akt.warnungen
    inp = KapitaleinkunfteInput(steuerjahr=int(jahr), stillhalter_praemien=ein, stillhalter_glatt=aus,
        dividenden=sum(d[0] for d in div.values()), zinsen=zins, syep=syep, sollzinsen=soll,
        fx_gewinne=sum(r.gewinn_guthaben for r in fx), fx_verluste=sum(r.verlust_guthaben for r in fx),
        km_sachausch=km.gesamt_sachausch, km_gl=km.gesamt_gewinn+km.gesamt_verlust,
        aktien_gewinne=akt.gewinne, aktien_verluste=akt.verluste, quellensteuer_anr=qst)
    if jahr in jahre and str(int(jahr)+1) not in jahre and any(l.get('subCategory') == 'REIT' for l in basis):
        hinweise.append('US-REIT im Depot: Datei des Folgejahres laden, damit erstattete Quellensteuer Zeile 41 mindert')
    return inp, berechne_verlusttoepfe(inp, sparer_pauschs=2000.0), fehler, sorted(set(hinweise))

if __name__ == '__main__':
    inp, e, fehler, hinweise = berechne(sys.argv[1], sys.argv[2:])
    for k, v in vars(inp).items():
        if v and k != 'steuerjahr': print(f'{k:24}{v:14.2f}')
    print(f'\n{"":10}{"gesamt":>14}{"je Person":>14}')
    for z in ('19','20','22','23','41'):
        v = getattr(e, 'kap_z'+z); print(f'Zeile {z:4}{v:14.2f}{v/2:14.2f}')
    for h in hinweise: print('Hinweis:', h)
    for f in fehler: print('FEHLER:', f)
    sys.exit(bool(fehler))
