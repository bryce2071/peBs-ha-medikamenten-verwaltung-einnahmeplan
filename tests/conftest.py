"""Gemeinsame Hilfen: Attrappen laden, Home Assistant mit Personen und einem Handy aufbauen, Integration einrichten,
Dienste aufrufen. Alle Beispieldaten (Medikamente, Personen, PZN) sind frei erfunden."""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
import sys
from typing import Any

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import ha_attrappe  # noqa: E402

ha_attrappe.installieren()

PAKET = Path(__file__).resolve().parents[1] / "custom_components" / "pebs_medikamente"
DOMAIN = "pebs_medikamente"
HANDY = "mobile_app_testhandy"
# erfundene, aber gültige PZN (Prüfziffer stimmt)
PZN_A = "12345678"
PZN_B = "12345684"


def zeit(tag: int, stunde: int, minute: int = 0) -> datetime:
    """Zeitpunkt im Dezember 2026 (Europe/Berlin)."""
    return datetime(2026, 12, tag, stunde, minute, tzinfo=ha_attrappe.ZEITZONE)


@pytest.fixture(autouse=True)
def _zuruecksetzen() -> None:
    ha_attrappe.UHR.stellen(zeit(7, 12))


class Handy:
    """notify.mobile_app_testhandy: schreibt mit, was ankommt."""

    def __init__(self, hass: ha_attrappe.FakeHass, name: str = HANDY) -> None:
        self.nachrichten: list[dict[str, Any]] = []

        async def empfangen(call: Any) -> None:
            self.nachrichten.append(dict(call.data))

        hass.services.async_register("notify", name, empfangen)

    def letzte(self) -> dict[str, Any]:
        return self.nachrichten[-1]

    def aktionen(self, nachricht: dict[str, Any] | None = None) -> list[str]:
        n = nachricht or self.letzte()
        return [a["action"] for a in (n.get("data") or {}).get("actions") or []]


@pytest.fixture
def hass(tmp_path: Path) -> ha_attrappe.FakeHass:
    h = ha_attrappe.FakeHass(str(tmp_path))
    h.states.setzen("person.max", "home", {"friendly_name": "Max Muster"})
    h.states.setzen("person.mia", "home", {"friendly_name": "Mia Muster"})
    return h


@pytest.fixture
def handy(hass: ha_attrappe.FakeHass) -> Handy:
    return Handy(hass)


async def einrichten(hass: ha_attrappe.FakeHass, optionen: dict[str, Any] | None = None) -> Any:
    """Integration wie Home Assistant einrichten und starten; liefert den Kern."""
    from custom_components import pebs_medikamente  # noqa: PLC0415

    if not hass.services.has_service(DOMAIN, "artikel"):
        assert await pebs_medikamente.async_setup(hass, {}) is True
    entry = ha_attrappe.ConfigEntry(hass, dict(optionen or {"seitenleiste": True, "titel": "Medikamente"}))
    hass.config_entries.liste.append(entry)
    assert await pebs_medikamente.async_setup_entry(hass, entry) is True
    entry.state = ha_attrappe.ConfigEntryState.LOADED
    hass.spaeter.clear()  # ersten Takt nicht von selbst ausführen
    return entry.runtime_data


async def dienst(hass: ha_attrappe.FakeHass, dienst_name: str, /, user_id: str | None = None, **daten: Any) -> Any:
    return await hass.services.async_call(DOMAIN, dienst_name, daten, blocking=True, return_response=True,
                                          user_id=user_id)


async def takt(kern: Any, *, bis: datetime | None = None) -> None:
    """Uhr stellen (falls angegeben) und einen Takt laufen lassen."""
    if bis is not None:
        ha_attrappe.UHR.stellen(bis)
    await kern._takt()  # noqa: SLF001


async def tablette(hass: ha_attrappe.FakeHass, person: str = "person.max", **mehr: Any) -> str:
    """Artikel „Beispielin 5 mg“: 08:00 eine Tablette, 30 vorrätig, Packung 100."""
    daten = {"aktion": "anlegen", "name": "Beispielin 5 mg", "art": "medikament", "person": person,
             "packung": 100, "bestand": 30, "pzn": PZN_A,
             "verbrauch": {"art": "plan", "plan": [{"zeit": "08:00", "menge": 1}]}} | mehr
    r = await dienst(hass, "artikel", **daten)
    assert r["ok"], r
    return r["id"]


# ---------------------------------------------------------------- asynchrone Tests ohne Zusatzpaket


def pytest_configure(config: Any) -> None:
    config.addinivalue_line("markers", "asyncio: Test läuft in einer eigenen Ereignisschleife")


@pytest.hookimpl(tryfirst=True)
def pytest_pyfunc_call(pyfuncitem: Any) -> bool | None:
    import asyncio  # noqa: PLC0415
    import inspect  # noqa: PLC0415

    if not inspect.iscoroutinefunction(pyfuncitem.obj):
        return None
    argumente = {name: pyfuncitem.funcargs[name] for name in pyfuncitem._fixtureinfo.argnames}  # noqa: SLF001
    asyncio.run(pyfuncitem.obj(**argumente))
    return True
