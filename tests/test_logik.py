"""Reine Logik: Artikel prüfen, Plan, Reichweite, Nachbestellen, Rezeptmenge und Zuordnung, Code auf der Packung,
Antwort von Claude. Alle Beispiele sind frei erfunden."""

from datetime import timedelta

from conftest import PZN_A, PZN_B, zeit

from custom_components.pebs_medikamente import logik as L

JETZT = zeit(7, 12)  # Montag, 7. Dezember 2026, 12:00


def artikel(**mehr):
    roh = {"name": "Beispielin 5 mg", "art": "medikament", "person": "person.max", "packung": 100, "bestand": 30,
           "verbrauch": {"art": "plan", "plan": [{"zeit": "08:00", "menge": 1}]}} | mehr
    a, fehler, _h = L.artikel_pruefen(roh, None, jetzt=JETZT)
    assert a is not None, fehler
    return a


def test_kleine_hilfen():
    assert L.zahl("2,5") == 2.5 and L.zahl("x") is None and L.zahl(-1, minimum=0) is None
    assert L.zahl_text(0.5) == "0,5" and L.zahl_text(2.0) == "2" and L.zahl_text(1.25) == "1,25"
    assert L.menge_text(1, "Tabletten") == "1 Tablette" and L.menge_text(2, "Tabletten") == "2 Tabletten"
    assert L.menge_text(0.5, "IE") == "0,5 IE"
    assert L.zeit_lesen("8:00") == "08:00" and L.zeit_lesen("25:00") == "" and L.zeit_lesen("7.30 Uhr") == "07:30"
    assert L.tage_lesen("Mo, Mi, Fr") == [0, 2, 4] and L.tage_lesen([]) == [] and L.tage_lesen(list(range(7))) == []
    assert L.datum("06/2028").isoformat() == "2028-06-30" and L.datum("31.12.26").isoformat() == "2026-12-31"
    assert L.datum("2026-02-30") is None
    assert L.datum_text("2026-12-08", JETZT.date()) == "morgen"
    assert L.datum_text("2026-12-12", JETZT.date()) == "Sa 12.12."


def test_pzn_pruefziffer():
    assert L.pzn_gueltig(PZN_A) and L.pzn_gueltig(PZN_B)
    assert not L.pzn_gueltig("12345679")
    assert L.pzn_liste(f"{PZN_A}, 1111, {PZN_A}") == [PZN_A]


def test_artikel_pruefen_und_fehler():
    a = artikel()
    assert a["einheit"] == "Tabletten" and a["bestand"] == 30 and a["erinnern"] is True
    assert a["plan_seit"] == L.iso(JETZT)
    _a, fehler, _h = L.artikel_pruefen({"name": ""}, None, jetzt=JETZT)
    assert "Namen" in fehler
    _a, fehler, _h = L.artikel_pruefen({"name": "X", "verbrauch": {"art": "plan", "plan": []}}, None, jetzt=JETZT)
    assert "Uhrzeit" in fehler
    _a, fehler, _h = L.artikel_pruefen({"name": "X", "person": "max"}, None, jetzt=JETZT)
    assert "Person" in fehler
    _a, _f, hinweise = L.artikel_pruefen({"name": "X", "pzn": "12345679"}, None, jetzt=JETZT)
    assert "PZN" in hinweise[0]
    # gleiche Uhrzeit zweimal: zusammengelegt
    plan, _f = L.plan_pruefen([{"zeit": "8:00", "menge": 1}, {"zeit": "08:00", "menge": "0,5"}])
    assert plan == [{"zeit": "08:00", "menge": 1.5, "tage": []}]


def test_aendern_nur_neuer_plan_zaehlt_ab_jetzt():
    a = artikel()
    spaeter = JETZT + timedelta(days=1)
    neu, _f, _h = L.artikel_pruefen({"notiz": "nach dem Essen"}, a, jetzt=spaeter)
    assert neu["plan_seit"] == a["plan_seit"]
    neu, _f, _h = L.artikel_pruefen({"verbrauch": {"art": "plan", "plan": [{"zeit": "09:00", "menge": 1}]}}, a,
                                    jetzt=spaeter)
    assert neu["plan_seit"] == L.iso(spaeter)


def test_kopie_fuer_andere_person_hat_eigenen_bestand():
    a = artikel()
    k = L.artikel_kopie(a, "person.mia", jetzt=JETZT)
    assert k["id"] != a["id"] and k["person"] == "person.mia" and k["bestand"] == 0
    assert k["verbrauch"] == a["verbrauch"] and k["name"] == a["name"]


