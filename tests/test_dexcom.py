"""Dexcom-Teil (früher die Integration peBs Dexcom Sensorbestand): Einstellungen übernehmen und warten, solange die
frühere Integration da ist; nach ihrem Entfernen übernehmen – mit denselben Sensor-IDs, Karte, Seite und Daten in
<config>/dexcom; Dienste pebs_medikamente.dexcom_*; Optionen „Allgemein“ und „Dexcom“. Alle Beispieldaten sind frei
erfunden."""

import json
from pathlib import Path

import pytest
from conftest import DOMAIN, dienst, einrichten

import ha_attrappe

ALT_DATA = {"mail": "keine"}
ALT_OPTIONEN = {"mail": "keine", "sensorende": "sensor.cgm_sensorende", "transmitter_ende": "", "transmitter_id": "",
                "seitenleiste": True, "titel": "Dexcom", "link": "/dexcom-bestand"}


def alte_integration(hass, **optionen):
    alt = ha_attrappe.ConfigEntry(hass, {**ALT_OPTIONEN, **optionen}, domain="dexcom_bestand", entry_id="alt1",
                                  data=dict(ALT_DATA))
    hass.config_entries.liste.append(alt)
    return alt


def eintrag(hass):
    return hass.config_entries.async_entries(DOMAIN)[0]


async def neu_laden(hass, entry):
    """Wie Home Assistant: entladen (alle async_on_unload) und wieder einrichten."""
    from custom_components import pebs_medikamente  # noqa: PLC0415

    assert await pebs_medikamente.async_unload_entry(hass, entry)
    while entry.beim_entladen:
        erg = entry.beim_entladen.pop()()
        if erg is not None and hasattr(erg, "__await__"):
            await erg
    assert await pebs_medikamente.async_setup_entry(hass, entry)
    hass.spaeter.clear()
    return entry.runtime_data


def flow(hass):
    from custom_components.pebs_medikamente.config_flow import MedikamenteOptionsFlow  # noqa: PLC0415

    f = MedikamenteOptionsFlow()
    f.hass = hass
    f.config_entry = eintrag(hass)
    return f


@pytest.mark.asyncio
async def test_wartet_solange_die_fruehere_integration_da_ist(hass):
    alt = alte_integration(hass)
    kern = await einrichten(hass)
    e = eintrag(hass)
    # Einstellungen übernommen – Daten bleiben, wo sie sind
    assert e.options["dexcom"] == {"an": True, "von": "alt1", "data": ALT_DATA, "optionen": ALT_OPTIONEN}
    assert e.options["seitenleiste"] is True and e.options["titel"] == "Medikamente"
    assert kern.dexcom.status == "wartet" and kern.dexcom.kern is None
    assert kern.ergebnis()["dexcom"] == {"status": "wartet", "zeigen": True, "alt": True, "seite": "/dexcom-bestand"}
    # nichts doppelt: keine Sensoren, keine Karte, keine Seite
    assert hass.states.get("sensor.dexcom_bestand") is None
    assert "dexcom-bestand" not in hass.panels
    assert not any("pebs-medikamente-dexcom.js" in u for u in hass.extra_js)
    # Dienste erst, wenn er läuft – so gehen Mails des peBs Assistenten bis dahin an dexcom_bestand
    assert not hass.services.has_service(DOMAIN, "dexcom_liste")
    assert not hass.services.has_service(DOMAIN, "dexcom_mails_uebernehmen")
    assert hass.services.has_service(DOMAIN, "liste")
    with pytest.raises(ha_attrappe.ServiceValidationError, match="wartet"):
        await kern.dexcom.async_dienst("dexcom_liste", {})
    # auch deaktiviert belegt sie noch die Sensor-IDs
    alt.disabled_by = "user"
    kern = await neu_laden(hass, e)
    assert kern.dexcom.status == "wartet"
    # Optionen „Dexcom“ gibt es erst nach dem Entfernen
    r = await flow(hass).async_step_dexcom()
    assert r == {"type": "abort", "reason": "dexcom_alt"}
    # Entfernen löst das Neuladen aus
    hass.config_entries.entfernen(alt)
    assert hass.config_entries.neu_laden == [e.entry_id]


