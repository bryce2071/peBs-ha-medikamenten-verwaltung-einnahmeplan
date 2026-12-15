"""peBs Medikamente – Medikamente und Diabetesbedarf in Home Assistant.

Je Person ein eigener Bestand (derselbe Artikel für zwei Personen = zwei Artikel, nie zusammengezählt): Tabletten,
Insulin, Teststreifen, CGM-Sensoren, Infusionssets, Kanülen … Verbrauch nach Einnahmeplan (mit „genommen“ /
„nicht genommen“), fest pro Tag, alle n Tage (Wechsel), aus einem Sensor (z. B. Insulin pro Tag) oder nach Bedarf;
daraus „reicht bis“ und „nachbestellen ab“. Erinnerungen als Push mit Knöpfen (Home-Assistant-App). Eingelöste
Rezepte aus dem peBs Assistenten buchen sich selbst in den Bestand (Dienst ``rezept``), Packungen lassen sich über
den Code (PZN, Verfall, Charge) erfassen.

Daten: ``.storage/pebs_medikamente``. Karte ``custom:pebs-medikamente-karte`` (wird automatisch geladen), optional
eigener Eintrag in der Seitenleiste. Websocket ``pebs_medikamente/daten`` und ``pebs_medikamente/abonnieren``.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import voluptuous as vol
from homeassistant.components import frontend, panel_custom, websocket_api
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse, callback
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.typing import ConfigType

from .const import (
    DIENSTE,
    DOMAIN,
    KARTE_URL,
    NAME,
    NUR_ANTWORT,
    OPT_SEITENLEISTE,
    OPT_TITEL,
    PANEL_ELEMENT,
    PANEL_PFAD,
    SIGNAL_NEU,
    SPEICHER_SCHLUESSEL,
    SPEICHER_VERSION,
    STANDARD_TITEL,
    STATIC_URL,
    WS_ABO,
    WS_DATEN,
)
from .kern import Medikamente

PLATFORMS = [Platform.SENSOR]
CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)
# Die Karte schickt ganze Objekte (Plan, Verbrauch); geprüft wird in der Logik selbst.
_DIENST_SCHEMA = vol.Schema({}, extra=vol.ALLOW_EXTRA)

type MedConfigEntry = ConfigEntry[Medikamente]


def _geladen(hass: HomeAssistant) -> Medikamente | None:
    for eintrag in hass.config_entries.async_entries(DOMAIN):
        if eintrag.state is ConfigEntryState.LOADED:
            return eintrag.runtime_data
    return None


def _darf(kern: Medikamente, benutzer: Any) -> bool:
    """Gesundheitsdaten: auf Wunsch nur für Administratoren (Einstellungen in der Karte)."""
    return not kern.einst.get("nur_admins") or bool(benutzer and benutzer.is_admin)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Dienste und Websocket-Befehle einmalig anmelden (sie greifen auf den geladenen Eintrag zu)."""

    async def _ausfuehren(call: ServiceCall) -> ServiceResponse:
        kern = _geladen(hass)
        if kern is None:
            raise ServiceValidationError(f"{NAME} ist nicht eingerichtet oder noch nicht geladen.")
        if call.context.user_id:
            benutzer = await hass.auth.async_get_user(call.context.user_id)
            if not _darf(kern, benutzer) or (call.service == "einstellungen" and not (benutzer and benutzer.is_admin)):
                raise Unauthorized(context=call.context)
        return await kern.async_dienst(call.service, dict(call.data))

    for name in DIENSTE:
        hass.services.async_register(
            DOMAIN, name, _ausfuehren, schema=_DIENST_SCHEMA,
            supports_response=SupportsResponse.ONLY if name in NUR_ANTWORT else SupportsResponse.OPTIONAL,
        )
    websocket_api.async_register_command(hass, ws_daten)
    websocket_api.async_register_command(hass, ws_abonnieren)
    return True


@websocket_api.websocket_command({vol.Required("type"): WS_DATEN})
@callback
def ws_daten(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    kern = _geladen(hass)
    if kern is None:
        connection.send_error(msg["id"], "nicht_geladen", f"{NAME} ist nicht eingerichtet oder noch nicht geladen.")
        return
    if not _darf(kern, connection.user):
        connection.send_error(msg["id"], websocket_api.ERR_UNAUTHORIZED,
                              "Medikamente – in den Einstellungen nur für Administratoren freigegeben.")
        return
    connection.send_result(msg["id"], kern.ergebnis())


@websocket_api.websocket_command({vol.Required("type"): WS_ABO})
@callback
def ws_abonnieren(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """Meldet der Karte jede Änderung (die Karte holt dann die Daten neu)."""

    @callback
    def neu() -> None:
        connection.send_message(websocket_api.event_message(msg["id"], {"neu": True}))

    connection.subscriptions[msg["id"]] = async_dispatcher_connect(hass, SIGNAL_NEU, neu)
    connection.send_result(msg["id"])


async def async_setup_entry(hass: HomeAssistant, entry: MedConfigEntry) -> bool:
    kern = Medikamente(hass, entry)
    await kern.async_laden()
    entry.runtime_data = kern
    entry.async_on_unload(kern.async_stop)
    await _frontend_anmelden(hass, entry)
    entry.async_on_unload(lambda: _frontend_abmelden(hass))
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    await kern.async_start()
    entry.async_on_unload(entry.add_update_listener(_optionen_geaendert))
    return True


async def async_unload_entry(hass: HomeAssistant, entry: MedConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def async_remove_entry(hass: HomeAssistant, entry: MedConfigEntry) -> None:
    """Beim Entfernen auch die gespeicherten Artikel und Buchungen löschen."""
    from homeassistant.helpers.storage import Store  # noqa: PLC0415

    await Store(hass, SPEICHER_VERSION, SPEICHER_SCHLUESSEL).async_remove()


async def _optionen_geaendert(hass: HomeAssistant, entry: MedConfigEntry) -> None:
    await hass.config_entries.async_reload(entry.entry_id)


async def _frontend_anmelden(hass: HomeAssistant, entry: MedConfigEntry) -> None:
    """Karte ausliefern, auf allen Dashboards laden und optional die Seitenleiste ergänzen."""
    merker = hass.data.setdefault(DOMAIN, {})
    if not merker.get("statisch"):
        await hass.http.async_register_static_paths(
            [StaticPathConfig(STATIC_URL, str(Path(__file__).parent / "frontend"), True)]
        )
        merker["statisch"] = True
    frontend.add_extra_js_url(hass, KARTE_URL)
    merker["karte"] = True
    if entry.options.get(OPT_SEITENLEISTE, True):
        await panel_custom.async_register_panel(
            hass, frontend_url_path=PANEL_PFAD, webcomponent_name=PANEL_ELEMENT,
            sidebar_title=entry.options.get(OPT_TITEL) or STANDARD_TITEL, sidebar_icon="mdi:pill",
            module_url=KARTE_URL, embed_iframe=False, require_admin=False,
        )
        merker["panel"] = True


def _frontend_abmelden(hass: HomeAssistant) -> None:
    merker = hass.data.setdefault(DOMAIN, {})
    if merker.pop("panel", False):
        frontend.async_remove_panel(hass, PANEL_PFAD)
    if merker.pop("karte", False):
        frontend.remove_extra_js_url(hass, KARTE_URL)
