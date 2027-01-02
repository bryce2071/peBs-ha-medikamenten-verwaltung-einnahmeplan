"""Jede Zeile im Verlauf ändern oder löschen (ab 1.41.0): Tag und Uhrzeit, Menge, Status, Grund, Notiz. Alle
Beispieldaten sind frei erfunden."""

import pytest
from conftest import dienst, einrichten, tablette, takt, zeit

import ha_attrappe


def _b(kern, art, artikel=None):
    return [b for b in kern.daten["buchungen"] if b["art"] == art and not b.get("storniert")
            and (artikel is None or b["artikel"] == artikel)]


async def _insulin(hass):
    """Reservoir mit Wechsel und Insulin, das mit jedem Wechsel verbraucht wird."""
    kern = await einrichten(hass)
    r = await dienst(hass, "artikel", aktion="anlegen", name="Beispielreservoir 3 ml", art="reservoir", person="person.max",
                     bestand=10, verbrauch={"art": "intervall", "tage": 3, "menge": 1, "automatisch": False})
    assert r["ok"], r
    i = await dienst(hass, "artikel", aktion="anlegen", name="Beispielinsulin", art="insulin", einheit="ml", person="person.max",
                     bestand=97, verbrauch={"art": "bedarf"})
    assert i["ok"], i
    return kern, r["id"], i["id"]


@pytest.mark.asyncio
async def test_verbrauch_auf_den_tag_des_wechsels_legen(hass):
    kern, res, ins = await _insulin(hass)
    ha_attrappe.UHR.stellen(zeit(9, 15, 25))
    assert (await dienst(hass, "wechsel", artikel=res))["ok"]
    ha_attrappe.UHR.stellen(zeit(10, 1, 54))  # erst nachts eingetragen – stand am falschen Tag
    assert (await dienst(hass, "buchen", artikel=ins, art="verbraucht", menge=3, text="Reservoir gefüllt"))["ok"]
    b = _b(kern, "verbraucht")[0]
    w = _b(kern, "wechsel")[0]
    r = await dienst(hass, "eintrag_aendern", eintrag=b["id"], zu=w["id"])
    assert r["ok"] and "bleibt 94 ml" in r["hinweis"], r
    x = next(x for x in (await dienst(hass, "protokoll", tage=30))["eintraege"] if x["key"] == b["id"])
    assert x["datum"] == "2026-12-09" and x["um"].startswith("2026-12-09T15:25") and x["aenderbar"]
    assert x["notiz"] == "Reservoir gefüllt" and x["zu"] == w["id"]
    assert kern.daten["artikel"][ins]["bestand"] == 94
    # wird der Wechsel verschoben, geht der Verbrauch mit; eine eigene Zeit bleibt dagegen stehen
    assert (await dienst(hass, "wechsel_aendern", buchung=w["id"], am=zeit(9, 14).isoformat()))["ok"]
    assert b["wann"].startswith("2026-12-09T14:00")
    assert (await dienst(hass, "eintrag_aendern", eintrag=b["id"], am=zeit(9, 12).isoformat()))["ok"]
    assert (await dienst(hass, "eintrag_aendern", eintrag=w["id"], am=zeit(9, 13).isoformat()))["ok"]
    assert b["wann"].startswith("2026-12-09T12:00") and w["wann"].startswith("2026-12-09T13:00")
    # im Bestand steht der Eintrag jetzt an seinem wirklichen Tag
    zeile = next(x for x in kern.ergebnis()["buchungen"] if x["id"] == b["id"])
    assert zeile["wirklich"].startswith("2026-12-09T12:00") and zeile["z"].startswith("2026-12-10T01:54")
    zeiten = [x["wirklich"] for x in kern.ergebnis()["buchungen"]]
    assert zeiten == sorted(zeiten, reverse=True)
    # Zukunft, fremde und erfundene Kennungen
    for falsch in ({"eintrag": b["id"], "am": zeit(20, 8).isoformat()}, {"eintrag": "gibtsnicht", "menge": 1},
                   {"eintrag": b["id"], "zu": "gibtsnicht"}, {"eintrag": b["id"], "menge": 0}):
        assert not (await dienst(hass, "eintrag_aendern", **falsch))["ok"], falsch


