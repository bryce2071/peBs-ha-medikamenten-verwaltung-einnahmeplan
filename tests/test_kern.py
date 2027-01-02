"""Ablauf in Home Assistant (mit Attrappen): Einrichten, Einnahmeplan mit Push und Knöpfen, Bestand je Person,
Wechsel, Tagesmenge, Sensor, Nachbestellen, Rezepte aus dem peBs Assistenten, Packung scannen, Rückgängig,
Einstellungen und Zugriff. Alle Beispieldaten sind frei erfunden."""

import pytest
from conftest import HANDY, PZN_A, Handy, dienst, einrichten, tablette, takt, zeit

import ha_attrappe


def artikel(kern, kennung):
    return kern.daten["artikel"][kennung]


def push_klick(hass, aktion):
    hass.bus.async_fire("mobile_app_notification_action", {"action": aktion})


@pytest.mark.asyncio
async def test_einrichten(hass):
    kern = await einrichten(hass)
    assert hass.services.has_service("pebs_medikamente", "artikel")
    assert any("pebs-medikamente-karte.js" in u for u in hass.extra_js)
    assert hass.panels["pebs-medikamente"]["webcomponent_name"] == "pebs-medikamente-panel"
    assert hass.states.get("sensor.pebs_medikamente_nachbestellen").state == "0"
    assert kern.ergebnis()["personen"] == [{"id": "person.max", "name": "Max Muster"},
                                           {"id": "person.mia", "name": "Mia Muster"}]


@pytest.mark.asyncio
async def test_ohne_seitenleiste(hass):
    await einrichten(hass, {"seitenleiste": False})
    assert hass.panels == {}


@pytest.mark.asyncio
async def test_anlegen_mit_anfangsbestand_und_kopie_fuer_andere_person(hass):
    kern = await einrichten(hass)
    a1 = await tablette(hass)
    assert artikel(kern, a1)["bestand"] == 30
    assert [(b["art"], b["menge"]) for b in kern.daten["buchungen"]] == [("anfang", 30)]
    r = await dienst(hass, "artikel", aktion="kopieren", id=a1, person="person.max")
    assert not r["ok"] and "andere Person" in r["fehler"]
    r = await dienst(hass, "artikel", aktion="kopieren", id=a1, person="person.mia")
    a2 = r["id"]
    assert artikel(kern, a2)["bestand"] == 0 and artikel(kern, a2)["person"] == "person.mia"
    await dienst(hass, "buchen", artikel=a2, art="zugang", packungen=1)
    # getrennte Bestände – nichts wird zusammengezählt
    assert artikel(kern, a1)["bestand"] == 30 and artikel(kern, a2)["bestand"] == 100


@pytest.mark.asyncio
async def test_einnahme_wird_abgebucht_und_gemeldet(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY])
    a1 = await tablette(hass)
    a2 = await tablette(hass, name="Musterol 10 mg", pzn="")
    await takt(kern, bis=zeit(8, 8, 0, ))
    assert artikel(kern, a1)["bestand"] == 29 and artikel(kern, a2)["bestand"] == 29
    # eine Nachricht für beide (gleiche Zeit, gleiche Person)
    assert len(handy.nachrichten) == 1
    n = handy.letzte()
    assert n["title"] == "💊 08:00 Uhr – Max Muster" and "Beispielin 5 mg: 1 Tablette" in n["message"]
    assert handy.aktionen() == ["PEBSMED_OK|2026-12-08|08:00|person.max", "URI",
                                "PEBSMED_SPAETER|2026-12-08|08:00|person.max"]
    # derselbe Takt noch einmal: nichts doppelt
    await takt(kern, bis=zeit(8, 8, 1))
    assert artikel(kern, a1)["bestand"] == 29 and len(handy.nachrichten) == 1
    push_klick(hass, "PEBSMED_OK|2026-12-08|08:00|person.max")
    assert {e["status"] for e in kern.daten["einnahmen"].values()} == {"genommen"}
    assert artikel(kern, a1)["bestand"] == 29


