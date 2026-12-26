"""Abstandsregeln (ab 1.10.0): Mindestabstand zur vorigen Einnahme desselben Wirkstoffs, nicht zu nah am Schlafengehen,
Nachrichten, Hinweise und Bestand. Alle Beispieldaten sind frei erfunden."""

import ha_attrappe
import pytest
from conftest import dienst, einrichten, tablette, takt, zeit

W = {"wirkstoff": "Beispielstoff"}
K = "2026-12-08"


def plan(uhr):
    return {"art": "plan", "plan": [{"zeit": uhr, "menge": 1}]}


async def aufbau(hass, handy=None, **mehr):
    ha_attrappe.UHR.stellen(zeit(8, 8))
    kern = await einrichten(hass)
    if handy:
        await dienst(hass, "einstellungen", notify=["mobile_app_testhandy"])
    a = await tablette(hass, verbrauch=plan("09:00"), **W)
    b = await tablette(hass, name="Beispielin 2 mg", pzn="", verbrauch=plan("15:00"),
                       **(W | {"abstand_h": 5, "schlaf_h": 7} | mehr))
    c = await tablette(hass, name="Musterol 10 mg", pzn="", verbrauch=plan("15:00"))
    await takt(kern, bis=zeit(8, 9))
    return kern, a, b, c


def x(kern, art, tag=8):
    from homeassistant.util import dt as dt_util
    return next(y for y in kern._heute(dt_util.now()) if y["artikel"] == art and y["datum"] == f"2026-12-{tag:02d}")


async def morgens(hass, kern, a, uhr, jetzt):
    await takt(kern, bis=jetzt)
    r = await dienst(hass, "einnahme", key=f"{a}|{K}|09:00", status="genommen", um=uhr)
    assert r["ok"], r


@pytest.mark.asyncio
async def test_wie_geplant(hass):
    kern, a, b, _c = await aufbau(hass)
    await morgens(hass, kern, a, "09:10", zeit(8, 9, 30))
    assert x(kern, b)["hinweis"] is None and kern.zaehler()["hinweise"] == []
    await takt(kern, bis=zeit(8, 15))
    assert kern.daten["einnahmen"][f"{b}|{K}|15:00"]["status"] == "auto"
    # unbestätigt und inzwischen zu spät
    await takt(kern, bis=zeit(8, 16))
    assert x(kern, b)["hinweis"] is None
    await takt(kern, bis=zeit(8, 16, 1))
    assert x(kern, b)["hinweis"]["art"] == "zu_spaet"
    await dienst(hass, "einnahme", key=f"{b}|{K}|15:00", status="genommen")
    assert kern.zaehler()["hinweise"] == []


@pytest.mark.asyncio
async def test_verschoben(hass, handy):
    kern, a, b, c = await aufbau(hass, handy)
    await morgens(hass, kern, a, "10:23", zeit(8, 10, 30))
    h = x(kern, b)["hinweis"]
    assert (h["art"], h["ab"], h["grenze"]) == ("verschoben", "15:23", "16:00")
    assert kern.zaehler()["hinweise"][0]["name"] == "Beispielin 2 mg"
    await takt(kern, bis=zeit(8, 15))
    assert f"{b}|{K}|15:00" not in kern.daten["einnahmen"] and kern.daten["artikel"][b]["bestand"] == 30
    n = handy.letzte()
    assert "Musterol" in n["message"] and "⏳ Beispielin 2 mg: erst ab 15:23 Uhr" in n["message"]
    await dienst(hass, "einnahme", key=f"{c}|{K}|15:00", status="genommen")
    anzahl = len(handy.nachrichten)
    await takt(kern, bis=zeit(8, 15, 22))
    assert len(handy.nachrichten) == anzahl and x(kern, b)["status"] == "geplant"
    await takt(kern, bis=zeit(8, 15, 23))
    n = handy.letzte()
    assert "15:23 Uhr" in n["title"] and "verschoben von 15:00 Uhr, spätestens 16:00" in n["message"]
    assert kern.daten["artikel"][b]["bestand"] == 29 and x(kern, b)["hinweis"]["text"].startswith("Jetzt möglich")
    # „Genommen“ in der Nachricht: verschobene, nicht geplante Uhrzeit
    from types import SimpleNamespace
    kern._aktion(SimpleNamespace(data={"action": handy.aktionen(n)[0]}))
    e = kern.daten["einnahmen"][f"{b}|{K}|15:00"]
    assert e["status"] == "genommen" and "T15:23" in e["um"] and not kern.zaehler()["hinweise"]


@pytest.mark.asyncio
async def test_spaeter_erinnern_bei_verschobener(hass, handy):
    from types import SimpleNamespace
    kern, a, b, c = await aufbau(hass, handy)
    await morgens(hass, kern, a, "10:23", zeit(8, 10, 30))
    await takt(kern, bis=zeit(8, 15))
    await dienst(hass, "einnahme", key=f"{c}|{K}|15:00", status="genommen")
    await takt(kern, bis=zeit(8, 15, 45))
    n = len(handy.nachrichten)
    kern._aktion(SimpleNamespace(data={"action": f"PEBSMED_SPAETER|{K}|15:00|person.max"}))
    await takt(kern, bis=zeit(8, 16, 1))
    assert len(handy.nachrichten) == n + 1 and "⛔ Beispielin 2 mg" in handy.letzte()["message"]


