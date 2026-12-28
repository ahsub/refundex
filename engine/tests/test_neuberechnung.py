import pytest
from neuberechnung import berechne

def tr(i,d,bs,q,cash,cat='OPT',sym='X P100'):
    return f'<Trade transactionID="{i}" tradeDate="{d}" buySell="{bs}" quantity="{q}" netCash="{cash}" fxRateToBase="0.9" assetCategory="{cat}" symbol="{sym}" currency="USD"/>'
def li(d,c,a,cat='',sym='',isin='',qty='',land='US',cur='EUR',lv='BaseCurrency'):
    return f'<StatementOfFundsLine levelOfDetail="{lv}" date="{d}" activityCode="{c}" amount="{a}" currency="{cur}" fxRateToBase="1" assetCategory="{cat}" symbol="{sym}" securityID="{isin}" issuerCountryCode="{land}" tradeQuantity="{qty}"/>'
def datei(tmp,j,t,l,bis='1231'):
    p=tmp/f'{j}.xml'; p.write_text(f'<FlexQueryResponse><FlexStatements><FlexStatement accountId="U0" fromDate="{j}0101" toDate="{j}{bis}"><Trades>{"".join(t)}</Trades><StmtFunds>{"".join(l)}</StmtFunds><CorporateActions/></FlexStatement></FlexStatements></FlexQueryResponse>'); return str(p)

def basis(tmp, bis='1231', extra=()):
    a=datei(tmp,2024,[tr(1,'20240105','SELL',-1,100)],[
        li('20240110','BUY',-1000,'STK','A','I1',10), li('20240120','BUY',-2000,'STK','A','I1',10),
        li('20240210','SELL',1500,'STK','A','I1',-10)])
    b=datei(tmp,2025,[tr(2,'20250105','SELL',-1,1000),tr(3,'20250205','BUY',1,-400)],[
        li('20250105','SELL',900,'OPT'), li('20250105','SELL',900,'OPT',lv='Currency'),
        li('20250205','BUY',-360,'OPT'), li('20250301','DIV',100,'STK','A','I1'),
        li('20250301','FRTAX',-30,'STK','A','I1'), li('20250401','SELL',2500,'STK','A','I1',-10), *extra],bis)
    return [a,b]

def test_komplett(tmp_path):
    inp,e,f,_=berechne(2025,basis(tmp_path)); assert f==[]
    assert inp.stillhalter_praemien==pytest.approx(900) and inp.stillhalter_glatt==pytest.approx(-360)
    assert e.kap_z20==pytest.approx(500)      # 2024 verkauftes Lot ist verbraucht
    assert e.kap_z19==pytest.approx(1140) and e.kap_z22==pytest.approx(360) and e.kap_z41==pytest.approx(15)
def test_unvollstaendiges_jahr(tmp_path):
    assert any('nicht vollständig' in x for x in berechne(2025,basis(tmp_path,'0930'))[2])
def test_unbekannte_buchung(tmp_path):
    assert any('XYZ' in x for x in berechne(2025,basis(tmp_path,extra=[li('20250501','XYZ',12,'STK','A','I1')]))[2])
