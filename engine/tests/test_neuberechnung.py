import pytest
from neuberechnung import berechne

def tr(i,d,bs,q,cash,cat='OPT',sym='X P100'):
    return f'<Trade transactionID="{i}" tradeDate="{d}" buySell="{bs}" quantity="{q}" netCash="{cash}" fxRateToBase="0.9" assetCategory="{cat}" symbol="{sym}" currency="USD"/>'
def li(d,c,a,cat='',sym='',isin='',qty='',land='US',cur='EUR',lv='BaseCurrency'):
    return f'<StatementOfFundsLine levelOfDetail="{lv}" date="{d}" activityCode="{c}" amount="{a}" currency="{cur}" fxRateToBase="1" assetCategory="{cat}" symbol="{sym}" securityID="{isin}" issuerCountryCode="{land}" tradeQuantity="{qty}"/>'
def ct(typ,d,eur,akt='1',sym='A',land='US',geb='',text=''):
    return f'<CashTransaction type="{typ}" symbol="{sym}" settleDate="{d}" reportDate="{geb or d}" amount="{eur}" fxRateToBase="1" issuerCountryCode="{land}" actionID="{akt}" levelOfDetail="SUMMARY" description="{text}"/>'
def datei(tmp,j,t,l,bis='1231',c=(),rest=''):
    p=tmp/f'{j}.xml'; p.write_text(f'<FlexQueryResponse><FlexStatements><FlexStatement accountId="U0" fromDate="{j}0101" toDate="{j}{bis}"><Trades>{"".join(t)}</Trades><StmtFunds>{"".join(l)}</StmtFunds><CorporateActions/><CashTransactions>{"".join(c)}</CashTransactions>{rest}</FlexStatement></FlexStatements></FlexQueryResponse>'); return str(p)

def basis(tmp, bis='1231', extra=()):
    a=datei(tmp,2024,[tr(1,'20240105','SELL',-1,100)],[
        li('20240105','SELL',90,'OPT'), li('20240110','BUY',-1000,'STK','A','I1',10), li('20240120','BUY',-2000,'STK','A','I1',10),
        li('20240210','SELL',1500,'STK','A','I1',-10)],rest='<OpenPositions><OpenPosition assetCategory="OPT" symbol="X P100" position="-1"/></OpenPositions>')
    b=datei(tmp,2025,[tr(2,'20250105','SELL',-1,1000),tr(3,'20250205','BUY',1,-400)],[
        li('20250105','SELL',900,'OPT'), li('20250105','SELL',900,'OPT',lv='Currency'),
        li('20250205','BUY',-360,'OPT'), li('20250301','DIV',100,'STK','A','I1'),
        li('20250301','FRTAX',-30,'STK','A','I1'), li('20250401','SELL',2500,'STK','A','I1',-10), *extra],bis,
        [ct('Dividends','20250301',100),ct('Withholding Tax','20250301',-30)],rest='<OpenPositions><OpenPosition assetCategory="OPT" symbol="X P100" position="-1"/></OpenPositions>')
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


# ── Fälle aus dem Review vom 28.12.2026 ───────────────────────────────────────
from verlusttoepfe import KapitaleinkunfteInput, berechne_verlusttoepfe, VerlustvortragState
from quellensteuer import lies_buchungen, anrechenbar
import xml.etree.ElementTree as ET
def topf(v=None, p=1000.0, **k): return berechne_verlusttoepfe(KapitaleinkunfteInput(steuerjahr=2025, **k), v, sparer_pauschs=p)
def qst(jahr, *c): return anrechenbar(lies_buchungen([ET.fromstring('<a>'+''.join(c)+'</a>')]), jahr)
D='Dividends'; W='Withholding Tax'

def test_fall_a():
    e=topf(dividenden=1000,stillhalter_praemien=5000,stillhalter_glatt=-3000); assert (e.kap_z19,e.kap_z22)==(3000,3000)
def test_fall_b():
    e=topf(dividenden=1000,stillhalter_praemien=5000,stillhalter_glatt=-3000,aktien_gewinne=500,aktien_verluste=-200)
    assert (e.kap_z19,e.kap_z20,e.kap_z22,e.kap_z23)==(3300,500,3000,200)
def test_fall_d_negativer_saldo():
    e=topf(dividenden=1000,stillhalter_praemien=20000,stillhalter_glatt=-60000); assert e.kap_z19==-39000 and e.vortrag_neu.allgemein==-39000
def test_fall_e_erstattung_im_folgejahr():
    a=[ct(D,'20250301',100),ct(W,'20250301',-15)]
    assert qst(2025,*a)[0]==pytest.approx(15)
    assert qst(2025,*a,ct(W,'20250301',5,geb='20260130'))[0]==pytest.approx(10)   # so bucht IBKR
    assert qst(2025,*a,ct(W,'20260130',5))[0]==pytest.approx(10)                  # nur über actionID zuordenbar
