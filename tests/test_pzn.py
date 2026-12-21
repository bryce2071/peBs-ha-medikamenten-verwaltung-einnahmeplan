"""Neuer Artikel nur mit PZN (ab 1.4.0): Claude schlägt nach, die Angaben tragen sich selbst ein. Alles erfunden."""

from conftest import HANDY, PZN_A, PZN_B, dienst, einrichten, tablette, takt, zeit
import pytest

ANTWORT = f"""PZN: {PZN_A}
Name: Beispielin Musterpharma 5 mg
Kategorie: Medikament
Packungsgröße: 50 Kapseln
Wirkstoff: Beispielin
Stärke: 5 mg
Anwendungsgebiet: Nur zum Testen.
Quelle: Musterapotheke"""


def assistent(hass, ok=True):
    fragen = []

    async def frage(call):
        fragen.append(dict(call.data))
        return {"ok": ok, "fehler": "" if ok else "geht nicht"}

    hass.services.async_register("pebs_assistent", "frage", frage)
    return fragen


@pytest.mark.asyncio
async def test_nur_pzn(hass, handy):
    kern = await einrichten(hass)
    r = await dienst(hass, "artikel", aktion="anlegen", pzn=PZN_A)
    assert not r["ok"] and "peBs Assistent" in r["fehler"]
    fragen = assistent(hass)
    await dienst(hass, "einstellungen", notify=[HANDY])
    r = await dienst(hass, "artikel", aktion="anlegen", pzn="12345679")
    assert not r["ok"] and "Prüfziffer" in r["fehler"] and not fragen
    r = await dienst(hass, "artikel", aktion="anlegen", name="", pzn=PZN_A, person="person.max", bestand=None,
                     einheit="Tabletten")
    assert r["ok"], r
    a = kern.daten["artikel"][r["id"]]
    assert a["name"] == f"PZN {PZN_A}" and a["nachschlagen"]["status"] == "laeuft" and a["verbrauch"] == {"art": "bedarf"}
    assert fragen[0]["antwort_an"] == {"domain": "pebs_medikamente", "ziel": a["id"]} and fragen[0]["wann"] == "sofort"
    await takt(kern, bis=zeit(7, 13))
    assert not handy.nachrichten  # noch kein „leer“
    r = await dienst(hass, "claude_antwort", ziel=a["id"], auftrag="q1", antwort=ANTWORT)
    assert r["ok"], r
    a = kern.daten["artikel"][a["id"]]
    assert (a["name"], a["packung"], a["einheit"], a["bestand"]) == ("Beispielin Musterpharma 5 mg", 50, "Kapseln", 50)
    assert (a["wirkstoff"], a["staerke"], a["pzn"]) == ("Beispielin", "5 mg", [PZN_A])
    assert a["nachschlagen"]["status"] == "fertig"
    assert not (await dienst(hass, "claude_antwort", ziel=a["id"], antwort=ANTWORT))["ok"] and a["bestand"] == 50
    # schon da: für dieselbe Person nicht noch einmal, für eine andere schon
    assert "gibt es schon" in (await dienst(hass, "artikel", aktion="anlegen", pzn=PZN_A, person="person.max"))["fehler"]
    assert (await dienst(hass, "artikel", aktion="anlegen", pzn=PZN_A, person="person.mia"))["ok"]
    assert (await dienst(hass, "artikel", aktion="aendern", id=a["id"]))["ok"]
    assert "nachschlagen" not in kern.daten["artikel"][a["id"]]


@pytest.mark.asyncio
async def test_andere_pzn_oder_nichts_gefunden(hass):
    kern = await einrichten(hass)
    fragen = assistent(hass)
    a = (await dienst(hass, "artikel", aktion="anlegen", pzn=PZN_B, bestand=0))["id"]
    await dienst(hass, "claude_antwort", ziel=a, antwort=ANTWORT)
    x = kern.daten["artikel"][a]
    assert x["nachschlagen"]["status"] == "nicht_gefunden" and x["name"] == f"PZN {PZN_B}" and not x["packung"]
    assert (await dienst(hass, "artikel", aktion="nachschlagen", id=a))["ok"] and len(fragen) == 2
    await dienst(hass, "claude_antwort", ziel=a, antwort=ANTWORT.replace(PZN_A, PZN_B).replace("Medikament", "CGM-Sensor"))
    x = kern.daten["artikel"][a]
    assert x["art"] == "cgm" and x["packung"] == 50 and x["bestand"] == 0  # 0 eingetragen: nichts buchen
    b = await tablette(hass)
    assert not (await dienst(hass, "claude_antwort", ziel=b, antwort=ANTWORT))["ok"]


@pytest.mark.asyncio
async def test_frage_geht_nicht(hass):
    kern = await einrichten(hass)
    assistent(hass, ok=False)
    r = await dienst(hass, "artikel", aktion="anlegen", pzn=PZN_A)
    assert r["ok"] and "ging nicht" in r["hinweise"][0]
    assert kern.daten["artikel"][r["id"]]["nachschlagen"]["status"] == "fehler"
