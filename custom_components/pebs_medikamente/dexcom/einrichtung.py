"""Hilfen für die Optionen des Dexcom-Teils (Postfach, Sensorende, Transmitter, Handy, Seitenleiste, Link) – aus der
Einrichtung der früheren Integration „peBs Dexcom Sensorbestand“ übernommen."""

from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.selector import (
    BooleanSelector,
    DateSelector,
    EntitySelector,
    EntitySelectorConfig,
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    SelectOptionDict,
    SelectSelector,
    SelectSelectorConfig,
    SelectSelectorMode,
    TextSelector,
    TextSelectorConfig,
    TextSelectorType,
)

from . import mail
from .const import (
    ASSISTENT_DOMAIN,
    CONF_BENUTZER,
    CONF_MAIL,
    CONF_MAILS_AB,
    CONF_NOTIFY,
    CONF_ORDNER,
    CONF_PASSWORT,
    CONF_PORT,
    CONF_SENSORENDE,
    CONF_SERVER,
    CONF_TRANSMITTER_ENDE,
    CONF_TRANSMITTER_ID,
    MAIL_ASSISTENT,
    MAIL_EIGEN,
    MAIL_KEINE,
    OPT_LINK,
    OPT_SEITENLEISTE,
    OPT_TITEL,
    STANDARD_LINK,
    STANDARD_PORT,
    STANDARD_SERVER,
    STANDARD_TITEL,
    SUGARSENSE_DOMAIN,
    SUGARSENSE_REPO,
)

OPT_AN = "an"


def _imap_eintraege(hass: HomeAssistant) -> list[ConfigEntry]:
    return list(hass.config_entries.async_entries("imap"))


def assistent_da(hass: HomeAssistant) -> bool:
    """peBs Assistent ab 1.20.0 (mit Postfach-Diensten)."""
    return hass.services.has_service(ASSISTENT_DOMAIN, "postfach_lesen")


def mail_optionen(hass: HomeAssistant) -> list[SelectOptionDict]:
    optionen = []
    if assistent_da(hass):
        optionen.append(SelectOptionDict(value=MAIL_ASSISTENT, label="Über den peBs Assistenten (sein Postfach – "
                                                                      "er gibt die Dexcom-Mails gleich hierher)"))
    optionen += [
        SelectOptionDict(value="imap:" + e.entry_id,
                         label="IMAP-Integration: " + (e.title or e.data.get("username") or e.entry_id))
        for e in _imap_eintraege(hass)
    ]
    optionen.append(SelectOptionDict(value=MAIL_EIGEN, label="Eigene Zugangsdaten eingeben"))
    optionen.append(SelectOptionDict(value=MAIL_KEINE, label="Ohne Postfach (Lieferungen von Hand eintragen)"))
    return optionen


def mail_standard(hass: HomeAssistant) -> str:
    if assistent_da(hass):
        return MAIL_ASSISTENT
    eintraege = _imap_eintraege(hass)
    for e in eintraege:
        if "gmail" in str(e.data.get("server", "")).lower():
            return "imap:" + e.entry_id
    return "imap:" + eintraege[0].entry_id if eintraege else MAIL_KEINE


def zugang_aus_imap(hass: HomeAssistant, wert: str) -> dict | None:
    eintrag = hass.config_entries.async_get_entry(wert.split(":", 1)[1]) if wert.startswith("imap:") else None
    if eintrag is None:
        return None
    d = eintrag.data
    return {"server": d.get("server"), "port": int(d.get("port") or STANDARD_PORT), "benutzer": d.get("username"),
            "passwort": d.get("password"), "ordner": ""}


async def zugang_testen(hass: HomeAssistant, zugang: dict) -> str | None:
    """Meldet sich am Postfach an. Liefert None oder den Fehlerschlüssel."""
    try:
        await hass.async_add_executor_job(mail.zugang_pruefen, zugang)
    except mail.AnmeldungFehler:
        return "anmeldung"
    except Exception:  # noqa: BLE001 - Verbindung, Ordner, Zertifikat …
        return "verbindung"
    return None


def _sensorende_vorschlag(hass: HomeAssistant) -> str | None:
    """Sensorende-Sensor von Sugar Sense, falls vorhanden."""
    reg = er.async_get(hass)
    for e in reg.entities.values():
        if e.platform == SUGARSENSE_DOMAIN and str(e.unique_id).endswith("_sensor_end") and not e.disabled_by:
            return e.entity_id
    return None


def _zeitstempel_sensoren_da(hass: HomeAssistant) -> bool:
    return any(s.attributes.get("device_class") == "timestamp" and not s.entity_id.startswith("sensor.dexcom_")
               for s in hass.states.async_all("sensor"))


def notify_dienste(hass: HomeAssistant) -> list[str]:
    dienste = sorted((hass.services.async_services().get("notify") or {}).keys())
    vorn = [d for d in dienste if d.startswith("mobile_app_")]
    rest = [d for d in dienste
            if not d.startswith("mobile_app_") and d not in ("notify", "send_message", "persistent_notification")]
    return vorn + rest


def hinweis(hass: HomeAssistant) -> str:
    """Beschreibung über dem Formular: Sensorende-Quelle und Handy."""
    if _sensorende_vorschlag(hass) or _zeitstempel_sensoren_da(hass):
        teile = ["Sensorende: der Sensor, der das Ende der aktuellen Sensorsitzung als Zeitstempel liefert (z. B. von "
                 "Sugar Sense) – leer = Sensorwechsel nur per Etikett-Foto oder von Hand."]
    else:
        teile = [f"Keine passende CGM-Integration gefunden – für die automatische Erkennung des Sensorwechsels eignet "
                 f"sich [Sugar Sense]({SUGARSENSE_REPO}) (Marketplace). Ohne sie das Feld leer lassen."]
    if not any(d.startswith("mobile_app_") for d in notify_dienste(hass)):
        teile.append("Für Push-Meldungen braucht es die Home-Assistant-App auf dem Handy (mobile_app_…).")
    return " ".join(teile)