def test_plan_termine_wochentage_und_ab_bis():
    a = artikel(verbrauch={"art": "plan", "plan": [{"zeit": "08:00", "menge": 1},
                                                     {"zeit": "20:00", "menge": 1, "tage": "Mo, Mi"}]},
                bis="2026-12-09")
    termine = L.plan_termine(a, JETZT, JETZT + timedelta(days=5))
    assert [z.strftime("%d. %H:%M") for z, _s in termine] == ["07. 20:00", "08. 08:00", "09. 08:00", "09. 20:00"]


def test_plan_faellig_nichts_rueckwirkend():
    a = artikel()
    # am Anlagetag um 12:00 angelegt: die 08:00-Einnahme zählt nicht
    assert L.plan_faellig(a, {}, bis_vorher=None, jetzt=JETZT) == []
    morgen = zeit(8, 8, 1)
    faellig = L.plan_faellig(a, {}, bis_vorher=JETZT, jetzt=morgen)
    assert [(k.split("|")[1:], s["menge"]) for k, _z, s in faellig] == [(["2026-12-08", "08:00"], 1.0)]
    # schon eingetragen: nicht noch einmal
    assert L.plan_faellig(a, {faellig[0][0]: {}}, bis_vorher=JETZT, jetzt=morgen) == []


def test_reichweite_plan():
    a = artikel(bestand=10)
    r = L.reichweite(a, jetzt=JETZT, vorlauf=14, knapp=5)
    # heute 08:00 ist vorbei: 10 Tabletten für 8.–17.12.
    assert r["reicht_bis"] == "2026-12-17" and r["tage"] == 10 and r["stand"] == "nachbestellen"
    assert r["nachbestellen_ab"] == "2026-12-03"
    r = L.reichweite(a, jetzt=JETZT, bestand=60, vorlauf=14, knapp=5)
    assert r["stand"] == "ok" and r["text"].startswith("reicht bis")
    r = L.reichweite(a, jetzt=JETZT, bestand=3, vorlauf=14, knapp=5)
    assert r["stand"] == "knapp" and r["tage"] == 3
    r = L.reichweite(a, jetzt=JETZT, bestand=0)
    assert r["stand"] == "leer"


def test_reichweite_plan_mit_ende():
    a = artikel(bestand=10, bis="2026-12-12")
    r = L.reichweite(a, jetzt=JETZT)
    assert r["stand"] == "ok" and "Planende" in r["text"]
    a = artikel(bestand=10, bis="2026-12-01")
    assert L.reichweite(a, jetzt=JETZT)["stand"] == "beendet"


def test_reichweite_taeglich_intervall_sensor_bedarf():
    a = artikel(art="teststreifen", einheit="Streifen", bestand=50, verbrauch={"art": "taeglich", "menge": 5})
    r = L.reichweite(a, jetzt=JETZT, vorlauf=7)
    assert r["tage"] == 10 and r["reicht_bis"] == "2026-12-17" and r["stand"] == "ok"
    s = artikel(art="cgm", einheit="Sensoren", bestand=2, verbrauch={"art": "intervall", "tage": 10, "menge": 1},
                letzter_wechsel="2026-12-05T09:00:00+01:00")
    r = L.reichweite(s, jetzt=JETZT, vorlauf=14)
    # nächster Wechsel 15.12., dann noch zwei Sensoren à 10 Tage
    assert r["naechster_wechsel"].startswith("2026-12-15") and r["reicht_bis"] == "2027-01-04"
    ende = zeit(19, 6)
    assert L.reichweite(s, jetzt=JETZT, ende=ende)["reicht_bis"] == "2027-01-08"
    leer = L.reichweite(s, jetzt=JETZT, bestand=0)
    assert leer["stand"] == "leer" and "nächster Wechsel" in leer["text"]
    i = artikel(art="insulin", einheit="IE", bestand=1000,
                verbrauch={"art": "sensor", "entity": "sensor.insulin_heute", "modus": "schnitt", "zuschlag": 10})
    r = L.reichweite(i, jetzt=JETZT, sensorwert="50")
    assert r["pro_tag"] == 55.0 and r["quelle"] == "sensor" and r["tage"] == 17
    b = artikel(art="lanzette", einheit="Lanzetten", bestand=10, verbrauch={"art": "bedarf"}, mindestbestand=20)
    r = L.reichweite(b, jetzt=JETZT)
    assert r["stand"] == "nachbestellen" and "Mindestbestand" in r["text"]
    b2 = artikel(art="lanzette", einheit="Lanzetten", bestand=10, verbrauch={"art": "bedarf"})
    assert L.reichweite(b2, jetzt=JETZT)["stand"] == "unbekannt"
    buchungen = [{"artikel": b2["id"], "art": "verbraucht", "menge": -15, "z": L.iso(JETZT - timedelta(days=30))},
                 {"artikel": b2["id"], "art": "verbraucht", "menge": -15, "z": L.iso(JETZT - timedelta(days=1))}]
    r = L.reichweite(b2, jetzt=JETZT, buchungen=buchungen)
    assert r["quelle"] == "verlauf" and r["tage"] == 10


