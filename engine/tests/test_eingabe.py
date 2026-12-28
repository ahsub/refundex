"""Eingabeprüfung der Engine, nur erfundene Werte."""
import json, os, re, subprocess, sys
import pytest
from eingabe import datum, lies, EingabeFehler
from neuberechnung import berechne
from tests.test_neuberechnung import basis

with open(os.path.join(os.path.dirname(__file__), '..', '..', 'tests', 'datum_faelle.json'), encoding='utf-8') as f: FAELLE = json.load(f)

def xml(tmp, innen='', auszuege=1, konto='<AccountInformation currency="EUR"/>', name='x.xml'):
    p = tmp / name
    p.write_text('<FlexQueryResponse><FlexStatements>' + f'<FlexStatement accountId="U0" fromDate="20250101" toDate="20251231">{konto}{innen}</FlexStatement>' * auszuege + '</FlexStatements></FlexQueryResponse>', encoding='utf-8')
    return str(p)
def zeile(cur, kurs, d='20250105', betrag='100', lv='Currency'):
    return f'<StmtFunds><StatementOfFundsLine levelOfDetail="{lv}" date="{d}" reportDate="{d}" currency="{cur}" amount="{betrag}" fxRateToBase="{kurs}"/></StmtFunds>'

def test_datum_wie_in_der_app():
    for v, soll in FAELLE['gueltig'].items(): assert datum(v) == soll, v
    for v in FAELLE['ungueltig']: assert datum(v) is None, v
def test_datum_wird_vereinheitlicht(tmp_path):
    root = lies(xml(tmp_path, '<Trades><Trade tradeDate="20250105" dateTime="20250105;100000" conid="20250105"/></Trades>')); t = root.find('.//Trade')
    assert (t.get('tradeDate'), t.get('dateTime'), t.get('conid')) == ('2025-01-05', '2025-01-05;10:00:00', '20250105')
@pytest.mark.parametrize('text, innen, o', [
    ('Datumsformat', '<Trades><Trade tradeDate="2025-02-31"/></Trades>', {}),
    ('mehrere Auszüge', '', dict(auszuege=2)),
    ('Summary', '<CashTransactions><CashTransaction levelOfDetail="DETAIL" amount="1"/></CashTransactions>', {}),
    ('Basiswährung', '', dict(konto='<AccountInformation currency="USD"/>')),
    ('Basiswährung', zeile('USD', 1, lv='BaseCurrency'), dict(konto='')),
    ('Basiswährung', zeile('EUR', '1.1'), dict(konto='')),
    ('Umrechnungskurs 1 bei USD am 2025-01-05', zeile('USD', 1), {}),
])
def test_ablehnung(tmp_path, text, innen, o):
    p = xml(tmp_path, innen, **o)
    with pytest.raises(EingabeFehler, match=text): lies(p)
    with pytest.raises(EingabeFehler, match=text): berechne(2025, [p])   # kein Teilergebnis
def test_kurs_eins_erlaubt(tmp_path):
    lies(xml(tmp_path, zeile('EUR', 1) + zeile('USD', '0.9')))
    lies(xml(tmp_path, zeile('USD', 1, betrag='0')))   # Saldozeile ohne Bewegung
    lies(xml(tmp_path, zeile('USD', 1) + '<ConversionRates><ConversionRate reportDate="20250105" fromCurrency="USD" toCurrency="EUR" rate="1"/></ConversionRates>'))   # echte Parität
def test_alle_module_nutzen_die_pruefung():
    ordner = os.path.join(os.path.dirname(__file__), '..')
    for f in os.listdir(ordner):
        if f.endswith('.py') and f != 'eingabe.py': assert 'ET.parse(' not in open(os.path.join(ordner, f), encoding='utf-8').read(), f

# ── Fälle aus dem Review zu e89639c: Unsicherheiten melden, nicht abbrechen ──
UNSICHER = [('Basiswährung des Kontos ist aus der Datei nicht erkennbar', 'levelOfDetail="BaseCurrency"', 'levelOfDetail="Currency"'),
            ('ohne Feld „Level of Detail“', ' levelOfDetail="SUMMARY"', '')]
@pytest.mark.parametrize('text, alt, neu', UNSICHER)
def test_unsicherheit_wird_gemeldet(tmp_path, text, alt, neu):
    pfade = [str(p) for p in basis(tmp_path)]
    soll = berechne(2025, pfade); assert not any(text in h for h in soll[3])
    for p in pfade:
        s = open(p, encoding='utf-8').read(); open(p, 'w', encoding='utf-8').write(s.replace(alt, neu))
    inp, e, fehler, hinweise = berechne(2025, pfade)
    assert any(text in h for h in hinweise) and not any(text in f for f in fehler)
    assert (e.kap_z19, e.kap_z41) == (soll[1].kap_z19, soll[1].kap_z41)   # gerechnet wird trotzdem
    cli = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), '..', 'neuberechnung.py'), '2025', *pfade], capture_output=True, text=True, encoding='utf-8', env={**os.environ, 'PYTHONIOENCODING': 'utf-8'})
    assert re.search(r'^Hinweis: .*' + re.escape(text), cli.stdout, re.M) and 'Zeile 19' in cli.stdout
def test_basiswaehrung_bekannt_ohne_hinweis(tmp_path):
    for i, (konto, innen) in enumerate([('<AccountInformation currency="EUR"/>', ''), ('', zeile('EUR', 1, lv='BaseCurrency'))]):
        h = []; lies(xml(tmp_path, innen, konto=konto, name=f'{i}.xml'), h); assert h == []
def test_andere_module_melden_auf_der_konsole(tmp_path, capsys):
    p = xml(tmp_path, konto=''); lies(p); lies(p); assert capsys.readouterr().err.count('Hinweis:') == 1
