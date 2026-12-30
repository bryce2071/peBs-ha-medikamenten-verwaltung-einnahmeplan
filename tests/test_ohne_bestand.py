"""Nicht bestandsgeführt (ab 1.20.0): Der Artikel steht in der Liste, aber nichts wird gezählt, gebucht oder gemeldet.
Wieder bestandsgeführt läuft alles wie vorher, ohne Nachbuchen. Alle Beispieldaten sind frei erfunden."""

import pytest
from conftest import HANDY, dienst, einrichten, tablette, takt, zeit

import ha_attrappe
from custom_components.pebs_medikamente import logik as L

JETZT = zeit(7, 12)


def artikel(kern, kennung):
    return kern.daten["artikel"][kennung]


def test_logik_stand_ohne_und_buchen_laesst_den_bestand():
    roh = {"name": "Beispielin 5 mg", "art": "medikament", "bestand": 3, "mindestbestand": 10, "ohne_bestand": True,
           "verbrauch": {"art": "bedarf"}}
    a, fehler, _h = L.artikel_pruefen(roh, None, jetzt=JETZT)
    assert a is not None, fehler
    assert a["ohne_bestand"] is True and not L.gefuehrt(a)
    r = L.reichweite(a, jetzt=JETZT)
    assert r["stand"] == "ohne" and r["text"] == "nicht bestandsgeführt" and r["bestand"] is None
    assert L.STAND_STUFE.get(r["stand"], 0) == 0  # nie „nachbestellen“, trotz Mindestbestand
    b = L.buchen(a, -1, "verbraucht", jetzt=JETZT)
    assert a["bestand"] == 3 and b["ohne"] is True and b["menge"] == -1
    # wieder bestandsgeführt: Mindestbestand greift wieder, Buchen ändert den Bestand
    a2, _f, _h = L.artikel_pruefen({"ohne_bestand": False}, a, jetzt=JETZT)
    assert L.gefuehrt(a2) and L.reichweite(a2, jetzt=JETZT)["stand"] == "nachbestellen"
    b = L.buchen(a2, -1, "verbraucht", jetzt=JETZT)
    assert a2["bestand"] == 2 and "ohne" not in b
    # andere Felder ändern lässt die Einstellung stehen; Ja/Nein auch als Text
    a3, _f, _h = L.artikel_pruefen({"notiz": "x"}, a, jetzt=JETZT)
    assert a3["ohne_bestand"] is True
    assert L.wahr("nein") is False and L.wahr("ja") is True and L.wahr(0) is False


@pytest.mark.asyncio
async def test_einnahmeplan_laeuft_weiter_ohne_abbuchen(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY])
    a1 = await tablette(hass, ohne_bestand=True)
    assert artikel(kern, a1)["bestand"] == 0 and kern.daten["buchungen"] == []  # kein Anfangsbestand
    await takt(kern, bis=zeit(8, 8))
    assert handy.letzte()["title"] == "💊 08:00 Uhr – Max Muster"  # Erinnerung kommt trotzdem
    key = f"{a1}|2026-12-08|08:00"
    assert kern.daten["einnahmen"][key]["ohne"] is True and kern.daten["buchungen"] == []
    for status in ("genommen", "nicht", "genommen"):
        r = await dienst(hass, "einnahme", key=key, status=status)
        assert r["ok"] and artikel(kern, a1)["bestand"] == 0
    assert kern.daten["buchungen"] == []
    # wieder bestandsgeführt: Diese Einnahme war nie abgebucht – „nicht genommen“ bucht nichts zurück
    await dienst(hass, "artikel", aktion="aendern", id=a1, ohne_bestand=False)
    await dienst(hass, "buchen", artikel=a1, art="bestand", menge=20)
    await dienst(hass, "einnahme", key=key, status="nicht")
    assert artikel(kern, a1)["bestand"] == 20
    await takt(kern, bis=zeit(9, 8, 1))
    assert artikel(kern, a1)["bestand"] == 19  # ab jetzt wieder normal


