"""Gemeinsame Fälle mit tests/test_kap.mjs: Engine und Browser müssen gleich rechnen."""
import json, os
import pytest
from quellensteuer import vereinige, anrechenbar

PFAD = os.path.join(os.path.dirname(__file__), '..', '..', 'tests', 'qst_faelle.json')
with open(PFAD, encoding='utf-8') as f: FAELLE = json.load(f)


@pytest.mark.parametrize('f', FAELLE, ids=[f['name'] for f in FAELLE])
def test_fall(f):
    summe, offen, _ = anrechenbar(vereinige(f['dateien']), 2025)
    assert summe == pytest.approx(f['soll_2025']) and len(offen) == f['ungeklaert']
