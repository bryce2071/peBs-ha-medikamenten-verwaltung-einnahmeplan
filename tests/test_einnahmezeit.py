"""Uhrzeit der Einnahme (jetzt, HH:MM, laut Plan), mehrere gemeinsam, Grund der Einnahme mit Auswahlliste und das
Protokoll der Einnahmen (ab 1.9.0). Alle Beispieldaten sind frei erfunden."""

from datetime import timedelta

import pytest
from conftest import dienst, einrichten, tablette, takt, zeit

from custom_components.pebs_medikamente import logik as L

PLAN_23 = {"art": "plan", "plan": [{"zeit": "23:00", "menge": 1}]}


def eintrag(kern, a, tag=8, uhr="08:00"):
    return kern.daten["einnahmen"][f"{a}|2026-12-{tag:02d}|{uhr}"]


def test_um_lesen():
    jetzt = zeit(8, 12)
    assert L.um_lesen("jetzt", jetzt=jetzt) == (jetzt, "")
    assert L.um_lesen("7:12", jetzt=jetzt, geplant=zeit(8, 7))[0] == zeit(8, 7, 12)
    # 23:00 geplant, nach Mitternacht genommen → Tag danach
    assert L.um_lesen("00:30", jetzt=jetzt, geplant=zeit(7, 23))[0] == zeit(8, 0, 30)
    assert "Zukunft" in L.um_lesen("13:00", jetzt=jetzt, geplant=zeit(8, 7))[1]
    assert "weit" in L.um_lesen("2026-12-01T08:00", jetzt=jetzt, geplant=zeit(8, 7))[1]
    assert "Uhrzeit" in L.um_lesen("abends", jetzt=jetzt)[1]


@pytest.mark.asyncio
async def test_gemeinsam_jetzt_und_um(hass):
    kern = await einrichten(hass)
    a1, a2 = await tablette(hass), await tablette(hass, name="Musterol 10 mg", pzn="")
    await takt(kern, bis=zeit(8, 8, 20))
    keys = [f"{a}|2026-12-08|08:00" for a in (a1, a2)]
    assert (await dienst(hass, "einnahme", keys=keys, status="genommen", um="jetzt"))["ok"]
    for a in (a1, a2):
        assert eintrag(kern, a)["um"].startswith("2026-12-08T08:20") and eintrag(kern, a)["um_art"] == "zeit"
        assert kern.daten["artikel"][a]["bestand"] == 29
    assert (await dienst(hass, "einnahme", keys=keys, status="genommen", um="08:05"))["ok"]
    assert eintrag(kern, a2)["um"].startswith("2026-12-08T08:05")
    assert kern.daten["artikel"][a2]["bestand"] == 29  # nur die Uhrzeit geändert
    # Zukunft: nichts wird geändert
    r = await dienst(hass, "einnahme", keys=keys, status="genommen", um="09:00")
    assert not r["ok"] and "Zukunft" in r["fehler"] and eintrag(kern, a1)["um"].startswith("2026-12-08T08:05")
    await dienst(hass, "einnahme", keys=keys, status="nicht")
    assert "um" not in eintrag(kern, a1) and kern.daten["artikel"][a1]["bestand"] == 30


@pytest.mark.asyncio
async def test_laut_plan_und_vorab(hass):
    kern = await einrichten(hass)
    a = await tablette(hass)
    await takt(kern, bis=zeit(8, 9))
    await dienst(hass, "einnahme", key=f"{a}|2026-12-08|08:00", status="genommen")
    assert eintrag(kern, a)["um"].startswith("2026-12-08T08:00") and eintrag(kern, a)["um_art"] == "plan"
    b = await tablette(hass, verbrauch=PLAN_23)
    key = f"{b}|2026-12-08|23:00"
    # Zukunft abgelehnt: kein Eintrag entsteht, der Zeitplan bleibt zuständig
    assert not (await dienst(hass, "einnahme", key=key, status="genommen", um="22:00"))["ok"]
    assert key not in kern.daten["einnahmen"]
    await dienst(hass, "einnahme", key=key, status="nicht")
    assert (await dienst(hass, "einnahme", key=key, status="zuruecksetzen"))["ok"]
    assert key not in kern.daten["einnahmen"]
    await dienst(hass, "einnahme", key=key, status="genommen")
    assert eintrag(kern, b, uhr="23:00")["um"].startswith("2026-12-08T09:00")
    assert kern.daten["artikel"][b]["bestand"] == 29


