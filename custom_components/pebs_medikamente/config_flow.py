"""Einrichtung und Optionen: nur die Seitenleiste. Alles andere (Artikel, Personen, Handys für Erinnerungen,
Ruhezeit) stellt man in der Karte ein."""

from __future__ import annotations

from typing import Any

import voluptuous as vol
from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers import selector

from .const import DOMAIN, NAME, OPT_SEITENLEISTE, OPT_TITEL, STANDARD_TITEL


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
    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self.async_create_entry(data=_werte(user_input))
        return self.async_show_form(step_id="init", data_schema=_schema(dict(self.config_entry.options)))