@pytest.mark.asyncio
async def test_nicht_genommen_bucht_zurueck_und_wieder_ab(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY])
    a1 = await tablette(hass)
    await takt(kern, bis=zeit(8, 8))
    assert handy.aktionen() == ["PEBSMED_OK|2026-12-08|08:00|person.max", "PEBSMED_NEIN|2026-12-08|08:00|person.max",
                                "PEBSMED_SPAETER|2026-12-08|08:00|person.max"]
    push_klick(hass, "PEBSMED_NEIN|2026-12-08|08:00|person.max")
    assert artikel(kern, a1)["bestand"] == 30
    key = f"{a1}|2026-12-08|08:00"
    r = await dienst(hass, "einnahme", key=key, status="genommen")
    assert r["ok"] and artikel(kern, a1)["bestand"] == 29
    r = await dienst(hass, "einnahme", key=key, status="nicht")
    assert artikel(kern, a1)["bestand"] == 30
    # in der Karte bestätigt → Benachrichtigung wird entfernt
    assert handy.letzte() == {"message": "clear_notification", "data": {"tag": "pebsmed_2026_12_08_08_00_person_max"}}


@pytest.mark.asyncio
async def test_vorab_genommen_und_zuruecksetzen(hass, handy):
    kern = await einrichten(hass)
    a1 = await tablette(hass, verbrauch={"art": "plan", "plan": [{"zeit": "20:00", "menge": 2}]})
    key = f"{a1}|2026-12-07|20:00"
    r = await dienst(hass, "einnahme", key=key, status="genommen")
    assert r["ok"] and artikel(kern, a1)["bestand"] == 28
    await takt(kern, bis=zeit(7, 20, 1))
    assert artikel(kern, a1)["bestand"] == 28  # nicht noch einmal
    r = await dienst(hass, "einnahme", key=f"{a1}|2026-12-08|20:00", status="zuruecksetzen")
    assert r["ok"]
    r = await dienst(hass, "einnahme", key=f"{a1}|2026-12-07|09:00", status="genommen")
    assert not r["ok"] and "Plan" in r["fehler"]


@pytest.mark.asyncio
async def test_spaeter_erinnern(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY], spaeter_min=15)
    await tablette(hass)
    await takt(kern, bis=zeit(8, 8))
    push_klick(hass, "PEBSMED_SPAETER|2026-12-08|08:00|person.max")
    await takt(kern, bis=zeit(8, 8, 10))
    assert len(handy.nachrichten) == 1
    await takt(kern, bis=zeit(8, 8, 16))
    assert len(handy.nachrichten) == 2 and handy.letzte()["title"].startswith("💊 08:00")


@pytest.mark.asyncio
async def test_neustart_bucht_nach_ohne_push_und_ohne_doppelt(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY])
    a1 = await tablette(hass)
    await takt(kern, bis=zeit(8, 8, 1))
    await kern.async_stop()
    # Home Assistant war bis zum 10. aus
    entry = hass.config_entries.liste[-1]
    entry.state = ha_attrappe.ConfigEntryState.NOT_LOADED
    kern2 = await einrichten(hass)
    assert artikel(kern2, a1)["bestand"] == 29
    await takt(kern2, bis=zeit(10, 12))
    assert artikel(kern2, a1)["bestand"] == 27  # 9. und 10. nachgebucht
    assert len(handy.nachrichten) == 1  # alte Einnahmen ohne Push


@pytest.mark.asyncio
async def test_wechsel_automatisch_mit_push_und_bestaetigen(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY])
    r = await dienst(hass, "artikel", aktion="anlegen", name="Beispielset", art="infusionsset", person="person.mia",
                     bestand=10, verbrauch={"art": "intervall", "tage": 3, "menge": 1},
                     letzter_wechsel="2026-12-05T18:00:00+01:00")
    s = r["id"]
    await takt(kern, bis=zeit(8, 18, 1))
    assert artikel(kern, s)["bestand"] == 9
    assert handy.letzte()["title"] == "Beispielset: Wechsel fällig – Mia Muster"
    assert handy.aktionen()[0] == f"PEBSMED_GEWECHSELT|{s}"
    push_klick(hass, f"PEBSMED_GEWECHSELT|{s}")
    assert artikel(kern, s)["bestand"] == 9  # nur bestätigt
    # früher gewechselt (Karte): wird abgebucht, Plan zählt ab jetzt
    ha_attrappe.UHR.stellen(zeit(10, 9))
    r = await dienst(hass, "wechsel", artikel=s)
    assert r["ok"] and "abgebucht" in r["hinweis"] and artikel(kern, s)["bestand"] == 8
    await takt(kern, bis=zeit(11, 18, 1))
    assert artikel(kern, s)["bestand"] == 8
    await takt(kern, bis=zeit(13, 9, 1))
    assert artikel(kern, s)["bestand"] == 7