@pytest.mark.asyncio
async def test_umstellen_und_zurueck_bestand_bleibt_nichts_wird_gemeldet(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY], vorlauf=14, knapp=5)
    a1 = await tablette(hass, bestand=10)
    r = await dienst(hass, "artikel", aktion="aendern", id=a1, ohne_bestand=True)
    assert r["ok"]
    for art, mehr in (("zugang", {"packungen": 1}), ("bestand", {"menge": 5}), ("korrektur", {"menge": -1}),
                      ("verbraucht", {"menge": 1})):
        r = await dienst(hass, "buchen", artikel=a1, art=art, **mehr)
        assert not r["ok"] and "nicht bestandsgeführt" in r["fehler"]
    # „Eingenommen“ mit Uhrzeit bleibt als Vermerk, ohne den Bestand zu ändern
    r = await dienst(hass, "buchen", artikel=a1, art="verbraucht", menge=1, um="jetzt")
    assert r["ok"] and artikel(kern, a1)["bestand"] == 10 and kern.daten["buchungen"][-1]["ohne"] is True
    r = await dienst(hass, "rezept", id="r1", status="eingeloest", medikament="Beispielin 5 mg", menge="N3",
                     fuer="Max Muster")
    assert not r["gebucht"] and "nicht bestandsgeführt" in r["text"]
    kern._letzte_pruefung = None  # noqa: SLF001
    await takt(kern, bis=zeit(10, 9))
    assert artikel(kern, a1)["bestand"] == 10
    assert not any("nachbestellen" in (n.get("title") or "").lower() for n in handy.nachrichten)
    assert hass.states.get("sensor.pebs_medikamente_nachbestellen").state == "0"
    e = next(x for x in kern.ergebnis()["artikel"] if x["id"] == a1)
    assert e["stand"] == "ohne" and e["bestand"] is None and e["bestand_text"] == "–"
    # zurück: alter Bestand, ab jetzt wieder abbuchen, Zugang geht, Meldung kommt wieder
    ha_attrappe.UHR.stellen(zeit(10, 9, 30))
    await dienst(hass, "artikel", aktion="aendern", id=a1, ohne_bestand=False)
    assert artikel(kern, a1)["bestand"] == 10
    r = await dienst(hass, "buchen", artikel=a1, art="verbraucht", menge=1)
    assert r["ok"] and artikel(kern, a1)["bestand"] == 9
    await takt(kern, bis=zeit(11, 8, 1))
    assert artikel(kern, a1)["bestand"] == 8
    assert hass.states.get("sensor.pebs_medikamente_nachbestellen").state == "1"


@pytest.mark.asyncio
async def test_tagesmenge_wechsel_und_sensor_ohne_bestand(hass, handy):
    kern = await einrichten(hass)
    await dienst(hass, "einstellungen", notify=[HANDY])
    t = (await dienst(hass, "artikel", aktion="anlegen", name="Beispielstreifen", art="teststreifen", bestand=100,
                      person="person.mia", verbrauch={"art": "taeglich", "menge": 6}))["id"]
    s = (await dienst(hass, "artikel", aktion="anlegen", name="Beispielset", art="infusionsset", person="person.mia",
                      bestand=10, verbrauch={"art": "intervall", "tage": 3, "menge": 1},
                      letzter_wechsel="2026-12-05T18:00:00+01:00"))["id"]
    for kennung in (t, s):
        await dienst(hass, "artikel", aktion="aendern", id=kennung, ohne_bestand=True)
    await takt(kern, bis=zeit(8, 18, 1))
    assert artikel(kern, t)["bestand"] == 100 and artikel(kern, s)["bestand"] == 10
    assert handy.letzte()["title"] == "Beispielset: Wechsel fällig – Mia Muster"  # Erinnerung bleibt
    assert artikel(kern, s)["letzter_wechsel"].startswith("2026-12-08T18:00")  # der Plan zählt weiter
    ha_attrappe.UHR.stellen(zeit(10, 9))
    r = await dienst(hass, "wechsel", artikel=s)
    assert r["ok"] and "nichts abgebucht" in r["hinweis"] and artikel(kern, s)["bestand"] == 10
    # Tagesmenge wieder führen: nichts für die Zeit dazwischen nachbuchen
    await dienst(hass, "artikel", aktion="aendern", id=t, ohne_bestand=False)
    await takt(kern, bis=zeit(10, 9, 5))
    assert artikel(kern, t)["bestand"] == 100
    await takt(kern, bis=zeit(11, 0, 1))
    assert artikel(kern, t)["bestand"] == 94
