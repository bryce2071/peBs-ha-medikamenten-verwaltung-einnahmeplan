"""Sensoren: Nachbestellen (Anzahl), nächste Einnahme (Zeitpunkt) und zu prüfende Rezepte – für Kacheln und eigene
Automationen. Namen von Medikamenten stehen nur in Attributen, die nicht in den Verlauf geschrieben werden.

Läuft der Dexcom-Teil, dazu die Sensoren der früheren Integration peBs Dexcom Sensorbestand mit denselben
Entitäts-IDs: sensor.dexcom_bestand (Sensoren im Haus; Attribut version zählt jede Änderung – daran erkennt die
Dexcom-Karte, dass sie neu laden muss), sensor.dexcom_sensor_ende (Zeitstempel) und sensor.dexcom_lieferung."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from homeassistant.util import dt as dt_util

from .const import DOMAIN, NAME, SIGNAL_NEU, VERSION
from .dexcom.const import GERAET, SENSOR_BESTAND, SENSOR_ENDE, SENSOR_LIEFERUNG, SIGNAL_AKTUALISIERT


def geraet(entry_id: str) -> DeviceInfo:
    return DeviceInfo(identifiers={(DOMAIN, entry_id)}, name=NAME, manufacturer="peBs", model="Medikamente",
                      entry_type=DeviceEntryType.SERVICE, sw_version=VERSION)


async def async_setup_entry(hass: HomeAssistant, entry: Any, async_add_entities: AddEntitiesCallback) -> None:
    kern = entry.runtime_data
    neu: list[SensorEntity] = [NachbestellenSensor(kern, entry.entry_id), NaechsteEinnahmeSensor(kern, entry.entry_id),
                               PruefenSensor(kern, entry.entry_id), HinweiseSensor(kern, entry.entry_id)]
    teil = kern.dexcom
    if teil is not None and teil.kern is not None:
        reg = er.async_get(hass)
        for entity_id in (SENSOR_BESTAND, SENSOR_ENDE, SENSOR_LIEFERUNG):
            # Zustände ohne Registry-Eintrag (z. B. noch von der früheren Pyscript-Fassung) wegräumen – sonst bekäme die
            # Entität eine andere ID (…_2)
            if reg.async_get(entity_id) is None and hass.states.get(entity_id) is not None:
                hass.states.async_remove(entity_id)
        neu += [DexcomBestand(teil.kern, entry.entry_id), DexcomEnde(teil.kern, entry.entry_id),
                DexcomLieferung(teil.kern, entry.entry_id)]
    async_add_entities(neu)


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


class HinweiseSensor(_Basis):
    """Einnahmen von heute, die wegen der Abstandsregeln verschoben sind oder besser ausfallen (ab 1.10.0)."""

    _attr_icon = "mdi:clock-alert-outline"
    _attr_native_unit_of_measurement = "Hinweise"
    _unrecorded_attributes = frozenset({"hinweise"})

    def __init__(self, kern: Any, entry_id: str) -> None:
        super().__init__(kern, entry_id, "einnahme_hinweise")

    @property
    def native_value(self) -> int:
        return len(self._kern.zaehler_aktuell()["hinweise"])

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return {"hinweise": self._kern.zaehler_aktuell()["hinweise"]}


# ---------------------------------------------------------------- Dexcom-Teil (wie früher peBs Dexcom Sensorbestand)


class _Dexcom(SensorEntity):
    """Gemeinsame Grundlage: kein Abfragen, Aktualisierung über das Signal des Dexcom-Kerns."""

    _attr_should_poll = False
    # Name = Gerät („Dexcom“) + Entität („Bestand“) → „Dexcom Bestand“ wie vorher
    _attr_has_entity_name = True

    def __init__(self, kern: Any, entry_id: str, entity_id: str, schluessel: str) -> None:
        self._kern = kern
        self.entity_id = entity_id
        self._attr_unique_id = f"{entry_id}_dexcom_{schluessel}"
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, f"{entry_id}_dexcom")}, name=GERAET,
                                            manufacturer=NAME, model="Dexcom-Sensorbestand",
                                            entry_type=DeviceEntryType.SERVICE, sw_version=VERSION)

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(self.hass, SIGNAL_AKTUALISIERT, self._aktualisiert))

    @callback
    def _aktualisiert(self) -> None:
        self.async_write_ha_state()


class DexcomBestand(_Dexcom):
    """Sensoren im Haus (Inventur + Lieferungen − gesetzte Sensoren)."""

    _attr_name = "Bestand"
    _attr_icon = "mdi:package-variant"
    _attr_native_unit_of_measurement = "Sensoren"
    _unrecorded_attributes = frozenset({"version", "aktueller_sensor", "warnungen"})

    def __init__(self, kern: Any, entry_id: str) -> None:
        super().__init__(kern, entry_id, SENSOR_BESTAND, "bestand")

    @property
    def native_value(self) -> int | None:
        return self._kern.anzeige.get("bestand")

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return dict(self._kern.anzeige.get("bestand_attr") or {})


class DexcomEnde(_Dexcom):
    """Ende des aktuellen Sensors."""

    _attr_name = "Sensorende"
    _attr_icon = "mdi:timer-sand"
    _attr_device_class = SensorDeviceClass.TIMESTAMP

    def __init__(self, kern: Any, entry_id: str) -> None:
        super().__init__(kern, entry_id, SENSOR_ENDE, "sensor_ende")

    @property
    def native_value(self) -> datetime | None:
        wert = self._kern.anzeige.get("ende")
        return dt_util.parse_datetime(wert) if wert else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return dict(self._kern.anzeige.get("ende_attr") or {})


class DexcomLieferung(_Dexcom):
    """Nächste Lieferung (–, angekündigt, überfällig, versendet, unterwegs, kommt heute …)."""

    _attr_name = "Lieferung"
    _attr_icon = "mdi:truck-delivery-outline"
    _unrecorded_attributes = frozenset({"naechste", "unterwegs"})

    def __init__(self, kern: Any, entry_id: str) -> None:
        super().__init__(kern, entry_id, SENSOR_LIEFERUNG, "lieferung")

    @property
    def native_value(self) -> str | None:
        return self._kern.anzeige.get("lieferung")

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        return dict(self._kern.anzeige.get("lieferung_attr") or {})