@pytest.mark.asyncio
async def test_tagesmenge_und_sensor(hass):
    kern = await einrichten(hass)
    r = await dienst(hass, "artikel", aktion="anlegen", name="Beispielstreifen", art="teststreifen", bestand=100,
                     person="person.mia", verbrauch={"art": "taeglich", "menge": 6})
    t = r["id"]
    hass.states.setzen("sensor.insulin_heute", "12")
    r = await dienst(hass, "artikel", aktion="anlegen", name="Beispielinsulin", art="insulin", bestand=1000,
                     person="person.mia", verbrauch={"art": "sensor", "entity": "sensor.insulin_heute",
                                                     "zuschlag": 10})
    i = r["id"]
    await takt(kern, bis=zeit(8, 0, 1))
    assert artikel(kern, t)["bestand"] == 94
    hass.states.setzen("sensor.insulin_heute", "30")
    await takt(kern, bis=zeit(8, 12))
    hass.states.setzen("sensor.insulin_heute", "50")
    await takt(kern, bis=zeit(8, 23, 58))
    hass.states.setzen("sensor.insulin_heute", "0")
    await takt(kern, bis=zeit(9, 0, 1))
    assert artikel(kern, i)["bestand"] == 945  # 50 IE + 10 %
    assert artikel(kern, t)["bestand"] == 88


@pytest.mark.asyncio
async def test_verknuepfter_bestand_dexcom(hass):
    kern = await einrichten(hass)
    hass.states.setzen("sensor.dexcom_bestand", "8")
    hass.states.setzen("sensor.dexcom_sensor_ende", "2026-12-19T06:11:08+00:00")
    r = await dienst(hass, "artikel", aktion="anlegen", name="CGM-Sensor", art="cgm", person="person.max",
                     bestand_entity="sensor.dexcom_bestand",
                     verbrauch={"art": "intervall", "tage": 10, "menge": 1, "ende_entity": "sensor.dexcom_sensor_ende"})
    s = r["id"]
    assert artikel(kern, s)["verbrauch"]["automatisch"] is False
    a = next(x for x in kern.ergebnis()["artikel"] if x["id"] == s)
    assert a["bestand"] == 8 and a["reicht_bis"] == "2027-03-09" and a["stand"] == "ok"
    r = await dienst(hass, "buchen", artikel=s, art="zugang", menge=1)
    assert not r["ok"] and "sensor.dexcom_bestand" in r["fehler"]
    hass.states.setzen("sensor.dexcom_bestand", "unavailable")
    a = next(x for x in kern.ergebnis()["artikel"] if x["id"] == s)
    assert a["stand"] == "unbekannt"


@pytest.mark.asyncio
async def test_nachbestellen_push_einmal_ruhezeit_und_bestellt(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY], vorlauf=14, knapp=5)
    a1 = await tablette(hass, bestand=10)
    ha_attrappe.UHR.stellen(zeit(7, 23))  # Ruhezeit
    kern._letzte_pruefung = None  # noqa: SLF001
    await takt(kern)
    assert handy.nachrichten == []
    kern._letzte_pruefung = None  # noqa: SLF001
    await takt(kern, bis=zeit(8, 7, 30))
    assert handy.letzte()["title"] == "Medikamente nachbestellen"
    assert handy.aktionen() == [f"PEBSMED_BESTELLT|{a1}", "URI"]
    anzahl = len(handy.nachrichten)
    kern._letzte_pruefung = None  # noqa: SLF001
    await takt(kern, bis=zeit(8, 7, 45))
    assert len(handy.nachrichten) == anzahl
    push_klick(hass, f"PEBSMED_BESTELLT|{a1}")
    assert artikel(kern, a1)["bestellt"]
    assert hass.states.get("sensor.pebs_medikamente_nachbestellen").state == "1"
    # Zugang: bestellt erledigt, Meldung wieder frei
    await dienst(hass, "buchen", artikel=a1, art="zugang", packungen=1)
    assert artikel(kern, a1)["bestellt"] == ""
    kern._letzte_pruefung = None  # noqa: SLF001
    await takt(kern, bis=zeit(8, 9))
    assert not any(k.startswith(f"nb:{a1}") for k in kern.daten["gemeldet"])


