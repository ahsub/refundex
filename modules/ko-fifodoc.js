/**
 * ko-fifodoc.js — FIFO-Dokumentation eines Steuerjahres als Word-Datei.
 *
 * Einzelnachweis zu den Werten der Anlage KAP, aus den Flex-Query-XMLs ab Depoteröffnung.
 * Rechnet Bestände selbst nach (Aktien samt Kapitalmaßnahmen, Optionen, Währungen) und
 * vergleicht sie mit den Beständen des Brokers. Abweichungen stehen am Anfang der Datei.
 * Die Werte der Anlage KAP werden hier nicht berechnet, nur mit den Summen abgeglichen.
 */
import { parseActivityXML, leseFlexXML, optionenAusDateien, pruefeOptionsbestand, vereinigeQstBuchungen, berechneAnrechenbareQst } from './ko-flex.js';

const EPS = 1e-6;
const ziffern = d => String(d || '').replace(/\D/g, '');
const zahl = (e, a) => parseFloat((e.getAttribute(a) || '0').replace(/,/g, '')) || 0;
const summe = (a, f) => a.reduce((s, x) => s + (f(x) || 0), 0);
const OPTION = ['OPT', 'FOP', 'WAR'];

// ── Einlesen ─────────────────────────────────────────────────────────────────

/** Eine Flex-Query-XML lesen. Liefert null, wenn es keine ist. */
export function leseDatei(text) {
  const p = parseActivityXML(text);
  if (!p || p.error || !p.optBestand) return null;
  const { doc } = leseFlexXML(text), alle = s => [...doc.querySelectorAll(s)];
  const a = (e, n) => e.getAttribute(n) || '';
  const von = ziffern(p.fromDate).slice(0, 8), bis = ziffern(p.toDate).slice(0, 8);
  const trades = alle('Trades > Trade').filter(e => ['EXECUTION', ''].includes(a(e, 'levelOfDetail'))).map(e => ({
    tid: a(e, 'transactionID'), k: a(e, 'conid') || a(e, 'symbol'), name: a(e, 'symbol'), isin: a(e, 'isin'), cat: a(e, 'assetCategory'),
    datum: ziffern(a(e, 'tradeDate')).slice(0, 8), zeit: ziffern(a(e, 'dateTime')).slice(8, 14),
    q: Math.abs(zahl(e, 'quantity')) * (a(e, 'buySell').startsWith('BUY') ? 1 : -1), eur: zahl(e, 'netCash') * zahl(e, 'fxRateToBase'),
    notiz: a(e, 'notes').split(/[;,]/), kontrakt: kontraktName(a(e, 'underlyingSymbol') || a(e, 'symbol'), a(e, 'expiry'), a(e, 'putCall'), a(e, 'strike'), a(e, 'symbol')),
  }));
  const aktionen = alle('CorporateActions > CorporateAction').filter(e => ['DETAIL', ''].includes(a(e, 'levelOfDetail'))).map(e => ({
    id: a(e, 'actionID') || a(e, 'transactionID'), tid: a(e, 'transactionID'), typ: a(e, 'type'), k: a(e, 'conid') || a(e, 'symbol'), name: a(e, 'symbol'), isin: a(e, 'isin'),
    cat: a(e, 'assetCategory'), q: zahl(e, 'quantity'), eur: zahl(e, 'proceeds') * zahl(e, 'fxRateToBase'),
    datum: ziffern(a(e, 'dateTime') || a(e, 'reportDate')).slice(0, 8), zeit: ziffern(a(e, 'dateTime')).slice(8, 14),
    gebucht: ziffern(a(e, 'reportDate') || a(e, 'dateTime')).slice(0, 8), text: a(e, 'actionDescription') || a(e, 'description'),
  }));
  const zeilen = alle('StmtFunds > StatementOfFundsLine'), hatEbene = zeilen.some(e => a(e, 'levelOfDetail') === 'Currency');
  const waehrung = zeilen.filter(e => (!hatEbene || a(e, 'levelOfDetail') === 'Currency') && a(e, 'currency') !== 'EUR' && Math.abs(zahl(e, 'amount')) > 1e-9).map(e => {
    // Es zählt immer der Buchungstag (reportDate): „date“ ist bei Korrekturen das Datum des alten Vorgangs.
    const d = ziffern(a(e, 'date')).slice(0, 8), g = ziffern(a(e, 'reportDate')).slice(0, 8);
    return { datum: g || d, cur: a(e, 'currency'), betrag: zahl(e, 'amount'), kurs: zahl(e, 'fxRateToBase') };
  });
  const bargeld = alle('CashTransactions > CashTransaction').filter(e => a(e, 'levelOfDetail') === 'SUMMARY');
  const tag = e => ziffern(a(e, 'settleDate') || a(e, 'dateTime') || a(e, 'reportDate')).slice(0, 8);
  return {
    konto: p.accountId, broker: p.broker, von, bis, trades, aktionen, waehrung, optBestand: p.optBestand, qst: p.qstBuchungen,
    brutto: bargeld.filter(e => ['Dividends', 'Payment In Lieu Of Dividends'].includes(a(e, 'type')) && a(e, 'symbol'))
      .map(e => ({ datum: tag(e), symbol: a(e, 'symbol'), cur: a(e, 'currency'), betrag: zahl(e, 'amount'), eur: zahl(e, 'amount') * (zahl(e, 'fxRateToBase') || 1), aktion: a(e, 'actionID') })),
    zinsen: bargeld.filter(e => a(e, 'type') === 'Broker Interest Received')
      .map(e => ({ datum: tag(e), text: a(e, 'description'), eur: zahl(e, 'amount') * (zahl(e, 'fxRateToBase') || 1) })),
    offen: doc.querySelector('OpenPositions') ? alle('OpenPositions > OpenPosition').filter(e => a(e, 'levelOfDetail') !== 'LOT')
      .map(e => ({ k: a(e, 'conid') || a(e, 'symbol'), name: a(e, 'symbol'), cat: a(e, 'assetCategory'), q: zahl(e, 'position') })) : null,
    kasse: doc.querySelector('CashReport') ? Object.fromEntries(alle('CashReport > CashReportCurrency').map(e => [a(e, 'currency'), zahl(e, 'endingCash')])) : null,
  };
}