def test_pausiert():
    a = artikel(pausiert=True)
    a["pausiert"] = True
    assert L.reichweite(a, jetzt=JETZT)["stand"] == "pausiert"
    assert L.plan_termine(a, JETZT, JETZT + timedelta(days=2)) == []


def test_wechsel_automatisch_und_von_hand():
    s = artikel(art="infusionsset", einheit="Sets", bestand=10,
                verbrauch={"art": "intervall", "tage": 3, "menge": 1}, letzter_wechsel="2026-12-01T18:00:00+01:00")
    faellig = L.intervall_faellig(s, JETZT)
    assert [z.strftime("%d. %H") for z in faellig] == ["04. 18"]
    auto = {"id": "b1", "artikel": s["id"], "art": "wechsel", "quelle": "automatisch", "z": L.iso(faellig[0]),
            "menge": -1}
    # zwei Tage später „gewechselt“: zu lange her → neu abbuchen
    assert L.wechsel_von_hand(s, [auto], JETZT + timedelta(days=1)) is None
    # kurz nach dem automatischen Wechsel: nur bestätigen
    assert L.wechsel_von_hand(s, [auto], faellig[0] + timedelta(hours=5)) is auto
    hand = {"id": "b2", "artikel": s["id"], "art": "wechsel", "quelle": "karte", "z": L.iso(JETZT), "menge": -1}
    assert L.wechsel_von_hand(s, [auto, hand], JETZT) is None
    s["bestand_entity"] = "sensor.dexcom_bestand"
    assert L.intervall_faellig(s, JETZT) == []


def test_taeglich_und_sensor_tage():
    t = artikel(art="teststreifen", einheit="Streifen", verbrauch={"art": "taeglich", "menge": 4})
    assert L.taeglich_faellig(t, JETZT) == []
    assert L.taeglich_faellig(t, zeit(9, 0, 1)) == ["2026-12-08", "2026-12-09"]
    i = artikel(art="insulin", einheit="IE", verbrauch={"art": "sensor", "entity": "sensor.insulin_heute"})
    # der Anlagetag zählt nicht (der eingetragene Bestand ist schon nach dem Verbrauch bis jetzt)
    assert L.sensor_merken(i, "30", JETZT)
    assert L.sensor_abschliessen(i, "2", zeit(8, 0, 1)) == []
    assert L.sensor_merken(i, "20", zeit(8, 10)) and L.sensor_merken(i, "40,5", zeit(8, 22))
    assert not L.sensor_merken(i, "3", zeit(8, 23))  # kleiner Wert am selben Tag zählt nicht
    assert L.sensor_abschliessen(i, "1", zeit(9, 0, 1)) == [("2026-12-08", 40.5)]
    assert L.sensor_abschliessen(i, "1", zeit(9, 0, 2)) == []  # nur einmal


def test_nachbestellen_meldungen():
    gemeldet = {}
    liste = [{"id": "a1", "stand": "nachbestellen"}, {"id": "a2", "stand": "ok"},
             {"id": "a3", "stand": "nachbestellen", "bestellt": "2026-12-06T10:00:00+01:00"}]
    neu, frei = L.nachbestell_meldungen(liste, gemeldet)
    assert [x["id"] for x in neu] == ["a1"] and frei == []
    gemeldet["nb:a1:nachbestellen"] = "x"
    neu, _frei = L.nachbestell_meldungen([{"id": "a1", "stand": "knapp"}], gemeldet)
    assert [x["id"] for x in neu] == ["a1"]
    gemeldet["nb:a1:knapp"] = "x"
    neu, frei = L.nachbestell_meldungen([{"id": "a1", "stand": "ok"}], gemeldet)
    assert neu == [] and sorted(frei) == ["nb:a1:knapp", "nb:a1:nachbestellen"]
    assert L.in_ruhezeit(zeit(7, 23), 22, 7) and not L.in_ruhezeit(zeit(7, 12), 22, 7)