def test_erstattung_fuer_vorjahr_mindert_nicht_das_laufende_jahr():
    assert qst(2025,ct(D,'20250301',100),ct(W,'20250301',-15),ct(D,'20240301',100,'9'),ct(W,'20240301',-15,'9'),ct(W,'20240301',5,'9',geb='20250130'))[0]==pytest.approx(15)
def test_grenze_je_ausschuettung():
    assert qst(2025,ct(D,'20250301',100,'1'),ct(W,'20250301',-30,'1'),ct(D,'20250601',100,'2'))[0]==pytest.approx(15)
@pytest.mark.parametrize('land,w,soll',[('BR',-15,15),('BR',-30,25),('IE',-25,0),('NO',-25,0),('FR',-25,12.8),('IT',-26,15)])
def test_laendersaetze(land,w,soll):
    s,offen,_=qst(2025,ct(D,'20250301',100,land=land),ct(W,'20250301',w,land=land)); assert s==pytest.approx(soll) and not offen
def test_unbekanntes_land_wird_gemeldet():
    assert qst(2025,ct(D,'20250301',100,land='XX'),ct(W,'20250301',-10,land='XX'))[1]
    assert qst(2025,ct(D,'20250301',100,land=''),ct(W,'20250301',-10,land='',text='X - US TAX'))[0]==pytest.approx(10)
def test_steuer_ohne_dividende_wird_gemeldet():
    assert qst(2025,ct(W,'20250301',-10,'7'))[1]
def test_vortrag():
    assert topf(VerlustvortragState(allgemein=-5000),dividenden=8000).steuerpflichtig==2000
    assert topf(VerlustvortragState(termingeschaefte=-5000),dividenden=8000).steuerpflichtig==2000
def test_vortrag_und_personen_im_rechenlauf(tmp_path):
    p=basis(tmp_path); a=berechne(2025,p)[1]; b=berechne(2025,p,2,VerlustvortragState(allgemein=-100))[1]
    assert a.steuerpflichtig==pytest.approx(140) and b.steuerpflichtig==0 and b.vortrag_neu.allgemein==0 and a.kap_z19==b.kap_z19
def test_feld_fehlt_in_einem_datensatz(tmp_path):
    t=tr(2,'20250105','SELL',-1,1000)+tr(3,'20250205','BUY',1,-400).replace('fxRateToBase="0.9"','')
    assert any('fxRateToBase fehlt in 1' in x for x in berechne(2025,[datei(tmp_path,2025,[t],[li('20250105','SELL',540,'OPT')])])[2])
def offen(q): return f'<OpenPositions><OpenPosition assetCategory="OPT" symbol="X P100" position="{q}"/></OpenPositions>'
def zwei(tmp,q,bs,m,cash):
    return [datei(tmp,2024,[],[li('20240110','DIV',1,'STK','A','I1')],rest=offen(q)), datei(tmp,2025,[tr(5,'20250105',bs,m,cash)],[li('20250105',bs,cash*.9,'OPT')],rest='<OpenPositions></OpenPositions>')]
def test_long_option_aus_vorjahr(tmp_path):
    assert any('Kaufpreis fehlt' in x for x in berechne(2025,zwei(tmp_path,1,'SELL',-1,500))[2])
def test_short_option_aus_vorjahr_ist_kein_kauf(tmp_path):
    assert berechne(2025,zwei(tmp_path,-1,'BUY',1,-500))[2]==[]
def test_bestand_ohne_vorjahresdatei_unklar(tmp_path):
    p=datei(tmp_path,2025,[tr(5,'20250105','SELL',-1,500)],[li('20250105','SELL',450,'OPT')],rest='<PriorPeriodPosition symbol="X P100" date="20241231"/>')
    assert any('unklar' in x for x in berechne(2025,[p])[2])
def test_verfall_mit_geldbetrag(tmp_path):
    assert any('EXP' in x for x in berechne(2025,basis(tmp_path,extra=[li('20250501','EXP',12,'OPT','X')]))[2])
def test_corp_ohne_auswertung(tmp_path):
    assert any('Kapitalmaßnahme' in x for x in berechne(2025,basis(tmp_path,extra=[li('20250501','CORP',12,'STK','Q','I9')]))[2])

# ── Fälle aus dem zweiten Review ──────────────────────────────────────────────
PPP='<PriorPeriodPosition symbol="X P100" date="20250102"/>'
LEER='<OpenPositions></OpenPositions>'
def verkauf(tmp, rest24, rest25, t24=()):
    """Option vor dem Datenbestand gekauft, 2025 verkauft"""
    return berechne(2025,[datei(tmp,2024,t24,[li('20240110','DIV',1,'STK','A','I1')],rest=rest24),
                          datei(tmp,2025,[tr(5,'20250105','SELL',-1,500)],[li('20250105','SELL',450,'OPT')],rest=rest25)])[2]
def test_vorjahresdatei_ohne_bestand_und_eroeffnung(tmp_path):
    assert any('unklar' in x for x in verkauf(tmp_path,'',PPP))
