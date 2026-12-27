"""Wiederholen (ab 1.14.0): unbeantwortete Einnahmen noch einmal melden, dann als Alarm. Beispieldaten sind frei erfunden."""

import pytest
from conftest import HANDY, dienst, einrichten, tablette, takt, zeit

G = "2026-12-08|08:00|person.max"


def klick(hass, art):
    hass.bus.async_fire("mobile_app_notification_action", {"action": f"PEBSMED_{art}|{G}"})


async def start(hass, **einst):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY], push_nachbestellen=False, **einst)
    a = await tablette(hass)
    await takt(kern, bis=zeit(8, 8))
    return kern, a


async def minuten(kern, von, bis, stunde=8):
    for m in range(von, bis + 1):
        await takt(kern, bis=zeit(8, stunde + m // 60, m % 60))


def kanaele(handy):
    return [n["data"].get("channel") for n in handy.nachrichten if n["message"] != "clear_notification"]


@pytest.mark.asyncio
async def test_ablauf_bis_zum_ende(hass, handy):
    kern, a = await start(hass)
    await minuten(kern, 1, 9)
    assert kanaele(handy) == ["Medikamente"]
    await minuten(kern, 10, 180)
    assert kanaele(handy) == ["Medikamente"] * 2 + ["alarm_stream"] * 5  # 10 … 60 Minuten
    assert handy.letzte()["title"] == "⏰ 💊 08:00 Uhr – Max Muster · noch offen"
    assert handy.aktionen()[0] == f"PEBSMED_OK|{G}"
    assert len({n["data"]["tag"] for n in handy.nachrichten}) == 1
    assert kern.daten["wdh"] == {} and kern.daten["artikel"][a]["bestand"] == 29  # nicht mehrfach abgebucht


@pytest.mark.asyncio
@pytest.mark.parametrize("art", ["OK", "NEIN"])
async def test_antwort_beendet(hass, handy, art):
    kern, _a = await start(hass)
    await minuten(kern, 1, 10)
    klick(hass, art)
    await minuten(kern, 11, 90)
    assert len(kanaele(handy)) == 2 and kern.daten["wdh"] == {}


@pytest.mark.asyncio
async def test_antwort_in_der_karte_beendet(hass, handy):
    kern, a = await start(hass)
    await dienst(hass, "einnahme", key=f"{a}|2026-12-08|08:00", status="genommen")
    await minuten(kern, 1, 90)
    assert len(kanaele(handy)) == 1


@pytest.mark.asyncio
async def test_spaeter_pausiert_und_beginnt_neu(hass, handy):
    kern, _a = await start(hass, spaeter_min=90)
    klick(hass, "SPAETER")
    await minuten(kern, 1, 89)
    assert len(kanaele(handy)) == 1
    await minuten(kern, 90, 99)
    assert kanaele(handy) == ["Medikamente"] * 2
    await minuten(kern, 100, 110)
    assert kanaele(handy) == ["Medikamente"] * 3 + ["alarm_stream"]


@pytest.mark.asyncio
async def test_einstellungen(hass, handy):
    kern, _a = await start(hass, wdh_min=20, wdh_dauer=40, wdh_alarm_ab=0)
    await minuten(kern, 1, 90)
    assert kanaele(handy) == ["Medikamente"] * 3
    assert not (await dienst(hass, "einstellungen", wdh_min=1))["ok"]


@pytest.mark.asyncio
async def test_abgeschaltet(hass, handy):
    kern, _a = await start(hass, wdh_an=False)
    await minuten(kern, 1, 90)
    assert len(kanaele(handy)) == 1


@pytest.mark.asyncio
async def test_spaeteste_uhrzeit_beendet(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY], push_nachbestellen=False)
    await tablette(hass, schlaf_h=7, verbrauch={"art": "plan", "plan": [{"zeit": "15:30", "menge": 1}]})
    await takt(kern, bis=zeit(8, 15, 30))
    await minuten(kern, 31, 120, stunde=15)
    assert len(kanaele(handy)) == 3  # 15:30, 15:40, 15:50 – ab 16:00 Uhr nicht mehr
    assert kern.daten["wdh"] == {}


@pytest.mark.asyncio
async def test_teilweise_beantwortet(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY], push_nachbestellen=False)
    a = await tablette(hass)
    await tablette(hass, name="Musterol 10 mg", pzn="")
    await takt(kern, bis=zeit(8, 8))
    await dienst(hass, "einnahme", key=f"{a}|2026-12-08|08:00", status="genommen")
    await minuten(kern, 1, 10)
    assert "Musterol" in handy.letzte()["message"] and "Beispielin" not in handy.letzte()["message"]


@pytest.mark.asyncio
async def test_testknopf_und_vorrat(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY])
    await dienst(hass, "test_push")
    await dienst(hass, "test_push", alarm=True)
    assert kanaele(handy) == ["Medikamente", "alarm_stream"]
    await tablette(hass, bestand=2)
    await takt(kern, bis=zeit(7, 12, 30))
    assert handy.letzte()["data"]["channel"] == "Medikamente Vorrat"
