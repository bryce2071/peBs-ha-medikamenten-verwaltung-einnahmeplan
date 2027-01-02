"""peBs Medikamente – reine Logik ohne Home Assistant (testbar mit ``python -m pytest tests``).

Ein Artikel gehört einer Person: derselbe Artikel für eine andere Person ist ein eigener Artikel mit eigenem Bestand –
Bestände werden nie zusammengezählt. Verbrauch je Artikel: Einnahmeplan (Uhrzeiten, Menge, Wochentage), fest pro Tag,
alle n Tage (Wechsel), aus einem Sensor (z. B. Insulin pro Tag) oder nach Bedarf. Daraus folgen Reichweite, „reicht bis“
und „nachbestellen ab“. Dazu: Menge aus einem Rezept lesen und den passenden Artikel finden, den Code auf der Packung
lesen (PZN, Verfall, Charge, Seriennummer) und Werte aus einer Antwort von Claude übernehmen.

Zeiten kommen als ``datetime`` mit Zeitzone herein (in Home Assistant ``dt_util.now()``); gerechnet wird in dieser Zone.
"""

from __future__ import annotations

import calendar
from datetime import date, datetime, time, timedelta
import math
import re
import secrets
import unicodedata
from typing import Any
from urllib.parse import quote

# ---------------------------------------------------------------- Feste Werte

ARTEN: dict[str, dict[str, Any]] = {
    "medikament": {"text": "Medikament", "icon": "mdi:pill", "einheit": "Tabletten", "verbrauch": "plan"},
    "insulin": {"text": "Insulin", "icon": "mdi:bottle-tonic-plus-outline", "einheit": "IE", "verbrauch": "sensor"},
    "teststreifen": {"text": "Teststreifen", "icon": "mdi:test-tube", "einheit": "Streifen", "verbrauch": "taeglich"},
    "cgm": {"text": "CGM-Sensor", "icon": "mdi:access-point", "einheit": "Sensoren", "verbrauch": "intervall",
            "tage": 10},
    "infusionsset": {"text": "Infusionsset", "icon": "mdi:iv-bag", "einheit": "Sets", "verbrauch": "intervall",
                     "tage": 3},
    "reservoir": {"text": "Reservoir / Ampulle", "icon": "mdi:cup-water", "einheit": "Stück", "verbrauch": "intervall",
                  "tage": 3},
    "kanuele": {"text": "Pen-Nadeln / Kanülen", "icon": "mdi:needle", "einheit": "Nadeln", "verbrauch": "taeglich"},
    "lanzette": {"text": "Lanzetten", "icon": "mdi:water", "einheit": "Lanzetten", "verbrauch": "bedarf"},
    "pflaster": {"text": "Pflaster / Fixierung", "icon": "mdi:bandage", "einheit": "Stück", "verbrauch": "bedarf"},
    "zubehoer": {"text": "Sonstiges", "icon": "mdi:medical-bag", "einheit": "Stück", "verbrauch": "bedarf"},
}
VERBRAUCH = {
    "plan": "Einnahmeplan", "taeglich": "Fest pro Tag", "intervall": "Wechsel alle paar Tage",
    "sensor": "Aus einem Sensor", "folge": "Mit jedem Wechsel eines anderen Artikels", "bedarf": "Nach Bedarf",
}
EINHEITEN = ["Tabletten", "Kapseln", "Dragees", "Tropfen", "Hübe", "Beutel", "Zäpfchen", "ml", "IE", "Stück",
             "Streifen", "Sensoren", "Sets", "Nadeln", "Lanzetten", "Pens", "Ampullen", "Pflaster"]
EINZAHL = {"Tabletten": "Tablette", "Kapseln": "Kapsel", "Dragees": "Dragee", "Hübe": "Hub", "Sensoren": "Sensor",
           "Sets": "Set", "Nadeln": "Nadel", "Lanzetten": "Lanzette", "Pens": "Pen", "Ampullen": "Ampulle"}
MESS = {"ml", "IE"}  # Mengen; alle anderen Einheiten zählen Stück

# Teilstücke einer Packung (ab 1.22.0): Mehrzahl → Einzahl. Eigene Namen sind erlaubt (dann ohne Einzahl).
TEILE = {"Ampullen": "Ampulle", "Beutel": "Beutel", "Blister": "Blister", "Dosen": "Dose", "Flaschen": "Flasche",
         "Patronen": "Patrone", "Pens": "Pen", "Rollen": "Rolle", "Stück": "Stück", "Tuben": "Tube"}
TEIL_STANDARD = "Stück"
WOCHENTAGE = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"]
STAND_TEXT = {
    "ok": "reicht", "nachbestellen": "nachbestellen", "knapp": "knapp", "leer": "leer",
    "unbekannt": "Verbrauch unbekannt", "pausiert": "pausiert", "beendet": "Plan beendet",
    "ohne": "nicht bestandsgeführt",
}
STAND_STUFE = {"nachbestellen": 1, "knapp": 2, "leer": 3}
STANDARD_VORLAUF = 14
STANDARD_KNAPP = 5
MAX_PLAN = 12
MAX_ARTIKEL = 300
MAX_VORAUS_TAGE = 730
NACHHOLEN_TAGE = 30  # so weit holt der Plan nach einem Neustart höchstens nach (< EINNAHMEN_TAGE)
EINNAHMEN_TAGE = 1100  # rund drei Jahre: Einnahmezeiten bleiben nachvollziehbar (Verlauf › Einnahmen)
PROTOKOLL_MAX = 3000  # so viele Einnahmen gehen höchstens auf einmal an die Karte
GRUENDE_MAX = 100
GRUND_LAENGE = 80
ANLASS_PAUSE_TAGE = 14  # längere Pause mit demselben Grund = neuer Zeitraum
BUCHUNGEN_TAGE = 400
BUCHUNGEN_MAX = 6000
PRUEFEN_MAX = 100
SERIEN_MAX = 600
RUECKGAENGIG_TAGE = 7
REGEL_MAX_H = 24  # Abstandsregeln: höchstens so viele Stunden
STATUS_EINNAHME = ("auto", "genommen", "nicht")
HAND_ARTEN = ("zugang", "verbraucht", "korrektur", "wechsel", "scan", "rezept_hand")
# ab 1.23.0: Buchungen, die im Verlauf als „Verbrauch“ stehen (Wechsel, Tagesmenge, Sensor-Verbrauch, von Hand)
VERBRAUCH_ARTEN = ("wechsel", "taeglich", "sensor", "verbraucht", "folge")
ZUGANG_ARTEN = ("zugang", "rezept", "rezept_hand", "scan")

_ENTITY = re.compile(r"[a-z_]+\.[a-z0-9_]+")
_PERSON = re.compile(r"person\.[a-z0-9_]+")


# ---------------------------------------------------------------- Kleine Hilfen

def neue_id(praefix: str) -> str:
    return praefix + secrets.token_hex(4)


def iso(zp: datetime) -> str:
    return zp.isoformat(timespec="seconds")


def zeitpunkt(wert: Any, tz: Any = None) -> datetime | None:
    """ISO-Zeitpunkt lesen (ohne Zone: in tz)."""
    if isinstance(wert, datetime):
        zp = wert
    else:
        t = str(wert or "").strip()
        if not t:
            return None
        try:
            zp = datetime.fromisoformat(t.replace("Z", "+00:00"))
        except ValueError:
            return None
    if zp.tzinfo is None and tz is not None:
        zp = zp.replace(tzinfo=tz)
    return zp


def txt(wert: Any, laenge: int) -> str:
    return " ".join(str(wert or "").split())[:laenge]


def mehrzeilig(wert: Any, laenge: int) -> str:
    zeilen = [" ".join(z.split()) for z in str(wert or "").replace("\r", "").split("\n")]
    return "\n".join(zeilen).strip()[:laenge]


def zahl(wert: Any, *, minimum: float | None = None, maximum: float | None = None) -> float | None:
    """Zahl lesen (auch „2,5“); None bei Unsinn oder außerhalb der Grenzen."""
    if wert is None or isinstance(wert, bool):
        return None
    if isinstance(wert, (int, float)):
        x = float(wert)
    else:
        t = str(wert).strip().replace(" ", "").replace("\u00a0", "").replace(",", ".")
        if not t:
            return None
        try:
            x = float(t)
        except ValueError:
            return None
    if math.isnan(x) or math.isinf(x):
        return None
    if (minimum is not None and x < minimum) or (maximum is not None and x > maximum):
        return None
    return round(x, 3)


def zahl_text(x: Any) -> str:
    if x is None:
        return ""
    x = round(float(x), 2)
    if x == int(x):
        return str(int(x))
    return f"{x:.2f}".rstrip("0").rstrip(".").replace(".", ",")


_FORMEN = re.compile(r"^(.*[^\W\d_])\(([^\W\d_]{1,3})\)$")


def formen(name: Any) -> tuple[str, str] | None:
    """„Kartusche(n)“ → („Kartusche“, „Kartuschen“): Einzahl und Mehrzahl in einem Namen (ab 1.33.0), sonst None."""
    m = _FORMEN.match(str(name or "").strip())
    return (m.group(1), m.group(1) + m.group(2)) if m else None


def wort(name: Any, anzahl: Any = 2, einzahl: dict[str, str] | None = None) -> str:
    """Name in Einzahl (bei genau 1) oder Mehrzahl – aus „Name(n)“ oder aus der Tabelle der festen Namen."""
    n = str(name or "").strip()
    try:
        eins = abs(float(anzahl)) == 1
    except (TypeError, ValueError):
        eins = False
    f = formen(n)
    if f:
        return f[0] if eins else f[1]
    return (einzahl or {}).get(n, n) if eins else n


def menge_text(menge: Any, einheit: Any) -> str:
    e = wort(einheit, menge, EINZAHL)
    return f"{zahl_text(menge)} {e}".strip()


def entity_sauber(wert: Any) -> str:
    t = str(wert or "").strip().lower()
    return t if _ENTITY.fullmatch(t) and len(t) <= 120 else ""


def datum(wert: Any) -> date | None:
    """Datum lesen: JJJJ-MM-TT, TT.MM.JJJJ, MM/JJJJ bzw. JJJJ-MM (= letzter Tag des Monats)."""
    if isinstance(wert, datetime):
        return wert.date()
    if isinstance(wert, date):
        return wert
    t = str(wert or "").strip()
    if not t:
        return None
    tag = None
    if m := re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?", t):
        jahr, monat, tag = (int(x) for x in m.groups())
    elif m := re.fullmatch(r"(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})", t):
        tag, monat, jahr = (int(x) for x in m.groups())
    elif m := re.fullmatch(r"(\d{1,2})\s*[/.-]\s*(\d{4}|\d{2})", t):
        monat, jahr = (int(x) for x in m.groups())
    elif m := re.fullmatch(r"(\d{4})-(\d{1,2})", t):
        jahr, monat = (int(x) for x in m.groups())
    else:
        return None
    if jahr < 100:
        jahr += 2000
    if not 1 <= monat <= 12 or not 1900 <= jahr <= 2200:
        return None
    if tag is None:
        tag = calendar.monthrange(jahr, monat)[1]
    try:
        return date(jahr, monat, tag)
    except ValueError:
        return None


def datum_iso(wert: Any) -> str:
    d = datum(wert)
    return d.isoformat() if d else ""


def datum_text(d: Any, heute: date | None = None) -> str:
    """„heute“, „morgen“, „Sa 27.12.“ bzw. mit Jahr, wenn es nicht dieses oder nächstes Jahr ist."""
    d = datum(d)
    if d is None:
        return ""
    if heute is not None:
        if d == heute:
            return "heute"
        if d == heute + timedelta(days=1):
            return "morgen"
        if d == heute - timedelta(days=1):
            return "gestern"
    jahr = str(d.year) if heute is not None and d.year != heute.year and abs((d - heute).days) > 180 else ""
    return f"{WOCHENTAGE[d.weekday()]} {d.day:02d}.{d.month:02d}.{jahr}"


def zeit_lesen(wert: Any) -> str:
    m = re.fullmatch(r"\s*(\d{1,2})[:.](\d{2})\s*(?:uhr)?\s*", str(wert or ""), re.I)
    if not m:
        return ""
    h, mi = int(m.group(1)), int(m.group(2))
    return f"{h:02d}:{mi:02d}" if h < 24 and mi < 60 else ""


def tage_lesen(wert: Any) -> list[int]:
    """Wochentage (0 = Montag) aus einer Liste oder einem Text „Mo, Mi, Fr“; leer oder alle sieben = täglich."""
    teile: list[Any]
    if isinstance(wert, (list, tuple, set)):
        teile = list(wert)
    else:
        teile = [x for x in re.split(r"[\s,;]+", str(wert or "")) if x]
    aus: set[int] = set()
    for x in teile:
        if isinstance(x, int) and not isinstance(x, bool) and 0 <= x <= 6:
            aus.add(x)
            continue
        s = str(x).strip()[:2].capitalize()
        if s in WOCHENTAGE:
            aus.add(WOCHENTAGE.index(s))
        elif s.isdigit() and 0 <= int(s) <= 6:
            aus.add(int(s))
    return [] if len(aus) in (0, 7) else sorted(aus)


def _ascii(text: str) -> str:
    t = str(text or "").lower().replace("ß", "ss").replace("ä", "ae").replace("ö", "oe").replace("ü", "ue")
    return unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode()


# ---------------------------------------------------------------- PZN

def pzn_gueltig(pzn: Any) -> bool:
    """Prüfziffer der PZN (8 Stellen; 7-stellige alte PZN mit führender 0)."""
    p = str(pzn or "")
    if not re.fullmatch(r"\d{8}", p):
        return False
    pruef = sum(int(p[i]) * (i + 1) for i in range(7)) % 11
    return pruef != 10 and pruef == int(p[7])


def pzn_sauber(wert: Any) -> str:
    p = re.sub(r"\D", "", str(wert or ""))
    if len(p) == 7:
        p = "0" + p
    return p if pzn_gueltig(p) else ""


def pzn_liste(wert: Any) -> list[str]:
    teile = wert if isinstance(wert, (list, tuple)) else re.split(r"[\s,;/]+", str(wert or ""))
    aus: list[str] = []
    for x in teile:
        p = pzn_sauber(x)
        if p and p not in aus:
            aus.append(p)
    return aus[:10]


def ean_gueltig(ean: Any) -> bool:
    """EAN/GTIN mit 8, 12, 13 oder 14 Ziffern und richtiger Prüfziffer."""
    e = str(ean or "")
    if not re.fullmatch(r"\d{8}|\d{12,14}", e):
        return False
    summe = sum(int(z) * (3 if i % 2 == 0 else 1) for i, z in enumerate(reversed(e[:-1])))
    return (10 - summe % 10) % 10 == int(e[-1])


def ean_sauber(wert: Any) -> str:
    """Eine EAN, wie sie auf der Packung steht (auch mit Leerzeichen) → 13 Ziffern (EAN-8 bleibt), sonst leer."""
    e = re.sub(r"\D", "", str(wert or ""))
    if not ean_gueltig(e):
        return ""
    if len(e) == 14 and e.startswith("0"):
        e = e[1:]
    return e.zfill(13) if len(e) == 12 else e


def ean_eingabe(wert: Any) -> str:
    """Von Hand eingetragene EAN (ab 1.8.1): auch ohne passende Prüfziffer – Etiketten sind oft schlecht gedruckt."""
    e = re.sub(r"[\s.-]", "", str(wert or ""))
    return ean_sauber(e) or (e if re.fullmatch(r"\d{8,14}", e) else "")


def ean_liste(wert: Any, lesen: Any = ean_sauber) -> list[str]:
    teile = wert if isinstance(wert, (list, tuple)) else re.split(r"[,;/\n]+", str(wert or ""))
    return list(dict.fromkeys(e for x in teile if (e := lesen(x))))[:10]


def ean_verlesen(eingetragen: str, gefunden: str) -> bool:
    """Eingetragene EAN hat eine falsche Prüfziffer, die gefundene stimmt und weicht in genau einer Ziffer ab."""
    return not ean_gueltig(eingetragen) and ean_gueltig(gefunden) and len(eingetragen) == len(gefunden) and \
        sum(x != y for x, y in zip(eingetragen, gefunden)) == 1


# ---------------------------------------------------------------- Artikel prüfen

def plan_pruefen(roh: Any) -> tuple[list[dict[str, Any]], str]:
    """Einnahmeplan: Liste von {zeit „HH:MM“, menge, tage (0 = Montag, leer = täglich)}."""
    if not isinstance(roh, list):
        return [], "Bitte mindestens eine Uhrzeit mit Menge eintragen."
    aus: list[dict[str, Any]] = []
    for z in roh:
        if not isinstance(z, dict):
            continue
        zeit = zeit_lesen(z.get("zeit"))
        menge = zahl(z.get("menge"), minimum=0, maximum=1000)
        if not zeit or not menge:
            continue
        tage = tage_lesen(z.get("tage"))
        gleich = next((s for s in aus if s["zeit"] == zeit and s["tage"] == tage), None)
        if gleich:
            gleich["menge"] = round(gleich["menge"] + menge, 3)
        else:
            aus.append({"zeit": zeit, "menge": menge, "tage": tage})
    if not aus:
        return [], "Bitte mindestens eine Uhrzeit mit Menge eintragen."
    if len(aus) > MAX_PLAN:
        return [], f"Höchstens {MAX_PLAN} Uhrzeiten je Artikel."
    aus.sort(key=lambda s: (s["zeit"], s["tage"]))
    return aus, ""


def verbrauch_pruefen(roh: Any) -> tuple[dict[str, Any], str]:
    v = roh if isinstance(roh, dict) else {}
    art = str(v.get("art") or "").strip().lower()
    if art not in VERBRAUCH:
        return {}, "Bitte auswählen, wie der Vorrat verbraucht wird."
    if art == "plan":
        plan, fehler = plan_pruefen(v.get("plan"))
        return ({}, fehler) if fehler else ({"art": art, "plan": plan}, "")
    if art == "taeglich":
        menge = zahl(v.get("menge"), minimum=0, maximum=10000)
        if not menge:
            return {}, "Bitte die Menge pro Tag eintragen."
        return {"art": art, "menge": menge}, ""
    if art == "intervall":
        tage = zahl(v.get("tage"), minimum=0.25, maximum=365)
        if not tage:
            return {}, "Bitte eintragen, nach wie vielen Tagen gewechselt wird."
        menge = zahl(v.get("menge"), minimum=0, maximum=1000) or 1.0
        return {"art": art, "tage": tage, "menge": menge, "automatisch": bool(v.get("automatisch", True)),
                "ende_entity": entity_sauber(v.get("ende_entity")),
                "wechsel_entity": entity_sauber(v.get("wechsel_entity"))}, ""
    if art == "sensor":
        entity = entity_sauber(v.get("entity"))
        if not entity:
            return {}, "Bitte den Sensor mit dem Verbrauch auswählen."
        modus = "schnitt" if str(v.get("modus") or "").strip().lower() == "schnitt" else "tag"
        zuschlag = zahl(v.get("zuschlag"), minimum=0, maximum=100) or 0.0
        return {"art": art, "entity": entity, "modus": modus, "zuschlag": zuschlag}, ""
    if art == "folge":
        quelle = txt(v.get("artikel"), 40)
        if not quelle:
            return {}, "Bitte den Artikel auswählen, mit dessen Wechsel abgebucht wird (z. B. das Reservoir)."
        menge = zahl(v.get("menge"), minimum=0, maximum=100000)
        if not menge:
            return {}, "Bitte die Menge je Wechsel eintragen."
        return {"art": art, "artikel": quelle, "menge": menge, "rest_weg": wahr(v.get("rest_weg", True))}, ""
    return {"art": "bedarf"}, ""


