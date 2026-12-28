#!/usr/bin/env python3
"""
neuberechnung.py — Anlage KAP aus Flex-Query-XML, mit Eingangsprüfung.
Aufruf: python neuberechnung.py 2025 2023.xml 2024.xml 2025.xml
        --personen 2        Gemeinschaftskonto (Pauschbetrag 2.000 EUR, Anteil je Person)
        --vortrag datei.json festgestellte Verlustvorträge (Format: verlusttoepfe.py)
Optionen: Cash-Basis aus Trades (SELL = Einnahme, BUY = Ausgabe), Gegenprobe
gegen Statement of Funds. Gekaufte Optionen: FIFO, siehe optionen.py.
Verlustvorträge ändern die Formularzeilen nicht, nur die interne Verrechnung.
Bei FEHLER sind die Zahlen nicht verwendbar.
"""
import argparse, json, sys, xml.etree.ElementTree as ET
from collections import defaultdict
from quellensteuer import lies_buchungen, anrechenbar
from fifo_fx import fx_fifo_from_lines
from kapmassnm import compute_kapmassnm
from aktien_fifo import compute_aktien_fifo
from optionen import rechne as rechne_optionen, ordnung, unklare_reihenfolge
from verlusttoepfe import KapitaleinkunfteInput, berechne_verlusttoepfe, lade_verlustvortrag

PFLICHT = {'Trade': ['tradeDate','buySell','quantity','netCash','fxRateToBase','assetCategory','symbol','currency','transactionID'],
           'StatementOfFundsLine': ['date','activityCode','amount','currency','fxRateToBase','assetCategory','issuerCountryCode','tradeQuantity','securityID']}
NICHT_LEER = {'Trade': ['tradeDate','buySell','quantity','netCash','fxRateToBase','assetCategory','symbol','currency','transactionID'],
              'StatementOfFundsLine': ['date','activityCode','amount','currency']}
VERARBEITET = {'BUY','SELL','DIV','PIL','FRTAX','CINT','DINT','FOREX','ASSIGN','CORP'}  # ASSIGN: aktien_fifo, CORP: kapmassnm
NEUTRAL = {'DEP','WITH','STAX','ADJ','OFEE'}   # Ein-/Auszahlung, Gebühren (§ 20 Abs. 9), Umrechnung
OHNE_GELD = {'EXP','EXE'}                      # Verfall/Ausübung: nur ohne Geldbetrag zulässig
num = lambda e, k: float((e.get(k) or '0').replace(',', ''))

def stufe(lines, name):
    """Nur eine Detailstufe verwenden, sonst zählen EUR-Buchungen doppelt."""
    lv = {l.get('levelOfDetail', '') for l in lines}
    return [l for l in lines if l.get('levelOfDetail', '') == name] if name in lv else lines