function kontraktName(basis, expiry, pc, strike, symbol) {
  const v = ziffern(expiry); if (!v || !pc) return symbol;
  return `${basis} ${v.slice(6, 8)}.${v.slice(4, 6)}.${v.slice(2, 4)} ${pc === 'P' ? 'Put' : 'Call'} ${(parseFloat(strike) || 0).toLocaleString('de-DE', { maximumFractionDigits: 4 })}`;
}

// ── Rechnen ──────────────────────────────────────────────────────────────────

const ordnen = l => l.map((x, i) => [x, i]).sort(([a, i], [b, j]) =>
  (a.datum + (a.zeit || '000000')).localeCompare(b.datum + (b.zeit || '000000')) || (Number(a.tid) || 0) - (Number(b.tid) || 0) || i - j).map(([x]) => x);
const eindeutig = l => { const m = new Map(); for (const x of l) m.set(x.tid ? x.tid + '|' + x.k + '|' + x.q : Symbol(), x); return [...m.values()]; };

/** Aktien nach FIFO bis zum Stichtag, mit Umtausch, Abspaltung, Bezug, Split und Ausbuchung. */
export function rechneAktien(dateien, jahr, stichtag) {
  const lots = {}, name = {}, verkaeufe = [], hinweise = [], unklar = [];
  const trades = eindeutig(dateien.flatMap(d => d.trades)).filter(t => t.cat === 'STK' || t.cat === 'WAR');   // WAR: Kosten für einen späteren Bezug
  const kat = {}, gruppen = {};
  for (const c of eindeutig(dateien.flatMap(d => d.aktionen))) (gruppen[c.id] ||= []).push(c);
  const strom = ordnen([...trades, ...Object.values(gruppen).map(g => ({ datum: g[0].datum, zeit: g[0].zeit || '235959', tid: g[0].tid, gebucht: g[0].gebucht, gruppe: g }))]).filter(x => (x.gebucht || x.datum) <= stichtag);
  const nimm = (k, menge) => {   // älteste Posten entnehmen
    const raus = []; const l = lots[k] ||= [];
    while (menge > EPS && l.length && l[0].m > 0) {
      const x = l[0], n = Math.min(x.m, menge), kosten = x.kosten === null ? null : x.kosten * n / x.m;
      raus.push({ ...x, m: n, kosten }); if (x.kosten !== null) x.kosten -= kosten; x.m -= n; menge -= n; if (x.m < EPS) l.shift();
    }
    return [raus, menge];
  };
  for (const s of strom) {
    if (s.gruppe) { massnahme(s.gruppe); continue; }
    const { k, q, eur, datum } = s; name[k] ||= s.name; kat[k] = s.cat; lots[k] ||= [];
    const preis = Math.abs(eur) / Math.abs(q), art = s.notiz.includes('A') ? 'Andienung' : q > 0 ? 'Kauf' : 'Leerverkauf';
    if (q > 0) {
      let rest = q;
      while (rest > EPS && lots[k].length && lots[k][0].m < 0) {   // Eindeckung eines Leerverkaufs
        const x = lots[k][0], n = Math.min(rest, -x.m);
        verkaeufe.push({ k, name: name[k], anschaffung: datum, verkauf: x.datum, m: n, kosten: preis * n, erloes: x.preis * n, art: 'Leerverkauf', jahr: datum.slice(0, 4) });
        x.m += n; rest -= n; if (x.m > -EPS) lots[k].shift();
      }
      if (rest > EPS) lots[k].push({ datum, m: rest, kosten: preis * rest, art });
    } else {
      const [raus, fehlt] = nimm(k, -q);
      for (const x of raus) verkaeufe.push({ k, name: name[k], anschaffung: x.datum, verkauf: datum, m: x.m, kosten: x.kosten, erloes: preis * x.m, art: s.notiz.includes('A') ? 'Andienung' : 'Verkauf', jahr: datum.slice(0, 4) });
      if (fehlt > EPS) lots[k].push({ datum, m: -fehlt, preis, kosten: null, art: 'Leerverkauf' });
    }
  }
  function massnahme(g) {
    for (const c of g) { name[c.k] ||= c.name; lots[c.k] ||= []; kat[c.k] = c.cat; }
    const ab = g.filter(c => c.q < 0), zu = g.filter(c => c.q > 0), d = de(g[0].gebucht), zahlung = -summe(g, c => c.eur);   // > 0: zugezahlt
    const eintrag = t => ({ id: g[0].id, text: t }), merke = t => hinweise.push(eintrag(t)), klaeren = t => unklar.push(eintrag(t));
    if (ab.length === 1 && zu.length === 1) {
      const [raus, fehlt] = nimm(ab[0].k, -ab[0].q), f = zu[0].q / -ab[0].q, bezug = zu[0].cat === 'STK' && zahlung > .005;
      if (fehlt > EPS) raus.push({ datum: '', m: fehlt, kosten: null, art: 'unbekannt' });
      // Zugeteilte Rechte (Abspaltung) haben keine bezahlten Kosten; sonst heißt null: Kaufpreis fehlt
      const kostenFehlen = raus.some(x => x.kosten === null && !x.art.startsWith('Abspaltung')), rechte = summe(raus, x => x.kosten);
      const ziel = bezug ? raus.length ? [{ datum: g[0].gebucht, m: summe(raus, x => x.m) * f, kosten: kostenFehlen ? null : rechte + zahlung, art: `Bezug aus ${ab[0].name}` }] : []
        : raus.map(x => ({ ...x, m: x.m * f, art: x.art.includes(' als ') ? x.art : `${x.art} als ${ab[0].name}` }));
      if (bezug && kostenFehlen) klaeren(`${zu[0].name}: Bezug vom ${d}. Der Kaufpreis der Bezugsrechte (${ab[0].name}) fehlt in den Dateien, die Anschaffungskosten sind unbekannt.`);
      if (!bezug && Math.abs(zahlung) > .005) klaeren(`${zu[0].name}: Umtausch vom ${d} mit Barausgleich (${geld(-zahlung)} EUR). Steuerliche Behandlung prüfen.`);
      lots[zu[0].k].push(...ziel); lots[zu[0].k].sort((x, y) => x.datum.localeCompare(y.datum));
      merke(bezug ? `${zu[0].name}: ${stueck(zu[0].q)} Stück aus der Ausübung von ${ab[0].name} am ${d} gegen Zahlung von ${geld(zahlung)} EUR.${rechte > .005 ? ` Der Kaufpreis der Rechte von ${geld(rechte)} EUR ist enthalten.` : ''}${raus.some(x => x.art.startsWith('Abspaltung')) ? ` Wird die Zuteilung von ${ab[0].name} als Ertrag erfasst, erhöhen sich die Kosten um den angesetzten Wert.` : ''}`
        : `${zu[0].name}: ${stueck(zu[0].q)} Stück aus dem Umtausch von ${ab[0].name} am ${d}. Anschaffungsdatum und Kosten sind fortgeführt.`);
    } else if (!ab.length && zu.length === 1 && ['FS', 'SD', 'FI', 'HI'].includes(zu[0].typ) || !zu.length && ab.length === 1 && ab[0].typ === 'RS') {
      const c = g[0], alt = summe(lots[c.k], x => x.m);
      if (alt > EPS) for (const x of lots[c.k]) x.m *= (alt + c.q) / alt;
      merke(`${c.name}: Split oder Stückdividende am ${d}, Bestand von ${stueck(alt)} auf ${stueck(alt + c.q)} Stück geändert. Die Gesamtkosten bleiben gleich.`);
    } else if (!ab.length && zu.length === 1 && zu[0].typ === 'SO') {
      const von = (/^([^(\s]+)\(/.exec(zu[0].text) || [])[1] || '';
      lots[zu[0].k].push({ datum: g[0].gebucht, m: zu[0].q, kosten: null, art: `Abspaltung${von ? ' von ' + von : ''}` });
      merke(`${zu[0].name}: ${stueck(zu[0].q)} Stück aus der Abspaltung${von ? ' von ' + von : ''} vom ${d}. Die Aufteilung der Anschaffungskosten ist vor einem Verkauf festzulegen.${von ? ` Die Kosten stehen derzeit vollständig bei ${von}.` : ''}`);
    } else if (!zu.length && ab.length === 1 && ab[0].typ === 'DW') {
      const [raus, fehlt] = nimm(ab[0].k, -ab[0].q), k = summe(raus, x => x.kosten), offen = fehlt > EPS || raus.some(x => x.kosten === null && !x.art.startsWith('Abspaltung'));
      const t = `${ab[0].name}: ${stueck(-ab[0].q)} Stück am ${d} wertlos ausgebucht, Anschaffungskosten ${offen ? 'unbekannt' : geld(k) + ' EUR'}.`;
      k > .005 || offen ? klaeren(t + ' Der Verlust ist in keiner Summe enthalten. Steuerliche Behandlung prüfen.') : merke(t);
    } else {
      for (const c of ab) nimm(c.k, -c.q);
      for (const c of zu) lots[c.k].push({ datum: g[0].gebucht, m: c.q, kosten: null, art: `Kapitalmaßnahme ${c.typ}` });
      klaeren(`${[...new Set(g.map(c => c.name))].join(', ')}: Kapitalmaßnahme vom ${d} (${g[0].typ}) ist nicht eingeordnet, Kosten unbekannt.`);
    }
  }
  const bestand = Object.keys(lots).flatMap(k => lots[k].filter(x => Math.abs(x.m) > EPS && (kat[k] === 'STK' || !['Kauf', 'Leerverkauf'].includes(x.art))).map(x => ({ k, name: name[k], ...x })))   // gehandelte Optionsscheine stehen in Abschnitt 2
    .sort((a, b) => a.name.localeCompare(b.name) || a.datum.localeCompare(b.datum));
  // Hinweise und Warnungen gelten für jedes Papier, das im Jahr gehalten, gehandelt oder verändert wurde (gleich welcher Kategorie),
  // und für seine Vorgänger: Rückwärts durch die Maßnahmen zählt jedes Papier mit, aus dem ein betroffenes entstanden ist.
  const da = new Set([...Object.keys(lots).filter(k => lots[k].some(x => Math.abs(x.m) > EPS)),
    ...dateien.flatMap(d => d.trades).filter(t => t.datum.startsWith(jahr)).map(t => t.k),
    ...dateien.filter(d => d.bis.startsWith(jahr)).flatMap(d => d.offen || []).filter(p => Math.abs(p.q) > EPS).map(p => p.k)]);
  const betroffen = new Set();
  for (const { gruppe: g } of strom.filter(s => s.gruppe).reverse()) if (g[0].gebucht.startsWith(jahr) || g.some(c => da.has(c.k))) {
    betroffen.add(g[0].id); for (const c of g) if (c.q < 0) da.add(c.k);
  }
  const verkauft = verkaeufe.filter(v => v.jahr === jahr && kat[v.k] === 'STK'), passend = l => l.filter(h => betroffen.has(h.id)).map(h => h.text);
  return { bestand, verkaeufe: verkauft, hinweise: passend(hinweise), unklar: passend(unklar), name };
}

/**
 * Optionen und Optionsscheine, die eine Kapitalmaßnahme verändert hat (Split, Umtausch, Zuteilung, Ausübung …).
 * Abschnitt 2 und die Anlage KAP rechnen nur mit Käufen und Verkäufen. Gemeldet wird, was danach im Jahr gehandelt wurde
 * oder nach dieser Rechnung am Stichtag noch offen ist. Die Art des Erwerbs spielt keine Rolle.
 */
function pruefeVeraenderteKontrakte(dateien, jahr, stichtag) {
  const trades = eindeutig(dateien.flatMap(d => d.trades)).filter(t => OPTION.includes(t.cat) && t.datum <= stichtag), je = new Map();
  for (const c of eindeutig(dateien.flatMap(d => d.aktionen))) if (OPTION.includes(c.cat) && c.gebucht <= stichtag) je.set(c.k, [...je.get(c.k) || [], c]);
  return [...je].filter(([k, l]) => {
    const t = trades.filter(t => t.k === k), ab = l.map(c => c.datum).sort()[0];
    return t.some(t => t.datum.startsWith(jahr) && t.datum >= ab) || Math.abs(summe(t, t => t.q)) > EPS;
  }).map(([, l]) => `${l[0].name}: Stückzahl oder Herkunft durch Kapitalmaßnahme verändert (${[...new Set(l.map(c => `${de(c.datum)} ${c.typ}`))].join(', ')}). Die Optionsrechnung kennt nur Käufe und Verkäufe. Ein Teil kann fälschlich als Stillhalterprämie, Rückkauf oder offene Position erscheinen oder im Ergebnis fehlen. Zuordnung und Anschaffungskosten prüfen.`);
}

/** Stillhaltergeschäfte und gekaufte Optionen einander zuordnen (FIFO je Kontrakt). */
export function rechneKontrakte(dateien, jahr, stichtag) {
  const offen = {}, name = {}, zeilen = new Map(), gekauft = [], fehlt = [];
  const add = (n, auf, zu, art, m, praemie, kosten) => {
    const k = [n, auf, zu, art].join('|'), z = zeilen.get(k) || { name: n, auf, zu, art, m: 0, praemie: 0, kosten: 0 };
    z.m += m; z.praemie += praemie; z.kosten += kosten; zeilen.set(k, z);
  };
  for (const t of ordnen(eindeutig(dateien.flatMap(d => d.trades)).filter(t => OPTION.includes(t.cat) && t.datum <= stichtag))) {
    const l = offen[t.k] ||= [], n = name[t.k] ||= t.kontrakt, ziel = t.datum.startsWith(jahr), je = t.eur / Math.abs(t.q);
    const art = t.notiz.includes('A') ? 'Andienung' : t.notiz.includes('Ex') ? 'Ausübung' : t.notiz.includes('Ep') ? 'Verfall' : t.q > 0 ? 'Rückkauf' : 'Verkauf';
    let rest = Math.abs(t.q);
    while (rest > EPS && l.length && Math.sign(l[0].q) !== Math.sign(t.q)) {
      const x = l[0], m = Math.min(rest, Math.abs(x.q));
      if (ziel) t.q > 0 ? add(n, x.datum, t.datum, art, m, x.je * m, je * m) : gekauft.push({ name: n, auf: x.datum, zu: t.datum, art, m, kosten: x.je * m, erloes: je * m });
      x.q += Math.sign(t.q) * m; rest -= m; if (Math.abs(x.q) < EPS) l.shift();
    }
    if (rest > EPS) l.push({ q: Math.sign(t.q) * rest, je, datum: t.datum });
  }
  for (const [k, l] of Object.entries(offen)) for (const x of l) if (x.q < 0) add(name[k], x.datum, '', 'offen', -x.q, x.je * -x.q, 0);
  const alle = [...zeilen.values()].sort((a, b) => a.name.split(' ')[0].localeCompare(b.name.split(' ')[0]) || a.auf.localeCompare(b.auf) || a.name.localeCompare(b.name));
  const long = Object.entries(offen).flatMap(([k, l]) => l.filter(x => x.q > 0).map(x => ({ name: name[k], auf: x.datum, m: x.q, kosten: x.je * x.q })));
  return { neu: alle.filter(z => z.zu && z.auf.startsWith(jahr)), alt: alle.filter(z => z.zu && !z.auf.startsWith(jahr)), offenNeu: alle.filter(z => !z.zu && z.auf.startsWith(jahr)),
    offenAlt: alle.filter(z => !z.zu && !z.auf.startsWith(jahr)), gekauft, long, fehlt,
    bestand: Object.fromEntries(Object.entries(offen).map(([k, l]) => [k, summe(l, x => x.q)])) };
}

/** Fremdwährungen nach FIFO. Abgänge ohne Guthaben (Überziehung) sind kein Vorgang nach § 20 EStG. */
export function rechneWaehrungen(dateien, jahr, stichtag) {
  const lots = {}, saldo = {}, z = new Map();
  const l = dateien.flatMap(d => d.waehrung).filter(x => x.datum <= stichtag).map((x, i) => [x, i])
    .sort(([a, i], [b, j]) => a.datum.localeCompare(b.datum) || (a.betrag > 0 ? 0 : 1) - (b.betrag > 0 ? 0 : 1) || i - j).map(([x]) => x);
  for (const x of l) {
    const f = lots[x.cur] ||= [], s = saldo[x.cur] || 0; saldo[x.cur] = s + x.betrag;
    if (x.betrag > 0) { const rest = x.betrag - Math.min(Math.max(0, -s), x.betrag); if (rest > 1e-8) f.push({ datum: x.datum, m: rest, kurs: x.kurs }); continue; }
    let u = -x.betrag;
    while (u > 1e-8 && f.length) {
      const y = f[0], m = Math.min(u, y.m);
      if (x.datum.startsWith(jahr)) {
        const k = [x.cur, x.datum, y.datum].join('|'), r = z.get(k) || { cur: x.cur, ab: x.datum, zu: y.datum, m: 0, kosten: 0, erloes: 0 };
        r.m += m; r.kosten += m * y.kurs; r.erloes += m * x.kurs; z.set(k, r);
      }
      y.m -= m; u -= m; if (y.m < 1e-8) f.shift();
    }
  }
  const je = {}; for (const r of [...z.values()].sort((a, b) => a.ab.localeCompare(b.ab) || a.zu.localeCompare(b.zu))) (je[r.cur] ||= []).push(r);
  return { je, saldo };
}

/** Gibt es nach dem Stichtag noch einen Werktag im Jahr? IBKR beendet Auszüge am letzten Handelstag, zum Beispiel am 30.12.2022. */
function werktagNach(stichtag, jahr) {
  const d = new Date(Date.UTC(+stichtag.slice(0, 4), +stichtag.slice(4, 6) - 1, +stichtag.slice(6, 8)));
  for (d.setUTCDate(d.getUTCDate() + 1); d.getUTCFullYear() === +jahr; d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6) return true;
  return false;
}

/** Alles für ein Steuerjahr zusammenstellen und mit den Brokerbeständen vergleichen. */
export function erstelleModell(dateien, jahr) {
  jahr = String(jahr);
  const l = [...new Map(dateien.filter(Boolean).map(d => [[d.konto, d.von, d.bis].join('|'), d])).values()].sort((a, b) => a.von.localeCompare(b.von));
  const eigene = l.filter(d => d.von.slice(0, 4) <= jahr && d.bis.slice(0, 4) >= jahr);
  if (!eigene.length) throw new Error(`Für ${jahr} ist keine Flex-Query-XML geladen. Bitte die XML-Dateien aller Jahre seit Depoteröffnung laden. PDF und CSV genügen dafür nicht.`);
  const letzte = eigene[eigene.length - 1], stichtag = letzte.bis < jahr + '1231' ? letzte.bis : jahr + '1231';
  const warnungen = [], genau = letzte.bis.startsWith(jahr);   // Endbestände gelten nur für das Ende der Datei
  for (let i = 1; i < l.length; i++) if (l[i].von <= l[i - 1].bis) warnungen.push(`Die Zeiträume zweier Dateien überlappen sich (${de(l[i - 1].von)} bis ${de(l[i - 1].bis)}, ${de(l[i].von)} bis ${de(l[i].bis)}).`);
  if (new Set(l.map(d => d.konto)).size > 1) warnungen.push('Die Dateien gehören zu verschiedenen Konten. Bitte jedes Konto einzeln auswerten.');

  const aktien = rechneAktien(l, jahr, stichtag), optionen = rechneKontrakte(l, jahr, stichtag), waehrung = rechneWaehrungen(l, jahr, stichtag);
  const best = l.map(d => d.optBestand), kap = optionenAusDateien(best, jahr);
  warnungen.push(...aktien.unklar, ...pruefeVeraenderteKontrakte(l, jahr, stichtag), ...pruefeOptionsbestand(best, jahr));

  // Gegenproben
  if (!genau || !letzte.offen) warnungen.push(`Der Depotbestand am ${de(stichtag)} ist in den Dateien nicht enthalten. Die Bestände sind ungeprüft.`);
  else {
    const soll = {}, ist = {}, namen = { ...aktien.name };
    for (const p of letzte.offen) if (p.cat === 'STK') { soll[p.k] = p.q; namen[p.k] ||= p.name; }
    for (const b of aktien.bestand) ist[b.k] = (ist[b.k] || 0) + b.m;
    const kat = Object.fromEntries(l.flatMap(d => [...d.trades, ...d.aktionen]).map(x => [x.k, x.cat]));
    for (const k of new Set([...Object.keys(soll), ...Object.keys(ist)])) if ((kat[k] || 'STK') === 'STK' && Math.abs((soll[k] || 0) - (ist[k] || 0)) > 1e-3)
      warnungen.push(`${namen[k]}: Aktienbestand errechnet ${stueck(ist[k] || 0)}, laut Broker ${stueck(soll[k] || 0)}.`);
  }
  if (genau && letzte.kasse) { for (const [c, s] of Object.entries(waehrung.saldo)) if (Math.abs(s - (letzte.kasse[c] || 0)) > .05) warnungen.push(`${c}: Guthaben errechnet ${geld(s)}, laut Broker ${geld(letzte.kasse[c] || 0)}.`); }
  else warnungen.push(`Der Währungsbestand am ${de(stichtag)} ist in den Dateien nicht enthalten. Die Währungsrechnung ist ungeprüft.`);

  // Dividenden mit Quellensteuer je Ausschüttung
  const q = berechneAnrechenbareQst(vereinigeQstBuchungen(l.map(d => d.qst)), jahr), steuer = { ...q.jeErtrag };
  if (q.unbekannt.length) warnungen.push('Quellensteuer nicht angesetzt: ' + q.unbekannt.join(', '));
  const div = new Map();
  for (const b of l.flatMap(d => d.brutto).filter(b => b.datum.startsWith(jahr))) {
    const k = [b.symbol, b.datum, b.cur].join('|'), r = div.get(k) || { name: b.symbol, datum: b.datum, cur: b.cur, brutto: 0, eur: 0, einbehalten: 0, anrechenbar: 0 };
    r.brutto += b.betrag; r.eur += b.eur;
    const s = b.aktion || b.symbol + `${b.datum.slice(0, 4)}-${b.datum.slice(4, 6)}-${b.datum.slice(6)}`;
    if (steuer[s]) { r.einbehalten += steuer[s].qst; r.anrechenbar += steuer[s].anrechenbar || 0; delete steuer[s]; }
    div.set(k, r);
  }
  const dividenden = [...div.values()].sort((a, b) => a.name.localeCompare(b.name) || a.datum.localeCompare(b.datum));
  if (Math.abs(summe(dividenden, d => d.anrechenbar) - q.anrechenbar) > .02) warnungen.push('Die Quellensteuer ist nicht vollständig den Dividenden zugeordnet.');
  const zinsen = l.flatMap(d => d.zinsen).filter(z => z.datum.startsWith(jahr)).sort((a, b) => a.datum.localeCompare(b.datum));

  const s = {
    praemien: summe([...optionen.neu, ...optionen.offenNeu], z => z.praemie), kosten: summe([...optionen.neu, ...optionen.alt], z => z.kosten),
    gekauft: summe(optionen.gekauft, g => g.erloes + g.kosten), dividenden: summe(dividenden, d => d.eur), zinsen: summe(zinsen, z => z.eur),
    aktien: summe(aktien.verkaeufe, v => v.erloes - v.kosten), waehrung: summe(Object.values(waehrung.je).flat(), r => r.erloes - r.kosten), anrechenbar: q.anrechenbar,
  };
  if (aktien.verkaeufe.some(v => v.kosten === null)) warnungen.push('Bei mindestens einem Aktienverkauf sind die Anschaffungskosten unbekannt.');
  if (Math.abs(s.praemien - kap.praemien) > .02 || Math.abs(s.kosten - kap.glattstellung) > .02 || Math.abs(s.gekauft - kap.gewinn - kap.verlust) > .02)
    warnungen.push('Die Summen der Optionen weichen von der Berechnung der Anlage KAP ab.');
  const folgejahr = l.some(d => d.von.startsWith(String(+jahr + 1)));
  return { jahr, folgejahr, konto: letzte.konto, broker: letzte.broker, beginn: l[0].von, stichtag, vollstaendig: !werktagNach(stichtag, jahr), warnungen: [...new Set(warnungen)], aktien, optionen, waehrung, dividenden, zinsen, s };
}

// ── Darstellung ──────────────────────────────────────────────────────────────

const fest = (x, k) => x === null || x === undefined || Number.isNaN(x) ? '–' : (Math.abs(x) < 0.5 * 10 ** -k ? 0 : x).toLocaleString('de-DE', { minimumFractionDigits: k, maximumFractionDigits: k }).replace('-', '−');
const geld = x => fest(x, 2);
const stueck = x => fest(x, Number.isInteger(+x.toFixed(4)) ? 0 : 4);
const de = d => d ? `${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)}` : 'unbekannt';

/** Word-Dokument (docx-Bibliothek wird übergeben). meta: { inhaber, gemeinsam, version, kap, pwc } */
export function baueDokument(docx, m, meta = {}) {
  const { Document, Paragraph: P, TextRun: T, Table, TableRow, TableCell, WidthType, AlignmentType, HeadingLevel, ShadingType, PageOrientation, Footer, PageNumber } = docx;
  const { jahr, optionen: o, aktien, s } = m, F = 'Times New Roman', L = 13958, bis = de(m.stichtag);
  const lauf = (text, x = {}) => new T({ text: String(text), font: F, size: 22, ...x });
  const p = (t, x) => new P({ spacing: { after: 120 }, children: [lauf(t, x)] }), vor = t => new P({ keepNext: true, spacing: { after: 120 }, children: [lauf(t)] }), luft = () => new P({ spacing: { after: 60 }, children: [] });
  const ue = (level, size, abstand) => (t, neu) => new P({ heading: level, keepNext: true, pageBreakBefore: !!neu, spacing: { before: abstand, after: 90 }, children: [lauf(t, { bold: true, size, color: '000000' })] });
  const h = ue(HeadingLevel.HEADING_1, 24, 200), h2 = ue(HeadingLevel.HEADING_2, 22, 160);
  const tab = (breiten, links, zeilen, sum = 1) => {
    const f = L / breiten.reduce((a, b) => a + b), w = breiten.map(x => Math.floor(x * f)), n = zeilen.length;
    return new Table({ width: { size: w.reduce((a, b) => a + b), type: WidthType.DXA }, columnWidths: w, rows: zeilen.map((r, i) => new TableRow({ cantSplit: true, tableHeader: i === 0, children: r.map((x, j) =>
      new TableCell({ width: { size: w[j], type: WidthType.DXA }, margins: { top: 20, bottom: 20, left: 80, right: 80 }, shading: i === 0 ? { type: ShadingType.CLEAR, fill: 'E7E6E6', color: 'auto' } : undefined,
        children: [new P({ keepNext: i === 0 || i >= n - 3 && i < n - 1, alignment: j < links ? AlignmentType.LEFT : AlignmentType.RIGHT, children: [lauf(x, { bold: i === 0 || i >= n - sum })] })] })) })) });
  };
  const zwischen = s.praemien + s.kosten + s.gekauft + s.dividenden + s.zinsen, stand = new Date().toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const k = [
    new P({ heading: HeadingLevel.TITLE, spacing: { after: 160 }, children: [lauf(`FIFO-Dokumentation Kapitalerträge ${jahr} – ${m.broker === 'IBKR' ? 'IBKR-Depot' : meta.broker ? meta.broker + '-Depot' : 'Depot'} ${m.konto}${m.vollstaendig ? '' : ' (vorläufig)'}`, { bold: true, size: 28, color: '000000' })] }),
    p(`${meta.inhaber ? meta.inhaber + ', ' : ''}${meta.gemeinsam ? 'Gemeinschaftskonto. Alle Beträge gelten für das gesamte Konto; auf jede Person entfällt die Hälfte.' : 'Einzelkonto.'} Erstellt am ${stand}.${m.vollstaendig ? '' : ` Datenstand: ${bis}.`}`)];
  if (m.warnungen.length) k.push(p('Bitte vor Verwendung klären:', { bold: true, color: 'C00000' }), ...m.warnungen.map(w => p('– ' + w, { color: 'C00000' })));
  k.push(h('1. Übersicht'), tab([7000, 2500, 2500], 1, [['Position', 'Betrag EUR', 'Nachweis'],
    [`Vereinnahmte Stillhalterprämien ${jahr}`, geld(s.praemien), 'Abschnitt 2'], [`Aufwendungen für Glattstellungen ${jahr}`, geld(s.kosten), 'Abschnitt 2'],
    ...(o.gekauft.length ? [['Ergebnis gekaufter Optionen', geld(s.gekauft), 'Abschnitt 2']] : []),
    ['Dividenden', geld(s.dividenden), 'Abschnitt 3'], ['Zinsen und Wertpapierleihe', geld(s.zinsen), 'Abschnitt 4'], ['Zwischensumme', geld(zwischen), ''],
    ['Aktienverkäufe', geld(s.aktien), 'Abschnitt 5'], ['Anrechenbare Quellensteuer', geld(s.anrechenbar), 'Abschnitt 3'], ['Währungsergebnis (nicht in Anlage KAP übernommen)', geld(s.waehrung), 'Abschnitt 6']], 0), luft(),
  p(`Methode: Berechnung mit Refundex${meta.version ? ' ' + meta.version : ''} aus den Flex Querys ab ${de(m.beginn)}. Zuordnung nach FIFO, Umrechnung mit den Tageskursen von IBKR (fxRateToBase), Beträge einschließlich Gebühren. Gerundet wird erst bei der Ausgabe. Dadurch sind in den Summen Abweichungen von 0,01 EUR möglich.`));
  if (!m.warnungen.length) k.push(p(`Gegenprobe: Die errechneten Bestände an Aktien, Optionen und Fremdwährungen stimmen am ${bis} mit den Beständen des Brokers überein.`));
  if (meta.pwc !== undefined && meta.pwc !== null) k.push(p(`Die Summe aus Optionen, Dividenden, Zinsen und Aktienverkäufen beträgt laut PWC German Tax Report ${geld(meta.pwc)} EUR. Die Differenz zu dieser Berechnung beträgt ${geld(meta.pwc - zwischen - s.aktien)} EUR.`));

  const K = ['Kontrakt', 'Eröffnung', 'Schließung', 'Art', 'Menge', 'Prämie EUR', 'Kosten EUR', 'Ergebnis EUR'], w = [3600, 1500, 1500, 1500, 900, 1650, 1650, 1650], vj = 'früher';
  k.push(h('2. Optionen', true), p('Stillhaltergeschäfte: Prämien sind im Jahr der Vereinnahmung, Glattstellungskosten im Jahr der Zahlung erfasst. Bei Verfall und Andienung entstehen keine Kosten. Gleichartige Teilausführungen eines Tages sind zusammengefasst.'),
    h2(`2.1 Im Jahr ${jahr} eröffnet und geschlossen`));
  k.push(o.neu.length ? tab(w, 4, [K, ...o.neu.map(z => [z.name, de(z.auf), de(z.zu), z.art, stueck(z.m), geld(z.praemie), geld(z.kosten), geld(z.praemie + z.kosten)]),
    ['Summe', '', '', '', '', geld(summe(o.neu, z => z.praemie)), geld(summe(o.neu, z => z.kosten)), geld(summe(o.neu, z => z.praemie + z.kosten))]]) : p('Keine.'), luft(),
  h2(`2.2 Vor ${jahr} eröffnet, ${jahr} geschlossen`));
  k.push(...(o.alt.length ? [vor(`Die Prämien gehören zum Jahr der Eröffnung. Für ${jahr} zählen nur die Kosten.`), tab([3600, 1500, 1500, 1500, 900, 2400, 2400], 4, [['Kontrakt', 'Eröffnung', 'Schließung', 'Art', 'Menge', `Prämie ${vj} EUR`, `Kosten ${jahr} EUR`],
    ...o.alt.map(z => [z.name, de(z.auf), de(z.zu), z.art, stueck(z.m), geld(z.praemie), geld(z.kosten)]), ['Summe', '', '', '', '', geld(summe(o.alt, z => z.praemie)), geld(summe(o.alt, z => z.kosten))]])] : [p('Keine.')]), luft(),
  h2(`2.3 Am ${bis} offene Stillhalterpositionen`));
  const off = [...o.offenNeu, ...o.offenAlt];
  k.push(...(off.length ? [vor('Die Prämien gehören zum Jahr der Eröffnung. Spätere Glattstellungskosten gehören zum Jahr der Zahlung.'), tab([4500, 2000, 1200, 2500, 2500], 2, [['Kontrakt', 'Eröffnung', 'Menge', `Prämie ${jahr} EUR`, `Prämie ${vj} EUR`],
    ...off.map(z => [z.name, de(z.auf), stueck(z.m), z.auf.startsWith(jahr) ? geld(z.praemie) : '–', z.auf.startsWith(jahr) ? '–' : geld(z.praemie)]), ['Summe', '', '', geld(summe(o.offenNeu, z => z.praemie)), geld(summe(o.offenAlt, z => z.praemie))]])] : [p('Keine.')]));
  if (o.gekauft.length || o.long.length) k.push(luft(), h2('2.4 Gekaufte Optionen'), vor('Erlös abzüglich Kaufpreis nach FIFO im Jahr des Verkaufs. Bei Verfall ist der Kaufpreis der Verlust.'));
  if (o.gekauft.length) k.push(tab(w, 4, [['Kontrakt', 'Kauf', 'Ende', 'Art', 'Menge', 'Kaufpreis EUR', 'Erlös EUR', 'Ergebnis EUR'], ...o.gekauft.map(g => [g.name, de(g.auf), de(g.zu), g.art, stueck(g.m), geld(g.kosten), geld(g.erloes), geld(g.erloes + g.kosten)]),
    ['Summe', '', '', '', '', geld(summe(o.gekauft, g => g.kosten)), geld(summe(o.gekauft, g => g.erloes)), geld(s.gekauft)]]));
  if (o.long.length) k.push(p(`Am ${bis} im Bestand: ` + o.long.map(x => `${stueck(x.m)} × ${x.name} (gekauft ${de(x.auf)}, ${geld(-x.kosten)} EUR)`).join('; ') + '.'));

  k.push(h('3. Dividenden und Quellensteuer', true), vor('Mehrere Teilbuchungen eines Tages sind zusammengefasst. Die Quellensteuer ist nach Erstattungen angegeben, soweit diese in den geladenen Dateien stehen. Anrechenbar ist höchstens der Satz nach Doppelbesteuerungsabkommen, ohne Abkommen 25 % (§ 32d Abs. 5 EStG).' + (m.folgejahr ? '' : ` Spätere Erstattungen sind nicht enthalten, weil keine Flex Query für ${+jahr + 1} geladen ist.`)),
    m.dividenden.length ? tab([1500, 1500, 1200, 2000, 1500, 2000, 2100, 2100], 3, [['Wertpapier', 'Zahltag', 'Währung', 'Brutto', 'Kurs', 'Brutto EUR', 'Einbehalten EUR', 'Anrechenbar EUR'],
      ...m.dividenden.map(d => [d.name, de(d.datum), d.cur, geld(d.brutto), d.brutto ? fest(d.eur / d.brutto, 5) : '–', geld(d.eur), geld(d.einbehalten), geld(d.anrechenbar)]),
      ['Summe', '', '', '', '', geld(s.dividenden), geld(summe(m.dividenden, d => d.einbehalten)), geld(s.anrechenbar)]]) : p('Keine.'),
  h('4. Zinsen und Wertpapierleihe', true), m.zinsen.length ? tab([1800, 8500, 2200], 2, [['Datum', 'Bezeichnung', 'Betrag EUR'], ...m.zinsen.map(z => [de(z.datum), z.text, geld(z.eur)]), ['Summe', '', geld(s.zinsen)]]) : p('Keine.'),
  h('5. Aktien', true), h2(`5.1 Verkäufe ${jahr}`));
  k.push(aktien.verkaeufe.length ? tab([1700, 1700, 1700, 1700, 1500, 2000, 2000, 2000], 4, [['Wertpapier', 'Anschaffung', 'Verkauf', 'Art', 'Stück', 'Kosten EUR', 'Erlös EUR', 'Ergebnis EUR'],
    ...aktien.verkaeufe.map(v => [v.name, de(v.anschaffung), de(v.verkauf), v.art, stueck(v.m), geld(v.kosten), geld(v.erloes), v.kosten === null ? '–' : geld(v.erloes - v.kosten)]),
    ['Summe', '', '', '', '', geld(summe(aktien.verkaeufe, v => v.kosten)), geld(summe(aktien.verkaeufe, v => v.erloes)), geld(s.aktien)]]) : p(`${jahr} wurden keine Aktien verkauft.`), luft(),
  h2(`5.2 Bestand nach FIFO am ${bis}`), vor('Anschaffungsposten für spätere Verkäufe. Bei Andienung ist der Basispreis angesetzt; die Prämie ist gesondert in Abschnitt 2 erfasst.'));
  k.push(aktien.bestand.length ? tab([1700, 1800, 3200, 1700, 2000, 2300], 3, [['Wertpapier', 'Anschaffung', 'Art', 'Stück', 'Kosten EUR', 'Kosten je Stück EUR'],
    ...aktien.bestand.map(b => [b.name, de(b.datum), b.art, stueck(b.m), geld(b.kosten), b.kosten === null ? '–' : fest(b.kosten / b.m, 4)]), ['Summe', '', '', '', geld(summe(aktien.bestand, b => b.kosten)), '']]) : p('Kein Bestand.'), luft(), ...aktien.hinweise.map(t => p(t)),
  h('6. Währungsergebnisse nach FIFO', true), p('Jeder Abgang von Fremdwährung wird den ältesten Zugängen zugeordnet. Abgänge ohne Guthaben (Kontoüberziehung) sind nicht enthalten. Zugänge und Abgänge desselben Tages sind zusammengefasst. Über den steuerlichen Ansatz entscheidet der Steuerberater.'));
  const cur = Object.entries(m.waehrung.je); if (!cur.length) k.push(p('Keine.'));
  cur.forEach(([c, r], i) => k.push(h2(`6.${i + 1} ${c}`), tab([1800, 1800, 2200, 1900, 1900, 2100, 2100, 2000], 2, [['Abgang', 'Zugang', 'Betrag ' + c, 'Kurs Zugang', 'Kurs Abgang', 'Kosten EUR', 'Erlös EUR', 'Ergebnis EUR'],
    ...r.map(z => [de(z.ab), de(z.zu), geld(z.m), fest(z.kosten / z.m, 5), fest(z.erloes / z.m, 5), geld(z.kosten), geld(z.erloes), geld(z.erloes - z.kosten)]),
    ['Summe', '', '', '', '', geld(summe(r, z => z.kosten)), geld(summe(r, z => z.erloes)), geld(summe(r, z => z.erloes - z.kosten))]]), luft()));
  return new Document({ styles: { default: { document: { run: { font: F, size: 22 } } } }, sections: [{
    properties: { page: { size: { width: 11906, height: 16838, orientation: PageOrientation.LANDSCAPE }, margin: { top: 1134, bottom: 1000, left: 1440, right: 1440 } } },
    footers: { default: new Footer({ children: [new P({ alignment: AlignmentType.CENTER, children: [new T({ font: F, size: 20, children: [`FIFO-Dokumentation ${jahr} – Seite `, PageNumber.CURRENT, ' von ', PageNumber.TOTAL_PAGES] })] })] }) }, children: k }] });
}
