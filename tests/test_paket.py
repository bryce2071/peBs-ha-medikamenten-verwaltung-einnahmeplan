"""Paket: Versionsnummern gleich, Dienste angemeldet und übersetzt, Übersetzungen gleich aufgebaut, Karte vorhanden,
Konfiguration und Daten ohne echte Namen."""

import json
from pathlib import Path
import re

from conftest import PAKET
import yaml

KARTE = PAKET / "frontend" / "pebs-medikamente-karte.js"
DEXCOM_KARTE = PAKET / "frontend" / "pebs-medikamente-dexcom.js"
REPO = PAKET.parents[1]


def dexcom_dienste() -> set[str]:
    """pebs_medikamente.dexcom_<name> aus const.DEXCOM_DIENSTE"""
    const = (PAKET / "const.py").read_text()
    block = re.search(r"^DEXCOM_DIENSTE = \(([^)]*)\)", const, re.M | re.S).group(1)
    return set(re.findall(r'"(dexcom_\w+)"', block))


def test_versionen_gleich():
    manifest = json.loads((PAKET / "manifest.json").read_text())["version"]
    const = re.search(r'^VERSION = "([^"]+)"', (PAKET / "const.py").read_text(), re.M).group(1)
    js = re.search(r'const VERSION = "([^"]+)"', KARTE.read_text()).group(1)
    dexcom = re.search(r'const DXK_VERSION = "([^"]+)"', DEXCOM_KARTE.read_text()).group(1)
    assert manifest == const == js == dexcom
    # Die Action „Release“ liest jede Versionsnummer in frontend/*.js – der Code-Leser hat keine eigene
    assert not re.search(r"\b[A-Z_]*VERSION\s*=\s*[\"']\d", (PAKET / "frontend" / "pebs-medikamente-dm.js").read_text())


def test_dienste_angemeldet_und_uebersetzt():
    dienste = yaml.safe_load((PAKET / "services.yaml").read_text())
    const = (PAKET / "const.py").read_text()
    angemeldet = set(re.findall(r'^DIENST_\w+ = "(\w+)"', const, re.M))
    assert angemeldet | dexcom_dienste() == set(dienste)
    assert len(dexcom_dienste()) == 17
    for sprache in ("de", "en"):
        t = json.loads((PAKET / "translations" / f"{sprache}.json").read_text())
        for name, inhalt in dienste.items():
            assert name in t["services"], (sprache, name)
            for feld in ((inhalt or {}).get("fields") or {}):
                assert feld in t["services"][name]["fields"], (sprache, name, feld)
            for feld, info in ((inhalt or {}).get("fields") or {}).items():
                auswahl = (info.get("selector") or {}).get("select")
                if auswahl and auswahl.get("translation_key"):
                    optionen = t["selector"][auswahl["translation_key"]]["options"]
                    assert set(auswahl["options"]) == set(optionen), (sprache, name, feld)


def test_dienste_in_der_kern_klasse():
    kern = (PAKET / "kern.py").read_text()
    dexcom = (PAKET / "dexcom" / "kern.py").read_text()
    dexcom_const = (PAKET / "dexcom" / "const.py").read_text()
    for name in yaml.safe_load((PAKET / "services.yaml").read_text()):
        if name.startswith("dexcom_"):
            kurz = name.removeprefix("dexcom_")
            assert f"async def _dienst_{kurz}(" in dexcom, name
            assert f'"{kurz}"' in dexcom_const, name  # in dexcom.const.DIENSTE
        else:
            assert f"async def _dienst_{name}(" in kern, name


def test_uebersetzungen_gleiche_schluessel():
    def schluessel(d, p=""):
        aus = set()
        for k, v in d.items():
            aus.add(p + k)
            if isinstance(v, dict):
                aus |= schluessel(v, p + k + ".")
        return aus

    de = json.loads((PAKET / "translations" / "de.json").read_text())
    en = json.loads((PAKET / "translations" / "en.json").read_text())
    assert schluessel(de) == schluessel(en)