def schema(hass: HomeAssistant, werte: dict[str, Any]) -> vol.Schema:
    mail_wert = werte.get(CONF_MAIL) or MAIL_KEINE
    if (mail_wert.startswith("imap:") and zugang_aus_imap(hass, mail_wert) is None) or (
            mail_wert == MAIL_ASSISTENT and not assistent_da(hass)):
        mail_wert = mail_standard(hass)
    return vol.Schema({
        vol.Required(OPT_AN, default=bool(werte.get(OPT_AN, True))): BooleanSelector(),
        vol.Required(CONF_MAIL, default=mail_wert): SelectSelector(
            SelectSelectorConfig(options=mail_optionen(hass), mode=SelectSelectorMode.LIST)),
        vol.Optional(CONF_MAILS_AB, description={"suggested_value": werte.get(CONF_MAILS_AB) or None}): DateSelector(),
        vol.Optional(CONF_SENSORENDE, description={"suggested_value": werte.get(CONF_SENSORENDE) or None}):
            EntitySelector(EntitySelectorConfig(domain="sensor", device_class="timestamp")),
        vol.Optional(CONF_TRANSMITTER_ENDE, description={"suggested_value": werte.get(CONF_TRANSMITTER_ENDE) or None}):
            EntitySelector(EntitySelectorConfig(domain="sensor", device_class="timestamp")),
        vol.Optional(CONF_TRANSMITTER_ID, description={"suggested_value": werte.get(CONF_TRANSMITTER_ID) or None}):
            EntitySelector(EntitySelectorConfig(domain="sensor")),
        vol.Optional(CONF_NOTIFY, description={"suggested_value": werte.get(CONF_NOTIFY) or None}): SelectSelector(
            SelectSelectorConfig(options=notify_dienste(hass), custom_value=True, mode=SelectSelectorMode.DROPDOWN)),
        vol.Required(OPT_SEITENLEISTE, default=bool(werte.get(OPT_SEITENLEISTE, True))): BooleanSelector(),
        vol.Required(OPT_TITEL, default=werte.get(OPT_TITEL) or STANDARD_TITEL): TextSelector(),
        vol.Required(OPT_LINK, default=werte.get(OPT_LINK) or STANDARD_LINK): TextSelector(),
    })


def zugang_schema(werte: dict[str, Any], passwort_noetig: bool) -> vol.Schema:
    pw = vol.Required(CONF_PASSWORT) if passwort_noetig else vol.Optional(CONF_PASSWORT)
    return vol.Schema({
        vol.Required(CONF_SERVER, default=werte.get(CONF_SERVER) or STANDARD_SERVER): TextSelector(),
        vol.Required(CONF_PORT, default=int(werte.get(CONF_PORT) or STANDARD_PORT)): NumberSelector(
            NumberSelectorConfig(min=1, max=65535, mode=NumberSelectorMode.BOX)),
        vol.Required(CONF_BENUTZER, description={"suggested_value": werte.get(CONF_BENUTZER) or None}): TextSelector(
            TextSelectorConfig(type=TextSelectorType.EMAIL)),
        pw: TextSelector(TextSelectorConfig(type=TextSelectorType.PASSWORD)),
        vol.Optional(CONF_ORDNER, description={"suggested_value": werte.get(CONF_ORDNER) or ""}): TextSelector(),
    })


def zugang_aus_eingabe(werte: dict[str, Any]) -> dict[str, Any]:
    return {"server": str(werte.get(CONF_SERVER) or "").strip(), "port": int(werte.get(CONF_PORT) or STANDARD_PORT),
            "benutzer": str(werte.get(CONF_BENUTZER) or "").strip(), "passwort": str(werte.get(CONF_PASSWORT) or ""),
            "ordner": str(werte.get(CONF_ORDNER) or "").strip()}


def optionen_sauber(werte: dict[str, Any]) -> dict[str, Any]:
    """Optionen des Dexcom-Teils (Postfach, Sensorende, Transmitter, Seitenleiste, Link) – wie früher."""
    link = str(werte.get(OPT_LINK) or "").strip() or STANDARD_LINK
    if not link.startswith("/"):
        link = "/" + link
    aus = {
        CONF_MAIL: werte.get(CONF_MAIL) or MAIL_KEINE,
        CONF_SENSORENDE: werte.get(CONF_SENSORENDE) or "",
        CONF_TRANSMITTER_ENDE: werte.get(CONF_TRANSMITTER_ENDE) or "",
        CONF_TRANSMITTER_ID: werte.get(CONF_TRANSMITTER_ID) or "",
        OPT_SEITENLEISTE: bool(werte.get(OPT_SEITENLEISTE, True)),
        OPT_TITEL: str(werte.get(OPT_TITEL) or "").strip() or STANDARD_TITEL,
        OPT_LINK: link,
    }
    if aus[CONF_MAIL] == MAIL_EIGEN:
        z = zugang_aus_eingabe(werte)
        aus.update({CONF_SERVER: z["server"], CONF_PORT: z["port"], CONF_BENUTZER: z["benutzer"],
                    CONF_PASSWORT: z["passwort"], CONF_ORDNER: z["ordner"]})
    return aus
