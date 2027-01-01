"""Teilstücke einer Packung (ab 1.22.0): Eine Packung besteht z. B. aus 5 Flaschen zu je 10 ml. Eingetragen wird in
Packungen und Flaschen, gerechnet und abgebucht weiter in der Einheit des Artikels. Alle Beispieldaten sind frei erfunden."""

import pytest
from conftest import dienst, einrichten, zeit

from custom_components.pebs_medikamente import logik as L

JETZT = zeit(7, 12)
ROH = {"name": "Beispielinsulin 100 E/ml", "art": "insulin", "einheit": "ml", "packung": 50, "teil": 10,
       "teil_name": "Flasche", "verbrauch": {"art": "bedarf"}}


def neu(**mehr):
    a, fehler, _h = L.artikel_pruefen(ROH | mehr, None, jetzt=JETZT)
    assert a is not None, fehler
    return a


def test_artikel_mit_teilstuecken():
    a = neu()
    assert a["teil"] == 10 and a["teil_name"] == "Flaschen"  # Einzahl wird zur bekannten Mehrzahl
    assert L.teile_je_packung(a) == 5
    assert L.teil_text(a, 1) == "1 Flasche" and L.teil_text(a, 15) == "15 Flaschen"
    # statt der Packungsgröße: Anzahl je Packung – die Größe wird berechnet
    b = neu(packung=None, teile_je_packung=5)
    assert b["packung"] == 50
    # beides lässt sich ändern, der Bestand bleibt
    b["bestand"] = 150
    c, fehler, _h = L.artikel_pruefen({"teil": 3, "teile_je_packung": 10, "teil_name": "Patronen"}, b, jetzt=JETZT)
    assert c is not None and c["packung"] == 30 and c["teil"] == 3 and c["bestand"] == 150 and c["teil_name"] == "Patronen"
    # wieder ohne Unterteilung
    d, _f, _h = L.artikel_pruefen({"teil": None}, c, jetzt=JETZT)
    assert d["teil"] is None and L.aufteilung(d, 150) == {} and L.teile_je_packung(d) is None
    # Unsinn wird abgelehnt
    assert L.artikel_pruefen(ROH | {"teil": 60}, None, jetzt=JETZT)[0] is None
    assert L.artikel_pruefen(ROH | {"teil": None, "teile_je_packung": 5}, None, jetzt=JETZT)[0] is None
    # eigener Name bleibt, ohne Name „Stück“
    assert neu(teil_name="Fläschchen")["teil_name"] == "Fläschchen"
    assert L.teil_text(neu(teil_name=""), 2) == "2 Stück"
    # Kopie für eine andere Person nimmt die Unterteilung mit
    assert L.artikel_kopie(a, "", jetzt=JETZT)["teil"] == 10


def test_summe_und_aufteilung():
    a = neu()
    assert L.menge_summe(a, packungen=3) == (150, "")  # 3 Packungen = 15 Flaschen = 150 ml
    assert L.menge_summe(a, teile=15) == (150, "")
    assert L.menge_summe(a, packungen="2", teile="3", menge="4,5") == (134.5, "")
    assert L.menge_summe(a, packungen=0, teile=0, menge=0) == (0, "")  # gezählt: nichts mehr da
    assert L.menge_summe(a)[0] is None and L.menge_summe(a, teile="x")[0] is None
    assert L.menge_summe({"einheit": "ml"}, teile=2)[0] is None  # ohne Inhalt je Teilstück keine Umrechnung
    assert L.zugang_menge(a, packungen=3, teile=0) == (150, "")
    assert L.zugang_menge(a, packungen=0, teile=0, menge=0)[0] is None
    assert L.zugang_menge(a, packungen=2) == (100, "") and L.zugang_menge(a, menge=7, packungen=2) == (7, "")  # wie bisher
    x = L.aufteilung(a, 150)
    assert x["text"] == "15 Flaschen" and x["text_packungen"] == "3 Packungen"
    x = L.aufteilung(a, 64.5)
    assert x["text"] == "6 Flaschen + 4,5 ml" and x["text_packungen"] == "1 Packung + 1 Flasche + 4,5 ml"
    assert L.aufteilung(a, 7)["text"] == "0 Flaschen + 7 ml" and "text_packungen" not in L.aufteilung(a, 7)
    assert L.aufteilung(a, 0)["text"] == "0 Flaschen"
    assert L.aufteilung(neu(packung=0.9, teil=0.3), 0.9)["teile"] == 3  # keine Rundungsfehler bei Kommazahlen
    assert L.eingabe_text(a, packungen=3, teile=2, menge=5) == "3 Packungen + 2 Flaschen + 5 ml"
    assert L.eingabe_text(a, packungen=1, teile=0) == "1 Packung"


