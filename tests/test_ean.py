"""EAN wie PZN (ab 1.8.0). Alle Nummern und Produkte erfunden (Prüfziffern stimmen)."""

from conftest import PZN_A, dienst, einrichten
from test_pzn import assistent
import pytest

from custom_components.pebs_medikamente import logik as L

EAN = "4012345678901"
ANTWORT = f"EAN: {EAN}\nName: Musterwerk Beispielvitamin 10 mg\nKategorie: Medikament\nPackungsgröße: 200 Tabletten\nStärke: 10 mg"


def test_ean_pruefen():
    assert L.ean_sauber("4 012345 678901") == EAN and L.ean_sauber("0" + EAN) == EAN
    assert L.ean_sauber("4012345678902") == "" and L.ean_sauber("X001ABC") == "" and L.ean_sauber("") == ""
    assert L.ean_liste("4 012345 678901, 4012345678901") == [EAN]
    c = L.code_lesen(EAN)
    assert c["gtin"] == EAN and not c["pzn"] and c["format"] == "ean"
    assert L.code_lesen(PZN_A)["pzn"] == PZN_A


@pytest.mark.asyncio
@pytest.mark.parametrize("feld", ["ean", "pzn"])  # auch ins PZN-Feld getippt
async def test_nur_ean(hass, feld):
    kern = await einrichten(hass)
    fragen = assistent(hass)
    r = await dienst(hass, "artikel", aktion="anlegen", ean="X001640ABC")
    assert not r["ok"] and "8 bis 14 Ziffern" in r["fehler"]
    r = await dienst(hass, "artikel", aktion="anlegen", person="person.max", **{feld: "4 012345 678901"})
    assert r["ok"], r
    a = kern.daten["artikel"][r["id"]]
    assert a["name"] == f"EAN {EAN}" and a["ean"] == [EAN] and fragen[0]["kontext"] == f"EAN: {EAN}"
    assert fragen[0]["text"] == L.EAN_TEXT and len(L.EAN_TEXT) <= 1000  # der Assistent kürzt bei 1000 Zeichen
    r = await dienst(hass, "claude_antwort", ziel=a["id"], antwort=ANTWORT)
    a = kern.daten["artikel"][a["id"]]
    assert r["ok"] and (a["name"], a["bestand"], a["packung"]) == ("Musterwerk Beispielvitamin 10 mg", 200, 200)
    assert "gibt es schon" in (await dienst(hass, "artikel", aktion="anlegen", ean=EAN, person="person.max"))["fehler"]
    assert (await dienst(hass, "scan", text=EAN))["treffer"] == [a["id"]]


@pytest.mark.asyncio
async def test_andere_ean_wird_nicht_uebernommen(hass):
    kern = await einrichten(hass)
    assistent(hass)
    a = (await dienst(hass, "artikel", aktion="anlegen", ean=EAN))["id"]
    await dienst(hass, "claude_antwort", ziel=a, antwort=ANTWORT.replace(EAN, "4006381333931"))
    assert kern.daten["artikel"][a]["nachschlagen"]["status"] == "nicht_gefunden"


@pytest.mark.asyncio
@pytest.mark.parametrize("feld", ["ean", "pzn"])
async def test_verlesene_ean_wird_gespeichert_und_berichtigt(hass, feld):
    kern = await einrichten(hass)
    fragen = assistent(hass)
    falsch = "4012345670901"  # 8 als 0 gelesen
    r = await dienst(hass, "artikel", aktion="anlegen", **{feld: falsch})
    assert r["ok"] and any("Prüfziffer" in h for h in r["hinweise"])
    a = kern.daten["artikel"][r["id"]]
    assert a["ean"] == [falsch] and "verlesen" in fragen[0]["kontext"]
    await dienst(hass, "claude_antwort", ziel=a["id"], antwort=ANTWORT)
    a = kern.daten["artikel"][a["id"]]
    assert a["ean"] == [EAN] and a["name"].startswith("Musterwerk") and a["nachschlagen"]["status"] == "fertig"
    assert not L.ean_verlesen(EAN, falsch) and not L.ean_verlesen(falsch, "4006381333931")
