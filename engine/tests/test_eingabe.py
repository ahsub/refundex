"""Eingabeprüfung der Engine, nur erfundene Werte."""
import json, os
import pytest
from eingabe import datum, lies, EingabeFehler
from neuberechnung import berechne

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