@pytest.mark.asyncio
async def test_zugang_und_gezaehlt_in_packungen_und_flaschen(hass):
    kern = await einrichten(hass)
    r = await dienst(hass, "artikel", aktion="anlegen", **(ROH | {"bestand": 0}))
    assert r["ok"], r
    a = kern.daten["artikel"][r["id"]]
    r = await dienst(hass, "buchen", artikel=a["id"], art="zugang", packungen=3, teile=0, menge=0)
    assert r["ok"] and a["bestand"] == 150
    assert kern.daten["buchungen"][-1]["text"] == "Zugang: 3 Packungen"
    r = await dienst(hass, "buchen", artikel=a["id"], art="zugang", packungen=0, teile=2, menge=0)
    assert r["ok"] and a["bestand"] == 170
    r = await dienst(hass, "buchen", artikel=a["id"], art="zugang", packungen=0, teile=0, menge=0)
    assert not r["ok"] and a["bestand"] == 170
    # abgebucht wird in ml
    await dienst(hass, "buchen", artikel=a["id"], art="verbraucht", menge=3.5)
    assert a["bestand"] == 166.5
    # gezählt: 2 Packungen + 3 Flaschen + 4 ml angebrochen
    r = await dienst(hass, "buchen", artikel=a["id"], art="bestand", packungen=2, teile=3, menge=4)
    assert r["ok"] and a["bestand"] == 134
    b = kern.daten["buchungen"][-1]
    assert b["art"] == "korrektur" and b["menge"] == -32.5 and b["text"] == "Gezählt: 134 ml (2 Packungen + 3 Flaschen + 4 ml)"
    # gezählt wie bisher nur mit der Menge
    r = await dienst(hass, "buchen", artikel=a["id"], art="bestand", menge=120)
    assert r["ok"] and a["bestand"] == 120
    # Anzeige für die Karte
    x = next(y for y in kern.ergebnis()["artikel"] if y["id"] == a["id"])
    assert x["teil_name"] == "Flaschen" and x["teil_einzahl"] == "Flasche" and x["teile_je_packung"] == 5
    assert x["bestand_teile"]["text"] == "12 Flaschen" and x["bestand_teile"]["text_packungen"] == "2 Packungen + 2 Flaschen"
    assert kern.ergebnis()["teil_namen"]["Flaschen"] == "Flasche"
    # Unterteilung ändern: der Bestand bleibt, nur die Umrechnung ist neu
    r = await dienst(hass, "artikel", aktion="aendern", id=a["id"], teil=5, teile_je_packung=4)
    a = kern.daten["artikel"][a["id"]]
    assert r["ok"] and a["bestand"] == 120 and a["packung"] == 20
    x = next(y for y in kern.ergebnis()["artikel"] if y["id"] == a["id"])
    assert x["bestand_teile"]["text"] == "24 Flaschen"


def test_eigene_teil_namen_in_der_auswahl():
    """Ab 1.32.0: Ein eigener Name („Kartuschen“) steht für alle Artikel in der Auswahl, solange ihn einer benutzt."""
    namen = L.teil_namen([{"teil_name": "Kartuschen"}, {"teil_name": "flasche"}, {"teil_name": ""}, {}])
    assert namen["Kartuschen"] == "Kartuschen" and namen["Flaschen"] == "Flasche"
    assert list(namen) == sorted(namen, key=str.casefold)
    assert L.teil_namen([]) == dict(sorted(L.TEILE.items(), key=lambda x: x[0].casefold()))


def test_einzahl_mehrzahl_in_einem_namen_und_umbenennen():
    """Ab 1.33.0: „Kartusche(n)“ = 1 Kartusche / 3 Kartuschen; Umbenennen gilt für alle Artikel mit dem Namen."""
    assert L.formen("Kartusche(n)") == ("Kartusche", "Kartuschen") and L.formen("Set(s)") == ("Set", "Sets")
    assert L.formen("Flaschen") is None and L.formen("Stück (2)") is None
    assert L.menge_text(1, "Kartusche(n)") == "1 Kartusche" and L.menge_text(3, "Kartusche(n)") == "3 Kartuschen"
    assert L.menge_text(1, "Tabletten") == "1 Tablette"
    artikel = [{"teil": 10, "teil_name": "Kartuschen", "bestand": 40}, {"teil": 5, "teil_name": "Flaschen"},
               {"teil": 2}, {"teil_name": "Kartuschen"}]
    assert L.teil_umbenennen(artikel, "Kartuschen", "Kartusche(n)") == (2, "")
    assert [a.get("teil_name") for a in artikel] == ["Kartusche(n)", "Flaschen", None, "Kartusche(n)"]
    assert artikel[0]["bestand"] == 40 and L.teil_text(artikel[0], 1) == "1 Kartusche"
    assert L.teil_text(artikel[0], 4) == "4 Kartuschen"
    assert L.teil_umbenennen(artikel, "Stück", "Teil(e)") == (1, "") and artikel[2]["teil_name"] == "Teil(e)"
    assert L.teil_umbenennen(artikel, "Flaschen", "flasche")[1] and L.teil_umbenennen(artikel, "", "x")[1]
    assert "Kartusche(n)" in L.teil_namen(artikel)
