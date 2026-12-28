"""Urlaubszeiten (ab 1.17.0): befristet andere Einnahmezeiten. Beispieldaten sind frei erfunden."""

from datetime import timedelta

import pytest
from conftest import HANDY, dienst, einrichten, tablette, takt, zeit

P = "person.max"


def plan(*zeilen):
    return {"art": "plan", "plan": [{"zeit": z, "menge": 1, "tage": t} for z, t in zeilen]}


def tage(kern, a):
    """Einnahmen eines Artikels: [(Tag, Uhrzeit)]"""
    return sorted(tuple(k.split("|")[1:]) for k in kern.daten["einnahmen"] if k.startswith(a))


async def laufen(kern, von, bis, schritt=15):
    while von <= bis:
        await takt(kern, bis=von)
        von += timedelta(minutes=schritt)


async def urlaub(hass, **mehr):
    return await dienst(hass, "urlaub", **({"person": P, "zeiten": {"morgens": "10:00", "mittags": "16:00"}} | mehr))


@pytest.mark.asyncio
async def test_zeitraum_und_danach_wieder_normal(hass, handy):
    """Mo 7.12. 12:00 gespeichert, ab Di für 2 Tage; Wochentagszeiten, jede Dosis genau einmal."""
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY], push_nachbestellen=False, wdh_an=False)
    a = await tablette(hass, verbrauch=plan(("07:00", [0, 1, 2, 3, 4]), ("09:00", [5, 6]), ("12:30", [])))
    r = await urlaub(hass, von="2026-12-08", tage=2)
    assert r["ok"] and r["bis"] == "2026-12-09", r
    await laufen(kern, zeit(7, 12, 15), zeit(10, 23))
    assert tage(kern, a) == [("2026-12-07", "12:30"), ("2026-12-08", "10:00"), ("2026-12-08", "16:00"),
                             ("2026-12-09", "10:00"), ("2026-12-09", "16:00"), ("2026-12-10", "07:00"),
                             ("2026-12-10", "12:30")]
    assert kern.daten["artikel"][a]["bestand"] == 23
    assert len(handy.nachrichten) == 7
    assert kern.ergebnis()["urlaub"] == []


@pytest.mark.asyncio
async def test_abstand_in_der_tageszeit_bleibt(hass):
    kern = await einrichten(hass)
    a = await tablette(hass, verbrauch=plan(("06:30", [])))
    b = await tablette(hass, name="Musterol 10 mg", pzn="", verbrauch=plan(("07:15", [])))
    assert (await urlaub(hass, von="2026-12-08", bis="2026-12-09"))["ok"]
    u = kern.ergebnis()["urlaub"][0]
    assert u["zeilen"] == {a: {"0": ["10:00"]}, b: {"0": ["10:45"]}} and not u["laeuft"]
    await dienst(hass, "artikel", aktion="pausieren", id=a)  # Basis bleibt: b rückt nicht vor
    await laufen(kern, zeit(8, 4), zeit(8, 23))
    assert tage(kern, b) == [("2026-12-08", "10:45")]


@pytest.mark.asyncio
async def test_heute_beginnen_nichts_doppelt(hass):
    kern = await einrichten(hass)
    await takt(kern, bis=zeit(8, 6))
    a = await tablette(hass, verbrauch=plan(("07:00", []), ("12:30", [])))
    await laufen(kern, zeit(8, 6), zeit(8, 8))
    assert (await urlaub(hass, tage=1))["ok"]
    assert [(x["zeit"], x["sonst"]) for x in kern.ergebnis()["heute"]] == [("07:00", ""), ("16:00", "12:30")]
    await laufen(kern, zeit(8, 8), zeit(8, 23))
    assert tage(kern, a) == [("2026-12-08", "07:00"), ("2026-12-08", "16:00")]
    # am Tag danach steht gestern Verschobenes unverändert zum Nachtragen da
    await takt(kern, bis=zeit(9, 5))
    assert [(x["datum"], x["zeit"]) for x in kern.ergebnis()["heute"]][:2] == [
        ("2026-12-08", "07:00"), ("2026-12-08", "16:00")]