@pytest.mark.asyncio
async def test_neuer_verbrauch_gleich_mit_zeit(hass):
    kern, res, ins = await _insulin(hass)
    ha_attrappe.UHR.stellen(zeit(9, 15, 25))
    await dienst(hass, "wechsel", artikel=res)
    w = _b(kern, "wechsel")[0]
    ha_attrappe.UHR.stellen(zeit(10, 2))
    assert (await dienst(hass, "buchen", artikel=ins, art="verbraucht", menge=3, zu=w["id"]))["ok"]
    b = _b(kern, "verbraucht")[0]
    assert b["wann"].startswith("2026-12-09T15:25") and b["text"] == "Mit Wechsel von Beispielreservoir 3 ml"
    assert not (await dienst(hass, "buchen", artikel=ins, art="verbraucht", menge=3, am=zeit(12, 2).isoformat()))["ok"]
    # nach dem Verbrauch gezählt: nicht noch einmal abziehen, aber im Verlauf zeigen
    assert (await dienst(hass, "buchen", artikel=ins, art="bestand", menge=90))["ok"]
    r = await dienst(hass, "buchen", artikel=ins, art="verbraucht", menge=2, am=zeit(9, 20).isoformat())
    assert r["ok"] and "nicht abgebucht" in r["hinweis"] and kern.daten["artikel"][ins]["bestand"] == 90
    assert [x["menge"] for x in (await dienst(hass, "protokoll", tage=30))["eintraege"] if x.get("wie") == "verbraucht"] == [2, 3]


@pytest.mark.asyncio
async def test_menge_aendern_zieht_den_bestand_nach_bis_zur_zaehlung(hass):
    kern, _res, ins = await _insulin(hass)
    a = kern.daten["artikel"][ins]
    ha_attrappe.UHR.stellen(zeit(9, 8))
    await dienst(hass, "buchen", artikel=ins, art="verbraucht", menge=3)
    ha_attrappe.UHR.stellen(zeit(9, 9))
    await dienst(hass, "buchen", artikel=ins, art="zugang", menge=50)
    b, z = _b(kern, "verbraucht")[0], _b(kern, "zugang")[0]
    assert a["bestand"] == 144
    r = await dienst(hass, "eintrag_aendern", eintrag=b["id"], menge=4)
    assert r["ok"] and a["bestand"] == 143 and b["menge"] == -4 and b["menge_vorher"] == -3
    assert b["bestand"] == 93 and z["bestand"] == 143  # „Bestand danach“ stimmt auch in den späteren Zeilen
    # gezählt: der gezählte Bestand bleibt, egal was sich davor ändert
    ha_attrappe.UHR.stellen(zeit(10, 9))
    await dienst(hass, "buchen", artikel=ins, art="bestand", menge=140)
    c = _b(kern, "korrektur")[0]
    assert c["menge"] == -3
    await dienst(hass, "eintrag_aendern", eintrag=b["id"], menge=5)
    assert a["bestand"] == 140 and c["menge"] == -2 and c["bestand"] == 140
    r = await dienst(hass, "eintrag_aendern", eintrag=z["id"], loeschen=True)
    assert r["ok"] and "gezählt" in r["hinweis"] and a["bestand"] == 140 and z["storniert"]
    # verzählt: den gezählten Bestand berichtigen
    r = await dienst(hass, "eintrag_aendern", eintrag=c["id"], bestand=138)
    assert r["ok"] and a["bestand"] == 138 and c["bestand"] == 138 and c["text"] == "Gezählt: 138 ml"


@pytest.mark.asyncio
async def test_loeschen_geht_ohne_frist(hass):
    kern, res, ins = await _insulin(hass)
    a = kern.daten["artikel"][res]
    for tag in (9, 12, 15):
        ha_attrappe.UHR.stellen(zeit(tag, 8))
        await dienst(hass, "wechsel", artikel=res)
    erster, zweiter, dritter = _b(kern, "wechsel", res)
    ha_attrappe.UHR.stellen(zeit(28, 8))
    assert not (await dienst(hass, "rueckgaengig", buchung=zweiter["id"]))["ok"]  # nach 7 Tagen nicht mehr
    r = await dienst(hass, "eintrag_aendern", eintrag=zweiter["id"], loeschen=True)
    assert r["ok"] and a["bestand"] == 8 and "jetzt 8 Stück" in r["hinweis"]
    assert a["letzter_wechsel"].startswith("2026-12-15T08:00")  # der letzte Wechsel bleibt der letzte
    assert dritter["vorher"] == erster["wann"]
    assert not (await dienst(hass, "eintrag_aendern", eintrag=zweiter["id"], menge=2))["ok"]  # schon gelöscht
    zeilen = {x["id"]: x["aenderbar"] for x in kern.ergebnis()["buchungen"]}
    assert zeilen[erster["id"]] and not zeilen[zweiter["id"]] and not zeilen[_b(kern, "rueckgaengig")[0]["id"]]