@pytest.mark.asyncio
async def test_rezept_eingeloest_wird_gebucht_und_zurueckgenommen(hass):
    kern = await einrichten(hass)
    a1 = await tablette(hass)
    a2 = (await dienst(hass, "artikel", aktion="kopieren", id=a1, person="person.mia"))["id"]
    r = await dienst(hass, "rezept", id="r1", status="eingeloest", medikament="Beispielin 5 mg Filmtabletten",
                     menge="N3", fuer="Mia Muster")
    assert r["gebucht"] and r["artikel"] == a2
    assert r["text"] == "Im Bestand: +100 Tabletten Beispielin 5 mg (Mia Muster)"
    assert artikel(kern, a2)["bestand"] == 100 and artikel(kern, a1)["bestand"] == 30
    # derselbe Aufruf noch einmal: nicht doppelt
    r = await dienst(hass, "rezept", id="r1", status="eingeloest", medikament="Beispielin 5 mg", menge="N3",
                     fuer="Mia")
    assert r["gebucht"] and artikel(kern, a2)["bestand"] == 100
    r = await dienst(hass, "rezept", id="r1", status="offen")
    assert "zurückgenommen" in r["text"] and artikel(kern, a2)["bestand"] == 0


@pytest.mark.asyncio
async def test_rezept_unklar_zum_pruefen(hass):
    kern = await einrichten(hass)
    a1 = await tablette(hass)
    await dienst(hass, "artikel", aktion="kopieren", id=a1, person="person.mia")
    r = await dienst(hass, "rezept", id="r2", status="eingeloest", medikament="Beispielin 5 mg", menge="100 St")
    assert not r["gebucht"] and r["pruefen"]
    assert hass.states.get("sensor.pebs_medikamente_zu_pruefen").state == "1"
    pr = r["pruefen"]
    r = await dienst(hass, "pruefen", id=pr, aktion="buchen", artikel=a1)
    assert r["ok"] and artikel(kern, a1)["bestand"] == 130
    assert kern.daten["pruefen"] == {} and kern.daten["rezepte"]["r2"]["buchung"]
    # zurück auf offen: Zugang wird zurückgenommen
    await dienst(hass, "rezept", id="r2", status="offen")
    assert artikel(kern, a1)["bestand"] == 30
    r = await dienst(hass, "rezept", id="r3", status="eingeloest", medikament="Ganz anderes Mittel", menge="20 St")
    assert not r["gebucht"]
    await dienst(hass, "pruefen", id=r["pruefen"], aktion="verwerfen")
    assert kern.daten["pruefen"] == {} and kern.daten["rezepte"]["r3"]["verworfen"]


@pytest.mark.asyncio
async def test_scan_und_zugang_mit_seriennummer(hass):
    kern = await einrichten(hass)
    a1 = await tablette(hass)
    code = "[)>\x1e06\x1d9N111234567842\x1d1TCH4711\x1dD280600\x1dSABC123XYZ\x1e\x04"
    r = await dienst(hass, "scan", text=code)
    assert r["ok"] and r["treffer"] == [a1] and r["code"]["verfall"] == "2028-06-30" and r["doppelt"] is None
    r = await dienst(hass, "buchen", artikel=a1, art="zugang", packungen=1, verfall="2028-06-30", charge="CH4711",
                     seriennummer="ABC123XYZ", pzn=PZN_A)
    assert r["ok"] and artikel(kern, a1)["bestand"] == 130 and artikel(kern, a1)["verfall"] == "2028-06-30"
    r = await dienst(hass, "scan", text=code)
    assert r["doppelt"]["artikel"] == a1
    r = await dienst(hass, "buchen", artikel=a1, art="zugang", packungen=1, seriennummer="ABC123XYZ")
    assert not r["ok"] and "schon gebucht" in r["fehler"]
    r = await dienst(hass, "scan", text="Hallo")
    assert not r["ok"]