def berechne(jahr, pfade, personen=1, vortrag=None):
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
            # jeder einzelne Datensatz muss vollständig sein
            for f in NICHT_LEER[tag]:
                n = sum(1 for e in els if e.get('levelOfDetail','EXECUTION') in ('EXECUTION','BaseCurrency','Currency','') and not (e.get(f) or '').strip())
                if n and f not in fehlt: fehler.append(f'{p}: {tag}, Feld {f} fehlt in {n} Datensätzen')
        for t in root.findall('.//Trade'):
            if t.get('levelOfDetail','EXECUTION') in ('EXECUTION',''):
                # transactionID ist Pflicht (NICHT_LEER). Ohne sie wird nichts zusammengefasst.
                n = t.get('transactionID') or id(t)
                if n in trades and trades[n].attrib != t.attrib: fehler.append(f'transactionID {n} steht bei verschiedenen Trades'); n = id(t)
                trades[n] = t
        bar = root.findall('.//CashTransaction')
        if bar and not any(c.get('levelOfDetail', 'SUMMARY') == 'SUMMARY' for c in bar): fehler.append(f'{p}: Cash Transactions ohne Ebene „Summary“, Dividenden und Quellensteuer würden fehlen')
        fremd = {e.get('currency') for e in root.iter('AccountInformation')} | {l.get('currency') for l in root.iter('StatementOfFundsLine') if l.get('levelOfDetail') == 'BaseCurrency'}
        if fremd - {None, '', 'EUR'}: fehler.append(f'{p}: Basiswährung ist nicht EUR')
        if root.find('.//CorporateActions') is None: fehler.append(f'{p}: Abschnitt CorporateActions fehlt')
        lines += root.findall('.//StatementOfFundsLine')
    # Überlappende Exporte würden Dividenden, Zinsen und Währungen doppelt zählen
    zeit = sorted({(s.get('fromDate','').replace('-',''), s.get('toDate','').replace('-',''), i)
                   for i, r in enumerate(roots) for s in r.iter('FlexStatement')})
    for (a1, b1, _), (a2, b2, _) in zip(zeit, zeit[1:]):
        if a2 <= b1: fehler.append(f'Zeiträume überlappen: {a1}–{b1} und {a2}–{b2}. Je Zeitraum nur eine Datei laden')
    if len(konten) > 1: fehler.append('Mehrere Konten in den Dateien')
    if jahr not in jahre: fehler.append(f'Keine Datei für {jahr}')

    basis = [l for l in stufe(lines, 'BaseCurrency') if l.get('currency') == 'EUR' and l.get('date','').startswith(jahr)]
    fxl = [l for l in stufe(lines, 'Currency') if l.get('currency') != 'EUR']

    # Optionen aus Trades. Startposition mit Vorzeichen: Bestand am Vorjahresende
    # (OpenPositions der Vorjahresdatei), sonst aus den Trades der Vorjahre.
    pos = defaultdict(float); vj = str(int(jahr)-1)
    TERMIN = ('OPT','FOP','WAR','FUT','CFD')
    vorjahr = [r for r in roots if any(s.get('fromDate','')[:4] == vj for s in r.iter('FlexStatement'))]
    schluss = [p for r in vorjahr for p in r.iter('OpenPosition')]
    belegt = any(r.find('.//OpenPositions') is not None for r in vorjahr)
    # Schlüssel ist die conid: Sie bleibt gleich, wenn IBKR einen Kontrakt umbenennt
    conid = {e.get('symbol'): e.get('conid') for r in roots for tag in ('Trade','OpenPosition') for e in r.iter(tag) if e.get('conid')}
    key = lambda e: e.get('conid') or conid.get(e.get('symbol')) or e.get('symbol'); name = {}
    for e in schluss + list(trades.values()): name.setdefault(key(e), e.get('symbol'))
    for p in schluss:
        if p.get('assetCategory') in TERMIN and p.get('levelOfDetail','SUMMARY') != 'LOT': pos[key(p)] = num(p,'position')
    geordnet = sorted((t for t in trades.values() if t.get('assetCategory') in TERMIN),
                      key=lambda t: ordnung(t.get('tradeDate','').replace('-',''), t.get('dateTime',''), t.get('transactionID','')))
    menge = lambda t: abs(num(t,'quantity')) * (1 if t.get('buySell','').startswith('BUY') else -1)
    start_pos = dict(pos) if belegt else None
    if not belegt:
        for t in geordnet:
            if t.get('tradeDate','')[:4] < jahr: pos[key(t)] += menge(t)
    # PriorPeriodPosition (erster Tag im Steuerjahr) nennt Kontrakte mit Altbestand, aber ohne
    # Richtung. Kennt der Anfangsbestand einen davon nicht, ist er unklar, auch wenn die
    # Vorjahresdatei einen (leeren) Abschnitt OpenPositions enthält.
    imjahr = [r for r in roots if any(s.get('fromDate','')[:4] == jahr for s in r.iter('FlexStatement'))]
    vor = [p for r in imjahr for p in r.iter('PriorPeriodPosition')]
    tag = lambda d: (d or '').replace('-','')[:8]
    start = min((tag(p.get('date')) for p in vor), default='')
    neu = {key(t) for t in geordnet if jahr <= tag(t.get('tradeDate')) <= start}   # am selben Tag eröffnet
    unklar = {key(p) for p in vor if tag(p.get('date')) == start and abs(pos[key(p)]) < 1e-6} - neu
    anfang = {k for k, q in pos.items() if abs(q) > 1e-6}
    for t in geordnet:
        if not t.get('tradeDate','').startswith(jahr): continue
        s = t.get('symbol'); k = key(t); q = menge(t); pos[k] += q
        if t.get('assetCategory') in ('FUT','CFD'): fehler.append(f'{s}: Futures/CFD nicht unterstützt')
        if k in unklar: fehler.append(f'{s}: Bestand aus dem Vorjahr, Kauf oder Verkauf unklar. Datei {vj} mit Abschnitt OpenPositions laden')
    # Gegenprobe: errechneter Bestand am Jahresende = OpenPositions des Steuerjahres
    # Pflicht: Anfangsbestand + Trades = Endbestand. Ein falscher Anfangsbestand fällt so immer auf.
    aktuell = [r for r in imjahr if r.find('.//OpenPositions') is not None]
    gehandelt = {key(t) for t in geordnet if t.get('tradeDate','').startswith(jahr)}
    if aktuell:
        ende = defaultdict(float)
        for r in aktuell:
            for p in r.iter('OpenPosition'):
                if p.get('levelOfDetail','SUMMARY') == 'LOT': continue
                ende[key(p)] = num(p,'position')
                if p.get('assetCategory') in ('OPT','FOP'): anfang.add(key(p)); name.setdefault(key(p), p.get('symbol'))   # auch ohne Trade in der Datei
        for s in sorted(gehandelt | anfang):
            if abs(pos[s] - ende[s]) > 1e-6: fehler.append(f'{name[s]}: Bestand am Jahresende errechnet {pos[s]:g}, laut Broker {ende[s]:g}. Anfangsbestand oder Trades unvollständig')
    elif gehandelt or anfang:
        fehler.append(f'Optionsbestand nicht belegbar: Abschnitt OpenPositions fehlt in der Datei für {jahr}')
    tlist = [dict(zeit=t.get('dateTime',''), tid=t.get('transactionID',''), k=key(t), name=t.get('symbol'), datum=tag(t.get('tradeDate')), q=menge(t),
                                eur=num(t,'netCash') * num(t,'fxRateToBase'), notiz=t.get('notes','')) for t in geordnet]
    opt = rechne_optionen(tlist, jahr, start_pos)
    for n in unklare_reihenfolge(tlist, jahr): fehler.append(f'{n}: mehrere Trades am selben Tag, Reihenfolge nicht feststellbar. Einzelprüfung nötig')
    ein, aus = opt['praemien'], opt['glattstellung']; fehler += opt['fehler']
    for x in opt['einzeln']: hinweise.append(f'Gekaufte Option {x["name"]}, {x["art"]} {x["datum"]}: Erlös {x["erloes"]:.2f}, Kaufpreis {x["kosten"]:.2f}, Ergebnis {x["ergebnis"]:.2f} EUR')
    # Zahlungen je geladenem Jahr: Trades gegen Statement of Funds, stimmt bei vollständigen
    # Dateien auf den Cent. Vorjahre zählen mit, weil sie die Kaufpreise liefern.
    alle = [l for l in stufe(lines, 'BaseCurrency') if l.get('currency') == 'EUR' and l.get('assetCategory') == 'OPT' and l.get('activityCode') in ('BUY','SELL')]
    for y in sorted(y for y in jahre if y <= jahr):
        bar = sum(num(t,'netCash') * num(t,'fxRateToBase') for t in geordnet if t.get('tradeDate','').startswith(y) and t.get('assetCategory') == 'OPT')
        sof = sum(num(l,'amount') for l in alle if l.get('date','').startswith(y))
        if abs(sof - bar) > .05: fehler.append(f'Optionen {y}: Trades netto {bar:.2f}, Statement of Funds {sof:.2f} EUR')

    codes = defaultdict(float); div = defaultdict(lambda: [0.0,0.0,'','']); zins = syep = soll = 0.0
    for l in basis:
        c = l.get('activityCode',''); a = num(l,'amount'); codes[c] += a
        if c in ('DIV','PIL','FRTAX') and l.get('securityID'):
            d = div[l.get('securityID')]; d[3] = l.get('symbol','')
            if c != 'FRTAX': d[0] += a
            if l.get('subCategory') in ('ETF','REIT'): hinweise.append(f'{d[3]}: {l.get("subCategory")} — Anlage KAP-INV prüfen')
        elif c == 'FRTAX': hinweise.append(f'Quellensteuer ohne Wertpapier: {a:.2f} EUR (nicht in Zeile 41)')
        elif c == 'CINT':
            if 'SYEP' in l.get('activityDescription','') or 'Securities' in l.get('activityDescription',''): syep += a
            else: zins += a
        elif c == 'DINT': soll += a
    for l in basis:
        if l.get('activityCode') in ('DIV','PIL','FRTAX') and l.get('symbol') and not l.get('securityID'):
            fehler.append(f'{l.get("symbol")}: {l.get("activityCode")} ohne ISIN')
        if l.get('activityCode') == 'ASSIGN' and l.get('assetCategory') != 'STK' and abs(num(l,'amount')) > .005:
            fehler.append(f'{l.get("symbol")}: Barausgleich bei Zuteilung nicht unterstützt')
    for c, v in codes.items():
        if abs(v) < .005 or c in VERARBEITET or c in NEUTRAL: continue
        fehler.append(f'Buchungsart „{c}“ ' + ('mit Geldbetrag' if c in OHNE_GELD else 'nicht verarbeitet') + f': {v:.2f} EUR')
    buchungen = lies_buchungen(roots)
    if any(l.get('activityCode') == 'FRTAX' and l.get('symbol') for l in basis) and not buchungen:
        fehler.append('Abschnitt CashTransactions fehlt, Quellensteuer nicht berechenbar')
    qst, offen, _ = anrechenbar(buchungen, jahr)
    fehler += ['Quellensteuer ' + o for o in offen]

    fx = fx_fifo_from_lines(fxl, jahr).values()
    km = compute_kapmassnm(pfade, jahr); akt = compute_aktien_fifo(pfade, jahr); fehler += akt.warnungen
    # Verkaufte Aktien: alle Käufe müssen in den Dateien stehen (Summe der Trades = Endbestand)
    stk = [t for t in trades.values() if t.get('assetCategory') == 'STK' and t.get('tradeDate','')[:4] <= jahr]
    stk_ende = {key(p): num(p,'position') for r in aktuell for p in r.iter('OpenPosition') if p.get('assetCategory') == 'STK' and p.get('levelOfDetail','SUMMARY') != 'LOT'}
    for k in sorted({key(t) for t in stk if t.get('tradeDate','').startswith(jahr) and menge(t) < 0}):
        ist = sum(menge(t) for t in stk if key(t) == k)
        if not aktuell: fehler.append(f'{name[k]}: Aktienverkauf, Endbestand nicht belegbar (Abschnitt OpenPositions fehlt)')
        elif abs(ist - stk_ende.get(k, 0)) > 1e-4: fehler.append(f'{name[k]}: Aktienverkauf, Käufe unvollständig oder Kapitalmaßnahme. Bestand laut Dateien {ist:g}, laut Broker {stk_ende.get(k, 0):g}')
    bekannt = {e.symbol for e in km.ergebnisse}
    for l in basis:
        if l.get('activityCode') == 'CORP' and abs(num(l,'amount')) > .005 and l.get('symbol') not in bekannt:
            fehler.append(f'Kapitalmaßnahme {l.get("symbol")} mit {num(l,"amount"):.2f} EUR nicht ausgewertet')
    inp = KapitaleinkunfteInput(steuerjahr=int(jahr), stillhalter_praemien=ein, stillhalter_glatt=aus,
        termin_gewinne=opt['gewinn'], termin_verluste=opt['verlust'],
        dividenden=sum(d[0] for d in div.values()), zinsen=zins, syep=syep, sollzinsen=soll,
        fx_gewinne=sum(r.gewinn_guthaben for r in fx), fx_verluste=sum(r.verlust_guthaben for r in fx),
        km_sachausch=km.gesamt_sachausch, km_gl=km.gesamt_gewinn+km.gesamt_verlust,
        aktien_gewinne=akt.gewinne, aktien_verluste=akt.verluste, quellensteuer_anr=qst)
    if vortrag is None: hinweise.append('Ohne Verlustvortrag gerechnet; die Formularzeilen ändert das nicht')
    if jahr in jahre and str(int(jahr)+1) not in jahre and any(l.get('subCategory') == 'REIT' for l in basis):
        hinweise.append('US-REIT im Depot: Datei des Folgejahres laden, damit erstattete Quellensteuer Zeile 41 mindert')
    return inp, berechne_verlusttoepfe(inp, vortrag, sparer_pauschs=1000.0 * personen), list(dict.fromkeys(fehler)), sorted(set(hinweise))

if __name__ == '__main__':
    ap = argparse.ArgumentParser(); ap.add_argument('jahr'); ap.add_argument('dateien', nargs='+')
    ap.add_argument('--personen', type=int, default=1); ap.add_argument('--vortrag')
    a = ap.parse_args()
    if a.vortrag:   # fehlender Vortrag darf nicht still als 0 gelten
        if str(int(a.jahr)-1) not in json.load(open(a.vortrag)): sys.exit(f'{a.vortrag}: kein Eintrag für {int(a.jahr)-1}')
    inp, e, fehler, hinweise = berechne(a.jahr, a.dateien, a.personen, lade_verlustvortrag(a.vortrag, int(a.jahr)) if a.vortrag else None)
    for k, v in vars(inp).items():
        if v and k != 'steuerjahr': print(f'{k:24}{v:14.2f}')
    print(f'\n{"":10}{"gesamt":>14}{"je Person":>14}')
    for z in ('19','20','22','23','41'):
        v = getattr(e, 'kap_z'+z); print(f'Zeile {z:4}{v:14.2f}{v/a.personen:14.2f}')
    for h in hinweise: print('Hinweis:', h)
    for f in fehler: print('FEHLER:', f)
    sys.exit(bool(fehler))