def test_menge_lesen():
    assert L.menge_lesen("3 x 100 St") == {"packungen": 3, "je": 100, "einheit": "Stück", "norm": None}
    assert L.menge_lesen("N3")["norm"] == "N3"
    assert L.menge_lesen("5x3 ml") == {"packungen": 5, "je": 3, "einheit": "ml", "norm": None}
    assert L.menge_lesen("2 OP à 50 Stück")["packungen"] == 2
    assert L.menge_lesen("Beispielsensor G7 3 St")["je"] == 3  # „G7“ ist keine Menge
    assert L.menge_lesen("Beispielin 5 mg 100 Filmtabletten N3")["je"] == 100


def test_menge_umrechnen():
    tabl = {"einheit": "Tabletten", "packung": 98}
    assert L.menge_umrechnen(L.menge_lesen("3 x 100 St"), tabl) == 300
    assert L.menge_umrechnen(L.menge_lesen("N3"), tabl) == 98
    assert L.menge_umrechnen(L.menge_lesen("5x3 ml"), {"einheit": "IE"}) == 1500
    assert L.menge_umrechnen(L.menge_lesen("5x3 ml"), {"einheit": "IE", "konzentration": 200}) == 3000
    assert L.menge_umrechnen(L.menge_lesen("5x3 ml"), {"einheit": "Pens"}) == 5
    assert L.menge_umrechnen(L.menge_lesen(""), {"einheit": "Stück"}) is None


def test_rezept_zuordnen_person_staerke_eindeutig():
    personen = {"person.max": "Max Muster", "person.mia": "Mia Muster"}
    a = artikel()
    a10 = artikel(name="Beispielin 10 mg")
    mia = L.artikel_kopie(a, "person.mia", jetzt=JETZT)
    alle = [a, a10, mia]
    z = L.rezept_zuordnen({"medikament": "Beispielin 5 mg Filmtabletten", "menge": "100 St", "fuer": "Mia"}, alle,
                          personen)
    assert z["artikel"] == mia["id"] and z["menge"] == 100 and z["sicher"] and z["person"] == "person.mia"
    # ohne Person: zwei gleich gute Treffer (Max und Mia) → nicht sicher
    z = L.rezept_zuordnen({"medikament": "Beispielin 5 mg", "menge": "100 St"}, alle, personen)
    assert not z["sicher"] and set(z["vorschlaege"][:2]) == {a["id"], mia["id"]}
    # andere Stärke passt nicht
    z = L.rezept_zuordnen({"medikament": "Beispielin 20 mg", "menge": "100 St", "fuer": "Max"}, alle, personen)
    assert z["artikel"] == "" and not z["sicher"]
    # PZN schlägt alles
    a["pzn"] = [PZN_A]
    z = L.rezept_zuordnen({"medikament": "Irgendwas", "pzn": PZN_A, "menge": "N3"}, alle, personen)
    assert z["artikel"] == a["id"] and z["menge"] == 100 and z["sicher"]


def test_code_lesen_ifa_gs1_pzn():
    ifa = "[)>\x1e06\x1d9N111234567842\x1d1TCH4711\x1dD280600\x1dSABC123XYZ\x1e\x04"
    assert L.code_lesen(ifa) == {"pzn": PZN_A, "verfall": "2028-06-30", "charge": "CH4711",
                                 "seriennummer": "ABC123XYZ", "gtin": "", "format": "ifa"}
    # GS1 mit NTIN (04150 + PZN + Prüfziffer) und Seriennummer
    gs1 = "0104150123456782" + "17280115" + "10CH9\x1d" + "21SN77"
    c = L.code_lesen(gs1)
    assert c["pzn"] == PZN_A and c["verfall"] == "2028-01-15" and c["charge"] == "CH9" and c["seriennummer"] == "SN77"
    assert L.code_lesen(f"\x1d710{PZN_B}\x1d17300101")["pzn"] == PZN_B
    assert L.code_lesen(f"-{PZN_A}")["pzn"] == PZN_A
    assert L.code_lesen("Hallo")["pzn"] == ""
    assert L.scan_zuordnen({"pzn": PZN_A}, [{"id": "a1", "pzn": [PZN_A]}, {"id": "a2", "pzn": []}]) == ["a1"]


def test_antwort_von_claude_lesen():
    text = ("**Name:** Beispielin 5 mg Filmtabletten\n- Packungsgröße: 3 x 100 Stück\nWirkstoff: Beispielat\n"
            f"Stärke: 5 mg\nAnwendungsgebiet: Bluthochdruck\nPZN: {PZN_B}\n\nQuelle: Packungsbeilage")
    w = L.antwort_werte(text)
    assert w == {"name": "Beispielin 5 mg Filmtabletten", "packung": 300.0, "einheit": "Stück",
                 "wirkstoff": "Beispielat", "staerke": "5 mg", "zweck": "Bluthochdruck", "pzn": [PZN_B]}
    assert L.antwort_werte("Name: …\nPZN: unbekannt") == {}