@pytest.mark.asyncio
async def test_bestand_zaehlen_verbraucht_und_rueckgaengig(hass):
    kern = await einrichten(hass)
    a1 = await tablette(hass)
    r = await dienst(hass, "buchen", artikel=a1, art="bestand", menge=25)
    assert r["ok"] and artikel(kern, a1)["bestand"] == 25
    b = kern.daten["buchungen"][-1]
    assert b["menge"] == -5 and b["text"] == "Gezählt: 25 Tabletten"
    r = await dienst(hass, "buchen", artikel=a1, art="verbraucht", menge=2)
    assert artikel(kern, a1)["bestand"] == 23
    r = await dienst(hass, "rueckgaengig", buchung=kern.daten["buchungen"][-1]["id"])
    assert r["ok"] and artikel(kern, a1)["bestand"] == 25
    r = await dienst(hass, "rueckgaengig", buchung=kern.daten["buchungen"][-2]["id"])
    assert not r["ok"]  # schon zurückgenommen
    r = await dienst(hass, "buchen", artikel=a1, art="zugang", packungen=2)
    assert artikel(kern, a1)["bestand"] == 225
    r = await dienst(hass, "buchen", artikel=a1, art="zugang")
    assert not r["ok"]


@pytest.mark.asyncio
async def test_pausieren_entfernen_und_liste(hass):
    kern = await einrichten(hass)
    a1 = await tablette(hass)
    await dienst(hass, "artikel", aktion="pausieren", id=a1)
    await takt(kern, bis=zeit(9, 9))
    assert artikel(kern, a1)["bestand"] == 30
    await dienst(hass, "artikel", aktion="fortsetzen", id=a1)
    await takt(kern, bis=zeit(10, 9))
    assert artikel(kern, a1)["bestand"] == 29  # nur der 10., nichts für die Pause
    r = await dienst(hass, "liste")
    assert r["artikel"][0]["name"] == "Beispielin 5 mg" and r["artikel"][0]["person"] == "Max Muster"
    await dienst(hass, "artikel", aktion="entfernen", id=a1)
    assert kern.daten["artikel"] == {} and kern.daten["buchungen"] == [] and kern.daten["einnahmen"] == {}


@pytest.mark.asyncio
async def test_ergebnis_fuer_die_karte(hass, handy):
    kern = await einrichten(hass)
    a1 = await tablette(hass, verbrauch={"art": "plan", "plan": [{"zeit": "08:00", "menge": 1},
                                                                 {"zeit": "20:00", "menge": 1}]})
    hass.states.setzen("sensor.pebs_assistent_rezepte", "1", {"rezepte": [
        {"medikament": "Beispielin 5 mg", "einloesbar_bis": "2026-12-30", "tage": 23, "stand": "offen", "fuer": ""}]})
    e = kern.ergebnis()
    a = e["artikel"][0]
    assert a["id"] == a1 and a["bestand_text"] == "30 Tabletten" and a["person_name"] == "Max Muster"
    assert a["verbrauch_text"] == "08:00 1 Tablette · 20:00 1 Tablette"
    assert [(x["zeit"], x["status"]) for x in e["heute"]] == [("20:00", "geplant")]
    assert e["notify_dienste"] == [HANDY] and e["rezepte_offen"][0]["medikament"] == "Beispielin 5 mg"
    assert e["buchungen"][0]["art"] == "anfang" and e["buchungen"][0]["rueckgaengig"]
    st = hass.states.get("sensor.pebs_medikamente_naechste_einnahme")
    assert st.state.startswith("2026-12-07 20:00")