@pytest.mark.asyncio
async def test_auslassen_empfohlen(hass, handy):
    from types import SimpleNamespace
    kern, a, b, c = await aufbau(hass, handy)
    await morgens(hass, kern, a, "11:01", zeit(8, 11, 10))
    assert x(kern, b)["status"] == "geplant" and x(kern, b)["hinweis"]["art"] == "auslassen"
    await dienst(hass, "einnahme", key=f"{c}|{K}|15:00", status="genommen")
    await takt(kern, bis=zeit(8, 15))
    assert kern.daten["artikel"][b]["bestand"] == 30
    n = handy.letzte()
    assert "auslassen empfohlen" in n["title"] and [y.split("|")[0] for y in handy.aktionen(n)] == [
        "PEBSMED_AUS", "PEBSMED_DOCH"]
    await takt(kern, bis=zeit(8, 15, 5))
    assert len(kern.zaehler()["hinweise"]) == 1
    kern._aktion(SimpleNamespace(data={"action": handy.aktionen(n)[1]}))
    e = kern.daten["einnahmen"][f"{b}|{K}|15:00"]
    assert e["status"] == "genommen" and "T15:05" in e["um"] and kern.daten["artikel"][b]["bestand"] == 29
    assert not kern.zaehler()["hinweise"]


@pytest.mark.asyncio
async def test_auslassen_bestaetigt_bleibt(hass):
    kern, a, b, _c = await aufbau(hass)
    await morgens(hass, kern, a, "11:30", zeit(8, 11, 40))
    await takt(kern, bis=zeit(8, 15))
    await dienst(hass, "einnahme", key=f"{b}|{K}|15:00", status="nicht")
    assert not kern.zaehler()["hinweise"]
    await dienst(hass, "einnahme", key=f"{a}|{K}|09:00", status="genommen", um="09:00")
    await takt(kern, bis=zeit(8, 15, 10))
    e = kern.daten["einnahmen"][f"{b}|{K}|15:00"]
    assert e["status"] == "nicht" and "empfohlen" not in e and kern.daten["artikel"][b]["bestand"] == 30


@pytest.mark.asyncio
async def test_uhrzeit_nachgetragen_rechnet_neu(hass):
    kern, a, b, _c = await aufbau(hass)
    await takt(kern, bis=zeit(8, 15))
    assert kern.daten["artikel"][b]["bestand"] == 29  # morgens unbestätigt: gilt als 09:00
    await dienst(hass, "einnahme", key=f"{a}|{K}|09:00", status="genommen", um="10:40")
    assert x(kern, b)["hinweis"]["ab"] == "15:40" and x(kern, b)["status"] == "geplant"
    assert kern.daten["artikel"][b]["bestand"] == 30
    await dienst(hass, "einnahme", key=f"{a}|{K}|09:00", status="genommen", um="11:40")
    await takt(kern, bis=zeit(8, 15, 5))
    assert kern.daten["einnahmen"][f"{b}|{K}|15:00"].get("empfohlen") and kern.daten["artikel"][b]["bestand"] == 30
    await dienst(hass, "einnahme", key=f"{a}|{K}|09:00", status="nicht")
    await takt(kern, bis=zeit(8, 15, 6))
    e = kern.daten["einnahmen"][f"{b}|{K}|15:00"]
    assert e["status"] == "auto" and kern.daten["artikel"][b]["bestand"] == 29


@pytest.mark.asyncio
async def test_andere_person_anderer_wirkstoff_und_neustart(hass):
    kern, a, b, _c = await aufbau(hass, person="person.mia")
    await morgens(hass, kern, a, "11:30", zeit(8, 11, 40))
    assert x(kern, b)["hinweis"] is None
    await dienst(hass, "artikel", aktion="aendern", id=b, person="person.max")
    assert x(kern, b)["hinweis"]["art"] == "auslassen"
    await dienst(hass, "einstellungen", schlafenszeit="00:30")
    assert x(kern, b)["hinweis"]["art"] == "verschoben" and x(kern, b)["hinweis"]["grenze"] == "17:30"
    # Neustart nach der geplanten, vor der verschobenen Zeit (plan_bis steht schon auf 15:10)
    await takt(kern, bis=zeit(8, 15, 10))
    await takt(kern, bis=zeit(8, 17))
    assert "T16:30" in kern.daten["einnahmen"][f"{b}|{K}|15:00"]["zp"]
    assert sum(1 for y in kern.daten["buchungen"] if y["artikel"] == b and y["art"] == "einnahme") == 1


@pytest.mark.asyncio
async def test_eingaben(hass):
    kern, _a, b, _c = await aufbau(hass)
    assert not (await dienst(hass, "artikel", aktion="aendern", id=b, abstand_h="viel"))["ok"]
    assert not (await dienst(hass, "einstellungen", schlafenszeit="spät"))["ok"]
    assert (await dienst(hass, "artikel", aktion="aendern", id=b, abstand_h=None, schlaf_h=""))["ok"]
    assert kern.daten["artikel"][b]["abstand_h"] is None and kern.daten["artikel"][b]["schlaf_h"] is None