def test_heute_liste_und_aufraeumen():
    a = artikel(verbrauch={"art": "plan", "plan": [{"zeit": "08:00", "menge": 1}, {"zeit": "20:00", "menge": 1}]})
    liste = L.heute_liste([a], {}, JETZT)
    # 08:00 heute lag vor dem Anlegen → fehlt; 20:00 geplant
    assert [(x["zeit"], x["status"]) for x in liste] == [("20:00", "geplant")]
    daten = {"einnahmen": {f"{a['id']}|2023-10-01|08:00": {}, f"{a['id']}|2026-12-06|08:00": {}},
             "buchungen": [{"z": "2025-01-01T00:00:00+01:00"}, {"z": L.iso(JETZT)}], "gemeldet": {}, "serien": {},
             "pruefen": {}, "rezepte": {}}
    L.aufraeumen(daten, JETZT)
    assert list(daten["einnahmen"]) == [f"{a['id']}|2026-12-06|08:00"] and len(daten["buchungen"]) == 1


def test_dexcom_sendung_im_assistenten():
    """Ab 1.30.0: „Was war in der Sendung?“ steht im peBs Assistenten – erfundene Sendungen."""
    lief = [{"id": "D1", "art": "unbekannt", "manuell": False, "aus": False, "zugestellt_am": "2026-12-20T10:00:00+01:00"},
            {"id": "D2", "art": "quartal", "manuell": False, "aus": False},
            {"id": "D3", "art": "unbekannt", "manuell": False, "aus": True},
            {"id": "D4", "art": "unbekannt", "manuell": False, "aus": False, "versendet": "2026-12-28T08:00:00+01:00"}]
    e = L.dexcom_lieferung_eintraege(lief, {"quartal_anzahl": 6, "modell_lieferung": "G7 15 Tage"})
    assert [x["id"] for x in e] == ["D4", "D1"] and "vom 20.12.2026" in e[1]["titel"]
    assert [f["wert"] for f in e[0]["felder"]] == ["quartal", 6, "G7 15 Tage"]
    assert L.dexcom_lieferung_auftrag({"id": "D1", "aktion": "ausblenden"}) == ({"id": "D1", "aktion": "ausblenden"}, "")
    auftrag, fehler = L.dexcom_lieferung_auftrag({"id": "D1", "aktion": "eintragen",
                                                 "werte": {"art": "ersatz", "anzahl": "1", "modell": "G7"}})
    assert not fehler and auftrag == {"id": "D1", "aktion": "speichern", "art": "ersatz", "anzahl": 1, "modell": "G7"}
    assert L.dexcom_lieferung_auftrag({"id": "D1", "aktion": "eintragen", "werte": {"art": "x"}})[1]
    # ab 1.30.1: nur Sendungen der letzten 60 Tage
    assert [x["id"] for x in L.dexcom_lieferung_eintraege(lief, {}, "2027-01-01")] == ["D4", "D1"]
    assert [x["id"] for x in L.dexcom_lieferung_eintraege(lief, {}, "2027-02-25")] == ["D4"]
    assert L.dexcom_lieferung_eintraege(lief, {}, "2027-06-01") == []


def test_belege_in_der_frage():
    """Ab 1.37.0: Sendung mit DHL-Mails, Link und Vergleich; Rezept mit Dokument und passenden Artikeln."""
    lief = [{"id": "D1", "art": "unbekannt", "zugestellt_am": "2026-12-20T10:00:00+01:00", "sendungsnr": "00 1/2",
             "dhl": [{"datum": "2026-12-19T08:00:00+01:00", "status": "unterwegs"}]},
            {"id": "D2", "art": "quartal", "anzahl": 9, "zugestellt_am": "2026-10-01T10:00:00+02:00"}]
    e = L.dexcom_lieferung_eintraege(lief, {})[0]
    namen = {z["name"]: z["wert"] for z in e["tabelle"]}
    assert namen["Mail von DHL am 19.12.2026, 08:00 Uhr"] == "unterwegs" and "9 Stück" in namen["Zum Vergleich: 01.10.2026"]
    assert e["quellen"][0]["url"].endswith("piececode=00%201%2F2")
    r = L.rezept_belege({"medikament": "Beispielin", "menge": "N1", "dokument": "d1", "paperless_id": "7"},
                        [("Beispielin (Mia)", {"bestand": 3, "einheit": "Tabletten"})])
    assert r["dokument"] == "d1" and r["paperless_id"] == 7 and len(r["tabelle"]) == 3