@pytest.mark.asyncio
async def test_grund_mit_auswahl_und_zeitraum(hass):
    kern = await einrichten(hass)
    a = await tablette(hass, ab="2026-12-08", bis="2026-12-10")
    await takt(kern, bis=zeit(9, 9))
    # nachträglich eingetragen: gilt ab „Ab“
    await dienst(hass, "artikel", aktion="aendern", id=a, grund="Zahnentzündung")
    assert eintrag(kern, a, 8)["grund"] == eintrag(kern, a, 9)["grund"] == "Zahnentzündung"
    await takt(kern, bis=zeit(12, 9))
    # später neue Kur mit anderem Grund: die alte behält ihren
    await takt(kern, bis=zeit(28, 7))
    await dienst(hass, "artikel", aktion="aendern", id=a, ab="2026-12-28", bis="2026-12-29", grund="Blasenentzündung")
    await takt(kern, bis=zeit(30, 9))
    r = await dienst(hass, "protokoll", tage=60)
    assert [(x["grund"], x["von"], x["bis"], x["anzahl"]) for x in r["anlaesse"]] == [
        ("Blasenentzündung", "2026-12-28", "2026-12-29", 2), ("Zahnentzündung", "2026-12-08", "2026-12-10", 3)]
    assert kern.ergebnis()["gruende"] == ["Blasenentzündung", "Zahnentzündung"]
    # gleiche Schreibweise, kein doppelter Eintrag; aus der Liste nehmen lässt Einnahmen unberührt
    await dienst(hass, "artikel", aktion="aendern", id=a, grund="zahnentzündung")
    assert kern.daten["artikel"][a]["grund"] == "Zahnentzündung" and len(kern.daten["gruende"]) == 2
    await dienst(hass, "einstellungen", grund_weg="Zahnentzündung")
    assert list(kern.daten["gruende"]) == ["Blasenentzündung"] and eintrag(kern, a, 8)["grund"] == "Zahnentzündung"


@pytest.mark.asyncio
async def test_nach_bedarf_mit_zeit_und_grund(hass):
    kern = await einrichten(hass)
    a = await tablette(hass, verbrauch={"art": "bedarf"})
    r = await dienst(hass, "buchen", artikel=a, art="verbraucht", menge=2, um="2026-12-07T09:30", grund="Kopfschmerzen")
    assert r["ok"] and kern.daten["artikel"][a]["bestand"] == 28
    assert not (await dienst(hass, "buchen", artikel=a, art="verbraucht", menge=1, um="2026-12-08T09:30"))["ok"]
    x = (await dienst(hass, "protokoll"))["eintraege"]
    assert [(y["um"][:16], y["menge"], y["grund"], y["plan"]) for y in x] == [
        ("2026-12-07T09:30", 2, "Kopfschmerzen", "")]
    await dienst(hass, "rueckgaengig", buchung=r["buchung"])
    assert (await dienst(hass, "protokoll"))["eintraege"] == []


def test_aufraeumen_behaelt_einnahmen_nach_bedarf():
    jetzt = zeit(8, 12)
    alt = L.iso(jetzt - timedelta(days=600))
    daten = {"einnahmen": {}, "gemeldet": {}, "serien": {}, "pruefen": {}, "rezepte": {},
             "buchungen": [{"id": "1", "z": alt}, {"id": "2", "z": alt, "um": alt}, {"id": "3", "z": L.iso(jetzt)}]}
    L.aufraeumen(daten, jetzt)
    assert [b["id"] for b in daten["buchungen"]] == ["2", "3"]