@pytest.mark.asyncio
async def test_aendern_und_beenden_waehrend_des_urlaubs(hass):
    kern = await einrichten(hass)
    a = await tablette(hass, verbrauch=plan(("07:00", []), ("12:30", [])))
    u = (await urlaub(hass, von="2026-12-08", tage=5))["id"]
    await laufen(kern, zeit(7, 12, 30), zeit(8, 11))
    r = await urlaub(hass, id=u, bis="2026-12-12", zeiten={"morgens": "10:30", "mittags": "10:45"})
    assert not r["ok"] and "schon vorbei" in r["fehler"]
    assert (await urlaub(hass, id=u, bis="2026-12-12", zeiten={"morgens": "11:30", "mittags": "17:00"}))["ok"]
    await laufen(kern, zeit(8, 11), zeit(8, 14))
    assert (await dienst(hass, "urlaub", aktion="beenden", id=u))["ok"]
    await laufen(kern, zeit(8, 14), zeit(9, 23))
    assert tage(kern, a)[1:] == [("2026-12-08", "10:00"), ("2026-12-08", "17:00"), ("2026-12-09", "07:00"),
                                 ("2026-12-09", "12:30")]


@pytest.mark.asyncio
async def test_vorab_genommen_und_zurueck(hass):
    kern = await einrichten(hass)
    a = await tablette(hass, verbrauch=plan(("07:00", []), ("12:30", [])))
    assert (await urlaub(hass, von="2026-12-08", tage=2))["ok"]
    await laufen(kern, zeit(8, 4), zeit(8, 14))
    key = f"{a}|2026-12-08|16:00"
    assert (await dienst(hass, "einnahme", key=key, status="genommen", um="jetzt"))["ok"]
    assert kern.daten["einnahmen"][key]["soll"] == "2026-12-08|12:30"
    assert (await dienst(hass, "einnahme", key=key, status="zuruecksetzen"))["ok"]
    await laufen(kern, zeit(8, 14), zeit(8, 23))
    assert tage(kern, a)[1:] == [("2026-12-08", "10:00"), ("2026-12-08", "16:00")]


@pytest.mark.asyncio
async def test_nach_mitternacht(hass):
    kern = await einrichten(hass)
    a = await tablette(hass, verbrauch=plan(("22:30", [])))
    assert (await urlaub(hass, von="2026-12-08", tage=2, zeiten={"nachts": "00:30"}))["ok"]
    await laufen(kern, zeit(7, 12), zeit(11, 0))
    assert tage(kern, a) == [("2026-12-07", "22:30"), ("2026-12-09", "00:30"), ("2026-12-10", "00:30"),
                             ("2026-12-10", "22:30")]


@pytest.mark.asyncio
async def test_neustart_holt_mit_urlaubszeiten_nach(hass):
    kern = await einrichten(hass)
    a = await tablette(hass, verbrauch=plan(("07:00", [])))
    assert (await urlaub(hass, von="2026-12-08", tage=2))["ok"]
    await takt(kern, bis=zeit(7, 13))
    await takt(kern, bis=zeit(10, 12))
    assert tage(kern, a) == [("2026-12-08", "10:00"), ("2026-12-09", "10:00"), ("2026-12-10", "07:00")]


@pytest.mark.asyncio
async def test_schlafenszeit(hass):
    """16:30 läge bei 23:00 Uhr zu nah am Schlafengehen (7 Stunden), mit 01:00 Uhr im Urlaub nicht."""
    kern = await einrichten(hass)
    a = await tablette(hass, schlaf_h=7, verbrauch=plan(("12:30", [])))
    zeiten = {"mittags": "16:30"}
    assert (await urlaub(hass, von="2026-12-08", bis="2026-12-08", zeiten=zeiten))["ok"]
    assert (await urlaub(hass, von="2026-12-09", bis="2026-12-09", zeiten=zeiten, schlafenszeit="01:00"))["ok"]
    await laufen(kern, zeit(8, 4), zeit(8, 23))
    await laufen(kern, zeit(9, 4), zeit(9, 23))
    e = kern.daten["einnahmen"]
    assert e[f"{a}|2026-12-08|16:30"]["empfohlen"] and e[f"{a}|2026-12-09|16:30"]["status"] == "auto"


