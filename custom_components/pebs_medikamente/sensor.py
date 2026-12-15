"""Sensoren: Nachbestellen (Anzahl), nächste Einnahme (Zeitpunkt) und zu prüfende Rezepte – für Kacheln und eigene
Automationen. Namen von Medikamenten stehen nur in Attributen, die nicht in den Verlauf geschrieben werden."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN, NAME, SIGNAL_NEU, VERSION


def geraet(entry_id: str) -> DeviceInfo:
    return DeviceInfo(identifiers={(DOMAIN, entry_id)}, name=NAME, manufacturer="peBs", model="Medikamente",
                      entry_type=DeviceEntryType.SERVICE, sw_version=VERSION)


async def async_setup_entry(hass: HomeAssistant, entry: Any, async_add_entities: AddEntitiesCallback) -> None:
    kern = entry.runtime_data
    async_add_entities([NachbestellenSensor(kern, entry.entry_id), NaechsteEinnahmeSensor(kern, entry.entry_id),
                        PruefenSensor(kern, entry.entry_id)])


class _Basis(SensorEntity):
    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, kern: Any, entry_id: str, schluessel: str) -> None:
        self._kern = kern
        self._attr_unique_id = f"{entry_id}_{schluessel}"
        self._attr_translation_key = schluessel
        self._attr_device_info = geraet(entry_id)
        self.entity_id = f"sensor.{DOMAIN}_{schluessel}"

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(self.hass, SIGNAL_NEU, self._neu))

    @callback
    def _neu(self) -> None:
        self.async_write_ha_state()


class NachbestellenSensor(_Basis):
    """Artikel, die nachbestellt werden sollten (nachbestellen, knapp oder leer)."""

    _attr_icon = "mdi:cart-outline"
    _attr_native_unit_of_measurement = "Artikel"
    _unrecorded_attributes = frozenset({"artikel"})

    def __init__(self, kern: Any, entry_id: str) -> None:
        super().__init__(kern, entry_id, "nachbestellen")

    @property
    def native_value(self) -> int:
        return int(self._kern.zaehler_aktuell()["nachbestellen"])

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        z = self._kern.zaehler_aktuell()
        return {"knapp": z["knapp"], "artikel": z["warn"]}


class NaechsteEinnahmeSensor(_Basis):
    """Nächste geplante Einnahme laut Einnahmeplan."""

    _attr_icon = "mdi:clock-outline"
    _attr_device_class = SensorDeviceClass.TIMESTAMP
    _unrecorded_attributes = frozenset({"heute"})

    def __init__(self, kern: Any, entry_id: str) -> None:
        super().__init__(kern, entry_id, "naechste_einnahme")

    @property
    def native_value(self) -> datetime | None:
        return self._kern.zaehler_aktuell()["naechste_einnahme"]

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        z = self._kern.zaehler_aktuell()
        return {"unbestaetigt": z["unbestaetigt"], "heute": z["heute"]}


class PruefenSensor(_Basis):
    """Eingelöste Rezepte, die sich nicht sicher einem Artikel zuordnen ließen."""

    _attr_icon = "mdi:clipboard-alert-outline"
    _attr_native_unit_of_measurement = "Rezepte"

    def __init__(self, kern: Any, entry_id: str) -> None:
        super().__init__(kern, entry_id, "zu_pruefen")

    @property
    def native_value(self) -> int:
        return int(self._kern.zaehler_aktuell()["pruefen"])