def _person(wert: Any) -> tuple[str, str]:
    p = str(wert or "").strip().lower()
    if not p or p in ("-", "keine", "haushalt"):
        return "", ""
    return (p, "") if _PERSON.fullmatch(p) else ("", "Unbekannte Person.")


def _verbrauch_beginnt(a: dict[str, Any], jetzt: datetime) -> None:
    """Ab jetzt zählen Plan, Tagesmenge und Sensor – nichts rückwirkend abbuchen."""
    a["plan_seit"] = iso(jetzt)
    a["taeglich_bis"] = jetzt.date().isoformat()
    a["sensor_bis"] = jetzt.date().isoformat()
    a["sensor_tage"] = {}


def artikel_pruefen(roh: dict[str, Any], alt: dict[str, Any] | None, *, jetzt: datetime,
                    personen: set[str] | None = None) -> tuple[dict[str, Any] | None, str, list[str]]:
    """Artikel anlegen (alt None) oder ändern (nur die übergebenen Felder). → (Artikel, Fehler, Hinweise)."""
    neu = alt is None
    a: dict[str, Any] = dict(alt or {})
    hinweise: list[str] = []

    def hat(k: str) -> bool:
        return neu or k in roh

    if hat("name"):
        name = txt(roh.get("name"), 80)
        if not name:
            return None, "Bitte einen Namen eintragen.", []
        a["name"] = name
    if hat("art"):
        kat = str(roh.get("art") or "medikament").strip().lower()
        if kat not in ARTEN:
            return None, "Unbekannte Kategorie.", []
        a["art"] = kat
    kat_info = ARTEN[a["art"]]
    if hat("person"):
        person, fehler = _person(roh.get("person"))
        if fehler:
            return None, fehler, []
        if person and personen is not None and person not in personen:
            hinweise.append("Diese Person gibt es in Home Assistant nicht (mehr).")
        a["person"] = person
    if hat("einheit"):
        a["einheit"] = txt(roh.get("einheit"), 20) or kat_info["einheit"]
    if hat("packung"):
        a["packung"] = zahl(roh.get("packung"), minimum=0, maximum=100000) or None
    if hat("teil"):  # ab 1.22.0: Packung aus mehreren Teilstücken (z. B. 5 Flaschen zu je 10 ml)
        a["teil"] = zahl(roh.get("teil"), minimum=0, maximum=100000) or None
    if hat("teil_name"):
        a["teil_name"] = teil_name_sauber(roh.get("teil_name"))
    if roh.get("teile_je_packung") not in (None, ""):  # statt der Packungsgröße: Anzahl × Inhalt je Teilstück
        n = zahl(roh.get("teile_je_packung"), minimum=0, maximum=10000)
        if not n:
            return None, "Teilstücke je Packung: bitte eine Zahl über 0 eintragen.", []
        if not a.get("teil"):
            return None, "Für die Zahl der Teilstücke je Packung fehlt der Inhalt eines Teilstücks.", []
        a["packung"] = round(n * float(a["teil"]), 3)
    if a.get("teil") and a.get("packung") and float(a["teil"]) > float(a["packung"]) + 1e-9:
        return None, f"Der Inhalt je {teil_wort(a, 1)} ist größer als die ganze Packung.", []
    if hat("konzentration"):
        a["konzentration"] = zahl(roh.get("konzentration"), minimum=0, maximum=10000) or None
    for feld, laenge in (("wirkstoff", 80), ("staerke", 40), ("zweck", 200), ("grund", GRUND_LAENGE)):
        if hat(feld):
            a[feld] = txt(roh.get(feld), laenge)
    if hat("notiz"):
        a["notiz"] = mehrzeilig(roh.get("notiz"), 500)
    if hat("pzn"):
        a["pzn"] = pzn_liste(roh.get("pzn"))
        if str(roh.get("pzn") or "").strip() and not a["pzn"]:
            hinweise.append("Die PZN stimmt nicht (Prüfziffer) – nicht übernommen.")
    if hat("ean"):
        vorher = a.get("ean") or []
        a["ean"] = ean_liste(roh.get("ean"), ean_eingabe)
        if str(roh.get("ean") or "").strip() and not a["ean"]:
            hinweise.append("Eine EAN hat 8 bis 14 Ziffern – nicht übernommen.")
        if any(not ean_gueltig(e) and e not in vorher for e in a["ean"]):
            hinweise.append("Gespeichert – die Prüfziffer der EAN passt nicht, vielleicht ist eine Ziffer verlesen (0/8, 1/7).")
        for p in filter(None, (_pzn_aus_gtin(e) for e in a["ean"] if ean_gueltig(e))):  # EAN einer Arzneimittelpackung enthält die PZN
            if p not in a.setdefault("pzn", []):
                a["pzn"].append(p)
    if hat("verfall"):
        a["verfall"] = datum_iso(roh.get("verfall"))
    if hat("bestand_entity"):
        a["bestand_entity"] = entity_sauber(roh.get("bestand_entity"))
    if hat("erinnern"):
        a["erinnern"] = bool(roh.get("erinnern", True))
    if hat("vorlauf"):
        v = zahl(roh.get("vorlauf"), minimum=0, maximum=365)
        a["vorlauf"] = int(v) if v is not None else None
    if hat("mindestbestand"):
        a["mindestbestand"] = zahl(roh.get("mindestbestand"), minimum=0, maximum=100000)
    if hat("ohne_bestand"):  # ab 1.20.0: nicht bestandsgeführt – nichts zählen, nichts buchen, nichts melden
        war = bool(a.get("ohne_bestand"))
        a["ohne_bestand"] = wahr(roh.get("ohne_bestand"))
        if war and not a["ohne_bestand"] and not neu:
            wieder_gefuehrt(a, jetzt)
    for feld, text in (("abstand_h", "Mindestabstand"), ("schlaf_h", "Abstand zum Schlafengehen")):  # ab 1.10.0
        if hat(feld):
            leer = roh.get(feld) in (None, "")
            a[feld] = None if leer else zahl(roh.get(feld), minimum=0, maximum=REGEL_MAX_H)
            if not leer and a[feld] is None:
                return None, f"{text}: bitte 0 bis {REGEL_MAX_H} Stunden eintragen.", []
            a[feld] = a[feld] or None
    for feld in ("ab", "bis"):
        if hat(feld):
            a[feld] = datum_iso(roh.get(feld))
    if a.get("ab") and a.get("bis") and a["bis"] < a["ab"]:
        return None, "„Bis“ liegt vor „Ab“.", []
    vorher = alt.get("verbrauch") if alt else None
    if neu or "verbrauch" in roh:
        roh_v = roh.get("verbrauch")
        if roh_v is None:
            roh_v = {"art": "bedarf"}
        v, fehler = verbrauch_pruefen(roh_v)
        if fehler:
            return None, fehler, []
        a["verbrauch"] = v
    if neu or a["verbrauch"] != vorher:
        _verbrauch_beginnt(a, jetzt)
    if a["verbrauch"]["art"] == "intervall":
        if "letzter_wechsel" in roh and roh.get("letzter_wechsel"):
            zp = zeitpunkt(roh.get("letzter_wechsel"), jetzt.tzinfo)
            if zp is None:
                d = datum(roh.get("letzter_wechsel"))
                zp = datetime.combine(d, time(12, 0), tzinfo=jetzt.tzinfo) if d else None
            if zp is None:
                return None, "Datum des letzten Wechsels stimmt nicht.", []
            a["letzter_wechsel"] = iso(min(zp, jetzt))
        elif not a.get("letzter_wechsel"):
            a["letzter_wechsel"] = iso(jetzt)
    if a.get("bestand_entity") and a["verbrauch"]["art"] == "intervall":
        a["verbrauch"]["automatisch"] = False  # Bestand kommt aus der anderen Integration
    if neu:
        a["id"] = neue_id("a")
        a["erstellt"] = iso(jetzt)
        a["bestand"] = zahl(roh.get("bestand"), minimum=-100000, maximum=1000000) or 0.0
        a["pausiert"] = False
        a["bestellt"] = ""
        a.setdefault("erinnern", True)
        a.setdefault("pzn", [])
    a["geaendert"] = iso(jetzt)
    return a, "", hinweise


def wahr(wert: Any) -> bool:
    """Ja/Nein aus Karte oder Dienst (auch „nein“, „false“, „0“ als Text)."""
    if isinstance(wert, str):
        return wert.strip().lower() in ("1", "true", "ja", "an", "on", "yes", "wahr")
    return bool(wert)


def gefuehrt(a: dict[str, Any]) -> bool:
    """Wird der Bestand dieses Artikels geführt? (ab 1.20.0: „nicht bestandsgeführt“ je Artikel)"""
    return not a.get("ohne_bestand")


def wieder_gefuehrt(a: dict[str, Any], jetzt: datetime) -> None:
    """Wieder bestandsgeführt: Der alte Bestand gilt weiter, für die Zeit ohne Bestandsführung wird nichts
    nachgebucht (Tagesmenge und Sensor zählen ab jetzt)."""
    a["taeglich_bis"] = jetzt.date().isoformat()
    a["sensor_bis"] = jetzt.date().isoformat()
    a["sensor_tage"] = {}


def fortsetzen(a: dict[str, Any], jetzt: datetime) -> None:
    """Pausierten Artikel fortsetzen: nichts für die Pause nachbuchen, Wechsel ab jetzt zählen, wenn überfällig."""
    a["pausiert"] = False
    _verbrauch_beginnt(a, jetzt)
    v = a.get("verbrauch") or {}
    if v.get("art") == "intervall":
        letzter = zeitpunkt(a.get("letzter_wechsel"), jetzt.tzinfo)
        if letzter is None or letzter + timedelta(days=float(v["tage"])) <= jetzt:
            a["letzter_wechsel"] = iso(jetzt)


def artikel_kopie(a: dict[str, Any], person: str, *, jetzt: datetime) -> dict[str, Any]:
    """Derselbe Artikel für eine andere Person – eigener Bestand (0), gleicher Plan."""
    roh = {k: a.get(k) for k in ("name", "art", "einheit", "packung", "konzentration", "wirkstoff", "staerke",
                                 "zweck", "pzn", "ean", "codes", "erinnern", "vorlauf", "mindestbestand", "ab", "bis",
                                 "abstand_h", "schlaf_h", "ohne_bestand", "teil", "teil_name")}
    verbrauch = dict(a.get("verbrauch") or {"art": "bedarf"})
    if verbrauch.get("art") == "folge":  # hängt am Artikel der bisherigen Person
        verbrauch = {"art": "bedarf"}
    roh.update(person=person, verbrauch=verbrauch, bestand=0)
    neu, _fehler, _h = artikel_pruefen(roh, None, jetzt=jetzt)
    assert neu is not None
    return neu


# ---------------------------------------------------------------- Buchungen

def buchen(a: dict[str, Any], menge: float, art: str, *, jetzt: datetime, text: str = "", quelle: str = "",
           **mehr: Any) -> dict[str, Any]:
    """Bestand ändern (menge mit Vorzeichen) und die Buchung zurückgeben. Nicht bestandsgeführte Artikel behalten
    ihren Bestand; die Buchung steht dann nur als Vermerk im Verlauf (`ohne`). `ohne=True` kann auch der Aufrufer
    setzen (ab 1.41.0, `vor_zaehlung`: danach wurde gezählt, die Menge steckt schon im gezählten Bestand)."""
    if not gefuehrt(a) or mehr.get("ohne"):
        mehr = mehr | {"ohne": True}
    else:
        a["bestand"] = round(float(a.get("bestand") or 0) + float(menge), 3)
    b = {"id": neue_id("b"), "z": iso(jetzt), "artikel": a["id"], "art": art, "menge": round(float(menge), 3),
         "bestand": round(float(a.get("bestand") or 0), 3), "text": txt(text, 200), "quelle": quelle}
    b.update({k: v for k, v in mehr.items() if v not in (None, "")})
    if menge > 0 and art in ("zugang", "rezept", "scan", "rezept_hand") and gefuehrt(a):
        a["bestellt"] = ""
    return b


def verfall_setzen(a: dict[str, Any], verfall: Any, bestand_vorher: float) -> None:
    """Frühestes bekanntes Verfallsdatum des Vorrats merken."""
    neu = datum_iso(verfall)
    if not neu:
        return
    alt = a.get("verfall") or ""
    a["verfall"] = neu if not alt or bestand_vorher <= 0 else min(alt, neu)


def zugang_menge(a: dict[str, Any], *, menge: Any = None, packungen: Any = None,
                 teile: Any = None) -> tuple[float | None, str]:
    """Menge eines Zugangs in der Einheit des Artikels: direkt oder Packungen × Packungsgröße. Mit `teile`
    (ab 1.22.0, Teilstücke wie Flaschen) zählt alles zusammen: Packungen + Teilstücke + Menge."""
    if teile not in (None, ""):
        m, fehler = menge_summe(a, menge=menge, packungen=packungen, teile=teile)
        if m is None:
            return None, fehler
        return (m, "") if m else (None, "Bitte Packungen, Teilstücke oder die Menge eintragen.")
    m = zahl(menge, minimum=0, maximum=1000000)
    if m:
        return m, ""
    p = zahl(packungen, minimum=0, maximum=1000)
    if p:
        if not a.get("packung"):
            return None, "Für Packungen fehlt beim Artikel die Packungsgröße."
        return round(p * float(a["packung"]), 3), ""
    return None, "Bitte die Menge oder die Zahl der Packungen eintragen."


# ---------------------------------------------------------------- Teilstücke einer Packung (ab 1.22.0)

def teil_name_sauber(wert: Any) -> str:
    """Name der Teilstücke: bekannte Namen in ihrer Schreibweise (auch aus der Einzahl), sonst wie eingegeben."""
    t = txt(wert, 24)
    if not t:
        return ""
    for mehrzahl, einzahl in TEILE.items():
        if t.lower() in (mehrzahl.lower(), einzahl.lower()):
            return mehrzahl
    return t


def teil_namen(artikel: Any) -> dict[str, str]:
    """Auswahl „Packung besteht aus“: die festen Namen und eigene, die ein Artikel schon benutzt (ab 1.32.0)."""
    aus = dict(TEILE)
    for a in artikel or []:
        name = teil_name_sauber((a or {}).get("teil_name"))
        if name and name not in aus:
            aus[name] = name
    return dict(sorted(aus.items(), key=lambda x: x[0].casefold()))


def teil_wort(a: dict[str, Any], anzahl: Any = 2) -> str:
    """„Flaschen“ bzw. „Flasche“ (bei genau 1)."""
    return wort(a.get("teil_name") or TEIL_STANDARD, anzahl, TEILE)


def teil_umbenennen(artikel: Any, von: Any, nach: Any) -> tuple[int, str]:
    """Benennt die Teilstücke bei allen Artikeln um, die diesen Namen tragen (ab 1.33.0) → (Anzahl, Fehler).

    Nur der Name ändert sich – Inhalt, Packungsgröße und Bestand bleiben. Artikel mit Teilstücken ohne Namen
    tragen „Stück“ und zählen dabei mit.
    """
    alt, neu = teil_name_sauber(von), teil_name_sauber(nach)
    if not alt or not neu:
        return 0, "Bitte den bisherigen und den neuen Namen angeben."
    if alt == neu:
        return 0, "Der neue Name ist derselbe wie der alte."
    n = 0
    for a in artikel or []:
        name = teil_name_sauber(a.get("teil_name")) or (TEIL_STANDARD if a.get("teil") else "")
        if name == alt:
            a["teil_name"] = neu
            n += 1
    return n, ""


def teil_text(a: dict[str, Any], anzahl: Any) -> str:
    return f"{zahl_text(anzahl)} {teil_wort(a, anzahl)}"


def packung_wort(anzahl: Any) -> str:
    try:
        return "Packung" if abs(float(anzahl)) == 1 else "Packungen"
    except (TypeError, ValueError):
        return "Packungen"


def teile_je_packung(a: dict[str, Any]) -> float | None:
    if not a.get("teil") or not a.get("packung"):
        return None
    return round(float(a["packung"]) / float(a["teil"]), 3)


def menge_summe(a: dict[str, Any], *, menge: Any = None, packungen: Any = None,
                teile: Any = None) -> tuple[float | None, str]:
    """Packungen × Packungsgröße + Teilstücke × Inhalt + Menge, in der Einheit des Artikels. Leere Felder zählen
    nicht; ist gar nichts eingetragen → (None, Fehler). 0 ist eine gültige Summe (z. B. „Gezählt: nichts mehr da“)."""
    summe, etwas = 0.0, False
    for wert, je, text, grenze in ((packungen, a.get("packung"), "Für Packungen fehlt beim Artikel die Packungsgröße.", 1000),
                                   (teile, a.get("teil"), "Beim Artikel fehlt der Inhalt eines Teilstücks (unter „Bearbeiten“).", 100000)):
        if wert in (None, ""):
            continue
        n = zahl(wert, minimum=0, maximum=grenze)
        if n is None:
            return None, "Bitte nur Zahlen ab 0 eintragen."
        if n and not je:
            return None, text
        summe += n * float(je or 0)
        etwas = True
    if menge not in (None, ""):
        m = zahl(menge, minimum=0, maximum=1000000)
        if m is None:
            return None, "Bitte nur Zahlen ab 0 eintragen."
        summe += m
        etwas = True
    if not etwas:
        return None, "Bitte die Menge eintragen."
    return round(summe, 3), ""


