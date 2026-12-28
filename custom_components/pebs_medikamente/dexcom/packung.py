"""Fotos von Dexcom-Etiketten aus dem peBs Assistenten (ab 1.16.0): zum Sensor bzw. Transmitter eintragen, statt einen
Artikel anzulegen. Der Bestand ändert sich dadurch nicht – er zählt gelieferte minus gesetzte Sensoren.
Reine Logik ohne Home Assistant."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from . import logik as L

FENSTER = timedelta(hours=24)  # so weit dürfen Foto und Setzzeit auseinander liegen (davor oder danach)
FELDER = {"sensor": ("ref", "lot", "hergestellt", "verwendbar_bis", "gtin", "code", "sn"),
          "transmitter": ("lot", "verwendbar_bis")}


def erkennen(p: dict[str, Any], daten: dict[str, Any]) -> str:
    """Zeigt das Foto ein Dexcom-Etikett? → „sensor“, „transmitter“ oder leer."""
    name = str(p.get("name") or "").lower()
    if p.get("art") not in ("cgm", "zubehoer"):
        return ""
    if "transmitter" in name:
        return "transmitter" if "dexcom" in name else ""
    if p.get("gtin") and p["gtin"] in (daten["einstellungen"].get("gtin_modell") or {}):
        return "sensor"
    if p.get("ref") and any(s.get("ref") == p["ref"] for s in daten["sensoren"]):
        return "sensor"
    return "sensor" if p.get("art") == "cgm" and "dexcom" in name else ""


def angaben(p: dict[str, Any], art: str, modell: str | None = None) -> dict[str, str]:
    """Felder für den Dexcom-Teil. Die Seriennummer gehört beim G6 zum Transmitter, nicht zum Sensor."""
    aus = {"ref": p.get("ref"), "lot": p.get("charge"), "hergestellt": p.get("hergestellt"),
           "verwendbar_bis": p.get("verfall"), "gtin": p.get("gtin"), "code": p.get("code"),
           "sn": "" if modell == "G6" else p.get("seriennummer")}
    return {k: str(aus[k]) for k in FELDER[art] if aus.get(k)}


def passt(s: dict[str, Any], p: dict[str, Any]) -> bool:
    """Widerspricht das Etikett dem, was beim Sensor schon steht?"""
    modell = L._modell_norm(p.get("name"))  # noqa: SLF001
    if modell and s.get("modell") and modell.split()[0] != s["modell"].split()[0]:
        return False
    neu = angaben(p, "sensor", s.get("modell"))
    return all(not s.get(k) or s[k] == neu[k] for k in ("lot", "verwendbar_bis", "gtin", "code") if neu.get(k))


def sensor_finden(daten: dict[str, Any], p: dict[str, Any], hochgeladen: datetime, tz: Any) -> dict[str, Any] | None:
    """Der Sensor, der rund um das Foto gesetzt wurde und dem das Etikett nicht widerspricht."""
    treffer = []
    for s in daten["sensoren"]:
        g = L._zeit(s.get("gesetzt"), tz)  # noqa: SLF001
        if g is not None and abs(g - hochgeladen) <= FENSTER and passt(s, p):
            treffer.append((abs(g - hochgeladen), s))
    return min(treffer, key=lambda x: x[0])[1] if treffer else None


def transmitter_finden(daten: dict[str, Any], p: dict[str, Any]) -> dict[str, Any] | None:
    sn = L._sn_norm(p.get("seriennummer"))  # noqa: SLF001
    return next((t for t in daten.get("transmitter") or [] if sn and L._sn_gleich(sn, t.get("sn"))), None)  # noqa: SLF001


def ohne_etikett(daten: dict[str, Any], p: dict[str, Any]) -> list[dict[str, Any]]:
    """Sensoren ohne Etikett-Daten zur Auswahl, der jüngste zuerst."""
    return sorted((s for s in daten["sensoren"] if s.get("gesetzt") and not s.get("lot") and passt(s, p)),
                  key=lambda s: str(s["gesetzt"]), reverse=True)[:10]


def sensor_name(s: dict[str, Any], tz: Any) -> str:
    g = L._zeit(s.get("gesetzt"), tz)  # noqa: SLF001
    return f"{s.get('modell') or 'Dexcom'}-Sensor vom {g.strftime('%d.%m.%Y %H:%M') if g else '?'}"
