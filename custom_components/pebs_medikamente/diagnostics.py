"""Diagnosedaten (Einstellungen → Geräte & Dienste → peBs Medikamente → Diagnose herunterladen).

Ohne Namen von Medikamenten, Personen und Handys: nur Zahlen je Kategorie und Verbrauchsart, Stand des Takts und die
Einstellungen ohne Benachrichtigungsdienste – damit sich Probleme nachvollziehen lassen, ohne Gesundheitsdaten.
"""

from __future__ import annotations

from collections import Counter
from typing import Any

from homeassistant.core import HomeAssistant

from .const import VERSION


async def async_get_config_entry_diagnostics(hass: HomeAssistant, entry: Any) -> dict[str, Any]:
    kern = entry.runtime_data
    d = kern.daten
    artikel = list(d["artikel"].values())
    einst = {k: v for k, v in d["einstellungen"].items() if k != "notify"}
    einst["notify_anzahl"] = len(d["einstellungen"].get("notify") or [])
    return {
        "version": VERSION,
        "optionen": dict(entry.options),
        "einstellungen": einst,
        "artikel": {
            "anzahl": len(artikel),
            "je_kategorie": dict(Counter(a.get("art") for a in artikel)),
            "je_verbrauch": dict(Counter((a.get("verbrauch") or {}).get("art") for a in artikel)),
            "mit_person": sum(1 for a in artikel if a.get("person")),
            "verknuepft": sum(1 for a in artikel if a.get("bestand_entity")),
            "pausiert": sum(1 for a in artikel if a.get("pausiert")),
        },
        "buchungen": {"anzahl": len(d["buchungen"]), "je_art": dict(Counter(b.get("art") for b in d["buchungen"]))},
        "einnahmen": {"anzahl": len(d["einnahmen"]),
                      "je_status": dict(Counter(e.get("status") for e in d["einnahmen"].values()))},
        "pruefen": len(d["pruefen"]),
        "rezepte": len(d["rezepte"]),
        "gemeldet": len(d["gemeldet"]),
        "stand": dict(d["stand"]),
    }
