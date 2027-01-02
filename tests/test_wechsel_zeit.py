"""Zeit eines Wechsels ändern und Wechsel aus einem Sensor übernehmen (ab 1.35.0). Alle Beispieldaten sind frei
erfunden."""

import pytest
from conftest import dienst, einrichten, takt, zeit

import ha_attrappe

SENSOR = "sensor.beispiel_reservoir_gewechselt"


async def _set(hass, **mehr):
    kern = await einrichten(hass)
    r = await dienst(hass, "artikel", aktion="anlegen", name="Beispielset 9 mm", art="infusionsset", person="person.max",
                     bestand=10, verbrauch={"art": "intervall", "tage": 3, "menge": 1, "automatisch": False, **mehr})
    assert r["ok"], r
    return kern, r["id"]


def _wechsel(kern, artikel):
    return [b for b in kern.daten["buchungen"] if b["artikel"] == artikel and b["art"] == "wechsel"
            and not b.get("storniert")]


@pytest.mark.asyncio
async def test_zeit_aendern_laesst_den_bestand_und_setzt_den_naechsten_wechsel(hass):
    kern, sid = await _set(hass)
    ha_attrappe.UHR.stellen(zeit(10, 0, 19))
    assert (await dienst(hass, "wechsel", artikel=sid))["ok"]
    a = kern.daten["artikel"][sid]
    b = _wechsel(kern, sid)[0]
    assert a["bestand"] == 9 and b["wann_art"] == "jetzt"
    r = await dienst(hass, "wechsel_aendern", buchung=b["id"], am=zeit(9, 15, 25).isoformat())
    assert r["ok"], r
    assert a["bestand"] == 9 and len(_wechsel(kern, sid)) == 1  # nichts gebucht, nichts abgezogen
    assert b["wann"].startswith("2026-12-09T15:25") and b["wann_art"] == "hand" and "09.12. 15:25" in b["text"]
    assert b["wann_vorher"].startswith("2026-12-10T00:19")
    assert a["letzter_wechsel"].startswith("2026-12-09T15:25")
    r = await dienst(hass, "protokoll", tage=30)
    w = [x for x in r["eintraege"] if x.get("wie") == "wechsel"][0]
    assert w["datum"] == "2026-12-09" and w["aenderbar"] and w["key"] == b["id"]
    # Zukunft und fremde Buchungen werden abgelehnt
    assert not (await dienst(hass, "wechsel_aendern", buchung=b["id"], am=zeit(11, 8).isoformat()))["ok"]
    assert not (await dienst(hass, "wechsel_aendern", buchung="gibtsnicht", am=zeit(9, 8).isoformat()))["ok"]


@pytest.mark.asyncio
async def test_aelteren_wechsel_aendern_laesst_den_letzten_stehen_und_rueckgaengig_stimmt(hass):
    kern, sid = await _set(hass)
    ha_attrappe.UHR.stellen(zeit(10, 8))
    await dienst(hass, "wechsel", artikel=sid)
    ha_attrappe.UHR.stellen(zeit(13, 8))
    await dienst(hass, "wechsel", artikel=sid)
    erster, zweiter = _wechsel(kern, sid)
    a = kern.daten["artikel"][sid]
    assert (await dienst(hass, "wechsel_aendern", buchung=erster["id"], am=zeit(9, 20).isoformat()))["ok"]
    assert a["letzter_wechsel"].startswith("2026-12-13T08:00")  # der letzte Wechsel zählt weiter
    assert zweiter["vorher"].startswith("2026-12-09T20:00")
    assert (await dienst(hass, "rueckgaengig", buchung=zweiter["id"]))["ok"]
    assert a["letzter_wechsel"].startswith("2026-12-09T20:00") and a["bestand"] == 9


@pytest.mark.asyncio
async def test_sensor_berichtigt_die_zeit_eines_angetippten_wechsels(hass):
    kern, sid = await _set(hass, wechsel_entity=SENSOR)
    ha_attrappe.UHR.stellen(zeit(10, 0, 19))
    await dienst(hass, "wechsel", artikel=sid)  # erst Stunden später angetippt
    hass.states.setzen(SENSOR, zeit(9, 15, 25).isoformat())
    await takt(kern, bis=zeit(10, 0, 25))
    a = kern.daten["artikel"][sid]
    b, = _wechsel(kern, sid)
    assert a["bestand"] == 9 and b["wann"].startswith("2026-12-09T15:25") and b["wann_art"] == "sensor"
    assert a["letzter_wechsel"].startswith("2026-12-09T15:25")
    await takt(kern, bis=zeit(10, 6))  # dieselbe Meldung wird nicht noch einmal verarbeitet
    assert len(_wechsel(kern, sid)) == 1 and a["bestand"] == 9