def test_nur_jahresende_deckt_auf(tmp_path):      # ohne PriorPeriodPosition: errechnet -1, laut Broker 0
    assert any('Jahresende' in x for x in verkauf(tmp_path,'',LEER))
def test_ohne_jeden_beleg(tmp_path):
    assert any('nicht belegbar' in x for x in verkauf(tmp_path,'',''))
def test_neue_short_position_ist_in_ordnung(tmp_path):
    assert verkauf(tmp_path,LEER,offen(-1))==[]
def test_doppelte_datei_wird_gemeldet(tmp_path):
    p=basis(tmp_path); assert any('überlappen' in x for x in berechne(2025,p+[p[1]])[2])
def test_umbenannter_kontrakt(tmp_path):
    c=lambda t: t.replace('<Trade ','<Trade conid="77" ')
    p=datei(tmp_path,2025,[c(tr(5,'20250105','SELL',-1,500)),c(tr(6,'20250805','BUY',1,-100,sym='X1 P100'))],
            [li('20250105','SELL',450,'OPT'),li('20250805','BUY',-90,'OPT')],rest=LEER)
    assert berechne(2025,[p])[2]==[]

# ── Fall aus dem dritten Review: Vorjahr meldet leeren Bestand, PriorPeriodPosition widerspricht ──
def test_leerer_vorjahresbestand_mit_altbestand(tmp_path):
    f=verkauf(tmp_path,LEER,PPP); assert any('unklar' in x for x in f) and any('nicht belegbar' in x for x in f)
def test_leerer_vorjahresbestand_ohne_endbestand(tmp_path):
    assert any('nicht belegbar' in x for x in verkauf(tmp_path,LEER,''))
@pytest.mark.parametrize('beginn',[-2,-1,0,1,2])
@pytest.mark.parametrize('rest24',['','<OpenPositions></OpenPositions>'])
def test_falscher_anfangsbestand_faellt_immer_auf(tmp_path,beginn,rest24):
    """Wahrer Anfangsbestand ist `beginn`, die Dateien melden 0. Verkauf von 1: Endbestand beginn-1."""
    f=verkauf(tmp_path,rest24,offen(beginn-1)); assert (f==[])==(beginn==0)
def test_altbestand_verschwindet_ohne_trade(tmp_path):
    p=[datei(tmp_path,2024,[],[li('20240110','DIV',1,'STK','A','I1')],rest=offen(-1)), datei(tmp_path,2025,[],[li('20250110','DIV',1,'STK','A','I1')],rest=LEER)]
    assert any('Jahresende' in x for x in berechne(2025,p)[2])
def test_am_ersten_tag_eroeffnet_ist_kein_altbestand(tmp_path):
    p=[datei(tmp_path,2024,[],[li('20240110','DIV',1,'STK','A','I1')],rest=LEER), datei(tmp_path,2025,[tr(5,'20250102','SELL',-1,500)],[li('20250102','SELL',450,'OPT')],rest=PPP+offen(-1))]
    assert berechne(2025,p)[2]==[]

# ── v145: gekaufte Optionen und Aktienverkäufe ────────────────────────────────
def test_gekaufte_option_im_rechenlauf(tmp_path):
    a=datei(tmp_path,2024,[],[li('20240110','DIV',1,'STK','A','I1')],rest=LEER)
    b=datei(tmp_path,2025,[tr(5,'20250105','BUY',1,-1000),tr(6,'20250106','SELL',-1,1100)],[li('20250105','BUY',-900,'OPT'),li('20250106','SELL',990,'OPT')],rest=LEER)
    inp,e,f,h=berechne(2025,[a,b]); assert f==[] and e.kap_z19==pytest.approx(90) and e.kap_z22==0 and any('Gekaufte Option' in x for x in h)
def aktie(tmp,kauf,endbestand):
    t=[tr(8,'20240105','BUY',10,-1000,'STK','A')] if kauf else []
    return berechne(2025,[datei(tmp,2024,t,[li('20240105','BUY',-900,'STK','A','I1',10)] if kauf else [li('20240110','DIV',1,'STK','A','I1')],rest=LEER),
        datei(tmp,2025,[tr(9,'20250105','SELL',-10,1500,'STK','A')],[li('20250105','SELL',1350,'STK','A','I1',-10)],rest=f'<OpenPositions><OpenPosition assetCategory="STK" symbol="A" position="{endbestand}"/></OpenPositions>')])
def test_aktienverkauf_vollstaendig(tmp_path):
    inp,e,f,_=aktie(tmp_path,True,0); assert f==[] and e.kap_z20==pytest.approx(450)
def test_aktienverkauf_ohne_kauf_wird_gemeldet(tmp_path):
    assert any('Käufe unvollständig' in x for x in aktie(tmp_path,False,0)[2])
def test_aktienverkauf_kaeufe_teilweise(tmp_path):      # 10 bekannt, 10 verkauft, Broker meldet noch 10
    assert any('Käufe unvollständig' in x for x in aktie(tmp_path,True,10)[2])
