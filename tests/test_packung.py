"""Packungsfotos aus dem peBs Assistenten (ab 1.4.0): Vorschlag, mehrere Fotos, buchen, anlegen, verwerfen.
Alle Beispieldaten sind frei erfunden."""

from conftest import PZN_A, PZN_B, dienst, einrichten, tablette
import pytest

from custom_components.pebs_medikamente import logik as L

FOTO = {"name": "Beispielin Musterpharma 5 mg", "art": "medikament", "einheit": "tabletten", "packung": 100,
        "sicherheit": "hoch"}
SET = {"name": "Musterpumpe Set II 6 mm/80 cm", "art": "infusionsset", "einheit": "Stück", "packung": 10,
       "gtin": "04012345000016", "charge": "L1", "verfall": "2027-10-01", "sicherheit": "hoch"}


async def foto(hass, dok, packung, um="2026-12-07T11:00:00+01:00"):
    return await dienst(hass, "packung", dokument=dok, paperless_id=int(dok[1:]), titel=f"Foto {dok}", hochgeladen=um,
                        packung=packung)


async def offen(hass):
    r = await dienst(hass, "assistent_offen")
    assert r["ok"]
    return r["gruppen"][0]["eintraege"]


def feld(e, key):
    return next(f for f in e["felder"] if f["key"] == key)


def test_name_und_masse():
    assert L._name_passt("Beispielin Musterpharma", "Beispielin Musterpharma 5 mg")
    assert not L._name_passt("Beispielin Musterpharma 10 mg", "Beispielin Musterpharma 5 mg")
    assert not L._name_passt("Musterpumpe Set 9 mm/60 cm", "Musterpumpe Set 6 mm/80 cm")
    assert not L._name_passt("Musterpumpe Infusionsset", "Musterpumpe Reservoir")
    assert L.einnahme_zeiten("morgens und 20:00") == ([{"zeit": "08:00", "menge": 1}, {"zeit": "20:00", "menge": 1}], "")
    assert L.einnahme_zeiten("irgendwann")[1] and L.einnahme_zeiten("") == ([], "")
    assert L.packung_pruefen({"pzn": PZN_A})[0] is None and L.packung_pruefen("x")[0] is None


@pytest.mark.asyncio
async def test_drei_fotos_ein_vorschlag_und_neu_anlegen(hass):
    kern = await einrichten(hass)
    await foto(hass, "d1", dict(FOTO, name="Beispielin Musterpharma"))
    await foto(hass, "d2", FOTO)
    r = await foto(hass, "d3", dict(FOTO, pzn=PZN_A, verfall="2028-03-31"))
    assert r["offen"] and not kern.daten["artikel"] and not kern.daten["buchungen"]  # noch nichts gebucht
    [e] = await offen(hass)
    assert e["dokumente"] == [1, 2, 3] and len(e["details"]) == 3
    assert feld(e, "menge")["wert"] == 100 and feld(e, "artikel")["wert"] == ""  # Person muss gewählt werden
    assert kern.zaehler()["packungen"] == 1
    r = await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="eintragen", werte={"menge": 100})
    assert not r["ok"] and "Artikel wählen" in r["fehler"]
    werte = {"artikel": "neu:person.max", "menge": 100, "verfall": "2028-03-31", "art": "medikament", "einnahme": "abends"}
    r = await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="eintragen", werte=werte)
    assert r["ok"] and "Max Muster" in r["text"], r
    [a] = kern.daten["artikel"].values()
    assert (a["person"], a["bestand"], a["packung"], a["pzn"], a["einheit"]) == ("person.max", 100, 100, [PZN_A],
                                                                                "Tabletten")
    assert a["verbrauch"]["plan"][0]["zeit"] == "20:00" and a["verfall"] == "2028-03-31"
    assert not await offen(hass)
    # dasselbe Foto neu ausgewertet: kein neuer Vorschlag
    assert not (await foto(hass, "d2", FOTO))["offen"] and not await offen(hass)


@pytest.mark.asyncio
async def test_vorhandenen_artikel_mit_einem_tipp_buchen(hass):
    kern = await einrichten(hass)
    a = await tablette(hass)
    await tablette(hass, person="person.mia", name="Anderes 5 mg", pzn=PZN_B)
    await foto(hass, "d1", dict(FOTO, pzn=PZN_A))
    [e] = await offen(hass)
    assert e["aktionen"][0]["key"] == "buchen" and "100 Tabletten" in e["aktionen"][0]["name"]
    assert "weitere Packung" in e["hinweis"]  # Anfangsbestand gerade erst eingetragen
    r = await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="buchen")
    assert r["ok"] and kern.daten["artikel"][a]["bestand"] == 130
    assert not (await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="buchen"))["ok"]
    assert kern.daten["artikel"][a]["bestand"] == 130