def test_keine_platzhalter():
    """Home Assistant liest {…} als Platzhalter – nur {hinweis} im Dexcom-Schritt (config_flow setzt ihn)."""

    def texte(x, pfad=""):
        if isinstance(x, dict):
            for k, v in x.items():
                yield from texte(v, f"{pfad}.{k}")
        elif isinstance(x, str):
            yield pfad, x

    for sprache in ("de", "en"):
        t = json.loads((PAKET / "translations" / f"{sprache}.json").read_text())
        for pfad, text in texte(t):
            erlaubt = {"{hinweis}"} if pfad == ".options.step.dexcom.description" else set()
            assert set(re.findall(r"\{[^}]*\}", text)) <= erlaubt, (sprache, pfad, text)
    assert 'description_placeholders={"hinweis":' in (PAKET / "config_flow.py").read_text()


def test_karte_und_seite_werden_angemeldet():
    js = KARTE.read_text()
    assert 'customElements.define("pebs-medikamente-karte"' in js
    assert 'customElements.define("pebs-medikamente-panel"' in js
    const = (PAKET / "const.py").read_text()
    assert 'PANEL_ELEMENT = "pebs-medikamente-panel"' in const and 'KARTE_DATEI = "pebs-medikamente-karte.js"' in const
    # alle Dienste, die die Karte aufruft, gibt es
    dienste = set(yaml.safe_load((PAKET / "services.yaml").read_text()))
    aufgerufen = set(re.findall(r'_dienst\("(\w+)"', js)) | set(re.findall(r'_mitKnopf\(el, "(\w+)"', js))
    assert aufgerufen <= dienste, aufgerufen - dienste
    # Dexcom-Karte und -Seite wie bei der früheren Integration; ihre Dienste gibt es als pebs_medikamente.dexcom_*
    dx = DEXCOM_KARTE.read_text()
    assert 'customElements.define("dexcom-karte"' in dx and 'customElements.define("dexcom-panel"' in dx
    dx_aufgerufen = set(re.findall(r'_dienst\("(dexcom_\w+)"', dx))
    assert dx_aufgerufen and dx_aufgerufen <= dexcom_dienste(), dx_aufgerufen - dexcom_dienste()
    assert "./pebs-medikamente-dm.js" in dx and "dexcom-dm.js" not in dx
    dx_const = (PAKET / "dexcom" / "const.py").read_text()
    assert 'PANEL_ELEMENT = "dexcom-panel"' in dx_const and 'PANEL_PFAD = "dexcom-bestand"' in dx_const


def test_gemeinsame_bausteine_vollstaendig():
    js = KARTE.read_text()
    for teil in ("Rückmeldung beim Speichern", "Animierter Aktualisieren-Knopf", "✕ zum Leeren",
                 "Markieren und kopieren", "Weitergeben"):
        assert f"// ------------------------------------------------------------------ {teil}" in js, teil
    for klasse in ("PebsSpeichern", "PebsAktualisieren", "PebsLeeren", "PebsMarkieren", "PebsWeitergeben"):
        assert f"class {klasse} {{" in js, klasse


def test_manifest_und_hacs():
    m = json.loads((PAKET / "manifest.json").read_text())
    assert m["domain"] == "pebs_medikamente" and m["config_flow"] and m["single_config_entry"]
    assert m["name"].startswith("peBs ")
    hacs = json.loads((REPO / "hacs.json").read_text())
    assert hacs["name"] == m["name"]


def test_keine_echten_daten_im_repo():
    """Öffentliches Repo: Beispiele sind erfunden – keine Adressen, Mails oder Telefonnummern."""
    for pfad in [*REPO.glob("custom_components/**/*.py"), *REPO.glob("tests/*.py"), REPO / "README.md"]:
        text = Path(pfad).read_text(encoding="utf-8")
        assert not re.search(r"[\w.+-]+@(?!example\.)[\w-]+\.(de|com|net)\b", text), pfad
        assert not re.search(r"\b\d{5} [A-ZÄÖÜ][a-zäöüß]+\b(?<!Musterstadt)", text), pfad
