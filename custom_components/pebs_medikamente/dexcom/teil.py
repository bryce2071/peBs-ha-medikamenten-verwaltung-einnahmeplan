"""Dexcom-Teil in peBs Medikamente einbinden: Einstellungen der früheren Integration übernehmen, entscheiden, ob er
läuft, und die Dienste ``pebs_medikamente.dexcom_*`` an den Kern weitergeben.

Solange die frühere Integration „peBs Dexcom Sensorbestand“ (dexcom_bestand) eingerichtet ist (auch deaktiviert – ihre
Entitäten belegen dann noch die IDs sensor.dexcom_…), wartet der Teil: Er übernimmt nur ihre Einstellungen (Postfach,
Sensorende, Transmitter, Seitenleiste, Link) in die Optionen dieses Eintrags (``dexcom``). Wird sie entfernt, läuft er
nach dem nächsten Laden mit denselben Daten in ``<config>/dexcom/`` weiter – mit denselben Sensoren
(sensor.dexcom_bestand …), derselben Karte (custom:dexcom-karte) und derselben Seite in der Seitenleiste.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError

from .const import ALT_DOMAIN, DIENSTE, OPT_DEXCOM
from .kern import DexcomKern

_LOGGER = logging.getLogger(__name__)


@dataclass
class Eintrag:
    """Ersatz für den Eintrag der früheren Integration: Kennung, Daten und Optionen (für DexcomKern)."""

    entry_id: str
    data: dict[str, Any] = field(default_factory=dict)
    options: dict[str, Any] = field(default_factory=dict)


def alter_eintrag(hass: HomeAssistant) -> ConfigEntry | None:
    return next(iter(hass.config_entries.async_entries(ALT_DOMAIN)), None)


def uebernehmen(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, Any]:
    """Solange es die frühere Integration gibt, ihre Einstellungen in die Optionen dieses Eintrags spiegeln.
    Aufruf beim Einrichten, bevor der Zuhörer für geänderte Optionen angemeldet ist (kein Neuladen)."""
    dex = dict(entry.options.get(OPT_DEXCOM) or {})
    alt = alter_eintrag(hass)
    if alt is None:
        return dex
    neu = {**dex, "an": True, "von": alt.entry_id, "data": dict(alt.data), "optionen": dict(alt.options)}
    if neu != dex:
        hass.config_entries.async_update_entry(entry, options={**entry.options, OPT_DEXCOM: neu})
        _LOGGER.info("peBs Medikamente: Einstellungen von peBs Dexcom Sensorbestand übernommen")
    return neu


class DexcomTeil:
    """Läuft, wenn er eingeschaltet ist (bei einer Übernahme automatisch) und die frühere Integration entfernt ist."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        self.hass = hass
        self.dex = uebernehmen(hass, entry)
        alt = alter_eintrag(hass)
        self.alt_da = alt is not None
        self.alt_aktiv = alt is not None
        self.aktiv = bool(self.dex.get("an")) and not self.alt_aktiv
        self.kern: DexcomKern | None = None
        if self.aktiv:
            eintrag = Eintrag(str(self.dex.get("von") or f"{entry.entry_id}_dexcom"), dict(self.dex.get("data") or {}),
                              dict(self.dex.get("optionen") or {}))
            self.kern = DexcomKern(hass, eintrag)

    @property
    def optionen(self) -> dict[str, Any]:
        return dict(self.dex.get("optionen") or {})

    @property
    def status(self) -> str:
        """aktiv | wartet (frühere Integration läuft noch) | aus"""
        if self.aktiv:
            return "aktiv"
        return "wartet" if self.alt_aktiv else "aus"

    async def async_start(self) -> None:
        if self.kern is not None:
            await self.kern.async_start()

    async def async_stop(self) -> None:
        if self.kern is not None:
            await self.kern.async_stop()

    async def async_dienst(self, name: str, daten: dict[str, Any]) -> dict[str, Any]:
        kurz = name.removeprefix("dexcom_")
        if kurz not in DIENSTE:
            raise ServiceValidationError(f"Unbekannter Dexcom-Dienst {name}.")
        if self.kern is None:
            if self.alt_aktiv:
                raise ServiceValidationError(
                    "Der Dexcom-Teil wartet: peBs Dexcom Sensorbestand ist noch eingerichtet – dessen Dienste "
                    "dexcom_bestand.* nutzen oder die Integration entfernen.")
            raise ServiceValidationError(
                "Der Dexcom-Teil ist aus – einschalten unter Einstellungen › Geräte & Dienste › peBs Medikamente › "
                "Konfigurieren › Dexcom.")
        return await self.kern.async_dienst(kurz, daten)
