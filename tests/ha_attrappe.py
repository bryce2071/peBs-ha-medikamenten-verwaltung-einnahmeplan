"""Attrappen der benötigten Home-Assistant-Schnittstellen für Tests ohne Home Assistant.

Nachgebildet ist nur, was die Integration nutzt – so lassen sich Ablauf, Fehlerfälle und Einrichtungsseiten
durchspielen. Ob die echte Home-Assistant-API genau so aussieht, prüfen diese Tests nicht.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
import copy
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from enum import Enum, IntFlag, StrEnum
import inspect
import os
import sys
import types
from types import SimpleNamespace
from typing import Any
from zoneinfo import ZoneInfo

ZEITZONE = ZoneInfo("Europe/Berlin")


class Uhr:
    def __init__(self) -> None:
        self.jetzt = datetime(2026, 12, 7, 12, 0, tzinfo=ZEITZONE)

    def utcnow(self) -> datetime:
        return self.jetzt.astimezone(UTC)

    def now(self) -> datetime:
        return self.jetzt.astimezone(ZEITZONE)

    def stellen(self, wert: datetime) -> None:
        self.jetzt = wert

    def vor(self, **dauer: float) -> None:
        self.jetzt += timedelta(**dauer)


UHR = Uhr()


def _modul(name: str, **inhalt: Any) -> types.ModuleType:
    modul = sys.modules.get(name) or types.ModuleType(name)
    for schluessel, wert in inhalt.items():
        setattr(modul, schluessel, wert)
    sys.modules[name] = modul
    if "." in name:
        eltern, _, kurz = name.rpartition(".")
        setattr(_modul(eltern), kurz, modul)
    else:
        modul.__path__ = []  # type: ignore[attr-defined]
    return modul


# ---------------------------------------------------------------- voluptuous


class Marker:
    def __init__(self, schema: str, default: Any = None, description: Any = None) -> None:
        self.schema = schema
        self.default = default
        self.description = description

    def __hash__(self) -> int:
        return hash(self.schema)

    def __eq__(self, anderes: object) -> bool:
        return str(anderes) == self.schema if not isinstance(anderes, Marker) else anderes.schema == self.schema

    def __str__(self) -> str:
        return self.schema


class Required(Marker):
    pass


class Optional(Marker):
    pass


class Schema:
    def __init__(self, schema: dict[Any, Any], extra: Any = None) -> None:
        self.schema = schema
        self.extra = extra

    def __call__(self, daten: Any) -> Any:
        return daten


# ---------------------------------------------------------------- aiohttp (nur, was importiert wird)


class ClientError(Exception):
    pass


@dataclass
class ClientTimeout:
    total: float | None = None


class Antwort:
    def __init__(self, status: int, text: str) -> None:
        self.status = status
        self._text = text

    async def text(self, errors: str = "strict") -> str:
        return self._text

    async def __aenter__(self) -> Antwort:
        return self

    async def __aexit__(self, *_: Any) -> None:
        return None


class Sitzung:
    """aiohttp-Sitzung für den Sofort-Start: merkt sich Aufrufe und liefert vorgegebene Antworten."""

    def __init__(self) -> None:
        self.aufrufe: list[dict[str, Any]] = []
        self.antworten: list[Any] = []

    def post(self, url: str, *, data: bytes, headers: dict[str, str], timeout: Any) -> Antwort:
        self.aufrufe.append({"url": url, "data": data.decode("utf-8"), "headers": dict(headers)})
        antwort = self.antworten.pop(0) if self.antworten else (
            200, '{"claude_code_session_id": "s1", "claude_code_session_url": "https://claude.ai/code/s1"}')
        if isinstance(antwort, Exception):
            raise antwort
        return Antwort(*antwort)


SITZUNG = Sitzung()


class _Web:
    class Response:
        def __init__(self, **kwargs: Any) -> None:
            self.kwargs = kwargs

    class FileResponse(Response):
        def __init__(self, pfad: str, **kwargs: Any) -> None:
            super().__init__(pfad=pfad, **kwargs)

    StreamResponse = Response
    Request = dict


# ---------------------------------------------------------------- core


def callback(funktion: Callable[..., Any]) -> Callable[..., Any]:
    return funktion


class SupportsResponse(StrEnum):
    NONE = "none"
    OPTIONAL = "optional"
    ONLY = "only"


class HomeAssistantError(Exception):
    pass


class ServiceValidationError(HomeAssistantError):
    pass


class Unauthorized(HomeAssistantError):
    def __init__(self, context: Any = None) -> None:
        super().__init__("unauthorized")


@dataclass
class State:
    entity_id: str
    state: str
    attributes: dict[str, Any] = field(default_factory=dict)


class Zustaende:
    def __init__(self) -> None:
        self._werte: dict[str, State] = {}

    def get(self, entity_id: str) -> State | None:
        return self._werte.get(entity_id)

    def setzen(self, entity_id: str, wert: Any, attribute: dict[str, Any] | None = None) -> None:
        self._werte[entity_id] = State(entity_id, str(wert), dict(attribute or {}))

    def async_all(self, domain: str | None = None) -> list[State]:
        return [s for e, s in self._werte.items() if domain is None or e.startswith(domain + ".")]

    def async_remove(self, entity_id: str) -> bool:
        return self._werte.pop(entity_id, None) is not None


@dataclass
class Event:
    """Ereignis (z. B. aus async_track_state_change_event)."""

    data: dict[str, Any] = field(default_factory=dict)
    event_type: str = ""


@dataclass
class RegistryEintrag:
    entity_id: str
    unique_id: str
    platform: str
    disabled_by: Any = None


class EntityRegistry:
    """Nur was gebraucht wird: async_get(entity_id) und entities."""

    def __init__(self) -> None:
        self.entities: dict[str, RegistryEintrag] = {}

    def async_get(self, entity_id: str) -> RegistryEintrag | None:
        return self.entities.get(entity_id)


def er_async_get(hass: Any) -> EntityRegistry:
    return hass.registry


@dataclass
class Kontext:
    user_id: str | None = None


@dataclass
class ServiceCall:
    domain: str
    service: str
    data: dict[str, Any]
    context: Kontext = field(default_factory=Kontext)


class Dienste:
    def __init__(self) -> None:
        self.registriert: dict[tuple[str, str], tuple[Callable[..., Any], Any]] = {}

    def async_services(self) -> dict[str, dict[str, Any]]:
        aus: dict[str, dict[str, Any]] = {}
        for (domain, dienst), (handler, _) in self.registriert.items():
            aus.setdefault(domain, {})[dienst] = handler
        return aus

    def has_service(self, domain: str, dienst: str) -> bool:
        return (domain, dienst) in self.registriert

    def async_register(self, domain: str, dienst: str, handler: Callable[..., Any], schema: Any = None,
                       supports_response: Any = None) -> None:
        self.registriert[(domain, dienst)] = (handler, supports_response)

    def async_remove(self, domain: str, dienst: str) -> None:
        self.registriert.pop((domain, dienst), None)

    async def async_call(self, domain: str, dienst: str, daten: dict[str, Any], blocking: bool = False,
                         return_response: bool = False, user_id: str | None = None) -> Any:
        handler, _ = self.registriert[(domain, dienst)]
        return await handler(ServiceCall(domain, dienst, dict(daten), Kontext(user_id)))


class Bus:
    """Ereignisse (hass.bus): anmelden und auslösen."""

    def __init__(self) -> None:
        self.hoerer: dict[str, list[Callable[..., Any]]] = {}

    def async_listen(self, art: str, hoerer: Callable[..., Any]) -> Callable[[], None]:
        self.hoerer.setdefault(art, []).append(hoerer)

        def abmelden() -> None:
            if hoerer in self.hoerer.get(art, []):
                self.hoerer[art].remove(hoerer)

        return abmelden

    def async_fire(self, art: str, daten: dict[str, Any] | None = None) -> None:
        for hoerer in list(self.hoerer.get(art, [])):
            hoerer(SimpleNamespace(event_type=art, data=dict(daten or {})))


class Konfiguration:
    def __init__(self, ordner: str) -> None:
        self.config_dir = ordner

    def path(self, *teile: str) -> str:
        return os.path.join(self.config_dir, *teile)


class ConfigEntryState(Enum):
    LOADED = "loaded"
    NOT_LOADED = "not_loaded"


class ConfigEntryChange(StrEnum):
    ADDED = "added"
    REMOVED = "removed"
    UPDATED = "updated"


SIGNAL_CONFIG_ENTRY_CHANGED = "config_entry_changed"


class ConfigEntry:
    def __init__(self, hass: FakeHass, options: dict[str, Any], *, domain: str = "pebs_medikamente",
                 entry_id: str = "eintrag1", data: dict[str, Any] | None = None, title: str = "") -> None:
        self.hass = hass
        self.domain = domain
        self.entry_id = entry_id
        self.title = title or domain
        self.options = options
        self.data = data or {}
        self.runtime_data: Any = None
        self.state = ConfigEntryState.LOADED if domain != "pebs_assistent" else ConfigEntryState.NOT_LOADED
        self.disabled_by = None
        self.beim_entladen: list[Callable[[], Any]] = []
        self.aufgaben: list[asyncio.Task[Any]] = []

    def __class_getitem__(cls, _: Any) -> type[ConfigEntry]:
        return cls

    def async_on_unload(self, funktion: Callable[[], Any]) -> None:
        self.beim_entladen.append(funktion)

    def add_update_listener(self, zuhoerer: Any) -> Callable[[], None]:
        return lambda: None

    def async_create_background_task(self, hass: Any, ziel: Any, name: str) -> asyncio.Task[Any]:
        aufgabe = asyncio.get_event_loop().create_task(ziel)
        self.aufgaben.append(aufgabe)
        return aufgabe


class Eintraege:
    def __init__(self, hass: FakeHass) -> None:
        self._hass = hass
        self.liste: list[ConfigEntry] = []
        self.aktualisiert: list[dict[str, Any]] = []
        self.neu_laden: list[str] = []

    def async_entries(self, domain: str | None = None) -> list[ConfigEntry]:
        return [e for e in self.liste if domain is None or e.domain == domain]

    def async_get_entry(self, entry_id: str) -> ConfigEntry | None:
        return next((e for e in self.liste if e.entry_id == entry_id), None)

    def async_update_entry(self, entry: ConfigEntry, *, options: dict[str, Any]) -> None:
        entry.options = options
        self.aktualisiert.append(options)

    async def async_forward_entry_setups(self, entry: ConfigEntry, plattformen: list[Any]) -> None:
        for plattform in plattformen:
            modul = __import__(f"custom_components.{entry.domain}.{plattform}", fromlist=["x"])
            neue: list[Any] = []
            await modul.async_setup_entry(self._hass, entry, lambda e, neue=neue: neue.extend(e))
            for entitaet in neue:
                entitaet.hass = self._hass
                await entitaet.async_added_to_hass()
                entitaet.async_write_ha_state()
                self._hass.entitaeten[entitaet.entity_id] = entitaet

    async def async_unload_platforms(self, entry: ConfigEntry, plattformen: list[Any]) -> bool:
        return True

    async def async_reload(self, entry_id: str) -> None:
        pass

    def async_schedule_reload(self, entry_id: str) -> None:
        self.neu_laden.append(entry_id)

    def entfernen(self, entry: ConfigEntry) -> None:
        """Wie Home Assistant beim Entfernen: Eintrag weg, dann das Signal REMOVED."""
        self.liste.remove(entry)
        async_dispatcher_send(self._hass, SIGNAL_CONFIG_ENTRY_CHANGED, ConfigEntryChange.REMOVED, entry)


class Http:
    def __init__(self) -> None:
        self.pfade: list[Any] = []
        self.ansichten: list[Any] = []

    async def async_register_static_paths(self, pfade: list[Any]) -> None:
        self.pfade.extend(pfade)

    def register_view(self, ansicht: Any) -> None:
        self.ansichten.append(ansicht)


@dataclass
class Benutzer:
    name: str
    is_admin: bool


class Auth:
    def __init__(self) -> None:
        self.benutzer = {"admin": Benutzer("Admin", True), "kind": Benutzer("Kind", False)}

    async def async_get_user(self, user_id: str) -> Benutzer | None:
        return self.benutzer.get(user_id)


class FakeHass:
    def __init__(self, ordner: str) -> None:
        self.states = Zustaende()
        self.services = Dienste()
        self.bus = Bus()
        self.config = Konfiguration(ordner)
        self.config_entries = Eintraege(self)
        self.http = Http()
        self.auth = Auth()
        self.data: dict[str, Any] = {}
        self.intervalle: list[Callable[..., Any]] = []
        self.spaeter: list[tuple[float, Callable[..., Any]]] = []
        self.signale: dict[str, list[Callable[[], None]]] = {}
        self.entitaeten: dict[str, Any] = {}
        self.extra_js: list[str] = []
        self.panels: dict[str, Any] = {}
        self.ws_befehle: list[Any] = []
        self.speicher: dict[str, Any] = {}
        self.registry = EntityRegistry()
        self.zeitplaene: list[tuple[Callable[..., Any], dict[str, Any]]] = []  # async_track_time_change
        self.zustandshoerer: list[tuple[list[str], Callable[..., Any]]] = []  # async_track_state_change_event
        self.beim_start: list[Callable[..., Any]] = []  # async_at_started

    async def async_add_executor_job(self, funktion: Callable[..., Any], *args: Any) -> Any:
        return funktion(*args)

    async def spaeter_ausloesen(self, *, nur_bis: float | None = None) -> int:
        """Alle mit async_call_later geplanten Aufrufe ausführen (Uhr vorstellen). Gibt die Anzahl zurück."""
        anzahl = 0
        while self.spaeter:
            verzoegerung, aktion = self.spaeter.pop(0)
            if nur_bis is not None and verzoegerung > nur_bis:
                continue
            UHR.vor(seconds=verzoegerung)
            ergebnis = aktion(UHR.now())
            if inspect.iscoroutine(ergebnis):
                await ergebnis
            anzahl += 1
        return anzahl


def async_track_time_interval(hass: FakeHass, aktion: Callable[..., Any], intervall: Any) -> Callable[[], None]:
    hass.intervalle.append(aktion)
    return lambda: hass.intervalle.remove(aktion) if aktion in hass.intervalle else None


def async_track_time_change(hass: FakeHass, aktion: Callable[..., Any], **zeit: Any) -> Callable[[], None]:
    eintrag = (aktion, zeit)
    hass.zeitplaene.append(eintrag)
    return lambda: hass.zeitplaene.remove(eintrag) if eintrag in hass.zeitplaene else None


def async_track_state_change_event(hass: FakeHass, entity_ids: Any, aktion: Callable[..., Any]) -> Callable[[], None]:
    eintrag = ([entity_ids] if isinstance(entity_ids, str) else list(entity_ids), aktion)
    hass.zustandshoerer.append(eintrag)
    return lambda: hass.zustandshoerer.remove(eintrag) if eintrag in hass.zustandshoerer else None


def async_at_started(hass: FakeHass, aktion: Callable[..., Any]) -> Callable[[], None]:
    hass.beim_start.append(aktion)
    return lambda: hass.beim_start.remove(aktion) if aktion in hass.beim_start else None


def parse_datetime(text: str) -> datetime | None:
    try:
        return datetime.fromisoformat(str(text))
    except ValueError:
        return None


def async_call_later(hass: FakeHass, verzoegerung: float, aktion: Callable[..., Any]) -> Callable[[], None]:
    eintrag = (verzoegerung, aktion)
    hass.spaeter.append(eintrag)

    def abbrechen() -> None:
        if eintrag in hass.spaeter:
            hass.spaeter.remove(eintrag)

    return abbrechen


def async_dispatcher_send(hass: FakeHass, signal: str, *args: Any) -> None:
    for rueckruf in list(hass.signale.get(signal, [])):
        rueckruf(*args)


def async_dispatcher_connect(hass: FakeHass, signal: str, rueckruf: Callable[..., None]) -> Callable[[], None]:
    hass.signale.setdefault(signal, []).append(rueckruf)
    return lambda: hass.signale[signal].remove(rueckruf) if rueckruf in hass.signale.get(signal, []) else None


def async_get_clientsession(hass: FakeHass, verify_ssl: bool = True) -> Sitzung:
    return SITZUNG


class Store:
    def __init__(self, hass: FakeHass, version: int, schluessel: str) -> None:
        self.hass = hass
        self.schluessel = schluessel

    async def async_load(self) -> Any:
        return copy.deepcopy(self.hass.speicher.get(self.schluessel))

    def async_delay_save(self, funktion: Callable[[], Any], verzoegerung: float = 0) -> None:
        self.hass.speicher[self.schluessel] = copy.deepcopy(funktion())

    async def async_save(self, daten: Any) -> None:
        self.hass.speicher[self.schluessel] = copy.deepcopy(daten)

    async def async_remove(self) -> None:
        self.hass.speicher.pop(self.schluessel, None)


def add_extra_js_url(hass: FakeHass, url: str) -> None:
    hass.extra_js.append(url)


def remove_extra_js_url(hass: FakeHass, url: str) -> None:
    hass.extra_js.remove(url)


async def async_register_panel(hass: FakeHass, **werte: Any) -> None:
    hass.panels[werte["frontend_url_path"]] = werte


def async_remove_panel(hass: FakeHass, pfad: str) -> None:
    hass.panels.pop(pfad, None)


@dataclass
class StaticPathConfig:
    url_path: str
    path: str
    cache_headers: bool = True


class HomeAssistantView:
    url = ""
    name = ""
    requires_auth = True

    def json(self, daten: Any, status_code: int = 200) -> dict[str, Any]:
        return {"json": daten, "status": status_code}


# ---------------------------------------------------------------- Flows


class FlowHandler:
    hass: FakeHass

    def async_show_form(self, *, step_id: str, data_schema: Any = None, errors: dict[str, str] | None = None,
                        description_placeholders: dict[str, str] | None = None, **_: Any) -> dict[str, Any]:
        return {"type": "form", "step_id": step_id, "data_schema": data_schema, "errors": errors or {},
                "description_placeholders": description_placeholders}

    def async_show_menu(self, *, step_id: str, menu_options: list[str]) -> dict[str, Any]:
        return {"type": "menu", "step_id": step_id, "menu_options": menu_options}

    def async_create_entry(self, *, data: Any, title: str | None = None, options: Any = None,
                           **_: Any) -> dict[str, Any]:
        return {"type": "create_entry", "title": title, "data": data, "options": options}

    def async_abort(self, *, reason: str) -> dict[str, Any]:
        return {"type": "abort", "reason": reason}


class ConfigFlow(FlowHandler):
    def __init_subclass__(cls, domain: str | None = None, **kwargs: Any) -> None:
        super().__init_subclass__(**kwargs)
        cls.domain = domain

    def _async_current_entries(self) -> list[ConfigEntry]:
        return self.hass.config_entries.async_entries(self.domain)


class OptionsFlow(FlowHandler):
    config_entry: ConfigEntry


# ---------------------------------------------------------------- Entitäten


class Entity:
    hass: Any = None
    entity_id: str | None = None
    _attr_has_entity_name = False
    _attr_should_poll = True
    _attr_unique_id: str | None = None
    _attr_device_info: Any = None
    _attr_icon: str | None = None
    extra_state_attributes: Any = None

    async def async_added_to_hass(self) -> None:
        pass

    def async_on_remove(self, funktion: Callable[[], None]) -> None:
        self.__dict__.setdefault("_beim_entfernen", []).append(funktion)

    def async_write_ha_state(self) -> None:
        wert = getattr(self, "native_value", None)
        if hasattr(self, "todo_items"):
            wert = len([i for i in self.todo_items if i.status == TodoItemStatus.NEEDS_ACTION])
        self.hass.states.setzen(self.entity_id, wert, dict(self.extra_state_attributes or {}))


class SensorEntity(Entity):
    native_value: Any = None


class SensorDeviceClass(StrEnum):
    TIMESTAMP = "timestamp"


class TodoItemStatus(StrEnum):
    NEEDS_ACTION = "needs_action"
    COMPLETED = "completed"


@dataclass
class TodoItem:
    summary: str | None = None
    uid: str | None = None
    status: TodoItemStatus | None = None
    due: date | datetime | None = None
    description: str | None = None


class TodoListEntityFeature(IntFlag):
    CREATE_TODO_ITEM = 1
    DELETE_TODO_ITEM = 2
    UPDATE_TODO_ITEM = 4
    MOVE_TODO_ITEM = 8
    SET_DUE_DATE_ON_ITEM = 16


class TodoListEntity(Entity):
    _attr_supported_features = 0


class Platform(StrEnum):
    SENSOR = "sensor"
    TODO = "todo"


class DeviceEntryType(StrEnum):
    SERVICE = "service"


@dataclass(kw_only=True)
class DeviceInfo:
    identifiers: set[tuple[str, str]]
    name: str
    manufacturer: str | None = None
    model: str | None = None
    entry_type: DeviceEntryType | None = None
    sw_version: str | None = None


class _Selektor:
    def __init__(self, konfig: Any = None) -> None:
        self.konfig = konfig or {}


class TextSelectorType(StrEnum):
    PASSWORD = "password"
    TEXT = "text"
    EMAIL = "email"


class NumberSelectorMode(StrEnum):
    BOX = "box"
    SLIDER = "slider"


class SelectSelectorMode(StrEnum):
    DROPDOWN = "dropdown"
    LIST = "list"


def _konfig(**werte: Any) -> dict[str, Any]:
    return dict(werte)


def _ws_befehl(schema: Any) -> Callable[[Any], Any]:
    def merken(funktion: Any) -> Any:
        funktion.ws_schema = schema  # für den Test: „id“ ist in Home Assistant die Nummer der Nachricht
        return funktion
    return merken


def installieren() -> None:
    """Attrappen als Module registrieren."""
    _modul("voluptuous", Required=Required, Optional=Optional, Schema=Schema, Marker=Marker,
           ALLOW_EXTRA="allow_extra")
    _modul("aiohttp", ClientError=ClientError, ClientTimeout=ClientTimeout, web=_Web)
    _modul("homeassistant")
    _modul("homeassistant.const", Platform=Platform)
    _modul("homeassistant.core", callback=callback, HomeAssistant=FakeHass, ServiceCall=ServiceCall,
           ServiceResponse=dict, SupportsResponse=SupportsResponse, State=State, Event=Event)
    _modul("homeassistant.exceptions", HomeAssistantError=HomeAssistantError,
           ServiceValidationError=ServiceValidationError, Unauthorized=Unauthorized)
    _modul("homeassistant.config_entries", ConfigEntry=ConfigEntry, ConfigEntryState=ConfigEntryState,
           ConfigFlow=ConfigFlow, ConfigFlowResult=dict, OptionsFlow=OptionsFlow, ConfigEntryChange=ConfigEntryChange,
           SIGNAL_CONFIG_ENTRY_CHANGED=SIGNAL_CONFIG_ENTRY_CHANGED)
    _modul("homeassistant.components")
    _modul("homeassistant.components.frontend", add_extra_js_url=add_extra_js_url,
           remove_extra_js_url=remove_extra_js_url, async_remove_panel=async_remove_panel)
    _modul("homeassistant.components.panel_custom", async_register_panel=async_register_panel)
    _modul("homeassistant.components.websocket_api", websocket_command=_ws_befehl, async_response=lambda f: f,
           async_register_command=lambda hass, befehl: hass.ws_befehle.append(befehl), ActiveConnection=object,
           ERR_UNAUTHORIZED="unauthorized", event_message=lambda kennung, daten: {"id": kennung, "event": daten})
    _modul("homeassistant.components.http", StaticPathConfig=StaticPathConfig, HomeAssistantView=HomeAssistantView)
    _modul("homeassistant.components.sensor", SensorEntity=SensorEntity, SensorDeviceClass=SensorDeviceClass)
    _modul("homeassistant.components.todo", TodoItem=TodoItem, TodoItemStatus=TodoItemStatus,
           TodoListEntity=TodoListEntity, TodoListEntityFeature=TodoListEntityFeature)
    _modul("homeassistant.helpers")
    _modul("homeassistant.helpers.config_validation",
           config_entry_only_config_schema=lambda domain: {"nur_eintraege": domain})
    _modul("homeassistant.helpers.typing", ConfigType=dict)
    _modul("homeassistant.helpers.aiohttp_client", async_get_clientsession=async_get_clientsession)
    _modul("homeassistant.helpers.dispatcher", async_dispatcher_send=async_dispatcher_send,
           async_dispatcher_connect=async_dispatcher_connect)
    _modul("homeassistant.helpers.event", async_call_later=async_call_later,
           async_track_time_interval=async_track_time_interval, async_track_time_change=async_track_time_change,
           async_track_state_change_event=async_track_state_change_event)
    _modul("homeassistant.helpers.start", async_at_started=async_at_started)
    _modul("homeassistant.helpers.entity_registry", async_get=er_async_get)
    _modul("homeassistant.helpers.storage", Store=Store)
    _modul("homeassistant.helpers.device_registry", DeviceInfo=DeviceInfo, DeviceEntryType=DeviceEntryType)
    _modul("homeassistant.helpers.entity_platform", AddEntitiesCallback=Callable)
    _modul("homeassistant.helpers.selector", BooleanSelector=_Selektor, TextSelector=_Selektor,
           TextSelectorConfig=_konfig, TextSelectorType=TextSelectorType, SelectSelector=_Selektor,
           SelectSelectorConfig=_konfig, SelectOptionDict=_konfig, SelectSelectorMode=SelectSelectorMode,
           DateSelector=_Selektor, EntitySelector=_Selektor, EntitySelectorConfig=_konfig, NumberSelector=_Selektor,
           NumberSelectorConfig=_konfig, NumberSelectorMode=NumberSelectorMode)
    _modul("homeassistant.util")
    _modul("homeassistant.util.dt", utcnow=UHR.utcnow, now=UHR.now, parse_datetime=parse_datetime,
           DEFAULT_TIME_ZONE=ZEITZONE, get_default_time_zone=lambda: ZEITZONE)
