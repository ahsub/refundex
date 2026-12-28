"""Gemeinsame Fälle mit tests/test_kap.mjs: Engine und Browser müssen gleich rechnen."""
import json, os
import pytest
from optionen import rechne

with open(os.path.join(os.path.dirname(__file__), '..', '..', 'tests', 'optionen_faelle.json'), encoding='utf-8') as f: FAELLE = json.load(f)


@pytest.mark.parametrize('f', FAELLE, ids=[f['name'] for f in FAELLE])
def test_fall(f):
    e = rechne(f['trades'], 2025, f['start'])
    assert [e[k] for k in ('praemien', 'glattstellung', 'gewinn', 'verlust')] == pytest.approx([f[k] for k in ('praemien', 'glattstellung', 'gewinn', 'verlust')])
    assert len(e['fehler']) == f['fehler']


@pytest.mark.parametrize('f', [f for f in FAELLE if not f['fehler'] and f['name'] != 'Verkauf erst im Folgejahr'], ids=lambda f: f['name'])
def test_summe_gleich_zahlungen(f):
    """Sind alle Käufe des Jahres verkauft, ist die Summe der Zahlungen gleich dem Ergebnis (plus Vorjahreskauf)."""
    e = rechne(f['trades'], 2025, f['start']); s = sum(t['eur'] for t in f['trades'])
    assert e['praemien'] + e['glattstellung'] + e['gewinn'] + e['verlust'] == pytest.approx(s)
