"""Verlauf › Einnahmen & Verbrauch und Sortierung im Bestand (ab 1.23.0): Wechsel, Tagesmengen und Verbrauch aus
einem Sensor stehen neben den Einnahmen; der Bestand bekommt Angaben zum Sortieren. Alle Beispieldaten sind frei
erfunden."""

import json
import os
from datetime import timedelta

import pytest
from conftest import dienst, einrichten, tablette, takt, zeit

from custom_components.pebs_medikamente import logik as L


async def _aufbau(hass):
    kern = await einrichten(hass)
    med = await tablette(hass)
    r = await dienst(hass, "artikel", aktion="anlegen", name="Beispielset 9 mm", art="infusionsset", person="person.max",
                     bestand=10, verbrauch={"art": "intervall", "tage": 3, "menge": 1})
    assert r["ok"], r
    sets = r["id"]
    r = await dienst(hass, "artikel", aktion="anlegen", name="Beispielstreifen", art="teststreifen", person="person.max",
                     bestand=100, verbrauch={"art": "taeglich", "menge": 6})
    assert r["ok"], r
    return kern, med, sets, r["id"]


@pytest.mark.asyncio
async def test_verbrauch_steht_neben_den_einnahmen(hass):
    kern, med, sets, streifen = await _aufbau(hass)
    await takt(kern, bis=zeit(8, 8, 1))  # Einnahme 08:00 und Tagesmenge für den 8.
    r = await dienst(hass, "wechsel", artikel=sets)
    assert r["ok"], r
    r = await dienst(hass, "protokoll", tage=30)
    assert r["ok"]
    nach_typ = {}
    for x in r["eintraege"]:
        nach_typ.setdefault((x["typ"], x.get("wie", "")), []).append(x)
    assert [x["artikel"] for x in nach_typ[("einnahme", "")]] == [med]
    w = nach_typ[("verbrauch", "wechsel")][0]
    assert w["artikel"] == sets and w["uhr"] is True and w["auto"] is False and w["menge"] == 1
    assert w["datum"] == "2026-12-08" and w["um"].startswith("2026-12-08T08:01")
    t = nach_typ[("verbrauch", "taeglich")]
    assert {x["artikel"] for x in t} == {streifen} and all(x["uhr"] is False and x["auto"] for x in t)
    assert sum(x["menge"] for x in t) >= 6
    # neueste Tage zuerst
    tage = [x["datum"] for x in r["eintraege"]]
    assert tage == sorted(tage, reverse=True)
    # ohne Verbrauch wie bisher nur die Einnahmen; Filter nach Artikel gilt auch für den Verbrauch
    nur = await dienst(hass, "protokoll", tage=30, verbrauch=False)
    assert {x["typ"] for x in nur["eintraege"]} == {"einnahme"}
    eins = await dienst(hass, "protokoll", tage=30, artikel=sets)
    assert {x["artikel"] for x in eins["eintraege"]} == {sets}
    # zurückgenommen = nicht mehr im Verlauf
    b = next(b for b in kern.daten["buchungen"] if b["art"] == "wechsel")
    assert (await dienst(hass, "rueckgaengig", buchung=b["id"]))["ok"]
    r = await dienst(hass, "protokoll", tage=30)
    assert not [x for x in r["eintraege"] if x.get("wie") == "wechsel"]
    if os.environ.get("PEBS_BEISPIEL"):  # Daten für die Prüfung der Karte im Browser
        await dienst(hass, "wechsel", artikel=sets)
        with open(os.environ["PEBS_BEISPIEL"], "w", encoding="utf-8") as f:
            json.dump({"daten": kern.ergebnis(), "protokoll": await dienst(hass, "protokoll", tage=30)}, f, default=str)


def test_sensor_verbrauch_gilt_fuer_den_tag_davor():
    tz = zeit(1, 0).tzinfo
    daten = {"artikel": {"a1": {"id": "a1", "name": "Beispielinsulin", "einheit": "IE", "person": ""}}, "einnahmen": {},
             "buchungen": [
                 {"id": "b1", "z": L.iso(zeit(8, 0, 1)), "artikel": "a1", "art": "sensor", "menge": -41.5},  # alt, ohne Tag
                 {"id": "b2", "z": L.iso(zeit(9, 0, 1)), "artikel": "a1", "art": "sensor", "menge": -38, "tag": "2026-12-08"},
                 {"id": "b3", "z": L.iso(zeit(9, 7)), "artikel": "a1", "art": "zugang", "menge": 300},
                 {"id": "b4", "z": L.iso(zeit(9, 8)), "artikel": "a1", "art": "verbraucht", "menge": -1,
                  "um": L.iso(zeit(9, 8))},  # „Eingenommen“ steht schon bei den Einnahmen
                 {"id": "b5", "z": L.iso(zeit(9, 9)), "artikel": "a1", "art": "sensor", "menge": -5, "storniert": True}]}
    liste = L.verbrauch_protokoll(daten, tz=tz)
    assert [(x["key"], x["datum"], x["menge"], x["uhr"]) for x in liste] == [
        ("b2", "2026-12-08", 38, False), ("b1", "2026-12-07", 41.5, False)]
    assert [x["key"] for x in L.protokoll(daten, tz=tz)] == ["b4"]


def test_verbrauch_bleibt_so_lange_wie_die_einnahmen():
    jetzt = zeit(7, 12)
    alt = L.iso(jetzt - timedelta(days=L.BUCHUNGEN_TAGE + 50))
    uralt = L.iso(jetzt - timedelta(days=L.EINNAHMEN_TAGE + 5))
    daten = {"artikel": {}, "einnahmen": {}, "urlaub": {}, "gemeldet": {}, "serien": {}, "pruefen": {}, "packungen": {},
             "wdh": {}, "rezepte": {}, "gruende": {},
             "buchungen": [{"id": "u", "z": uralt, "art": "wechsel", "menge": -1},
                           {"id": "w", "z": alt, "art": "wechsel", "menge": -1},
                           {"id": "z", "z": alt, "art": "zugang", "menge": 5},
                           {"id": "n", "z": L.iso(jetzt), "art": "zugang", "menge": 5}]}
    L.aufraeumen(daten, jetzt)
    assert [b["id"] for b in daten["buchungen"]] == ["w", "n"]


@pytest.mark.asyncio
async def test_bestand_hat_angaben_zum_sortieren(hass):
    kern, med, sets, streifen = await _aufbau(hass)
    await takt(kern, bis=zeit(9, 10))
    assert (await dienst(hass, "buchen", artikel=sets, art="zugang", menge=10))["ok"]
    artikel = {a["id"]: a for a in kern.ergebnis()["artikel"]}
    assert [artikel[k]["nr"] for k in (med, sets, streifen)] == [0, 1, 2]  # Reihenfolge des Anlegens
    assert artikel[sets]["zugang_zuletzt"].startswith("2026-12-09T10:00")
    assert artikel[med]["zugang_zuletzt"] == "" and artikel[med]["reicht_bis"]
    assert L.zugang_zuletzt([{"artikel": "x", "art": "zugang", "menge": 5, "z": "2026-12-01T10:00:00", "storniert": True},
                             {"artikel": "x", "art": "korrektur", "menge": 5, "z": "2026-12-02T10:00:00"}]) == {}