@pytest.mark.asyncio
async def test_eingaben(hass):
    kern = await einrichten(hass)
    await tablette(hass, verbrauch=plan(("07:00", []), ("12:30", [])))
    for falsch in ({}, {"tage": 0}, {"bis": "2026-12-01"}, {"von": "2026-12-01", "tage": 3}, {"von": "quatsch", "tage": 3}, {"tage": 3, "zeiten": {}},
                   {"tage": 3, "zeiten": {"morgens": "17:00", "mittags": "16:00"}, "von": "2026-12-08"},
                   {"tage": 3, "zeiten": {"morgens": "02:00"}}, {"tage": 3, "person": "person.mia"},
                   {"tage": 3, "schlafenszeit": "spät"}, {"tage": 3, "id": "gibtsnicht"}):
        r = await urlaub(hass, **falsch)
        assert not r["ok"] and r["fehler"], falsch
    assert (await urlaub(hass, von="2026-12-08", tage=3))["ok"]
    assert "schon andere" in (await urlaub(hass, von="2026-12-10", tage=3))["fehler"]
    u = kern.ergebnis()["urlaub"][0]["id"]
    assert (await dienst(hass, "urlaub", aktion="beenden", id=u))["ok"] and kern.daten["urlaub"] == {}


@pytest.mark.asyncio
async def test_reichweite_zaehlt_heute_richtig(hass):
    kern = await einrichten(hass)
    a = await tablette(hass, bestand=2, verbrauch=plan(("12:30", [])))
    assert (await urlaub(hass, tage=3))["ok"]
    await takt(kern, bis=zeit(7, 14))
    assert next(x for x in kern.ergebnis()["artikel"] if x["id"] == a)["reicht_bis"] == "2026-12-08"


@pytest.mark.asyncio
async def test_beginn_in_der_vergangenheit(hass):
    """Beginn zurückdatiert: Vergangenes und Bestand bleiben, auch bei Artikeln mit Regel und späterem Planbeginn."""
    kern = await einrichten(hass)
    await takt(kern, bis=zeit(7, 8))  # nach 07:00: Der 7.12. hat morgens keine Einnahme
    a = await tablette(hass, abstand_h=5, verbrauch=plan(("07:00", []), ("12:30", [])))
    await laufen(kern, zeit(7, 8), zeit(8, 8))
    vorher, bestand = tage(kern, a), kern.daten["artikel"][a]["bestand"]
    assert vorher == [("2026-12-07", "12:30"), ("2026-12-08", "07:00")]
    r = await urlaub(hass, von="2026-12-03", tage=7)
    assert r["ok"] and (r["von"], r["bis"]) == ("2026-12-03", "2026-12-09"), r
    await takt(kern, bis=zeit(8, 9))
    assert tage(kern, a) == vorher and kern.daten["artikel"][a]["bestand"] == bestand
    u = kern.ergebnis()["urlaub"][0]
    assert u["laeuft"] and u["von"] == "2026-12-03"
    await laufen(kern, zeit(8, 9), zeit(10, 8))
    assert tage(kern, a) == [*vorher, ("2026-12-08", "16:00"), ("2026-12-09", "10:00"), ("2026-12-09", "16:00"),
                             ("2026-12-10", "07:00")]


@pytest.mark.asyncio
async def test_beginn_nachtraeglich_aendern(hass):
    kern = await einrichten(hass)
    a = await tablette(hass, verbrauch=plan(("07:00", []), ("12:30", [])))
    u = (await urlaub(hass, von="2026-12-08", tage=5))["id"]
    await laufen(kern, zeit(7, 12, 15), zeit(9, 11))
    vorher = tage(kern, a)
    assert "nicht später" in (await urlaub(hass, id=u, von="2026-12-09", bis="2026-12-12"))["fehler"]
    assert (await urlaub(hass, id=u, von="2026-12-04", bis="2026-12-12"))["ok"]
    await takt(kern, bis=zeit(9, 12))
    assert tage(kern, a) == vorher and kern.ergebnis()["urlaub"][0]["von"] == "2026-12-04"
    assert (await urlaub(hass, id=u, bis="2026-12-11"))["ok"]  # ohne „von“ bleibt der Beginn
    assert kern.daten["urlaub"][u]["von"] == "2026-12-04" and kern.daten["urlaub"][u]["ab"] == "2026-12-08"