@pytest.mark.asyncio
async def test_mehrdeutig_bei_zwei_personen(hass):
    await einrichten(hass)
    await tablette(hass)
    b = await tablette(hass, person="person.mia")
    await foto(hass, "d1", dict(FOTO, pzn=PZN_A))
    [e] = await offen(hass)
    assert e["aktionen"][0]["key"] == "eintragen" and feld(e, "artikel")["wert"] == ""
    assert not (await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="buchen"))["ok"]
    await foto(hass, "d1", dict(FOTO, pzn=PZN_A, fuer="Mia"))  # neu ausgewertet, jetzt mit Person
    [e] = await offen(hass)
    assert feld(e, "artikel")["wert"] == b and e["aktionen"][0]["key"] == "buchen"


@pytest.mark.asyncio
async def test_andere_packung_code_merken_und_verwerfen(hass):
    kern = await einrichten(hass)
    await foto(hass, "d1", SET)
    await foto(hass, "d2", dict(SET, charge="L2"))  # andere Charge = zweite Packung
    await foto(hass, "d3", dict(SET, gtin=""), um="2026-12-07T08:00:00+01:00")  # zu weit auseinander
    liste = await offen(hass)
    assert len(liste) == 3
    r = await dienst(hass, "assistent_entscheiden", id=liste[0]["id"], aktion="eintragen",
                     werte={"artikel": "neu:person.max", "menge": 10, "name": "Mein Set"})
    assert r["ok"]
    [a] = kern.daten["artikel"].values()
    assert a["verbrauch"]["art"] == "intervall" and a["codes"] == ["gtin:04012345000016"]
    e = next(x for x in await offen(hass) if x["id"] == liste[1]["id"])
    assert feld(e, "artikel")["wert"] == a["id"]  # über die gemerkte GTIN, obwohl der Name anders ist
    # gleicher Name für dieselbe Person: erst nachfragen
    w = {"artikel": "neu:person.max", "menge": 10, "name": "mein set"}
    r = await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="eintragen", werte=w)
    assert not r["ok"] and r["frage"] and len(kern.daten["artikel"]) == 1
    assert (await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="verwerfen"))["ok"]
    g = (await dienst(hass, "assistent_offen"))["gruppen"][0]
    assert [x["id"] for x in g["verworfen"]] == [e["id"]] and len(g["eintraege"]) == 1
    assert (await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="wiederherstellen"))["ok"]
    assert len(await offen(hass)) == 2 and a["bestand"] == 10


@pytest.mark.asyncio
async def test_bestand_aus_sensor_wird_nicht_gebucht(hass):
    kern = await einrichten(hass)
    hass.states.setzen("sensor.beispiel_bestand", "4", {})
    await tablette(hass, bestand_entity="sensor.beispiel_bestand", bestand=0)
    await foto(hass, "d1", dict(FOTO, pzn=PZN_A))
    [e] = await offen(hass)
    assert "bitte dort buchen" in e["hinweis"] and e["aktionen"][0]["key"] == "eintragen"
    assert not (await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="buchen"))["ok"]
    assert not kern.daten["buchungen"]


@pytest.mark.asyncio
async def test_korrektur_aus_dem_assistenten(hass):
    """Ab 1.12.0: Packungsfoto verwerfen, Buchung zurücknehmen, wiederherstellen."""
    kern = await einrichten(hass)
    await foto(hass, "d1", SET)
    [e] = await offen(hass)
    p = (await dienst(hass, "verbund_korrektur", paperless_id=1))["posten"][0]
    assert p["id"] == e["id"] and not p["weg"] and "Zu entscheiden" in p["text"]
    assert (await dienst(hass, "verbund_korrektur", dokument="d1", aktion="weg"))["ok"] and not await offen(hass)
    assert (await dienst(hass, "verbund_korrektur", dokument="d1"))["posten"][0]["weg"]
    assert (await dienst(hass, "verbund_korrektur", dokument="d1", aktion="zurueck"))["ok"] and await offen(hass)
    r = await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="eintragen",
                     werte={"artikel": "neu:person.max", "menge": 10, "name": "Mein Set"})
    assert r["ok"]
    assert not (await dienst(hass, "verbund_korrektur", dokument="d1", aktion="weg"))["ok"]  # neuer Artikel: dort löschen
    [a] = kern.daten["artikel"].values()
    await foto(hass, "d2", dict(SET, charge="L2"))
    [e] = await offen(hass)
    assert (await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="buchen"))["ok"] and a["bestand"] == 20
    assert (await dienst(hass, "verbund_korrektur", dokument="d2", aktion="weg"))["ok"] and a["bestand"] == 10
    assert (await dienst(hass, "verbund_korrektur", dokument="d9"))["posten"] == []