@pytest.mark.asyncio
async def test_sensor_bucht_einen_neuen_wechsel_nur_einmal(hass):
    kern, sid = await _set(hass, wechsel_entity=SENSOR)
    ha_attrappe.UHR.stellen(zeit(10, 8))
    await dienst(hass, "wechsel", artikel=sid, am=zeit(10, 7).isoformat())
    a = kern.daten["artikel"][sid]
    hass.states.setzen(SENSOR, zeit(13, 15, 25).isoformat())
    await takt(kern, bis=zeit(13, 16, 35))
    alt, neu = _wechsel(kern, sid)
    assert a["bestand"] == 8 and neu["quelle"] == "sensor" and neu["wann"].startswith("2026-12-13T15:25")
    assert a["letzter_wechsel"].startswith("2026-12-13T15:25") and neu["vorher"].startswith("2026-12-10T07:00")
    # „Gewechselt“ danach bestätigt nur und lässt die Zeit aus dem Sensor stehen
    ha_attrappe.UHR.stellen(zeit(13, 18))
    r = await dienst(hass, "wechsel", artikel=sid)
    assert r["ok"] and a["bestand"] == 8 and a["letzter_wechsel"].startswith("2026-12-13T15:25")
    # zurückgenommen kommt er nicht von selbst wieder
    assert (await dienst(hass, "rueckgaengig", buchung=neu["id"]))["ok"]
    await takt(kern, bis=zeit(13, 19))
    assert a["bestand"] == 9 and len(_wechsel(kern, sid)) == 1


@pytest.mark.asyncio
async def test_sensor_laesst_selbst_eingetragene_zeit_und_alte_meldungen_in_ruhe(hass):
    kern, sid = await _set(hass, wechsel_entity=SENSOR)
    ha_attrappe.UHR.stellen(zeit(10, 8))
    await dienst(hass, "wechsel", artikel=sid, am=zeit(10, 7).isoformat())  # Zeit selbst angegeben
    a = kern.daten["artikel"][sid]
    hass.states.setzen(SENSOR, zeit(10, 6, 50).isoformat())  # derselbe Wechsel, 10 Minuten daneben
    await takt(kern, bis=zeit(10, 9))
    assert a["bestand"] == 9 and a["letzter_wechsel"].startswith("2026-12-10T07:00")
    hass.states.setzen(SENSOR, zeit(7, 6).isoformat())  # älter als der letzte Wechsel
    await takt(kern, bis=zeit(10, 10))
    assert a["bestand"] == 9 and len(_wechsel(kern, sid)) == 1
    hass.states.setzen(SENSOR, "unknown")
    await takt(kern, bis=zeit(10, 11))
    assert a["bestand"] == 9


@pytest.mark.asyncio
async def test_sensor_zaehlt_ohne_rhythmus(hass):
    """Ab 1.35.1: vorzeitige und verspätete Wechsel zählen, kleine Berichtigungen des Sensors nicht doppelt."""
    kern, sid = await _set(hass, wechsel_entity=SENSOR)
    a = kern.daten["artikel"][sid]
    ha_attrappe.UHR.stellen(zeit(10, 8))
    await dienst(hass, "wechsel", artikel=sid)
    bestand = 9
    for gemeldet, neu in ((zeit(10, 7, 50), 0), (zeit(10, 20), 1), (zeit(10, 20, 10), 0), (zeit(11, 9), 1),
                          (zeit(18, 9), 1), (zeit(11, 9), 0)):
        hass.states.setzen(SENSOR, gemeldet.isoformat())
        await takt(kern, bis=max(ha_attrappe.UHR.now(), gemeldet.replace(minute=55)))
        bestand -= neu
        assert a["bestand"] == bestand, gemeldet
    assert a["letzter_wechsel"].startswith("2026-12-18T09:00")


@pytest.mark.asyncio
async def test_sehr_spaeter_tipp_ist_derselbe_wechsel(hass):
    kern, sid = await _set(hass, wechsel_entity=SENSOR)
    a = kern.daten["artikel"][sid]
    ha_attrappe.UHR.stellen(zeit(10, 8))
    await dienst(hass, "wechsel", artikel=sid)
    ha_attrappe.UHR.stellen(zeit(15, 8))
    await dienst(hass, "wechsel", artikel=sid)  # zwei Tage zu spät getippt
    hass.states.setzen(SENSOR, zeit(13, 9).isoformat())
    await takt(kern, bis=zeit(15, 9))
    assert a["bestand"] == 8 and a["letzter_wechsel"].startswith("2026-12-13T09:00")


@pytest.mark.asyncio
async def test_zusaetzlicher_wechsel_von_hand(hass):
    kern, sid = await _set(hass, wechsel_entity=SENSOR)
    a = kern.daten["artikel"][sid]
    ha_attrappe.UHR.stellen(zeit(8, 8))
    await dienst(hass, "wechsel", artikel=sid, am=zeit(8, 7).isoformat())
    hass.states.setzen(SENSOR, zeit(11, 15).isoformat())
    await takt(kern, bis=zeit(11, 16))
    assert a["bestand"] == 8
    r = await dienst(hass, "wechsel", artikel=sid, am=zeit(11, 13).isoformat())  # davor schon ein verstopftes Set
    assert r["ok"] and a["bestand"] == 7 and a["letzter_wechsel"].startswith("2026-12-11T15:00")
    b = _wechsel(kern, sid)[-1]
    assert (await dienst(hass, "rueckgaengig", buchung=b["id"]))["ok"]
    assert a["bestand"] == 8 and a["letzter_wechsel"].startswith("2026-12-11T15:00")
    await dienst(hass, "wechsel", artikel=sid, am=zeit(11, 15, 10).isoformat())  # derselbe: nur die Zeit
    assert a["bestand"] == 8 and a["letzter_wechsel"].startswith("2026-12-11T15:10")
