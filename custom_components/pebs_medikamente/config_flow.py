"""Einrichtung und Optionen. Einrichtung: nur die Seitenleiste – Artikel, Personen und das Handy für Erinnerungen stellt
man in der Karte ein. Optionen (Konfigurieren): „Allgemein“ (Seitenleiste) und „Dexcom“ (Postfach, Sensorende,
Transmitter, Handy, eigene Seite „Dexcom“) für den Dexcom-Teil, der die frühere Integration peBs Dexcom Sensorbestand
ersetzt."""

from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry, ConfigEntryState, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers import selector

from .const import DOMAIN, NAME, OPT_SEITENLEISTE, OPT_TITEL, STANDARD_TITEL
from .dexcom import einrichtung as E
from .dexcom.const import (
    CONF_MAIL,
    CONF_MAILS_AB,
    CONF_NOTIFY,
    CONF_PASSWORT,
    CONF_SENSORENDE,
    CONF_TRANSMITTER_ENDE,
    CONF_TRANSMITTER_ID,
    MAIL_ASSISTENT,
    MAIL_EIGEN,
    OPT_DEXCOM,
)


def _schema(werte: dict[str, Any]) -> vol.Schema:
    return vol.Schema({
        vol.Optional(OPT_SEITENLEISTE, default=bool(werte.get(OPT_SEITENLEISTE, True))): selector.BooleanSelector(),
        vol.Optional(OPT_TITEL, default=str(werte.get(OPT_TITEL) or STANDARD_TITEL)): selector.TextSelector(),
    })


def _werte(eingabe: dict[str, Any]) -> dict[str, Any]:
    return {OPT_SEITENLEISTE: bool(eingabe.get(OPT_SEITENLEISTE, True)),
            OPT_TITEL: " ".join(str(eingabe.get(OPT_TITEL) or "").split())[:40] or STANDARD_TITEL}


class MedikamenteConfigFlow(ConfigFlow, domain=DOMAIN):
    """Einrichtung: ein Eintrag genügt."""

    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if self._async_current_entries():
            return self.async_abort(reason="single_instance_allowed")
        if user_input is not None:
            return self.async_create_entry(title=NAME, data={}, options=_werte(user_input))
        return self.async_show_form(step_id="user", data_schema=_schema({}))

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return MedikamenteOptionsFlow()


class MedikamenteOptionsFlow(OptionsFlow):
    def __init__(self) -> None:
        self._werte: dict[str, Any] = {}

    def _teil(self) -> Any:
        e = self.config_entry
        kern = e.runtime_data if e.state is ConfigEntryState.LOADED else None
        return getattr(kern, "dexcom", None)

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        return self.async_show_menu(step_id="init", menu_options=["allgemein", "dexcom"])

    async def async_step_allgemein(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self.async_create_entry(data={**self.config_entry.options, **_werte(user_input)})
        return self.async_show_form(step_id="allgemein", data_schema=_schema(dict(self.config_entry.options)))

    def _dexcom_aktuell(self) -> dict[str, Any]:
        dex = dict(self.config_entry.options.get(OPT_DEXCOM) or {})
        # ohne frühere Integration ist der Dexcom-Teil aus, bis man ihn hier einschaltet
        werte = {**(dex.get("data") or {}), **(dex.get("optionen") or {}), E.OPT_AN: bool(dex.get("an", False))}
        teil = self._teil()
        einst = teil.kern.daten["einstellungen"] if teil is not None and teil.kern is not None else {}
        werte.setdefault(CONF_NOTIFY, einst.get("notify") or "")
        werte.setdefault(CONF_MAILS_AB, einst.get("gmail_ab") or "")
        return werte

    async def async_step_dexcom(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        teil = self._teil()
        if teil is not None and teil.alt_aktiv:
            return self.async_abort(reason="dexcom_alt")
        fehler: dict[str, str] = {}
        aktuell = self._dexcom_aktuell()
        if user_input is not None:
            # Geleerte Felder kommen nicht mit – dann bewusst leer statt alter Wert
            self._werte = {**aktuell, CONF_SENSORENDE: "", CONF_TRANSMITTER_ENDE: "", CONF_TRANSMITTER_ID: "",
                           CONF_NOTIFY: "", CONF_MAILS_AB: "", **user_input}
            quelle = str(user_input.get(CONF_MAIL) or "")
            if not user_input.get(E.OPT_AN):
                return await self._dexcom_fertig()
            if quelle == MAIL_EIGEN:
                return await self.async_step_dexcom_zugang()
            if quelle == MAIL_ASSISTENT and not E.assistent_da(self.hass):
                fehler["base"] = "assistent"
            elif quelle.startswith("imap:"):
                zugang = E.zugang_aus_imap(self.hass, quelle)
                f = await E.zugang_testen(self.hass, zugang) if zugang else "verbindung"
                if f is None:
                    return await self._dexcom_fertig()
                fehler["base"] = f
            else:
                return await self._dexcom_fertig()
        werte = {**aktuell, **(user_input or {})}
        return self.async_show_form(step_id="dexcom", data_schema=E.schema(self.hass, werte), errors=fehler,
                                    description_placeholders={"hinweis": E.hinweis(self.hass)})

    async def async_step_dexcom_zugang(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        fehler: dict[str, str] = {}
        gespeichert = (self.config_entry.options.get(OPT_DEXCOM) or {}).get("optionen") or {}
        if user_input is not None:
            eingabe = dict(user_input)
            if not eingabe.get(CONF_PASSWORT):
                eingabe[CONF_PASSWORT] = gespeichert.get(CONF_PASSWORT) or ""
            f = await E.zugang_testen(self.hass, E.zugang_aus_eingabe(eingabe))
            if f is None:
                self._werte.update(eingabe)
                return await self._dexcom_fertig()
            fehler["base"] = f
        werte = {**self._werte, **(user_input or {})}
        werte.pop(CONF_PASSWORT, None)
        return self.async_show_form(step_id="dexcom_zugang",
                                    data_schema=E.zugang_schema(werte, not gespeichert.get(CONF_PASSWORT)),
                                    errors=fehler)

    async def _dexcom_fertig(self) -> ConfigFlowResult:
        w = self._werte
        dex = dict(self.config_entry.options.get(OPT_DEXCOM) or {})
        dex.update(an=bool(w.get(E.OPT_AN, True)), optionen=E.optionen_sauber(w))
        teil = self._teil()
        if teil is not None and teil.kern is not None:
            neu = {"notify": str(w.get(CONF_NOTIFY) or "").replace("notify.", "").strip()}
            if w.get(CONF_MAILS_AB):
                neu["gmail_ab"] = w[CONF_MAILS_AB]
            await teil.kern.async_einstellungen_setzen(neu)
        return self.async_create_entry(data={**self.config_entry.options, OPT_DEXCOM: dex})