def aufteilung(a: dict[str, Any], menge: Any) -> dict[str, Any]:
    """Eine Menge in Packungen, Teilstücke und Rest zerlegt – nur zur Anzeige, gerechnet wird in der Einheit.
    → {teile, rest, text} und mit Packungsgröße {packungen, teile_dazu, text_packungen}; ohne Teilstücke leer."""
    try:
        m = float(menge)
    except (TypeError, ValueError):
        return {}
    je = float(a.get("teil") or 0)
    if je <= 0 or m < 0:
        return {}
    eps = 1e-6

    def teilen(x: float, durch: float) -> tuple[int, float]:
        n = int((x + eps) // durch)
        r = round(x - n * durch, 3)
        return n, (0.0 if abs(r) < eps else r)

    teile, rest = teilen(m, je)
    rest_text = f" + {menge_text(rest, a.get('einheit'))}" if rest else ""
    aus: dict[str, Any] = {"teile": teile, "rest": rest, "text": teil_text(a, teile) + rest_text}
    pack = float(a.get("packung") or 0)
    if pack > je + eps:
        packungen, uebrig = teilen(m, pack)
        dazu, _r = teilen(uebrig, je)
        if packungen:
            stuecke = [f"{packungen} {packung_wort(packungen)}"] + ([teil_text(a, dazu)] if dazu else [])
            aus.update(packungen=packungen, teile_dazu=dazu, text_packungen=" + ".join(stuecke) + rest_text)
    return aus


def eingabe_text(a: dict[str, Any], *, menge: Any = None, packungen: Any = None, teile: Any = None) -> str:
    """„3 Packungen + 2 Flaschen + 5 ml“ – so, wie es eingetragen wurde (für den Text der Buchung)."""
    stuecke = []
    p, t, m = zahl(packungen, minimum=0), zahl(teile, minimum=0), zahl(menge, minimum=0)
    if p:
        stuecke.append(f"{zahl_text(p)} {packung_wort(p)}")
    if t:
        stuecke.append(teil_text(a, t))
    if m:
        stuecke.append(menge_text(m, a.get("einheit")))
    return " + ".join(stuecke)


# ---------------------------------------------------------------- Einnahmeplan

def einnahme_schluessel(artikel_id: str, zp: datetime) -> str:
    return f"{artikel_id}|{zp:%Y-%m-%d}|{zp:%H:%M}"


def gruppe_schluessel(zp: datetime, person: str) -> str:
    return f"{zp:%Y-%m-%d}|{zp:%H:%M}|{person or '-'}"


def schluessel_lesen(key: str) -> tuple[str, str, str] | None:
    teile = str(key or "").split("|")
    if len(teile) != 3 or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", teile[1]) or not zeit_lesen(teile[2]):
        return None
    return teile[0], teile[1], teile[2]


def um_lesen(wert: Any, *, jetzt: datetime, geplant: datetime | None = None,
             spanne: timedelta = timedelta(hours=36)) -> tuple[datetime | None, str]:
    """Tatsächliche Einnahmezeit: „jetzt“, „HH:MM“ (am Tag des Plans bzw. heute) oder ISO-Zeitpunkt. → (Zeit, Fehler)
    Eine Uhrzeit weit vor der geplanten (23:00 geplant, „00:30“) gilt für den Tag danach, wenn der schon war."""
    t = str(wert or "").strip()
    if t.lower() == "jetzt":
        return jetzt, ""
    if uhrzeit := zeit_lesen(t):
        h, mi = (int(x) for x in uhrzeit.split(":"))
        zp = datetime.combine((geplant or jetzt).date(), time(h, mi), tzinfo=jetzt.tzinfo)
        if geplant is not None and geplant - zp > timedelta(hours=12) and zp + timedelta(days=1) <= jetzt:
            zp += timedelta(days=1)
    else:
        zp = zeitpunkt(t, jetzt.tzinfo)
        if zp is None:
            return None, "Bitte eine Uhrzeit eintragen."
        zp = zp.astimezone(jetzt.tzinfo)
    if zp > jetzt:
        return None, "Diese Uhrzeit liegt in der Zukunft."
    if geplant is not None and abs(geplant - zp) > spanne:
        return None, "Diese Zeit liegt zu weit von der geplanten Einnahme weg."
    return zp, ""


def grund_sauber(wert: Any) -> str:
    return txt(wert, GRUND_LAENGE)


def grund_merken(gruende: dict[str, str], grund: Any, jetzt: datetime) -> str:
    """Grund für die Auswahlliste merken; gleiche Schreibweise wie beim ersten Mal (Groß/klein egal). → Grund"""
    g = grund_sauber(grund)
    if not g:
        return ""
    g = next((x for x in gruende if x.casefold() == g.casefold()), g)
    gruende[g] = iso(jetzt)
    for alt in sorted(gruende, key=lambda x: gruende[x])[:max(0, len(gruende) - GRUENDE_MAX)]:
        gruende.pop(alt, None)
    return g


def grund_nachtragen(a: dict[str, Any], einnahmen: dict[str, Any], vorher: str, jetzt: datetime) -> int:
    """Geänderter Grund gilt für die Einnahmen ab „Ab“ (ohne „Ab“: ab heute). Einnahmen mit anderem Grund bleiben."""
    seit = a.get("ab") or jetzt.date().isoformat()
    anzahl = 0
    for key, e in einnahmen.items():
        k = schluessel_lesen(key)
        if k and k[0] == a["id"] and k[1] >= seit and (e.get("grund") or "") in ("", vorher):
            e["grund"] = a.get("grund") or ""
            anzahl += 1
    return anzahl


def plan_aktiv(a: dict[str, Any]) -> bool:
    return (a.get("verbrauch") or {}).get("art") == "plan" and not a.get("pausiert")


# ---- Urlaubszeiten (ab 1.17.0): befristet andere Uhrzeiten je Tageszeit und Person, der Plan selbst bleibt
# daten["urlaub"][id] = {id, person, von, bis, zeiten {morgens: "10:00"}, schlafenszeit, basis {Wochentag: {Tageszeit: Minuten}}}
# „von“ darf zurückliegen (ab 1.17.1), umgerechnet wird erst ab „ab“ (Tag des Eintragens): Vergangenes bleibt, wie es war.
# Gerechnet wird je Einnahmetag von 4 Uhr bis 4 Uhr, in Minuten ab Mitternacht (0:30 Uhr = 1470).

TAGESZEITEN = {"morgens": ("Morgens", 240, 660), "mittags": ("Mittags", 660, 840), "nachmittags": ("Nachmittags", 840, 1020),
               "abends": ("Abends", 1020, 1320), "nachts": ("Nachts", 1320, 1680)}  # wie in der Karte
TAGESWECHSEL_H = 4
URLAUB_MAX_TAGE = 180
URLAUB_BEHALTEN_TAGE = 40  # länger als NACHHOLEN_TAGE: vergangene Tage rechnen weiter mit ihren Uhrzeiten


def _minuten(zeit: str) -> int:
    h, mi = (int(x) for x in zeit.split(":"))
    return h * 60 + mi + (1440 if h < TAGESWECHSEL_H else 0)


def _tageszeit(minuten: int) -> str:
    return next(k for k, (_t, von, bis) in TAGESZEITEN.items() if von <= minuten < bis)


def einnahmetag(zp: datetime) -> date:
    """Tag, zu dem ein Zeitpunkt gehört: bis 4 Uhr nachts noch der Tag davor."""
    return zp.date() - timedelta(days=1) if zp.hour < TAGESWECHSEL_H else zp.date()


def urlaub_ab(u: dict[str, Any]) -> str:
    """Erster Tag, an dem die Urlaubszeiten wirklich umrechnen (Einträge vor 1.17.1: der Beginn)."""
    return u.get("ab") or u["von"]


def urlaub_am(daten: dict[str, Any] | None, person: str, tag: date) -> dict[str, Any] | None:
    d = tag.isoformat()
    return next((u for u in ((daten or {}).get("urlaub") or {}).values()
                 if u["person"] == (person or "") and urlaub_ab(u) <= d <= u["bis"]), None)


def tag_plan(a: dict[str, Any], tag: date, u: dict[str, Any] | None) -> tuple[list[dict[str, Any]], bool]:
    """Einnahmen eines Einnahmetags: [{i, s, kal (Kalendertag laut Plan), min, neu}] und ob die Urlaubszeiten passen.
    Die erste Einnahme einer Tageszeit (basis) rückt auf die Urlaubszeit, spätere behalten ihren Abstand dazu. Fielen
    zwei Einnahmen eines Artikels zusammen oder vertauschten sie sich, gilt an diesem Tag der normale Plan."""
    ab, ende = datum(a.get("ab")), datum(a.get("bis"))
    aus: list[dict[str, Any]] = []
    for i, s in enumerate(a["verbrauch"]["plan"]):
        m = _minuten(s["zeit"])
        kal = tag + timedelta(days=m // 1440)
        if (ab is not None and kal < ab) or (ende is not None and kal > ende) or \
                (s["tage"] and kal.weekday() not in s["tage"]):
            continue
        aus.append({"i": i, "s": s, "kal": kal, "min": m, "neu": m})
    aus.sort(key=lambda x: x["min"])
    if not u or not u.get("zeiten"):
        return aus, True
    basis = (u.get("basis") or {}).get(str(tag.weekday())) or {}
    eigene: dict[str, int] = {}
    for x in aus:
        eigene.setdefault(_tageszeit(x["min"]), x["min"])
    for x in aus:
        tz = _tageszeit(x["min"])
        if ziel := u["zeiten"].get(tz):
            x["neu"] = _minuten(ziel) + x["min"] - basis.get(tz, eigene[tz])
    passt = all(TAGESWECHSEL_H * 60 <= x["neu"] < 1440 + TAGESWECHSEL_H * 60 for x in aus) and \
        all(y["neu"] > x["neu"] or y["min"] == x["min"] for x, y in zip(aus, aus[1:]))
    if not passt:
        for x in aus:
            x["neu"] = x["min"]
    return aus, passt


def soll_zeit(soll: str) -> str:
    return soll.split("|")[-1]


def plan_termine(a: dict[str, Any], von: datetime, bis: datetime,
                 daten: dict[str, Any] | None = None) -> list[tuple[datetime, dict[str, Any]]]:
    """Einnahmen des Plans mit von < Zeitpunkt ≤ bis – mit Ab/Bis, Wochentagen und (mit daten) Urlaubszeiten.
    Verschobene haben „soll“ = „Tag|HH:MM“ laut Plan. Eine schon eingetragene Einnahme behält ihre Uhrzeit, auch wenn
    sich die Urlaubszeiten danach ändern – sonst käme sie am selben Tag doppelt."""
    if not plan_aktiv(a) or bis <= von:
        return []
    tz = bis.tzinfo
    einnahmen = (daten or {}).get("einnahmen") or {}
    fest: dict[str, str] = {}
    if (daten or {}).get("urlaub"):
        for key, e in einnahmen.items():
            if e.get("soll") and key.startswith(f"{a['id']}|"):
                fest[e["soll"]] = key.split("|", 1)[1]
    tag, letzter = von.astimezone(tz).date() - timedelta(days=1), bis.astimezone(tz).date()
    aus: list[tuple[datetime, dict[str, Any]]] = []
    while tag <= letzter:
        for x in tag_plan(a, tag, urlaub_am(daten, a.get("person") or "", tag))[0]:
            soll = f"{x['kal']:%Y-%m-%d}|{x['s']['zeit']}"
            wann = f"{tag + timedelta(days=x['neu'] // 1440):%Y-%m-%d}|{x['neu'] // 60 % 24:02d}:{x['neu'] % 60:02d}"
            if soll in fest:
                wann = fest[soll]
            elif wann != soll and not (einnahmen.get(f"{a['id']}|{soll}") or {"soll": "-"}).get("soll"):
                wann = soll
            t, uhr = wann.split("|")
            zp = datetime.combine(date.fromisoformat(t), time(int(uhr[:2]), int(uhr[3:])), tzinfo=tz)
            if von < zp <= bis:
                aus.append((zp, x["s"] if wann == soll else x["s"] | {"soll": soll}))
        tag += timedelta(days=1)
    aus.sort(key=lambda x: x[0])
    return aus


def plan_faellig(a: dict[str, Any], einnahmen: dict[str, Any], *, bis_vorher: datetime | None, jetzt: datetime,
                 daten: dict[str, Any] | None = None) -> list[tuple[str, datetime, dict[str, Any]]]:
    """Seit dem letzten Lauf fällig gewordene Einnahmen ohne Eintrag (höchstens NACHHOLEN_TAGE zurück).
    → [(Schlüssel, Zeitpunkt, Einnahme mit menge und ggf. soll)]"""
    tz = jetzt.tzinfo
    seit = zeitpunkt(a.get("plan_seit"), tz) or jetzt
    von = max(x for x in (seit, bis_vorher, jetzt - timedelta(days=NACHHOLEN_TAGE)) if x is not None)
    aus = []
    for zp, s in plan_termine(a, von, jetzt, daten):
        key = einnahme_schluessel(a["id"], zp)
        if key not in einnahmen:
            aus.append((key, zp, s))
    return aus


def tag_termine(a: dict[str, Any], tag: date, tz: Any,
                daten: dict[str, Any] | None = None) -> list[tuple[datetime, dict[str, Any]]]:
    start = datetime.combine(tag, time(0, 0), tzinfo=tz) - timedelta(seconds=1)
    ende = datetime.combine(tag, time(23, 59), tzinfo=tz)
    return plan_termine(a, start, ende, daten)


def _urlaub_artikel(daten: dict[str, Any], u: dict[str, Any]) -> list[dict[str, Any]]:
    return [a for a in daten["artikel"].values() if plan_aktiv(a) and (a.get("person") or "") == u["person"]
            and (not a.get("bis") or a["bis"] >= urlaub_ab(u)) and (not a.get("ab") or a["ab"] <= u["bis"])]


def _urlaub_basis(daten: dict[str, Any], u: dict[str, Any]) -> dict[str, dict[str, int]]:
    """Je Wochentag und Tageszeit die früheste Einnahme der Person – beim Speichern festgehalten, damit Pausieren oder
    Bearbeiten eines Artikels die Uhrzeiten der anderen nicht verschiebt."""
    aus: dict[str, dict[str, int]] = {}
    for a in _urlaub_artikel(daten, u):
        for s in a["verbrauch"]["plan"]:
            m = _minuten(s["zeit"])
            for wt in s["tage"] or range(7):
                tag = aus.setdefault(str((wt - m // 1440) % 7), {})
                tz = _tageszeit(m)
                tag[tz] = min(tag.get(tz, m), m)
    return aus


def _offene_termine(a: dict[str, Any], daten: dict[str, Any], jetzt: datetime) -> dict[str, tuple[datetime, str]]:
    """Einnahmen des laufenden Einnahmetags ohne Eintrag: soll → (Zeitpunkt, Schlüssel)."""
    tag = einnahmetag(jetzt)
    start = datetime.combine(tag, time(TAGESWECHSEL_H, 0), tzinfo=jetzt.tzinfo) - timedelta(seconds=1)
    aus = {}
    for zp, s in plan_termine(a, start, start + timedelta(days=1), daten):
        key = einnahme_schluessel(a["id"], zp)
        if (daten["einnahmen"].get(key) or {"soll": "-"}).get("soll") != s.get("soll"):
            aus[s.get("soll") or key.split("|", 1)[1]] = (zp, key)
    return aus


def urlaub_pruefen(p: dict[str, Any], daten: dict[str, Any], jetzt: datetime) -> tuple[dict[str, Any], str]:
    """Eingabe (id zum Ändern, person, von, bis oder tage, zeiten, schlafenszeit) prüfen. → (Eintrag, Fehler)"""
    heute = einnahmetag(jetzt)
    alt = daten["urlaub"].get(str(p.get("id") or ""))
    if p.get("id") and (alt is None or alt["bis"] < heute.isoformat()):
        return {}, "Diese Urlaubszeiten gibt es nicht mehr."
    person = alt["person"] if alt else str(p.get("person") or "").strip().removeprefix("-")
    laeuft = alt is not None and alt["von"] <= heute.isoformat()
    von = datum(p.get("von")) if p.get("von") else date.fromisoformat(alt["von"]) if laeuft else heute
    if von is None:
        return {}, "Ab: bitte ein Datum eintragen."
    if laeuft:  # umgerechnet wird schon: Der Beginn darf nur noch davor liegen
        ab = date.fromisoformat(urlaub_ab(alt))
        if von > ab:
            return {}, f"Ab: Die Urlaubszeiten gelten schon seit {ab:%d.%m.%Y}, der Beginn kann nicht später liegen."
    else:
        ab = max(von, heute)
    if p.get("tage") not in (None, ""):
        tage = zahl(p["tage"], minimum=1, maximum=URLAUB_MAX_TAGE)
        if tage is None or tage != int(tage):
            return {}, f"Tage: bitte eine ganze Zahl von 1 bis {URLAUB_MAX_TAGE}."
        bis = von + timedelta(days=int(tage) - 1)
    else:
        bis = datum(p.get("bis"))
        if bis is None:
            return {}, "Bitte ein Datum bei „bis“ oder die Zahl der Tage eintragen."
    if bis < max(von, heute):
        return {}, "„bis“ liegt vor dem Beginn." if bis < von else "„bis“ liegt in der Vergangenheit."
    if (bis - von).days >= URLAUB_MAX_TAGE:
        return {}, f"Höchstens {URLAUB_MAX_TAGE} Tage."
    zeiten: dict[str, str] = {}
    roh = p.get("zeiten") if isinstance(p.get("zeiten"), dict) else {}
    for k, wert in roh.items():
        if k not in TAGESZEITEN:
            return {}, f"Unbekannte Tageszeit „{txt(k, 20)}“."
        if not str(wert or "").strip():
            continue
        z = zeit_lesen(wert)
        if not z:
            return {}, f"{TAGESZEITEN[k][0]}: bitte eine Uhrzeit wie 10:00."
        if _minuten(z) >= 1440 and k not in ("abends", "nachts"):
            return {}, f"{TAGESZEITEN[k][0]}: bitte eine Uhrzeit ab 04:00."
        zeiten[k] = z
    schlaf = zeit_lesen(p.get("schlafenszeit")) if p.get("schlafenszeit") else ""
    if p.get("schlafenszeit") and not schlaf:
        return {}, "Schlafengehen: bitte eine Uhrzeit wie 01:00."
    if not zeiten:
        return {}, "Bitte mindestens eine Uhrzeit eintragen."
    u = {"id": alt["id"] if alt else neue_id("u"), "person": person, "von": von.isoformat(), "ab": ab.isoformat(),
         "bis": bis.isoformat(),
         "zeiten": zeiten, "schlafenszeit": schlaf}
    if any(x["id"] != u["id"] and x["person"] == person and x["von"] <= u["bis"] and u["von"] <= x["bis"]
           for x in daten["urlaub"].values()):
        return {}, "In diesem Zeitraum gibt es schon andere Urlaubszeiten."
    if not _urlaub_artikel(daten, u):
        return {}, "Für diese Person gibt es keinen Artikel mit Einnahmeplan."
    u["basis"] = _urlaub_basis(daten, u)
    danach = {**daten, "urlaub": {**daten["urlaub"], u["id"]: u}}
    for a in _urlaub_artikel(daten, u):
        tag = max(von, heute)
        while tag <= min(bis, max(von, heute) + timedelta(days=6)):
            if not tag_plan(a, tag, u)[1]:
                return {}, (f"{a['name']}: Mit diesen Uhrzeiten fielen Einnahmen zusammen, vertauschten sich oder lägen "
                            "nach 4 Uhr nachts. Bitte die Uhrzeiten anpassen.")
            tag += timedelta(days=1)
        neu = _offene_termine(a, danach, jetzt)
        for soll, (zp, _key) in _offene_termine(a, daten, jetzt).items():
            if zp > jetzt and (soll not in neu or neu[soll][0] <= jetzt):
                return {}, (f"{a['name']} (sonst {soll_zeit(soll)} Uhr) läge heute auf einer Uhrzeit, die schon vorbei "
                            "ist. Bitte später legen oder erst ab morgen beginnen.")
    return u, ""


def urlaub_beenden(daten: dict[str, Any], kennung: Any, jetzt: datetime) -> str:
    """Geplante entfernen; laufende gelten noch heute, ab morgen der normale Plan (so fällt heute nichts aus). → Fehler"""
    heute = einnahmetag(jetzt).isoformat()
    u = daten["urlaub"].get(str(kennung or ""))
    if u is None or u["bis"] < heute:
        return "Diese Urlaubszeiten gibt es nicht mehr."
    if u["von"] > heute:
        daten["urlaub"].pop(u["id"])
    else:
        u["bis"] = heute
    return ""


def urlaub_liste(daten: dict[str, Any], jetzt: datetime) -> list[dict[str, Any]]:
    """Laufende und geplante Urlaubszeiten für die Karte; je Artikel und Plan-Zeile die Uhrzeiten im Urlaub."""
    heute = einnahmetag(jetzt)
    aus = []
    for u in sorted(daten["urlaub"].values(), key=lambda x: x["von"]):
        if u["bis"] < heute.isoformat():
            continue
        ab = max(date.fromisoformat(u["von"]), heute)
        zeilen: dict[str, dict[str, list[str]]] = {}
        konflikt = []
        for a in _urlaub_artikel(daten, u):
            for n in range(min(7, (date.fromisoformat(u["bis"]) - ab).days + 1)):
                liste, passt = tag_plan(a, ab + timedelta(days=n), u)
                if not passt and a["name"] not in konflikt:
                    konflikt.append(a["name"])
                for x in liste:
                    uhr = f"{x['neu'] // 60 % 24:02d}:{x['neu'] % 60:02d}"
                    z = zeilen.setdefault(a["id"], {}).setdefault(str(x["i"]), [])
                    if uhr not in z:
                        z.append(uhr)
        aus.append({k: u[k] for k in ("id", "person", "von", "bis", "zeiten", "schlafenszeit")} |
                   {"laeuft": u["von"] <= heute.isoformat(), "zeilen": zeilen, "konflikt": konflikt})
    return aus


# ---------------------------------------------------------------- Abstandsregeln (ab 1.10.0)

def regel_aktiv(a: dict[str, Any]) -> bool:
    return plan_aktiv(a) and bool(a.get("abstand_h") or a.get("schlaf_h"))


def gleicher_wirkstoff(a: dict[str, Any], b: dict[str, Any]) -> bool:
    """Zählt b für den Mindestabstand von a? Derselbe Artikel oder derselbe Wirkstoff bei derselben Person."""
    if a["id"] == b["id"]:
        return True
    w = txt(a.get("wirkstoff"), 80).casefold()
    return bool(w) and w == txt(b.get("wirkstoff"), 80).casefold() and (a.get("person") or "") == (b.get("person") or "")


def vorige_einnahme(a: dict[str, Any], zp: datetime, daten: dict[str, Any]) -> tuple[datetime, bool] | None:
    """Letzte Einnahme desselben Wirkstoffs vor der geplanten um zp (höchstens 24 Stunden davor). → (Zeit, bestätigt)
    Unbestätigte gelten wie überall als zur geplanten Zeit genommen, „nicht genommen“ zählt nicht."""
    tz = zp.tzinfo
    ids = {b["id"] for b in daten["artikel"].values() if gleicher_wirkstoff(a, b)}
    dieser = (f"{zp:%Y-%m-%d}", f"{zp:%H:%M}")
    ab = (zp - timedelta(days=2)).date().isoformat()
    gefunden: list[tuple[datetime, bool]] = []
    for key, e in daten["einnahmen"].items():
        k = schluessel_lesen(key)
        if not k or k[0] not in ids or not ab <= k[1] or (k[1], k[2]) >= dieser or e.get("status") == "nicht":
            continue
        um = zeitpunkt(e.get("um") or e.get("zp"), tz)
        if um is not None:
            gefunden.append((um.astimezone(tz), e.get("status") == "genommen"))
    for b in daten["buchungen"]:  # Einnahmen nach Bedarf
        if b.get("artikel") in ids and b.get("art") == "verbraucht" and b.get("um") and not b.get("storniert"):
            um = zeitpunkt(b["um"], tz)
            if um is not None:
                gefunden.append((um.astimezone(tz), True))
    gefunden = [x for x in gefunden if x[0] > zp - timedelta(days=1)]
    return max(gefunden, key=lambda x: x[0]) if gefunden else None


def schlaf_grenze(zp: datetime, schlafenszeit: str, stunden: float) -> datetime:
    """Späteste Einnahme am Tag von zp. Schlafenszeit vor 12 Uhr = nach Mitternacht, also am Tag danach."""
    h, mi = (int(x) for x in (zeit_lesen(schlafenszeit) or "23:00").split(":"))
    bett = datetime.combine(zp.date(), time(h, mi), tzinfo=zp.tzinfo)
    if h < 12:
        bett += timedelta(days=1)
    return bett - timedelta(hours=float(stunden))


def regel(a: dict[str, Any], zp: datetime, daten: dict[str, Any], schlafenszeit: str) -> dict[str, Any] | None:
    """Was gilt für die geplante Einnahme um zp? art: "" (wie geplant), verschoben (erst ab „ab“) oder auslassen
    (mit Abstand wäre es zu nah am Schlafengehen). grenze = späteste Einnahme oder None."""
    if not regel_aktiv(a):
        return None
    ab, vorher, sicher = zp, None, True
    if a.get("abstand_h") and (v := vorige_einnahme(a, zp, daten)):
        vorher, sicher = v
        ab = max(zp, (vorher + timedelta(hours=float(a["abstand_h"]))).replace(second=0, microsecond=0))
    grenze = schlaf_grenze(zp, schlafenszeit, a["schlaf_h"]) if a.get("schlaf_h") else None
    art = "auslassen" if grenze is not None and ab > grenze else "verschoben" if ab > zp else ""
    return {"art": art, "ab": ab, "plan": zp, "grenze": grenze, "vorher": vorher, "sicher": sicher,
            "abstand_h": a.get("abstand_h"), "schlaf_h": a.get("schlaf_h"), "schlafenszeit": schlafenszeit}


def _stunden(x: Any) -> str:
    return f"{zahl_text(x)} Stunde{'' if float(x) == 1 else 'n'}"


def regel_hinweis(r: dict[str, Any] | None, jetzt: datetime, *, faellig: bool = False) -> dict[str, Any] | None:
    """Hinweis für Karte, Nachricht und Sensor – nur, wenn etwas vom Plan abweicht. faellig: schon als fällig gemeldet
    und unbestätigt (dann gilt auch „inzwischen zu spät“)."""
    if r is None:
        return None
    ab, grenze = r["ab"], r["grenze"]
    bett = f"weniger als {_stunden(r['schlaf_h'])} vor dem Schlafengehen ({r['schlafenszeit']} Uhr)" if grenze else ""
    offen = "" if r["sicher"] else " Die vorige Einnahme ist noch nicht bestätigt, gerechnet ist mit der geplanten Uhrzeit."
    if faellig and grenze is not None and jetzt > grenze:
        art, kurz = "zu_spaet", f"inzwischen zu spät (nach {grenze:%H:%M} Uhr)"
        text = f"Noch nicht bestätigt. Falls noch nicht genommen: heute besser auslassen, jetzt ist es {bett}."
    elif r["art"] == "auslassen":
        art = "auslassen"
        if ab > r["plan"]:
            kurz = f"ginge erst ab {ab:%H:%M} Uhr"
            text = (f"Heute besser auslassen: {_stunden(r['abstand_h'])} nach der vorigen Einnahme ({r['vorher']:%H:%M} "
                    f"Uhr) wäre es {ab:%H:%M} Uhr, das ist {bett}.{offen}")
        else:
            kurz = f"zu spät (nach {grenze:%H:%M} Uhr)"
            text = f"Besser auslassen: Die geplante Uhrzeit {ab:%H:%M} liegt {bett}."
    elif r["art"] == "verschoben":
        art, kurz = "verschoben", f"erst ab {ab:%H:%M} Uhr"
        bis = f" Spätestens bis {grenze:%H:%M} Uhr." if grenze is not None else ""
        text = (f"{'Jetzt möglich' if ab <= jetzt else f'Erst ab {ab:%H:%M} Uhr nehmen'} (geplant {r['plan']:%H:%M}): "
                f"{_stunden(r['abstand_h'])} nach der vorigen Einnahme um {r['vorher']:%H:%M} Uhr.{bis}{offen}")
    else:
        return None
    return {"art": art, "kurz": kurz, "text": text, "ab": f"{ab:%H:%M}", "grenze": f"{grenze:%H:%M}" if grenze else ""}


def plan_text(a: dict[str, Any]) -> str:
    """„08:00 1 Tablette · 20:00 ½ … (Mo, Mi, Fr)“."""
    v = a.get("verbrauch") or {}
    teile = []
    for s in v.get("plan") or []:
        tage = f" ({', '.join(WOCHENTAGE[t] for t in s['tage'])})" if s.get("tage") else ""
        teile.append(f"{s['zeit']} {menge_text(s['menge'], a.get('einheit'))}{tage}")
    return " · ".join(teile)


def verbrauch_text(a: dict[str, Any], quelle_name: str = "") -> str:
    v = a.get("verbrauch") or {}
    art = v.get("art")
    e = a.get("einheit")
    if art == "plan":
        return plan_text(a)
    if art == "taeglich":
        return f"{menge_text(v['menge'], e)} pro Tag"
    if art == "intervall":
        alle = "jeden Tag" if v["tage"] == 1 else f"alle {zahl_text(v['tage'])} Tage"
        return f"{menge_text(v['menge'], e)} {alle}" + (
            " (Wechsel aus Sensor)" if v.get("wechsel_entity") else "" if v.get("automatisch") else " (Wechsel von Hand)")
    if art == "sensor":
        modus = "Tagesmenge" if v.get("modus") == "tag" else "Durchschnitt pro Tag"
        plus = f" + {zahl_text(v['zuschlag'])} %" if v.get("zuschlag") else ""
        return f"{modus} aus {v.get('entity')}{plus}"
    if art == "folge":
        rest = ", Rest im Teilstück zählt als verbraucht" if v.get("rest_weg") and a.get("teil") else ""
        return f"{menge_text(v['menge'], e)} je Wechsel von {quelle_name or '(Artikel entfernt)'}{rest}"
    return "nach Bedarf"


# ---------------------------------------------------------------- Wechsel (alle n Tage)

def naechster_wechsel(a: dict[str, Any], jetzt: datetime, ende: datetime | None = None) -> datetime | None:
    v = a.get("verbrauch") or {}
    if v.get("art") != "intervall":
        return None
    if ende is not None:
        return ende
    letzter = zeitpunkt(a.get("letzter_wechsel"), jetzt.tzinfo)
    return (letzter + timedelta(days=float(v["tage"]))) if letzter else None


def intervall_faellig(a: dict[str, Any], jetzt: datetime) -> list[datetime]:
    """Automatische Wechsel seit dem letzten (höchstens 30 nachholen)."""
    v = a.get("verbrauch") or {}
    if v.get("art") != "intervall" or not v.get("automatisch") or a.get("pausiert") or a.get("bestand_entity"):
        return []
    letzter = zeitpunkt(a.get("letzter_wechsel"), jetzt.tzinfo)
    if letzter is None:
        return []
    schritt = timedelta(days=float(v["tage"]))
    aus = []
    zp = letzter + schritt
    while zp <= jetzt and len(aus) < 30:
        aus.append(zp)
        zp += schritt
    return aus


def wechsel_von_hand(a: dict[str, Any], buchungen: list[dict[str, Any]], jetzt: datetime) -> dict[str, Any] | None:
    """„Gewechselt“: Hat der Zeitplan diesen Wechsel schon abgebucht (seit dem letzten Wechsel von Hand und nicht
    länger als ein halbes Intervall her), bestätigt der Tipp ihn nur – sonst wird jetzt abgebucht.
    Gibt die schon gebuchte automatische Buchung zurück (oder None)."""
    v = a.get("verbrauch") or {}
    halb = timedelta(days=float(v.get("tage") or 1) / 2)
    for b in reversed(buchungen):
        if b.get("artikel") != a["id"] or b.get("art") != "wechsel" or b.get("storniert"):
            continue
        if b.get("quelle") not in ("automatisch", "sensor") or b.get("bestaetigt"):
            return None
        zp = zeitpunkt(b.get("z"), jetzt.tzinfo)
        return b if zp is not None and jetzt - zp <= halb else None
    return None


# ---------------------------------------------------------------- Mit dem Wechsel eines anderen Artikels (ab 1.36.0)

def folge_menge(a: dict[str, Any], bestand: float) -> tuple[float, float]:
    """Was ein Wechsel des anderen Artikels hier verbraucht: (abzubuchen, davon weggeworfener Rest). Beispiel: 3 ml je
    Reservoir aus Flaschen zu 10 ml – dreimal füllen, der letzte Milliliter reicht nicht mehr und wird mit der dritten
    Füllung abgezogen (3 + 3 + 4). Die angebrochene Flasche ergibt sich aus dem Bestand (97 ml = eine mit 7 ml)."""
    v = a.get("verbrauch") or {}
    menge = float(v.get("menge") or 0)
    je = float(a.get("teil") or 0)
    if not v.get("rest_weg") or je < menge or menge <= 0 or bestand < menge - 1e-9:
        return round(menge, 3), 0.0
    offen = bestand % je
    if offen < 1e-6 or je - offen < 1e-6:
        offen = je
    weg = 0.0
    if offen < menge - 1e-9:  # reicht nicht mehr für eine Füllung: wegwerfen und die nächste Flasche nehmen
        if bestand - offen < menge - 1e-9:
            return round(menge, 3), 0.0
        weg, offen = offen, je
    danach = offen - menge
    if danach < menge - 1e-9:
        weg += danach
    return round(menge + weg, 3), round(weg, 3)


def folge_anzahl(a: dict[str, Any], bestand: float) -> int:
    """Für wie viele Wechsel der Vorrat noch reicht."""
    menge = float((a.get("verbrauch") or {}).get("menge") or 0)
    n = 0
    while menge > 0 and bestand >= menge - 1e-9 and n < 2000:
        bestand = round(bestand - folge_menge(a, bestand)[0], 3)
        n += 1
    return n


def wechsel_abstand(a: dict[str, Any], buchungen: list[dict[str, Any]], tz: Any) -> float:
    """Tage zwischen zwei Wechseln, wie sie wirklich waren (Schnitt der letzten zehn Abstände) – erst ab drei Abständen,
    vorher der eingetragene Rhythmus."""
    zeiten = sorted(zp for b in buchungen if b.get("artikel") == a["id"] and b.get("art") == "wechsel"
                    and not b.get("storniert") and (zp := wechsel_zeit(b, tz)) is not None)[-11:]
    if len(zeiten) >= 4:
        tage = (zeiten[-1] - zeiten[0]).total_seconds() / 86400 / (len(zeiten) - 1)
        if tage > 0.1:
            return round(tage, 3)
    return float((a.get("verbrauch") or {}).get("tage") or 3)


# ---------------------------------------------------------------- Zeit eines Wechsels ändern, Wechsel aus Sensor (ab 1.35.0)

def wechsel_zeit(b: dict[str, Any], tz: Any) -> datetime | None:
    """Wann gewechselt wurde: die angegebene Zeit (`wann`), sonst der Zeitpunkt des Buchens."""
    return zeitpunkt(b.get("wann") or b.get("z"), tz)


def wechsel_letzte(buchungen: list[dict[str, Any]], artikel_id: str, tz: Any) -> dict[str, Any] | None:
    """Die nicht zurückgenommene Wechsel-Buchung mit der spätesten Wechselzeit."""
    beste, beste_zp = None, None
    for b in buchungen:
        if b.get("artikel") != artikel_id or b.get("art") != "wechsel" or b.get("storniert"):
            continue
        zp = wechsel_zeit(b, tz)
        if zp is not None and (beste_zp is None or zp >= beste_zp):
            beste, beste_zp = b, zp
    return beste


def wechsel_zeit_aendern(a: dict[str, Any], buchungen: list[dict[str, Any]], buchung_id: str, am: datetime | None,
                         jetzt: datetime, *, art: str = "hand") -> str:
    """Zeit eines schon gebuchten Wechsels berichtigen (z. B. „Gewechselt“ erst Stunden später angetippt). Der Bestand
    bleibt, wie er ist – es ändert sich nur, wann gewechselt wurde, und damit der nächste Wechsel. Gibt einen
    Fehlertext zurück (leer = geändert). `art`: hand (selbst eingetragen) oder sensor (aus dem Sensor übernommen)."""
    b = next((x for x in buchungen if x.get("id") == buchung_id), None)
    if b is None or b.get("artikel") != a["id"] or b.get("art") != "wechsel" or b.get("storniert"):
        return "Diesen Wechsel gibt es nicht (mehr)."
    if am is None:
        return "Bitte Tag und Uhrzeit des Wechsels eintragen."
    if am > jetzt + timedelta(minutes=1):
        return "Der Wechsel kann nicht in der Zukunft liegen."
    if jetzt - am > timedelta(days=EINNAHMEN_TAGE):
        return "Das liegt zu weit zurück."
    tz = jetzt.tzinfo
    alt = wechsel_zeit(b, tz)
    war_letzter = wechsel_letzte(buchungen, a["id"], tz) is b
    letzter = zeitpunkt(a.get("letzter_wechsel"), tz)
    if not b.get("wann_vorher"):
        b["wann_vorher"] = b.get("wann") or b.get("z") or ""  # die ursprüngliche Zeit bleibt nachvollziehbar
    b["wann"] = iso(am)
    b["wann_art"] = art
    b["geaendert"] = iso(jetzt)
    b["text"] = f"Gewechselt {am:%d.%m. %H:%M}" + (" (Zeit aus Sensor)" if art == "sensor" else "")
    for x in buchungen:  # damit abgebuchte Artikel (z. B. Insulin mit dem Reservoir) tragen dieselbe Zeit
        if x.get("zu") == b["id"] and (alt is None or zeitpunkt(x.get("wann") or x.get("z"), tz) == alt):
            x["wann"] = iso(am)  # eine von Hand geänderte eigene Zeit bleibt
    for x in buchungen:  # „rückgängig“ des nächsten Wechsels soll auf die berichtigte Zeit zurückfallen
        if x is not b and x.get("artikel") == a["id"] and x.get("art") == "wechsel" and x.get("vorher") and \
                alt is not None and zeitpunkt(x.get("vorher"), tz) == alt:
            x["vorher"] = iso(am)
    neu = wechsel_letzte(buchungen, a["id"], tz)
    if neu is not None and (war_letzter or neu is b) and \
            (letzter is None or alt is None or abs((letzter - alt).total_seconds()) < 90 or neu is b):
        a["letzter_wechsel"] = iso(wechsel_zeit(neu, tz))
    return ""


def wechsel_angetippt(b: dict[str, Any], tz: Any) -> bool:
    """War die Zeit dieses Wechsels nur der Moment des Antippens (oder „laut Plan“ angenommen) – also keine Angabe,
    die der Nutzer selbst gemacht hat? Nur solche Zeiten darf der Sensor berichtigen."""
    if b.get("quelle") == "automatisch":
        return True
    art = b.get("wann_art")
    if art:
        return art == "jetzt"
    z, w = zeitpunkt(b.get("z"), tz), wechsel_zeit(b, tz)
    return z is not None and w is not None and abs((z - w).total_seconds()) <= 90


WECHSEL_GLEICH = timedelta(minutes=30)  # zwei Meldungen so dicht beieinander sind derselbe Wechsel
WECHSEL_TIPP_VORHER = timedelta(hours=1)  # „Gewechselt“ darf so lange vor dem gemeldeten Wechsel getippt worden sein


def wechsel_aus_sensor(a: dict[str, Any], buchungen: list[dict[str, Any]], zp: datetime | None,
                       jetzt: datetime) -> tuple[str, dict[str, Any] | None]:
    """Ein Sensor meldet, wann zuletzt gewechselt wurde (z. B. Reservoir oder Katheter aus dem Diabetes-System).
    Es zählt allein die gemeldete Zeit, nicht das Intervall (ab 1.35.1) – auch ein vorzeitiger Wechsel nach wenigen
    Stunden wird gebucht. Gibt zurück, was zu tun ist:
    - ("buchen", None): ein neuer Wechsel, später als der letzte bekannte.
    - ("zeit", Buchung): derselbe Wechsel ist schon gebucht, aber nur mit der Zeit des Antippens (oder „laut Plan“, oder
      der Sensor hat seine Zeit leicht berichtigt) – Zeit berichtigen.
    - ("merken", None): noch kein Wechsel bekannt – nur als „zuletzt gewechselt“ übernehmen, nichts abbuchen.
    - ("nichts", None): schon bekannt, älter als der letzte Wechsel, oder die Zeit hat der Nutzer selbst eingetragen.
    Jede gemeldete Zeit wird nur einmal verarbeitet (`a["sensor_wechsel"]`) – ein zurückgenommener Wechsel kommt also
    nicht von selbst wieder."""
    v = a.get("verbrauch") or {}
    if v.get("art") != "intervall" or zp is None or zp > jetzt + timedelta(minutes=5):
        return "nichts", None
    if a.get("sensor_wechsel") == iso(zp):
        return "nichts", None
    tz = jetzt.tzinfo
    letzter = zeitpunkt(a.get("letzter_wechsel"), tz)
    if letzter is None:
        return "merken", None
    b = wechsel_letzte(buchungen, a["id"], tz)
    w = wechsel_zeit(b, tz) if b is not None else None
    if b is None or w is None or abs((w - letzter).total_seconds()) >= 90:  # „zuletzt gewechselt“ von Hand gesetzt
        return ("buchen" if zp > letzter + WECHSEL_TIPP_VORHER else "nichts"), None
    if b.get("quelle") == "automatisch" and not b.get("wann"):  # nur laut Plan angenommen: nächstgelegener Wechsel
        halb = timedelta(days=float(v.get("tage") or 1) / 2)
        if zp > w + halb:
            return "buchen", None
        return ("zeit", b) if zp >= w - halb else ("nichts", None)
    if b.get("wann_art") == "sensor":  # letzter Wechsel stammt schon vom Sensor: jede spätere Meldung ist ein neuer
        if zp > w + WECHSEL_GLEICH:
            return "buchen", None
        return ("zeit", b) if zp > w else ("nichts", None)
    if zp > w + WECHSEL_TIPP_VORHER:
        return "buchen", None
    if not wechsel_angetippt(b, tz):
        return "nichts", None
    vorher = zeitpunkt(b.get("vorher"), tz)  # vor dem Antippen, aber nach dem Wechsel davor: derselbe Wechsel
    return ("zeit", b) if vorher is None or zp > vorher + WECHSEL_GLEICH else ("nichts", None)


# ---------------------------------------------------------------- Einträge im Verlauf ändern (ab 1.41.0)

AENDERN_SPANNE = timedelta(days=7)  # so weit darf „genommen am“ von der geplanten Einnahme weg liegen


def eintrag_zeit(b: dict[str, Any], tz: Any) -> datetime | None:
    """Wann es wirklich war: eingenommen um, geändert bzw. angegeben, sonst der Zeitpunkt des Buchens."""
    return zeitpunkt(b.get("um") or b.get("wann") or b.get("z"), tz)


def gezaehlt(b: dict[str, Any]) -> bool:
    """„Gezählt“: Diese Buchung hat den Bestand festgelegt (nicht um eine Menge verändert)."""
    return b.get("art") == "korrektur" and not b.get("storniert") and (
        bool(b.get("gezaehlt")) or str(b.get("text") or "").startswith("Gezählt"))


def gezaehlt_danach(buchungen: list[dict[str, Any]], b: dict[str, Any]) -> dict[str, Any] | None:
    """Die erste Zählung, die nach dieser Buchung eingetragen wurde – sie legt den Bestand fest, egal was davor war."""
    gefunden = False
    for x in buchungen:
        if x is b:
            gefunden = True
        elif gefunden and x.get("artikel") == b.get("artikel") and gezaehlt(x):
            return x
    return None


def gezaehlt_seit(buchungen: list[dict[str, Any]], artikel_id: str, zp: datetime | None,
                  bis: datetime | None = None) -> dict[str, Any] | None:
    """Die letzte Zählung nach diesem Zeitpunkt (und vor `bis`): Was davor verbraucht wurde, steckt schon darin."""
    if zp is None:
        return None
    for x in reversed(buchungen):
        if x.get("artikel") == artikel_id and gezaehlt(x) and (w := eintrag_zeit(x, zp.tzinfo)) is not None and \
                w.replace(second=0, microsecond=0) > zp and (bis is None or w < bis):  # minutengenau wie die Eingabe
            return x
    return None


def menge_aendern(a: dict[str, Any], buchungen: list[dict[str, Any]], b: dict[str, Any], neu: float) -> bool:
    """Menge einer Buchung (mit Vorzeichen) berichtigen. Der Bestand folgt um den Unterschied, ebenso der „Bestand
    danach“ der späteren Buchungen – bis zur nächsten Zählung: Ein gezählter Bestand bleibt, wie er gezählt wurde.
    True = der jetzige Bestand hat sich geändert."""
    delta = round(float(neu) - float(b.get("menge") or 0), 3)
    b.setdefault("menge_vorher", b.get("menge"))
    b["menge"] = round(float(neu), 3)
    if b.get("ohne") or not gefuehrt(a) or not delta:
        return False
    gefunden = False
    for x in buchungen:
        if x is b:
            gefunden = True
        elif not gefunden or x.get("artikel") != a["id"]:
            continue
        elif gezaehlt(x):
            x["menge"] = round(float(x.get("menge") or 0) - delta, 3)
            return False
        x["bestand"] = round(float(x.get("bestand") or 0) + delta, 3)
    a["bestand"] = round(float(a.get("bestand") or 0) + delta, 3)
    return True


def eintrag_zeit_pruefen(am: datetime | None, jetzt: datetime) -> str:
    if am is None:
        return "Bitte Tag und Uhrzeit eintragen."
    if am > jetzt + timedelta(minutes=1):
        return "Tag und Uhrzeit dürfen nicht in der Zukunft liegen."
    if jetzt - am > timedelta(days=EINNAHMEN_TAGE):
        return "Das liegt zu weit zurück."
    return ""


def eintrag_zeit_aendern(b: dict[str, Any], am: datetime, jetzt: datetime) -> None:
    """Tag und Uhrzeit einer Buchung (außer Wechsel: `wechsel_zeit_aendern`) – der Bestand bleibt. `z` bleibt der
    Zeitpunkt des Buchens, `wann_vorher` die ursprüngliche Angabe."""
    b.setdefault("wann_vorher", b.get("um") or b.get("wann") or b.get("z") or "")
    if b.get("um"):  # „Eingenommen“ mit Uhrzeit: steht bei den Einnahmen
        b["um"] = iso(am)
        if str(b.get("text") or "").startswith("Eingenommen "):
            b["text"] = eingenommen_text(am, b.get("grund"))
    else:
        b["wann"], b["wann_art"] = iso(am), "hand"
    b["geaendert"] = iso(jetzt)


def eingenommen_text(um: datetime, grund: Any) -> str:
    return f"Eingenommen {um:%d.%m. %H:%M}" + (f" – {grund}" if grund else "")


TEXT_FEST = {"verbraucht": "Verbraucht", "zugang": "Zugang", "scan": "Zugang", "anfang": "Anfangsbestand",
             "korrektur": "Korrektur"}


def notiz_lesen(b: dict[str, Any]) -> str:
    """Notiz eines Eintrags. Bei „Verbraucht“ und „Zugang“ ist es der eigene Text der Buchung, sonst ein eigenes Feld."""
    if b.get("notiz"):
        return b["notiz"]
    if b.get("art") in ("verbraucht", "zugang", "scan") and not b.get("um"):
        text = str(b.get("text") or "")
        return "" if text in ("Verbraucht", "Zugang") or text.startswith("Zugang: ") else text
    return ""


def notiz_setzen(b: dict[str, Any], wert: Any) -> None:
    text = txt(wert, 120)
    if b.get("art") in ("verbraucht", "zugang", "scan") and not b.get("um"):
        b.pop("notiz", None)
        if text or notiz_lesen(b):  # ein Text wie „Zugang: 2 Packungen“ bleibt, solange nichts eingetragen wird
            b["text"] = text or TEXT_FEST[b["art"]]
    elif text:
        b["notiz"] = text
    else:
        b.pop("notiz", None)


# ---------------------------------------------------------------- Sensor (z. B. Insulin)

def sensor_merken(a: dict[str, Any], wert: Any, jetzt: datetime) -> bool:
    """Tagesmenge (Modus „tag“): höchsten Wert des Tages merken. True, wenn sich etwas geändert hat."""
    v = a.get("verbrauch") or {}
    if v.get("art") != "sensor" or v.get("modus") != "tag" or a.get("pausiert") or not gefuehrt(a):
        return False
    x = zahl(wert, minimum=0, maximum=100000)
    if x is None:
        return False
    tage = a.setdefault("sensor_tage", {})
    heute = jetzt.date().isoformat()
    if x > float(tage.get(heute) or 0):
        tage[heute] = x
        return True
    return False


def sensor_abschliessen(a: dict[str, Any], wert: Any, jetzt: datetime) -> list[tuple[str, float]]:
    """Abgelaufene Tage abbuchen → [(Tag, Menge)]. „tag“: höchster Wert je Tag; „schnitt“: Wert pro Tag."""
    v = a.get("verbrauch") or {}
    if v.get("art") != "sensor" or a.get("pausiert") or not gefuehrt(a):
        return []
    faktor = 1 + float(v.get("zuschlag") or 0) / 100
    heute = jetzt.date()
    bis = datum(a.get("sensor_bis")) or heute
    aus: list[tuple[str, float]] = []
    tage = a.setdefault("sensor_tage", {})
    if v.get("modus") == "schnitt":
        x = zahl(wert, minimum=0, maximum=100000)
        tag = bis + timedelta(days=1)
        while tag < heute and x is not None and len(aus) < NACHHOLEN_TAGE:
            aus.append((tag.isoformat(), round(x * faktor, 3)))
            tag += timedelta(days=1)
    else:
        for t in sorted(tage):
            d = datum(t)
            if d is not None and bis < d < heute:
                aus.append((t, round(float(tage[t]) * faktor, 3)))
    if heute - timedelta(days=1) > bis:
        a["sensor_bis"] = (heute - timedelta(days=1)).isoformat()
    for t in [t for t in tage if (datum(t) or heute) < heute - timedelta(days=14)]:
        tage.pop(t, None)
    return aus


def taeglich_faellig(a: dict[str, Any], jetzt: datetime) -> list[str]:
    """Fest pro Tag: abgebucht wird zu Beginn jedes Tages (für diesen Tag)."""
    v = a.get("verbrauch") or {}
    if v.get("art") != "taeglich" or a.get("pausiert") or not gefuehrt(a):
        return []
    heute = jetzt.date()
    bis = datum(a.get("taeglich_bis")) or heute
    bis = max(bis, heute - timedelta(days=NACHHOLEN_TAGE))
    aus = []
    tag = bis + timedelta(days=1)
    while tag <= heute:
        aus.append(tag.isoformat())
        tag += timedelta(days=1)
    return aus


# ---------------------------------------------------------------- Reichweite

def verlauf_pro_tag(buchungen: list[dict[str, Any]], artikel_id: str, jetzt: datetime,
                    tage: int = 90) -> float | None:
    """Verbrauch pro Tag aus den Buchungen (nach Bedarf): braucht mindestens zwei Verbräuche über 14 Tage."""
    grenze = jetzt - timedelta(days=tage)
    werte = []
    for b in buchungen:
        if b.get("artikel") != artikel_id or b.get("storniert") or float(b.get("menge") or 0) >= 0:
            continue
        if b.get("art") not in ("verbraucht", "einnahme", "taeglich", "sensor", "wechsel"):
            continue
        zp = zeitpunkt(b.get("um") or b.get("wann") or b.get("z"), jetzt.tzinfo)
        if zp is not None and zp >= grenze:
            werte.append((zp, -float(b["menge"])))
    if len(werte) < 2:
        return None
    erste = min(z for z, _m in werte)
    spanne = max(14.0, (jetzt - erste).total_seconds() / 86400)
    if (jetzt - erste).days < 14:
        return None
    return round(sum(m for _z, m in werte) / spanne, 4)


def tagesverbrauch(a: dict[str, Any], *, jetzt: datetime, sensorwert: Any = None,
                   buchungen: list[dict[str, Any]] | None = None) -> tuple[float | None, str]:
    """Verbrauch pro Tag und woher er kommt: plan, fest, intervall, sensor, verlauf."""
    v = a.get("verbrauch") or {}
    art = v.get("art")
    if art == "plan":
        summe = sum(float(s["menge"]) * (len(s["tage"]) or 7) / 7 for s in v.get("plan") or [])
        return (round(summe, 4) or None), "plan"
    if art == "taeglich":
        return float(v["menge"]), "fest"
    if art == "intervall":
        return round(float(v["menge"]) / float(v["tage"]), 4), "intervall"
    if art == "sensor":
        faktor = 1 + float(v.get("zuschlag") or 0) / 100
        if v.get("modus") == "schnitt":
            x = zahl(sensorwert, minimum=0)
            if x:
                return round(x * faktor, 3), "sensor"
        else:
            heute = jetzt.date()
            werte = [float(w) for t, w in (a.get("sensor_tage") or {}).items()
                     if (d := datum(t)) is not None and heute - timedelta(days=8) <= d < heute and float(w) > 0]
            if werte:
                return round(sum(werte) / len(werte) * faktor, 3), "sensor"
    rate = verlauf_pro_tag(buchungen or [], a.get("id", ""), jetzt)
    return (rate, "verlauf") if rate else (None, "")


def _plan_leer_am(a: dict[str, Any], bestand: float, jetzt: datetime,
                  daten: dict[str, Any] | None = None) -> date | None:
    """Erster Tag, dessen Einnahmen der Vorrat nicht mehr ganz deckt; None = reicht bis zum Planende."""
    v = a["verbrauch"]
    heute = jetzt.date()
    ab, ende = datum(a.get("ab")), datum(a.get("bis"))
    rest = bestand
    verschoben = {s["soll"]: zp for zp, s in plan_termine(a, jetzt - timedelta(days=1), jetzt + timedelta(days=2), daten)
                  if s.get("soll")} if daten else {}
    for i in range(MAX_VORAUS_TAGE + 1):
        tag = heute + timedelta(days=i)
        if ende is not None and tag > ende:
            return None
        if ab is not None and tag < ab:
            continue
        bedarf = 0.0
        for s in v["plan"]:
            if s["tage"] and tag.weekday() not in s["tage"]:
                continue
            h, mi = (int(x) for x in s["zeit"].split(":"))
            wann = verschoben.get(f"{tag:%Y-%m-%d}|{s['zeit']}")  # Urlaubszeiten: heute zählt, was noch kommt
            if i == 0 and (wann <= jetzt if wann else
                           time(h, mi) <= jetzt.time().replace(second=0, microsecond=0)):
                continue
            bedarf += float(s["menge"])
        if bedarf <= 0:
            continue
        if rest + 1e-9 < bedarf:
            return tag
        rest -= bedarf
    return heute + timedelta(days=MAX_VORAUS_TAGE + 1)


def reichweite(a: dict[str, Any], *, jetzt: datetime, bestand: float | None = None, sensorwert: Any = None,
               ende: datetime | None = None, buchungen: list[dict[str, Any]] | None = None,
               vorlauf: int = STANDARD_VORLAUF, knapp: int = STANDARD_KNAPP,
               daten: dict[str, Any] | None = None) -> dict[str, Any]:
    """Wie lange reicht der Vorrat, ab wann nachbestellen, Stand (ok, nachbestellen, knapp, leer, unbekannt,
    pausiert, beendet) und ein kurzer Text."""
    heute = jetzt.date()
    b = float(a.get("bestand") or 0) if bestand is None else float(bestand)
    v = a.get("verbrauch") or {}
    art = v.get("art")
    vorlauf = int(a["vorlauf"]) if a.get("vorlauf") is not None else int(vorlauf)
    aus: dict[str, Any] = {"bestand": round(b, 3), "tage": None, "reicht_bis": "", "nachbestellen_ab": "",
                           "pro_tag": None, "quelle": "", "naechster_wechsel": ""}
    if a.get("pausiert"):
        return aus | {"stand": "pausiert", "text": "pausiert"}
    ende_plan = datum(a.get("bis"))
    if art == "plan" and ende_plan is not None and ende_plan < heute:
        return aus | {"stand": "beendet", "text": f"Plan endete {datum_text(ende_plan, heute)}"}
    if not gefuehrt(a):  # keine Zahlen, keine Reichweite, kein „nachbestellen“ – nur der nächste Wechsel bleibt
        if art == "intervall":
            aus["naechster_wechsel"] = iso(naechster_wechsel(a, jetzt, ende) or jetzt)
        return aus | {"bestand": None, "stand": "ohne", "text": STAND_TEXT["ohne"]}
    pro_tag, quelle = tagesverbrauch(a, jetzt=jetzt, sensorwert=sensorwert, buchungen=buchungen)
    geber = ((daten or {}).get("artikel") or {}).get(v.get("artikel")) if art == "folge" else None
    if geber is not None and (geber.get("verbrauch") or {}).get("art") != "intervall":
        geber = None
    abstand = wechsel_abstand(geber, buchungen or [], jetzt.tzinfo) if geber is not None else 0.0
    if geber is not None:
        je = float(a.get("teil") or 0)
        fuellungen = folge_anzahl(a, je) if je and v.get("rest_weg") else 0
        pro_tag, quelle = round((je / fuellungen if fuellungen else float(v["menge"])) / abstand, 4), "folge"
    aus.update(pro_tag=pro_tag, quelle=quelle)
    reicht_bis: date | None = None
    bis_planende = False
    if art == "plan" and pro_tag:
        leer_am = _plan_leer_am(a, b, jetzt, daten)
        if leer_am is None:
            bis_planende = True
        else:
            reicht_bis = leer_am - timedelta(days=1)
    elif art == "intervall":
        naechster = naechster_wechsel(a, jetzt, ende) or jetzt
        aus["naechster_wechsel"] = iso(naechster)
        stueck = math.floor(max(b, 0) / float(v["menge"]) + 1e-9)
        reicht_bis = (naechster + timedelta(days=float(v["tage"]) * stueck)).date()
    elif geber is not None:
        letzter = zeitpunkt(geber.get("letzter_wechsel"), jetzt.tzinfo) or jetzt
        naechster = max(letzter + timedelta(days=abstand), jetzt)
        aus["wechsel_uebrig"] = folge_anzahl(a, b)
        reicht_bis = (naechster + timedelta(days=abstand * aus["wechsel_uebrig"])).date()
    elif art == "sensor" and pro_tag:
        heute_schon = 0.0
        if v.get("modus") == "tag":
            heute_schon = float((a.get("sensor_tage") or {}).get(heute.isoformat()) or 0) * \
                (1 + float(v.get("zuschlag") or 0) / 100)
        rest = b - max(heute_schon, pro_tag)
        reicht_bis = heute + timedelta(days=math.floor(rest / pro_tag + 1e-9)) if rest >= 0 else \
            heute - timedelta(days=1)
    elif pro_tag:
        reicht_bis = heute + timedelta(days=math.floor(max(b, 0) / pro_tag + 1e-9))
    mindest = a.get("mindestbestand")
    unter_mindest = mindest is not None and b <= float(mindest)
    if bis_planende:
        text = f"reicht bis zum Planende ({datum_text(ende_plan, heute)})" if ende_plan else "reicht"
        stand = "nachbestellen" if unter_mindest else "ok"
        return aus | {"stand": stand, "text": text}
    if b <= 0:
        text = "leer"
        if reicht_bis is not None:
            aus.update(tage=max((reicht_bis - heute).days, -1), reicht_bis=reicht_bis.isoformat())
            if art == "intervall" and reicht_bis >= heute:
                text = f"kein Vorrat – nächster Wechsel {datum_text(reicht_bis, heute)}"
        return aus | {"stand": "leer", "text": text}
    if reicht_bis is None:
        stand = "nachbestellen" if unter_mindest else "unbekannt"
        text = f"unter dem Mindestbestand ({zahl_text(mindest)})" if unter_mindest else \
            "Verbrauch noch unbekannt"
        return aus | {"stand": stand, "text": text}
    tage = (reicht_bis - heute).days
    ab = reicht_bis - timedelta(days=vorlauf)
    aus.update(tage=tage, reicht_bis=reicht_bis.isoformat(), nachbestellen_ab=ab.isoformat())
    if tage < 0:
        text = "reicht heute nicht mehr"
    elif tage == 0:
        text = "reicht nur noch heute"
    elif tage == 1:
        text = "reicht bis morgen"
    else:
        text = f"reicht bis {datum_text(reicht_bis, heute)} ({tage} Tage)"
    if tage <= knapp:
        stand = "knapp"
    elif heute >= ab or unter_mindest:
        stand = "nachbestellen"
    else:
        stand = "ok"
    return aus | {"stand": stand, "text": text}


# ---------------------------------------------------------------- Meldungen zum Nachbestellen

def nachbestell_meldungen(liste: list[dict[str, Any]], gemeldet: dict[str, Any]) -> tuple[list[dict[str, Any]],
                                                                                         list[str]]:
    """Neu zu meldende Artikel (Stufe nachbestellen < knapp < leer; „nachbestellen“ nicht, wenn bestellt) und
    Schlüssel, die wieder frei werden (Vorrat wieder ausreichend). liste: Anzeigen mit id, stand, bestellt."""
    neu, frei = [], []
    for a in liste:
        stufe = STAND_STUFE.get(a.get("stand"), 0)
        for name, s in STAND_STUFE.items():
            key = f"nb:{a['id']}:{name}"
            if s > stufe and key in gemeldet:
                frei.append(key)
        if not stufe:
            continue
        key = f"nb:{a['id']}:{a['stand']}"
        if key in gemeldet or (a["stand"] == "nachbestellen" and a.get("bestellt")):
            continue
        neu.append(a)
    return neu, frei


def in_ruhezeit(jetzt: datetime, von: int, bis: int) -> bool:
    h = jetzt.hour
    if von == bis:
        return False
    return (von <= h or h < bis) if von > bis else (von <= h < bis)


# ---------------------------------------------------------------- Rezept → Bestand

_EINHEIT_WORT = {
    "st": "Stück", "stk": "Stück", "stck": "Stück", "stueck": "Stück", "stuck": "Stück", "tbl": "Tabletten",
    "tabl": "Tabletten", "tabletten": "Tabletten", "tablette": "Tabletten", "filmtabletten": "Tabletten",
    "ftbl": "Tabletten", "ftab": "Tabletten", "retardtabletten": "Tabletten", "brausetabletten": "Tabletten",
    "kps": "Kapseln", "kap": "Kapseln", "kapseln": "Kapseln", "hartkapseln": "Kapseln", "weichkapseln": "Kapseln",
    "drg": "Dragees", "dragees": "Dragees", "ml": "ml", "ie": "IE", "i.e.": "IE", "einheiten": "IE",
    "sensoren": "Sensoren", "sensor": "Sensoren", "streifen": "Streifen", "teststreifen": "Streifen",
    "sets": "Sets", "set": "Sets", "infusionssets": "Sets", "nadeln": "Nadeln", "pennadeln": "Nadeln",
    "kanuelen": "Nadeln", "lanzetten": "Lanzetten", "pens": "Pens", "pen": "Pens", "fertigpens": "Pens",
    "amp": "Ampullen", "ampullen": "Ampullen", "patronen": "Ampullen", "beutel": "Beutel", "pflaster": "Pflaster",
    "reservoirs": "Stück", "reservoire": "Stück", "hub": "Hübe", "huebe": "Hübe", "hube": "Hübe",
    "zaepfchen": "Zäpfchen", "suppositorien": "Zäpfchen",
}
_PACKUNG_WORT = {"op", "packung", "packungen", "pck", "pkg", "schachtel", "schachteln", "originalpackung"}
_ZAHL = r"(\d+(?:[.,]\d+)?)"
_MENGE = r"(?<![a-zäöüß0-9.,])" + _ZAHL  # nicht „G7“, „B12“
_WORT = r"([a-zäöüß.]+)"


def _einheit_wort(wort: str) -> str:
    w = _ascii(wort).strip(".")
    if w in ("i.e", "i.e."):
        return "IE"
    return _EINHEIT_WORT.get(w, "")


def menge_lesen(text: Any) -> dict[str, Any]:
    """Menge aus einem Rezept („3 x 100 St“, „N3“, „5x3 ml“, „2 OP à 50 Stück“, „50 Teststreifen“) →
    {packungen, je, einheit, norm} (fehlende Teile None)."""
    t = " " + str(text or "").lower().replace("×", "x").replace("à", " x ").replace("á", " x ") + " "
    aus: dict[str, Any] = {"packungen": None, "je": None, "einheit": None, "norm": None}
    if m := re.search(r"\bn\s?([123])\b", t):
        aus["norm"] = f"N{m.group(1)}"
    if m := re.search(_MENGE + r"\s*" + _WORT + r"?\s*x\s*" + _ZAHL + r"\s*" + _WORT + r"?", t):
        p, w1, je, w2 = m.groups()
        aus["packungen"] = zahl(p)
        aus["je"] = zahl(je)
        aus["einheit"] = _einheit_wort(w2 or "") or _einheit_wort(w1 or "") or None
        return aus
    for m in re.finditer(_MENGE + r"\s*" + _WORT, t):
        wert, wort = m.groups()
        w = _ascii(wort).strip(".")
        if w in _PACKUNG_WORT:
            aus["packungen"] = zahl(wert)
            continue
        e = _einheit_wort(wort)
        if e and aus["je"] is None:
            aus["je"] = zahl(wert)
            aus["einheit"] = e
    return aus


def menge_umrechnen(gelesen: dict[str, Any], a: dict[str, Any]) -> float | None:
    """Gelesene Rezeptmenge in die Einheit des Artikels umrechnen (Stück, ml, IE mit Konzentration)."""
    packungen = float(gelesen.get("packungen") or 1)
    je, e = gelesen.get("je"), gelesen.get("einheit")
    ziel = a.get("einheit") or ""
    if je and e in MESS and ziel not in MESS and gelesen.get("packungen"):
        return round(packungen, 3)  # „5 x 3 ml“ für einen Artikel in Pens: 5 Stück
    if je:
        menge = packungen * float(je)
        if e == ziel or (e and e not in MESS and ziel not in MESS):
            return round(menge, 3)
        if e == "ml" and ziel == "IE":
            return round(menge * float(a.get("konzentration") or 100), 3)
        if e == "IE" and ziel == "ml":
            return round(menge / float(a.get("konzentration") or 100), 3)
        if e is None and ziel not in MESS:
            return round(menge, 3)
    if a.get("packung"):
        return round(packungen * float(a["packung"]), 3)
    return None


_FUELL = {
    "mg", "ml", "st", "stk", "stueck", "tabl", "tabletten", "filmtabletten", "ftbl", "tbl", "kapseln", "kps",
    "hartkapseln", "weichkapseln", "retardtabletten", "retard", "brausetabletten", "packung", "x", "zu", "je",
    "mit", "und", "fuer", "loesung", "injektionsloesung", "fertigpen", "durchstechflasche", "patrone", "patronen",
    "ampullen", "dosis", "tropfen", "spray", "salbe", "creme", "beutel", "dragees", "einheiten", "pharma",
    "magensaftresistente", "ueberzogene", "teilbar", "teilbare", "originalpackung", "rezept", "kassenrezept",
    "privatrezept",
}


def _woerter(text: Any) -> set[str]:
    return {w for w in re.split(r"[^a-z0-9]+", _ascii(text)) if len(w) >= 4 and not w.isdigit() and w not in _FUELL}


def _staerken(text: Any) -> set[str]:
    t = _ascii(text).replace(",", ".")
    aus = set()
    for wert, einheit in re.findall(r"(\d+(?:\.\d+)?)\s*(mg|mcg|ug|g|ie|i\.e\.|%|mmol|mikrogramm)(?![a-z])", t):
        e = {"mcg": "ug", "mikrogramm": "ug", "i.e.": "ie"}.get(einheit, einheit)
        aus.add(f"{float(wert):g}{e}")
    return aus


def person_finden(fuer: Any, personen: dict[str, str]) -> str:
    """Person zu „für …“ auf dem Rezept: der Vorname muss passen (in einer Familie ist der Nachname oft gleich);
    weitere gleiche Wörter entscheiden zwischen gleichen Vornamen. Nur eindeutige Treffer."""
    woerter = {w for w in re.split(r"[^a-z]+", _ascii(fuer)) if len(w) >= 2}
    if not woerter:
        return ""
    wertung = []
    for pid, name in personen.items():
        teile = [w for w in re.split(r"[^a-z]+", _ascii(name)) if len(w) >= 2]
        if teile and teile[0] in woerter:
            wertung.append((1 + len(woerter & set(teile[1:])), pid))
    wertung.sort(reverse=True)
    if not wertung or (len(wertung) > 1 and wertung[1][0] == wertung[0][0]):
        return ""
    return wertung[0][1]


def artikel_wertung(rezept: dict[str, Any], a: dict[str, Any]) -> int:
    """Wie gut passt ein Artikel zu einem Rezept (0 = gar nicht)."""
    pzn = pzn_sauber(rezept.get("pzn"))
    if pzn and pzn in (a.get("pzn") or []):
        return 20
    r_text = rezept.get("medikament") or ""
    a_text = " ".join(str(a.get(k) or "") for k in ("name", "wirkstoff"))
    gemeinsam = _woerter(r_text) & _woerter(a_text)
    if not gemeinsam:
        return 0
    rs, as_ = _staerken(r_text), _staerken(a_text + " " + str(a.get("staerke") or ""))
    if rs and as_ and not rs & as_:
        return 0
    return 3 * len(gemeinsam) + (2 if rs & as_ else 0)


def rezept_zuordnen(rezept: dict[str, Any], artikel: list[dict[str, Any]],
                    personen: dict[str, str]) -> dict[str, Any]:
    """Passenden Artikel und Menge zu einem eingelösten Rezept finden.
    → {artikel: id|"", menge: float|None, sicher: bool, vorschlaege: [ids], person: id|"", gelesen}"""
    person = person_finden(rezept.get("fuer"), personen)
    gelesen = menge_lesen(rezept.get("menge"))
    aus_name = menge_lesen(rezept.get("medikament"))
    if gelesen["je"] is None and aus_name["je"] is not None:
        gelesen.update(je=aus_name["je"], einheit=aus_name["einheit"],
                       packungen=gelesen["packungen"] or aus_name["packungen"])
    gelesen["norm"] = gelesen["norm"] or aus_name["norm"]
    kandidaten = [a for a in artikel if not (person and a.get("person") != person)]
    wertung = sorted(((artikel_wertung(rezept, a), a) for a in kandidaten), key=lambda x: -x[0])
    wertung = [(w, a) for w, a in wertung if w > 0]
    aus: dict[str, Any] = {"artikel": "", "menge": None, "sicher": False, "person": person, "gelesen": gelesen,
                           "vorschlaege": [a["id"] for _w, a in wertung[:5]]}
    if not wertung:
        return aus
    beste, a = wertung[0]
    eindeutig = len(wertung) == 1 or wertung[1][0] < beste
    aus["artikel"] = a["id"]
    aus["menge"] = menge_umrechnen(gelesen, a)
    aus["sicher"] = bool(eindeutig and beste >= 3 and aus["menge"])
    return aus


# ---------------------------------------------------------------- Code auf der Packung

GS, RS, EOT = "\x1d", "\x1e", "\x04"
_GS1_FEST = {"00": 18, "01": 14, "02": 14, "11": 6, "12": 6, "13": 6, "15": 6, "16": 6, "17": 6, "20": 2}
_GS1_VAR3 = ("240", "241", "710", "711", "712", "713", "714", "715")
_GS1_VAR2 = ("10", "21", "22", "30", "37", "90", "91", "92", "93", "94", "95", "96", "97", "98", "99")


def _yymmdd(t: str) -> str:
    if not re.fullmatch(r"\d{6}", t or ""):
        return ""
    jahr, monat, tag = 2000 + int(t[:2]), int(t[2:4]), int(t[4:6])
    if not 1 <= monat <= 12:
        return ""
    if tag == 0:
        tag = calendar.monthrange(jahr, monat)[1]
    try:
        return date(jahr, monat, tag).isoformat()
    except ValueError:
        return ""


def _pzn_aus_gtin(gtin: str) -> str:
    g = gtin[-13:] if len(gtin) == 14 and gtin.startswith("0") else gtin
    if len(g) == 13 and g.startswith("4150"):
        return pzn_sauber(g[4:12])
    return ""


def code_lesen(text: Any) -> dict[str, Any]:
    """Data-Matrix-Code einer Arzneimittelpackung (securPharm: IFA-Format „[)>␞06…“ oder GS1) bzw. PZN-Strichcode
    → {pzn, verfall, charge, seriennummer, gtin, format}."""
    t = str(text or "")
    aus = {"pzn": "", "verfall": "", "charge": "", "seriennummer": "", "gtin": "", "format": ""}
    if t[:3] in ("]d2", "]C1", "]Q3", "]e0"):
        t = t[3:]
    if "[)>" in t:
        rumpf = t.split("[)>", 1)[1].lstrip(RS)
        if rumpf.startswith("06"):
            rumpf = rumpf[2:]
        rumpf = rumpf.split(RS)[0].replace(EOT, "")
        for feld in (f.strip() for f in rumpf.split(GS)):
            if feld.startswith("9N"):
                ppn = feld[2:]
                if ppn.startswith("11") and len(ppn) >= 10:
                    aus["pzn"] = pzn_sauber(ppn[2:10])
            elif feld.startswith("1T"):
                aus["charge"] = feld[2:22]
            elif feld.startswith("8P"):
                aus["gtin"] = feld[2:16]
                aus["pzn"] = aus["pzn"] or _pzn_aus_gtin(aus["gtin"])
            elif re.fullmatch(r"D\d{6}", feld):
                aus["verfall"] = _yymmdd(feld[1:])
            elif feld.startswith("S") and len(feld) > 1:
                aus["seriennummer"] = feld[1:21]
        aus["format"] = "ifa"
        return aus
    roh = t.lstrip(GS)
    if re.match(r"(01\d{14}|17\d{6}|10|21|710)", roh):
        i = 0
        while i < len(roh):
            if roh[i] == GS:
                i += 1
                continue
            ai = roh[i:i + 2]
            if ai in _GS1_FEST:
                wert = roh[i + 2:i + 2 + _GS1_FEST[ai]]
                i += 2 + _GS1_FEST[ai]
            else:
                ai = roh[i:i + 3] if roh[i:i + 3] in _GS1_VAR3 else ai
                if ai not in _GS1_VAR2 and ai not in _GS1_VAR3:
                    break
                ende = roh.find(GS, i + len(ai))
                wert = roh[i + len(ai):ende if ende >= 0 else len(roh)]
                i = ende + 1 if ende >= 0 else len(roh)
            if ai == "01":
                aus["gtin"] = wert
                aus["pzn"] = aus["pzn"] or _pzn_aus_gtin(wert)
            elif ai == "17":
                aus["verfall"] = _yymmdd(wert)
            elif ai == "10":
                aus["charge"] = wert[:20]
            elif ai == "21":
                aus["seriennummer"] = wert[:20]
            elif ai == "710":
                aus["pzn"] = pzn_sauber(wert) or aus["pzn"]
        aus["format"] = "gs1"
        return aus
    if ean := ean_sauber(t) if re.fullmatch(r"[\d\s]{12,18}", t.strip()) else "":  # Strichcode EAN-13 (ab 1.8.0)
        aus.update(gtin=ean, pzn=_pzn_aus_gtin(ean), format="ean")
        return aus
    if m := re.search(r"(?:pzn\s*[-:]?\s*|-)?(\d{7,8})\b", t, re.I):
        aus["pzn"] = pzn_sauber(m.group(1))
        aus["format"] = "pzn" if aus["pzn"] else ""
    return aus


def scan_zuordnen(code: dict[str, Any], artikel: list[dict[str, Any]]) -> list[str]:
    """Artikel mit dieser PZN oder EAN (für jede Person einer)."""
    pzn, ean = code.get("pzn"), ean_sauber(code.get("gtin"))
    return [a["id"] for a in artikel if (pzn and pzn in (a.get("pzn") or [])) or (ean and ean in (a.get("ean") or []))]


# ---------------------------------------------------------------- Packungsfotos aus dem peBs Assistenten (ab 1.4.0)

PACKUNG_FENSTER_MIN = 60  # Fotos derselben Packung: so weit dürfen sie beim Hochladen auseinander liegen
PACKUNG_DOPPELT_TAGE = 14  # so lange weist ein Vorschlag auf einen schon gebuchten Zugang hin
PACKUNGEN_MAX = 200
_TAGESZEIT = {"morgens": "08:00", "frueh": "08:00", "mittags": "12:00", "nachmittags": "16:00", "abends": "20:00",
              "nachts": "22:00"}


def _ziffern(wert: Any, laenge: int) -> str:
    return re.sub(r"[^0-9A-Za-z./-]", "", str(wert or ""))[:laenge]


def packung_pruefen(roh: Any) -> tuple[dict[str, Any] | None, str]:
    """Angaben zu einer fotografierten Packung (Feld „packung“ der Auswertung im peBs Assistenten) bereinigen."""
    if not isinstance(roh, dict):
        return None, "packung fehlt."
    name = txt(roh.get("name"), 80)
    pzn = pzn_sauber(roh.get("pzn"))
    if not name:
        return None, "Zur Packung fehlt der Name."
    art = str(roh.get("art") or "").strip().lower()
    art = art if art in ARTEN else "medikament" if pzn else "zubehoer"
    einheit = txt(roh.get("einheit"), 20)
    einheit = next((e for e in EINHEITEN if _ascii(e) == _ascii(einheit)), "") or _einheit_wort(einheit) or \
        ARTEN[art]["einheit"]
    return {
        "name": name, "art": art, "einheit": einheit,
        "packung": zahl(roh.get("packung"), minimum=0, maximum=100000) or None,
        "packungen": max(1, int(zahl(roh.get("packungen"), minimum=1, maximum=50) or 1)),
        "pzn": pzn, "gtin": _ziffern(roh.get("gtin"), 14), "ref": _ziffern(roh.get("ref"), 30),
        "charge": txt(roh.get("charge"), 20), "seriennummer": txt(roh.get("seriennummer"), 20),
        "code": c if re.fullmatch(r"\d{4}", c := txt(roh.get("code"), 12)) else "",
        "hergestellt": datum_iso(roh.get("hergestellt")),
        "verfall": datum_iso(roh.get("verfall")), "wirkstoff": txt(roh.get("wirkstoff"), 80),
        "staerke": txt(roh.get("staerke"), 40), "zweck": txt(roh.get("zweck"), 200), "fuer": txt(roh.get("fuer"), 60),
        "hinweis": txt(roh.get("hinweis"), 300), "unsicher": str(roh.get("sicherheit") or "").lower() != "hoch",
    }, ""


def _masse(text: Any) -> set[str]:
    """Längen und Füllmengen im Namen („6 mm/80 cm“) – ein anderes Maß ist ein anderer Artikel."""
    return {f"{float(w.replace(',', '.')):g}{e}" for w, e in
            re.findall(r"(\d+(?:[.,]\d+)?)\s*(mm|cm|ml)(?![a-z])", _ascii(text))}


def _codes(p: dict[str, Any]) -> set[str]:
    return {f"{k}:{p[k]}" for k in ("gtin", "ref") if p.get(k)}


def _name_passt(a: str, b: str) -> bool:
    """Gleiches Mittel laut Namen: Stärke und Maße widersprechen sich nicht, alle Wörter des kürzeren stehen im anderen."""
    for lesen in (_staerken, _masse):
        x, y = lesen(a), lesen(b)
        if x and y and not (x <= y or y <= x):
            return False
    wa, wb = _woerter(a), _woerter(b)
    if not wa or not wb:
        return bool(_ascii(a).strip()) and _ascii(a).strip() == _ascii(b).strip()
    kurz, lang = (wa, wb) if len(wa) <= len(wb) else (wb, wa)
    return kurz <= lang and (len(kurz) > 1 or len(lang) == 1 or bool(_staerken(a) & _staerken(b)))


def _voller_name(p: dict[str, Any]) -> str:
    return f"{p.get('name') or ''} {p.get('staerke') or ''}"


def packung_artikel(p: dict[str, Any], artikel: list[dict[str, Any]], person: str = "") -> list[str]:
    """Artikel, die sicher zu dieser Packung passen (PZN, gemerkte GTIN/REF, sonst Name mit gleicher Kategorie) –
    die der Person zuerst."""
    codes = _codes(p)
    genau = [a for a in artikel if (p.get("pzn") and p["pzn"] in (a.get("pzn") or [])) or
             codes & set(a.get("codes") or []) or (p.get("gtin") and ean_sauber(p["gtin"]) in (a.get("ean") or []))]
    treffer = genau or [a for a in artikel if a.get("art") == p.get("art") and
                        _name_passt(_voller_name(p), _voller_name(a))]
    return [a["id"] for a in sorted(treffer, key=lambda a: (a.get("person") or "") != person)]


def gleiche_packung(p: dict[str, Any], q: dict[str, Any]) -> bool:
    """Zeigen zwei Fotos dieselbe Packung (Vorderseite, Etikett, Strichcode)? Widerspricht sich eine Angabe: nein."""
    for k in ("pzn", "gtin", "charge", "seriennummer", "verfall"):
        if p.get(k) and q.get(k) and p[k] != q[k]:
            return False
    if (p.get("pzn") and p["pzn"] == q.get("pzn")) or (p.get("gtin") and p["gtin"] == q.get("gtin")):
        return True
    return p.get("art") == q.get("art") and _name_passt(_voller_name(p), _voller_name(q))


def packung_ergaenzen(alt: dict[str, Any], neu: dict[str, Any]) -> None:
    """Weiteres Foto derselben Packung: fehlende Angaben ergänzen; nicht zusammenzählen."""
    for k, v in neu.items():
        if k == "packungen":
            alt[k] = max(int(alt.get(k) or 1), int(v or 1))
        elif k == "unsicher":
            alt[k] = bool(alt.get(k)) and bool(v)
        elif v and not alt.get(k):
            alt[k] = v


def packung_menge(p: dict[str, Any], a: dict[str, Any] | None = None) -> float | None:
    """Menge zum Buchen: Packungen × Inhalt, in der Einheit des Artikels."""
    if a is not None:
        return menge_umrechnen({"packungen": p.get("packungen") or 1, "je": p.get("packung"),
                                "einheit": p.get("einheit")}, a)
    return round(float(p.get("packungen") or 1) * float(p["packung"]), 3) if p.get("packung") else None


def einnahme_zeiten(text: Any) -> tuple[list[dict[str, Any]], str]:
    """„08:00, 20:00“ oder „morgens und abends“ → Einnahmeplan mit je 1 Stück. → (Plan, Fehler)"""
    plan: list[dict[str, Any]] = []
    for teil in re.split(r"[,;+]|\bund\b", str(text or "")):
        t = teil.strip()
        if not t:
            continue
        uhr = _TAGESZEIT.get(_ascii(t).strip()) or zeit_lesen(t.lower().replace("uhr", "").strip())
        if not uhr:
            return [], f"Einnahme: „{txt(t, 30)}“ verstehe ich nicht – bitte Uhrzeiten wie 08:00, 20:00."
        if not any(x["zeit"] == uhr for x in plan):
            plan.append({"zeit": uhr, "menge": 1})
    return plan, ""


# ---------------------------------------------------------------- Antwort von Claude

_ANTWORT = {
    "name": ("name", "praeparat", "handelsname", "produkt", "arzneimittel", "medikament"),
    "packung": ("packungsgroesse", "packung", "inhalt", "packungsinhalt", "menge"),
    "wirkstoff": ("wirkstoff", "wirkstoffe"),
    "staerke": ("staerke", "wirkstaerke", "dosisstaerke"),
    "zweck": ("anwendungsgebiet", "anwendungsgebiete", "anwendung", "zweck", "indikation", "wofuer"),
    "pzn": ("pzn",),
    "ean": ("ean", "gtin", "barcode"),
    "art": ("kategorie",),
}
NACHSCHLAGEN_TEXT = (
    "Bitte schlag zu diesem Artikel nach (Packungsbeilage, Hersteller- oder Apothekenseiten): Packungsgröße mit "
    "Einheit, Wirkstoff, Stärke und Anwendungsgebiet. Antworte zuerst genau mit diesen Zeilen:\n"
    "Name: …\nPackungsgröße: <Zahl> <Einheit, z. B. Tabletten, Stück, ml, IE>\nWirkstoff: …\nStärke: …\n"
    "Anwendungsgebiet: … (ein Satz)\nPZN: … (falls bekannt)\n"
    "Darunter kurz, woher die Angaben stammen. Nichts erfinden – was du nicht sicher findest, weglassen."
)


# ab 1.4.0: neuer Artikel nur mit PZN – die Antwort trägt die Integration selbst ein
PZN_TEXT = (
    "Schlag die Packung mit dieser PZN im Internet nach (Online-Apotheken, Hersteller, Packungsbeilage) – such nach "
    "„PZN <Nummer>“ und nimm nur Seiten, die genau diese PZN nennen. Antworte zuerst genau mit diesen Zeilen:\n"
    "PZN: <Nummer von der Seite>\nName: <Handelsname mit Stärke, ohne Packungsgröße, höchstens 80 Zeichen>\n"
    "Kategorie: <Medikament | Insulin | Teststreifen | CGM-Sensor | Infusionsset | Reservoir | Pen-Nadeln | Lanzetten | "
    "Pflaster | Sonstiges>\nPackungsgröße: <Zahl> <Einheit, z. B. Tabletten, Kapseln, Stück, ml>\nWirkstoff: …\n"
    "Stärke: …\nAnwendungsgebiet: … (ein Satz)\n"
    "Darunter kurz, woher die Angaben stammen. Nichts erfinden: Was du nicht sicher findest, weglassen; findest du die PZN "
    "nicht, lass die Zeile Name weg und sag das. Die Angaben werden automatisch eingetragen."
)


EAN_VERLESEN = (
    " (von Hand abgelesen, die Prüfziffer passt nicht – wohl eine Ziffer verlesen, z. B. 0/8, 1/7, 3/8, 5/6: such auch "
    "nach den Nummern, die in genau einer Ziffer abweichen und deren Prüfziffer stimmt, und nenn unter EAN die richtige; "
    "nur, wenn das Produkt eindeutig ist)"
)

# ab 1.8.0: dasselbe mit EAN – vor allem Nahrungsergänzung ohne PZN
EAN_TEXT = (
    "Schlag das Produkt mit dieser EAN (GTIN) im Internet nach (Hersteller, Online-Shops, Apotheken, EAN-Datenbanken) – "
    "such nach der Nummer. Nimm nur ein Produkt, das eindeutig zu genau dieser EAN gehört. Antworte zuerst genau mit "
    "diesen Zeilen:\nEAN: <Nummer, wie du sie gefunden hast>\nName: <Hersteller und Produkt mit Stärke je Stück, ohne "
    "Packungsgröße, höchstens 80 Zeichen>\nKategorie: <Medikament (auch Nahrungsergänzung) | Insulin | Teststreifen | "
    "CGM-Sensor | Infusionsset | Reservoir | Pen-Nadeln | Lanzetten | Pflaster | Sonstiges>\nPackungsgröße: <Zahl> "
    "<Einheit, z. B. Tabletten, Kapseln, Stück, ml>\nWirkstoff: …\nStärke: … (je Stück)\nAnwendungsgebiet: … (ein Satz, "
    "sachlich; bei Nahrungsergänzung „Nahrungsergänzung: …“)\n"
    "Darunter kurz, woher die Angaben stammen. Nichts erfinden: Was du nicht sicher findest, weglassen; findest du die EAN "
    "nicht, lass die Zeile Name weg und sag das. Die Angaben werden automatisch eingetragen."
)


def kategorie_lesen(text: Any) -> str:
    """„Kategorie: CGM-Sensor“ → „cgm“ (leer, wenn unbekannt)."""
    t = re.sub(r"[^a-z]", "", _ascii(text))
    if not t:
        return ""
    for k, v in ARTEN.items():
        namen = [k, *re.split(r"[/]", _ascii(v["text"]))]
        if any((n := re.sub(r"[^a-z]", "", x)) and (t == n or (len(n) > 4 and t.startswith(n))) for x in namen):
            return k
    return ""


def antwort_werte(text: Any) -> dict[str, Any]:
    """Zeilen „Packungsgröße: 100 Tabletten“, „Wirkstoff: …“ usw. aus Claudes Antwort lesen."""
    aus: dict[str, Any] = {}
    for zeile in str(text or "").splitlines():
        z = zeile.strip().lstrip("-*•· ").replace("**", "").replace("__", "").strip()
        m = re.match(r"([A-Za-zÄÖÜäöüß /-]{2,30}?)\s*:\s*(.+)$", z)
        if not m:
            continue
        schluessel = re.sub(r"[^a-z]", "", _ascii(m.group(1)))
        wert = m.group(2).strip().strip("*").strip()
        if not wert or wert in ("…", "...", "-", "–", "unbekannt", "nicht bekannt"):
            continue
        for feld, namen in _ANTWORT.items():
            if schluessel in namen and feld not in aus:
                aus[feld] = wert[:200]
    if "packung" in aus:
        gelesen = menge_lesen(aus.pop("packung"))
        if gelesen["je"]:
            aus["packung"] = round(float(gelesen["packungen"] or 1) * float(gelesen["je"]), 3)
            if gelesen["einheit"]:
                aus["einheit"] = gelesen["einheit"]
    if "pzn" in aus:
        p = pzn_liste(aus["pzn"])
        if p:
            aus["pzn"] = p
        else:
            aus.pop("pzn")
    if "ean" in aus:
        eans = ean_liste(aus.pop("ean"))
        if eans:
            aus["ean"] = eans
    if "zweck" in aus:
        aus["zweck"] = aus["zweck"][:200]
    if art := kategorie_lesen(aus.pop("art", "")):
        aus["art"] = art
    return aus


# ---------------------------------------------------------------- Heute

def heute_liste(artikel: list[dict[str, Any]], einnahmen: dict[str, Any], jetzt: datetime,
                regeln: Any = None, daten: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Einnahmen von heute (geplant, erledigt) und von gestern, die noch nicht bestätigt sind.
    regeln(a, zp) → regel(): dann mit verschobener Zeit (zp) und Hinweis, solange die Einnahme nicht beantwortet ist."""
    tz = jetzt.tzinfo
    heute, gestern = jetzt.date(), jetzt.date() - timedelta(days=1)
    aus = []
    for a in artikel:
        if not plan_aktiv(a):
            continue
        seit = zeitpunkt(a.get("plan_seit"), tz)
        for tag in (gestern, heute):
            for zp, s in tag_termine(a, tag, tz, daten):
                key = einnahme_schluessel(a["id"], zp)
                e = einnahmen.get(key) or {}
                if not e and seit is not None and zp <= seit:
                    continue  # vor Beginn des Plans
                r = regeln(a, zp) if regeln and tag == heute and regel_aktiv(a) else None
                wann = zeitpunkt(e.get("zp"), tz) or (r["ab"] if r and r["art"] == "verschoben" else zp)
                status = e.get("status") or ("geplant" if wann > jetzt else
                                             "nicht" if r and r["art"] == "auslassen" else "offen")
                beantwortet = status == "genommen" or bool(e) and status == "nicht" and not e.get("empfohlen")
                hinweis = None if beantwortet else regel_hinweis(r, jetzt, faellig=status in ("auto", "offen"))
                if tag == gestern and status not in ("auto", "offen"):
                    continue
                aus.append({"key": key, "artikel": a["id"], "zeit": zp.strftime("%H:%M"), "datum": tag.isoformat(),
                            "zp": iso(wann), "menge": float(e.get("menge") or s["menge"]), "status": status,
                            "hinweis": hinweis, "sonst": soll_zeit(s["soll"]) if s.get("soll") else "",
                            "person": a.get("person") or "", "gruppe": gruppe_schluessel(zp, a.get("person") or ""),
                            "erinnern": e.get("erinnern") or "", "um": e.get("um") or "",
                            "um_art": e.get("um_art") or "", "grund": e.get("grund") or a.get("grund") or ""})
    aus.sort(key=lambda x: (x["zp"], x["person"]))
    return aus


def wechsel_liste(artikel: list[dict[str, Any]], jetzt: datetime,
                  enden: dict[str, datetime | None] | None = None) -> list[dict[str, Any]]:
    """Wechsel (alle n Tage), die heute fällig oder überfällig sind."""
    aus = []
    morgen = datetime.combine(jetzt.date() + timedelta(days=1), time(0, 0), tzinfo=jetzt.tzinfo)
    for a in artikel:
        v = a.get("verbrauch") or {}
        if v.get("art") != "intervall" or a.get("pausiert"):
            continue
        zp = naechster_wechsel(a, jetzt, (enden or {}).get(a["id"]))
        if zp is not None and zp < morgen:
            aus.append({"artikel": a["id"], "zp": iso(zp), "ueberfaellig": zp < jetzt - timedelta(hours=12),
                        "person": a.get("person") or ""})
    return aus


# ---------------------------------------------------------------- Protokoll der Einnahmen

def protokoll(daten: dict[str, Any], *, tz: Any) -> list[dict[str, Any]]:
    """Alle gespeicherten Einnahmen (laut Plan und nach Bedarf), neueste zuerst."""
    aus = []
    for key, e in daten["einnahmen"].items():
        k = schluessel_lesen(key)
        a = daten["artikel"].get(k[0]) if k else None
        if not k or a is None:
            continue
        status = e.get("status") or "auto"
        um = (e.get("um") or "") if status == "genommen" else ""
        tag = k[1]
        if um and e.get("um_art") == "zeit":  # ab 1.41.0: an einem anderen Tag genommen → steht an diesem Tag
            zp, geplant = zeitpunkt(um, tz), zeitpunkt(f"{k[1]}T{k[2]}:00", tz)
            if zp is not None and geplant is not None and abs(zp - geplant) > timedelta(hours=12):
                tag = (zp.astimezone(tz) if tz is not None else zp).date().isoformat()
        aus.append({"key": key, "artikel": a["id"], "datum": tag, "plan": k[2], "status": status,
                    "plan_tag": k[1] if k[1] != tag else "", "um": um, "um_art": e.get("um_art") or "",
                    "menge": e.get("menge"), "grund": e.get("grund") or "", "notiz": e.get("notiz") or "",
                    "zp": e.get("zp") or "", "gebucht": "", "ohne": bool(e.get("ohne")),
                    "z": e.get("um") or e.get("zp") or ""})
    for b in daten["buchungen"]:
        a = daten["artikel"].get(b.get("artikel"))
        if a is None or b.get("storniert") or b.get("art") != "verbraucht" or not b.get("um"):
            continue
        aus.append({"key": b["id"], "artikel": a["id"], "datum": b["um"][:10], "plan": "", "status": "genommen",
                    "um": b["um"], "um_art": "zeit", "menge": abs(float(b["menge"])), "grund": b.get("grund") or "",
                    "notiz": notiz_lesen(b), "gebucht": b.get("z") or "", "ohne": bool(b.get("ohne")), "z": b["um"]})
    for x in aus:
        a = daten["artikel"][x["artikel"]]
        x.update(name=a.get("name") or "", person=a.get("person") or "", einheit=a.get("einheit") or "",
                 typ="einnahme")
    return protokoll_sortiert(aus, tz)


def protokoll_sortiert(eintraege: list[dict[str, Any]], tz: Any) -> list[dict[str, Any]]:
    """Neueste zuerst: nach Tag, darin nach Zeitpunkt."""
    null = datetime(1970, 1, 1, tzinfo=tz)
    return sorted(eintraege, key=lambda x: (x["datum"], zeitpunkt(x["z"], tz) or null), reverse=True)


def verbrauch_protokoll(daten: dict[str, Any], *, tz: Any) -> list[dict[str, Any]]:
    """Verbrauch von Hilfsmitteln und Verbrauchsartikeln für den Verlauf (ab 1.23.0): Wechsel (Infusionsset,
    Reservoir, Sensor), Tagesmengen (Teststreifen), Verbrauch aus einem Sensor (Insulin je Tag) und „Verbraucht“ von
    Hand. „Eingenommen“ mit Uhrzeit (`um`) steht schon in `protokoll`. `wie` = Art der Buchung, `uhr` = ob die
    Uhrzeit etwas aussagt (Wechsel, von Hand) – Tagesmengen und Sensor-Verbrauch gelten für den ganzen Tag."""
    aus = []
    for b in daten["buchungen"]:
        a = daten["artikel"].get(b.get("artikel"))
        if a is None or b.get("storniert") or b.get("art") not in VERBRAUCH_ARTEN or b.get("um"):
            continue
        if float(b.get("menge") or 0) >= 0:
            continue
        wie = b["art"]
        z = b.get("wann") or b.get("z") or ""
        zp = zeitpunkt(z, tz)
        if zp is None:
            continue
        tag = b.get("tag") or ""
        if not tag and wie == "sensor":  # gebucht wird nach Tagesende – gemeint ist der Tag davor
            tag = (zp.date() - timedelta(days=1)).isoformat()
        aus.append({"key": b["id"], "artikel": a["id"], "datum": tag or zp.date().isoformat(), "plan": "",
                    "status": "verbrauch", "typ": "verbrauch", "wie": wie, "uhr": wie in ("wechsel", "verbraucht", "folge"),
                    "um": iso(zp), "um_art": "", "menge": abs(float(b["menge"])), "grund": "",
                    "text": b.get("text") or "", "auto": b.get("quelle") == "automatisch" and not b.get("wann"),
                    "aenderbar": True, "zeit_aus": b.get("wann_art") or "", "notiz": notiz_lesen(b),
                    "gebucht": b.get("z") or "", "zu": b.get("zu") or "", "vor_zaehlung": bool(b.get("vor_zaehlung")),
                    "ohne": bool(b.get("ohne")), "z": z if not tag else f"{tag}T23:59:59",
                    "name": a.get("name") or "", "person": a.get("person") or "", "einheit": a.get("einheit") or ""})
    return protokoll_sortiert(aus, tz)


def zugang_zuletzt(buchungen: list[dict[str, Any]]) -> dict[str, str]:
    """Je Artikel: wann zuletzt Bestand dazukam (Zugang, Rezept, Packung) – für die Sortierung im Bestand."""
    aus: dict[str, str] = {}
    for b in buchungen:
        if b.get("storniert") or b.get("art") not in ZUGANG_ARTEN or float(b.get("menge") or 0) <= 0:
            continue
        if (b.get("z") or "") > aus.get(b.get("artikel") or "", ""):
            aus[b["artikel"]] = b["z"]
    return aus


def anlaesse(eintraege: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Zeiträume mit Grund: welcher Artikel wurde von wann bis wann wogegen genommen (neueste zuerst)."""
    offen: dict[tuple[str, str], dict[str, Any]] = {}
    aus = []
    for x in sorted(eintraege, key=lambda y: y["datum"]):
        if not x["grund"] or x["status"] == "nicht":
            continue
        k = (x["artikel"], x["grund"])
        z = offen.get(k)
        if z is None or (date.fromisoformat(x["datum"]) - date.fromisoformat(z["bis"])).days > ANLASS_PAUSE_TAGE:
            z = offen[k] = {f: x[f] for f in ("artikel", "name", "person", "grund")} | {"von": x["datum"], "anzahl": 0}
            aus.append(z)
        z["bis"] = x["datum"]
        z["anzahl"] += 1
    return sorted(aus, key=lambda z: (z["bis"], z["von"]), reverse=True)


# ---------------------------------------------------------------- Aufräumen

def aufraeumen(daten: dict[str, Any], jetzt: datetime) -> None:
    tz = jetzt.tzinfo
    grenze = (jetzt - timedelta(days=EINNAHMEN_TAGE)).date().isoformat()
    for key in [k for k in daten["einnahmen"] if (schluessel_lesen(k) or ("", "0000", ""))[1] < grenze]:
        daten["einnahmen"].pop(key, None)
    alt = jetzt - timedelta(days=BUCHUNGEN_TAGE)
    # Einnahmen nach Bedarf (mit Uhrzeit) bleiben so lange wie die laut Plan
    # ab 1.23.0 ebenso der Verbrauch (Wechsel, Tagesmenge, Sensor): er steht im Verlauf neben den Einnahmen
    def bleibt_lang(b: dict[str, Any]) -> bool:
        return bool(b.get("um")) or (b.get("art") in VERBRAUCH_ARTEN and not b.get("storniert"))

    lang = [b for b in daten["buchungen"] if bleibt_lang(b) and (b.get("um") or b.get("z") or "")[:10] >= grenze]
    kurz = [b for b in daten["buchungen"] if not bleibt_lang(b) and (zeitpunkt(b.get("z"), tz) or jetzt) >= alt][
        -BUCHUNGEN_MAX:]
    behalten = {id(b) for b in lang + kurz}
    daten["buchungen"] = [b for b in daten["buchungen"] if id(b) in behalten]
    urlaub = daten.get("urlaub") or {}
    alt_urlaub = (jetzt - timedelta(days=URLAUB_BEHALTEN_TAGE)).date().isoformat()
    for k in [k for k, u in urlaub.items() if u["bis"] < alt_urlaub]:
        urlaub.pop(k, None)
    alt = jetzt - timedelta(days=200)
    for k in [k for k, v in daten["gemeldet"].items() if (zeitpunkt(v, tz) or jetzt) < alt]:
        daten["gemeldet"].pop(k, None)
    if len(daten["serien"]) > SERIEN_MAX:
        for k in sorted(daten["serien"], key=lambda s: daten["serien"][s].get("z") or "")[:-500]:
            daten["serien"].pop(k, None)
    if len(daten["pruefen"]) > PRUEFEN_MAX:
        for k in sorted(daten["pruefen"], key=lambda p: daten["pruefen"][p].get("z") or "")[:-PRUEFEN_MAX]:
            daten["pruefen"].pop(k, None)
    alt = jetzt - timedelta(days=BUCHUNGEN_TAGE)
    for k in [k for k, v in daten["rezepte"].items() if (zeitpunkt(v.get("z"), tz) or jetzt) < alt]:
        daten["rezepte"].pop(k, None)
    packungen = daten.get("packungen") or {}
    for k in [k for k, v in packungen.items() if (zeitpunkt(v.get("z"), tz) or jetzt) < alt]:
        packungen.pop(k, None)
    for k in sorted(packungen, key=lambda x: (packungen[x].get("status") == "offen", packungen[x].get("z") or ""))[
            :max(0, len(packungen) - PACKUNGEN_MAX)]:
        packungen.pop(k, None)


# ---------------------------------------------------------------- Dexcom: „Was war in der Sendung?“ (ab 1.30.0)

DEXCOM_ART = (("quartal", "Quartalslieferung"), ("ersatz", "Ersatz"), ("shop", "Webshop"), ("sonstige", "Sonstige"))
DEXCOM_MODELLE = ("G6", "G7", "G7 15 Tage", "ONE+")
DEXCOM_FRAGE_TAGE = 60  # ältere Sendungen ändern am heutigen Bestand nichts – nach ihnen wird nicht mehr gefragt


def beleg_felder(p: dict[str, Any]) -> dict[str, Any]:
    """Ab 1.37.0: ``dokument`` (peBs Assistent) und ``paperless_id`` aus einem Dienstaufruf – nur, was stimmt."""
    aus: dict[str, Any] = {}
    if txt(p.get("dokument"), 40):
        aus["dokument"] = txt(p.get("dokument"), 40)
    if str(p.get("paperless_id") or "").isdigit() and int(p["paperless_id"]) > 0:
        aus["paperless_id"] = int(p["paperless_id"])
    return aus


def rezept_belege(pr: dict[str, Any], passend: list[tuple[str, dict[str, Any]]]) -> dict[str, Any]:
    """Ab 1.37.0 (Regel des Nutzers vom 2.1.2027: Jede Frage bringt alles zum Beantworten mit): was auf dem Rezept steht,
    das Dokument dazu und die Artikel, die in Frage kommen, mit ihrem Bestand."""
    zeilen = [(n, str(pr.get(k) or "").strip()) for n, k in
              (("Medikament", "medikament"), ("Menge", "menge"), ("Für", "fuer"), ("PZN", "pzn"), ("Dosierung", "dosierung"))]
    zeilen += [(f"Passt vielleicht: {name}", f"Bestand {menge_text(a.get('bestand') or 0, a.get('einheit'))}")
               for name, a in passend[:5]]
    return {**beleg_felder(pr), "tabelle_titel": "Vom Rezept",
            "tabelle": [{"name": n, "wert": w} for n, w in zeilen if w]}


DHL_STATUS = {"zugestellt": "zugestellt", "heute": "kommt heute", "gleich": "kommt gleich", "unterwegs": "unterwegs"}
DHL_LINK = "https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode="


def _tag_zeit(wert: Any) -> str:
    s = str(wert or "")
    if len(s) < 10 or s[4] != "-":
        return ""
    return f"{s[8:10]}.{s[5:7]}.{s[0:4]}" + (f", {s[11:16]} Uhr" if len(s) >= 16 and s[11:16] != "00:00" else "")


def sendung_belege(x: dict[str, Any], alle: Any) -> dict[str, Any]:
    """Ab 1.37.0: was zu einer unklaren Sendung bekannt ist – Mails von DHL, Sendungsverfolgung und zum Vergleich die
    letzten Lieferungen, von denen der Inhalt bekannt ist."""
    zeilen = [("Versendet", _tag_zeit(x.get("versendet"))), ("Zugestellt", _tag_zeit(x.get("zugestellt_am"))),
              ("Sendungsnummer", str(x.get("sendungsnr") or ""))]
    for m in (x.get("dhl") or [])[-4:]:
        zeilen.append((f"Mail von DHL am {_tag_zeit(m.get('datum'))}", DHL_STATUS.get(m.get("status"), str(m.get("status") or ""))))
    art = dict(DEXCOM_ART)
    frueher = sorted((y for y in alle or [] if y.get("art") in art and not y.get("aus") and y.get("id") != x.get("id")),
                     key=lambda y: str(y.get("zugestellt_am") or y.get("versendet") or ""), reverse=True)[:4]
    for y in frueher:
        wann = _tag_zeit(y.get("zugestellt_am") or y.get("versendet"))[:10]
        zeilen.append((f"Zum Vergleich{f': {wann}' if wann else ''}",
                       art[y["art"]] + (f", {y['anzahl']} Stück" if y.get("anzahl") is not None else "")))
    aus: dict[str, Any] = {"tabelle_titel": "Was über die Sendung bekannt ist",
                           "tabelle": [{"name": n, "wert": w} for n, w in zeilen if w]}
    if x.get("sendungsnr"):
        aus["quellen"] = [{"titel": "Sendung bei DHL verfolgen", "url": DHL_LINK + quote(str(x["sendungsnr"]), safe="")}]
    return aus


def dexcom_lieferung_eintraege(lieferungen: Any, einstellungen: dict[str, Any] | None,
                               heute: str = "") -> list[dict[str, Any]]:
    """Unklare Sendungen (Art „unbekannt“, nicht von Hand eingetragen, nicht ausgeblendet) als Einträge für „Zu
    entscheiden“ im peBs Assistenten – neueste zuerst."""
    e = einstellungen or {}
    aus = []
    for x in lieferungen or []:
        if x.get("art") != "unbekannt" or x.get("manuell") or x.get("aus"):
            continue
        tag = str(x.get("zugestellt_am") or x.get("versendet") or "")[:10]
        if heute and tag:  # ab 1.30.1: nur Sendungen der letzten DEXCOM_FRAGE_TAGE Tage
            try:
                if (date.fromisoformat(heute[:10]) - date.fromisoformat(tag)).days > DEXCOM_FRAGE_TAGE:
                    continue
            except ValueError:
                pass
        t = tag.split("-")
        datum = f"{t[2]}.{t[1]}.{t[0]}" if len(t) == 3 else ""
        aus.append({
            "id": str(x["id"]), "datum": tag,
            "titel": f"DHL-Sendung von Dexcom{f' vom {datum}' if datum else ''} – was war darin?",
            "unter": " · ".join(t for t in ("zugestellt" if x.get("zugestellt_am") else "unterwegs",
                                           f"Sendung {x['sendungsnr']}" if x.get("sendungsnr") else "") if t),
            "hinweis": "Zu dieser Sendung gab es keine Versand- oder Reklamationsmail von Dexcom. Trag ein, was darin "
                       "war, damit der Sensorbestand stimmt.",
            **sendung_belege(x, lieferungen),
            "aktionen": [{"key": "eintragen", "name": "Inhalt eintragen …", "icon": "mdi:package-variant-closed-check",
                          "haupt": True, "formular": True},
                         {"key": "ausblenden", "name": "Zählt nicht", "icon": "mdi:eye-off-outline"}],
            "felder": [
                {"key": "art", "name": "Art", "typ": "auswahl", "pflicht": True, "wert": "quartal",
                 "optionen": [{"wert": k, "name": n} for k, n in DEXCOM_ART]},
                {"key": "anzahl", "name": "Anzahl Sensoren", "typ": "zahl", "pflicht": True, "min": 0, "max": 50,
                 "schritt": 1, "wert": e.get("quartal_anzahl") if e.get("quartal_anzahl") is not None else 9},
                {"key": "modell", "name": "Modell", "typ": "auswahl", "pflicht": True,
                 "wert": e.get("modell_lieferung") or "G7",
                 "optionen": [{"wert": m, "name": m} for m in DEXCOM_MODELLE]},
            ]})
    return sorted(aus, key=lambda x: x["datum"], reverse=True)


def dexcom_lieferung_auftrag(p: dict[str, Any]) -> tuple[dict[str, Any], str]:
    """Antwort aus „Zu entscheiden“ → Auftrag für den Dexcom-Dienst ``lieferung`` – (auftrag, fehler)."""
    lid = str(p.get("id") or "").strip()
    aktion = str(p.get("aktion") or "").strip().lower()
    if not lid:
        return {}, "Die Sendung fehlt."
    if aktion == "ausblenden":
        return {"id": lid, "aktion": "ausblenden"}, ""
    if aktion != "eintragen":
        return {}, "Unbekannte Aktion (eintragen, ausblenden)."
    w = p.get("werte") if isinstance(p.get("werte"), dict) else {}
    art = str(w.get("art") or "")
    if art not in dict(DEXCOM_ART):
        return {}, "Bitte die Art wählen."
    try:
        anzahl = int(float(w.get("anzahl")))
    except (TypeError, ValueError):
        return {}, "Bitte die Anzahl angeben."
    if not 0 <= anzahl <= 50:
        return {}, "Anzahl bitte 0 bis 50."
    modell = str(w.get("modell") or "")
    if modell not in DEXCOM_MODELLE:
        return {}, "Bitte das Modell wählen."
    return {"id": lid, "aktion": "speichern", "art": art, "anzahl": anzahl, "modell": modell}, ""