@pytest.mark.asyncio
async def test_einnahme_laut_plan_im_verlauf_aendern(hass):
    kern = await einrichten(hass)
    med = await tablette(hass)
    a = kern.daten["artikel"][med]
    for tag in (8, 9, 10):
        await takt(kern, bis=zeit(tag, 8, 1))
    assert a["bestand"] == 27
    key = f"{med}|2026-12-08|08:00"
    # Tag und Uhrzeit: am Abend desselben Tages, dann erst am nächsten Tag
    r = await dienst(hass, "eintrag_aendern", eintrag=key, am=zeit(8, 9, 30).isoformat())
    assert r["ok"] and a["bestand"] == 27, r
    e = kern.daten["einnahmen"][key]
    assert e["status"] == "genommen" and e["um"].startswith("2026-12-08T09:30") and e["um_art"] == "zeit"
    assert (await dienst(hass, "eintrag_aendern", eintrag=key, am=zeit(9, 21).isoformat()))["ok"]
    x = next(x for x in (await dienst(hass, "protokoll", tage=30))["eintraege"] if x["key"] == key)
    assert x["datum"] == "2026-12-09" and x["plan_tag"] == "2026-12-08" and x["plan"] == "08:00"
    assert not (await dienst(hass, "eintrag_aendern", eintrag=key, am=zeit(11, 8).isoformat()))["ok"]  # Zukunft
    # Menge, Grund und Notiz; der Bestand folgt
    r = await dienst(hass, "eintrag_aendern", eintrag=key, menge=2, grund="Kopfschmerzen", notiz="zwei statt einer")
    assert r["ok"] and a["bestand"] == 26 and e["menge"] == 2 and "jetzt 26 Tabletten" in r["hinweis"]
    # über die Buchung im Reiter Bestand geht dasselbe
    b = next(b for b in kern.ergebnis()["buchungen"] if b.get("einnahme") == key)
    assert b["aenderbar"] and b["ein"]["grund"] == "Kopfschmerzen" and b["ein"]["notiz"] == "zwei statt einer"
    r = await dienst(hass, "eintrag_aendern", eintrag=b["id"], status="nicht")
    assert r["ok"] and a["bestand"] == 28 and e["status"] == "nicht"
    assert (await dienst(hass, "eintrag_aendern", eintrag=key, status="auto"))["ok"]
    assert a["bestand"] == 26 and e["status"] == "auto"
    assert not (await dienst(hass, "eintrag_aendern", eintrag=key, loeschen=True))["ok"]  # dafür „Nicht genommen“
    # nach einer Zählung bleibt der gezählte Bestand
    await dienst(hass, "buchen", artikel=med, art="bestand", menge=20)
    ha_attrappe.UHR.stellen(zeit(10, 12))
    await dienst(hass, "buchen", artikel=med, art="bestand", menge=21)
    assert (await dienst(hass, "eintrag_aendern", eintrag=key, status="nicht"))["ok"] and a["bestand"] == 21


@pytest.mark.asyncio
async def test_eingenommen_nach_bedarf_und_tagesmenge(hass):
    kern = await einrichten(hass)
    med = await tablette(hass, verbrauch={"art": "bedarf"})
    a = kern.daten["artikel"][med]
    ha_attrappe.UHR.stellen(zeit(9, 20))
    await dienst(hass, "buchen", artikel=med, art="verbraucht", menge=1, um="19:30", grund="Kopfschmerzen")
    b = _b(kern, "verbraucht")[0]
    assert (await dienst(hass, "eintrag_aendern", eintrag=b["id"], am=zeit(8, 22).isoformat(), grund="Zahnschmerzen"))["ok"]
    assert b["um"].startswith("2026-12-08T22:00") and b["text"] == "Eingenommen 08.12. 22:00 – Zahnschmerzen"
    assert a["bestand"] == 29
    x = (await dienst(hass, "protokoll", tage=30))["eintraege"][0]
    assert x["datum"] == "2026-12-08" and x["typ"] == "einnahme" and x["grund"] == "Zahnschmerzen"
    assert (await dienst(hass, "eintrag_aendern", eintrag=b["id"], loeschen=True))["ok"] and a["bestand"] == 30
    r = await dienst(hass, "artikel", aktion="anlegen", name="Beispielstreifen", art="teststreifen", person="person.max",
                     bestand=100, verbrauch={"art": "taeglich", "menge": 6})
    await takt(kern, bis=zeit(10, 8))
    t = _b(kern, "taeglich", r["id"])[0]
    assert (await dienst(hass, "eintrag_aendern", eintrag=t["id"], menge=4, am="2026-12-09"))["ok"]
    assert kern.daten["artikel"][r["id"]]["bestand"] == 96 and t["tag"] == "2026-12-09"
    await takt(kern, bis=zeit(10, 9))  # wird nicht neu abgebucht
    assert kern.daten["artikel"][r["id"]]["bestand"] == 96
