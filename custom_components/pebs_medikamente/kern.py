"""peBs Medikamente – Ablauf in Home Assistant: Speicher, Takt (Einnahmen, Tagesmengen, Wechsel, Sensor,
Nachbestellen), Push mit Knöpfen, Dienste und die Daten für die Karte."""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
import logging
import re
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import async_call_later, async_track_time_interval
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from . import logik as L
from .const import (
    AKTION_EREIGNIS,
    AKTION_PRAEFIX,
    ASSISTENT_DOMAIN,
    ASSISTENT_FRAGE,
    ASSISTENT_REZEPTE,
    BUCHUNGEN_KARTE,
    DOMAIN,
    ERSTER_TAKT_S,
    HERKUNFT,
    NAME,
    NACHBESTELLEN_ALLE_MIN,
    OPT_SEITENLEISTE,
    PANEL_PFAD,
    PUSH_GRUPPE,
    PUSH_KANAL,
    PUSH_KANAL_ALARM,
    PUSH_KANAL_VORRAT,
    PUSH_SPAETESTENS_MIN,
    REGEL_FENSTER_TAGE,
    SIGNAL_NEU,
    SPEICHER_SCHLUESSEL,
    SPEICHER_VERSION,
    SPEICHER_VERZOEGERUNG_S,
    STANDARD_EINSTELLUNGEN,
    TAKT_S,
    VERSION,
    WECHSEL_PUSH_STUNDEN,
)
from .dexcom import packung as DP

_LOGGER = logging.getLogger(__name__)
ABGEBUCHT = {"auto": True, "genommen": True, "nicht": False}
STATUS_TEXT = {"genommen": "genommen", "nicht": "nicht genommen", "auto": "fällig"}
OHNE_FEHLER = ("{name} ist nicht bestandsgeführt – nichts gebucht. Zum Buchen unter „Bearbeiten“ den Haken "
               "„Nicht bestandsgeführt“ wieder herausnehmen.")


def _leer() -> dict[str, Any]:
    return {"artikel": {}, "buchungen": [], "einnahmen": {}, "pruefen": {}, "rezepte": {}, "gemeldet": {},
            "serien": {}, "stand": {}, "packungen": {}, "gruende": {}, "wdh": {}, "urlaub": {},
            "einstellungen": dict(STANDARD_EINSTELLUNGEN)}


DEXCOM_LIEFERUNG = "dexcom_lieferung"  # Gruppe in „Zu entscheiden“ (ab 1.30.0)
REZEPTE = "rezepte"  # Gruppe in „Zu entscheiden“ (ab 1.31.0): eingelöste Rezepte, die nicht sicher zuzuordnen waren


