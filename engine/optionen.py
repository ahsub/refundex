"""
optionen.py — Optionen eines Steuerjahres: Stillhaltergeschäfte und gekaufte Optionen.

Verkaufte Optionen (Stillhalter): Prämie bei Zufluss, Glattstellung bei Zahlung
(§ 20 Abs. 1 Nr. 11 EStG). Gekaufte Optionen (§ 20 Abs. 2 Satz 1 Nr. 3, Abs. 4 EStG):
Erlös abzüglich Kaufpreis nach FIFO, je zum Kurs des Handelstags, im Jahr des Verkaufs.
Verfall einer gekauften Option: Verlust in Höhe des Kaufpreises (BFH 12.01.2016, IX R 49/14).
Ausübung wird nicht gerechnet, sondern gemeldet (Prämie gehört zu Kaufpreis/Erlös der Aktie).
Gegenstück im Browser: rechneOptionen() in modules/ko-flex.js, gemeinsame Fälle:
tests/optionen_faelle.json.
"""
from collections import defaultdict, deque

EPS = 1e-6


def uhrzeit(d):
    """HHMMSS aus „2026-07-20;10:09:08“ oder „20260720;100908“, sonst leer"""
    return ''.join(c for c in (d or '') if c.isdigit())[8:14]


def ordnung(datum, zeit, tid):
    """Eine Reihenfolge für Engine und Browser: Tag, Uhrzeit, transactionID als Zahl.
    Danach bleibt die Reihenfolge der Datei. tradeID zählt nicht (nicht zeitlich geordnet)."""
    return (datum, uhrzeit(zeit), int(tid) if (tid or '').isdigit() else 0)


def unklare_reihenfolge(trades, jahr):
    """Kauf und Verkauf desselben Kontrakts, deren Reihenfolge die Datei nicht hergibt.
    Davon hängt ab, ob eine gekaufte Option oder ein Stillhaltergeschäft vorliegt."""
    gruppen = defaultdict(list); aus = {}
    for t in trades:
        if t['datum'][:4] == str(jahr) and abs(t['q']) > EPS: gruppen[t['k'], t['datum']].append(t)
    for (k, _), g in gruppen.items():
        for a in (t for t in g if t['q'] > 0):
            for b in (t for t in g if t['q'] < 0):
                za, zb = uhrzeit(a.get('zeit')), uhrzeit(b.get('zeit')); ia, ib = a.get('tid') or '', b.get('tid') or ''
                if bool(za) != bool(zb) or (za == zb and (not ia.isdigit() or not ib.isdigit() or int(ia) == int(ib))): aus[k] = a['name']
    return list(aus.values())


def rechne(trades, jahr, start=None):
    """
    trades: sortierte Liste {k, name, datum (JJJJMMTT), q (+Kauf/−Verkauf), eur (netto), notiz}
            aus allen geladenen Jahren.  start: {k: Bestand} am Vorjahresende laut Broker
            oder None (dann aus den Trades).
    """
    jahr = str(jahr); pos = defaultdict(float); lots = defaultdict(deque); name = {}
    e = dict(praemien=0.0, glattstellung=0.0, gewinn=0.0, verlust=0.0, einzeln=[], fehler=[])
    begonnen = False

    def jahresbeginn():
        if start is not None:
            for k in set(pos) | set(start): pos[k] = start.get(k, 0.0)
        for k in list(lots):   # Kaufpreise nur verwenden, wenn sie genau den Bestand erklären
            if abs(sum(m for m, _ in lots[k]) - max(0.0, pos[k])) > EPS: lots[k].clear()

    for t in trades:
        if t['datum'][:4] > jahr: break
        ziel = t['datum'][:4] == jahr
        if ziel and not begonnen: jahresbeginn(); begonnen = True
        k, q, eur, notiz = t['k'], t['q'], t['eur'], (t.get('notiz') or '').replace(',', ';').split(';')
        name.setdefault(k, t['name']); davor = pos[k]; pos[k] += q
        if abs(q) < EPS: continue
        if q > 0:
            zu = min(q, max(0.0, -davor)); auf = q - zu
            if ziel: e['glattstellung'] += eur * zu / q
            if auf > EPS: lots[k].append((auf, -eur * auf / q))
            continue
        n = -q; zu = min(n, max(0.0, davor)); auf = n - zu
        if ziel: e['praemien'] += eur * auf / n
        if zu < EPS: continue
        rest = zu; kosten = 0.0
        while rest > EPS and lots[k]:
            m, c = lots[k].popleft(); nimm = min(m, rest); kosten += c * nimm / m; rest -= nimm
            if m - nimm > EPS: lots[k].appendleft((m - nimm, c * (m - nimm) / m))
        if not ziel: continue
        if rest > EPS: e['fehler'].append(f"{name[k]}: gekaufte Option, Kaufpreis fehlt. Datei mit dem Kauf laden"); continue
        if abs(eur) < .005 and 'Ep' not in notiz:
            e['fehler'].append(f"{name[k]}: gekaufte Option ausgeübt oder ohne Erlös ausgebucht, Einzelprüfung nötig"); continue
        g = eur * zu / n - kosten
        e['gewinn' if g >= 0 else 'verlust'] += g
        e['einzeln'].append(dict(name=name[k], datum=t['datum'], menge=zu, erloes=eur * zu / n, kosten=kosten, ergebnis=g,
                                 art='Verfall' if abs(eur) < .005 else 'Verkauf'))
    return e