@pytest.mark.asyncio
async def test_uebernimmt_nach_dem_entfernen_mit_denselben_sensoren(hass, tmp_path):
    alt = alte_integration(hass)
    kern = await einrichten(hass)
    e = eintrag(hass)
    hass.config_entries.entfernen(alt)
    # Zustand ohne Registry-Eintrag (z. B. aus der Pyscript-Fassung) wird weggeräumt statt …_2
    hass.states.setzen("sensor.dexcom_bestand", "3")
    kern = await neu_laden(hass, e)
    assert kern.dexcom.status == "aktiv"
    assert kern.ergebnis()["dexcom"]["status"] == "aktiv"
    assert hass.services.has_service(DOMAIN, "dexcom_mails_uebernehmen")
    # Sensoren mit den alten IDs, Karte und Seite „Dexcom“ wie früher
    for entity_id in ("sensor.dexcom_bestand", "sensor.dexcom_sensor_ende", "sensor.dexcom_lieferung"):
        assert entity_id in hass.entitaeten, entity_id
    assert hass.entitaeten["sensor.dexcom_bestand"]._attr_unique_id == f"{e.entry_id}_dexcom_bestand"
    assert "version" in hass.states.get("sensor.dexcom_bestand").attributes
    assert hass.panels["dexcom-bestand"]["webcomponent_name"] == "dexcom-panel"
    assert hass.panels["dexcom-bestand"]["sidebar_title"] == "Dexcom"
    assert any("pebs-medikamente-dexcom.js" in u for u in hass.extra_js)
    # Dienste wie früher dexcom_bestand.<name>
    r = await dienst(hass, "dexcom_inventur", bestand={"G7": 5})
    assert r["ok"], r
    assert hass.states.get("sensor.dexcom_bestand").state == "5"
    liste = await dienst(hass, "dexcom_liste")
    assert isinstance(liste, dict) and liste
    r = await dienst(hass, "dexcom_mails_uebernehmen", mails=[
        {"uid": "7", "datum": "2026-12-01T10:00:00+01:00", "von": "info@example.com", "betreff": "Hallo",
         "text": "Nichts von Bedeutung.", "id": "m1"}])
    assert r["ok"] and r["mails"]["7"]["typ"] == "andere", r
    # Daten im selben Ordner wie bei der früheren Integration
    assert json.loads((Path(tmp_path) / "dexcom" / "dexcom.json").read_text())["inventur"]["bestand"]["G7"] == 5
    # Medikamente-Dienste laufen weiter
    assert (await dienst(hass, "liste"))["ok"]


@pytest.mark.asyncio
async def test_ohne_fruehere_integration_aus_bis_man_einschaltet(hass):
    kern = await einrichten(hass)
    assert kern.dexcom.status == "aus" and kern.ergebnis()["dexcom"]["zeigen"] is False
    assert hass.states.get("sensor.dexcom_bestand") is None
    assert not hass.services.has_service(DOMAIN, "dexcom_liste")
    with pytest.raises(ha_attrappe.ServiceValidationError, match="aus"):
        await kern.dexcom.async_dienst("dexcom_liste", {})
    f = flow(hass)
    r = await f.async_step_init()
    assert r == {"type": "menu", "step_id": "init", "menu_options": ["allgemein", "dexcom"]}
    r = await f.async_step_dexcom()
    assert r["type"] == "form" and r["description_placeholders"]["hinweis"]
    assert r["data_schema"].schema  # Formular mit Feldern
    an = next(k for k in r["data_schema"].schema if str(k) == "an")
    assert an.default is False  # aus, bis man einschaltet
    r = await f.async_step_dexcom({"an": True, "mail": "keine", "seitenleiste": False, "titel": " Sensoren ",
                                   "link": "pebs-medikamente?pebs_med=sensoren"})
    assert r["type"] == "create_entry"
    dex = r["data"]["dexcom"]
    assert dex["an"] is True and dex["optionen"]["link"] == "/pebs-medikamente?pebs_med=sensoren"
    assert dex["optionen"]["titel"] == "Sensoren" and dex["optionen"]["seitenleiste"] is False
    assert r["data"]["titel"] == "Medikamente"  # „Allgemein“ bleibt
    e = eintrag(hass)
    e.options = r["data"]
    kern = await neu_laden(hass, e)
    assert kern.dexcom.status == "aktiv" and hass.services.has_service(DOMAIN, "dexcom_liste")
    assert "dexcom-bestand" not in hass.panels  # Seite „Dexcom“ abgewählt
    assert any("pebs-medikamente-dexcom.js" in u for u in hass.extra_js)
    # „Allgemein“ ändert nur die Seitenleiste von peBs Medikamente
    r = await flow(hass).async_step_allgemein({"seitenleiste": False, "titel": "Meds"})
    assert r["data"]["seitenleiste"] is False and r["data"]["titel"] == "Meds" and r["data"]["dexcom"] == dex
    # wieder ausschalten: keine Dexcom-Dienste, Sensoren und Karte mehr (die Daten bleiben)
    r = await flow(hass).async_step_dexcom({"an": False, "mail": "keine", "seitenleiste": False, "titel": "Sensoren",
                                            "link": "/dexcom-bestand"})
    e.options = r["data"]
    kern = await neu_laden(hass, e)
    assert kern.dexcom.status == "aus" and not hass.services.has_service(DOMAIN, "dexcom_liste")
    assert not any("pebs-medikamente-dexcom.js" in u for u in hass.extra_js)


@pytest.mark.asyncio
async def test_dexcom_dienste_mit_zugriff(hass):
    alte_integration(hass)
    await einrichten(hass)
    e = eintrag(hass)
    hass.config_entries.entfernen(hass.config_entries.async_entries("dexcom_bestand")[0])
    await neu_laden(hass, e)
    await dienst(hass, "einstellungen", user_id="admin", nur_admins=True)
    with pytest.raises(ha_attrappe.Unauthorized):
        await dienst(hass, "dexcom_liste", user_id="kind")
    assert await dienst(hass, "dexcom_liste", user_id="admin")
    r = await dienst(hass, "dexcom_einstellungen", notify="mobile_app_testhandy")
    assert r["ok"] and r["einstellungen"]["notify"] == "mobile_app_testhandy"
