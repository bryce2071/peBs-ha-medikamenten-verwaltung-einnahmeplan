"""Verbrauch mit jedem Wechsel eines anderen Artikels (ab 1.36.0), z. B. Insulin je Reservoir. Daten frei erfunden."""

import pytest
from conftest import dienst, einrichten, takt, zeit

import ha_attrappe
from custom_components.pebs_medikamente import logik as L

SENSOR = "sensor.beispiel_reservoir_gewechselt"


async def _aufbau(hass, bestand=97, **mehr):
    kern = await einrichten(hass)
    r = await dienst(hass, "artikel", aktion="anlegen", name="Beispielreservoir", art="reservoir", person="person.max",
                     bestand=20, verbrauch={"art": "intervall", "tage": 3, "menge": 1, "automatisch": False,
                                            "wechsel_entity": SENSOR})
    res = r["id"]
    r = await dienst(hass, "artikel", aktion="anlegen", name="Beispielinsulin", art="insulin", person="person.max",
                     einheit="ml", packung=50, teil=10, teil_name="Flaschen", bestand=bestand,
                     verbrauch={"art": "folge", "artikel": res, "menge": 3, "rest_weg": True, **mehr})
    assert r["ok"], r
    return kern, res, r["id"]


def test_drei_fuellungen_je_flasche():
    a = {"teil": 10, "verbrauch": {"art": "folge", "menge": 3, "rest_weg": True}}
    b, schritte = 100.0, []
    while b > 70:
        m, _weg = L.folge_menge(a, b)
        schritte.append(m)
        b -= m
    assert schritte == [3, 3, 4] * 3 and b == 70
    assert L.folge_menge(a, 97) == (3, 0) and L.folge_menge(a, 94) == (4, 1)
    assert L.folge_menge(a, 92) == (5, 2)  # krumm gezählt: 2 ml reichen nicht, neue Flasche
    assert L.folge_anzahl(a, 97) == 29 and L.folge_anzahl(a, 2) == 0
    assert L.folge_menge(a | {"verbrauch": {"art": "folge", "menge": 3, "rest_weg": False}}, 94) == (3, 0)


@pytest.mark.asyncio
async def test_wechsel_bucht_insulin_mit_und_rueckgaengig_holt_es_zurueck(hass):
    kern, res, ins = await _aufbau(hass)
    d = kern.daten["artikel"]
    stand = []
    for tag in (9, 11, 15):  # kein fester Rhythmus
        hass.states.setzen(SENSOR, zeit(tag, 9).isoformat())
        await takt(kern, bis=zeit(tag, 12))
        await takt(kern, bis=zeit(tag, 13))
        stand.append((d[res]["bestand"], d[ins]["bestand"]))
    assert stand == [(19, 94), (18, 90), (17, 87)]
    w = [b for b in kern.daten["buchungen"] if b["art"] == "wechsel"][-1]
    f = [b for b in kern.daten["buchungen"] if b["art"] == "folge"][-1]
    assert f["zu"] == w["id"] and f["wann"] == w["wann"]
    assert (await dienst(hass, "wechsel_aendern", buchung=w["id"], am=zeit(15, 7).isoformat()))["ok"]
    assert f["wann"].startswith("2026-12-15T07:00") and d[ins]["bestand"] == 87
    assert (await dienst(hass, "rueckgaengig", buchung=w["id"]))["ok"]
    assert d[res]["bestand"] == 18 and d[ins]["bestand"] == 90
    r = await dienst(hass, "protokoll", tage=30)
    assert sum(x.get("wie") == "folge" for x in r["eintraege"]) == 2
    x = next(x for x in kern.ergebnis()["artikel"] if x["id"] == ins)
    assert x["wechsel_uebrig"] == 27 and x["reicht_bis"] and "Beispielreservoir" in x["verbrauch_text"]


@pytest.mark.asyncio
async def test_nach_dem_wechsel_gezaehlt_wird_nicht_doppelt_abgezogen(hass):
    kern, res, ins = await _aufbau(hass)
    ha_attrappe.UHR.stellen(zeit(10, 15))
    await dienst(hass, "buchen", artikel=ins, art="bestand", menge=94)
    hass.states.setzen(SENSOR, zeit(10, 9).isoformat())  # Meldung kommt erst nach dem Zählen
    await takt(kern, bis=zeit(10, 20))
    assert kern.daten["artikel"][ins]["bestand"] == 94 and kern.daten["artikel"][res]["bestand"] == 19


@pytest.mark.asyncio
async def test_pruefung_und_hand(hass):
    kern, res, ins = await _aufbau(hass)
    for falsch in (ins, "gibtsnicht", ""):
        assert not (await dienst(hass, "artikel", aktion="aendern", id=ins,
                                 verbrauch={"art": "folge", "artikel": falsch, "menge": 3}))["ok"]
    ha_attrappe.UHR.stellen(zeit(10, 15))
    assert (await dienst(hass, "wechsel", artikel=res))["ok"]
    assert kern.daten["artikel"][ins]["bestand"] == 94
    r = await dienst(hass, "artikel", aktion="kopieren", id=ins, person="person.mia")
    assert kern.daten["artikel"][r["id"]]["verbrauch"]["art"] == "bedarf"
    await dienst(hass, "artikel", aktion="entfernen", id=res)
    await takt(kern, bis=zeit(11, 9))
    assert kern.ergebnis()["artikel"]  # ohne den anderen Artikel läuft alles weiter