class Medikamente:
    """Alles, was die Integration tut – je Eintrag einmal."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        self.hass = hass
        self.entry = entry
        self.daten: dict[str, Any] = _leer()
        self._store = Store(hass, SPEICHER_VERSION, SPEICHER_SCHLUESSEL)
        self._abmelden: list[Any] = []
        self._takt_laeuft = False
        self._letzte_pruefung: datetime | None = None
        self._zaehler: dict[str, Any] | None = None
        self._hinweise_stand: list[Any] = []
        self.dexcom: Any = None  # Dexcom-Teil (dexcom/teil.py), setzt __init__.async_setup_entry

    # ------------------------------------------------------------ Start, Stopp, Speichern

    @property
    def einst(self) -> dict[str, Any]:
        return self.daten["einstellungen"]

    async def async_laden(self) -> None:
        gespeichert = await self._store.async_load()
        daten = _leer()
        if isinstance(gespeichert, dict):
            for k, v in gespeichert.items():
                if k in daten and isinstance(v, type(daten[k])):
                    daten[k] = v
        daten["einstellungen"] = {**STANDARD_EINSTELLUNGEN, **daten["einstellungen"]}
        self.daten = daten

    async def async_start(self) -> None:
        self._abmelden.append(async_track_time_interval(self.hass, self._takt, timedelta(seconds=TAKT_S)))
        self._abmelden.append(self.hass.bus.async_listen(AKTION_EREIGNIS, self._aktion))
        self._abmelden.append(async_call_later(self.hass, ERSTER_TAKT_S, self._takt))

    async def async_stop(self) -> None:
        for abmelden in self._abmelden:
            abmelden()
        self._abmelden.clear()
        await self._store.async_save(self.daten)

    def _speichern(self) -> None:
        self._store.async_delay_save(lambda: self.daten, SPEICHER_VERZOEGERUNG_S)
        self._melden()

    def _melden(self) -> None:
        """Karte und Sensoren neu zeichnen lassen."""
        self._zaehler = None
        async_dispatcher_send(self.hass, SIGNAL_NEU)

    # ------------------------------------------------------------ Hilfen

    def _personen(self) -> dict[str, str]:
        aus = {}
        for st in self.hass.states.async_all("person"):
            aus[st.entity_id] = str(st.attributes.get("friendly_name") or st.entity_id.split(".", 1)[1])
        return aus

    def _person_name(self, person: str) -> str:
        if not person or person == "-":
            return ""
        st = self.hass.states.get(person)
        return str(st.attributes.get("friendly_name") or person.split(".", 1)[1]) if st else person.split(".", 1)[1]

    def _zustand_zahl(self, entity: str) -> float | None:
        st = self.hass.states.get(entity) if entity else None
        return L.zahl(st.state) if st is not None else None

    def _zustand_zeit(self, entity: str) -> datetime | None:
        st = self.hass.states.get(entity) if entity else None
        if st is None or st.state in ("unknown", "unavailable", ""):
            return None
        zp = L.zeitpunkt(st.state, dt_util.now().tzinfo)
        return zp.astimezone(dt_util.now().tzinfo) if zp else None

    def _bestand(self, a: dict[str, Any]) -> float | None:
        """Bestand – bei verknüpften Artikeln aus der anderen Integration (z. B. peBs Dexcom Sensorbestand)."""
        if a.get("bestand_entity") and L.gefuehrt(a):
            return self._zustand_zahl(a["bestand_entity"])
        return float(a.get("bestand") or 0)

    def _reichweite(self, a: dict[str, Any], jetzt: datetime) -> dict[str, Any]:
        v = a.get("verbrauch") or {}
        bestand = self._bestand(a)
        if bestand is None:
            return {"bestand": None, "tage": None, "reicht_bis": "", "nachbestellen_ab": "", "pro_tag": None,
                    "quelle": "", "naechster_wechsel": "", "stand": "unbekannt",
                    "text": f"{a.get('bestand_entity')} ist nicht verfügbar"}
        sensorwert = None
        if v.get("art") == "sensor":
            st = self.hass.states.get(v.get("entity") or "")
            sensorwert = st.state if st else None
        ende = self._zustand_zeit(v.get("ende_entity") or "") if v.get("art") == "intervall" else None
        return L.reichweite(a, jetzt=jetzt, bestand=bestand, sensorwert=sensorwert, ende=ende,
                            buchungen=self.daten["buchungen"], vorlauf=int(self.einst["vorlauf"]),
                            knapp=int(self.einst["knapp"]), daten=self.daten)

    def _buchen(self, a: dict[str, Any], menge: float, art: str, *, jetzt: datetime, text: str = "",
                quelle: str = "", **mehr: Any) -> dict[str, Any]:
        b = L.buchen(a, menge, art, jetzt=jetzt, text=text, quelle=quelle, **mehr)
        self.daten["buchungen"].append(b)
        return b

    def _link(self, ansicht: str = "") -> str:
        basis = str(self.einst.get("link") or "").strip()
        if not basis:
            basis = f"/{PANEL_PFAD}" if self.entry.options.get(OPT_SEITENLEISTE, True) else "/lovelace/0"
        return basis + (("&" if "?" in basis else "?") + f"pebs_med={ansicht}" if ansicht else "")

    def _aktive(self) -> list[dict[str, Any]]:
        return [a for a in self.daten["artikel"].values() if not a.get("pausiert")]

    # ------------------------------------------------------------ Takt

    async def _takt(self, _jetzt: Any = None) -> None:
        if self._takt_laeuft:
            return
        self._takt_laeuft = True
        try:
            jetzt = dt_util.now()
            pushes: list[dict[str, Any]] = []
            neu_geplant = self._regeln_pruefen(jetzt)
            geaendert = bool(neu_geplant)
            geaendert |= self._plan(jetzt, pushes)
            geaendert |= self._spaeter(jetzt, pushes)
            geaendert |= self._wiederholen(jetzt, pushes)
            geaendert |= self._taeglich(jetzt)
            geaendert |= self._wechsel_takt(jetzt, pushes)
            for artikel_id in self._wechsel_sensor(jetzt):
                geaendert = True
                await self._push_weg(f"pebsmed_w_{artikel_id}")
            geaendert |= self._sensor(jetzt)
            for x in list(self.daten["packungen"].values()):
                geaendert |= await self._packung_dexcom(x, jetzt)
            if self._letzte_pruefung is None or jetzt - self._letzte_pruefung >= timedelta(
                    minutes=NACHBESTELLEN_ALLE_MIN):
                self._letzte_pruefung = jetzt
                if not self._nachbestellen(jetzt, pushes) and not geaendert:
                    self._melden()  # verknüpfte Bestände und „reicht bis“ ohne Speichern auffrischen
                else:
                    geaendert = True
            stand = self.daten["stand"]
            if stand.get("aufgeraeumt") != jetzt.date().isoformat():
                stand["aufgeraeumt"] = jetzt.date().isoformat()
                L.aufraeumen(self.daten, jetzt)
                geaendert = True  # einmal am Tag: Anzeige (reicht bis …) neu
            hinweise = [(x["key"], x["art"], x["text"]) for x in self._hinweise(jetzt)]
            if geaendert:
                self._speichern()
            elif hinweise != self._hinweise_stand:  # z. B. „jetzt möglich“ oder „inzwischen zu spät“
                self._melden()
            self._hinweise_stand = hinweise
            await self._push_aufraeumen(neu_geplant)
            for p in pushes:
                await self._push(p)
        except Exception:  # noqa: BLE001 - der Takt muss weiterlaufen
            _LOGGER.exception("peBs Medikamente: Fehler im Takt")
        finally:
            self._takt_laeuft = False

    def _plan(self, jetzt: datetime, pushes: list[dict[str, Any]]) -> bool:
        d = self.daten
        bis_vorher = L.zeitpunkt(d["stand"].get("plan_bis"), jetzt.tzinfo)
        gruppen: dict[str, list[str]] = {}
        geaendert = False
        # Artikel mit Abstandsregel zuletzt: Sie rechnen mit den Einnahmen der anderen.
        for a in sorted(self._aktive(), key=L.regel_aktiv):
            if not L.plan_aktiv(a):
                continue
            seit = bis_vorher
            if seit is not None and L.regel_aktiv(a):  # verschobene sind später dran als geplant
                seit = min(seit, jetzt - timedelta(days=REGEL_FENSTER_TAGE))
            for key, zp, s in L.plan_faellig(a, d["einnahmen"], bis_vorher=seit, jetzt=jetzt, daten=d):
                menge = float(s["menge"])
                soll = {"soll": s["soll"]} if s.get("soll") else {}  # Urlaubszeiten: Uhrzeit laut Plan
                gruppe = L.gruppe_schluessel(zp, a.get("person") or "")
                r = self._regel(a, zp)
                if r and r["art"] == "auslassen":  # Empfehlung: nichts abbuchen, bis jemand „trotzdem genommen“ sagt
                    d["einnahmen"][key] = {"artikel": a["id"], "zp": L.iso(zp), "menge": menge, "status": "nicht",
                                           "empfohlen": True, "geaendert": L.iso(jetzt)} | soll
                    geaendert = True
                    if a.get("erinnern", True) and jetzt - zp <= timedelta(minutes=PUSH_SPAETESTENS_MIN):
                        gruppen.setdefault(gruppe, []).append(key)
                    continue
                if r and r["art"] == "verschoben":
                    if r["ab"] > jetzt:
                        continue
                    zp = r["ab"]
                e = {"artikel": a["id"], "zp": L.iso(zp), "menge": menge, "status": "auto",
                     "geaendert": L.iso(jetzt)} | soll
                if a.get("grund"):
                    e["grund"] = a["grund"]
                if not L.gefuehrt(a):
                    e["ohne"] = True  # nicht bestandsgeführt: nichts abgebucht – auch später nichts zurückbuchen
                elif not a.get("bestand_entity"):
                    b = self._buchen(a, -menge, "einnahme", jetzt=zp, quelle="plan", einnahme=key,
                                     text=f"Einnahme {zp:%d.%m. %H:%M}")
                    e["buchung"] = b["id"]
                d["einnahmen"][key] = e
                geaendert = True
                if a.get("erinnern", True) and jetzt - zp <= timedelta(minutes=PUSH_SPAETESTENS_MIN):
                    gruppen.setdefault(gruppe, []).append(key)
        d["stand"]["plan_bis"] = L.iso(jetzt)
        if self.einst.get("push_einnahme"):
            for gruppe in gruppen:
                if p := self._einnahme_push(gruppe, jetzt):
                    pushes.append(p)
                    self._wdh_beginnen(gruppe, jetzt)
        return geaendert

    # ---- Abstandsregeln (ab 1.10.0): Mindestabstand zur vorigen Einnahme, nicht zu nah am Schlafengehen

    def _regel(self, a: dict[str, Any], zp: datetime) -> dict[str, Any] | None:
        u = L.urlaub_am(self.daten, a.get("person") or "", L.einnahmetag(zp)) or {}
        return L.regel(a, zp, self.daten, str(u.get("schlafenszeit") or self.einst.get("schlafenszeit") or "23:00"))

    def _regeln_pruefen(self, jetzt: datetime) -> set[str]:
        """Hat sich die vorige Einnahme geändert (Uhrzeit nachgetragen, doch nicht genommen …)? Unbeantwortete Einnahmen
        von heute, die dadurch später oder doch dran sind, neu einplanen: Eintrag weg, der Takt legt ihn passend an.
        → betroffene Gruppen"""
        gruppen: set[str] = set()
        heute = jetzt.date().isoformat()
        for key, e in list(self.daten["einnahmen"].items()):
            k = L.schluessel_lesen(key)
            if not k or k[1] != heute:
                continue
            a = self.daten["artikel"].get(k[0])
            if a is None or not (e.get("empfohlen") or L.regel_aktiv(a)):
                continue
            h, mi = (int(x) for x in k[2].split(":"))
            zp = datetime.combine(jetzt.date(), time(h, mi), tzinfo=jetzt.tzinfo)
            seit = L.zeitpunkt(a.get("plan_seit"), jetzt.tzinfo)
            if not L.plan_aktiv(a) or (seit is not None and zp <= seit):
                continue
            r = self._regel(a, zp) or {"art": "", "ab": zp, "grenze": None}
            if e.get("status") == "nicht" and e.get("empfohlen"):
                neu = r["art"] != "auslassen"
            elif e.get("status") == "auto" and not e.get("quelle"):
                neu = (r["art"] == "verschoben" and r["ab"] > jetzt) or (r["art"] == "auslassen" and jetzt <= r["grenze"])
            else:
                continue
            if not neu:
                continue
            if e.get("status") == "auto" and not a.get("bestand_entity") and not e.get("ohne") and L.gefuehrt(a):
                self._buchen(a, float(e.get("menge") or 0), "nicht_genommen", jetzt=jetzt, quelle="plan", einnahme=key,
                             text=f"Einnahme {zp:%d.%m. %H:%M} neu eingeplant")
            self.daten["einnahmen"].pop(key, None)
            gruppen.add(L.gruppe_schluessel(zp, a.get("person") or ""))
        return gruppen

    def _heute(self, jetzt: datetime) -> list[dict[str, Any]]:
        return L.heute_liste(list(self.daten["artikel"].values()), self.daten["einnahmen"], jetzt, self._regel,
                             self.daten)

    def _hinweise(self, jetzt: datetime, heute: list[dict[str, Any]] | None = None) -> list[dict[str, Any]]:
        """Verschobene und nicht empfohlene Einnahmen von heute, solange sie nicht beantwortet sind."""
        if heute is None:
            if not any(L.regel_aktiv(a) for a in self._aktive()):
                return []
            heute = self._heute(jetzt)
        return [{**x["hinweis"], "key": x["key"], "name": self.daten["artikel"][x["artikel"]]["name"],
                 "person": self._person_name(x["person"]), "zeit": x["zeit"], "status": x["status"],
                 "faellig": x["status"] != "geplant"} for x in heute if x.get("hinweis")]

    def _gruppe_eintraege(self, gruppe: str) -> list[tuple[str, dict[str, Any], dict[str, Any]]]:
        """Einnahmen einer Gruppe (Tag|Uhrzeit|Person) → [(Schlüssel, Einnahme, Artikel)]."""
        teile = gruppe.split("|")
        if len(teile) != 3:
            return []
        tag, uhr, person = teile
        aus = []
        for key, e in self.daten["einnahmen"].items():
            k = L.schluessel_lesen(key)
            a = self.daten["artikel"].get(k[0]) if k else None
            if k and a and k[1] == tag and k[2] == uhr and (a.get("person") or "-") == person:
                aus.append((key, e, a))
        return aus

    def _push_tag(self, gruppe: str) -> str:
        return "pebsmed_" + re.sub(r"[^a-z0-9]+", "_", gruppe.lower()).strip("_")

    def _einnahme_push(self, gruppe: str, jetzt: datetime) -> dict[str, Any] | None:
        alle = self._gruppe_eintraege(gruppe)
        eintraege = [(k, e, a) for k, e, a in alle if e.get("status") == "auto"]
        auslassen = [(k, e, a) for k, e, a in alle if e.get("status") == "nicht" and e.get("empfohlen")]
        if not eintraege and not auslassen:
            return None
        tag, uhr, person = gruppe.split("|")
        name = self._person_name(person)
        hinweise = {x["key"]: x for x in self._hinweise(jetzt)}
        zeilen = []
        for k, e, a in eintraege:
            zeile = f"{a['name']}: {L.menge_text(e['menge'], a.get('einheit'))}"
            h = hinweise.get(k)
            if h and h["art"] == "zu_spaet":
                zeile = f"⛔ {zeile} – {h['text']}"
            elif h and h["art"] == "verschoben":
                zeile += f" (verschoben von {uhr} Uhr" + (f", spätestens {h['grenze']} Uhr)" if h["grenze"] else ")")
            zeilen.append(zeile)
        for k, e, a in auslassen:
            e["gemeldet"] = L.iso(jetzt)
            zeilen.append(f"⛔ {a['name']} – {(hinweise.get(k) or {}).get('text') or 'heute besser auslassen.'}")
        for k, h in hinweise.items():  # derselbe Termin, aber später dran
            t = L.schluessel_lesen(k)
            a = self.daten["artikel"].get(t[0]) if t else None
            if t and a and h["art"] == "verschoben" and h["status"] == "geplant" and (t[1], t[2]) == (tag, uhr) and \
                    (a.get("person") or "-") == person:
                zeilen.append(f"⏳ {a['name']}: {h['kurz']}")
        fuer = f" – {name}" if name else ""
        if not eintraege:
            return {"titel": f"⛔ {uhr} Uhr: auslassen empfohlen{fuer}", "text": "\n".join(zeilen),
                    "tag": self._push_tag(gruppe), "ansicht": "heute",
                    "aktionen": [{"action": f"{AKTION_PRAEFIX}AUS|{gruppe}", "title": "Auslassen"},
                                 {"action": f"{AKTION_PRAEFIX}DOCH|{gruppe}", "title": "Trotzdem genommen"}]}
        zeiten = {f"{L.zeitpunkt(e['zp'], jetzt.tzinfo) or jetzt:%H:%M}" for _k, e, _a in eintraege}
        if len(zeiten) == 1:
            uhr = zeiten.pop()  # nur Verschobenes: die neue Uhrzeit
        for _k, e, _a in eintraege:
            e["gemeldet"] = L.iso(jetzt)
        eins = len(eintraege) == 1
        aktionen = [{"action": f"{AKTION_PRAEFIX}OK|{gruppe}", "title": "Genommen" if eins else "Alle genommen"}]
        if eins:
            aktionen.append({"action": f"{AKTION_PRAEFIX}NEIN|{gruppe}", "title": "Nicht genommen"})
        else:
            aktionen.append({"action": "URI", "title": "Auswählen …", "uri": self._link("heute")})
        aktionen.append({"action": f"{AKTION_PRAEFIX}SPAETER|{gruppe}",
                         "title": f"In {int(self.einst.get('spaeter_min') or 15)} Min."})
        return {"titel": f"💊 {uhr} Uhr{fuer}", "text": "\n".join(zeilen),
                "tag": self._push_tag(gruppe), "aktionen": aktionen, "ansicht": "heute"}

    def _spaeter(self, jetzt: datetime, pushes: list[dict[str, Any]]) -> bool:
        """„Später erinnern“: die Gruppe noch einmal melden, solange nichts bestätigt ist."""
        faellig: set[str] = set()
        for key, e in self.daten["einnahmen"].items():
            zp = L.zeitpunkt(e.get("erinnern"), jetzt.tzinfo)
            if zp is None or zp > jetzt:
                continue
            e.pop("erinnern", None)
            k = L.schluessel_lesen(key)
            a = self.daten["artikel"].get(k[0]) if k else None
            if a and e.get("status") == "auto":
                faellig.add(f"{k[1]}|{k[2]}|{a.get('person') or '-'}")  # zp kann verschoben sein
        for gruppe in faellig:
            if p := self._einnahme_push(gruppe, jetzt):
                pushes.append(p)
                self._wdh_beginnen(gruppe, jetzt)
        return bool(faellig)

    # ---- Wiederholen (ab 1.14.0): unbeantwortete Einnahmen noch einmal melden, ab der n-ten Wiederholung als Alarm

    def _wdh_beginnen(self, gruppe: str, jetzt: datetime) -> None:
        self.daten["wdh"][gruppe] = {"seit": L.iso(jetzt), "zuletzt": L.iso(jetzt), "n": 0}

    def _wiederholen(self, jetzt: datetime, pushes: list[dict[str, Any]]) -> bool:
        """Gemeldete Gruppen wiederholen, bis alles beantwortet, die Dauer um oder die späteste Uhrzeit erreicht ist."""
        wdh = self.daten["wdh"]
        geaendert = False
        for gruppe, w in list(wdh.items()):
            seit, zuletzt = (L.zeitpunkt(w.get(k), jetzt.tzinfo) for k in ("seit", "zuletzt"))
            offen = [(k, e, a) for k, e, a in self._gruppe_eintraege(gruppe)
                     if e.get("status") == "auto" and a.get("erinnern", True) and not a.get("pausiert")
                     and not self._grenze_erreicht(k, a, jetzt)]
            if (not offen or seit is None or zuletzt is None or not self.einst.get("wdh_an")
                    or not self.einst.get("push_einnahme")
                    or jetzt - seit >= timedelta(minutes=int(self.einst["wdh_dauer"]), seconds=TAKT_S / 2)):
                if any(e.get("erinnern") for _k, e, _a in offen):
                    continue  # „Später“ gilt noch, danach beginnt es neu
                wdh.pop(gruppe)
                geaendert = True
                continue
            if any(e.get("erinnern") for _k, e, _a in offen):
                continue
            # halber Takt Spielraum, damit aus 10 Minuten nicht 11 werden
            if jetzt - zuletzt < timedelta(minutes=int(self.einst["wdh_min"]), seconds=-TAKT_S / 2):
                continue
            if p := self._einnahme_push(gruppe, jetzt):
                w["n"] = int(w.get("n") or 0) + 1
                w["zuletzt"] = L.iso(jetzt)
                ab = int(self.einst["wdh_alarm_ab"])
                p["alarm"] = bool(ab) and w["n"] >= ab
                p["titel"] = f"{'⏰ ' if p['alarm'] else ''}{p['titel']} · noch offen"
                pushes.append(p)
                geaendert = True
        return geaendert

    def _grenze_erreicht(self, key: str, a: dict[str, Any], jetzt: datetime) -> bool:
        """Abstandsregel „Vor dem Schlafen“: ab der spätesten Uhrzeit nicht mehr an die Einnahme erinnern."""
        k = L.schluessel_lesen(key)
        if not k or not L.regel_aktiv(a):
            return False
        h, mi = (int(x) for x in k[2].split(":"))
        r = self._regel(a, datetime.combine(date.fromisoformat(k[1]), time(h, mi), tzinfo=jetzt.tzinfo))
        return bool(r and r["grenze"] is not None and jetzt >= r["grenze"])

    def _taeglich(self, jetzt: datetime) -> bool:
        geaendert = False
        for a in self._aktive():
            tage = L.taeglich_faellig(a, jetzt)
            if not tage:
                continue
            if not a.get("bestand_entity"):
                menge = float(a["verbrauch"]["menge"]) * len(tage)
                text = f"Tagesmenge {L.datum_text(tage[0])}" if len(tage) == 1 else \
                    f"Tagesmenge {len(tage)} Tage ({L.datum_text(tage[0])} – {L.datum_text(tage[-1])})"
                self._buchen(a, -menge, "taeglich", jetzt=jetzt, text=text, quelle="automatisch")
            a["taeglich_bis"] = tage[-1]
            geaendert = True
        return geaendert

    def _wechsel_takt(self, jetzt: datetime, pushes: list[dict[str, Any]]) -> bool:
        geaendert = False
        for a in self._aktive():
            v = a.get("verbrauch") or {}
            if v.get("art") != "intervall":
                continue
            faellig_am = L.naechster_wechsel(a, jetzt)
            if (faellig_am is not None and faellig_am <= jetzt and not a.get("bestand_entity")
                    and a.get("erinnern", True) and self.einst.get("push_wechsel")
                    and jetzt - faellig_am <= timedelta(hours=WECHSEL_PUSH_STUNDEN)):
                key = f"w:{a['id']}:{faellig_am:%Y-%m-%dT%H:%M}"
                if key not in self.daten["gemeldet"]:
                    self.daten["gemeldet"][key] = L.iso(jetzt)
                    pushes.append(self._wechsel_push(a))
                    geaendert = True
            for zp in L.intervall_faellig(a, jetzt):
                b = None
                if L.gefuehrt(a):
                    b = self._buchen(a, -float(v["menge"]), "wechsel", jetzt=zp, quelle="automatisch",
                                     text=f"Wechsel {zp:%d.%m. %H:%M} (laut Plan)")
                self._folge_buchen(a, zp, jetzt=zp, zu=b["id"] if b else "")
                a["letzter_wechsel"] = L.iso(zp)
                geaendert = True
        return geaendert

    def _wechsel_sensor(self, jetzt: datetime) -> list[str]:
        """Wechsel aus einem Sensor (ab 1.35.0, `verbrauch.wechsel_entity`, z. B. „Reservoir gewechselt“ aus dem
        Diabetes-System): neuer Wechsel → abbuchen mit der gemeldeten Zeit; schon angetippter Wechsel → nur die Zeit
        berichtigen. Gibt die Artikel zurück, bei denen sich etwas geändert hat."""
        aus = []
        for a in self._aktive():
            v = a.get("verbrauch") or {}
            if v.get("art") != "intervall" or not v.get("wechsel_entity"):
                continue
            zp = self._zustand_zeit(v["wechsel_entity"])
            tun, b = L.wechsel_aus_sensor(a, self.daten["buchungen"], zp, jetzt)
            if zp is not None and zp <= jetzt + timedelta(minutes=5) and a.get("sensor_wechsel") != L.iso(zp):
                a["sensor_wechsel"] = L.iso(zp)
                aus.append(a["id"])
            if tun == "merken":
                a["letzter_wechsel"] = L.iso(zp)
            elif tun == "zeit" and b is not None:
                L.wechsel_zeit_aendern(a, self.daten["buchungen"], b["id"], zp, jetzt, art="sensor")
            elif tun == "buchen":
                vorher = a.get("letzter_wechsel") or ""
                b = None
                if L.gefuehrt(a) and not a.get("bestand_entity"):
                    b = self._buchen(a, -float(v.get("menge") or 1), "wechsel", jetzt=jetzt, quelle="sensor", vorher=vorher,
                                 wann=L.iso(zp), wann_art="sensor", text=f"Gewechselt {zp:%d.%m. %H:%M} (aus Sensor)")
                self._folge_buchen(a, zp, jetzt=jetzt, zu=b["id"] if b else "")
                a["letzter_wechsel"] = L.iso(zp)
        return aus

    def _folge_buchen(self, geber: dict[str, Any], zp: datetime, *, jetzt: datetime, zu: str = "") -> None:
        """Ein Artikel wurde gewechselt (ab 1.36.0): Artikel mit dem Verbrauch „Mit jedem Wechsel von …“ mit abbuchen,
        z. B. 3 ml Insulin je Reservoir. Wurde der Bestand nach dem Wechsel von Hand gezählt, steckt er schon darin
        (die Meldung des Sensors kommt oft Stunden später)."""
        for a in self._aktive():
            v = a.get("verbrauch") or {}
            if v.get("art") != "folge" or v.get("artikel") != geber["id"] or not L.gefuehrt(a) or a.get("bestand_entity"):
                continue
            if any(b.get("artikel") == a["id"] and b.get("art") in ("korrektur", "anfang") and not b.get("storniert")
                   and (z := L.eintrag_zeit(b, jetzt.tzinfo)) is not None and zp < z
                   for b in self.daten["buchungen"]):
                continue
            menge, weg = L.folge_menge(a, float(a.get("bestand") or 0))
            rest = f", davon {L.menge_text(weg, a.get('einheit'))} Rest weggeworfen" if weg else ""
            self._buchen(a, -menge, "folge", jetzt=jetzt, quelle="automatisch", wann=L.iso(zp), zu=zu,
                         text=f"Mit Wechsel von {geber['name']}{rest}")

    def _wechsel_push(self, a: dict[str, Any]) -> dict[str, Any]:
        name = self._person_name(a.get("person") or "")
        return {"titel": f"{a['name']}: Wechsel fällig" + (f" – {name}" if name else ""),
                "text": "Neu gesetzt? Dann „Gewechselt“ – ist der Bestand schon abgebucht, wird nur bestätigt.",
                "tag": f"pebsmed_w_{a['id']}", "ansicht": "heute", "vorrat": True,
                "aktionen": [{"action": f"{AKTION_PRAEFIX}GEWECHSELT|{a['id']}", "title": "Gewechselt"},
                             {"action": "URI", "title": "Öffnen", "uri": self._link("heute")}]}

    def _sensor(self, jetzt: datetime) -> bool:
        geaendert = False
        for a in self._aktive():
            v = a.get("verbrauch") or {}
            if v.get("art") != "sensor" or a.get("bestand_entity"):
                continue
            st = self.hass.states.get(v.get("entity") or "")
            wert = st.state if st is not None else None
            L.sensor_merken(a, wert, jetzt)  # nur im Speicher – nach einem Neustart liest der Takt neu
            for tag, menge in L.sensor_abschliessen(a, wert, jetzt):
                self._buchen(a, -menge, "sensor", jetzt=jetzt, quelle="automatisch", tag=L.datum_iso(tag),
                             text=f"Verbrauch {L.datum_text(tag)} laut {v.get('entity')}")
                geaendert = True
        return geaendert

    def _nachbestellen(self, jetzt: datetime, pushes: list[dict[str, Any]]) -> bool:
        liste = []
        for a in self._aktive():
            if a.get("bestand_entity") or not L.gefuehrt(a):
                continue  # meldet die andere Integration selbst bzw. nicht bestandsgeführt: keine Meldung
            if (a.get("nachschlagen") or {}).get("status") == "laeuft":
                continue  # nur mit PZN angelegt – Packungsgröße und Bestand kommen gleich
            r = self._reichweite(a, jetzt)
            liste.append({"id": a["id"], "stand": r["stand"], "text": r["text"], "bestellt": a.get("bestellt"),
                          "name": a["name"], "person": a.get("person") or ""})
        neu, frei = L.nachbestell_meldungen(liste, self.daten["gemeldet"])
        for k in frei:
            self.daten["gemeldet"].pop(k, None)
        geaendert = bool(frei)
        if not neu or not self.einst.get("push_nachbestellen") or not self.einst.get("notify"):
            return geaendert
        if L.in_ruhezeit(jetzt, int(self.einst["ruhe_von"]), int(self.einst["ruhe_bis"])):
            return geaendert
        for x in neu:
            self.daten["gemeldet"][f"nb:{x['id']}:{x['stand']}"] = L.iso(jetzt)
        zeilen = []
        for x in neu:
            name = self._person_name(x["person"])
            zeilen.append(f"{x['name']}{f' ({name})' if name else ''}: {x['text']}")
        stufe = max(L.STAND_STUFE[x["stand"]] for x in neu)
        titel = {1: "Medikamente nachbestellen", 2: "Vorrat wird knapp", 3: "Vorrat leer"}[stufe]
        aktionen = [{"action": "URI", "title": "Ansehen", "uri": self._link("nachbestellen")}]
        if len(neu) == 1:
            aktionen.insert(0, {"action": f"{AKTION_PRAEFIX}BESTELLT|{neu[0]['id']}", "title": "Ist bestellt"})
        pushes.append({"titel": titel, "text": "\n".join(zeilen), "tag": "pebsmed_nachbestellen",
                       "aktionen": aktionen, "ansicht": "nachbestellen", "vorrat": True})
        return True

    # ------------------------------------------------------------ Push

    def _notify_dienste(self) -> list[str]:
        return [n for n in (str(x).removeprefix("notify.") for x in self.einst.get("notify") or [])
                if self.hass.services.has_service("notify", n)]

    @staticmethod
    def _kanal(p: dict[str, Any]) -> str:
        if p.get("alarm"):
            return PUSH_KANAL_ALARM
        return PUSH_KANAL_VORRAT if p.get("vorrat") else PUSH_KANAL

    async def _push(self, p: dict[str, Any]) -> bool:
        gesendet = False
        for name in self._notify_dienste():
            daten: dict[str, Any] = {"title": p["titel"], "message": p["text"]}
            if name.startswith("mobile_app_"):
                link = self._link(p.get("ansicht") or "")
                daten["data"] = {"tag": p["tag"], "group": PUSH_GRUPPE, "channel": self._kanal(p),
                                 "notification_icon": "mdi:pill", "clickAction": link, "url": link,
                                 "importance": "high", "priority": "high", "ttl": 0}
                if p.get("aktionen"):
                    daten["data"]["actions"] = p["aktionen"]
            try:
                await self.hass.services.async_call("notify", name, daten, blocking=True)
                gesendet = True
            except Exception as err:  # noqa: BLE001 - ein fehlendes Handy darf nichts aufhalten
                _LOGGER.warning("peBs Medikamente: Benachrichtigung über notify.%s ging nicht: %s", name, err)
        return gesendet

    async def _push_weg(self, tag: str) -> None:
        for name in self._notify_dienste():
            if name.startswith("mobile_app_"):
                try:
                    await self.hass.services.async_call("notify", name, {"message": "clear_notification",
                                                                         "data": {"tag": tag}}, blocking=True)
                except Exception:  # noqa: BLE001
                    _LOGGER.debug("peBs Medikamente: Benachrichtigung %s ließ sich nicht entfernen", tag)

    @callback
    def _aktion(self, ereignis: Any) -> None:
        """Knopf in einer Benachrichtigung der Home-Assistant-App."""
        aktion = str((getattr(ereignis, "data", None) or {}).get("action") or "")
        if not aktion.startswith(AKTION_PRAEFIX):
            return
        art, _, rest = aktion[len(AKTION_PRAEFIX):].partition("|")
        jetzt = dt_util.now()
        if art in ("OK", "NEIN"):
            self._gruppe_setzen(rest, "genommen" if art == "OK" else "nicht", jetzt=jetzt, quelle="push")
        elif art in ("AUS", "DOCH"):  # Antwort auf „auslassen empfohlen“
            for key, e, _a in self._gruppe_eintraege(rest):
                if e.get("status") == "nicht" and e.get("empfohlen"):
                    self._einnahme_setzen(key, "nicht" if art == "AUS" else "genommen", jetzt=jetzt, quelle="push",
                                          um="jetzt" if art == "DOCH" else None)
        elif art == "SPAETER":
            bis = jetzt + timedelta(minutes=int(self.einst.get("spaeter_min") or 15))
            for _k, e, _a in self._gruppe_eintraege(rest):
                if e.get("status") == "auto":
                    e["erinnern"] = L.iso(bis)
        elif art == "GEWECHSELT":
            a = self.daten["artikel"].get(rest)
            if a:
                self._wechsel_setzen(a, jetzt=jetzt, quelle="push")
        elif art == "BESTELLT":
            a = self.daten["artikel"].get(rest)
            if a:
                a["bestellt"] = L.iso(jetzt)
        else:
            return
        self._regeln_pruefen(jetzt)
        self._speichern()

    # ------------------------------------------------------------ Einnahmen

    def _einnahme_setzen(self, key: str, status: str, *, jetzt: datetime, quelle: str,
                         um: Any = None, spanne: timedelta = timedelta(hours=36)) -> tuple[bool, str]:
        """Status einer Einnahme setzen: genommen, nicht (genommen) oder zuruecksetzen. Der Bestand folgt: ist die
        Einnahme abgebucht (fällig/genommen) und jetzt „nicht genommen“, kommt die Menge zurück – und umgekehrt.
        um = tatsächliche Uhrzeit („jetzt“, HH:MM, ISO); ohne: laut Plan bzw. jetzt, wenn die Zeit noch nicht war."""
        d = self.daten
        teile = L.schluessel_lesen(key)
        a = d["artikel"].get(teile[0]) if teile else None
        if a is None or teile is None:
            return False, "Diese Einnahme gibt es nicht (mehr)."
        e = d["einnahmen"].get(key)
        tz = jetzt.tzinfo
        zeit = None
        if um and status == "genommen":  # vor jeder Änderung prüfen
            h, mi = (int(x) for x in teile[2].split(":"))
            geplant = datetime.combine(date.fromisoformat(teile[1]), time(h, mi), tzinfo=tz)
            zeit, fehler = L.um_lesen(um, jetzt=jetzt, geplant=geplant, spanne=spanne)
            if zeit is None:
                return False, fehler
        if e is None:
            tag = date.fromisoformat(teile[1])
            slot = next(((zp, s) for zp, s in L.tag_termine(a, tag, tz, d)
                         if L.einnahme_schluessel(a["id"], zp) == key), None)
            if slot is None:
                return False, "Diese Einnahme steht nicht im Plan."
            if status == "zuruecksetzen":
                return True, ""
            r = self._regel(a, slot[0])
            wann = r["ab"] if r and r["art"] == "verschoben" else slot[0]
            e = {"artikel": a["id"], "zp": L.iso(wann), "menge": float(slot[1]["menge"]), "status": "nicht",
                 "vorab": True}
            if slot[1].get("soll"):
                e["soll"] = slot[1]["soll"]
            if a.get("grund"):
                e["grund"] = a["grund"]
            d["einnahmen"][key] = e
        if status == "zuruecksetzen":
            zp = L.zeitpunkt(e.get("zp"), tz) or jetzt
            if zp > jetzt:  # noch nicht fällig: Eintrag weg, der Takt nimmt sie zur Zeit wieder auf
                self._einnahme_bestand(a, e, False, jetzt=jetzt, quelle=quelle, key=key)
                d["einnahmen"].pop(key, None)
                return True, ""
            status = "auto"
        if status not in ABGEBUCHT:
            return False, "Unbekannter Status (genommen, nicht, zuruecksetzen)."
        if status == "genommen":
            geplant = L.zeitpunkt(e.get("zp"), tz) or jetzt
            e["um_art"] = "zeit" if zeit is not None or geplant > jetzt else "plan"
            e["um"] = L.iso(zeit or min(geplant, jetzt))
        else:
            e.pop("um", None)
            e.pop("um_art", None)
        self._einnahme_bestand(a, e, ABGEBUCHT[status], jetzt=jetzt, quelle=quelle, key=key)
        e.update(status=status, geaendert=L.iso(jetzt), quelle=quelle)
        e.pop("erinnern", None)
        e.pop("empfohlen", None)  # beantwortet
        return True, ""

    def _einnahme_bestand(self, a: dict[str, Any], e: dict[str, Any], abbuchen: bool, *, jetzt: datetime,
                          quelle: str, key: str) -> None:
        jetzt_ab = ABGEBUCHT.get(e.get("status"), False)
        if jetzt_ab == abbuchen or a.get("bestand_entity") or e.get("ohne") or not L.gefuehrt(a):
            return
        zp = L.zeitpunkt(e.get("zp"), jetzt.tzinfo) or jetzt
        menge = float(e.get("menge") or 0)
        # ab 1.41.0 (ältere Einnahmen sind im Verlauf änderbar): Wurde nach der Einnahme gezählt, stimmt der Bestand schon
        wann = (L.zeitpunkt(e.get("um"), jetzt.tzinfo) if abbuchen else None) or zp
        mehr = {"ohne": True, "vor_zaehlung": True} if L.gezaehlt_seit(self.daten["buchungen"], a["id"], wann) else {}
        if abbuchen:
            self._buchen(a, -menge, "einnahme", jetzt=jetzt, quelle=quelle, einnahme=key,
                         text=f"Einnahme {zp:%d.%m. %H:%M} genommen", **mehr)
        else:
            self._buchen(a, menge, "nicht_genommen", jetzt=jetzt, quelle=quelle, einnahme=key,
                         text=f"Einnahme {zp:%d.%m. %H:%M} nicht genommen", **mehr)

    def _gruppe_setzen(self, gruppe: str, status: str, *, jetzt: datetime, quelle: str) -> int:
        """Push „Genommen“/„Nicht genommen“: alle noch unbestätigten Einnahmen der Gruppe."""
        anzahl = 0
        for key, e, _a in self._gruppe_eintraege(gruppe):
            if e.get("status") == "auto":
                ok, _f = self._einnahme_setzen(key, status, jetzt=jetzt, quelle=quelle)
                anzahl += int(ok)
        return anzahl

    async def _push_aufraeumen(self, gruppen: set[str]) -> None:
        """Ist eine Gruppe in der Karte ganz bestätigt, die Benachrichtigung dazu wegnehmen."""
        for gruppe in gruppen:
            if not any(e.get("status") == "auto" or e.get("empfohlen") for _k, e, _a in self._gruppe_eintraege(gruppe)):
                await self._push_weg(self._push_tag(gruppe))

    # ------------------------------------------------------------ Wechsel von Hand

    def _wechsel_setzen(self, a: dict[str, Any], *, jetzt: datetime, quelle: str, am: datetime | None = None) -> str:
        v = a.get("verbrauch") or {}
        zp = min(am or jetzt, jetzt)
        vorher = a.get("letzter_wechsel") or ""
        auto = L.wechsel_von_hand(a, self.daten["buchungen"], jetzt)
        if auto is not None and auto.get("quelle") == "sensor" and am is not None and \
                abs(L.wechsel_zeit(auto, jetzt.tzinfo) - zp) > L.WECHSEL_GLEICH:
            auto = None  # ab 1.36.1: „Gewechselt um …“ mit deutlich anderer Zeit ist ein zusätzlicher Wechsel
        letzter = L.zeitpunkt(vorher, jetzt.tzinfo)
        nachtrag = am is not None and letzter is not None and zp < letzter  # liegt vor dem letzten bekannten Wechsel
        if not L.gefuehrt(a):
            a["letzter_wechsel"] = L.iso(zp)
            self._folge_buchen(a, zp, jetzt=jetzt)
            return "Wechsel eingetragen (nicht bestandsgeführt – nichts abgebucht)."
        if a.get("bestand_entity"):
            a["letzter_wechsel"] = L.iso(zp)
            self._folge_buchen(a, zp, jetzt=jetzt)
            return "Wechsel eingetragen (Bestand kommt aus der anderen Integration)."
        if auto is not None:
            auto["bestaetigt"] = L.iso(jetzt)
            if auto.get("quelle") == "sensor" and am is None:
                return "Wechsel bestätigt – er war schon aus dem Sensor eingetragen."
            if auto.get("quelle") == "sensor":
                L.wechsel_zeit_aendern(a, self.daten["buchungen"], auto["id"], zp, jetzt)
                return "Wechsel bestätigt – Zeit übernommen, der Bestand war schon abgebucht."
            a["letzter_wechsel"] = L.iso(zp)
            return "Wechsel bestätigt – der Bestand war schon abgebucht."
        b = self._buchen(a, -float(v.get("menge") or 1), "wechsel", jetzt=jetzt, quelle=quelle,
                         vorher="" if nachtrag else vorher,
                         wann=L.iso(zp), wann_art="hand" if am is not None else "jetzt",
                         text=f"Gewechselt {zp:%d.%m. %H:%M}")
        self._folge_buchen(a, zp, jetzt=jetzt, zu=b["id"])
        if nachtrag:
            return "Wechsel nachgetragen – abgebucht. Der letzte Wechsel bleibt der letzte."
        a["letzter_wechsel"] = L.iso(zp)
        return "Gewechselt – abgebucht."

    # ------------------------------------------------------------ Dienste

    async def async_dienst(self, name: str, daten: dict[str, Any]) -> dict[str, Any]:
        funktion = getattr(self, f"_dienst_{name}", None)
        if funktion is None:
            return {"ok": False, "fehler": f"Unbekannter Dienst {name}."}
        ergebnis = await funktion(daten)
        if ergebnis.get("ok") and name not in ("scan", "liste", "test_push", "assistent_offen", "protokoll") and \
                not (name == "verbund_korrektur" and (daten.get("aktion") or "stand") == "stand"):
            if name in ("einnahme", "artikel", "buchen", "rueckgaengig", "einstellungen", "verbund_korrektur",
                        "urlaub", "eintrag_aendern"):
                await self._push_aufraeumen(self._regeln_pruefen(dt_util.now()))
            self._speichern()
        return ergebnis

    def _artikel(self, kennung: Any) -> dict[str, Any] | None:
        return self.daten["artikel"].get(str(kennung or "").strip())

    def _folge_pruefen(self, a: dict[str, Any]) -> str:
        v = a.get("verbrauch") or {}
        if v.get("art") != "folge":
            return ""
        geber = self.daten["artikel"].get(v.get("artikel"))
        if geber is None or geber["id"] == a.get("id") or (geber.get("verbrauch") or {}).get("art") != "intervall":
            return "Bitte einen anderen Artikel auswählen, der gewechselt wird („Wechsel alle paar Tage“)."
        return ""

    async def _dienst_artikel(self, p: dict[str, Any]) -> dict[str, Any]:
        aktion = str(p.get("aktion") or "anlegen").strip().lower()
        jetzt = dt_util.now()
        d = self.daten
        if aktion == "anlegen":
            if len(d["artikel"]) >= L.MAX_ARTIKEL:
                return {"ok": False, "fehler": f"Höchstens {L.MAX_ARTIKEL} Artikel."}
            felder = {k: v for k, v in p.items() if k not in ("aktion", "id")}
            nur_pzn = not L.txt(p.get("name"), 80) and any(str(p.get(k) or "").strip() for k in ("pzn", "ean"))
            if nur_pzn:  # ab 1.4.0 (EAN ab 1.8.0): Claude schlägt den Rest nach
                if fehler := self._nur_pzn_pruefen(felder):
                    return {"ok": False, "fehler": fehler}
            a, fehler, hinweise = L.artikel_pruefen(felder, None, jetzt=jetzt, personen=set(self._personen()))
            if a is None:
                return {"ok": False, "fehler": fehler}
            if fehler := self._folge_pruefen(a):
                return {"ok": False, "fehler": fehler}
            if a.get("grund"):
                a["grund"] = L.grund_merken(d["gruende"], a["grund"], jetzt)
            anfang = float(a.get("bestand") or 0)
            a["bestand"] = 0.0
            d["artikel"][a["id"]] = a
            if anfang and not a.get("bestand_entity") and L.gefuehrt(a):
                self._buchen(a, anfang, "anfang", jetzt=jetzt, quelle="karte", text="Anfangsbestand")
            if nur_pzn:
                a["nachschlagen"] = {"packung_buchen": L.zahl(p.get("bestand")) is None}
                hinweise.append(await self._pzn_nachschlagen(a, jetzt))
            return {"ok": True, "id": a["id"], "hinweise": hinweise}
        a = self._artikel(p.get("id"))
        if a is None:
            return {"ok": False, "fehler": "Diesen Artikel gibt es nicht (mehr)."}
        if aktion == "aendern":
            felder = {k: v for k, v in p.items() if k not in ("aktion", "id", "bestand")}
            neu, fehler, hinweise = L.artikel_pruefen(felder, a, jetzt=jetzt, personen=set(self._personen()))
            if neu is None:
                return {"ok": False, "fehler": fehler}
            if "verbrauch" in felder and (fehler := self._folge_pruefen(neu)):
                return {"ok": False, "fehler": fehler}
            if (neu.get("nachschlagen") or {}).get("status") != "laeuft":
                neu.pop("nachschlagen", None)  # von Hand bearbeitet – der Hinweis „bitte prüfen“ ist erledigt
            if neu.get("grund") and neu["grund"] != a.get("grund"):
                neu["grund"] = L.grund_merken(d["gruende"], neu["grund"], jetzt)
            if "grund" in felder and (neu.get("grund") or "") != (a.get("grund") or ""):
                L.grund_nachtragen(neu, d["einnahmen"], a.get("grund") or "", jetzt)
            d["artikel"][a["id"]] = neu
            return {"ok": True, "id": a["id"], "hinweise": hinweise}
        if aktion == "kopieren":
            person, fehler = L._person(p.get("person"))  # noqa: SLF001
            if fehler:
                return {"ok": False, "fehler": fehler}
            if person == (a.get("person") or ""):
                return {"ok": False, "fehler": "Bitte eine andere Person wählen – je Person ein eigener Artikel."}
            neu = L.artikel_kopie(a, person, jetzt=jetzt)
            d["artikel"][neu["id"]] = neu
            return {"ok": True, "id": neu["id"], "hinweise": []}
        if aktion == "nachschlagen":
            if not a.get("pzn") and not a.get("ean"):
                return {"ok": False, "fehler": "Der Artikel hat keine PZN und keine EAN."}
            a["nachschlagen"] = {"packung_buchen": bool((a.get("nachschlagen") or {}).get("packung_buchen"))}
            hinweis = await self._pzn_nachschlagen(a, jetzt)
            ok = a["nachschlagen"]["status"] == "laeuft"
            return {"ok": True, "id": a["id"], "hinweise": [hinweis]} if ok else {"ok": False, "fehler": hinweis}
        if aktion == "pausieren":
            a["pausiert"] = True
            a["geaendert"] = L.iso(jetzt)
            return {"ok": True, "id": a["id"]}
        if aktion == "fortsetzen":
            L.fortsetzen(a, jetzt)
            a["geaendert"] = L.iso(jetzt)
            return {"ok": True, "id": a["id"]}
        if aktion == "antwort":
            uebernommen = self._angaben_uebernehmen(a, L.antwort_werte(p.get("text")))
            if not uebernommen:
                return {"ok": False, "fehler": "In der Antwort stehen keine neuen Angaben zum Übernehmen."}
            a["geaendert"] = L.iso(jetzt)
            return {"ok": True, "id": a["id"], "uebernommen": uebernommen}
        if aktion == "entfernen":
            d["artikel"].pop(a["id"], None)
            d["einnahmen"] = {k: e for k, e in d["einnahmen"].items() if e.get("artikel") != a["id"]}
            d["buchungen"] = [b for b in d["buchungen"] if b.get("artikel") != a["id"]]
            for pr in d["pruefen"].values():
                if (pr.get("vorschlag") or {}).get("artikel") == a["id"]:
                    pr["vorschlag"] = {}
            return {"ok": True, "id": a["id"]}
        return {"ok": False, "fehler": "Unbekannte Aktion (anlegen, aendern, kopieren, pausieren, fortsetzen, "
                                       "nachschlagen, antwort, entfernen)."}

    # ---- Neuer Artikel nur mit PZN (ab 1.4.0): Claude schlägt über den peBs Assistenten nach

    def _nur_pzn_pruefen(self, felder: dict[str, Any]) -> str:
        """Artikel ohne Namen, nur mit PZN oder EAN: vorläufigen Namen setzen. → Fehler oder leer."""
        if not str(felder.get("ean") or "").strip() and not L.pzn_liste(felder.get("pzn")) and \
                len(L.ean_eingabe(felder.get("pzn"))) >= 12:  # EAN ins PZN-Feld getippt
            felder.update(ean=felder["pzn"], pzn="")
        pzn, ean = L.pzn_liste(felder.get("pzn")), L.ean_liste(felder.get("ean"), L.ean_eingabe)
        if str(felder.get("ean") or "").strip() and not ean:
            return "Eine EAN hat 8 bis 14 Ziffern, ohne Buchstaben (Nummern mit „X00…“ sind von Amazon)."
        if not pzn and not ean:
            return "Diese PZN stimmt nicht (Prüfziffer) – bitte die 8 Ziffern noch einmal vergleichen."
        if not self.hass.services.has_service(ASSISTENT_DOMAIN, ASSISTENT_FRAGE):
            return "Nur mit PZN oder EAN geht es mit dem peBs Assistenten – ohne ihn bitte den Namen eintragen."
        person = str(felder.get("person") or "")
        gleich = next((a for a in self.daten["artikel"].values() if (a.get("person") or "") == person and
                       (set(pzn) & set(a.get("pzn") or []) or set(ean) & set(a.get("ean") or []))), None)
        if gleich:
            return f"Diese Nummer gibt es schon: {self._mit_person(gleich)} – neue Packungen dort über „+ Zugang“ buchen."
        felder["name"] = f"PZN {pzn[0]}" if pzn else f"EAN {ean[0]}"
        felder.setdefault("verbrauch", {"art": "bedarf"})
        return ""

    async def _pzn_nachschlagen(self, a: dict[str, Any], jetzt: datetime) -> str:
        """Claude (Aufgabe des peBs Assistenten) nach der PZN, sonst der EAN fragen; die Antwort kommt über
        claude_antwort."""
        art, nummer, text = ("PZN", a["pzn"][0], L.PZN_TEXT) if a.get("pzn") else ("EAN", a["ean"][0], L.EAN_TEXT)
        verlesen = L.EAN_VERLESEN if art == "EAN" and not L.ean_gueltig(nummer) else ""
        n = a.setdefault("nachschlagen", {})
        n.update(status="laeuft", seit=L.iso(jetzt), text="")
        try:
            r = await self.hass.services.async_call(ASSISTENT_DOMAIN, ASSISTENT_FRAGE, {
                "herkunft": HERKUNFT, "schluessel": f"pzn-{a['id']}", "titel": f"{art} {nummer} nachschlagen",
                "kontext": f"{art}: {nummer}{verlesen}", "text": text, "wann": "sofort", "pfad": self._link("bestand"),
                "antwort_an": {"domain": DOMAIN, "ziel": a["id"]}}, blocking=True, return_response=True)
        except Exception as err:  # noqa: BLE001 - der Artikel ist angelegt, nur das Nachschlagen ging nicht
            _LOGGER.warning("peBs Medikamente: PZN nachschlagen ging nicht: %s", err)
            r = {"ok": False, "fehler": str(err)}
        if not isinstance(r, dict) or not r.get("ok"):
            fehler = L.txt((r or {}).get("fehler"), 200) if isinstance(r, dict) else ""
            n.update(status="fehler", text=f"Nachschlagen ging nicht: {fehler or 'keine Antwort'}")
            return n["text"]
        return f"Claude schlägt die {art} nach – Bezeichnung, Packungsgröße und Wirkstoff trägt sich gleich selbst ein."

    def _angaben_uebernehmen(self, a: dict[str, Any], werte: dict[str, Any]) -> list[str]:
        """Angaben aus Claudes Antwort beim Artikel eintragen → Namen der geänderten Felder."""
        namen = {"packung": "Packungsgröße", "einheit": "Einheit", "wirkstoff": "Wirkstoff", "staerke": "Stärke",
                 "zweck": "Anwendungsgebiet", "pzn": "PZN"}
        uebernommen = []
        if werte.get("name") and re.fullmatch(r"(PZN|EAN) \d{8,14}", a.get("name") or ""):  # nur der vorläufige Name
            a["name"] = L.txt(werte["name"], 80)
            uebernommen.append("Name")
            if werte.get("art") and werte["art"] != a.get("art"):
                a["art"] = werte["art"]
                uebernommen.append("Kategorie")
        for feld in ("packung", "wirkstoff", "staerke", "zweck"):
            if werte.get(feld) and werte[feld] != a.get(feld):
                a[feld] = werte[feld]
                uebernommen.append(namen[feld])
        if werte.get("packung") and werte.get("einheit") and not L.zahl(a.get("bestand")) and \
                werte["einheit"] != a.get("einheit"):
            a["einheit"] = werte["einheit"]  # nur, solange noch nichts im Bestand ist
            uebernommen.append(namen["einheit"])
        neue = [x for x in werte.get("pzn") or [] if x not in (a.get("pzn") or [])]
        if neue:
            a["pzn"] = [*(a.get("pzn") or []), *neue][:10]
            uebernommen.append(namen["pzn"])
        return uebernommen

    async def _dienst_claude_antwort(self, p: dict[str, Any]) -> dict[str, Any]:
        """peBs Assistent: Claudes Antwort zu einer nachgeschlagenen PZN – eintragen, was gefunden wurde."""
        a = self._artikel(p.get("ziel"))
        n = (a or {}).get("nachschlagen") or {}
        if a is None or n.get("status") not in ("laeuft", "fehler"):
            return {"ok": False, "fehler": "Zu diesem Artikel wird nichts nachgeschlagen."}
        jetzt = dt_util.now()
        werte = L.antwort_werte(p.get("antwort"))
        nach = "pzn" if a.get("pzn") else "ean"  # wonach gefragt war
        berichtigt = ""
        if nach == "ean" and werte.get("name") and (neu := next((e for e in werte.get("ean") or [] if L.ean_verlesen(a["ean"][0], e)), "")):
            a["ean"] = [neu, *(e for e in a["ean"][1:] if e != neu)]  # ab 1.8.1: verlesene Ziffer berichtigt
            berichtigt = f"EAN berichtigt auf {neu}"
        falsch = bool(werte.get(nach)) and not set(werte[nach]) & set(a.get(nach) or [])
        if falsch or not werte.get("name"):
            n.update(status="nicht_gefunden", seit=L.iso(jetzt),
                     text=f"Claude fand eine andere {nach.upper()} – nichts übernommen." if falsch else
                          f"Claude hat zu dieser {nach.upper()} nichts Sicheres gefunden – bitte Name und Packungsgröße eintragen.")
            return {"ok": True, "text": n["text"]}
        if nach == "pzn":
            werte.pop("pzn", None)
        for feld in ("packung", "wirkstoff", "staerke", "zweck"):
            if a.get(feld):  # inzwischen von Hand eingetragen – bleibt
                werte.pop(feld, None)
        uebernommen = self._angaben_uebernehmen(a, werte)
        if berichtigt:
            uebernommen.append(berichtigt)
        if n.get("packung_buchen") and a.get("packung") and not a.get("bestand_entity") and not a.get("bestand") \
                and L.gefuehrt(a):
            self._buchen(a, float(a["packung"]), "anfang", jetzt=jetzt, quelle="karte", text="Anfangsbestand: 1 Packung")
            uebernommen.append("Bestand (1 Packung)")
        a["geaendert"] = L.iso(jetzt)
        a["nachschlagen"] = {"status": "fertig", "seit": L.iso(jetzt),
                             "text": f"Von Claude eingetragen: {', '.join(uebernommen)}. Bitte mit der Packung vergleichen."}
        return {"ok": True, "text": f"{self._mit_person(a)}: {', '.join(uebernommen)} eingetragen."}

    async def _dienst_buchen(self, p: dict[str, Any]) -> dict[str, Any]:
        a = self._artikel(p.get("artikel"))
        if a is None:
            return {"ok": False, "fehler": "Diesen Artikel gibt es nicht (mehr)."}
        if a.get("bestand_entity"):
            return {"ok": False, "fehler": f"Der Bestand kommt aus {a['bestand_entity']} – bitte dort ändern."}
        art = str(p.get("art") or "zugang").strip().lower()
        if not L.gefuehrt(a) and not (art == "verbraucht" and p.get("um")):  # „Eingenommen“ bleibt als Vermerk
            return {"ok": False, "fehler": OHNE_FEHLER.format(name=a["name"])}
        jetzt = dt_util.now()
        text = L.txt(p.get("text"), 120)
        vorher = float(a.get("bestand") or 0)
        if art == "zugang":
            menge, fehler = L.zugang_menge(a, menge=p.get("menge"), packungen=p.get("packungen"), teile=p.get("teile"))
            if menge is None:
                return {"ok": False, "fehler": fehler}
            if not text and p.get("teile") not in (None, ""):  # ab 1.22.0: so festhalten, wie es eingetragen wurde
                text = "Zugang: " + L.eingabe_text(a, menge=p.get("menge"), packungen=p.get("packungen"), teile=p.get("teile"))
            serie = L.txt(p.get("seriennummer"), 20)
            if serie and serie in self.daten["serien"]:
                return {"ok": False, "fehler": "Diese Packung ist schon gebucht (gleiche Seriennummer)."}
            quelle = "scan" if serie or p.get("charge") else "karte"
            b = self._buchen(a, menge, "zugang", jetzt=jetzt, quelle=quelle, text=text or "Zugang",
                             verfall=L.datum_iso(p.get("verfall")), charge=L.txt(p.get("charge"), 20),
                             seriennummer=serie)
            L.verfall_setzen(a, p.get("verfall"), vorher)
            if serie:
                self.daten["serien"][serie] = {"artikel": a["id"], "z": L.iso(jetzt), "buchung": b["id"]}
            for pzn in L.pzn_liste(p.get("pzn")):
                if pzn not in a.setdefault("pzn", []):
                    a["pzn"].append(pzn)
            for ean in L.ean_liste(p.get("ean")):
                if ean not in a.setdefault("ean", []):
                    a["ean"].append(ean)
        elif art == "verbraucht":
            menge = L.zahl(p.get("menge"), minimum=0, maximum=100000)
            if not menge:
                return {"ok": False, "fehler": "Bitte die verbrauchte Menge eintragen."}
            um, grund, mehr = None, "", {}
            if p.get("um"):  # Einnahme nach Bedarf mit Uhrzeit (ab 1.9.0)
                um, fehler = L.um_lesen(p["um"], jetzt=jetzt)
                if um is None:
                    return {"ok": False, "fehler": fehler}
                grund = L.grund_merken(self.daten["gruende"], p.get("grund"), jetzt)
                text = text or L.eingenommen_text(um, grund)
            elif p.get("am") or p.get("zu"):  # ab 1.41.0: wann es wirklich war, auf Wunsch zusammen mit einem Wechsel
                am, wechsel, fehler = self._zeit_oder_wechsel(p, jetzt)
                if am is None:
                    return {"ok": False, "fehler": fehler}
                mehr = {"wann": L.iso(am), "wann_art": "hand", "zu": wechsel["id"] if wechsel else ""}
                if wechsel and not text and (geber := self._artikel(wechsel.get("artikel"))):
                    text = f"Mit Wechsel von {geber['name']}"
            zaehlung = L.gezaehlt_seit(self.daten["buchungen"], a["id"], um or (am if mehr else None))
            if zaehlung is not None and L.gefuehrt(a):
                mehr |= {"ohne": True, "vor_zaehlung": True}
            b = self._buchen(a, -menge, "verbraucht", jetzt=jetzt, quelle="karte", text=text or "Verbraucht",
                             um=L.iso(um) if um else "", grund=grund, **mehr)
            if zaehlung is not None and L.gefuehrt(a):
                return {"ok": True, "buchung": b["id"], "bestand": a["bestand"],
                        "hinweis": f"Eingetragen, aber nicht abgebucht: Danach wurde gezählt ({self._wann_text(zaehlung, jetzt)}) "
                                   "– die Menge steckt schon im gezählten Bestand."}
        elif art in ("bestand", "korrektur"):
            gezaehlt_als = ""
            if art == "bestand" and any(p.get(k) not in (None, "") for k in ("packungen", "teile")):
                # ab 1.22.0: gezählt in Packungen und Teilstücken (z. B. Flaschen) – gerechnet wird in der Einheit
                neu, fehler = L.menge_summe(a, menge=p.get("menge"), packungen=p.get("packungen"), teile=p.get("teile"))
                if neu is None:
                    return {"ok": False, "fehler": fehler}
                gezaehlt_als = L.eingabe_text(a, menge=p.get("menge"), packungen=p.get("packungen"), teile=p.get("teile"))
            else:
                neu = L.zahl(p.get("menge"), minimum=0 if art == "bestand" else -100000, maximum=1000000)
            if neu is None:
                return {"ok": False, "fehler": "Bitte die Menge eintragen."}
            delta = round(neu - vorher, 3) if art == "bestand" else neu
            if not delta:
                return {"ok": True, "buchung": "", "bestand": vorher, "hinweis": "Bestand stimmt schon."}
            gezaehlt = f"Gezählt: {L.menge_text(vorher + delta, a.get('einheit'))}"
            if gezaehlt_als and gezaehlt_als != L.menge_text(vorher + delta, a.get("einheit")):
                gezaehlt += f" ({gezaehlt_als})"
            b = self._buchen(a, delta, "korrektur", jetzt=jetzt, quelle="karte", gezaehlt=art == "bestand" or "",
                             text=text or (gezaehlt if art == "bestand" else "Korrektur"))
        else:
            return {"ok": False, "fehler": "Unbekannte Buchungsart (zugang, verbraucht, bestand, korrektur)."}
        return {"ok": True, "buchung": b["id"], "bestand": a["bestand"]}

    async def _dienst_einnahme(self, p: dict[str, Any]) -> dict[str, Any]:
        status = str(p.get("status") or "").strip().lower()
        jetzt = dt_util.now()
        gruppen: set[str] = set()
        if status == "spaeter":
            minuten = int(L.zahl(p.get("minuten"), minimum=1, maximum=720) or self.einst.get("spaeter_min") or 15)
            for _k, e, _a in self._gruppe_eintraege(str(p.get("gruppe") or "")):
                if e.get("status") == "auto":
                    e["erinnern"] = L.iso(jetzt + timedelta(minutes=minuten))
            return {"ok": True}
        keys = p.get("keys") or ([p["key"]] if p.get("key") else [])
        if p.get("gruppe"):
            keys = [k for k, e, _a in self._gruppe_eintraege(str(p["gruppe"])) if e.get("status") == "auto"]
        if not isinstance(keys, list) or not keys:
            return {"ok": False, "fehler": "Welche Einnahme? (key, keys oder gruppe)"}
        fehler = []
        for key in keys[:50]:
            ok, f = self._einnahme_setzen(str(key), status, jetzt=jetzt, quelle="karte", um=p.get("um"))
            if not ok:
                fehler.append(f)
            teile = L.schluessel_lesen(str(key))
            a = self.daten["artikel"].get(teile[0]) if teile else None
            if a and teile:
                gruppen.add(f"{teile[1]}|{teile[2]}|{a.get('person') or '-'}")
        await self._push_aufraeumen(gruppen)
        return {"ok": not fehler, "fehler": " ".join(sorted(set(fehler)))} if fehler else {"ok": True}

    async def _dienst_wechsel(self, p: dict[str, Any]) -> dict[str, Any]:
        a = self._artikel(p.get("artikel"))
        if a is None or (a.get("verbrauch") or {}).get("art") != "intervall":
            return {"ok": False, "fehler": "Diesen Artikel mit Wechsel gibt es nicht (mehr)."}
        jetzt = dt_util.now()
        am = L.zeitpunkt(p.get("am"), jetzt.tzinfo) if p.get("am") else None
        hinweis = self._wechsel_setzen(a, jetzt=jetzt, quelle="karte", am=am)
        await self._push_weg(f"pebsmed_w_{a['id']}")
        return {"ok": True, "hinweis": hinweis}

    async def _dienst_wechsel_aendern(self, p: dict[str, Any]) -> dict[str, Any]:
        """Zeit eines gebuchten Wechsels berichtigen (ab 1.35.0) – der Bestand bleibt."""
        b = next((x for x in self.daten["buchungen"] if x["id"] == str(p.get("buchung") or "")), None)
        a = self._artikel(b.get("artikel")) if b else None
        if b is None or a is None:
            return {"ok": False, "fehler": "Diesen Wechsel gibt es nicht (mehr)."}
        jetzt = dt_util.now()
        am = L.zeitpunkt(p.get("am"), jetzt.tzinfo) if p.get("am") else None
        fehler = L.wechsel_zeit_aendern(a, self.daten["buchungen"], b["id"], am, jetzt)
        if fehler:
            return {"ok": False, "fehler": fehler}
        return {"ok": True, "hinweis": f"Wechsel jetzt am {am:%d.%m. %H:%M} – nächster Wechsel zählt ab dem letzten."}

    # ------------------------------------------------------------ Einträge im Verlauf ändern (ab 1.41.0)

    def _wann_text(self, b: dict[str, Any], jetzt: datetime) -> str:
        zp = L.eintrag_zeit(b, jetzt.tzinfo)
        return f"{zp:%d.%m. %H:%M}" if zp else "?"

    def _zeit_oder_wechsel(self, p: dict[str, Any], jetzt: datetime) -> tuple[datetime | None, dict[str, Any] | None, str]:
        """Zeitpunkt aus `am` oder von dem Wechsel, zu dem der Verbrauch gehört (`zu`) → (Zeit, Wechsel, Fehler)"""
        if p.get("zu"):
            w = next((x for x in self.daten["buchungen"] if x["id"] == str(p["zu"])), None)
            if w is None or w.get("art") != "wechsel" or w.get("storniert"):
                return None, None, "Diesen Wechsel gibt es nicht (mehr)."
            return L.wechsel_zeit(w, jetzt.tzinfo), w, ""
        am = L.zeitpunkt(p.get("am"), jetzt.tzinfo)
        fehler = L.eintrag_zeit_pruefen(am, jetzt)
        return (None, None, fehler) if fehler else (am, None, "")

    async def _dienst_eintrag_aendern(self, p: dict[str, Any]) -> dict[str, Any]:
        """Eine Zeile aus dem Verlauf ändern oder löschen: Tag und Uhrzeit, Menge, Status, Grund, Notiz, Verfall. Nur
        mitgeschickte Felder ändern sich. `eintrag` = Kennung der Buchung oder Schlüssel der Einnahme."""
        kennung = str(p.get("eintrag") or "").strip()
        jetzt = dt_util.now()
        if L.schluessel_lesen(kennung) is None:
            b = next((x for x in self.daten["buchungen"] if x["id"] == kennung), None)
            if b is None:
                return {"ok": False, "fehler": "Diesen Eintrag gibt es nicht (mehr)."}
            if not b.get("einnahme"):
                return self._buchung_aendern(b, p, jetzt)
            kennung = b["einnahme"]  # Buchung einer Einnahme laut Plan: geändert wird die Einnahme
        return await self._einnahme_aendern(kennung, p, jetzt)

    async def _einnahme_aendern(self, key: str, p: dict[str, Any], jetzt: datetime) -> dict[str, Any]:
        teile = L.schluessel_lesen(key)
        a = self.daten["artikel"].get(teile[0]) if teile else None
        e = self.daten["einnahmen"].get(key)
        if a is None or e is None or teile is None:
            return {"ok": False, "fehler": "Diese Einnahme gibt es nicht (mehr)."}
        if p.get("loeschen"):
            return {"ok": False, "fehler": "Eine Einnahme laut Plan lässt sich nicht löschen – „Nicht genommen“ nimmt sie "
                                           "zurück, die Menge kommt dann wieder in den Bestand."}
        status = {"auto": "zuruecksetzen"}.get(str(p.get("status") or "").strip().lower(), str(p.get("status") or "").strip().lower())
        if status not in ("", "genommen", "nicht", "zuruecksetzen"):
            return {"ok": False, "fehler": "Unbekannter Status (genommen, nicht, auto)."}
        am = p.get("am") if status in ("", "genommen") else None
        if am:
            status = "genommen"
            h, mi = (int(x) for x in teile[2].split(":"))
            geplant = datetime.combine(date.fromisoformat(teile[1]), time(h, mi), tzinfo=jetzt.tzinfo)
            zeit, fehler = L.um_lesen(am, jetzt=jetzt, geplant=geplant, spanne=L.AENDERN_SPANNE)
            if zeit is None:
                return {"ok": False, "fehler": fehler}
        menge = None
        if p.get("menge") not in (None, ""):
            menge = L.zahl(p["menge"], minimum=0, maximum=100000)
            if not menge:
                return {"ok": False, "fehler": "Bitte eine Menge größer als 0 eintragen – sonst „Nicht genommen“ wählen."}
        vorher = float(a.get("bestand") or 0)
        if menge is not None and menge != float(e.get("menge") or 0):
            b = next((x for x in reversed(self.daten["buchungen"]) if x.get("einnahme") == key and x.get("art") == "einnahme"
                      and not x.get("storniert")), None)
            if b is not None and ABGEBUCHT.get(e.get("status"), False):
                L.menge_aendern(a, self.daten["buchungen"], b, -menge)
                b["geaendert"] = L.iso(jetzt)
            e["menge"] = menge
        if status:
            ok, fehler = self._einnahme_setzen(key, status, jetzt=jetzt, quelle="karte", um=am or None,
                                               spanne=L.AENDERN_SPANNE)
            if not ok:
                return {"ok": False, "fehler": fehler}
        if "grund" in p:
            e["grund"] = L.grund_merken(self.daten["gruende"], p["grund"], jetzt)
        if "notiz" in p:
            e["notiz"] = L.txt(p["notiz"], 120)
        e["geaendert"] = L.iso(jetzt)
        await self._push_aufraeumen({f"{teile[1]}|{teile[2]}|{a.get('person') or '-'}"})
        return {"ok": True, "bestand": a.get("bestand"), "hinweis": self._geaendert_text(a, vorher)}

    def _geaendert_text(self, a: dict[str, Any], vorher: float, wort: str = "Geändert") -> str:
        neu = float(a.get("bestand") or 0)
        if not L.gefuehrt(a) or a.get("bestand_entity"):
            return f"{wort}."
        return f"{wort} – Bestand {'bleibt' if neu == vorher else 'jetzt'} {L.menge_text(neu, a.get('einheit'))}."

    def _buchung_aendern(self, b: dict[str, Any], p: dict[str, Any], jetzt: datetime) -> dict[str, Any]:
        a = self._artikel(b.get("artikel"))
        art = b.get("art")
        if a is None or b.get("storniert") or art in ("rueckgaengig", "nicht_genommen", "einnahme"):
            return {"ok": False, "fehler": "Dieser Eintrag ist schon zurückgenommen oder gehört zu einem entfernten Artikel."}
        vorher = float(a.get("bestand") or 0)
        buchungen = self.daten["buchungen"]
        if p.get("loeschen"):
            zaehlung = L.gezaehlt_danach(buchungen, b)
            self._zuruecknehmen(b, a, jetzt, "Gelöscht")
            text = self._geaendert_text(a, vorher, "Gelöscht")
            if zaehlung is not None and not b.get("ohne"):
                text += f" Danach wurde gezählt ({self._wann_text(zaehlung, jetzt)}), deshalb bleibt der gezählte Bestand."
            return {"ok": True, "bestand": a.get("bestand"), "hinweis": text}
        # erst alles prüfen, dann ändern
        neu = None
        if p.get("bestand") not in (None, ""):
            ziel = L.zahl(p["bestand"], minimum=0, maximum=1000000)
            if art != "korrektur" or ziel is None:
                return {"ok": False, "fehler": "Bitte den gezählten Bestand als Zahl eintragen."}
            neu = round(float(b.get("menge") or 0) + ziel - float(b.get("bestand") or 0), 3)
        elif p.get("menge") not in (None, ""):
            m = L.zahl(p["menge"], minimum=0, maximum=1000000)
            if not m:
                return {"ok": False, "fehler": "Bitte eine Menge größer als 0 eintragen – zum Entfernen gibt es „Löschen“."}
            neu = m if float(b.get("menge") or 0) > 0 else -m
        am, wechsel, tag = None, None, ""
        if art in ("taeglich", "sensor") and p.get("am"):  # gilt für einen ganzen Tag
            tag = L.datum_iso(str(p["am"])[:10])
            if not tag or tag > jetzt.date().isoformat():
                return {"ok": False, "fehler": "Bitte einen Tag eintragen, der nicht in der Zukunft liegt."}
        elif p.get("am") or (p.get("zu") and art in ("verbraucht", "folge")):
            am, wechsel, fehler = self._zeit_oder_wechsel(p if art in ("verbraucht", "folge") else {"am": p.get("am")}, jetzt)
            if am is None:
                return {"ok": False, "fehler": fehler}
        alt = L.eintrag_zeit(b, jetzt.tzinfo)
        if am is not None and art == "wechsel":
            if fehler := L.wechsel_zeit_aendern(a, buchungen, b["id"], am, jetzt):
                return {"ok": False, "fehler": fehler}
        elif am is not None:
            L.eintrag_zeit_aendern(b, am, jetzt)
        if tag:
            b["tag"] = tag
        if wechsel is not None:
            b["zu"] = wechsel["id"]  # wird der Wechsel zurückgenommen oder verschoben, geht der Verbrauch mit
        if neu is not None and neu != float(b.get("menge") or 0):
            L.menge_aendern(a, buchungen, b, neu)
            if p.get("bestand") not in (None, ""):
                b["text"], b["gezaehlt"] = f"Gezählt: {L.menge_text(b['bestand'], a.get('einheit'))}", True
            elif str(b.get("text") or "").startswith(("Zugang: ", "Anfangsbestand: ")):  # die Umrechnung stimmt nicht mehr
                b["text"] = str(b["text"]).split(":")[0]
        if "notiz" in p:
            L.notiz_setzen(b, p["notiz"])
        if "grund" in p and b.get("um"):
            b["grund"] = L.grund_merken(self.daten["gruende"], p["grund"], jetzt)
            if str(b.get("text") or "").startswith("Eingenommen "):
                b["text"] = L.eingenommen_text(L.zeitpunkt(b["um"], jetzt.tzinfo), b["grund"])
        if "verfall" in p and art in L.ZUGANG_ARTEN:
            bisher, verfall = b.get("verfall") or "", L.datum_iso(p["verfall"])
            b["verfall"] = verfall
            if (a.get("verfall") or "") == bisher or (verfall and verfall < (a.get("verfall") or "")):
                a["verfall"] = verfall
        b["geaendert"] = L.iso(jetzt)
        text = self._geaendert_text(a, vorher)
        if am is not None and alt is not None and not L.gezaehlt(b) and not b.get("ohne") and L.gefuehrt(a) and \
                (z := L.gezaehlt_seit(buchungen, a["id"], min(alt, am), max(alt, am))) is not None:
            text += (f" Zwischen alter und neuer Zeit wurde gezählt ({self._wann_text(z, jetzt)}). Stimmt der Bestand nicht, "
                     "am Artikel unter „Gezählt“ berichtigen.")
        return {"ok": True, "bestand": a.get("bestand"), "hinweis": text}

    async def _dienst_bestellt(self, p: dict[str, Any]) -> dict[str, Any]:
        a = self._artikel(p.get("artikel"))
        if a is None:
            return {"ok": False, "fehler": "Diesen Artikel gibt es nicht (mehr)."}
        a["bestellt"] = L.iso(dt_util.now()) if p.get("bestellt", True) else ""
        return {"ok": True}

    async def _dienst_rezept(self, p: dict[str, Any]) -> dict[str, Any]:
        """peBs Assistent: Rezept eingelöst (status eingeloest) bzw. doch nicht (status offen)."""
        rid = L.txt(p.get("id"), 40)
        status = str(p.get("status") or "eingeloest").strip().lower()
        if not rid:
            return {"ok": False, "fehler": "Kennung des Rezepts fehlt."}
        d = self.daten
        jetzt = dt_util.now()
        eintrag = d["rezepte"].get(rid)
        if status == "offen":
            if not eintrag:
                return {"ok": True, "gebucht": False, "text": ""}
            text = ""
            b = next((x for x in d["buchungen"] if x["id"] == eintrag.get("buchung")), None)
            a = self._artikel(eintrag.get("artikel"))
            if b and a and not b.get("storniert"):
                r = self._storno(b, a, jetzt=jetzt, quelle="rezept", text="Rezept wieder offen – Zugang zurück")
                text = f"Zugang zurückgenommen: {L.menge_text(-r['menge'], a.get('einheit'))} {a['name']}" if r["menge"] else \
                    f"Zugang zurückgenommen: {a['name']} – der Bestand bleibt, weil danach gezählt wurde"
            if eintrag.get("pruefen"):
                d["pruefen"].pop(eintrag["pruefen"], None)
            d["rezepte"].pop(rid, None)
            return {"ok": True, "gebucht": False, "text": text}
        if status != "eingeloest":
            return {"ok": False, "fehler": "Unbekannter Status (eingeloest, offen)."}
        if eintrag:
            return {"ok": True, "gebucht": bool(eintrag.get("buchung")), "text": eintrag.get("text") or "",
                    "artikel": eintrag.get("artikel") or ""}
        rezept = {k: L.txt(p.get(k), 200) for k in ("medikament", "menge", "fuer", "pzn", "art", "dosierung")}
        if not rezept["medikament"]:
            return {"ok": False, "fehler": "Zum Rezept fehlt das Medikament."}
        beleg = L.beleg_felder(p)  # ab 1.37.0: das Dokument, aus dem das Rezept stammt
        z = L.rezept_zuordnen(rezept, self._aktive(), self._personen())
        a = self._artikel(z["artikel"])
        if a is not None and not L.gefuehrt(a):
            text = f"{a['name']}: nicht bestandsgeführt – nichts gebucht."
            d["rezepte"][rid] = {"artikel": a["id"], "z": L.iso(jetzt), "text": text}
            return {"ok": True, "gebucht": False, "text": text, "artikel": a["id"]}
        if a is not None and a.get("bestand_entity"):
            text = f"{a['name']}: Bestand kommt aus {a['bestand_entity']} – nichts gebucht."
            d["rezepte"][rid] = {"artikel": a["id"], "z": L.iso(jetzt), "text": text}
            return {"ok": True, "gebucht": False, "text": text, "artikel": a["id"]}
        if z["sicher"] and a is not None:
            b = self._buchen(a, z["menge"], "rezept", jetzt=jetzt, quelle="rezept", rezept=rid,
                             text=f"Rezept eingelöst: {rezept['medikament']}"[:120])
            name = self._person_name(a.get("person") or "")
            text = f"Im Bestand: +{L.menge_text(z['menge'], a.get('einheit'))} {a['name']}" + \
                (f" ({name})" if name else "")
            d["rezepte"][rid] = {"buchung": b["id"], "artikel": a["id"], "menge": z["menge"], "z": L.iso(jetzt),
                                 "text": text}
            return {"ok": True, "gebucht": True, "text": text, "artikel": a["id"]}
        pr = {"id": L.neue_id("p"), "art": "rezept", "z": L.iso(jetzt), "rezept": rid, **rezept,
              "vorschlag": {"artikel": z["artikel"], "menge": z["menge"]}, "vorschlaege": z["vorschlaege"],
              "person": z["person"], **beleg}
        d["pruefen"][pr["id"]] = pr
        text = "In peBs Medikamente zuordnen: " + ("Menge prüfen" if a is not None else "welcher Artikel?")
        d["rezepte"][rid] = {"pruefen": pr["id"], "z": L.iso(jetzt), "text": text}
        return {"ok": True, "gebucht": False, "text": text, "pruefen": pr["id"]}

    async def _dienst_pruefen(self, p: dict[str, Any]) -> dict[str, Any]:
        """Karte: eingelöstes Rezept, das nicht sicher zuzuordnen war, buchen oder verwerfen."""
        d = self.daten
        pr = d["pruefen"].get(str(p.get("id") or ""))
        if pr is None:
            return {"ok": False, "fehler": "Diesen Eintrag gibt es nicht (mehr)."}
        aktion = str(p.get("aktion") or "buchen").strip().lower()
        jetzt = dt_util.now()
        if aktion == "verwerfen":
            d["pruefen"].pop(pr["id"], None)
            if pr.get("rezept") in d["rezepte"]:
                d["rezepte"][pr["rezept"]] = {"z": L.iso(jetzt), "text": "In peBs Medikamente verworfen.",
                                              "verworfen": True}
            return {"ok": True}
        if aktion != "buchen":
            return {"ok": False, "fehler": "Unbekannte Aktion (buchen, verwerfen)."}
        a = self._artikel(p.get("artikel") or (pr.get("vorschlag") or {}).get("artikel"))
        if a is None:
            return {"ok": False, "fehler": "Bitte einen Artikel wählen."}
        if not L.gefuehrt(a):
            return {"ok": False, "fehler": OHNE_FEHLER.format(name=a["name"])}
        if a.get("bestand_entity"):
            return {"ok": False, "fehler": f"Der Bestand kommt aus {a['bestand_entity']} – bitte dort buchen."}
        menge = L.zahl(p.get("menge"), minimum=0, maximum=1000000)
        if not menge:
            menge = L.menge_umrechnen(L.menge_lesen(pr.get("menge") or pr.get("medikament")), a)
        if not menge:
            return {"ok": False, "fehler": "Bitte die Menge eintragen."}
        b = self._buchen(a, menge, "rezept", jetzt=jetzt, quelle="rezept", rezept=pr.get("rezept") or "",
                         text=f"Rezept eingelöst: {pr.get('medikament') or ''}"[:120])
        for pzn in L.pzn_liste(pr.get("pzn")):
            if pzn not in a.setdefault("pzn", []):
                a["pzn"].append(pzn)
        name = self._person_name(a.get("person") or "")
        text = f"Im Bestand: +{L.menge_text(menge, a.get('einheit'))} {a['name']}" + (f" ({name})" if name else "")
        if pr.get("rezept"):
            d["rezepte"][pr["rezept"]] = {"buchung": b["id"], "artikel": a["id"], "menge": menge,
                                          "z": L.iso(jetzt), "text": text}
        d["pruefen"].pop(pr["id"], None)
        return {"ok": True, "buchung": b["id"], "text": text}

    async def _dienst_scan(self, p: dict[str, Any]) -> dict[str, Any]:
        """Karte: gelesenen Code einer Packung auswerten → PZN, Verfall, Charge, passende Artikel, schon gebucht?"""
        code = L.code_lesen(p.get("text"))
        if not code["pzn"] and not code["verfall"] and not L.ean_sauber(code["gtin"]):
            return {"ok": False, "fehler": "Im Code steht keine PZN oder EAN – bitte die Angaben von Hand eintragen.",
                    "code": code}
        doppelt = self.daten["serien"].get(code["seriennummer"]) if code["seriennummer"] else None
        return {"ok": True, "code": code, "treffer": L.scan_zuordnen(code, list(self.daten["artikel"].values())),
                "doppelt": doppelt or None}

    # ------------------------------------------------------------ Packungsfotos aus dem peBs Assistenten (ab 1.4.0)

    async def _dienst_packung(self, p: dict[str, Any]) -> dict[str, Any]:
        """peBs Assistent: Angaben von einem Packungsfoto. Gebucht wird nichts – daraus wird ein Vorschlag, den man im
        Assistenten unter „Zu entscheiden“ bestätigt. Mehrere Fotos derselben Packung werden ein Vorschlag."""
        d = self.daten["packungen"]
        dok = L.txt(p.get("dokument"), 40)
        angaben, fehler = L.packung_pruefen(p.get("packung"))
        if not dok or angaben is None:
            return {"ok": False, "fehler": fehler or "Kennung des Dokuments fehlt."}
        jetzt = dt_util.now()
        foto = {"dokument": dok, "titel": L.txt(p.get("titel"), 120),
                "paperless_id": int(L.zahl(p.get("paperless_id"), minimum=1) or 0) or None}
        da = next((x for x in d.values() if any(f["dokument"] == dok for f in x["fotos"])), None)
        if da is not None and da.get("dexcom") and da["status"] == "gebucht":  # neu ausgewertet: Fehlendes ergänzen
            L.packung_ergaenzen(da["packung"], angaben)
            await self._dexcom_eintragen(da, da["dexcom"]["id"], jetzt)
        if da is not None and da["status"] not in ("offen", "wartet"):
            return {"ok": True, "offen": False, "eintrag": da["id"], "text": da.get("text") or "Schon entschieden."}
        zp = L.zeitpunkt(p.get("hochgeladen"), jetzt.tzinfo) or jetzt
        if da is None:
            serie = angaben["seriennummer"]
            if serie and serie in self.daten["serien"]:
                return {"ok": True, "offen": False, "text": "Diese Packung ist schon gebucht (gleiche Seriennummer)."}
            da = next((x for x in d.values() if x["status"] in ("offen", "wartet") and L.gleiche_packung(x["packung"], angaben) and
                       abs((L.zeitpunkt(x["hochgeladen"], jetzt.tzinfo) or jetzt) - zp) <= timedelta(
                           minutes=L.PACKUNG_FENSTER_MIN)), None)
            if da is not None:
                da["fotos"].append(foto)
                L.packung_ergaenzen(da["packung"], angaben)
        elif len(da["fotos"]) == 1:  # neu ausgewertet
            da.update(packung=angaben, fotos=[foto])
        else:
            L.packung_ergaenzen(da["packung"], angaben)
        if da is None:
            da = {"id": L.neue_id("f"), "z": L.iso(jetzt), "hochgeladen": L.iso(zp), "status": "offen",
                  "packung": angaben, "fotos": [foto]}
            d[da["id"]] = da
        await self._packung_dexcom(da, jetzt)
        if da["status"] != "offen":
            return {"ok": True, "offen": False, "eintrag": da["id"], "text": da["text"]}
        return {"ok": True, "offen": True, "eintrag": da["id"], "text": "Packung erkannt – unter „Zu entscheiden“ bestätigen."}

    # ------------------------------------------------------------ Dexcom-Etiketten (ab 1.16.0)

    def _dexcom_art(self, x: dict[str, Any]) -> str:
        """„sensor“ oder „transmitter“, wenn das Foto zum Dexcom-Teil gehört (nicht zu einem eigenen Artikel und nicht
        zu einer anderen Person)."""
        kern = self.dexcom.kern if self.dexcom is not None else None
        if kern is None:
            return ""
        p = x["packung"]
        person = L.person_finden(p.get("fuer"), self._personen())
        eigene = {a.get("person") or "" for a in self._aktive() if a.get("bestand_entity") == "sensor.dexcom_bestand"}
        if person and eigene and person not in eigene:
            return ""
        if any(not self.daten["artikel"][i].get("bestand_entity") for i in L.packung_artikel(p, self._aktive(), person)):
            return ""
        return DP.erkennen(p, kern.daten)

    async def _packung_dexcom(self, x: dict[str, Any], jetzt: datetime) -> bool:
        """Etikett von selbst beim passenden Sensor bzw. Transmitter eintragen. Noch keiner da (Foto vor dem Setzen):
        warten; erst danach fragen."""
        if x["status"] not in ("offen", "wartet") or x.get("dexcom_frage"):
            return False
        art = self._dexcom_art(x)
        if not art:
            if x["status"] == "wartet":  # Dexcom-Teil inzwischen ausgeschaltet
                x["status"] = "offen"
                return True
            return False
        daten = self.dexcom.kern.daten
        hoch = L.zeitpunkt(x["hochgeladen"], jetzt.tzinfo) or jetzt
        ziel = DP.sensor_finden(daten, x["packung"], hoch, jetzt.tzinfo) if art == "sensor" else \
            DP.transmitter_finden(daten, x["packung"])
        if ziel is not None:
            r = await self._dexcom_eintragen(x, ziel["id"], jetzt)
            if not r["ok"]:
                x.update(status="offen", dexcom_frage=True)
            return True
        if jetzt - hoch > DP.FENSTER:
            if art == "transmitter":  # nichts zu entscheiden: Der Vorrat zählt über die Lieferungen
                x.update(status="verworfen", entschieden=L.iso(jetzt),
                         text="Dexcom-Transmitter – der Vorrat zählt über die Lieferungen, nichts eingetragen.")
            else:
                x.update(status="offen", dexcom_frage=True)
            return True
        if x["status"] == "wartet":
            return False
        x.update(status="wartet", text="Dexcom-Etikett erkannt – wird beim nächsten gesetzten Sensor eingetragen."
                 if art == "sensor" else "Dexcom-Transmitter erkannt – wird eingetragen, sobald er in Betrieb ist.")
        return True

    async def _dexcom_eintragen(self, x: dict[str, Any], ziel: str, jetzt: datetime) -> dict[str, Any]:
        """Leere Felder beim Sensor (s…) bzw. Transmitter (t…) füllen – nichts überschreiben, der Bestand bleibt gleich."""
        kern = self.dexcom.kern if self.dexcom is not None else None
        art = "transmitter" if ziel.startswith("t") else "sensor"
        alt = next((s for s in kern.daten["transmitter" if art == "transmitter" else "sensoren"] if s["id"] == ziel),
                   None) if kern is not None else None
        if alt is None:
            return {"ok": False, "fehler": "Diesen Sensor gibt es nicht (mehr)."}
        neu = {k: v for k, v in DP.angaben(x["packung"], art, alt.get("modell")).items() if not alt.get(k)}
        name = DP.sensor_name(alt, jetzt.tzinfo) if art == "sensor" else f"Transmitter {alt.get('sn') or ''}".strip()
        vorher = dict((x.get("dexcom") or {}).get("vorher") or {})
        stand = {k: x.get(k) for k in ("status", "entschieden", "dexcom", "text")}
        for k in neu:
            vorher.setdefault(k, alt.get(k) or "")
        if neu and art == "sensor" and alt.get("quelle") == "automatisch":
            vorher.setdefault("quelle", "automatisch")
            neu["quelle"] = "foto"
        lot = x["packung"].get("charge")
        text = f"Etikett beim {name} eingetragen" + (f" (LOT {lot})" if lot else "")
        if not vorher:
            text = f"Etikett steht schon beim {name}"
        # Stand vor dem Aufruf setzen, damit Takt und Dienst dasselbe Foto nicht gleichzeitig eintragen
        x.update(status="gebucht", entschieden=L.iso(jetzt), dexcom={"id": ziel, "vorher": vorher},
                 text=f"{text} – der Bestand bleibt gleich.")
        if neu:
            r = await kern.async_dienst(art, {"id": ziel, **neu})
            if not r.get("ok"):
                x.update(stand)
                return {"ok": False, "fehler": r.get("fehler") or "Nicht eingetragen."}
        x.pop("dexcom_frage", None)
        return {"ok": True, "text": x["text"]}

    async def _dexcom_zuruecknehmen(self, x: dict[str, Any]) -> dict[str, Any]:
        """Eingetragenes wieder leeren – nur, was seitdem niemand geändert hat."""
        kern = self.dexcom.kern if self.dexcom is not None else None
        if kern is None:
            return {"ok": False, "fehler": "Der Dexcom-Teil läuft nicht."}
        ziel, vorher = x["dexcom"]["id"], x["dexcom"]["vorher"]
        art = "transmitter" if ziel.startswith("t") else "sensor"
        da = next((s for s in kern.daten["transmitter" if art == "transmitter" else "sensoren"] if s["id"] == ziel), None)
        if da is None:
            return {"ok": True}
        neu = {**DP.angaben(x["packung"], art, da.get("modell")), "quelle": "foto"}
        felder = {k: v for k, v in vorher.items() if da.get(k) == neu.get(k)}
        return await kern.async_dienst(art, {"id": ziel, **felder}) if felder else {"ok": True}

    def _dexcom_eintrag(self, x: dict[str, Any], jetzt: datetime) -> dict[str, Any]:
        """„Zu entscheiden“: Kein Sensor passt von selbst – nur die Wahl des Sensors, kein Artikel."""
        p = x["packung"]
        sensoren = DP.ohne_etikett(self.dexcom.kern.daten, p) if self._dexcom_art(x) == "sensor" else []
        optionen = [{"wert": "", "name": "Bitte wählen …"}]
        optionen += [{"wert": s["id"], "name": DP.sensor_name(s, jetzt.tzinfo)} for s in sensoren]
        aktionen = [{"key": "eintragen", "name": "Beim Sensor eintragen", "icon": "mdi:needle", "formular": True,
                     "haupt": True}] if sensoren else []
        aktionen.append({"key": "verwerfen", "name": "Keinem Sensor zuordnen", "icon": "mdi:close"})
        return {
            "hinweis": "Dexcom-Etikett: Rund um das Foto wurde kein passender Sensor gesetzt – zu welchem gehört es?\n"
                       "Der Bestand ändert sich dadurch nicht, er zählt gelieferte minus gesetzte Sensoren.",
            "felder": [{"key": "sensor", "name": "Sensor", "typ": "auswahl", "pflicht": True, "wert": "",
                        "optionen": optionen}] if sensoren else [],
            "aktionen": aktionen}

    async def _dienst_verbund_korrektur(self, p: dict[str, Any]) -> dict[str, Any]:
        """Ab 1.12.0 (Vertrag in docs/verbund.md des peBs Assistenten): stand, weg (Packungsfoto verwerfen, eine Buchung
        daraus zurücknehmen, solange das geht), zurueck."""
        dok, pid = str(p.get("dokument") or ""), str(p.get("paperless_id") or "")
        x = next((v for v in self.daten["packungen"].values() if any(
            (dok and f["dokument"] == dok) or (pid and str(f.get("paperless_id") or "") == pid) for f in v["fotos"])), None)
        aktion = str(p.get("aktion") or "stand")
        if aktion == "stand":
            weg = bool(x) and x["status"] == "verworfen"
            return {"ok": True, "name": NAME, "annehmen": "lesen",
                    "lesen_hinweis": "Es zeigt eine Packung (Medikament, Nahrungsergänzung oder Diabetes- und "
                                     "Medizinbedarf). Füll das Feld packung nach packung_anleitung.",
                    "posten": [{"id": x["id"], "titel": x["packung"]["name"], "weg": weg, "weg_text": "Nicht dieser Sensor" if x.get("dexcom") else "Keine Packung",
                                "text": "verworfen" if weg else "wartet unter „Zu entscheiden“" if x["status"] == "offen"
                                else x.get("text") or "gebucht"}] if x else []}
        if x is None:
            return {"ok": False, "fehler": "Dieses Packungsfoto gibt es nicht mehr."}
        jetzt = dt_util.now()
        if aktion == "zurueck":
            if x["status"] == "verworfen":
                self._packung_wieder(x)
            return {"ok": True, "text": "Steht wieder unter „Zu entscheiden“."}
        if aktion != "weg":
            return {"ok": False, "fehler": f"Unbekannte Aktion „{aktion}“."}
        text = "Verworfen – nichts gebucht."
        if x.get("dexcom") and x["status"] == "gebucht":
            r = await self._dexcom_zuruecknehmen(x)
            if not r.get("ok"):
                return r
            x.pop("dexcom", None)
            text = "Zurückgenommen – die Etikett-Daten stehen nicht mehr beim Sensor."
        elif x["status"] == "gebucht":
            if not x.get("buchung"):
                return {"ok": False, "fehler": "Die Packung ist schon im Bestand. Bitte die Buchung in peBs Medikamente im "
                                               "Verlauf zurücknehmen."}
            r = await self._dienst_rueckgaengig({"buchung": x["buchung"]})
            if not r.get("ok"):
                return r
            text = "Verworfen, die Buchung ist zurückgenommen."
        x.update(status="verworfen", entschieden=L.iso(jetzt), text="Im peBs Assistenten zurückgenommen.")
        x.pop("buchung", None)
        return {"ok": True, "text": text}

    def _packung_wieder(self, x: dict[str, Any]) -> None:
        """Verworfenes zurückholen. Dexcom-Etiketten fragen dann nach dem Sensor, statt sich wieder selbst einzutragen."""
        x["status"] = "offen"
        if self._dexcom_art(x):
            x["dexcom_frage"] = True

    def _packung_vorschlag(self, x: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
        """Eindeutig passender Artikel und Person zu einem Vorschlag."""
        p = x["packung"]
        person = L.person_finden(p.get("fuer"), self._personen())
        ids = L.packung_artikel(p, self._aktive(), person)
        if person:
            ids = [i for i in ids if self.daten["artikel"][i].get("person") == person]
        return (self.daten["artikel"][ids[0]] if len(ids) == 1 else None), person

    def _mit_person(self, a: dict[str, Any]) -> str:
        name = self._person_name(a.get("person") or "")
        return a["name"] + (f" ({name})" if name else "")

    def _packung_eintrag(self, x: dict[str, Any], jetzt: datetime) -> dict[str, Any]:
        p = x["packung"]
        a, person = self._packung_vorschlag(x)
        verknuepft = bool(a and a.get("bestand_entity"))
        artikel = [y for y in self._sortiert() if not y.get("bestand_entity")]
        menge = L.packung_menge(p, a)
        einheit = (a or p).get("einheit")
        hinweise = []
        if a and not L.gefuehrt(a):
            hinweise.append(f"{self._mit_person(a)} ist nicht bestandsgeführt – zum Buchen erst unter „Bearbeiten“ "
                            "wieder einschalten.")
        elif verknuepft:
            hinweise.append(f"Der Bestand von {self._mit_person(a)} kommt aus {a['bestand_entity']} – bitte dort buchen.")
        elif a:
            hinweise.append(f"Passt zu {self._mit_person(a)}, im Bestand: {L.menge_text(a.get('bestand') or 0, einheit)}.")
            alt = jetzt - timedelta(days=L.PACKUNG_DOPPELT_TAGE)
            b = next((y for y in reversed(self.daten["buchungen"]) if y.get("artikel") == a["id"] and
                      y.get("art") in ("zugang", "rezept", "anfang") and not y.get("storniert") and
                      (L.zeitpunkt(y.get("z"), jetzt.tzinfo) or jetzt) >= alt), None)
            if b:
                hinweise.append(f"Achtung: Am {L.datum_text(str(b['z'])[:10])} kamen schon "
                                f"{L.menge_text(b['menge'], einheit)} dazu – ist das eine weitere Packung?")
        else:
            hinweise.append("Kein eindeutig passender Artikel – neu anlegen oder einen vorhandenen wählen.")
        if p.get("hinweis"):
            hinweise.append(p["hinweis"])
        tabelle = [{"name": n, "wert": w, "unsicher": bool(p.get("unsicher"))} for n, w in (
            ("Inhalt", f"{p['packungen']} × {L.menge_text(p['packung'], p['einheit'])}" if p.get("packung") else ""),
            ("Haltbar bis", L.datum(p["verfall"]).strftime("%d.%m.%Y") if p.get("verfall") else ""),
            ("Charge", p.get("charge")), ("Sensor-Code", p.get("code")), ("PZN", p.get("pzn")), ("Artikelnummer", p.get("ref")),
            ("Wirkstoff", " ".join(y for y in (p.get("wirkstoff"), p.get("staerke")) if y))) if w]
        optionen = [{"wert": "", "name": "Bitte wählen …"}]
        optionen += [{"wert": f"neu:{k}", "name": f"Neuer Artikel für {v}"}
                     for k, v in sorted(self._personen().items(), key=lambda y: y[1])]
        optionen.append({"wert": "neu:", "name": "Neuer Artikel ohne Person"})
        optionen += [{"wert": y["id"], "name": f"Zu: {self._mit_person(y)}"} for y in artikel]
        gewaehlt = a["id"] if a and not verknuepft else f"neu:{person}" if person else ""
        nur_neu = "nur bei einem neuen Artikel"
        felder = [
            {"key": "artikel", "name": "Artikel", "typ": "auswahl", "pflicht": True, "wert": gewaehlt,
             "optionen": optionen},
            {"key": "menge", "name": f"Menge ({einheit})", "typ": "zahl", "pflicht": True, "wert": menge, "min": 0.01,
             "schritt": 1 if menge is None or float(menge).is_integer() else 0.01,
             "hinweis": "alles zusammen, in der Einheit des Artikels"},
            {"key": "verfall", "name": "Haltbar bis", "typ": "datum", "wert": p.get("verfall") or ""},
            {"key": "name", "name": "Name", "typ": "text", "wert": p["name"], "hinweis": nur_neu},
            {"key": "art", "name": "Kategorie", "typ": "auswahl", "wert": p["art"], "hinweis": nur_neu,
             "optionen": [{"wert": k, "name": v["text"]} for k, v in L.ARTEN.items()]},
            {"key": "einnahme", "name": "Einnahme um", "typ": "text", "wert": "",
             "hinweis": f"{nur_neu}: z. B. 08:00, 20:00 (je 1) – leer = nach Bedarf"},
        ]
        aktionen: list[dict[str, Any]] = []
        if a and not verknuepft and menge:
            aktionen.append({"key": "buchen", "name": f"{L.menge_text(menge, einheit)} zum Bestand buchen",
                             "icon": "mdi:plus", "haupt": True})
            aktionen.append({"key": "eintragen", "name": "Ändern", "icon": "mdi:pencil", "formular": True})
        else:
            aktionen.append({"key": "eintragen", "name": "Zum Bestand buchen" if a and not verknuepft else
                             "Als Artikel anlegen", "icon": "mdi:pill", "formular": True, "haupt": True})
        aktionen.append({"key": "verwerfen", "name": "Verwerfen", "icon": "mdi:close"})
        fotos = x["fotos"]
        aus = {"id": x["id"], "datum": str(x["hochgeladen"])[:10], "titel": p["name"],
               "unter": f"{L.ARTEN[p['art']]['text']} · {len(fotos)} Foto{'s' if len(fotos) != 1 else ''}",
               "hinweis": "\n".join(hinweise), "tabelle": tabelle, "tabelle_titel": "Vom Foto gelesen",
               "dokument": fotos[0]["dokument"], "paperless_id": fotos[0]["paperless_id"],
               "dokumente": [f["paperless_id"] for f in fotos if f["paperless_id"]],
               "felder": felder, "aktionen": aktionen}
        if x.get("dexcom_frage") and self._dexcom_art(x):
            aus.update(self._dexcom_eintrag(x, jetzt))
        if len(fotos) > 1:
            aus["details_titel"] = f"{len(fotos)} Fotos dieser Packung"
            aus["details"] = [{"id": f["dokument"], "titel": f["titel"] or "Foto", "dokument": f["dokument"],
                               "paperless_id": f["paperless_id"]} for f in fotos]
        return aus

    async def _dienst_assistent_offen(self, _p: dict[str, Any]) -> dict[str, Any]:
        """„Zu entscheiden“ im peBs Assistenten: erkannte Packungsfotos."""
        jetzt = dt_util.now()
        alle = sorted(self.daten["packungen"].values(), key=lambda x: x["hochgeladen"], reverse=True)
        alt = jetzt - timedelta(days=30)
        weg = [{"id": x["id"], "datum": str(x["hochgeladen"])[:10], "titel": x["packung"]["name"], "unter": "verworfen",
                "aktionen": [{"key": "wiederherstellen", "name": "Wiederherstellen", "icon": "mdi:restore"}]}
               for x in alle if x["status"] == "verworfen" and
               (L.zeitpunkt(x.get("entschieden"), jetzt.tzinfo) or jetzt) >= alt]
        dexcom_sendungen = await self._dexcom_lieferungen_gruppe()  # ab 1.30.0, steht nach den Packungen
        return {"ok": True, "name": NAME, "gruppen": [{
            "key": "packungen", "titel": "Packungen in den Bestand", "icon": "mdi:pill",
            "text": "Fotos von Medikamenten und Diabetesbedarf, die du hochgeladen hast – mehrere Fotos derselben "
                    "Packung stehen zusammen.\nGebucht wird erst, wenn du bestätigst. „Ändern“ bzw. „Als Artikel "
                    "anlegen“ zeigt Person, Menge, Haltbarkeit und Einnahme.\nEine Buchung lässt sich in peBs "
                    "Medikamente im Verlauf 7 Tage lang zurücknehmen.\nEtiketten von Dexcom-Sensoren tragen sich selbst "
                    "beim gesetzten Sensor ein (Reiter „CGM“); hier steht nur, was zu keinem Sensor passt.",
            "leer": "Keine Packungsfotos offen.",
            "eintraege": [self._packung_eintrag(x, jetzt) for x in alle if x["status"] == "offen"],
            "verworfen": weg}, self._rezepte_gruppe(), *dexcom_sendungen]}

    def _rezepte_gruppe(self) -> dict[str, Any]:
        """Ab 1.31.0 (Wunsch des Nutzers vom 1.1.2027: „Für wen?“ überall im Persönlichen Assistenten, wo es Sinn macht):
        eingelöste Rezepte, die nicht sicher zu einem Artikel – und damit zu einer Person – passten. Der Artikel trägt die
        Person; wer ihn wählt, sagt damit auch, für wen das Rezept war. Gebucht wird über denselben Weg wie in der Karte
        (_dienst_pruefen)."""
        artikel = [y for y in self._sortiert() if not y.get("bestand_entity") and L.gefuehrt(y)]
        eintraege = []
        for pr in sorted(self.daten["pruefen"].values(), key=lambda x: x.get("z") or "", reverse=True):
            if not pr.get("rezept"):  # „art“ ist hier die Art des Rezepts, nicht die des Eintrags
                continue
            vorschlag = pr.get("vorschlag") or {}
            gewaehlt = vorschlag.get("artikel") if any(y["id"] == vorschlag.get("artikel") for y in artikel) else ""
            passend = [self._mit_person(y) for y in artikel if y["id"] in (pr.get("vorschlaege") or [])]
            person = self._person_name(pr.get("person") or "")
            hinweise = []
            if person:
                hinweise.append(f"Auf dem Rezept steht {person} – es passen aber mehrere Artikel oder die Menge ist unklar.")
            elif pr.get("fuer"):
                hinweise.append(f"Auf dem Rezept steht „{pr['fuer']}“ – das passt zu niemandem im Haushalt. Wähle den "
                                "Artikel der richtigen Person.")
            else:
                hinweise.append("Auf dem Rezept war keine Person zu erkennen. Wähle den Artikel der richtigen Person.")
            if passend:
                hinweise.append("Passt wahrscheinlich: " + ", ".join(passend[:5]) + ".")
            hinweise.append("Gibt es den Artikel noch nicht: in peBs Medikamente bei „Rezept zuordnen“ auf „Als neuen "
                            "Artikel anlegen“.")
            a = self._artikel(gewaehlt)
            eintraege.append({
                "id": pr["id"], "datum": str(pr.get("z") or "")[:10], "titel": pr.get("medikament") or "Rezept",
                "unter": " · ".join(y for y in (pr.get("menge"), f"für {pr['fuer']}" if pr.get("fuer") else "",
                                                "Rezept eingelöst") if y),
                "hinweis": "\n".join(hinweise),
                **L.rezept_belege(pr, [(self._mit_person(y), y) for y in artikel if y["id"] in (pr.get("vorschlaege") or [])]),
                "felder": [
                    {"key": "artikel", "name": "Artikel (mit Person)", "typ": "auswahl", "pflicht": True,
                     "wert": gewaehlt or "",
                     "optionen": [{"wert": "", "name": "Bitte wählen …"},
                                  *({"wert": y["id"], "name": self._mit_person(y)} for y in artikel)]},
                    {"key": "menge", "name": f"Menge ({a['einheit']})" if a else "Menge", "typ": "zahl",
                     "wert": vorschlag.get("menge") if gewaehlt else None, "min": 0.01, "schritt": 0.01,
                     "hinweis": "alles zusammen, in der Einheit des Artikels – leer = so viel, wie auf dem Rezept steht"},
                ],
                "aktionen": [
                    {"key": "buchen", "name": "Zuordnen und buchen …", "icon": "mdi:plus", "formular": True, "haupt": True},
                    {"key": "verwerfen", "name": "Verwerfen", "icon": "mdi:close",
                     "frage": "Dieses Rezept nicht in den Bestand buchen?"}]})
        return {"key": REZEPTE, "titel": "Rezepte: Für wen – zu welchem Artikel?", "icon": "mdi:file-document-alert-outline",
                "text": "Eingelöste Rezepte, die nicht sicher zu einem Artikel passten – meist, weil die Person auf dem "
                        "Rezept nicht zu erkennen war oder mehrere Artikel in Frage kommen.\n„Zuordnen und buchen …“ "
                        "fragt nach dem Artikel (die Person steht dabei) und der Menge; der Zugang lässt sich im Verlauf "
                        "7 Tage lang zurücknehmen.\nEinen neuen Artikel legst du in peBs Medikamente an.",
                "leer": "Alle eingelösten Rezepte sind zugeordnet.", "eintraege": eintraege, "verworfen": []}

    async def _dexcom_lieferungen_gruppe(self) -> list[dict[str, Any]]:
        """Ab 1.30.0 (Wunsch des Nutzers vom 31.12.2026: Fragen stehen nur noch im Persönlichen Assistenten): DHL-Sendungen
        von Dexcom ohne Versand- oder Reklamationsmail – was war darin? Ohne Dexcom-Teil keine Gruppe."""
        kern = self.dexcom.kern if self.dexcom is not None else None
        if kern is None:
            return []
        try:
            sicht = await kern._dienst_liste({})  # noqa: SLF001 – dieselbe Sicht wie die Dexcom-Karte
        except Exception:  # noqa: BLE001 – die Packungen sollen trotzdem erscheinen
            return []
        e = (kern.daten.get("einstellungen") or {})
        return [{"key": DEXCOM_LIEFERUNG, "titel": "Dexcom: Was war in der Sendung?", "icon": "mdi:package-variant-closed",
                 "text": "DHL-Sendungen von Dexcom, zu denen es keine Versand- oder Reklamationsmail gab.\n"
                         "„Inhalt eintragen …“ fragt nach Art, Anzahl und Modell – dann stimmt der Sensorbestand. "
                         "„Zählt nicht“ blendet die Sendung aus (einblenden in der Karte an der Sendung).\n"
                         "Alles Weitere (Zustellung, Notiz, Versorgungszeitraum) korrigierst du in der Karte.",
                 "leer": "Keine unklaren Sendungen.",
                 "eintraege": L.dexcom_lieferung_eintraege(sicht.get("lieferungen"), e, dt_util.now().date().isoformat()),
                 "verworfen": []}]

    async def _dienst_assistent_entscheiden(self, p: dict[str, Any]) -> dict[str, Any]:
        if str(p.get("gruppe") or "") == DEXCOM_LIEFERUNG:  # ab 1.30.0
            kern = self.dexcom.kern if self.dexcom is not None else None
            if kern is None:
                return {"ok": False, "fehler": "Der Dexcom-Teil ist nicht eingerichtet."}
            auftrag, fehler = L.dexcom_lieferung_auftrag(p)
            if fehler:
                return {"ok": False, "fehler": fehler}
            erg = await kern._dienst_lieferung(auftrag)  # noqa: SLF001
            if not erg.get("ok"):
                return {"ok": False, "fehler": erg.get("fehler") or "Nicht gespeichert."}
            return {"ok": True, "text": "Ausgeblendet – zählt nicht." if auftrag["aktion"] == "ausblenden"
                    else "Als Lieferung gezählt."}
        if str(p.get("gruppe") or "") == REZEPTE:  # ab 1.31.0
            aktion = str(p.get("aktion") or "").strip().lower()
            if aktion not in ("buchen", "verwerfen"):
                return {"ok": False, "fehler": "Unbekannte Aktion (buchen, verwerfen)."}
            werte = p.get("werte") if isinstance(p.get("werte"), dict) else {}
            if aktion == "buchen" and not werte.get("artikel"):
                return {"ok": False, "fehler": "Bitte einen Artikel wählen."}
            erg = await self._dienst_pruefen({"id": p.get("id"), "aktion": aktion, "artikel": werte.get("artikel"),
                                              "menge": werte.get("menge")})
            if not erg.get("ok"):
                return {"ok": False, "fehler": erg.get("fehler") or "Nicht gespeichert."}
            return {"ok": True, "text": erg.get("text") or ("Verworfen – nichts gebucht." if aktion == "verwerfen"
                                                            else "Gebucht.")}
        x = self.daten["packungen"].get(str(p.get("id") or ""))
        if x is None:
            return {"ok": False, "fehler": "Diesen Eintrag gibt es nicht (mehr)."}
        aktion = str(p.get("aktion") or "").strip().lower()
        jetzt = dt_util.now()
        if aktion == "wiederherstellen" and x["status"] == "verworfen":
            self._packung_wieder(x)
            return {"ok": True, "text": "Wiederhergestellt."}
        if x["status"] != "offen":
            return {"ok": False, "fehler": x.get("text") or "Schon entschieden."}
        if aktion == "verwerfen":
            x.update(status="verworfen", entschieden=L.iso(jetzt), text="In peBs Medikamente verworfen.")
            return {"ok": True, "text": "Verworfen – nichts gebucht."}
        if aktion not in ("buchen", "eintragen"):
            return {"ok": False, "fehler": "Unbekannte Aktion (buchen, eintragen, verwerfen, wiederherstellen)."}
        pk = x["packung"]
        werte = p.get("werte") if isinstance(p.get("werte"), dict) else {}
        if x.get("dexcom_frage") and self._dexcom_art(x):
            if not werte.get("sensor"):
                return {"ok": False, "fehler": "Bitte einen Sensor wählen."}
            return await self._dexcom_eintragen(x, str(werte["sensor"]), jetzt)
        if aktion == "buchen":  # wie vorgeschlagen, ohne Formular
            a, _person = self._packung_vorschlag(x)
            ziel, menge, verfall = (a or {}).get("id") or "", L.packung_menge(pk, a), pk.get("verfall")
        else:
            ziel, verfall = str(werte.get("artikel") or ""), werte.get("verfall")
            menge = L.zahl(werte.get("menge"), minimum=0, maximum=1000000)
        if not ziel:
            return {"ok": False, "fehler": "Bitte einen Artikel wählen."}
        if not menge:
            return {"ok": False, "fehler": "Bitte die Menge eintragen."}
        if ziel.startswith("neu:"):
            r = await self._packung_anlegen(pk, ziel[4:], menge, verfall, werte, bool(p.get("trotzdem")))
        else:
            r = await self._dienst_buchen({
                "artikel": ziel, "art": "zugang", "menge": menge, "verfall": verfall, "charge": pk.get("charge"),
                "seriennummer": pk.get("seriennummer"), "pzn": pk.get("pzn"), "ean": pk.get("gtin"),
                "text": "Packungsfoto"})
        if not r.get("ok"):
            return r
        a = self.daten["artikel"][r.get("id") or ziel]
        for feld in ("wirkstoff", "staerke", "zweck"):
            if pk.get(feld) and not a.get(feld):
                a[feld] = pk[feld]
        if pk.get("packung") and not a.get("packung") and \
                (pk["einheit"] == a.get("einheit") or not {pk["einheit"], a.get("einheit")} & L.MESS):
            a["packung"] = pk["packung"]
        a["codes"] = sorted({*(a.get("codes") or []), *L._codes(pk)})[:20]  # noqa: SLF001 – beim nächsten Foto sicher
        text = (f"Angelegt: {self._mit_person(a)} mit {L.menge_text(menge, a['einheit'])}" if r.get("id") else
                f"+{L.menge_text(menge, a['einheit'])} {self._mit_person(a)} – jetzt "
                f"{L.menge_text(a['bestand'], a['einheit'])}")
        x.update(status="gebucht", entschieden=L.iso(jetzt), artikel=a["id"], text=text)
        if not r.get("id"):  # Zugang zu einem vorhandenen Artikel: lässt sich im Assistenten zurücknehmen (ab 1.12.0)
            x["buchung"] = next((b["id"] for b in reversed(self.daten["buchungen"]) if b["artikel"] == a["id"]), "")
        return {"ok": True, "text": text}

    async def _packung_anlegen(self, pk: dict[str, Any], person: str, menge: float, verfall: Any,
                               werte: dict[str, Any], trotzdem: bool) -> dict[str, Any]:
        art = str(werte.get("art") or pk["art"])
        name = L.txt(werte.get("name"), 80) or pk["name"]
        gleich = next((a for a in self.daten["artikel"].values() if (a.get("person") or "") == person and
                       a["name"].strip().lower() == name.lower()), None)
        if gleich and not trotzdem:
            return {"ok": False, "frage": True, "fehler": f"{self._mit_person(gleich)} gibt es schon. Trotzdem einen "
                                                          "zweiten Artikel anlegen?"}
        plan, fehler = L.einnahme_zeiten(werte.get("einnahme"))
        if fehler:
            return {"ok": False, "fehler": fehler}
        verbrauch: dict[str, Any] = {"art": "bedarf"}
        if plan:
            verbrauch = {"art": "plan", "plan": plan}
        elif (L.ARTEN.get(art) or {}).get("verbrauch") == "intervall":
            verbrauch = {"art": "intervall", "tage": L.ARTEN[art]["tage"], "menge": 1, "automatisch": False}
        return await self._dienst_artikel({
            "aktion": "anlegen", "name": name, "art": art, "person": person, "einheit": pk["einheit"],
            "packung": pk.get("packung"), "bestand": menge, "verbrauch": verbrauch, "verfall": verfall,
            "pzn": pk.get("pzn"), "ean": pk.get("gtin"), "wirkstoff": pk.get("wirkstoff"), "staerke": pk.get("staerke"),
            "zweck": pk.get("zweck")})

    def _storno(self, b: dict[str, Any], a: dict[str, Any], *, jetzt: datetime, quelle: str,
                text: str) -> dict[str, Any]:
        # ohne Bestandsführung gebucht oder danach gezählt (ab 1.41.0): Bestand blieb, bleibt
        bleibt = b.get("ohne") or L.gezaehlt_danach(self.daten["buchungen"], b) is not None
        r = self._buchen(a, 0.0 if bleibt else -float(b["menge"]), "rueckgaengig", jetzt=jetzt, quelle=quelle, storno=b["id"],
                         text=text)
        b["storniert"] = r["id"]
        if b.get("art") == "wechsel" and b.get("vorher") is not None:
            war, letzter = L.wechsel_zeit(b, jetzt.tzinfo), L.zeitpunkt(a.get("letzter_wechsel"), jetzt.tzinfo)
            if war is None or letzter is None or abs((war - letzter).total_seconds()) < 90:
                a["letzter_wechsel"] = b.get("vorher") or a.get("letzter_wechsel")
            for x in self.daten["buchungen"]:  # ein späterer Wechsel fällt beim Zurücknehmen jetzt auf den davor zurück
                if x.get("artikel") == a["id"] and x.get("art") == "wechsel" and x.get("vorher") and \
                        L.zeitpunkt(x["vorher"], jetzt.tzinfo) == war:
                    x["vorher"] = b.get("vorher") or x["vorher"]
        if b.get("art") == "wechsel":  # mit abgebuchte Artikel (z. B. Insulin) kommen mit zurück
            for x in [x for x in self.daten["buchungen"] if x.get("zu") == b["id"] and not x.get("storniert")]:
                if (andere := self._artikel(x.get("artikel"))) is not None:
                    self._storno(x, andere, jetzt=jetzt, quelle=quelle, text=f"Zurückgenommen: {x.get('text')}")
        if b.get("seriennummer"):
            self.daten["serien"].pop(b["seriennummer"], None)
        return r

    async def _dienst_rueckgaengig(self, p: dict[str, Any]) -> dict[str, Any]:
        d = self.daten
        b = next((x for x in d["buchungen"] if x["id"] == str(p.get("buchung") or "")), None)
        if b is None:
            return {"ok": False, "fehler": "Diese Buchung gibt es nicht (mehr)."}
        a = self._artikel(b.get("artikel"))
        jetzt = dt_util.now()
        zp = L.zeitpunkt(b.get("z"), jetzt.tzinfo) or jetzt
        if a is None or b.get("storniert") or b.get("art") not in (*L.HAND_ARTEN, "anfang", "rezept", "folge") or \
                jetzt - zp > timedelta(days=L.RUECKGAENGIG_TAGE):
            return {"ok": False, "fehler": "Diese Buchung lässt sich nicht mehr zurücknehmen."}
        self._zuruecknehmen(b, a, jetzt, "Zurückgenommen")
        return {"ok": True}

    def _zuruecknehmen(self, b: dict[str, Any], a: dict[str, Any], jetzt: datetime, wort: str) -> None:
        self._storno(b, a, jetzt=jetzt, quelle="karte", text=f"{wort}: {b.get('text') or b['art']}")
        if b.get("art") == "rezept" and b.get("rezept") in self.daten["rezepte"]:
            self.daten["rezepte"][b["rezept"]]["storniert"] = True

    async def _dienst_einstellungen(self, p: dict[str, Any]) -> dict[str, Any]:
        e = self.einst
        if "notify" in p:
            werte = p["notify"] if isinstance(p["notify"], list) else re.split(r"[\s,;]+", str(p["notify"] or ""))
            e["notify"] = [n for n in dict.fromkeys(str(x).strip().removeprefix("notify.") for x in werte)
                           if re.fullmatch(r"[a-z0-9_]+", n)][:5]
        for k in ("push_einnahme", "push_nachbestellen", "push_wechsel", "nur_admins", "wdh_an"):
            if k in p:
                e[k] = bool(p[k])
        for k, lo, hi in (("ruhe_von", 0, 23), ("ruhe_bis", 0, 23), ("vorlauf", 0, 120), ("knapp", 0, 60),
                          ("spaeter_min", 5, 240), ("wdh_min", 5, 60), ("wdh_dauer", 10, 240), ("wdh_alarm_ab", 0, 20)):
            if k in p:
                x = L.zahl(p[k], minimum=lo, maximum=hi)
                if x is None:
                    return {"ok": False, "fehler": f"{k}: bitte eine Zahl von {lo} bis {hi}."}
                e[k] = int(x)
        if "schlafenszeit" in p:
            uhrzeit = L.zeit_lesen(p["schlafenszeit"])
            if not uhrzeit:
                return {"ok": False, "fehler": "Schlafenszeit: bitte eine Uhrzeit wie 23:00."}
            e["schlafenszeit"] = uhrzeit
        if "link" in p:
            link = str(p["link"] or "").strip()
            if link and not re.fullmatch(r"/[^\s<>\"'`]{0,200}", link):
                return {"ok": False, "fehler": "Link: bitte einen Pfad in Home Assistant wie /lovelace/medikamente."}
            e["link"] = link
        if p.get("teil_von") or p.get("teil_nach"):  # ab 1.33.0: Teilstücke bei allen Artikeln umbenennen
            anzahl, fehler = L.teil_umbenennen(self.daten["artikel"].values(), p.get("teil_von"), p.get("teil_nach"))
            if fehler:
                return {"ok": False, "fehler": fehler}
            return {"ok": True, "anzahl": anzahl, "name": L.teil_name_sauber(p.get("teil_nach")),
                    "text": f"{anzahl} Artikel umbenannt." if anzahl else "Kein Artikel trägt diesen Namen."}
        if p.get("grund_weg"):  # nur aus der Auswahlliste; gespeicherte Einnahmen behalten ihren Grund
            self.daten["gruende"].pop(str(p["grund_weg"]), None)
        self._letzte_pruefung = None  # Nachbestellen gleich neu prüfen
        return {"ok": True}

    async def _dienst_urlaub(self, p: dict[str, Any]) -> dict[str, Any]:
        """Urlaubszeiten (ab 1.17.0): befristet andere Uhrzeiten je Tageszeit – speichern oder beenden."""
        jetzt = dt_util.now()
        aktion = str(p.get("aktion") or "speichern")
        if aktion == "beenden":
            fehler = L.urlaub_beenden(self.daten, p.get("id"), jetzt)
            return {"ok": False, "fehler": fehler} if fehler else {"ok": True}
        if aktion != "speichern":
            return {"ok": False, "fehler": "Unbekannte Aktion (speichern, beenden)."}
        u, fehler = L.urlaub_pruefen(p, self.daten, jetzt)
        if fehler:
            return {"ok": False, "fehler": fehler}
        self.daten["urlaub"][u["id"]] = u
        return {"ok": True, "id": u["id"], "von": u["von"], "bis": u["bis"]}

    async def _dienst_test_push(self, p: dict[str, Any]) -> dict[str, Any]:
        if not self._notify_dienste():
            return {"ok": False, "fehler": "Bitte zuerst ein Handy (Benachrichtigungsdienst) auswählen."}
        alarm = bool(p.get("alarm"))
        ok = await self._push({"titel": "⏰ peBs Medikamente" if alarm else "💊 peBs Medikamente",
                               "text": "Test – so klingt der Alarm bei offenen Einnahmen." if alarm
                               else "Test – so kommen die Erinnerungen an.",
                               "tag": "pebsmed_test", "ansicht": "heute", "alarm": alarm})
        return {"ok": ok} if ok else {"ok": False, "fehler": "Senden ging nicht – siehe Protokoll."}

    async def _dienst_liste(self, _p: dict[str, Any]) -> dict[str, Any]:
        jetzt = dt_util.now()
        return {"ok": True, "artikel": [self._kurz(a, jetzt) for a in self._sortiert()]}

    async def _dienst_protokoll(self, p: dict[str, Any]) -> dict[str, Any]:
        """Einnahmen mit tatsächlicher Uhrzeit und Grund (Verlauf › Einnahmen), dazu die Zeiträume je Grund."""
        jetzt = dt_util.now()
        tage = int(L.zahl(p.get("tage"), minimum=1, maximum=L.EINNAHMEN_TAGE) or 30)
        alle = L.protokoll(self.daten, tz=jetzt.tzinfo)
        if p.get("verbrauch", True):  # ab 1.23.0: Verbrauch und Wechsel stehen mit im Verlauf
            alle = L.protokoll_sortiert(alle + L.verbrauch_protokoll(self.daten, tz=jetzt.tzinfo)
                                        + self._dexcom_verlauf(jetzt), jetzt.tzinfo)
        if p.get("artikel"):
            alle = [x for x in alle if x["artikel"] == str(p["artikel"])]
        if p.get("person"):
            alle = [x for x in alle if (x["person"] or "-") == str(p["person"])]
        ab = (jetzt - timedelta(days=tage - 1)).date().isoformat()
        liste = [x for x in alle if x["datum"] >= ab]
        return {"ok": True, "eintraege": liste[:L.PROTOKOLL_MAX], "gekuerzt": len(liste) > L.PROTOKOLL_MAX,
                "anlaesse": L.anlaesse(alle)[:200]}  # Verbrauch hat keinen Grund

    def _dexcom_verlauf(self, jetzt: datetime) -> list[dict[str, Any]]:
        """Gesetzte Dexcom-Sensoren und gestartete Transmitter für den Verlauf (ab 1.23.0). Sie stehen im Dexcom-Teil,
        nicht in den Buchungen – der verknüpfte Artikel (Bestand aus sensor.dexcom_bestand) wird nie gebucht."""
        kern = self.dexcom.kern if self.dexcom is not None else None
        if kern is None:
            return []
        tz = jetzt.tzinfo
        a = next((x for x in self.daten["artikel"].values() if x.get("bestand_entity") == "sensor.dexcom_bestand"), None)
        aus = []
        for art, liste, feld in (("dexcom_sensor", kern.daten.get("sensoren") or [], "gesetzt"),
                                 ("dexcom_transmitter", kern.daten.get("transmitter") or [], "gestartet")):
            for s in liste:
                zp = L.zeitpunkt(s.get(feld), tz)
                if zp is None or zp > jetzt:
                    continue
                zp = zp.astimezone(tz) if tz is not None else zp
                name = f"Dexcom {s.get('modell') or ''}".strip() + ("-Sensor" if art == "dexcom_sensor" else "")
                if art == "dexcom_transmitter":
                    name = "Dexcom-Transmitter"
                aus.append({"key": f"dx:{s.get('id')}", "artikel": a["id"] if a else "", "datum": zp.date().isoformat(),
                            "plan": "", "status": "verbrauch", "typ": "verbrauch", "wie": art, "uhr": True,
                            "um": L.iso(zp), "um_art": "", "menge": 1, "grund": "", "text": "", "auto": False,
                            "ohne": False, "z": L.iso(zp), "name": name, "person": (a or {}).get("person") or "",
                            "einheit": "Sensoren" if art == "dexcom_sensor" else "Stück"})
        return aus

    # ------------------------------------------------------------ Anzeige

    def _sortiert(self) -> list[dict[str, Any]]:
        return sorted(self.daten["artikel"].values(),
                      key=lambda a: (self._person_name(a.get("person") or "") or "~", a.get("art") != "medikament",
                                     a.get("name", "").lower()))

    def _kurz(self, a: dict[str, Any], jetzt: datetime) -> dict[str, Any]:
        r = self._reichweite(a, jetzt)
        return {"id": a["id"], "name": a["name"], "person": self._person_name(a.get("person") or ""),
                "kategorie": L.ARTEN[a["art"]]["text"], "bestand": r["bestand"], "einheit": a.get("einheit"),
                "stand": r["stand"], "text": r["text"], "reicht_bis": r["reicht_bis"],
                "nachbestellen_ab": r["nachbestellen_ab"], "bestellt": a.get("bestellt") or ""}

    def anzeige(self, a: dict[str, Any], jetzt: datetime) -> dict[str, Any]:
        r = self._reichweite(a, jetzt)
        heute = jetzt.date()
        verfall = L.datum(a.get("verfall"))
        aus = {k: v for k, v in a.items() if k not in ("sensor_tage",)}
        aus.update(r)
        aus.update(
            person_name=self._person_name(a.get("person") or ""),
            bestand_text=L.menge_text(r["bestand"], a.get("einheit")) if r["bestand"] is not None else "–",
            verbrauch_text=L.verbrauch_text(a, (self.daten["artikel"].get((a.get("verbrauch") or {}).get("artikel")) or {}).get(
                "name") or ""), kategorie=L.ARTEN[a["art"]]["text"], icon=L.ARTEN[a["art"]]["icon"],
            verfall_tage=(verfall - heute).days if verfall else None,
            pro_tag_text=L.menge_text(r["pro_tag"], a.get("einheit")) if r.get("pro_tag") else "",
            sensor_heute=(a.get("sensor_tage") or {}).get(heute.isoformat()),
        )
        if a.get("teil"):  # ab 1.22.0: Teilstücke der Packung (z. B. Flaschen) – nur Anzeige
            aus.update(teil_name=L.teil_wort(a, 2), teil_einzahl=L.teil_wort(a, 1),
                       teil_roh=a.get("teil_name") or L.TEIL_STANDARD,
                       teile_je_packung=L.teile_je_packung(a),
                       bestand_teile=L.aufteilung(a, r["bestand"]) if r["bestand"] is not None else {})
        return aus

    def _rezepte_offen(self) -> list[dict[str, Any]]:
        st = self.hass.states.get(ASSISTENT_REZEPTE)
        liste = (st.attributes.get("rezepte") if st else None) or []
        return [r for r in liste if isinstance(r, dict) and r.get("medikament")][:30]

    def ergebnis(self) -> dict[str, Any]:
        """Alles für die Karte (Websocket pebs_medikamente/daten)."""
        jetzt = dt_util.now()
        d = self.daten
        artikel = [self.anzeige(a, jetzt) for a in self._sortiert()]
        namen = {a["id"]: a for a in d["artikel"].values()}
        # ab 1.23.0, für die Sortierung im Bestand: Reihenfolge des Anlegens und letzter Zugang
        nr = {k: i for i, k in enumerate(d["artikel"])}
        zugang = L.zugang_zuletzt(d["buchungen"])
        for x in artikel:
            x.update(nr=nr.get(x["id"], 0), zugang_zuletzt=zugang.get(x["id"], ""))
        heute = self._heute(jetzt)
        enden = {a["id"]: self._zustand_zeit((a.get("verbrauch") or {}).get("ende_entity") or "")
                 for a in d["artikel"].values() if (a.get("verbrauch") or {}).get("art") == "intervall"}
        wechsel = L.wechsel_liste(list(d["artikel"].values()), jetzt, enden)
        buchungen = []
        grenze = jetzt - timedelta(days=L.RUECKGAENGIG_TAGE)
        for b in reversed(d["buchungen"][-BUCHUNGEN_KARTE:]):
            a = namen.get(b.get("artikel"))
            zp = L.zeitpunkt(b.get("z"), jetzt.tzinfo) or jetzt
            buchungen.append(b | {
                "name": a["name"] if a else "(entfernt)", "einheit": (a or {}).get("einheit") or "",
                "person": (a or {}).get("person") or "",
                "rueckgaengig": bool(a and not b.get("storniert") and zp >= grenze and
                                     b.get("art") in (*L.HAND_ARTEN, "anfang", "rezept", "folge")),
                "aenderbar": self._aenderbar(b, a), "notiz": L.notiz_lesen(b),
                "wirklich": L.iso(L.eintrag_zeit(b, jetzt.tzinfo) or zp)})
            if b.get("einnahme") and (e := d["einnahmen"].get(b["einnahme"])):  # ab 1.41.0: Formular der Einnahme
                buchungen[-1]["ein"] = {"status": e.get("status") or "auto", "um": e.get("um") or "", "zp": e.get("zp") or "",
                                        "um_art": e.get("um_art") or "", "menge": e.get("menge"),
                                        "grund": e.get("grund") or "", "notiz": e.get("notiz") or ""}
        buchungen.sort(key=lambda x: L.zeitpunkt(x["wirklich"], jetzt.tzinfo) or jetzt, reverse=True)
        dienste = []
        try:
            dienste = sorted(self.hass.services.async_services().get("notify", {}))
        except AttributeError:
            dienste = []
        return {
            "version": VERSION,
            "jetzt": L.iso(jetzt),
            "einstellungen": dict(self.einst),
            "personen": [{"id": k, "name": v} for k, v in sorted(self._personen().items(), key=lambda x: x[1])],
            "kategorien": [{"id": k, **v} for k, v in L.ARTEN.items()],
            "einheiten": L.EINHEITEN,
            "teil_namen": L.teil_namen(self.daten["artikel"].values()),
            "verbrauch_arten": L.VERBRAUCH,
            "artikel": artikel,
            "heute": heute,
            "wechsel": wechsel,
            "urlaub": L.urlaub_liste(d, jetzt),
            "pruefen": sorted(d["pruefen"].values(), key=lambda x: x.get("z") or "", reverse=True),
            "buchungen": buchungen,
            "notify_dienste": [x for x in dienste if x not in ("send_message", "persistent_notification")],
            "assistent": self.hass.services.has_service(ASSISTENT_DOMAIN, "frage"),
            "gruende": sorted(d["gruende"], key=lambda g: d["gruende"][g], reverse=True),
            "nachschlagen_text": L.NACHSCHLAGEN_TEXT,
            "dexcom": self._dexcom_stand(),
            "rezepte_offen": self._rezepte_offen(),
            "zaehler": self.zaehler(jetzt, artikel),
        }

    def _aenderbar(self, b: dict[str, Any], a: dict[str, Any] | None) -> bool:
        """Lässt sich diese Zeile im Verlauf ändern? (ab 1.41.0 alles, was nicht zurückgenommen ist)"""
        if a is None or b.get("storniert") or b.get("art") == "rueckgaengig":
            return False
        if b.get("art") in ("einnahme", "nicht_genommen"):
            return b.get("einnahme") in self.daten["einnahmen"]
        return True

    def _dexcom_stand(self) -> dict[str, Any]:
        """Für die Karte: Reiter „CGM“ zeigen (Dexcom-Teil aktiv oder frühere Integration noch da)?"""
        t = self.dexcom
        if t is None:
            return {"status": "aus", "zeigen": False}
        return {"status": t.status, "zeigen": t.status != "aus", "alt": t.alt_da,
                "seite": t.optionen.get("link") or "/dexcom-bestand"}

    def zaehler_aktuell(self) -> dict[str, Any]:
        """Für die Sensoren: einmal je Änderung berechnen."""
        if self._zaehler is None:
            self._zaehler = self.zaehler()
        return self._zaehler

    def zaehler(self, jetzt: datetime | None = None, artikel: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        jetzt = jetzt or dt_util.now()
        if artikel is None:
            artikel = [self.anzeige(a, jetzt) for a in self._sortiert()]
        warn = [a for a in artikel if a["stand"] in L.STAND_STUFE]
        heute = self._heute(jetzt)
        naechste = next((x for x in heute if x["status"] == "geplant" and
                         (x.get("hinweis") or {}).get("art") != "auslassen"), None)
        if naechste is None:
            morgen = jetzt.date() + timedelta(days=1)
            spaeter = []
            for a in self._aktive():
                spaeter += [zp for zp, _s in L.tag_termine(a, morgen, jetzt.tzinfo, self.daten)]
            naechste_zp = min(spaeter) if spaeter else None
        else:
            naechste_zp = L.zeitpunkt(naechste["zp"], jetzt.tzinfo)
        return {
            "nachbestellen": len(warn),
            "knapp": len([a for a in warn if a["stand"] in ("knapp", "leer")]),
            "warn": [{"name": a["name"], "person": a["person_name"], "stand": a["stand"], "text": a["text"],
                      "reicht_bis": a["reicht_bis"], "bestellt": bool(a.get("bestellt"))} for a in warn],
            "pruefen": len(self.daten["pruefen"]),
            "packungen": sum(1 for x in self.daten["packungen"].values() if x.get("status") == "offen"),
            "unbestaetigt": len([x for x in heute
                                 if x["status"] == "auto" and x["datum"] == jetzt.date().isoformat()]),
            "naechste_einnahme": naechste_zp,
            "hinweise": self._hinweise(jetzt, heute),
            "heute": [{"zeit": x["zeit"], "name": (self.daten["artikel"].get(x["artikel"]) or {}).get("name", ""),
                       "person": self._person_name(x["person"]), "status": x["status"]}
                      for x in heute if x["datum"] == jetzt.date().isoformat()],
            "artikel": len(self.daten["artikel"]),
        }