@pytest.mark.asyncio
async def test_einstellungen_und_zugriff(hass):
    kern = await einrichten(hass)
    r = await dienst(hass, "einstellungen", notify=["notify.mobile_app_a", "mobile_app_a", "kaputt!"], ruhe_von=21)
    assert r["ok"] and kern.einst["notify"] == ["mobile_app_a"] and kern.einst["ruhe_von"] == 21
    r = await dienst(hass, "einstellungen", vorlauf=500)
    assert not r["ok"]
    r = await dienst(hass, "test_push")
    assert not r["ok"]  # das Handy gibt es nicht
    Handy(hass, "mobile_app_a")
    assert (await dienst(hass, "test_push"))["ok"]
    with pytest.raises(ha_attrappe.Unauthorized):
        await dienst(hass, "einstellungen", user_id="kind", nur_admins=True)
    await dienst(hass, "einstellungen", user_id="admin", nur_admins=True)
    with pytest.raises(ha_attrappe.Unauthorized):
        await dienst(hass, "liste", user_id="kind")
    assert (await dienst(hass, "liste"))["ok"]  # Automationen und andere Integrationen ohne Benutzer


@pytest.mark.asyncio
async def test_angaben_aus_claudes_antwort(hass):
    kern = await einrichten(hass)
    r = await dienst(hass, "artikel", aktion="anlegen", name="Beispielin", art="medikament", person="person.max")
    a1 = r["id"]
    text = ("Name: Beispielin 5 mg\nPackungsgröße: 100 Filmtabletten\nWirkstoff: Beispielat\nStärke: 5 mg\n"
            f"Anwendungsgebiet: Bluthochdruck\nPZN: {PZN_A}\n\nQuelle: Packungsbeilage")
    r = await dienst(hass, "artikel", aktion="antwort", id=a1, text=text)
    assert r["ok"] and r["uebernommen"] == ["Packungsgröße", "Wirkstoff", "Stärke", "Anwendungsgebiet", "PZN"]
    a = artikel(kern, a1)
    assert a["packung"] == 100 and a["zweck"] == "Bluthochdruck" and a["pzn"] == [PZN_A] and a["einheit"] == "Tabletten"
    assert a["name"] == "Beispielin"  # der Name bleibt, wie er ist
    r = await dienst(hass, "artikel", aktion="antwort", id=a1, text=text)
    assert not r["ok"]
    assert "Packungsgröße" in kern.ergebnis()["nachschlagen_text"]


@pytest.mark.asyncio
async def test_rezept_fuer_wen_im_assistenten(hass):
    """Ab 1.31.0: Unklare Rezepte stehen unter „Zu entscheiden“ – der Artikel trägt die Person."""
    kern = await einrichten(hass)
    a1 = await tablette(hass)
    a2 = (await dienst(hass, "artikel", aktion="kopieren", id=a1, person="person.mia"))["id"]
    pr = (await dienst(hass, "rezept", id="r5", status="eingeloest", medikament="Beispielin 5 mg", menge="100 St",
                       dokument="d77", paperless_id=7))["pruefen"]
    g = next(x for x in (await dienst(hass, "assistent_offen"))["gruppen"] if x["key"] == "rezepte")
    assert g["eintraege"][0]["dokument"] == "d77" and g["eintraege"][0]["tabelle"]  # ab 1.37.0
    assert [e["id"] for e in g["eintraege"]] == [pr]
    e = g["eintraege"][0]
    assert "keine Person" in e["hinweis"]
    namen = [o["name"] for o in e["felder"][0]["optionen"]]
    assert any("Mia Muster" in n for n in namen)
    r = await dienst(hass, "assistent_entscheiden", gruppe="rezepte", id=pr, aktion="buchen", werte={})
    assert not r["ok"]
    r = await dienst(hass, "assistent_entscheiden", gruppe="rezepte", id=pr, aktion="buchen", werte={"artikel": a2})
    assert r["ok"] and "Mia Muster" in r["text"] and artikel(kern, a2)["bestand"] == 100
    g = next(x for x in (await dienst(hass, "assistent_offen"))["gruppen"] if x["key"] == "rezepte")
    assert g["eintraege"] == []
    pr = (await dienst(hass, "rezept", id="r6", status="eingeloest", medikament="Ganz anderes Mittel", menge="20 St"))["pruefen"]
    r = await dienst(hass, "assistent_entscheiden", gruppe="rezepte", id=pr, aktion="verwerfen")
    assert r["ok"] and kern.daten["rezepte"]["r6"]["verworfen"]
