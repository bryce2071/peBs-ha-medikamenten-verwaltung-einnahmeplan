/* peBs Medikamente – Karte
 * Wird von der Integration ausgeliefert und auf allen Dashboards geladen: type: custom:pebs-medikamente-karte
 * (optional eigene Seite in der Seitenleiste: <pebs-medikamente-panel>).
 * Reiter „Heute“: Einnahmen laut Plan (gestern Unbestätigtes, heute fällig und geplant) mit Genommen / Nicht genommen,
 * fällige Wechsel (Sensor, Infusionsset …) und eingelöste Rezepte, die sich nicht sicher zuordnen ließen.
 * „Bestand“: je Person getrennt – Vorrat, reicht bis, nachbestellen ab; aufgeklappt Zugang, Gezählt, Verbraucht,
 * Gewechselt, Bestellt, Bearbeiten, Für andere Person, Pausieren, Entfernen, letzte Buchungen mit Rückgängig, Claude
 * nachschlagen lassen (über den peBs Assistenten) und der Baustein „Weitergeben“.
 * „Nachbestellen“: was jetzt bzw. demnächst nachbestellt werden sollte, offene Rezepte aus dem peBs Assistenten.
 * „Verlauf“: alle Buchungen. „Einstellungen“: Handys, Push-Arten, Ruhezeit, Vorlauf, Zugriff, Test-Push.
 * „Sensoren“ (ab 1.1.0, nur mit Dexcom-Teil oder der früheren Integration peBs Dexcom Sensorbestand): die Dexcom-Karte
 * (custom:dexcom-karte) – ein Element, das beim Neuzeichnen erhalten bleibt (_dexcomEinsetzen).
 * Packung scannen: Foto des Codes (securPharm-Data-Matrix: PZN, Verfall, Charge, Seriennummer) – gelesen im Gerät
 * (BarcodeDetector über https, sonst eigener Leser pebs-medikamente-dm.js), ausgewertet vom Dienst scan.
 * Daten über den Websocket-Befehl pebs_medikamente/daten, Änderungen über die Dienste der Integration.
 * Adresse mit ?pebs_med=heute|bestand|nachbestellen|verlauf|einstellungen öffnet den Reiter (Tipp auf eine Nachricht).
 * Optionen: tab, person (person.… = nur diese Person), titel.
 */
const VERSION = "1.41.2";
const DOMAIN = "pebs_medikamente";
const HERKUNFT = "peBs Medikamente";
const TABS = [
  ["heute", "Heute", "mdi:calendar-today"],
  ["plan", "Einnahmeplan", "mdi:calendar-clock"],
  ["bestand", "Bestand", "mdi:pill"],
  ["nachbestellen", "Nachbestellen", "mdi:cart-outline"],
  ["reklamationen", "Reklamationen", "mdi:message-alert-outline"], // ab 1.24.0, nur mit Dexcom-Teil: Teilansicht der Dexcom-Karte
  ["verlauf", "Verlauf", "mdi:history"],
];
const DEXCOM_REITER = ["reklamationen"]; // bis 1.27.1 auch „sensoren“ (Reiter „CGM“, ab 1.28.0 entfernt)
const REITER_ALT = { sensoren: "bestand" }; // Reiter, die es nur mit dem Dexcom-Teil gibt
const PARAM = "pebs_med";
const STAND = {
  ok: { klasse: "gut", icon: "mdi:check-circle-outline" },
  nachbestellen: { klasse: "sollte", icon: "mdi:cart-arrow-down" },
  knapp: { klasse: "muss", icon: "mdi:alert-outline" },
  leer: { klasse: "muss voll", icon: "mdi:alert-octagon-outline" },
  unbekannt: { klasse: "", icon: "mdi:help-circle-outline" },
  pausiert: { klasse: "", icon: "mdi:pause-circle-outline" },
  beendet: { klasse: "", icon: "mdi:flag-checkered" },
  ohne: { klasse: "", icon: "mdi:numeric-off" }, // ab 1.20: nicht bestandsgeführt
};
const BUCHUNG = {
  anfang: "Anfangsbestand", einnahme: "Einnahme", nicht_genommen: "Nicht genommen", zugang: "Zugang", rezept: "Rezept",
  verbraucht: "Verbraucht", korrektur: "Korrektur", wechsel: "Wechsel", taeglich: "Tagesmenge", sensor: "Sensor",
  rueckgaengig: "Rückgängig", scan: "Zugang", folge: "Mit Wechsel",
};
const EINNAHME = {
  geplant: { text: "geplant", klasse: "", icon: "mdi:clock-outline" },
  offen: { text: "offen", klasse: "sollte", icon: "mdi:clock-alert-outline" },
  auto: { text: "fällig", klasse: "sollte", icon: "mdi:bell-ring-outline" },
  genommen: { text: "genommen", klasse: "gut", icon: "mdi:check" },
  nicht: { text: "nicht genommen", klasse: "muss", icon: "mdi:close" },
};
const EINZAHL = { Tabletten: "Tablette", Kapseln: "Kapsel", Dragees: "Dragee", Hübe: "Hub", Sensoren: "Sensor", Sets: "Set", Nadeln: "Nadel", Lanzetten: "Lanzette", Pens: "Pen", Ampullen: "Ampulle" };
const WT = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
// Tageszeiten im Reiter „Einnahmeplan“: [Schlüssel, Text, Symbol, von, bis (ohne)] – „nachts“ geht über Mitternacht
const TAGESZEITEN = [
  ["morgens", "Morgens", "mdi:weather-sunset-up", "04:00", "11:00"],
  ["mittags", "Mittags", "mdi:weather-sunny", "11:00", "14:00"],
  ["nachmittags", "Nachmittags", "mdi:weather-partly-cloudy", "14:00", "17:00"],
  ["abends", "Abends", "mdi:weather-sunset-down", "17:00", "22:00"],
  ["nachts", "Nachts", "mdi:weather-night", "22:00", "04:00"],
];
const tageszeit = (zeit) => (TAGESZEITEN.find(([, , , von, bis]) => zeit >= von && zeit < bis) || TAGESZEITEN[4])[0];
const jedenTag = (tage) => !(tage || []).length || tage.length === 7;
// Ansichten im Reiter „Einnahmeplan“: Schlüssel → Text und Wochentage (0 = Montag)
const PLAN_TAGE = {
  alle: { text: "Alle Tage", icon: "mdi:calendar-week", tage: null },
  woche: { text: "Mo–Fr", icon: "mdi:briefcase-outline", tage: [0, 1, 2, 3, 4], wann: "Montag bis Freitag" },
  ende: { text: "Wochenende", icon: "mdi:sofa-outline", tage: [5, 6], wann: "am Wochenende" },
};
const tageVoll = (tage) => (jedenTag(tage) ? [0, 1, 2, 3, 4, 5, 6] : tage);

/* Einnahme i des Plans nur an den Tagen `gruppe` ändern; die übrigen Tage bleiben, wie sie sind.
   zeit = neue Uhrzeit, leer = an diesen Tagen auslassen; dazu = Einnahme i zusätzlich an `gruppe` eintragen. */
function planAendern(plan, i, gruppe, zeit, dazu = false) {
  const alt = plan[i];
  if (!alt) return plan;
  const tage = tageVoll(alt.tage);
  const neu = plan.map((x) => ({ zeit: x.zeit, menge: x.menge, tage: [...tageVoll(x.tage)] }));
  const ziel = dazu ? [...gruppe] : tage.filter((t) => gruppe.includes(t));
  if (!dazu) neu[i].tage = tage.filter((t) => !gruppe.includes(t));
  if (zeit && ziel.length) {
    // gleiche Uhrzeit und Menge an anderen Tagen: zu einer Zeile zusammenfassen (nie bei gleichen Tagen – das wäre eine Dosis weniger)
    const gleich = neu.find((x) => x.tage.length && x.zeit === zeit && x.menge === alt.menge && !x.tage.some((t) => ziel.includes(t)));
    if (gleich) gleich.tage = [...gleich.tage, ...ziel].sort((x, y) => x - y);
    else neu.push({ zeit, menge: alt.menge, tage: ziel });
  }
  return neu.filter((x) => x.tage.length).map((x) => ({ ...x, tage: x.tage.length === 7 ? [] : x.tage }));
}
const MAX_BILD = 2400;
const GRUND_NEU = "+neu"; // Auswahl „Neuer Grund …“
const PROTOKOLL_TAGE = [[7, "7 Tage"], [30, "30 Tage"], [90, "90 Tage"], [365, "1 Jahr"], [1100, "alle"]];
/* Verlauf › Einnahmen & Verbrauch (ab 1.23): was gezeigt wird, und wie eine Verbrauchszeile links heißt. */
const PROTOKOLL_ART = [["alle", "Alles", "mdi:format-list-bulleted"], ["einnahme", "Einnahmen", "mdi:pill"], ["verbrauch", "Verbrauch & Wechsel", "mdi:swap-horizontal"]];
const VERBRAUCH_WIE = { wechsel: "Wechsel", taeglich: "Tagesmenge", sensor: "Verbrauch am Tag", verbraucht: "Verbraucht", folge: "Mit Wechsel", dexcom_sensor: "Sensor gesetzt", dexcom_transmitter: "Transmitter gestartet" };
/* Bestand sortieren (ab 1.23) – innerhalb der Gruppen. Erste Zeile = Vorgabe: was als Nächstes ausgeht, steht oben. */
const BESTAND_SORT = [["reicht", "Reicht bis – was zuerst ausgeht"], ["az", "Name A bis Z"], ["neu", "Neu angelegt zuerst"], ["zugang", "Zuletzt Bestand hinzugefügt"]];
const bestandSortiert = (liste, art) => {
  const name = (x, y) => String(x.name).localeCompare(String(y.name), "de", { sensitivity: "base", numeric: true });
  const reicht = (a) => (a.ohne_bestand || a.pausiert ? "9" : a.stand === "leer" ? "0" : a.reicht_bis ? `1${String(a.reicht_bis).slice(0, 10)}` : "8");
  const f = {
    reicht: (x, y) => reicht(x).localeCompare(reicht(y)) || name(x, y),
    az: name,
    neu: (x, y) => (y.nr || 0) - (x.nr || 0),
    zugang: (x, y) => String(y.zugang_zuletzt || "").localeCompare(String(x.zugang_zuletzt || "")) || name(x, y),
  }[art] || name;
  return liste.slice().sort(f);
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const zahlText = (x) => (x === null || x === undefined || x === "" || Number.isNaN(Number(x)) ? "" : Number(x).toLocaleString("de-DE", { maximumFractionDigits: 2 }));
// „Kartusche(n)“ → Einzahl „Kartusche“, Mehrzahl „Kartuschen“ (ab 1.33, gleiche Regel wie logik.formen/wort)
const wortFormen = (name) => { const m = /^(.*\p{L})\((\p{L}{1,3})\)$/u.exec(String(name || "").trim()); return m ? [m[1], m[1] + m[2]] : null; };
const wortForm = (name, n = 2, einzahl = {}) => { const e = String(name || "").trim(), eins = Math.abs(Number(n)) === 1, f = wortFormen(e); return f ? (eins ? f[0] : f[1]) : (eins && einzahl[e]) || e; };
const mengeText = (m, e) => `${zahlText(m)} ${wortForm(e, m, EINZAHL)}`.trim();
const vorzeichen = (m) => (Number(m) > 0 ? "+" : Number(m) < 0 ? "−" : "");
const heuteIso = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const tageBis = (iso) => (iso ? Math.round((new Date(String(iso).slice(0, 10)) - new Date(heuteIso())) / 86400000) : null);
const datumText = (iso) => {
  if (!iso) return "";
  const t = tageBis(iso);
  if (t === 0) return "heute";
  if (t === 1) return "morgen";
  if (t === -1) return "gestern";
  const d = new Date(String(iso).slice(0, 10) + "T12:00:00");
  if (Number.isNaN(d.getTime())) return String(iso);
  const jahr = Math.abs(t) > 180 && d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() : "";
  return `${WT[(d.getDay() + 6) % 7]} ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${jahr}`;
};
const uhr = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }); };
const zeitText = (iso) => (iso ? `${datumText(String(iso).slice(0, 10)) || ""} ${uhr(iso)}`.trim() : "");
const lokalZeit = (iso) => { const d = iso ? new Date(iso) : new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const norm = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
/* Zuklappbare Gruppen (ab 1.7): Titel, Symbol, anfangs offen? Den eigenen Standard merkt Home Assistant je Benutzer
 * (frontend/set_user_data, Schlüssel BLOCK_SPEICHER) – er gilt so auf allen Geräten. */
const BLOECKE = {
  "bestand-med": ["Medikamente", "mdi:pill", true],
  "bestand-hilf": ["Hilfsmittel & Zubehör", "mdi:medical-bag", false],
  "bestand-pause": ["Pausiert", "mdi:pause-circle-outline", false],
  "plan-ohne": ["Ohne feste Uhrzeit", "mdi:calendar-blank-outline", false],
  "plan-pause": ["Pausiert", "mdi:pause-circle-outline", false],
};
const BLOCK_SPEICHER = "pebs_medikamente_gruppen";
const bestandBlock = (a) => (a.pausiert ? "bestand-pause" : ["medikament", "insulin"].includes(a.art) ? "bestand-med" : "bestand-hilf");

/* Teilstücke einer Packung (ab 1.22, z. B. 5 Flaschen zu je 10 ml): gerechnet wird immer in der Einheit des Artikels,
   eingegeben in Packungen und Teilstücken. Gleiche Regeln wie logik.menge_summe und logik.aufteilung. */
const teilWort = (a, n = 2) => (Math.abs(Number(n)) === 1 ? a.teil_einzahl || a.teil_name : a.teil_name) || "Stück";
const teilText = (a, n) => `${zahlText(n)} ${teilWort(a, n)}`;
const packWort = (n) => (Math.abs(Number(n)) === 1 ? "Packung" : "Packungen");
const rund3 = (x) => Math.round(x * 1000) / 1000;
const teilen = (x, durch) => { const n = Math.floor((x + 1e-6) / durch); const r = rund3(x - n * durch); return [n, Math.abs(r) < 1e-6 ? 0 : r]; };
function teilSumme(a, pack, teile, menge) { // → Zahl oder null (nichts oder Unsinn eingetragen)
  let summe = 0, etwas = false;
  for (const [t, je] of [[pack, a.packung], [teile, a.teil], [menge, 1]]) {
    if (String(t ?? "").trim() === "") continue;
    const x = zahlLesen(t);
    if (x === null || x < 0 || (x && !je)) return null;
    summe += x * (je || 0); etwas = true;
  }
  return etwas ? rund3(summe) : null;
}
function teilAufteilung(a, menge) { // → {packungen, teile, rest} zum Vorbelegen der Felder
  const m = Number(menge) || 0;
  if (!a.teil || m <= 0) return { packungen: 0, teile: 0, rest: 0 };
  let packungen = 0, uebrig = m;
  if (a.packung > a.teil) [packungen, uebrig] = teilen(m, a.packung);
  const [teile, rest] = teilen(uebrig, a.teil);
  return { packungen, teile, rest };
}
const zahlLesen = (t) => { const x = Number(String(t ?? "").replace(/\s/g, "").replace(",", ".")); return String(t ?? "").trim() === "" || Number.isNaN(x) ? null : x; };

/* Code im Foto lesen: zuerst der eingebaute BarcodeDetector (nur https, Chrome/Android – auch PZN-Strichcodes), sonst
 * der eigene Data-Matrix-Leser (pebs-medikamente-dm.js, wird erst bei Bedarf geladen). → { text } oder { fehler } */
async function codeLesen(datei) {
  let bild;
  try {
    bild = await createImageBitmap(datei);
  } catch (_e) {
    bild = await new Promise((ok, nein) => {
      const img = new Image();
      img.onload = () => ok(img);
      img.onerror = () => nein(new Error("Bild lässt sich nicht öffnen"));
      img.src = URL.createObjectURL(datei);
    }).catch(() => null);
  }
  if (!bild) return { fehler: "Das Foto lässt sich nicht öffnen." };
  if (typeof window !== "undefined" && "BarcodeDetector" in window) {
    try {
      const formate = await window.BarcodeDetector.getSupportedFormats();
      const wunsch = ["data_matrix", "code_39", "code_128", "ean_13", "qr_code"].filter((x) => formate.includes(x));
      if (wunsch.length) {
        const codes = await new window.BarcodeDetector({ formats: wunsch }).detect(bild);
        const dm = codes.find((c) => c.format === "data_matrix") || codes[0];
        if (dm?.rawValue) return { text: dm.rawValue };
      }
    } catch (_e) { /* weiter mit dem eigenen Leser */ }
  }
  try {
    const breite = bild.width || bild.naturalWidth;
    const hoehe = bild.height || bild.naturalHeight;
    const f = Math.min(1, MAX_BILD / Math.max(breite, hoehe));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(breite * f));
    c.height = Math.max(1, Math.round(hoehe * f));
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bild, 0, 0, c.width, c.height);
    const daten = ctx.getImageData(0, 0, c.width, c.height);
    const dm = await import(new URL(`./pebs-medikamente-dm.js?v=${VERSION}`, import.meta.url).href);
    await new Promise((r) => setTimeout(r, 30));
    const res = dm.dmLesenRgba(daten.data, c.width, c.height, { zeitMax: 6000 });
    if (res?.text) return { text: (res.gs1 ? "\u001d" : "") + res.text };
  } catch (e) {
    return { fehler: `Leser: ${e?.message || e}` };
  }
  return { fehler: "Kein Code gefunden – bitte den quadratischen Code (Data Matrix) nah und scharf fotografieren." };
}

// ------------------------------------------------------------------ Position halten (gleich in allen peBs-Karten)
// Was man antippt, bleibt beim Neuzeichnen der Karte genau an seiner Stelle auf dem Bildschirm – auch wenn sie kurz
// nachlädt (solange hält die Karte ihre Höhe). Verschwindet es (z. B. ein erledigter Eintrag), rückt das Nächste an
// seine Stelle. Zeichnet die Karte ohne Tippen neu (neue Daten), bleibt stehen, was oben im Bild ist. Rollt man selbst
// (Wischen, Mausrad, Tasten), tippt man außerhalb der Karte oder ändert sich die Größe des Bildes (Tastatur auf dem
// Handy), hält der Baustein nichts mehr fest; Elemente in einem Fenster über der Seite hält er nie. Von selbst rollt
// eine Karte nie mehr ganz nach oben: PebsPosition.zeigen(el) bringt Aufgeklapptes nur so weit ins Bild, dass sein
// Anfang zu sehen ist ({ ganz: true }: das ganze Element, wenn es passt); nur Sprünge aus einer anderen Karte dürfen
// mit { oben: true } an den oberen Rand. Erkannt werden Elemente am Merkmal (data-…, id, name, for, href; sonst Tag und
// Klassen) und ihrer Nummer darunter – so übersteht der Halt das Neuzeichnen (innerHTML).
// „Weitere zeigen“ (Attribut data-pebs-weiter am Knopf, bei Umschaltern nur im zugeklappten Zustand): gehalten wird,
// was über dem Knopf steht, nicht der Knopf oder das Nächste – neue Zeilen wachsen nach unten, die Ansicht bleibt stehen.
// Einbinden: PebsPosition.anbinden(this.shadowRoot) direkt nach attachShadow; mehrfaches Anbinden schadet nicht.
class PebsPosition {
  static anbinden(wurzel) {
    if (!wurzel || typeof MutationObserver === "undefined" || typeof wurzel.addEventListener !== "function") return null;
    let p = PebsPosition.gebunden.get(wurzel);
    if (!p) {
      try {
        p = new PebsPosition(wurzel);
      } catch (_e) {
        return null; // Tests ohne echtes DOM: ohne Halt
      }
      PebsPosition.gebunden.set(wurzel, p);
    }
    return p;
  }

  // Element ins Bild bringen, ohne zu springen: nur wenn sein Anfang nicht zu sehen ist, und nur so weit wie nötig.
  static zeigen(el, { oben = false, ganz = false, glatt = true } = {}) {
    if (!el?.isConnected || typeof el.getBoundingClientRect !== "function") return;
    for (const w of [el.shadowRoot, el.getRootNode?.()]) {
      const p = w && PebsPosition.gebunden.get(w);
      if (!p) continue;
      p.loslassen(); // die Karte will selbst dorthin – nichts mehr festhalten …
      p.frei = Date.now() + 1200; // … auch nicht beim gleich folgenden Neuzeichnen
    }
    const r = el.getBoundingClientRect();
    if (!r.height && !r.width) return;
    const kopf = PebsPosition.kopf(el);
    const hoehe = window.innerHeight || document.documentElement.clientHeight || 0;
    let dy = 0;
    if (oben || r.top < kopf) dy = r.top - kopf - 8;
    else {
      // so viel vom Anfang soll zu sehen sein: ein Drittel des Bildes – mit ganz das ganze Element, wenn es passt
      const passt = ganz && r.height <= hoehe - kopf - 16;
      const anfang = passt ? r.height : Math.min(r.height, Math.max(80, (hoehe - kopf) * 0.33));
      if (r.top + anfang > hoehe) dy = Math.min(r.top + anfang - hoehe + 8, r.top - kopf - 8);
    }
    if (Math.abs(dy) >= 1) PebsPosition.rollen(el, dy, glatt);
  }

  // Unterkante der Kopfleiste von Home Assistant (Titel und Tabs) – darunter beginnt das Sichtbare
  static kopf(start) {
    let n = start;
    for (let i = 0; i < 40 && n; i += 1) {
      const host = n.getRootNode?.()?.host;
      if (!host) break;
      if (host.localName === "hui-root") {
        const r = host.shadowRoot?.querySelector(".header")?.getBoundingClientRect();
        if (r) return r.height > 0 ? Math.max(0, r.bottom) : 0;
        break;
      }
      n = host;
    }
    try {
      const h = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--header-height"));
      return Number.isFinite(h) && h > 0 ? h : 56;
    } catch (_e) {
      return 56;
    }
  }

  // Der Bereich, in dem die Karte rollt (in Home Assistant meist die ganze Seite)
  static rollbar(start) {
    for (let n = start; n;) {
      n = n.assignedSlot || n.parentElement || n.parentNode?.host || null;
      if (!n || n === document.body || n === document.documentElement) break;
      let oy = "";
      try {
        oy = getComputedStyle(n).overflowY;
      } catch (_e) {
        oy = "";
      }
      if (["auto", "scroll", "overlay"].includes(oy) && n.scrollHeight > n.clientHeight + 1) return n;
    }
    return document.scrollingElement || document.documentElement;
  }

  // Rollen; gibt den Bereich zurück und wie weit er sich (sofort) bewegt hat
  static rollen(start, dy, glatt = false) {
    const s = PebsPosition.rollbar(start);
    const vorher = s.scrollTop;
    let ruhig = false;
    try {
      ruhig = matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch (_e) {
      ruhig = false;
    }
    try {
      s.scrollBy({ top: dy, behavior: glatt && !ruhig ? "smooth" : "instant" });
    } catch (_e) {
      s.scrollTop += dy;
    }
    return { s, bewegt: s.scrollTop - vorher };
  }

  // Merkmal eines Elements, das das Neuzeichnen übersteht (leer: keins)
  static merkmal(el) {
    if (!el || el.nodeType !== 1 || !el.attributes) return "";
    const teile = [];
    for (const a of el.attributes) {
      const stark = (a.name.startsWith("data-") && !a.name.startsWith("data-pebs")) ||
        ["id", "name", "for", "href"].includes(a.name);
      if (stark && a.value.length <= 300) teile.push(`[${a.name}="${window.CSS.escape(a.value)}"]`);
    }
    if (teile.length) return el.localName + teile.join("");
    const klassen = [...(el.classList || [])].filter((k) => !/^(auf|zu|offen|aktiv|an|aus|busy|laeuft|neu|gewaehlt|markiert)$/.test(k));
    return klassen.length ? el.localName + klassen.map((k) => `.${window.CSS.escape(k)}`).join("") : "";
  }

  static global() {
    if (PebsPosition.angemeldet) return;
    PebsPosition.angemeldet = true;
    const nutzer = () => {
      const t = Date.now();
      for (const p of PebsPosition.alle) {
        if (!p.wurzel.host?.isConnected) PebsPosition.alle.delete(p); // kommt beim nächsten Tippen wieder dazu
        p.bewegt = t;
        p.loslassen();
      }
    };
    let startY = null;
    window.addEventListener("wheel", nutzer, { passive: true, capture: true });
    window.addEventListener("touchstart", (ev) => { startY = ev.touches?.[0]?.clientY ?? null; }, { passive: true, capture: true });
    window.addEventListener("touchmove", (ev) => {
      const y = ev.touches?.[0]?.clientY;
      if (startY === null || y === undefined || Math.abs(y - startY) > 10) nutzer(); // kleines Zittern beim Tippen zählt nicht
    }, { passive: true, capture: true });
    window.addEventListener("keydown", (ev) => {
      const t = ev.composedPath?.()[0];
      if (t && (t.isContentEditable || ["input", "textarea", "select"].includes(t.localName))) return;
      if (["PageDown", "PageUp", "ArrowDown", "ArrowUp", "Home", "End", " "].includes(ev.key)) nutzer();
    }, true);
    // Ein Tipp außerhalb einer Karte (auch auf die Bildlaufleiste) beendet ihren Halt
    window.addEventListener("pointerdown", (ev) => {
      const pfad = ev.composedPath?.() || [];
      for (const p of PebsPosition.alle) if (!pfad.includes(p.wurzel)) p.loslassen();
    }, { passive: true, capture: true });
    // Tastatur auf dem Handy, Drehen, anderes Fenster: das Bild ändert sich – der Browser rollt dann selbst
    window.addEventListener("resize", nutzer, { passive: true });
    window.visualViewport?.addEventListener("resize", nutzer, { passive: true });
  }

  constructor(wurzel) {
    this.wurzel = wurzel;
    this.halt = null; // nach dem Tippen: { kette, seit, ende, max, hoehe }
    this.oben = null; // ohne Tippen: was oben im Bild ist
    this.bewegt = 0;
    this.gerollt = 0;
    this.min = null;
    this.box = null;
    this.uhr = null;
    this.bild = 0;
    this.frei = 0; // bis dahin hält der Baustein nichts fest (die Karte rollt selbst, zeigen)
    const merken = (ev) => this.tippen(ev);
    wurzel.addEventListener("pointerdown", merken, true);
    wurzel.addEventListener("click", merken, true);
    wurzel.addEventListener("change", merken, true);
    wurzel.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") merken(ev); }, true);
    PebsPosition.global();
    this.zeichnenAbfangen();
    this.beob = new MutationObserver(() => this.neu());
    this.beob.observe(wurzel, { childList: true, subtree: true });
  }

  // Zeichnet die Karte alles neu (wurzel.innerHTML = …), ist die neue ha-card einen Moment lang leer. Der Browser
  // rollte dann ganz nach oben. Deshalb vorher die Höhe festhalten; neu() gibt sie wieder frei.
  zeichnenAbfangen() {
    const art = typeof ShadowRoot === "undefined" ? null : Object.getOwnPropertyDescriptor(ShadowRoot.prototype, "innerHTML")
      || Object.getOwnPropertyDescriptor(window.Element?.prototype || {}, "innerHTML");
    if (!art?.set || !(this.wurzel instanceof ShadowRoot)) return;
    const p = this;
    Object.defineProperty(this.wurzel, "innerHTML", {
      configurable: true,
      get() { return art.get.call(this); },
      set(html) {
        const host = this.host;
        if (!p.min && host?.isConnected && host.style) {
          const h = host.getBoundingClientRect().height;
          if (h && PebsPosition.rollbar(host).scrollTop >= 1) {
            p.min = { alt: host.style.minHeight };
            host.style.minHeight = `${Math.round(h)}px`;
          }
        }
        art.set.call(this, html);
      },
    });
  }

  // Die neue ha-card, solange sie ihren Inhalt noch nicht zeigt (Lit zeichnet erst im nächsten Schritt)
  unfertig() {
    const k = this.wurzel.querySelector("ha-card");
    return k?.shadowRoot && !k.shadowRoot.querySelector("slot") ? k : null;
  }

  tippen(ev) {
    const jetzt = Date.now();
    if (ev.type !== "pointerdown" && this.halt && jetzt - this.halt.seit < 800) return; // schon gemerkt
    const host = this.wurzel.host;
    if (!host?.isConnected) return;
    const pfad = ev.composedPath?.() || [];
    const ziel = pfad.find((n) => n?.nodeType === 1 && n.getRootNode?.() === this.wurzel);
    const kette = [];
    for (let el = ziel; el && kette.length < 8; el = el.parentElement) {
      const k = this.eintrag(el);
      if (k) kette.push(k);
    }
    // Eindeutige Merkmale (data-…, id) zuerst: Klassen allein treffen nach dem Aufklappen leicht die nächste Zeile
    kette.sort((a, b) => b.sel.includes("[") - a.sel.includes("["));
    const oben = this.obenFinden();
    if (oben) kette.push(oben); // zur Not: was oben im Bild ist
    const weiter = pfad.find((n) => n?.nodeType === 1 && n.hasAttribute?.("data-pebs-weiter"));
    const fest = weiter ? this.darueber(weiter) : null;
    if (fest) kette.splice(0, kette.length, fest);
    if (!kette.length) return;
    PebsPosition.alle.add(this);
    this.anschliessen();
    this.mindestEnde();
    this.halt = { kette, seit: jetzt, ende: jetzt + PebsPosition.FENSTER, max: jetzt + PebsPosition.MAX,
      hoehe: host.getBoundingClientRect().height || 0 };
    this.wecker();
  }

  // Was über einem Knopf „Weitere zeigen“ steht (am Knopf hochsteigen, bis davor etwas mit Merkmal kommt)
  darueber(knopf) {
    for (let n = knopf; n && n.getRootNode?.() === this.wurzel; n = n.parentElement) {
      const oben = n.getBoundingClientRect().top;
      for (let v = n.previousElementSibling; v; v = v.previousElementSibling) {
        const k = v.getBoundingClientRect().bottom <= oben + 1 ? this.eintrag(v) : null;
        if (k) return { ...k, danach: null, davor: null };
      }
    }
    return null;
  }

  eintrag(el) {
    const sel = PebsPosition.merkmal(el);
    if (!sel) return null;
    const r = el.getBoundingClientRect();
    if (!r.height && !r.width) return null;
    return { sel, nr: this.nummer(el, sel), top: r.top, danach: this.nachbar(el, "nextElementSibling"),
      davor: this.nachbar(el, "previousElementSibling") };
  }

  nachbar(el, richtung) {
    let n = el[richtung];
    for (let i = 0; n && i < 6; i += 1, n = n[richtung]) {
      const sel = PebsPosition.merkmal(n);
      const r = n.getBoundingClientRect();
      if (sel && (r.height || r.width)) return { sel, nr: this.nummer(n, sel), top: r.top };
    }
    return null;
  }

  nummer(el, sel) {
    try {
      return Math.max(0, [...this.wurzel.querySelectorAll(sel)].indexOf(el));
    } catch (_e) {
      return 0;
    }
  }

  finden(sel, nr) {
    try {
      return this.wurzel.querySelectorAll(sel)[nr] || null;
    } catch (_e) {
      return null;
    }
  }

  // Nach dem Neuzeichnen (MutationObserver – noch vor dem nächsten Bild)
  neu(versuch = 0) {
    const jetzt = Date.now();
    if (this.halt && jetzt > this.halt.ende) this.loslassen(false);
    const host = this.wurzel.host;
    if (!host?.isConnected) {
      this.mindestEnde();
      return;
    }
    const karte = versuch < 5 ? this.unfertig() : null;
    if (karte) { // erst messen, wenn die ha-card fertig ist – noch vor dem nächsten Bild, notfalls im nächsten
      const weiter = () => this.neu(versuch + 1);
      if (versuch < 4) Promise.resolve(karte.updateComplete).then(weiter, weiter);
      else requestAnimationFrame(weiter);
      return;
    }
    PebsPosition.alle.add(this);
    this.anschliessen(); // ab jetzt merkt sich der Baustein beim Rollen, was oben im Bild ist
    if (jetzt < this.frei) {
      // die Karte rollt gerade selbst (zeigen) – nichts festhalten
    } else if (this.halt) {
      this.halt.ende = Math.min(this.halt.max, Math.max(this.halt.ende, jetzt + PebsPosition.NACHLAUF));
      this.mindestHalten(); // erst die Höhe halten, dann messen – sonst rollt der Browser schon nach oben
      if (this.halten(this.halt.kette, true)) this.mindestEnde();
      this.wecker();
    } else if (this.oben && jetzt - this.bewegt > 400 && jetzt - this.gerollt > 200) {
      this.halten([this.oben], false); // nicht, während die Seite noch rollt (Schwung nach dem Wischen)
    }
    if (!this.halt) this.mindestEnde();
    this.oben = this.obenFinden();
  }

  halten(kette, tipp) {
    for (const k of kette) {
      let el = this.finden(k.sel, k.nr);
      let soll = k.top;
      if (!el && k.danach) el = this.finden(k.danach.sel, k.danach.nr); // das Nächste rückt an die Stelle
      if (!el && k.davor) {
        el = this.finden(k.davor.sel, k.davor.nr);
        soll = k.davor.top;
      }
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (!r.height && !r.width) continue;
      const dy = r.top - soll;
      if (Math.abs(dy) < 1) return true;
      const { s, bewegt } = PebsPosition.rollen(this.wurzel.host, dy, false);
      if (Math.abs(bewegt) >= 1 && Math.abs(el.getBoundingClientRect().top - r.top) < 0.5) {
        // bleibt beim Rollen stehen (z. B. in einem Fenster über der Seite): zurück, das Nächste versuchen
        try {
          s.scrollBy({ top: -bewegt, behavior: "instant" });
        } catch (_e) {
          s.scrollTop -= bewegt;
        }
        continue;
      }
      return true;
    }
    return !tipp;
  }

  // Was oben im Bild ist (nur wenn die Karte oben aus dem Bild ragt)
  obenFinden() {
    const host = this.wurzel.host;
    if (!host?.isConnected || typeof this.wurzel.elementFromPoint !== "function") return null;
    const kopf = PebsPosition.kopf(host);
    const h = host.getBoundingClientRect();
    if (h.top >= kopf || h.bottom <= kopf + 20) return null;
    const x = Math.min(Math.max(h.left + h.width / 2, 1), (window.innerWidth || 1) - 1);
    let el = this.wurzel.elementFromPoint(x, kopf + 12);
    for (; el && el.getRootNode?.() === this.wurzel; el = el.parentElement) {
      const k = this.eintrag(el);
      if (k) return k;
    }
    return null;
  }

  anschliessen() {
    const s = PebsPosition.rollbar(this.wurzel.host);
    if (s === this.box) return;
    const auf = s === document.scrollingElement || s === document.documentElement ? window : s;
    if (this.box) (this.box === document.scrollingElement || this.box === document.documentElement ? window : this.box)
      .removeEventListener("scroll", this.beimRollen);
    this.beimRollen = this.beimRollen || (() => {
      this.gerollt = Date.now();
      if (this.bild) return;
      this.bild = requestAnimationFrame(() => {
        this.bild = 0;
        if (!this.halt) this.oben = this.obenFinden();
      });
    });
    auf.addEventListener("scroll", this.beimRollen, { passive: true });
    this.box = s;
  }

  mindestHalten() {
    const host = this.wurzel.host;
    if (this.min || !host?.style || !this.halt?.hoehe) return;
    this.min = { alt: host.style.minHeight };
    host.style.minHeight = `${Math.round(this.halt.hoehe)}px`;
  }

  mindestEnde() {
    const host = this.wurzel.host;
    if (!this.min) return;
    if (host?.style) host.style.minHeight = this.min.alt;
    this.min = null;
  }

  wecker() {
    clearTimeout(this.uhr);
    const h = this.halt;
    if (!h) return;
    this.uhr = setTimeout(() => {
      if (this.halt === h && Date.now() >= h.ende) this.loslassen();
      else if (this.halt === h) this.wecker();
    }, Math.max(50, h.ende - Date.now() + 20));
  }

  loslassen(freigeben = true) {
    this.halt = null;
    clearTimeout(this.uhr);
    if (freigeben) this.mindestEnde();
  }
}
PebsPosition.gebunden = new WeakMap();
PebsPosition.alle = new Set();
PebsPosition.angemeldet = false;
PebsPosition.FENSTER = 2500; // so lange nach dem Tippen hält der Baustein fest …
PebsPosition.NACHLAUF = 1500; // … und nach jedem Neuzeichnen noch so lange (die Antwort des Diensts kommt später) …
PebsPosition.MAX = 10000; // … höchstens aber so lange

// ------------------------------------------------------------------ Rückmeldung beim Speichern (gleich in allen peBs-Karten)
// Der gedrückte Knopf blinkt „Wird gespeichert …“, danach steht dort „✓ Gespeichert“ oder „✗ Nicht gespeichert“ mit dem
// Grund darunter. Der Zustand hängt am Merkmal des Knopfs (Aktion, Formular, Kennung, Beschriftung) und übersteht so
// das Neuzeichnen der Karte. arbeit() meldet: false = nicht gespeichert, Text = nicht gespeichert mit Grund,
// Fehler werfen = nicht gespeichert mit Fehlertext, null = abgebrochen bzw. Rückfrage (keine Anzeige),
// alles andere = gespeichert.
class PebsSpeichern {
  constructor(wurzel) {
    this.wurzel = wurzel;
    this.stand = null;
    this.geaendert = new Set();
    try {
      const blatt = new CSSStyleSheet();
      blatt.replaceSync(PebsSpeichern.STIL);
      wurzel.adoptedStyleSheets = [...wurzel.adoptedStyleSheets, blatt];
    } catch (e) {
      /* ohne eigenen Stil: nur der Text am Knopf wechselt */
    }
    this.beobachter = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => this.anwenden());
  }

  static merkmal(knopf) {
    const attr = (el) => [...el.attributes]
      .filter((a) => /^(data-|id$|name$|value$|type$)/.test(a.name))
      .map((a) => `${a.name}=${a.value}`).join(",");
    const teile = [`${knopf.tagName}[${attr(knopf)}]`];
    const form = knopf.closest("form");
    if (form) {
      teile.push(`form[${attr(form)}]`);
      form.querySelectorAll('input[type="hidden"]').forEach((i) => teile.push(`${i.name}=${i.value}`));
    }
    for (let el = knopf.parentElement; el; el = el.parentElement) {
      const d = el.dataset || {};
      if (el !== form && (d.id || d.key || d.uid)) {
        teile.push(`${el.tagName}[${d.id || ""},${d.key || ""},${d.uid || ""}]`);
        break;
      }
    }
    teile.push(knopf._pebsSp ? knopf._pebsSp.text : (knopf.textContent || "").trim());
    return teile.join("|");
  }

  // arbeit ausführen und den Stand am Knopf zeigen; texte: {laeuft, ok, fehler} ersetzt die Standardtexte
  async speichern(knopf, arbeit, texte = {}) {
    if (!knopf || !knopf.isConnected) return arbeit();
    const merkmal = PebsSpeichern.merkmal(knopf);
    if (this.stand && this.stand.merkmal === merkmal && this.stand.phase === "laeuft") return undefined; // läuft schon
    this.beenden();
    const s = {
      merkmal, phase: "laeuft", grund: "",
      texte: { laeuft: "Wird gespeichert …", ok: "✓ Gespeichert", fehler: "✗ Nicht gespeichert", ...texte },
    };
    this.stand = s;
    this.anwenden();
    const beginn = Date.now();
    let ergebnis;
    let grund = "";
    try {
      ergebnis = await arbeit();
    } catch (e) {
      ergebnis = false;
      grund = String(e?.message || e || "");
    }
    if (ergebnis === null && !grund) {
      if (this.stand === s) this.beenden();
      return null;
    }
    if (typeof ergebnis === "string") grund = ergebnis;
    const ok = ergebnis !== false && typeof ergebnis !== "string" && !grund;
    const rest = 450 - (Date.now() - beginn); // „Wird gespeichert …“ kurz sichtbar lassen
    if (rest > 0) await new Promise((fertig) => setTimeout(fertig, rest));
    if (this.stand !== s) return ergebnis;
    s.phase = ok ? "ok" : "fehler";
    s.grund = ok ? "" : grund;
    this.anwenden();
    clearTimeout(this.uhr);
    this.uhr = setTimeout(() => {
      if (this.stand === s) this.beenden();
    }, ok ? 2500 : 6000);
    return ergebnis;
  }

  anwenden() {
    const s = this.stand;
    if (!s || !this.wurzel) return;
    this.beobachter?.disconnect();
    try {
      for (const k of this.wurzel.querySelectorAll("button")) {
        const merk = k._pebsSp ? k._pebsSp.merkmal : PebsSpeichern.merkmal(k);
        if (merk === s.merkmal) this.zeigen(k, s);
      }
    } finally {
      this.beobachter?.observe(this.wurzel, { childList: true, subtree: true });
    }
  }

  zeigen(k, s) {
    if (!k._pebsSp) {
      k._pebsSp = { merkmal: s.merkmal, html: k.innerHTML, text: (k.textContent || "").trim(), phase: "" };
      this.geaendert.add(k);
    }
    if (k._pebsSp.phase === s.phase) return;
    k._pebsSp.phase = s.phase;
    k.classList.remove("pebs-sp-laeuft", "pebs-sp-ok", "pebs-sp-fehler");
    k.classList.add(`pebs-sp-${s.phase}`);
    k.textContent = s.texte[s.phase];
    if (s.phase === "laeuft") k.setAttribute("aria-busy", "true");
    else k.removeAttribute("aria-busy");
    // Liegt der Knopf nach dem Neuzeichnen in einem zugeklappten Bereich, steht der Stand an dessen Überschrift
    let zu = null;
    for (let el = k.parentElement; el && el !== this.wurzel; el = el.parentElement) {
      if (el.tagName === "DETAILS" && !el.open) zu = el;
    }
    const ueberschrift = zu && zu.querySelector(":scope > summary");
    k._pebsSpMarke?.remove();
    k._pebsSpMarke = null;
    if (ueberschrift) {
      const m = document.createElement("span");
      m.className = `pebs-sp-marke pebs-sp-${s.phase}`;
      m.textContent = s.texte[s.phase];
      ueberschrift.appendChild(m);
      k._pebsSpMarke = m;
    }
    k._pebsSpGrund?.remove();
    if (s.phase === "fehler" && s.grund) {
      const g = document.createElement("span");
      g.className = "pebs-sp-grund";
      g.setAttribute("role", "alert");
      g.textContent = s.grund;
      if (k.parentElement) k.parentElement.appendChild(g); // unter die Knopfreihe, nicht zwischen die Knöpfe
      else k.insertAdjacentElement("afterend", g);
      k._pebsSpGrund = g;
    }
  }

  beenden() {
    clearTimeout(this.uhr);
    this.stand = null;
    this.beobachter?.disconnect();
    for (const k of this.geaendert) {
      k._pebsSpGrund?.remove();
      k._pebsSpMarke?.remove();
      if (k.isConnected && k._pebsSp) {
        k.innerHTML = k._pebsSp.html;
        k.classList.remove("pebs-sp-laeuft", "pebs-sp-ok", "pebs-sp-fehler");
        k.removeAttribute("aria-busy");
      }
      delete k._pebsSp;
      delete k._pebsSpGrund;
      delete k._pebsSpMarke;
    }
    this.geaendert.clear();
  }
}
PebsSpeichern.STIL = `
  .pebs-sp-laeuft { pointer-events:none; cursor:progress; animation:pebs-sp-blinken .9s ease-in-out infinite; }
  .pebs-sp-ok { background:var(--success-color, #43a047) !important; border-color:var(--success-color, #43a047) !important; color:#fff !important; }
  .pebs-sp-fehler { background:var(--error-color, #db4437) !important; border-color:var(--error-color, #db4437) !important; color:#fff !important; }
  .pebs-sp-marke { display:inline-block; margin-left:8px; padding:1px 8px; border-radius:10px; font-size:.78rem; font-weight:600; vertical-align:middle; }
  .pebs-sp-grund { display:block; flex-basis:100%; margin-top:4px; color:var(--error-color, #db4437); font-size:.8rem; line-height:1.3; }
  @keyframes pebs-sp-blinken { 50% { opacity:.35; } }
  @media (prefers-reduced-motion: reduce) { .pebs-sp-laeuft { animation:none; opacity:.6; } }
`;

// ------------------------------------------------------------------ Animierter Aktualisieren-Knopf (gleich in allen peBs-Karten)
// Knöpfe, die Daten neu holen, tragen data-pebs-ak. Gedrückt dreht sich das ⟳, ein Lichtstreifen läuft über den Knopf und
// dort steht „Wird aktualisiert …“; danach steht kurz „Aktualisiert“ mit ✓ (grün) oder „Nicht aktualisiert“ (rot, Grund
// darunter). Läuft eine Aktualisierung im Hintergrund (Zeitplan, anderes Gerät), setzt die Karte data-pebs-ak="laeuft" –
// dann dreht sich der Knopf ebenso (ohne ✓ am Ende). Der Zustand hängt am Merkmal des Knopfs (Aktion,
// Kennung, Beschriftung) und übersteht das Neuzeichnen der Karte; die Drehung läuft dabei ohne Sprung weiter. Eigene
// Texte: data-pebs-ak-text="Wird eingelesen …|Eingelesen|Nicht eingelesen" am Knopf oder optionen beim Drücken.
// Einbinden: PebsAktualisieren.anbinden(shadowRoot) – auch für Fenster mit eigener Wurzel; mehrfaches Anbinden schadet nicht.
// Drücken: PebsAktualisieren.anbinden(wurzel).aktualisieren(knopf, arbeit, optionen). arbeit() meldet: false = nicht
// aktualisiert, Text = nicht aktualisiert mit Grund, Fehler werfen = nicht aktualisiert mit Fehlertext, null = abgebrochen
// (keine Anzeige), alles andere = aktualisiert. optionen: { laeuft, ok, fehler } ersetzt die Texte; warten (ms, Standard
// 15 s): so lange weiterdrehen, wie die Karte den Knopf danach noch als laufend zeigt.
class PebsAktualisieren {
  static anbinden(wurzel) {
    if (!wurzel) return null;
    let a = PebsAktualisieren.gebunden.get(wurzel);
    if (!a) {
      a = new PebsAktualisieren(wurzel);
      PebsAktualisieren.gebunden.set(wurzel, a);
    }
    return a;
  }

  constructor(wurzel) {
    this.wurzel = wurzel;
    this.staende = new Map(); // Merkmal → { phase, beginn, texte, grund }
    this.extern = new Map(); // Merkmal → Beginn einer Aktualisierung, die die Karte als laufend zeigt
    this.geaendert = new Set();
    try {
      const blatt = new CSSStyleSheet();
      blatt.replaceSync(PebsAktualisieren.STIL);
      wurzel.adoptedStyleSheets = [...wurzel.adoptedStyleSheets, blatt];
    } catch (e) {
      /* ohne eigenen Stil: nur Symbol und Text wechseln */
    }
    this.beobachter = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => this.anwenden());
    this.anwenden();
  }

  static merkmal(knopf) {
    if (knopf._pebsAk) return knopf._pebsAk.merkmal;
    const attr = (el) => [...el.attributes]
      .filter((a) => /^(data-|id$|name$|value$|type$)/.test(a.name) && !a.name.startsWith("data-pebs-"))
      .map((a) => `${a.name}=${a.value}`).join(",");
    const teile = [`${knopf.tagName}[${attr(knopf)}]`];
    for (let el = knopf.parentElement; el; el = el.parentElement) {
      const d = el.dataset || {};
      if (d.id || d.key || d.uid) {
        teile.push(`${el.tagName}[${d.id || ""},${d.key || ""},${d.uid || ""}]`);
        break;
      }
    }
    teile.push((knopf.textContent || "").trim());
    return teile.join("|");
  }

  static texte(knopf, s) {
    const [laeuft, ok, fehler] = String(knopf.getAttribute("data-pebs-ak-text") || "").split("|");
    const eigen = Object.fromEntries(Object.entries({ laeuft, ok, fehler }).filter(([, t]) => t));
    return { ...PebsAktualisieren.TEXTE, ...eigen, ...(s ? s.texte : {}) };
  }

  // Zeigt die Karte den Knopf (nach dem Neuzeichnen) als laufend?
  laeuftExtern(merkmal) {
    if (typeof this.wurzel.querySelectorAll !== "function") return false;
    return [...this.wurzel.querySelectorAll('[data-pebs-ak="laeuft"]')].some((k) => PebsAktualisieren.merkmal(k) === merkmal);
  }

  // arbeit ausführen und den Stand am Knopf zeigen
  async aktualisieren(knopf, arbeit, optionen = {}) {
    if (!knopf || !knopf.isConnected) return arbeit();
    if (!knopf.hasAttribute("data-pebs-ak")) knopf.setAttribute("data-pebs-ak", "");
    const merkmal = PebsAktualisieren.merkmal(knopf);
    const alt = this.staende.get(merkmal);
    if (alt && alt.phase === "laeuft") return undefined; // läuft schon
    clearTimeout(alt?.uhr);
    const { warten = 15000, ...texte } = optionen || {};
    const s = { merkmal, phase: "laeuft", beginn: this.extern.get(merkmal) ?? Date.now(), grund: "", texte };
    this.staende.set(merkmal, s);
    this.anwenden();
    const start = Date.now();
    let ergebnis;
    let grund = "";
    try {
      ergebnis = await arbeit();
    } catch (e) {
      ergebnis = false;
      grund = String(e?.message || e || "");
    }
    if (ergebnis === null && !grund) {
      if (this.staende.get(merkmal) === s) this.loesen(merkmal);
      return null;
    }
    if (typeof ergebnis === "string") grund = ergebnis;
    const ok = ergebnis !== false && typeof ergebnis !== "string" && !grund;
    const rest = 1000 - (Date.now() - start); // mindestens eine Umdrehung – man sieht, dass der Druck ankam
    if (rest > 0) await new Promise((fertig) => setTimeout(fertig, rest));
    // Zeigt die Karte noch „läuft“ (Arbeit im Hintergrund), weiterdrehen, bis sie fertig meldet
    const bis = Date.now() + warten;
    while (ok && this.staende.get(merkmal) === s && Date.now() < bis && this.laeuftExtern(merkmal)) {
      await new Promise((fertig) => setTimeout(fertig, 250));
    }
    if (this.staende.get(merkmal) !== s) return ergebnis;
    this.extern.delete(merkmal); // das ✓ kommt von hier, nicht noch einmal vom Ende im Hintergrund
    s.phase = ok ? "ok" : "fehler";
    s.grund = ok ? "" : grund;
    this.anwenden();
    s.uhr = setTimeout(() => {
      if (this.staende.get(merkmal) === s) this.loesen(merkmal);
    }, ok ? 2200 : 6000);
    return ergebnis;
  }

  loesen(merkmal) {
    clearTimeout(this.staende.get(merkmal)?.uhr);
    this.staende.delete(merkmal);
    this.anwenden();
  }

  anwenden() {
    if (!this.wurzel || typeof this.wurzel.querySelectorAll !== "function") return;
    this.beobachter?.disconnect();
    try {
      const jetzt = Date.now();
      const knoepfe = [...this.wurzel.querySelectorAll("[data-pebs-ak]")];
      const gesehen = new Map(); // Merkmal → läuft laut Karte
      for (const k of knoepfe) {
        const m = PebsAktualisieren.merkmal(k);
        gesehen.set(m, gesehen.get(m) || k.getAttribute("data-pebs-ak") === "laeuft");
      }
      // Lauf im Hintergrund zu Ende (oder Knopf nicht mehr zu sehen): einfach wieder normal – das ✓ gibt es nur nach dem Drücken
      for (const m of this.extern.keys()) {
        if (!gesehen.get(m)) this.extern.delete(m);
      }
      for (const [m, laeuft] of gesehen) {
        if (laeuft && !this.extern.has(m)) this.extern.set(m, this.staende.get(m)?.beginn ?? jetzt);
      }
      for (const k of this.geaendert) {
        if (!k.isConnected) {
          k._pebsAkGrund?.remove();
          this.geaendert.delete(k);
        }
      }
      for (const k of knoepfe) {
        const m = PebsAktualisieren.merkmal(k);
        const s = this.staende.get(m);
        const phase = s ? s.phase : this.extern.has(m) ? "laeuft" : "";
        this.zeigen(k, phase, s, s?.beginn ?? this.extern.get(m) ?? jetzt);
      }
    } finally {
      this.beobachter?.observe(this.wurzel, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-pebs-ak"] });
    }
  }

  zeigen(k, phase, s, beginn) {
    if (!phase) {
      if (k._pebsAk) this.zuruecksetzen(k);
      return;
    }
    const grund = phase === "fehler" && s ? s.grund : "";
    if (!k._pebsAk) {
      k._pebsAk = {
        merkmal: PebsAktualisieren.merkmal(k), html: k.innerHTML, phase: "", grund: "",
        titel: k.getAttribute("title"), aria: k.getAttribute("aria-label"),
      };
      this.geaendert.add(k);
    }
    if (k._pebsAk.phase === phase && k._pebsAk.grund === grund) return;
    if (phase === "laeuft" && k._pebsAk.phase !== "laeuft") {
      k.style.setProperty("--pebs-ak-phase", `-${(Date.now() - beginn) % 1000}ms`); // Drehung ohne Sprung fortsetzen
    }
    k._pebsAk.phase = phase;
    k._pebsAk.grund = grund;
    const texte = PebsAktualisieren.texte(k, s);
    const vorlage = document.createElement("template");
    vorlage.innerHTML = k._pebsAk.html;
    const inhalt = vorlage.content;
    const symbol = { laeuft: "mdi:refresh", ok: "mdi:check", fehler: "mdi:alert-circle-outline" }[phase];
    let ikon = inhalt.querySelector("ha-icon");
    if (!ikon) {
      ikon = document.createElement("ha-icon");
      const anderes = inhalt.querySelector("ha-svg-icon, svg");
      if (anderes) anderes.replaceWith(ikon);
      else inhalt.prepend(ikon);
    }
    ikon.setAttribute("icon", symbol);
    ikon.classList.add("pebs-ak-ikon");
    // Beschriftung: der erste Text außerhalb des Symbols bekommt den neuen Text (Leerzeichen davor und danach bleiben),
    // weitere Texte werden leer
    let beschriftet = false;
    const gang = document.createTreeWalker(inhalt, NodeFilter.SHOW_TEXT);
    for (let t = gang.nextNode(); t; t = gang.nextNode()) {
      if (ikon.contains(t) || !t.nodeValue.trim()) continue;
      const [, vor, , nach] = t.nodeValue.match(/^(\s*)([\s\S]*?)(\s*)$/);
      t.nodeValue = beschriftet ? "" : vor + texte[phase] + nach;
      beschriftet = true;
    }
    k.replaceChildren(inhalt);
    k.classList.remove("pebs-ak-laeuft", "pebs-ak-ok", "pebs-ak-fehler");
    k.classList.add(`pebs-ak-${phase}`);
    k.classList.toggle("pebs-ak-rund", !beschriftet);
    if (phase === "laeuft") k.setAttribute("aria-busy", "true");
    else k.removeAttribute("aria-busy");
    const titel = grund ? `${texte[phase]}: ${grund}` : texte[phase];
    k.setAttribute("title", titel);
    if (!beschriftet) k.setAttribute("aria-label", titel);
    k._pebsAkGrund?.remove();
    k._pebsAkGrund = null;
    if (grund && beschriftet) {
      const g = document.createElement("span");
      g.className = "pebs-ak-grund";
      g.setAttribute("role", "alert");
      g.textContent = grund;
      if (k.parentElement) k.parentElement.appendChild(g); // unter die Knopfreihe, nicht zwischen die Knöpfe
      else k.insertAdjacentElement("afterend", g);
      k._pebsAkGrund = g;
    }
  }

  zuruecksetzen(k) {
    const a = k._pebsAk;
    k._pebsAkGrund?.remove();
    k.innerHTML = a.html;
    k.classList.remove("pebs-ak-laeuft", "pebs-ak-ok", "pebs-ak-fehler", "pebs-ak-rund");
    k.removeAttribute("aria-busy");
    k.style.removeProperty("--pebs-ak-phase");
    if (a.titel === null) k.removeAttribute("title");
    else k.setAttribute("title", a.titel);
    if (a.aria === null) k.removeAttribute("aria-label");
    else k.setAttribute("aria-label", a.aria);
    delete k._pebsAk;
    delete k._pebsAkGrund;
    this.geaendert.delete(k);
  }
}
PebsAktualisieren.gebunden = new WeakMap();
PebsAktualisieren.TEXTE = { laeuft: "Wird aktualisiert …", ok: "Aktualisiert", fehler: "Nicht aktualisiert" };
PebsAktualisieren.STIL = `
  [data-pebs-ak] { transition:transform .12s ease, background-color .25s ease, border-color .25s ease, color .25s ease; }
  [data-pebs-ak]:active { transform:scale(.94); }
  [data-pebs-ak] ha-icon { display:inline-flex; transition:transform .45s ease; }
  @media (hover: hover) {
    [data-pebs-ak]:not(.pebs-ak-laeuft, .pebs-ak-ok, .pebs-ak-fehler, :disabled):hover ha-icon { transform:rotate(180deg); }
  }
  .pebs-ak-laeuft, .pebs-ak-ok, .pebs-ak-fehler { position:relative; overflow:hidden; opacity:1 !important; }
  .pebs-ak-laeuft { pointer-events:none; cursor:progress; }
  .pebs-ak-laeuft .pebs-ak-ikon { animation:pebs-ak-drehen 1s linear infinite; animation-delay:var(--pebs-ak-phase, 0ms); }
  .pebs-ak-laeuft:not(.pebs-ak-rund)::after {
    content:""; position:absolute; inset:0; border-radius:inherit; pointer-events:none;
    background:linear-gradient(105deg, transparent 30%, rgba(255,255,255,.5) 50%, transparent 70%) no-repeat;
    background:linear-gradient(105deg, transparent 30%, color-mix(in srgb, currentColor 40%, transparent) 50%, transparent 70%) no-repeat;
    background-size:250% 100%; animation:pebs-ak-streifen 1.4s ease-in-out infinite;
  }
  .pebs-ak-laeuft.pebs-ak-rund { color:var(--primary-color, #03a9f4) !important; animation:pebs-ak-puls 1.2s ease-out infinite; }
  .pebs-ak-ok { background:var(--success-color, #43a047) !important; border-color:var(--success-color, #43a047) !important; color:#fff !important; }
  .pebs-ak-fehler { background:var(--error-color, #db4437) !important; border-color:var(--error-color, #db4437) !important; color:#fff !important;
    animation:pebs-ak-wackeln .45s ease-in-out; }
  .pebs-ak-ok .pebs-ak-ikon { animation:pebs-ak-hupf .5s cubic-bezier(.3, 1.6, .5, 1) both; }
  .pebs-ak-grund { display:block; flex-basis:100%; margin-top:4px; color:var(--error-color, #db4437); font-size:.8rem; line-height:1.3; }
  @keyframes pebs-ak-drehen { to { transform:rotate(360deg); } }
  @keyframes pebs-ak-streifen { from { background-position:130% 0; } to { background-position:-30% 0; } }
  @keyframes pebs-ak-puls {
    from { box-shadow:0 0 0 0 rgba(3, 169, 244, .45); box-shadow:0 0 0 0 color-mix(in srgb, var(--primary-color, #03a9f4) 45%, transparent); }
    to { box-shadow:0 0 0 10px rgba(3, 169, 244, 0); box-shadow:0 0 0 10px color-mix(in srgb, var(--primary-color, #03a9f4) 0%, transparent); }
  }
  @keyframes pebs-ak-hupf { from { transform:scale(.2) rotate(-120deg); opacity:0; } to { transform:none; opacity:1; } }
  @keyframes pebs-ak-wackeln { 20%, 60% { transform:translateX(-3px); } 40%, 80% { transform:translateX(3px); } }
  @media (prefers-reduced-motion: reduce) {
    .pebs-ak-laeuft .pebs-ak-ikon { animation-duration:2.5s; }
    .pebs-ak-laeuft::after, .pebs-ak-laeuft.pebs-ak-rund, .pebs-ak-ok .pebs-ak-ikon, .pebs-ak-fehler { animation:none; }
  }
`;

// ------------------------------------------------------------------ Zeile „Zuletzt aktualisiert“ (gleich in allen peBs-Karten)
// Steht neben jedem Aktualisieren-Knopf: immer mit Datum und Uhrzeit, z. B. „Zuletzt aktualisiert: 27.12.2026, 17:13 Uhr“.
// zeit: ISO-Text, Millisekunden oder leer (dann „noch nie“). Reiner Text ohne HTML.
const pebsStand = (zeit) => {
  const d = new Date(typeof zeit === "string" ? zeit.trim().replace(/^(\d{4}-\d{2}-\d{2}) (?=\d)/, "$1T") : zeit || NaN);
  if (Number.isNaN(d.getTime())) return "Zuletzt aktualisiert: noch nie";
  const z = (n) => String(n).padStart(2, "0");
  return `Zuletzt aktualisiert: ${z(d.getDate())}.${z(d.getMonth() + 1)}.${d.getFullYear()}, ${z(d.getHours())}:${z(d.getMinutes())} Uhr`;
};
// ------------------------------------------------------------------ Ende „Animierter Aktualisieren-Knopf“

// ------------------------------------------------------------------ Auswahllisten von A bis Z (gleich in allen peBs-Karten)
// Regel des Nutzers (30.12.2026): Auswahllisten sind alphabetisch von A bis Z sortiert – deutsch, Groß/klein egal, Umlaute
// beim Grundbuchstaben, Zahlen nach ihrem Wert. Sortiert werden alle <datalist> (Vorschläge beim Tippen) und jedes
// <select> mit dem Attribut data-pebs-az. Oben bleiben Einträge mit leerem Wert („alle“, „automatisch“, „bitte wählen“),
// unten Einträge zum Neuanlegen (Wert beginnt mit „+“ oder „__“, oder ist „-“). Die Auswahl bleibt erhalten. Kein
// data-pebs-az bekommen Listen mit eigener Reihenfolge: Zeiträume, Jahre, Sortierung, Zustand, Einheiten, Stufen.
// Eine <datalist> mit eigener Reihenfolge bekommt data-pebs-az="aus".
// Einbinden: PebsAz.anbinden(shadowRoot) – auch für Fenster mit eigener Wurzel; mehrfaches Anbinden schadet nicht.
class PebsAz {
  static vergleich(a, b) {
    return String(a ?? "").localeCompare(String(b ?? ""), "de", { sensitivity: "base", numeric: true });
  }

  static ordnen(wurzel) {
    for (const liste of wurzel.querySelectorAll("select[data-pebs-az], datalist")) {
      if (liste.getAttribute("data-pebs-az") === "aus") continue;
      const wahl = liste.tagName === "SELECT";
      const vorher = wahl ? liste.value : null;
      let bewegt = false;
      for (const eltern of [liste, ...liste.querySelectorAll("optgroup")]) {
        const alt = [...eltern.children].filter((o) => o.tagName === "OPTION");
        if (alt.length < 2) continue;
        const neu = alt.map((o, i) => {
          const wert = o.hasAttribute("value") ? o.getAttribute("value") : o.textContent.trim();
          const rang = !wahl ? 1 : wert === "" ? 0 : /^(\+|__)|^-$/.test(wert) ? 2 : 1;
          return { o, i, rang, text: (wahl ? o.textContent : wert || o.textContent).trim() };
        }).sort((a, b) => a.rang - b.rang || (a.rang === 1 ? PebsAz.vergleich(a.text, b.text) : 0) || a.i - b.i).map((x) => x.o);
        if (neu.every((o, i) => o === alt[i])) continue;
        const platz = alt.map((o) => { const p = document.createComment(""); eltern.replaceChild(p, o); return p; });
        platz.forEach((p, i) => eltern.replaceChild(neu[i], p));
        bewegt = true;
      }
      if (bewegt && wahl && liste.value !== vorher) liste.value = vorher;
    }
  }

  static anbinden(wurzel) {
    if (!wurzel || PebsAz.gebunden.has(wurzel) || typeof MutationObserver === "undefined") return;
    PebsAz.gebunden.add(wurzel);
    const beobachter = new MutationObserver(() => lauf());
    const lauf = () => {
      beobachter.disconnect(); // das eigene Umsortieren nicht wieder beobachten
      try { PebsAz.ordnen(wurzel); } catch (_e) { /* eine Liste, die sich nicht sortieren lässt, bleibt, wie sie ist */ }
      beobachter.observe(wurzel, { childList: true, subtree: true });
    };
    lauf();
  }
}
PebsAz.gebunden = new WeakSet();
// ------------------------------------------------------------------ Ende „Auswahllisten von A bis Z“

// ------------------------------------------------------------------ Auf- und Zuklappen (gleich in allen peBs-Karten)
// Jeder aufklappbare Bereich (<details>) zeigt rechts in seiner Überschrift einen Doppelpfeil als Markierung: nach unten =
// lässt sich aufklappen, nach oben = ist offen. Die ganze Zeile der Überschrift reagiert auf Tipp und Klick, ein Tipp auf
// eine offene Überschrift klappt den Bereich wieder zu. Ist ein Bereich offen, steht an seinem Ende die Zeile „Zuklappen“
// mit Doppelpfeil nach oben – auch sie reagiert auf ganzer Breite. Danach rollt die Überschrift wieder ins Bild, falls sie
// nach oben hinausgeschoben war. Am Aufbau der Karte ändert sich nichts: Pfeil und Zeile unten sind reine Gestaltung
// (::after), der Tipp auf die Zeile unten wird an der Wurzel abgefangen; die Karte erfährt das Zuklappen wie gewohnt über
// „toggle“. Ausnehmen: <details data-pebs-klapp="aus"> (z. B. Menüs, die nur wie ein Aufklapp-Bereich gebaut sind).
// Bereiche mit eigenem Verfahren (die Karte merkt sich selbst, was offen ist, und zeichnet neu; ab 02.01.2027): In die Zeile
// oben kommt ${PebsKlappen.kopf(offen)} – Doppelpfeil rechts, mit kopf(offen, true) steht davor „aufklappen“ bzw.
// „zuklappen“, mit kopf(offen, false, true) sitzt der Pfeil oben (der aufgeklappte Inhalt steckt in derselben Zeile). Ans
// Ende des offenen Bereichs kommt ${PebsKlappen.fuss(`data-aktion="…"`)} mit genau den data-Angaben der Zeile oben: eine
// Zeile über die ganze Breite, die dasselbe auslöst; danach rollt die Zeile oben wieder ins Bild. Ein kleiner Knopf oder Link,
// der darunter etwas aufklappt, bekommt ${PebsKlappen.kopfKlein(offen)}: kleiner Doppelpfeil hinter dem Text.
// Einbinden: PebsKlappen.anbinden(shadowRoot) – auch für Fenster mit eigener Wurzel; mehrfaches Anbinden schadet nicht.
class PebsKlappen {
  static anbinden(wurzel) {
    if (!wurzel) return null;
    let k = PebsKlappen.gebunden.get(wurzel);
    if (!k) {
      k = new PebsKlappen(wurzel);
      PebsKlappen.gebunden.set(wurzel, k);
    }
    return k;
  }

  constructor(wurzel) {
    this.wurzel = wurzel;
    try {
      const blatt = new CSSStyleSheet();
      blatt.replaceSync(PebsKlappen.stil());
      wurzel.adoptedStyleSheets = [...(wurzel.adoptedStyleSheets || []), blatt];
    } catch (e) {
      return; // ältere Browser oder Tests ohne echtes DOM: ohne Pfeil und ohne Zeile unten
    }
    if (typeof wurzel.addEventListener !== "function") return;
    wurzel.addEventListener("click", (e) => this.klick(e));
    wurzel.addEventListener("click", (e) => this.fussKlick(e), true);
    wurzel.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || (e.key !== "Enter" && e.key !== " ") || !e.target?.classList?.contains("pebs-klapp-fuss")) return;
      e.preventDefault();
      e.target.click();
    });
  }

  // Angaben für die Zeile oben eines Bereichs mit eigenem Verfahren
  static kopf(auf, wort = false, innen = false) {
    return ` data-pebs-kopf="${auf ? "auf" : "zu"}"${wort ? " data-pebs-wort" : ""}${innen ? " data-pebs-innen" : ""}`;
  }

  // kleiner Doppelpfeil hinter einem Knopf oder Link, der darunter etwas aufklappt
  static kopfKlein(auf) {
    return ` data-pebs-auf="${auf ? "auf" : "zu"}"`;
  }

  // Zeile „Zuklappen“ unten; angaben = dieselben data-Angaben wie in der Zeile oben
  static fuss(angaben, text = "Zuklappen") {
    return `<div class="pebs-klapp-fuss" role="button" tabindex="0" ${angaben}>${text}</div>`;
  }

  // Tipp auf „Zuklappen“ unten: Die Karte klappt selbst zu (gleiche data-Angaben) – hier rollt nur die Zeile oben ins Bild
  fussKlick(e) {
    const f = e.target?.closest?.(".pebs-klapp-fuss");
    if (!f || typeof requestAnimationFrame !== "function") return;
    const daten = [...f.attributes].filter((a) => a.name.startsWith("data-") && !/^data-pebs-(kopf|auf|wort|innen|weiter)$/.test(a.name));
    if (!daten.length) return;
    const passt = (el) => daten.every((a) => el.getAttribute(a.name) === a.value);
    const wahl = daten.map((a) => `[${a.name}]`).join("");
    const zeigen = (rest) => {
      const kopf = [...this.wurzel.querySelectorAll(`[data-pebs-kopf]${wahl}, [data-pebs-auf]${wahl}`)].find(passt);
      if (kopf && (kopf.getAttribute("data-pebs-kopf") || kopf.getAttribute("data-pebs-auf")) === "zu") {
        if (typeof PebsPosition !== "undefined" && PebsPosition.zeigen) return PebsPosition.zeigen(kopf);
        const r = kopf.getBoundingClientRect();
        const hoehe = window.innerHeight || document.documentElement.clientHeight;
        if (r.top < 64 || r.top > hoehe - 40) kopf.scrollIntoView({ block: "center", behavior: "auto" });
      } else if (rest) setTimeout(() => zeigen(rest - 1), 120);
    };
    requestAnimationFrame(() => requestAnimationFrame(() => zeigen(5)));
  }

  // Ein Klick, der den Bereich selbst trifft (nicht seinen Inhalt), und zwar in der Zeile ganz unten
  klick(e) {
    const d = e.target;
    if (!d || d.localName !== "details" || !d.open || d.getAttribute("data-pebs-klapp") === "aus") return;
    if (!PebsKlappen.inZeileUnten(d, e.clientY)) return;
    e.preventDefault();
    d.open = false;
    const kopf = d.querySelector(":scope > summary") || d;
    const zeigen = () => {
      const r = kopf.getBoundingClientRect();
      const hoehe = window.innerHeight || document.documentElement.clientHeight;
      if (r.top < 64 || r.bottom > hoehe) kopf.scrollIntoView({ block: "center", behavior: "auto" });
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(zeigen);
    else zeigen();
  }

  static inZeileUnten(d, y) {
    const r = d.getBoundingClientRect();
    let hoehe = 40, rand = 0;
    try {
      const zeile = getComputedStyle(d, "::after"), eigen = getComputedStyle(d);
      const px = (v) => parseFloat(v) || 0;
      hoehe = (px(zeile.height) || 20) + px(zeile.paddingTop) + px(zeile.paddingBottom) + px(zeile.borderTopWidth);
      rand = px(eigen.paddingBottom) + px(eigen.borderBottomWidth);
    } catch (e) {
      /* dann mit den üblichen Maßen */
    }
    return y >= r.bottom - rand - hoehe - 1 && y <= r.bottom;
  }

  static pfeil(pfad) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#8a8a8a" d="${pfad}"/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }

  static stil() {
    const K = `details:not([data-pebs-klapp="aus"])`;
    const runter = PebsKlappen.pfeil("M16.59,5.59L18,7L12,13L6,7L7.41,5.59L12,10.17L16.59,5.59M16.59,11.59L18,13L12,19L6,13L7.41,11.59L12,16.17L16.59,11.59Z");
    const hoch = PebsKlappen.pfeil("M7.41,18.41L6,17L12,11L18,17L16.59,18.41L12,13.83L7.41,18.41M7.41,12.41L6,11L12,5L18,11L16.59,12.41L12,7.83L7.41,12.41Z");
    return `
      ${K} > summary { cursor: pointer; list-style: none; position: relative; box-sizing: border-box; padding-right: 30px;
        min-height: 28px; -webkit-tap-highlight-color: transparent; }
      ${K} > summary::-webkit-details-marker { display: none; }
      ${K} > summary::marker { content: ""; }
      ${K} > summary::after { content: ""; position: absolute; right: 4px; top: 50%; width: 22px; height: 22px;
        margin: -11px 0 0; padding: 0; border: 0; transform: none; background: ${runter} center / 22px 22px no-repeat; }
      ${K}[open] > summary::after { background-image: ${hoch}; }
      ${K}[open]::after { content: "Zuklappen"; display: block; box-sizing: content-box; height: 20px; line-height: 20px;
        margin: 8px 0 0; padding: 10px 30px 10px 4px; border-top: 1px solid var(--divider-color, rgba(127, 127, 127, 0.3));
        color: var(--secondary-text-color, #727272); font-size: 13px; font-weight: 400; text-align: left; cursor: pointer;
        background: ${hoch} right 4px center / 22px 22px no-repeat; -webkit-tap-highlight-color: transparent; }
      [data-pebs-kopf] { position: relative; box-sizing: border-box; cursor: pointer; padding-right: 34px !important;
        -webkit-tap-highlight-color: transparent; }
      [data-pebs-kopf][data-pebs-innen] { padding-right: 0 !important; }
      [data-pebs-kopf]::after { content: ""; position: absolute; right: 6px; top: 50%; width: 22px; height: 22px; margin: -11px 0 0;
        padding: 0; border: 0; transform: none; background: #8a8a8a; pointer-events: none;
        -webkit-mask: ${runter} center / 22px 22px no-repeat; mask: ${runter} center / 22px 22px no-repeat; }
      [data-pebs-kopf="auf"]::after { -webkit-mask-image: ${hoch}; mask-image: ${hoch}; }
      [data-pebs-kopf][data-pebs-innen]::after { top: 10px; margin: 0; }
      [data-pebs-kopf][data-pebs-wort] { padding-right: 112px !important; }
      [data-pebs-kopf][data-pebs-wort]::before { content: "aufklappen"; position: absolute; right: 31px; top: 50%; height: 20px;
        margin: -10px 0 0; line-height: 20px; font-size: 12px; font-weight: 600; color: var(--primary-color, #03a9f4);
        white-space: nowrap; pointer-events: none; }
      [data-pebs-kopf="auf"][data-pebs-wort]::before { content: "zuklappen"; }
      [data-pebs-kopf][data-pebs-wort]::after { background: var(--primary-color, #03a9f4); }
      [data-pebs-auf]::after { content: ""; display: inline-block; flex: none; width: 16px; height: 16px; margin: 0 -2px 0 4px; padding: 0;
        border: 0; vertical-align: -3px; background: currentColor; -webkit-mask: ${runter} center / 16px 16px no-repeat;
        mask: ${runter} center / 16px 16px no-repeat; }
      [data-pebs-auf="auf"]::after { -webkit-mask-image: ${hoch}; mask-image: ${hoch}; }
      :is(.kpi, .kachel)[data-pebs-auf] { position: relative; }
      :is(.kpi, .kachel)[data-pebs-auf]::after { position: absolute; top: 7px; right: 8px; margin: 0; background: #8a8a8a; }
      .pebs-klapp-fuss { display: block; box-sizing: border-box; width: 100%; margin: 8px 0 2px; padding: 8px 34px 8px 10px;
        min-height: 36px; line-height: 20px; border: 0; border-radius: 8px; font-size: 13px; font-weight: 600; text-align: left;
        color: var(--secondary-text-color, #727272); cursor: pointer; user-select: none; -webkit-user-select: none;
        background: ${hoch} right 6px center / 22px 22px no-repeat rgba(127, 127, 127, 0.14);
        -webkit-tap-highlight-color: transparent; }
      @media (max-width: 480px) {
        [data-pebs-kopf][data-pebs-wort] { padding-right: 34px !important; }
        [data-pebs-kopf][data-pebs-wort]::before { display: none; }
      }
    `;
  }
}
PebsKlappen.gebunden = new WeakMap();
// ------------------------------------------------------------------ Ende „Auf- und Zuklappen“

// ------------------------------------------------------------------ An Ort und Stelle aufklappen (gleich in allen peBs-Karten)
// Was früher in einen anderen Reiter oder eine andere Karte sprang, öffnet sich direkt unter der angetippten Stelle (Regel vom
// 02.01.2027: „so wenig wie möglich rumspringen“, springen darf nur der Weg in den Persönlichen Berater). Ein zweiter Tipp oder
// „Zuklappen“ unten schließt wieder. Karte:
// - PebsEinblenden.fuer(this) gibt die Instanz der Karte; im Konstruktor einmal .orte = "…" setzen (Selektoren, hinter deren
//   nächstem Vorfahren des Auslösers der Bereich stehen soll) und .aktionen = (el) => true/false (wer bekommt den Doppelpfeil).
// - Beim Antippen: .umschalten(el, () => html, laden) – html wird bei jedem Zeichnen neu geholt; laden (freiwillig, async) läuft
//   einmal beim Öffnen, danach wird gezeichnet.
// - Nach jedem Zeichnen der Karte, vor dem Anbinden der Klicks: .zeichnen(). Beim Wechsel des Reiters: .leeren().
// Der Auslöser wird an seinen data-Angaben und seiner Nummer unter gleichen wiedererkannt, in Bereichen mit dem äußeren.
class PebsEinblenden {
  static fuer(karte) {
    let e = PebsEinblenden.alle.get(karte);
    if (!e) {
      e = new PebsEinblenden(karte);
      PebsEinblenden.alle.set(karte, e);
    }
    return e;
  }

  constructor(karte) {
    this.karte = karte;
    this.offen = new Map();
    this.nr = 0;
    this.orte = ".knoepfe, .links, .chips, li, .klein, p";
    this.aktionen = null;
    try {
      const blatt = new CSSStyleSheet();
      blatt.replaceSync(`.pebs-ein { margin: 6px 0 10px; padding: 8px 10px; border: 2px solid var(--primary-color, #03a9f4); border-radius: 10px;
          background: var(--card-background-color, #fff); color: var(--primary-text-color, #212121); cursor: default; grid-column: 1 / -1; min-width: 0;
          box-sizing: border-box; text-align: left; }
        .pebs-ein .pebs-ein { border-width: 1px; } tr.pebs-ein-zeile > td { padding: 0 !important; }`);
      const w = karte.shadowRoot;
      w.adoptedStyleSheets = [...(w.adoptedStyleSheets || []), blatt];
    } catch (e) {
      /* ohne eigenen Stil (Tests ohne echtes DOM) */
    }
  }

  static daten(el) {
    return [...el.attributes].filter((a) => a.name.startsWith("data-") && !a.name.startsWith("data-pebs")).map((a) => [a.name, a.value]);
  }

  static merkmal(el) {
    return PebsEinblenden.daten(el).map((x) => x.join("=")).join("\n");
  }

  gleiche(innen, merkmal) {
    const w = innen || this.karte.shadowRoot;
    return [...w.querySelectorAll("[data-aktion], [data-a]")].filter((x) => !x.classList.contains("pebs-klapp-fuss") && (x.closest(".pebs-ein") || null) === (innen || null) && PebsEinblenden.merkmal(x) === merkmal);
  }

  neuZeichnen() {
    const k = this.karte;
    const f = k._darstellen || k._render || k._zeichnen;
    if (f) f.call(k);
  }

  zu(nr) {
    const weg = new Set([nr]);
    for (const [k, e] of this.offen) if (weg.has(e.innen)) weg.add(k);
    weg.forEach((k) => this.offen.delete(k));
  }

  leeren() {
    this.offen.clear();
  }

  umschalten(el, inhalt, laden = null) {
    const innen = el.closest(".pebs-ein");
    const in_ = innen ? Number(innen.getAttribute("data-pebs-ein")) : 0;
    if (innen && el.classList.contains("pebs-klapp-fuss")) {
      this.zu(in_);
      this.neuZeichnen();
      return;
    }
    const merkmal = PebsEinblenden.merkmal(el);
    const n = Math.max(0, this.gleiche(innen, merkmal).indexOf(el));
    const da = [...this.offen].find(([, e]) => e.innen === in_ && e.merkmal === merkmal && e.n === n);
    if (da) {
      this.zu(da[0]);
      this.neuZeichnen();
      return;
    }
    this.nr += 1;
    const nr = this.nr;
    this.offen.set(nr, { innen: in_, merkmal, n, inhalt, daten: PebsEinblenden.daten(el) });
    this.neuZeichnen();
    if (typeof PebsPosition !== "undefined") PebsPosition.zeigen(this.karte.shadowRoot.querySelector(`.pebs-ein[data-pebs-ein="${nr}"]`));
    if (laden) Promise.resolve(laden()).then(() => { if (this.offen.has(nr)) this.neuZeichnen(); });
  }

  zeichnen() {
    const w = this.karte.shadowRoot;
    if (!w || typeof w.querySelectorAll !== "function") return;
    w.querySelectorAll(".pebs-ein, tr.pebs-ein-zeile").forEach((x) => x.remove());
    this.marken(w);
    for (const [nr, e] of this.offen) {
      const innen = e.innen ? w.querySelector(`.pebs-ein[data-pebs-ein="${e.innen}"]`) : null;
      if (e.innen && !innen) continue;
      const el = this.gleiche(innen, e.merkmal)[e.n];
      if (!el) continue;
      for (const a of ["data-pebs-kopf", "data-pebs-auf"]) if (el.hasAttribute(a)) el.setAttribute(a, "auf");
      el.setAttribute("aria-expanded", "true");
      let html = "";
      try {
        html = e.inhalt();
      } catch (x) {
        html = `<div>Nicht darstellbar: ${String(x.message || x).replace(/[<&]/g, "")}</div>`;
      }
      const angaben = e.daten.map(([a, v]) => `${a}="${String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"`).join(" ");
      const ruhig = e.daten.some(([a]) => a === "data-a") ? "data-a" : "data-aktion"; // Tipp auf den Inhalt löst außen nichts aus
      const kasten = `<div class="pebs-ein" data-pebs-ein="${nr}" ${ruhig}="nichts">${html}${PebsKlappen.fuss(angaben)}</div>`;
      const zeile = el.closest("tr");
      if (zeile) zeile.insertAdjacentHTML("afterend", `<tr class="pebs-ein-zeile"><td colspan="${zeile.children.length}">${kasten}</td></tr>`);
      else (el.hasAttribute("data-pebs-kopf") ? el : el.closest(this.orte) || el).insertAdjacentHTML("afterend", kasten);
      this.marken(w.querySelector(`.pebs-ein[data-pebs-ein="${nr}"]`));
    }
  }

  marken(ort) {
    if (!this.aktionen || !ort) return;
    for (const el of ort.querySelectorAll("[data-aktion], [data-a]")) {
      if (el.classList.contains("pebs-klapp-fuss") || el.hasAttribute("data-pebs-kopf") || el.hasAttribute("data-pebs-auf") || !this.aktionen(el)) continue;
      el.setAttribute("data-pebs-auf", "zu");
      el.setAttribute("aria-expanded", "false");
    }
  }
}
PebsEinblenden.alle = new WeakMap();
// ------------------------------------------------------------------ Ende „An Ort und Stelle aufklappen“

// ------------------------------------------------------------------ Fragezeichen und Zahnrad (gleich in allen peBs-Karten)
// Über der Karte steht rechts außen eine schmale Zeile mit zwei Zeichen: Fragezeichen = Erklärungen (grün umrandet),
// Zahnrad = Einstellungen (blau umrandet). Nur die Zeichen öffnen (nicht die Zeile, kein Pfeil nach unten); der Bereich
// geht direkt darunter auf und schiebt die Karte nach unten. Oben und unten hat er je eine Zeile in der Rahmenfarbe mit
// Pfeil nach oben, die auf ganzer Breite schließt. Die Erklärungen sind nach Abschnitten gegliedert (Balken über die
// ganze Breite): „Zu den Einstellungen“ (nur solange sie offen sind), „Zum Reiter …“ (nur der gerade offene), „Allgemein“.
// Muster: peBs FRITZ!Box-Infos 1.14.0 (Wünsche des Nutzers vom 30.12.2026); Stand des Bausteins: 30.12.2026.
//
// Einbinden (Karten, die alles neu zeichnen – shadowRoot.innerHTML = …):
//   direkt nach dem Zeichnen, vor dem Anbinden der Klicks:
//     PebsLeiste.zeichnen(this, { hilfe: () => [[titel, html], …], einst: () => html, geaendert: bool, neu: () => this._render() });
//   hilfe  – Abschnitte der Erklärungen; leere fallen weg. Fehlt hilfe, gibt es kein Fragezeichen.
//   einst  – eigene Einstellungen der Karte als HTML (wird in den blauen Bereich gesetzt). Fehlt einst, zeigt die Karte
//            das Zahnrad nur, wenn „peBs Menü-Zahlen“ Schalter für sie hat (es fragt dann pebsEinstellungenPlatz() ab).
//   einstHilfe – Erklärung zu den Einstellungen (HTML), steht bei offenen Einstellungen als erster Abschnitt.
//   geaendert – oranger Punkt am Zahnrad (nicht gespeicherte Änderungen).
//   schonen – true: Erklärungen und Einstellungen nur bei Änderung neu setzen, die Einstellungen nie, während darin
//            getippt wird (für Karten, die nur Teile neu zeichnen und ihre Klicks an der Wurzel abfangen).
//   neu    – zeichnet die Karte neu, wenn ein Bereich auf- oder zugeht. Fehlt neu (Karten, die ihr Gerüst nur einmal bauen),
//            zeichnet nur der Baustein seine Zeile und Bereiche neu.
//   In der Karte außerdem: pebsEinstellungenPlatz() { return PebsLeiste.platz(this); }
// Der Baustein hält seine Zeile und die beiden Bereiche in einem eigenen Knoten und setzt ihn nach jedem Zeichnen wieder
// an den Anfang – so überleben die Schalter von „peBs Menü-Zahlen“ das Neuzeichnen. Offen/zu merkt er sich selbst:
// PebsLeiste.offen(karte, "einst" | "hilfe") und PebsLeiste.oeffnen(karte, name, auf = true, zeichnen = true).
class PebsLeiste {
  static stand(karte) {
    return (karte._pl ||= { hilfe: false, einst: false, mz: 0, knoten: null, opt: {}, gebunden: false });
  }

  static offen(karte, name) { return !!PebsLeiste.stand(karte)[name === "hilfe" ? "hilfe" : "einst"]; }

  static oeffnen(karte, name, auf = true, zeichnen = true) {
    const p = PebsLeiste.stand(karte), n = name === "hilfe" ? "hilfe" : "einst";
    if (p[n] === !!auf) return;
    p[n] = !!auf;
    if (!zeichnen) return;
    if (typeof p.opt.neu === "function") p.opt.neu(); else PebsLeiste.zeichnen(karte, p.opt); // ohne „neu“ zeichnet nur der Baustein neu
  }

  // Für „peBs Menü-Zahlen“ (ab 2.14.0): Platz für seine Schalter, solange die Einstellungen offen sind
  static platz(karte) {
    const p = PebsLeiste.stand(karte), neu = !PebsLeiste.mzDa(p);
    p.mz = Date.now();
    if (neu && p.knoten) PebsLeiste.leiste(karte); // jetzt ist bekannt, dass es Schalter gibt: Zahnrad zeigen
    return p.einst && p.knoten ? p.knoten.querySelector("#pl-mz") : null;
  }

  static mzDa(p) { return Date.now() - p.mz < 20000; }

  static esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

  static bauen(karte) {
    const p = PebsLeiste.stand(karte);
    if (p.knoten) return p.knoten;
    const k = p.knoten = document.createElement("div");
    k.id = "pl";
    const zu = (name, icon, text) => `<div id="pl-${name}" class="pl pl-${name}" hidden><button type="button" class="pl-zu" data-pl="${name}-zu" title="${text} schließen"><ha-icon icon="${icon}"></ha-icon><span>${text}</span><i class="pl-version"></i><b>▴</b></button><div id="pl-${name}-inhalt" class="pl-inhalt"></div>${name === "einst" ? `<div id="pl-mz" class="pl-inhalt pl-mz"></div>` : ""}<button type="button" class="pl-zu unten" data-pl="${name}-zu" data-unten="1" title="${text} schließen"><b>▴</b>${text} schließen</button></div>`;
    k.innerHTML = `<style>${PebsLeiste.stil()}</style><div id="pl-leiste"></div>${zu("hilfe", "mdi:help-circle-outline", "Erklärungen")}${zu("einst", "mdi:cog-outline", "Einstellungen")}`;
    return k;
  }

  static binden(karte) {
    const p = PebsLeiste.stand(karte), w = karte.shadowRoot;
    if (p.gebunden || !w || typeof w.addEventListener !== "function") return;
    p.gebunden = true;
    w.addEventListener("click", (ev) => {
      const el = (ev.composedPath?.() || []).find((x) => x?.dataset?.pl);
      if (!el || !p.knoten?.contains(el)) return;
      ev.stopPropagation();
      const a = el.dataset.pl;
      if (a === "hilfe") PebsLeiste.oeffnen(karte, "hilfe", !p.hilfe);
      else if (a === "einst") PebsLeiste.oeffnen(karte, "einst", !p.einst);
      else if (a === "hilfe-zu" || a === "einst-zu") {
        PebsLeiste.oeffnen(karte, a.startsWith("hilfe") ? "hilfe" : "einst", false);
        // unten geschlossen: die Zeile mit den Zeichen wieder ins Bild holen (nur so weit wie nötig)
        if (el.dataset.unten) {
          const z = p.knoten.querySelector("#pl-leiste");
          if (typeof PebsPosition !== "undefined" && PebsPosition.zeigen) PebsPosition.zeigen(z);
        }
      }
    }, true);
  }

  static leiste(karte) {
    const p = PebsLeiste.stand(karte), o = p.opt, ziel = p.knoten.querySelector("#pl-leiste");
    const mitHilfe = typeof o.hilfe === "function", mitEinst = typeof o.einst === "function" || PebsLeiste.mzDa(p);
    if (!mitEinst && p.einst) p.einst = false;
    const html = !mitHilfe && !mitEinst ? "" : `<div class="pl-leiste">${mitHilfe ? `<button type="button" class="pl-knopf pl-k-hilfe${p.hilfe ? " an" : ""}" data-pl="hilfe" aria-expanded="${p.hilfe}" aria-label="Erklärungen" title="Erklärungen zu dem, was gerade offen ist"><ha-icon icon="mdi:help-circle-outline"></ha-icon></button>` : ""}${mitEinst ? `<button type="button" class="pl-knopf pl-k-einst${p.einst ? " an" : ""}" data-pl="einst" aria-expanded="${p.einst}" aria-label="Einstellungen" title="Einstellungen${o.geaendert ? " – nicht gespeicherte Änderungen" : ""}"><ha-icon icon="mdi:cog-outline"></ha-icon>${o.geaendert ? `<span class="pl-punkt">•</span>` : ""}</button>` : ""}</div>`;
    if (p.leisteHtml !== html) { ziel.innerHTML = html; p.leisteHtml = html; }
  }

  static zeichnen(karte, opt = {}) {
    const w = karte.shadowRoot;
    if (!w || typeof document === "undefined" || typeof w.insertBefore !== "function") return; // Tests ohne echtes DOM: ohne Zeile
    const p = PebsLeiste.stand(karte);
    p.opt = opt;
    const k = PebsLeiste.bauen(karte);
    PebsLeiste.binden(karte);
    if (w.firstChild !== k) w.insertBefore(k, w.firstChild);
    // Versionsnummer der Karte rechts in der Kopfzeile beider Bereiche (opt.version), statt unten in den Erklärungen
    k.querySelectorAll(".pl-version").forEach((v) => { const nr = opt.version || karte.pebsVersion; const s = nr ? `Version ${nr}` : ""; if (v.textContent !== s) v.textContent = s; });
    PebsLeiste.leiste(karte);
    const teil = (titel, html) => (html ? `<div class="pl-teil"><div class="pl-titel">${titel}</div>${html}</div>` : "");
    const hilfe = k.querySelector("#pl-hilfe"), einst = k.querySelector("#pl-einst");
    // zuerst die Einstellungen: Ihre Erklärung („Zu den Einstellungen“) kann dabei erst entstehen
    einst.hidden = !p.einst;
    const eigen = p.einst && typeof opt.einst === "function" ? opt.einst() || "" : "";
    const ziel = k.querySelector("#pl-einst-inhalt");
    // schonen: Bereich nur bei Änderung neu setzen und nie, während darin getippt wird (Karten, die nur Teile neu zeichnen)
    const aktiv = w.activeElement, tippt = opt.schonen && aktiv && ziel.contains(aktiv) && /^(INPUT|TEXTAREA|SELECT)$/.test(aktiv.tagName);
    if (!(opt.schonen && (tippt || p.einstHtml === eigen))) { ziel.innerHTML = eigen; p.einstHtml = eigen; }
    ziel.hidden = !eigen;
    const hilfeAuf = p.hilfe && typeof opt.hilfe === "function";
    hilfe.hidden = !hilfeAuf;
    const hilfeHtml = hilfeAuf
      ? (p.einst && opt.einstHilfe ? teil("Zu den Einstellungen", typeof opt.einstHilfe === "function" ? opt.einstHilfe() : opt.einstHilfe) : "")
        + (opt.hilfe() || []).filter(Boolean).map(([t, h]) => teil(t, h)).join("")
      : "";
    // schonen: Aufgeklapptes bleibt offen, solange sich der Text nicht ändert
    if (!(opt.schonen && p.hilfeHtml === hilfeHtml)) { k.querySelector("#pl-hilfe-inhalt").innerHTML = hilfeHtml; p.hilfeHtml = hilfeHtml; }
  }

  static stil() {
    const grund = "var(--card-background-color, var(--ha-card-background, #fff))";
    return `
      #pl { display: block; color: var(--primary-text-color); font-size: 14px; }
      .pl-leiste { display: flex; justify-content: flex-end; align-items: center; gap: 2px; min-height: 32px; padding: 0 8px; }
      .pl-knopf { position: relative; flex: none; display: flex; align-items: center; justify-content: center; width: 40px; height: 32px; padding: 0; border: 0; border-radius: 8px; background: none; color: var(--secondary-text-color); cursor: pointer; --mdc-icon-size: 20px; }
      .pl-knopf:hover, .pl-knopf:focus-visible { color: var(--primary-color); background: color-mix(in srgb, var(--primary-color) 10%, transparent); outline: none; }
      .pl-knopf.pl-k-einst.an { color: #1976d2; } .pl-knopf.pl-k-hilfe.an { color: var(--success-color, #43a047); }
      .pl-punkt { position: absolute; top: -2px; right: 4px; font-size: 20px; line-height: 1; color: var(--accent-color, #ff9800); }
      .pl { --pl-farbe: #1976d2; --pl-grund: color-mix(in srgb, var(--primary-text-color) 7%, ${grund}); --pl-kopf: color-mix(in srgb, var(--primary-text-color) 28%, ${grund});
        margin: 0 8px 8px; border: 2px solid var(--pl-farbe); border-radius: 12px; overflow: hidden; background: var(--pl-grund); color: var(--primary-text-color); }
      .pl[hidden], .pl-inhalt[hidden] { display: none; }
      .pl-hilfe { --pl-farbe: var(--success-color, #43a047); --pl-grund: color-mix(in srgb, var(--success-color, #43a047) 9%, ${grund}); --pl-kopf: color-mix(in srgb, var(--success-color, #43a047) 46%, ${grund}); }
      .pl-zu { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 26px; margin: 0; padding: 2px 12px; border: 0; border-radius: 0; background: var(--pl-farbe); font: inherit; font-size: 13px; font-weight: 600; color: #fff; cursor: pointer; text-align: left; --mdc-icon-size: 16px; }
      .pl-zu span { flex: 1; min-width: 0; } .pl-zu .pl-version { flex: none; font-style: normal; font-weight: 400; font-size: 12px; opacity: .9; } .pl-zu b { flex: none; font-size: 13px; padding: 0 6px; }
      .pl-zu.unten { justify-content: center; font-weight: 500; } .pl-zu.unten b { padding: 0 6px 0 0; }
      .pl-inhalt { padding: 6px 12px 8px; } .pl-mz:empty { display: none; } .pl-inhalt:not([hidden]) + .pl-mz { border-top: 1px solid var(--divider-color); }
      .pl-titel { margin: 10px -12px 4px; padding: 6px 12px; background: var(--pl-kopf); font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--primary-text-color); }
      .pl-hilfe .pl-inhalt { padding-top: 0; } .pl-hilfe .pl-teil:first-child > .pl-titel { margin-top: 0; }
      .pl-einst #pl-einst-inhalt h3, .pl-einst #pl-einst-inhalt h4 { margin: 14px -12px 8px; padding: 6px 12px; background: var(--pl-kopf); font-size: 13.5px; font-weight: 700; display: flex; align-items: center; gap: 6px; }
      .pl-einst #pl-einst-inhalt > :first-child > h4:first-child, .pl-einst #pl-einst-inhalt > h4:first-child { margin-top: -6px; }
      /* Einstellungen, die die Karte bisher als eigenen Kasten (.einst) in sich zeigte: ohne dessen Rahmen */
      #pl .pl-einst .einst { border: 0; border-radius: 0; padding: 0; margin: 0; background: none; }
      /* Einstellungen, die die Karte bisher als Fenster (.dialog) zeigte: hier ohne Kasten, Schatten und feste Breite */
      #pl .pl-einst .dialog { position: static; width: auto; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; border-radius: 0; box-shadow: none; background: none; overflow: visible; transform: none; animation: none; }
      /* … oder als Kasten in der Kopfzeile (.panel.settings mit eigener Überschrift .p-title) */
      #pl .pl-einst .panel { max-width: none; margin: 0; padding: 0; border: 0; border-radius: 0; box-shadow: none; background: none; }
      #pl .pl-einst .panel > .p-title:first-child { display: none; }
      /* Erklärungen als Zeilen – gleich, wie die Karte ihre zugeklappten Erklärungen baut (details.pebs-hilfe, .hilfe, .erkl …) */
      #pl .pl-hilfe details { margin: 0; padding: 0; border: 0; border-radius: 0; background: none; box-shadow: none; }
      #pl .pl-hilfe details + details { border-top: 1px solid color-mix(in srgb, var(--pl-farbe) 18%, transparent); }
      #pl .pl-hilfe details > summary { display: flex; align-items: center; gap: 6px; margin: 0; padding: 8px 0; font-size: 14px; font-weight: 400; color: var(--primary-text-color); cursor: pointer; list-style: none; }
      #pl .pl-hilfe details > summary::-webkit-details-marker { display: none; }
      #pl .pl-hilfe details > summary ha-icon { --mdc-icon-size: 18px; flex: none; color: var(--secondary-text-color); transform: none; }
      #pl .pl-hilfe details > summary .pebs-hilfe-pfeil, #pl .pl-hilfe details > summary .pfeil, #pl .pl-hilfe details > summary ha-icon[icon^="mdi:chevron"] { display: none; }
      #pl .pl-hilfe details > :not(summary) { font-size: 13.5px; line-height: 1.45; color: var(--primary-text-color); }
      #pl .pl-hilfe details ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 5px; }
      #pl .pl-hilfe details p { margin: 6px 0 0; }
      /* Aufklappbare Zeilen hinterlegt: zugeklappt grau, aufgeklappt oben und unten in der Farbe des Bereichs (hellgrün bzw. hellblau) */
      .pl { --pl-zeile: color-mix(in srgb, var(--primary-text-color) 9%, var(--pl-grund)); --pl-zeile-offen: color-mix(in srgb, var(--pl-farbe) 26%, var(--pl-grund)); }
      #pl .pl details > summary { background-color: var(--pl-zeile); }
      #pl .pl details[open] > summary, #pl .pl details[open]::after { background-color: var(--pl-zeile-offen); }
      #pl .pl details[open]::after { border-top: 0; color: var(--primary-text-color); }
      #pl .pl-hilfe details > summary { margin: 0 -12px; padding: 4px 42px 4px 12px; min-height: 0; }
      #pl .pl-hilfe details > summary::after { right: 12px; }
      #pl .pl-hilfe details[open]::after { margin: 10px -12px 0; padding: 2px 42px 2px 12px; background-position: right 12px center; }
      #pl .pl-einst details[open]::after { padding-top: 2px; padding-bottom: 2px; }
      /* Keine feinen Trennlinien zwischen den Abschnitten der Einstellungen: Die Überschriften-Balken trennen schon */
      #pl .pl-einst #pl-einst-inhalt section { border-top: 0; border-bottom: 0; margin: 0; padding: 0; }
      /* Kein Leerraum vor den Überschriften-Balken: oben direkt unter der Kopfzeile, dazwischen nur 6 px Luft zum Inhalt davor */
      #pl .pl-einst .pl-inhalt { padding-top: 0; }
      #pl .pl-einst #pl-einst-inhalt h3, #pl .pl-einst #pl-einst-inhalt h4 { margin-top: 6px; }
      #pl .pl-einst #pl-einst-inhalt > :first-child > h3:first-child, #pl .pl-einst #pl-einst-inhalt > :first-child > h4:first-child, #pl .pl-einst #pl-einst-inhalt > h3:first-child, #pl .pl-einst #pl-einst-inhalt > h4:first-child { margin-top: 0; }
      #pl .pl-einst #pl-einst-inhalt section > :last-child { margin-bottom: 0; }
      #pl .pl-einst #pl-einst-inhalt hr { display: none; }
      #pl .pl-hilfe details > :not(summary) { margin-top: 8px; }
      @media print { #pl { display: none; } }
    `;
  }
}
// ------------------------------------------------------------------ Ende „Fragezeichen und Zahnrad“

// ─── Auswahl als helles Feld mit Liste (gemeinsamer Baustein „PebsAuswahl“, Fassung 2 vom 1.1.2027) ───────────────────────────
// Wunsch des Nutzers (1.1.2027): Auswahlfelder sollen überall aussehen wie „Gerätekategorie“ in peBs Geräteverwaltung –
// helles Feld mit dem jetzigen Wert und Pfeil, antippen klappt darunter die Liste auf (ab 9 Einträgen mit Suchfeld).
// Gleich in allen peBs-Karten; Änderungen in allen Karten mitziehen.
// Einbinden: PebsAuswahl.anbinden(shadowRoot, "select.st-wahl") – das <select> bleibt im HTML der Karte (und in den
// Tests) unverändert; der Baustein blendet es aus, setzt beim Antippen einer Zeile seinen Wert und löst „change“ aus,
// die Karte merkt also nichts. Nach dem Neuzeichnen der Karte wird eine offene Liste wieder geöffnet.
// Fassung 2: (a) auch für <input list="…"> (Feld mit Vorschlägen): die Vorschläge stehen als Liste da, ein neuer Text
// wird über das Suchfeld angelegt („… neu anlegen“), der Baustein setzt den Wert und löst „input“ und „change“ aus
// (data-pebs-aw-neu="aus": nur Vorhandenes). (b) <select data-pebs-aw-neu>: Neues über das Suchfeld – der Baustein hängt
// eine <option> mit dem Text an und wählt sie; der Wert des Attributs nennt eine Option, die dann nicht gezeigt wird
// (z. B. „Neuer Grund …“). (c) Felder ohne st-wahl füllen die Zeile (pebs-aw-feld); data-pebs-aw-schmal: nur so breit
// wie der Text.
class PebsAuswahl {
  static anbinden(wurzel, auswahl = "select[data-pebs-auswahl]") {
    if (!wurzel || typeof wurzel.querySelectorAll !== "function" || typeof document === "undefined") return null;
    if (!wurzel.__pebsAuswahl) wurzel.__pebsAuswahl = new PebsAuswahl(wurzel, auswahl);
    return wurzel.__pebsAuswahl;
  }

  constructor(wurzel, auswahl) {
    this.wurzel = wurzel;
    this.auswahl = auswahl;
    this.offen = null; // { key, text, rollen }
    this.geplant = false;
    const an = (art, f) => { if (typeof wurzel.addEventListener === "function") wurzel.addEventListener(art, f, true); };
    an("click", (e) => this.klick(e));
    an("input", (e) => this.tippen(e));
    an("keydown", (e) => this.taste(e));
    if (typeof MutationObserver === "function") new MutationObserver(() => this.planen()).observe(wurzel, { childList: true, subtree: true });
    this.planen();
  }

  planen() {
    if (this.geplant) return;
    this.geplant = true;
    Promise.resolve().then(() => { this.geplant = false; try { this.pruefen(); } catch (e) { /* die Karte bleibt bedienbar */ } });
  }

  stil() {
    const w = this.wurzel;
    if (w.querySelector && w.querySelector("style[data-pebs-auswahl]")) return;
    const s = document.createElement("style");
    s.setAttribute("data-pebs-auswahl", "");
    s.textContent = PebsAuswahl.CSS;
    w.appendChild(s);
  }

  schluessel(sel, nr) {
    const teile = [...sel.attributes].filter((a) => a.name.startsWith("data-") && !["data-vorher", "data-spaeter", "data-pebs-aw", "data-pebs-x"].includes(a.name)).map((a) => `${a.name}=${a.value}`);
    return `${teile.join("|") || sel.name || sel.className.replace(/\s*pebs-aw-quelle/, "").replace(/\bst-(?!wahl)\S+/g, "").trim()}#${nr}`;
  }

  istFeld(sel) { return sel.tagName === "INPUT"; }

  // Einträge der Quelle: [{ gruppe }] und [{ wert, text, an, aus }]
  eintraege(sel) {
    if (this.istFeld(sel)) {
      const id = sel.getAttribute("list");
      const dl = id ? [...this.wurzel.querySelectorAll("datalist")].find((d) => d.id === id) : null;
      const werte = dl ? [...dl.querySelectorAll("option")].map((o) => o.value).filter(Boolean) : [];
      if (sel.value && !werte.some((w) => w.toLowerCase() === sel.value.toLowerCase())) werte.push(sel.value);
      const leer = sel.value && !sel.required ? [{ wert: "", text: (sel.getAttribute("placeholder") || "").trim() || "– kein Eintrag –", an: false }] : [];
      return [...leer, ...[...new Set(werte)].map((w) => ({ wert: w, text: w, an: w === sel.value }))];
    }
    const weg = sel.hasAttribute("data-pebs-aw-neu") ? sel.getAttribute("data-pebs-aw-neu") : null;
    const aus = [];
    const eine = (o) => { if (!o.hidden && !(weg && o.value === weg)) aus.push({ wert: o.value, text: o.textContent, an: o.selected, aus: o.disabled }); };
    for (const kind of sel.children) {
      if (kind.tagName === "OPTGROUP") { aus.push({ gruppe: kind.label }); [...kind.children].forEach(eine); } else if (kind.tagName === "OPTION") eine(kind);
    }
    return aus;
  }

  neuErlaubt(sel) { return this.istFeld(sel) ? sel.getAttribute("data-pebs-aw-neu") !== "aus" && !sel.readOnly : sel.hasAttribute("data-pebs-aw-neu"); }

  text(sel) {
    if (this.istFeld(sel)) return sel.value;
    const o = sel.options && sel.options[sel.selectedIndex];
    return o ? o.textContent : "";
  }

  pruefen() {
    const w = this.wurzel;
    const alle = [...w.querySelectorAll(this.auswahl)];
    if (!alle.length) { this.offen = null; return; }
    this.stil();
    const zahl = new Map();
    for (const sel of alle) {
      const roh = this.schluessel(sel, 0);
      const nr = zahl.get(roh) || 0;
      zahl.set(roh, nr + 1);
      const key = this.schluessel(sel, nr);
      let k = sel.nextElementSibling;
      if (!k || !k.classList || !k.classList.contains("pebs-aw-knopf")) {
        k = document.createElement("button");
        k.type = "button";
        k.innerHTML = `<span></span><ha-icon icon="mdi:chevron-down"></ha-icon>`;
        sel.classList.add("pebs-aw-quelle");
        sel.after(k);
      }
      const feld = !sel.classList.contains("st-wahl");
      const klassen = `pebs-aw-knopf ${feld ? (sel.hasAttribute("data-pebs-aw-schmal") ? "pebs-aw-schmal" : "pebs-aw-feld") : ""} ${[...sel.classList].filter((c) => /^st-/.test(c) && c !== "st-wahl").join(" ")}`.replace(/\s+/g, " ").trim();
      if (k.className !== klassen) k.className = klassen;
      if (k.dataset.pebsAw !== key) k.dataset.pebsAw = key;
      if (sel.dataset.pebsAw !== key) sel.dataset.pebsAw = key;
      const t = this.text(sel);
      const zeigen = t || (this.istFeld(sel) ? (sel.getAttribute("placeholder") || "").trim() || "Auswählen …" : "");
      if (k.firstElementChild.textContent !== zeigen) k.firstElementChild.textContent = zeigen;
      if (k.firstElementChild.classList.contains("pebs-aw-leer") !== !t) k.firstElementChild.classList.toggle("pebs-aw-leer", !t);
      const titel = sel.getAttribute("aria-label") || sel.title || "Auswahl";
      if (k.title !== (sel.title || "")) k.title = sel.title || "";
      if (k.getAttribute("aria-label") !== `${titel}: ${t}`) k.setAttribute("aria-label", `${titel}: ${t}`);
      if (k.disabled !== !!sel.disabled) k.disabled = !!sel.disabled;
      const auf = !!this.offen && this.offen.key === key;
      if (k.getAttribute("aria-expanded") !== String(auf)) {
        k.setAttribute("aria-expanded", String(auf));
        k.lastElementChild.setAttribute("icon", `mdi:chevron-${auf ? "up" : "down"}`);
      }
      const box = k.nextElementSibling && k.nextElementSibling.classList && k.nextElementSibling.classList.contains("pebs-aw-box") ? k.nextElementSibling : null;
      if (auf && !box) this.kasten(sel, k);
      if (!auf && box) box.remove();
    }
    if (this.offen && !alle.some((s) => s.dataset.pebsAw === this.offen.key)) this.offen = null;
  }

  zeilen(sel, text) {
    const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    const klein = String(text || "").trim().toLowerCase();
    const alle = this.eintraege(sel);
    let html = "";
    let kopf = "";
    for (const o of alle) {
      if (o.gruppe !== undefined) { kopf = `<div class="pebs-aw-gruppe">${esc(o.gruppe)}</div>`; continue; }
      if (klein && !o.text.toLowerCase().includes(klein)) continue;
      html += `${kopf}<button type="button" class="pebs-aw-zeile${o.an ? " an" : ""}" data-wert="${esc(o.wert)}"${o.aus ? " disabled" : ""}>${esc(o.text)}</button>`;
      kopf = "";
    }
    const neu = String(text || "").trim().replace(/\s+/g, " ");
    if (neu && this.neuErlaubt(sel) && !alle.some((o) => o.gruppe === undefined && o.wert !== "" && o.text.trim().toLowerCase() === klein)) html += `<button type="button" class="pebs-aw-zeile pebs-aw-neu" data-wert="${esc(neu)}" data-neu="1">„${esc(neu)}“ neu anlegen</button>`;
    if (!html && this.istFeld(sel) && !klein) return `<div class="pebs-aw-gruppe">noch nichts vorhanden – oben eintippen</div>`;
    return html || `<div class="pebs-aw-gruppe">nichts gefunden</div>`;
  }

  kasten(sel, k) {
    const o = this.offen;
    const box = document.createElement("div");
    box.className = "pebs-aw-box";
    box.dataset.pebsAwBox = o.key;
    const neu = this.neuErlaubt(sel);
    const viele = neu || this.eintraege(sel).length > 8;
    box.innerHTML = `${viele ? `<input type="search" class="pebs-aw-suche" maxlength="${Number(sel.getAttribute("maxlength")) || 80}" placeholder="${neu ? "Suchen oder neu …" : "Suchen …"}" aria-label="${neu ? "In der Liste suchen oder neu eingeben" : "In der Liste suchen"}" autocomplete="off">` : ""}<div class="pebs-aw-liste"></div>`;
    const liste = box.lastElementChild;
    if (viele) box.firstElementChild.value = o.text || "";
    liste.innerHTML = this.zeilen(sel, o.text);
    k.after(box);
    if (o.rollen) liste.scrollTop = o.rollen;
    liste.addEventListener("scroll", () => { if (this.offen) this.offen.rollen = liste.scrollTop; }, { passive: true });
    if (o.fokus && viele) { try { box.firstElementChild.focus({ preventScroll: true }); } catch (e) { /* ohne Fokus weiter */ } }
  }

  quelle(el) {
    const key = el && el.dataset && (el.dataset.pebsAw || (el.closest(".pebs-aw-box") || {}).dataset?.pebsAwBox);
    return key ? [...this.wurzel.querySelectorAll(this.auswahl)].find((s) => s.dataset.pebsAw === key) : null;
  }

  ziel(e) {
    const weg = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
    for (const el of weg) {
      if (el === this.wurzel) break;
      if (el && el.classList && (el.classList.contains("pebs-aw-knopf") || el.classList.contains("pebs-aw-zeile") || el.classList.contains("pebs-aw-box"))) return el;
    }
    return null;
  }

  klick(e) {
    const el = this.ziel(e);
    if (!el) return;
    e.stopPropagation();
    if (el.classList.contains("pebs-aw-box")) return; // Suchfeld und Zwischenraum: nichts weiter
    e.preventDefault();
    if (el.classList.contains("pebs-aw-knopf")) {
      if (el.disabled) return;
      const key = el.dataset.pebsAw;
      this.offen = this.offen && this.offen.key === key ? null : { key, text: "", rollen: 0 };
      this.pruefen();
      const box = this.offen && el.nextElementSibling;
      if (box && typeof PebsPosition !== "undefined" && typeof PebsPosition.zeigen === "function") { try { PebsPosition.zeigen(box, { ganz: true }); } catch (x) { /* bleibt, wo es ist */ } }
      return;
    }
    const sel = this.quelle(el);
    if (!sel || el.disabled) return;
    this.waehlen(sel, el.dataset.wert);
  }

  waehlen(sel, wert) {
    const anders = sel.value !== wert;
    this.offen = null;
    if (!this.istFeld(sel) && ![...sel.options].some((o) => o.value === wert)) { // neu angelegt
      const o = document.createElement("option");
      o.value = wert;
      o.textContent = wert;
      o.setAttribute("data-pebs-aw-eigen", ""); // die Karte erkennt daran: eben neu angelegt
      sel.appendChild(o);
    }
    sel.value = wert;
    this.pruefen();
    if (anders && this.istFeld(sel)) sel.dispatchEvent(new Event("input", { bubbles: true }));
    if (anders) sel.dispatchEvent(new Event("change", { bubbles: true }));
    this.planen();
  }

  tippen(e) {
    const feld = e.target && e.target.classList && e.target.classList.contains("pebs-aw-suche") ? e.target : (typeof e.composedPath === "function" ? e.composedPath()[0] : null);
    if (!feld || !feld.classList || !feld.classList.contains("pebs-aw-suche") || !this.offen) return;
    e.stopPropagation();
    const sel = this.quelle(feld);
    if (!sel) return;
    this.offen.text = feld.value;
    this.offen.fokus = true;
    this.offen.rollen = 0;
    feld.nextElementSibling.innerHTML = this.zeilen(sel, feld.value);
  }

  taste(e) {
    const feld = typeof e.composedPath === "function" ? e.composedPath()[0] : e.target;
    if (!feld || !feld.classList || !feld.classList.contains("pebs-aw-suche") || !this.offen) return;
    if (e.key === "Escape") { e.stopPropagation(); this.offen = null; this.pruefen(); return; }
    if (e.key !== "Enter") return;
    e.preventDefault();
    e.stopPropagation();
    const z = feld.nextElementSibling.querySelectorAll("button.pebs-aw-zeile:not([disabled])");
    const sel = this.quelle(feld);
    if (z.length === 1 && sel) this.waehlen(sel, z[0].dataset.wert);
  }
}
PebsAuswahl.CSS = `
  select.pebs-aw-quelle, input.pebs-aw-quelle { display:none !important; }
  button.pebs-aw-knopf.pebs-aw-feld { display:flex; width:100%; justify-content:space-between; min-height:36px; font-size:inherit; }
  button.pebs-aw-knopf.pebs-aw-schmal { font-size:inherit; min-height:36px; }
  button.pebs-aw-knopf > span.pebs-aw-leer { color:var(--secondary-text-color, #727272); }
  button.pebs-aw-zeile.pebs-aw-neu { color:var(--primary-color, #257de0); font-weight:600; }
  button.pebs-aw-knopf { display:inline-flex; align-items:center; gap:6px; max-width:100%; min-height:30px; box-sizing:border-box; margin:0; font:inherit; font-size:.86rem; line-height:1.2; font-weight:400; text-align:left; padding:5px 8px 5px 10px; border-radius:10px; border:1px solid var(--divider-color, rgba(127,127,127,.35)); background:var(--card-background-color, #fff); color:var(--primary-text-color, #212121); cursor:pointer; }
  button.pebs-aw-knopf > span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  button.pebs-aw-knopf ha-icon { --mdc-icon-size:18px; flex:none; color:var(--secondary-text-color, #727272); }
  button.pebs-aw-knopf[disabled] { opacity:.55; cursor:default; }
  button.pebs-aw-knopf:focus-visible, button.pebs-aw-zeile:focus-visible { outline:2px solid var(--primary-color, #257de0); outline-offset:1px; }
  button.pebs-aw-knopf.st-zu_pruefen > span { color: color-mix(in srgb, var(--warning-color, #ffa600) 70%, var(--primary-text-color, #212121)); font-weight:600; }
  button.pebs-aw-knopf.st-zu_klaeren > span { color: color-mix(in srgb, #e65100 75%, var(--primary-text-color, #212121)); font-weight:600; }
  button.pebs-aw-knopf.st-wartet > span, button.pebs-aw-knopf.st-spaeter > span { color: var(--primary-color, #257de0); font-weight:600; }
  button.pebs-aw-knopf.st-erledigt > span { color: var(--success-color, #43a047); }
  .pebs-aw-box { flex:1 1 100%; width:100%; box-sizing:border-box; border:1px solid var(--divider-color, rgba(127,127,127,.35)); border-radius:12px; padding:8px 10px; margin:6px 0; background:var(--secondary-background-color, rgba(127,127,127,.04)); color:var(--primary-text-color, #212121); font-size:.86rem; font-weight:400; font-style:normal; text-align:left; white-space:normal; cursor:default; }
  input.pebs-aw-suche { display:block; width:100%; box-sizing:border-box; font:inherit; font-size:.88rem; padding:7px 9px; margin:0 0 6px; border-radius:10px; border:1px solid var(--divider-color, rgba(127,127,127,.35)); background:var(--card-background-color, #fff); color:var(--primary-text-color, #212121); }
  .pebs-aw-liste { max-height:min(70vh, 560px); overflow-y:auto; overscroll-behavior:contain; }
  button.pebs-aw-zeile { display:block; width:100%; box-sizing:border-box; margin:0; text-align:left; font:inherit; color:inherit; background:none; border:0; border-top:1px solid var(--divider-color, rgba(127,127,127,.35)); border-radius:0; padding:9px 8px; cursor:pointer; overflow-wrap:anywhere; }
  button.pebs-aw-zeile:first-child, .pebs-aw-gruppe + button.pebs-aw-zeile { border-top:0; }
  button.pebs-aw-zeile.an { background:rgba(37,125,224,.12); }
  button.pebs-aw-zeile:hover { background:rgba(127,127,127,.12); }
  button.pebs-aw-zeile[disabled] { opacity:.5; cursor:default; }
  .pebs-aw-gruppe { font-size:.72rem; letter-spacing:.04em; text-transform:uppercase; color:var(--secondary-text-color, #727272); padding:8px 8px 3px; }
`;

// ------------------------------------------------------------------ Reiterleiste halten (gleich in allen peBs-Karten damit)
// Passt die Reiterleiste nicht ganz ins Bild, rollt sie waagerecht. Zeichnet die Karte alles neu, ist die Leiste ein neues
// Element und stünde wieder am Anfang – der gerade angetippte Reiter wäre nicht mehr zu sehen. Der Baustein merkt sich, wie
// weit sie gerollt ist, und setzt das vor dem nächsten Bild wieder ein. Nach einem Wechsel des Reiters (auch durch einen
// Sprung) rollt er nur so weit, dass der gewählte ganz zu sehen ist.
// Einbinden: PebsReiter.anbinden(this.shadowRoot) direkt nach attachShadow; mehrfaches Anbinden schadet nicht.
const PebsReiter = {
  gebunden: new WeakSet(),

  anbinden(wurzel, auswahl = ".tabs") {
    if (!wurzel || PebsReiter.gebunden.has(wurzel) || typeof MutationObserver === "undefined" || typeof wurzel.addEventListener !== "function") return;
    PebsReiter.gebunden.add(wurzel);
    let leiste = null; // die Leiste, die gerade im Bild ist
    let links = 0; // wie weit sie gerollt ist
    let reiter = ""; // der gewählte Reiter
    let bild = 0;
    const halten = (nochmal = true) => {
      const l = wurzel.querySelector(auswahl);
      if (!l) return;
      const an = l.querySelector('.an, .aktiv, [aria-selected="true"]');
      const name = an ? an.dataset.tab || an.dataset.wert || an.dataset.aktion || an.textContent : "";
      if (l === leiste && name === reiter) return;
      if (!l.clientWidth) { // ha-card zeigt ihren Inhalt erst im nächsten Schritt
        if (nochmal && !bild) bild = requestAnimationFrame(() => { bild = 0; halten(false); });
        return;
      }
      if (l !== leiste) { leiste = l; l.scrollLeft = links; }
      if (name !== reiter) {
        reiter = name;
        const r = l.getBoundingClientRect(), a = an?.getBoundingClientRect();
        if (a && a.left < r.left + 12) l.scrollLeft -= r.left + 12 - a.left;
        else if (a && a.right > r.right - 12) l.scrollLeft += a.right - r.right + 12;
      }
      links = l.scrollLeft;
    };
    try {
      wurzel.addEventListener("scroll", (ev) => { if (ev.target === leiste) links = leiste.scrollLeft; }, { passive: true, capture: true });
      new MutationObserver(() => halten()).observe(wurzel, { childList: true, subtree: true });
    } catch (_e) { /* Tests ohne echtes DOM: ohne Halt */ }
  },
};
// ------------------------------------------------------------------ Ende „Reiterleiste halten“

// ------------------------------------------------------------------ ✕ zum Leeren (gleich in allen peBs-Karten)
// Jedes Eingabe- und Suchfeld (Text, Zahl, Suche, E-Mail, Telefon, Passwort, mehrzeilig) zeigt rechts ein ✕, sobald etwas
// drinsteht: in Suchfeldern immer, in den anderen Feldern, solange man darin schreibt (am Rechner auch beim Darüberfahren).
// Ein Tipp aufs ✕ leert das Feld und meldet das der Karte wie getippt: „input“ sofort, „change“ beim Verlassen des Felds –
// oder sofort, wenn das Feld nicht ausgewählt war. Ein Suchfeld, das nicht ausgewählt war, wird dabei nicht ausgewählt
// (am Handy geht keine Tastatur auf). Strg+Z direkt danach holt den Text zurück. Am Aufbau der Karte ändert sich nichts:
// Das ✕ ist ein Hintergrundbild im Feld, ein Tipp in seinen Bereich wird abgefangen. Ohne ✕ bleiben Datum und Uhrzeit,
// schreibgeschützte Felder und Felder mit data-pebs-x="aus" (z. B. mit eigenem Knopf zum Leeren).
// Einbinden: PebsLeeren.anbinden(shadowRoot) – auch für Fenster mit eigener Wurzel; mehrfaches Anbinden schadet nicht.
class PebsLeeren {
  static anbinden(wurzel) {
    if (!wurzel) return null;
    let l = PebsLeeren.gebunden.get(wurzel);
    if (!l) {
      l = new PebsLeeren(wurzel);
      PebsLeeren.gebunden.set(wurzel, l);
    }
    return l;
  }

  constructor(wurzel) {
    this.wurzel = wurzel;
    this.treffer = null;
    this.ueber = null;
    try {
      const blatt = new CSSStyleSheet();
      blatt.replaceSync(PebsLeeren.stil());
      wurzel.adoptedStyleSheets = [...(wurzel.adoptedStyleSheets || []), blatt];
    } catch (e) {
      return; // ältere Browser oder Tests ohne echtes DOM: ohne ✕
    }
    if (typeof wurzel.addEventListener !== "function") return;
    this.markieren(wurzel);
    if (typeof MutationObserver !== "undefined") {
      new MutationObserver((liste) => {
        for (const m of liste) for (const n of m.addedNodes) if (n.nodeType === 1) this.markieren(n);
      }).observe(wurzel, { childList: true, subtree: true });
    }
    const an = (art, f) => wurzel.addEventListener(art, f, true);
    an("pointerdown", (e) => this.runter(e));
    an("mousedown", (e) => {
      // Ohne frisches pointerdown hier prüfen: Am Handy schluckt der Griff zum Vergrößern niedriger Textfelder (unten rechts,
      // für Finger größer) die Berührung, nur mousedown und click kommen an (seit 28.12.2026).
      const t = this.treffer;
      if (!t || t.el !== e.target || Date.now() - t.zeit > 2500) this.runter(e);
      if (this.treffer && this.treffer.el === e.target) e.preventDefault(); // Fokus und Einfügemarke bleiben, wo sie sind
    });
    an("click", (e) => this.klick(e));
    an("pointerover", (e) => {
      if (e.pointerType === "mouse") this.breite(e.target);
    });
    an("pointermove", (e) => this.zeiger(e));
    an("pointerout", (e) => {
      if (e.target === this.ueber) this.zeiger(null);
    });
    an("focusin", (e) => this.breite(e.target));
    an("focusout", (e) => this.verlassen(e.target));
    an("input", (e) => {
      if (e.isTrusted && e.target) delete e.target._pebsLeerAlt; // danach selbst getippt: Strg+Z wie gewohnt
      if (e.target && e.target.localName === "textarea") this.breite(e.target); // Rollbalken kann dazukommen
    });
    an("change", (e) => {
      if (e.target) delete e.target._pebsLeerOffen;
    });
    an("keydown", (e) => this.taste(e));
  }

  static feld(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.localName === "textarea") return true;
    return el.localName === "input" && PebsLeeren.TYPEN.includes(el.type);
  }

  static suche(el) {
    if (el.type === "search" || el.getAttribute("role") === "searchbox") return true;
    const d = el.dataset ? Object.values(el.dataset) : [];
    const text = [el.name, el.getAttribute("class"), el.getAttribute("aria-label"), el.getAttribute("placeholder"), ...d].join(" ");
    return /such|search|filter/i.test(text);
  }

  // Felder kennzeichnen; ohne Platzhalter bekommen sie einen leeren, damit :placeholder-shown „leer“ anzeigt
  markieren(knoten) {
    const liste = PebsLeeren.feld(knoten) ? [knoten] : knoten.querySelectorAll ? knoten.querySelectorAll("input, textarea") : [];
    for (const el of liste) {
      if (!PebsLeeren.feld(el) || el.hasAttribute("data-pebs-x")) continue;
      const suche = PebsLeeren.suche(el);
      el.setAttribute("data-pebs-x", suche ? "suche" : "");
      if (!(el.getAttribute("placeholder") || "").trim()) el.setAttribute("placeholder", " ");
      if (suche && el.isConnected) this.breite(el);
    }
  }

  aktiv(el) {
    const a = el && el.getAttribute("data-pebs-x");
    return a !== null && a !== undefined && a !== "aus";
  }

  // Schmale Felder bekommen ein kleineres ✕; in mehrzeiligen Feldern rückt es links neben den Rollbalken
  breite(el) {
    if (!PebsLeeren.feld(el) || !this.aktiv(el)) return;
    if (el.localName === "textarea") {
      const st = getComputedStyle(el);
      const rb = el.offsetWidth - el.clientWidth - (parseFloat(st.borderLeftWidth) || 0) - (parseFloat(st.borderRightWidth) || 0);
      const neu = rb > 0 ? `${rb}px` : "";
      if (el.style.getPropertyValue("--pebs-x-rb") !== neu) {
        if (neu) el.style.setProperty("--pebs-x-rb", neu);
        else el.style.removeProperty("--pebs-x-rb");
      }
      return;
    }
    const w = el.offsetWidth;
    if (w) el.toggleAttribute("data-pebs-x-eng", w < 110);
  }

  leer(el) {
    try {
      return el.matches(":placeholder-shown");
    } catch (e) {
      return !el.value;
    }
  }

  // Ist das ✕ gerade zu sehen?
  sichtbar(el, e) {
    if (!this.aktiv(el) || el.readOnly || el.disabled || this.leer(el)) return false;
    if (el.getAttribute("data-pebs-x") === "suche" || this.wurzel.activeElement === el) return true;
    if (!e || e.pointerType !== "mouse") return false;
    try {
      return matchMedia("(any-hover: hover)").matches;
    } catch (x) {
      return true;
    }
  }

  // Liegt der Zeiger auf dem ✕? Rechts im Feld, bei mehrzeiligen Feldern oben rechts
  imX(el, e) {
    const r = el.getBoundingClientRect();
    if (!r.width) return false;
    const st = getComputedStyle(el);
    const rechts = el.localName === "textarea" // mehrzeilig: links vom Rollbalken
      ? r.left + (parseFloat(st.borderLeftWidth) || 0) + el.clientWidth
      : r.right - (parseFloat(st.borderRightWidth) || 0);
    const breite = el.hasAttribute("data-pebs-x-eng") ? 26 : 34;
    if (e.clientX < rechts - breite || e.clientX > rechts + 1) return false;
    if (el.localName === "textarea") return e.clientY <= r.top + (parseFloat(st.borderTopWidth) || 0) + 34;
    return true;
  }

  runter(e) {
    this.treffer = null;
    const el = e.target;
    if (e.button || !PebsLeeren.feld(el) || !this.sichtbar(el, e) || !this.imX(el, e)) return;
    this.treffer = { el, fokus: this.wurzel.activeElement === el, zeit: Date.now() };
  }

  klick(e) {
    const t = this.treffer;
    this.treffer = null;
    if (!t || t.el !== e.target || e.button || Date.now() - t.zeit > 2500 || !this.imX(t.el, e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.leeren(t.el, t.fokus);
  }

  leeren(el, fokus) {
    el._pebsLeerAlt = el.value;
    el.value = "";
    this.melden(el, fokus);
    if (fokus && !el.isConnected) this.wiederfinden(el); // die Karte hat das Feld neu gezeichnet: dort weiterschreiben
  }

  // input sofort; change beim Verlassen des Felds wie beim Tippen – oder sofort, wenn es nicht ausgewählt ist
  melden(el, fokus) {
    let ereignis;
    try {
      ereignis = new InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward" });
    } catch (x) {
      ereignis = new Event("input", { bubbles: true, composed: true });
    }
    el.dispatchEvent(ereignis);
    if (fokus && el.isConnected && this.wurzel.activeElement === el) el._pebsLeerOffen = true;
    else el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  verlassen(el) {
    if (!el || !el._pebsLeerOffen) return;
    delete el._pebsLeerOffen;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  wiederfinden(alt) {
    const merkmal = (el) => [el.localName, el.type, el.name, el.getAttribute("class"),
      ...[...el.attributes].filter((a) => a.name.startsWith("data-") && !a.name.startsWith("data-pebs-x")).map((a) => `${a.name}=${a.value}`)].join("|");
    const m = merkmal(alt);
    const gleich = [...this.wurzel.querySelectorAll("input, textarea")].filter((el) => merkmal(el) === m);
    if (gleich.length === 1) {
      try {
        gleich[0].focus({ preventScroll: true });
      } catch (x) {
        /* nichts */
      }
    }
  }

  // Strg+Z gleich nach dem Leeren holt den Text zurück
  taste(e) {
    const el = e.target;
    if (!el || el._pebsLeerAlt === undefined || el.value !== "") return;
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || String(e.key).toLowerCase() !== "z") return;
    e.preventDefault();
    const alt = el._pebsLeerAlt;
    delete el._pebsLeerAlt;
    el.value = alt;
    const offen = el._pebsLeerOffen;
    delete el._pebsLeerOffen;
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    if (!offen) el.dispatchEvent(new Event("change", { bubbles: true })); // war das Leeren schon gemeldet, auch das Zurückholen
  }

  // Maus über dem ✕: Hand als Zeiger, ✕ dunkler
  zeiger(e) {
    const el = e && e.pointerType === "mouse" && PebsLeeren.feld(e.target) && this.sichtbar(e.target, e) && this.imX(e.target, e)
      ? e.target : null;
    if (el === this.ueber) return;
    if (this.ueber) this.ueber.removeAttribute("data-pebs-x-ueber");
    this.ueber = el;
    if (el) el.setAttribute("data-pebs-x-ueber", "");
  }

  static stil() {
    const bild = (deckung) => `url("data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><circle cx='12' cy='12' r='10' fill='#7a7a7a' fill-opacity='${deckung}'/>`
      + "<path d='M8.2 8.2l7.6 7.6M15.8 8.2l-7.6 7.6' stroke='#fff' stroke-width='2.2' stroke-linecap='round'/></svg>")}")`;
    const v = '[data-pebs-x]:not([data-pebs-x="aus"]):not(:placeholder-shown):read-write';
    const zu = (z) => [`${v}:is(:focus, [data-pebs-x="suche"])${z}`];
    const ueber = (z) => [`${v}:hover${z}`];
    const regel = (sel, inhalt) => `${sel.join(", ")} { ${inhalt} }`;
    const an = `padding-right:30px !important; background-image:${bild(0.6)} !important; background-repeat:no-repeat !important;
      background-size:18px 18px !important; background-position:right 7px center !important; background-origin:padding-box !important;`;
    const eng = "padding-right:24px !important; background-size:15px 15px !important; background-position:right 5px center !important;";
    const oben = "background-position:right calc(7px + var(--pebs-x-rb, 0px)) top 7px !important;";
    const ohneDreher = "-webkit-appearance:none; appearance:none; margin:0;";
    return `
      ${regel(zu(""), an)}
      ${regel(zu("[data-pebs-x-eng]"), eng)}
      ${regel(zu("").map((s) => `textarea${s}`), oben)}
      ${regel(zu("[data-pebs-x-eng]").map((s) => `input[type="number"]${s}::-webkit-inner-spin-button`), ohneDreher)}
      @media (any-hover: hover) {
        ${regel(ueber(""), an)}
        ${regel(ueber("[data-pebs-x-eng]"), eng)}
        ${regel(ueber("").map((s) => `textarea${s}`), oben)}
        ${regel(ueber("[data-pebs-x-eng]").map((s) => `input[type="number"]${s}::-webkit-inner-spin-button`), ohneDreher)}
        ${v}[data-pebs-x-ueber] { cursor:pointer !important; background-image:${bild(0.9)} !important; }
      }
      textarea[data-pebs-x]:not([data-pebs-x="aus"]):read-write { padding-right:30px !important; }
      input[type="search"][data-pebs-x]:not([data-pebs-x="aus"])::-webkit-search-cancel-button { -webkit-appearance:none; appearance:none; display:none; }
    `;
  }
}
PebsLeeren.TYPEN = ["text", "search", "number", "email", "url", "tel", "password"];
PebsLeeren.gebunden = new WeakMap();
// ------------------------------------------------------------------ Ende „✕ zum Leeren“

// ------------------------------------------------------------------ Markieren und kopieren (gleich in allen peBs-Karten)
// Home Assistant sperrt im Dashboard das Markieren (hui-root: user-select:none). Der Baustein macht Texte und Zahlen der
// Karte wieder markierbar (am Handy lange drücken, am Rechner ziehen oder doppelklicken); Knöpfe, Reiter und Schalter
// bleiben ausgenommen. Solange etwas markiert oder ein Zettel offen ist, hält halten() das Neuzeichnen an und holt es
// danach nach. Der Klick am Ende einer Markierung löst nichts aus. In Diagrammen öffnet ein Tipp auf einen Teil mit
// data-tip (HTML) oder SVG-<title> einen Zettel mit den Werten: Er bleibt stehen, bis woanders getippt wird, lässt sich
// markieren und kopiert mit „Kopieren“ alles. zeigen(html|{text}, ereignis, element[, behaelter]) öffnet ihn auch für eigene Tooltips.
// Optionen: nurIn = nur diese Teile markierbar, tips = eigene Tooltips der Karte (bei offenem Zettel ausgeblendet),
// aktionen = weitere Teile, die selbst etwas tun (dort kein Zettel), titel = auch der Hinweistext (title) von HTML-Teilen.
class PebsMarkieren {
  constructor(wurzel, optionen = {}) {
    this.wurzel = wurzel;
    this.opt = optionen;
    this.wartet = new Map(); // aufgeschobenes Neuzeichnen, je Aufruf nur das letzte
    this.zettelEl = null;
    this.tippsBlatt = null;
    try {
      const blatt = new CSSStyleSheet();
      blatt.replaceSync(PebsMarkieren.stil(optionen));
      const neu = [blatt];
      if (optionen.tips) {
        this.tippsBlatt = new CSSStyleSheet();
        this.tippsBlatt.replaceSync(`${optionen.tips} { visibility:hidden !important; }`);
        this.tippsBlatt.disabled = true;
        neu.push(this.tippsBlatt);
      }
      wurzel.adoptedStyleSheets = [...(wurzel.adoptedStyleSheets || []), ...neu];
    } catch (e) {
      /* ältere Browser: ohne eigenen Stil */
    }
    if (!wurzel || typeof wurzel.addEventListener !== "function") return; // ohne echtes DOM (Tests)
    wurzel.addEventListener("pointerdown", (e) => this._runter(e), true);
    wurzel.addEventListener("click", (e) => this._klickVorher(e), true);
    wurzel.addEventListener("click", (e) => this._klickNachher(e));
    PebsMarkieren.global();
  }

  static stil(o) {
    return `${o.nurIn || ":host"} { -webkit-user-select:text; user-select:text; -webkit-touch-callout:default; }
    ${PebsMarkieren.NICHT_MARKIERBAR} { -webkit-user-select:none; user-select:none; }
    input, textarea, [contenteditable]:not([contenteditable="false"]) { -webkit-user-select:text; user-select:text; }
    .pebs-mk-zettel { position:absolute; z-index:30; box-sizing:border-box; min-width:130px; max-width:min(300px, calc(100% - 8px));
      padding:8px 10px 6px; border-radius:10px; border:1px solid var(--divider-color, #ddd); text-align:left; white-space:normal;
      background:var(--card-background-color, var(--ha-card-background, #fff)); color:var(--primary-text-color, #212121);
      box-shadow:0 4px 14px rgba(0,0,0,.22); font-size:.82rem; line-height:1.4; font-weight:normal; letter-spacing:normal;
      -webkit-user-select:text; user-select:text; pointer-events:auto; cursor:auto; }
    .pebs-mk-inhalt { overflow-wrap:anywhere; }
    .pebs-mk-inhalt.pebs-mk-text { white-space:pre-line; }
    .pebs-mk-leiste { display:flex; justify-content:flex-end; gap:6px; margin-top:6px; }
    .pebs-mk-zettel button { all:unset; display:inline-flex; align-items:center; box-sizing:border-box; padding:3px 10px; min-height:26px;
      border-radius:13px; border:1px solid var(--divider-color, #ddd); font:inherit; font-size:.78rem; line-height:1.2;
      color:var(--primary-color, #03a9f4); background:transparent; cursor:pointer; -webkit-user-select:none; user-select:none; }
    .pebs-mk-zettel button:focus-visible { outline:2px solid var(--primary-color, #03a9f4); outline-offset:1px; }
    .pebs-mk-zettel button.pebs-mk-zu { color:var(--secondary-text-color, #727272); }`;
  }

  // Markierter Text in dieser Karte?
  markiert() {
    let s = null;
    try {
      s = this.wurzel.getSelection ? this.wurzel.getSelection() : document.getSelection();
    } catch (e) {
      s = null;
    }
    if (!s || s.isCollapsed || !s.rangeCount || !String(s).trim()) return false;
    const drin = (n) => !!n && (n === this.wurzel.host || this.wurzel.contains(n));
    if (drin(s.anchorNode) || drin(s.focusNode)) return true;
    try {
      const r = s.getComposedRanges ? s.getComposedRanges({ shadowRoots: [this.wurzel] })[0] : null;
      return !!r && (drin(r.startContainer) || drin(r.endContainer));
    } catch (e) {
      return false;
    }
  }

  belegt() {
    if (this.zettelEl && !this.zettelEl.isConnected) this.zettelZu(false);
    return !!this.zettelEl || this.markiert();
  }

  // Am Anfang des Neuzeichnens: if (this._mk.halten(() => this._render())) return; – später kommt jeder Aufruf einmal dran
  halten(weiter) {
    if (!this.belegt()) return false;
    const k = String(weiter);
    this.wartet.delete(k);
    this.wartet.set(k, weiter);
    PebsMarkieren.wartende.add(this);
    return true;
  }

  nachholen() {
    if (PebsMarkieren.unten || this.belegt()) return;
    PebsMarkieren.wartende.delete(this);
    const alle = [...this.wartet.values()];
    this.wartet.clear();
    alle.forEach((f) => {
      try {
        f();
      } catch (e) {
        console.error(e);
      }
    });
  }

  // Knopf antippen beendet die Markierung, damit er wirkt; in Text tippen erledigt der Browser selbst
  _runter(e) {
    if (e.button || !this.markiert()) return;
    let weg = !!this.opt.nurIn;
    for (const el of e.composedPath()) {
      if (el === this.wurzel) break;
      if (!el || el.nodeType !== 1) continue;
      if (el.matches(PebsMarkieren.STEUERUNG)) {
        weg = true;
        break;
      }
      const st = getComputedStyle(el);
      const us = st.userSelect || st.webkitUserSelect;
      if (us && us !== "auto") {
        weg = us === "none";
        break;
      }
    }
    if (weg) {
      try {
        document.getSelection().removeAllRanges();
      } catch (e2) {
        /* nichts */
      }
    }
  }

  // Ende einer Markierung (ziehen, doppelt oder dreifach klicken): nicht auf- und zuklappen oder auswählen
  _klickVorher(e) {
    if (e.button || !this.markiert()) return;
    let zusammenfassung = false;
    for (const el of e.composedPath()) {
      if (el === this.wurzel) break;
      if (!el || el.nodeType !== 1) continue;
      if (el.matches(PebsMarkieren.STEUERUNG)) return;
      if (el.localName === "summary") zusammenfassung = true;
    }
    e.stopImmediatePropagation();
    e.stopPropagation();
    if (zusammenfassung) e.preventDefault();
  }

  _klickNachher(e) {
    if (e.button || this.markiert()) return;
    let quelle = null;
    for (const el of e.composedPath()) {
      if (el === this.wurzel) break;
      if (!el || el.nodeType !== 1) continue;
      if (el.classList.contains("pebs-mk-zettel") || el.matches(PebsMarkieren.AKTION)) return;
      if (this.opt.aktionen && el.matches(this.opt.aktionen)) return;
      if (!quelle) quelle = PebsMarkieren.quelle(el, this.opt.titel);
    }
    if (!quelle) return;
    // erst nach den Klick-Handlern der Karte: zeichnet sie dabei neu, war es eine Aktion – dann kein Zettel
    const pfad = e.composedPath();
    const ort = { clientX: e.clientX, clientY: e.clientY, composedPath: () => pfad };
    setTimeout(() => {
      if (quelle.el.isConnected && !this.markiert()) {
        this.zeigen(quelle.html != null ? quelle.html : { text: quelle.text }, ort, quelle.el);
      }
    }, 0);
  }

  static quelle(el, mitTitel) {
    const tip = el.getAttribute("data-tip");
    if (tip && tip.trim()) return { el, html: tip };
    if (typeof SVGElement !== "undefined" && el instanceof SVGElement) {
      const t = [...el.children].find((k) => k.localName === "title");
      const text = t ? t.textContent.trim() : "";
      if (text) return { el, text };
    }
    const titel = mitTitel ? (el.getAttribute("title") || "").trim() : "";
    return titel ? { el, text: titel } : null;
  }

  // Zettel mit den Werten (html: Text mit HTML der Karte, sonst { text }); behaelter: wohin (auch die Wurzel selbst)
  zeigen(inhaltWert, ereignis, el, behaelter) {
    this.zettelZu(false);
    const pfad = ereignis && ereignis.composedPath ? ereignis.composedPath() : [];
    // Kind ohne eigenes Schatten-DOM (dort würde der Zettel nicht gezeigt), sonst die Wurzel selbst
    const ohne = (x) => x && x.nodeType === 1 && !x.shadowRoot && !/^(style|link|script|template)$/.test(x.localName);
    behaelter = behaelter
      || pfad.find((x) => x && x.localName === "ha-card" && this.wurzel.contains(x))
      || (el && el.closest && el.closest("ha-card"))
      || this.wurzel.querySelector("ha-card")
      || [...this.wurzel.children].find(ohne)
      || this.wurzel;
    const mass = behaelter.host || behaelter; // an der Wurzel selbst: an der Karte messen
    const z = document.createElement("div");
    z.className = "pebs-mk-zettel";
    z.setAttribute("role", "dialog");
    z.setAttribute("aria-label", "Werte");
    z.innerHTML = '<div class="pebs-mk-inhalt"></div><div class="pebs-mk-leiste">'
      + '<button type="button" class="pebs-mk-kopieren">Kopieren</button>'
      + '<button type="button" class="pebs-mk-zu" title="Schließen" aria-label="Schließen">✕</button></div>';
    const inhalt = z.firstElementChild;
    if (typeof inhaltWert === "string") inhalt.innerHTML = inhaltWert;
    else {
      inhalt.textContent = (inhaltWert && inhaltWert.text) || "";
      inhalt.classList.add("pebs-mk-text");
    }
    z.querySelector(".pebs-mk-kopieren").addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const k = ev.currentTarget;
      const ok = await PebsMarkieren.kopieren(inhalt.innerText.trim());
      k.textContent = ok ? "✓ Kopiert" : "✗ Nicht kopiert";
      clearTimeout(k._uhr);
      k._uhr = setTimeout(() => { k.textContent = "Kopieren"; }, 1800);
    });
    z.querySelector(".pebs-mk-zu").addEventListener("click", (ev) => {
      ev.stopPropagation();
      this.zettelZu();
    });
    if (getComputedStyle(mass).position === "static") mass.style.position = "relative";
    behaelter.appendChild(z);
    this.zettelEl = z;
    PebsMarkieren.offen.add(this);
    if (this.tippsBlatt) this.tippsBlatt.disabled = false;
    this._legen(z, mass, ereignis, el);
  }

  _legen(z, b, e, el) {
    const er = el && el.getBoundingClientRect ? el.getBoundingClientRect() : b.getBoundingClientRect();
    const x = e && e.clientX ? e.clientX : er.left + er.width / 2;
    const y = e && e.clientY ? e.clientY : er.top + er.height / 2;
    const br = b.getBoundingClientRect();
    const ox = br.left + b.clientLeft;
    const oy = br.top + b.clientTop;
    const zb = z.offsetWidth;
    const zh = z.offsetHeight;
    const bb = b.clientWidth;
    const bh = b.clientHeight;
    const links = Math.max(4, Math.min(x - ox - zb / 2, bb - zb - 4));
    let oben = y - oy + 16;
    if (oben + zh > bh - 4 && y - oy - zh - 16 >= 4) oben = y - oy - zh - 16;
    const st = getComputedStyle(b);
    const schneidet = st.overflowX !== "visible" || st.overflowY !== "visible";
    if (schneidet && (oben + zh > bh - 2 || oben < 2 || zb > bb - 8)) {
      // Karte zu klein und schneidet ab: über allem am Bildschirm festmachen
      z.style.position = "fixed";
      const fl = Math.max(4, Math.min(x - zb / 2, window.innerWidth - zb - 4));
      const fo = y + 16 + zh > window.innerHeight - 4 ? Math.max(4, y - zh - 16) : y + 16;
      z.style.left = `${fl}px`;
      z.style.top = `${fo}px`;
      const ist = z.getBoundingClientRect(); // ein Vorfahr mit transform verschiebt „fixed“ – ausgleichen
      z.style.left = `${2 * fl - ist.left}px`;
      z.style.top = `${2 * fo - ist.top}px`;
      return;
    }
    z.style.left = `${links}px`;
    z.style.top = `${oben}px`;
  }

  zettelZu(nachholen = true) {
    if (this.zettelEl) this.zettelEl.remove();
    this.zettelEl = null;
    PebsMarkieren.offen.delete(this);
    if (this.tippsBlatt) this.tippsBlatt.disabled = true;
    if (nachholen) PebsMarkieren.spaeter();
  }

  static async kopieren(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {
      /* weiter mit dem alten Weg */
    }
    const feld = document.createElement("textarea");
    feld.value = text;
    feld.setAttribute("readonly", "");
    feld.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;";
    document.body.appendChild(feld);
    feld.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    feld.remove();
    return ok;
  }

  static spaeter(ms = 150) {
    clearTimeout(PebsMarkieren.uhr);
    PebsMarkieren.uhr = setTimeout(() => [...PebsMarkieren.wartende].forEach((m) => m.nachholen()), ms);
  }

  static global() {
    if (PebsMarkieren.bereit || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
    PebsMarkieren.bereit = true;
    document.addEventListener("selectionchange", () => PebsMarkieren.spaeter());
    window.addEventListener("pointerdown", (e) => {
      PebsMarkieren.unten = true;
      const pfad = e.composedPath();
      [...PebsMarkieren.offen].forEach((m) => {
        if (!pfad.includes(m.zettelEl)) m.zettelZu();
      });
      // Tipp außerhalb einer wartenden Karte beendet deren Markierung – wo nichts markierbar ist, hebt der Browser
      // sie sonst nicht auf und die Karte bliebe angehalten
      if (!e.button) {
        [...PebsMarkieren.wartende].forEach((m) => {
          if (!pfad.includes(m.wurzel.host) && m.markiert()) {
            try {
              document.getSelection().removeAllRanges();
            } catch (e2) {
              /* nichts */
            }
          }
        });
      }
    }, true);
    const hoch = () => {
      PebsMarkieren.unten = false;
      PebsMarkieren.spaeter(300);
    };
    window.addEventListener("pointerup", hoch, true);
    window.addEventListener("pointercancel", hoch, true);
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") [...PebsMarkieren.offen].forEach((m) => m.zettelZu());
    }, true);
  }
}
PebsMarkieren.wartende = new Set();
PebsMarkieren.offen = new Set();
PebsMarkieren.unten = false;
PebsMarkieren.LEER = { halten: () => false, zeigen() {}, zettelZu() {}, markiert: () => false };
PebsMarkieren.STEUERUNG = "button, a[href], input, select, textarea, label, option, [role=tab], [role=link], [role=menuitem], "
  + "[role=option], [role=checkbox], [role=switch], [role=slider], [contenteditable]:not([contenteditable=false]), ha-icon-button, "
  + "ha-button, mwc-button, ha-switch, ha-checkbox, ha-radio, ha-select, ha-textfield, ha-slider, ha-formfield";
PebsMarkieren.AKTION = `${PebsMarkieren.STEUERUNG}, summary, [role=button], [data-aktion], [data-action], [data-a], [data-tab], [data-pick], [onclick]`;
PebsMarkieren.NICHT_MARKIERBAR = "button, label, select, option, [role=tab], [role=switch], [role=checkbox], [draggable=true], "
  + "ha-icon, ha-svg-icon, ha-state-icon, ha-icon-button, ha-button, mwc-button, ha-switch, ha-checkbox, ha-radio, ha-slider, ha-select";
// ------------------------------------------------------------------ Ende „Markieren und kopieren“

// ------------------------------------------------------------------ Weitergeben (gleich in allen peBs-Karten)
// Unter jeder Einschätzung und jedem Eintrag – Befunden, Hinweisen, Empfehlungen, Fristen, Buchungen, Antworten von
// Claude … – stehen vier Knöpfe: „Kopieren“ legt Titel und Text in die Zwischenablage (auch ohne HTTPS). „Teilen“ schickt
// sie an eine App: in der Android-App von Home Assistant über die Android-Auswahl „Teilen mit …“ (ein intent:-Link, den
// die App an Android weiterreicht), im Browser mit HTTPS über die Teilen-Funktion des Systems, sonst wird kopiert.
// „Als Aufgabe“ öffnet das Formular „Neue Aufgabe“ von peBs Familienaufgaben vorausgefüllt über der Seite (ohne
// Familienaufgaben fehlt der Knopf). „Claude fragen“ schickt eine Frage samt Text des Eintrags an den peBs Assistenten
// (Dienst frage); dieselbe Claude-Aufgabe, die dort die Dokumente auswertet, beantwortet sie. Frage, Stand und Antwort
// stehen danach unter dem Eintrag (Websocket pebs_assistent/fragen) – die Antwort wieder mit Kopieren, Teilen, Als
// Aufgabe. Unter der letzten Antwort steht „Antworten“: Das Feld öffnet sich genau dort, die Antwort geht mit
// antwort_auf als weitere Frage zum selben Eintrag (Assistent ab 1.68.0). Mit erledigen = { domain, ziel, was } – nur
// bei Einträgen, die sich abhaken lassen, z. B. offenen Hinweisen – darf Claude den Eintrag abhaken, wenn die Frage
// sagt, dass er erledigt ist: Der Assistent ruft dann <domain>.eintrag_erledigt auf (ziel, auftrag, grund, antwort →
// ok, text, ziele); das Ergebnis steht unter der Antwort, mit „Rückgängig“ (Dienst auftrag, aktion erledigt_zurueck).
// Angelegte Aufgaben merkt sich peBs Familienaufgaben (ab 1.13.0, Feld „verweis“ = Schlüssel des Eintrags,
// Dienst verweise): Unter dem Eintrag steht dann auf jedem Gerät „Als Aufgabe angelegt: …“ mit Link, erledigte mit
// „erledigt“, gelöschte nicht mehr (bei älteren Fassungen nur auf dem Gerät, das sie angelegt hat).
// Karte: PebsWeitergeben.knoepfe(this, { id, titel, text, quelle, tags, aufgabe, notiz, kopieren, betreff, frist,
// geplant, fragen, dom }[, { klasse, kompakt }]) gibt die Leiste als HTML zurück – id = fester Schlüssel des Eintrags
// (sonst der Titel), quelle = Name der Integration, aufgabe = Titel der Aufgabe (sonst titel), notiz = Notiz der Aufgabe
// (sonst Titel, Text und Herkunft), kopieren = nur dieser Text beim Kopieren, frist bzw. geplant = Frist bzw. Termin der
// Aufgabe (JJJJ-MM-TT; vergangene Daten bleiben leer), fragen: false = ohne „Claude fragen“ (z. B. wo die Karte eigene
// Rückfragen hat), dom: true bzw. ein CSS-Selektor = den Text erst beim Tippen aus dem umgebenden Bereich lesen (was
// dort zu sehen ist, ohne Knöpfe und Eingabefelder) – für Abschnitte, deren Text sich schwer zusammensetzen lässt.
// Klicks und Eingaben fängt der Baustein selbst an this.shadowRoot ab, in der Erfassungsphase – so klappt ein
// umgebender Klick-Bereich nichts auf oder zu. PebsWeitergeben.text(...teile) setzt Zeilen ohne leere Teile zusammen.
class PebsWeitergeben {
  static knoepfe(karte, e, opt = {}) {
    if (!karte || !e || !(e.titel || e.text)) return "";
    const k = PebsWeitergeben.schluessel(e);
    PebsWeitergeben.ablegen(karte, k, e);
    PebsWeitergeben.binden(karte);
    if (!PebsWeitergeben.karten) PebsWeitergeben.karten = new Set();
    PebsWeitergeben.karten.add(karte);
    PebsWeitergeben.verweiseLaden(karte);
    const esc = PebsWeitergeben.esc;
    const knopf = (art, icon, text, hinweis) => `<button type="button" class="pebs-wg-knopf" data-pebs-wg="${art}" data-pebs-wg-k="${k}" title="${esc(hinweis)}"><ha-icon icon="${icon}"></ha-icon><span>${text}</span></button>`;
    const fragen = PebsWeitergeben.fragenDa(karte, e);
    if (fragen) PebsWeitergeben.fragenLaden(karte, e.quelle);
    const klassen = ["pebs-wg", opt.klasse || "", opt.kompakt ? "pebs-wg-kompakt" : ""].filter(Boolean).join(" ");
    return `<div class="${esc(klassen)}" data-pebs-wg-leiste="${k}">`
      + knopf("kopieren", "mdi:content-copy", "Kopieren", "Text in die Zwischenablage kopieren")
      + knopf("teilen", "mdi:share-variant", "Teilen", "An eine App senden, z. B. WhatsApp oder E-Mail")
      + (PebsWeitergeben.aufgabenDa(karte) ? knopf("aufgabe", "mdi:clipboard-plus-outline", "Als Aufgabe", "Als Aufgabe in peBs Familienaufgaben anlegen – das Formular öffnet sich vorausgefüllt") : "")
      + (fragen ? knopf("fragen", "mdi:chat-question-outline", "Claude fragen", "Frage zu diesem Eintrag an Claude – die Antwort erscheint hier") : "")
      + `<div class="pebs-wg-unten" data-pebs-wg-unten="${k}">${PebsWeitergeben.untenHtml(karte, k, e)}</div></div>`;
  }

  // Zeilen zusammensetzen: leere Teile fallen weg, Listen werden aufgelöst
  static text(...teile) {
    return teile.flat(3).map((t) => (t === null || t === undefined || t === false ? "" : String(t).trim())).filter(Boolean).join("\n");
  }

  static schluessel(e) {
    const s = `${e.quelle || ""}|${e.id || e.titel || e.text || ""}`;
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return `w${h.toString(36)}`;
  }

  static ablegen(karte, k, e) {
    if (!karte.__pebsWg) karte.__pebsWg = new Map();
    const m = karte.__pebsWg;
    m.delete(k);
    m.set(k, e);
    if (m.size > 800) [...m.keys()].slice(0, 400).forEach((alt) => m.delete(alt));
  }

  static binden(karte) {
    const w = karte.shadowRoot;
    if (!w || typeof w.addEventListener !== "function") return;
    if (!w.__pebsWgBlatt) {
      try {
        w.__pebsWgBlatt = new CSSStyleSheet();
        w.__pebsWgBlatt.replaceSync(PebsWeitergeben.STIL);
      } catch (x) {
        w.__pebsWgBlatt = "ohne"; // ältere Browser: ohne eigenen Stil
      }
    }
    // Setzt eine Karte ihre Stile später neu, den eigenen wieder dazunehmen
    if (w.__pebsWgBlatt !== "ohne" && Array.isArray(w.adoptedStyleSheets) && !w.adoptedStyleSheets.includes(w.__pebsWgBlatt)) {
      try {
        w.adoptedStyleSheets = [...w.adoptedStyleSheets, w.__pebsWgBlatt];
      } catch (x) {
        /* ohne eigenen Stil */
      }
    }
    if (w.__pebsWgAn) return;
    w.__pebsWgAn = true;
    w.addEventListener("click", (ev) => {
      const el = ev.target && ev.target.closest ? ev.target.closest("[data-pebs-wg]") : null;
      if (el) {
        ev.preventDefault();
        ev.stopPropagation();
        PebsWeitergeben.klick(karte, el);
      } else if (ev.target && ev.target.closest && ev.target.closest(".pebs-wg-form")) {
        ev.stopPropagation(); // Tipp ins Frage-Feld: nichts auf- oder zuklappen
      }
    }, true);
    // Eingaben im Frage-Feld merken (übersteht das Neuzeichnen der Karte) und nicht an die Karte weitergeben
    const eingabe = (ev) => {
      const el = ev.target;
      if (!el || !el.dataset || !el.dataset.pebsWgFeld) return;
      ev.stopPropagation();
      const f = karte.__pebsWgFrage;
      if (f) f[el.dataset.pebsWgFeld] = el.value;
      PebsWeitergeben.schreibmarke(karte, el);
    };
    w.addEventListener("input", eingabe, true);
    w.addEventListener("change", eingabe, true);
    w.addEventListener("keydown", (ev) => {
      if (ev.target && ev.target.dataset && ev.target.dataset.pebsWgFeld) ev.stopPropagation();
    }, true);
    ["focusin", "keyup", "pointerup"].forEach((art) => w.addEventListener(art, (ev) => PebsWeitergeben.schreibmarke(karte, ev.target), true));
    // Verlässt man das Frage-Feld selbst (es ist danach noch da), bleibt es beim Neuzeichnen unausgewählt
    w.addEventListener("focusout", (ev) => {
      const el = ev.target;
      if (!el || !el.dataset || el.dataset.pebsWgFeld !== "text") return;
      setTimeout(() => {
        const f = karte.__pebsWgFrage;
        if (f && el.isConnected && w.activeElement !== el) f.tippt = 0;
      }, 0);
    }, true);
    // Zeichnet die Karte neu, während im Frage-Feld getippt wird: Feld wieder auswählen, Schreibmarke an dieselbe Stelle
    if (!w.__pebsWgBeobachter && typeof MutationObserver === "function") {
      w.__pebsWgBeobachter = new MutationObserver(() => {
        const f = karte.__pebsWgFrage;
        if (!f || !f.tippt || Date.now() - f.tippt > 300000) return;
        const feld = w.querySelector(`[data-pebs-wg-unten="${f.k}"] textarea`);
        if (!feld || w.activeElement === feld || (w.activeElement && w.activeElement !== feld)) return;
        const pos = Math.min(typeof f.pos === "number" ? f.pos : feld.value.length, feld.value.length);
        try {
          feld.focus({ preventScroll: true }); // löst „focusin“ aus und würde die Stelle überschreiben – daher vorher gemerkt
          feld.setSelectionRange(pos, pos);
          f.pos = pos;
        } catch (x) {
          /* Feld nicht auswählbar */
        }
      });
      w.__pebsWgBeobachter.observe(w, { childList: true, subtree: true });
    }
  }

  // Merkt, dass im Frage-Feld getippt wird, und wo die Schreibmarke steht
  static schreibmarke(karte, el) {
    if (!el || !el.dataset || el.dataset.pebsWgFeld !== "text") return;
    const f = karte.__pebsWgFrage;
    if (!f) return;
    f.tippt = Date.now();
    if (typeof el.selectionStart === "number") f.pos = el.selectionStart;
  }

  static async klick(karte, el) {
    const art = el.dataset.pebsWg;
    if (art === "oeffnen") {
      PebsWeitergeben.navigieren(el.getAttribute("href"));
      return;
    }
    if (el.disabled) return;
    const k = el.dataset.pebsWgK;
    const e = karte.__pebsWg && karte.__pebsWg.get(k);
    if (art === "frage-weg") {
      await PebsWeitergeben.frageWeg(karte, el);
      return;
    }
    if (art === "erledigt-zurueck") {
      await PebsWeitergeben.erledigtZurueck(karte, el);
      return;
    }
    if (!e) return;
    if (e.dom) {
      e.text = PebsWeitergeben.bereichText(el, e);
      if (e.text.startsWith(`${e.titel}\n`)) e.text = e.text.slice(e.titel.length + 1);
    }
    if (art === "kopieren") {
      const ok = await PebsWeitergeben.kopieren(PebsWeitergeben.kopierText(e));
      PebsWeitergeben.meldung(karte, el, ok ? "Kopiert" : "Kopieren ging nicht", ok);
    } else if (art === "teilen") {
      await PebsWeitergeben.teilen(karte, el, e);
    } else if (art === "aufgabe") {
      await PebsWeitergeben.alsAufgabe(karte, el, e, k);
    } else if (art === "fragen") {
      PebsWeitergeben.fragenFormular(karte, k);
    } else if (art === "antworten") {
      PebsWeitergeben.fragenFormular(karte, k, el.dataset.pebsWgQ || "");
    } else if (art === "fragen-zu") {
      karte.__pebsWgFrage = null;
      PebsWeitergeben.aktualisieren(karte, k);
    } else if (art === "senden") {
      await PebsWeitergeben.fragenSenden(karte, el, e, k);
    }
  }

  // Sichtbarer Text des Bereichs um die Leiste (ohne Knöpfe, Felder, Symbole und Erklärungen)
  static bereichText(el, e) {
    const leiste = el && el.closest ? el.closest("[data-pebs-wg-leiste]") : null;
    if (!leiste) return e.text || "";
    const wurzel = (typeof e.dom === "string" && leiste.closest(e.dom)) || leiste.parentElement;
    return PebsWeitergeben.domText(wurzel);
  }

  static domText(wurzel) {
    if (!wurzel) return "";
    const BLOCK = /^(DIV|P|LI|TR|H[1-6]|SECTION|TABLE|THEAD|TBODY|UL|OL|DL|DT|DD|DETAILS|SUMMARY|FIGURE|ARTICLE|HEADER|FOOTER|BLOCKQUOTE|PRE|HA-CARD)$/;
    const WEG = /^(BUTTON|SELECT|OPTION|INPUT|TEXTAREA|SCRIPT|STYLE|SVG|HA-ICON|DATALIST|TEMPLATE|CANVAS|IMG)$/;
    // Anzeigeart laut Stil: Ausgeblendetes fällt weg; Kästchen in der Zeile (Chips, Marken) bekommen Abstand
    const anzeige = (n) => {
      try {
        return typeof getComputedStyle === "function" && n.isConnected ? getComputedStyle(n).display || "" : "";
      } catch (_) {
        return "";
      }
    };
    let aus = "";
    const gehe = (n) => {
      if (n.nodeType === 3) {
        aus += n.nodeValue.replace(/\s+/g, " ");
        return;
      }
      if (n.nodeType !== 1) return;
      const t = String(n.tagName).toUpperCase();
      const kl = n.classList;
      if (WEG.test(t) || (kl && (kl.contains("pebs-wg") || kl.contains("pebs-hilfe") || kl.contains("pebs-mk-zettel")))) return;
      if (t === "BR") {
        aus += "\n";
        return;
      }
      const d = n === wurzel ? "" : anzeige(n);
      if (d === "none") return;
      const block = BLOCK.test(t);
      const kaestchen = !block && d !== "" && d !== "inline" && d !== "contents" && !/^table-/.test(d);
      if (block) aus += "\n";
      else if (kaestchen) aus += " ";
      if (t === "DETAILS" && !n.open) {
        const kopf = [...n.children].find((c) => String(c.tagName).toUpperCase() === "SUMMARY");
        if (kopf) gehe(kopf);
        aus += "\n";
        return;
      }
      n.childNodes.forEach(gehe);
      if (t === "TH") aus += ": ";
      else if (t === "TD") aus += "  ";
      if (block) aus += "\n";
      else if (kaestchen) aus += " ";
    };
    gehe(wurzel);
    return aus.split("\n").map((z) => z.replace(/[ \t]+/g, " ").trim()).filter(Boolean).join("\n");
  }

  static kopierText(e) {
    if (e.kopieren !== undefined && e.kopieren !== null) return String(e.kopieren);
    return [e.titel, e.text].map((x) => String(x || "").trim()).filter(Boolean).join("\n\n");
  }

  static teilText(e) {
    const teile = [e.titel, e.text].map((x) => String(x || "").trim()).filter(Boolean);
    if (e.quelle) teile.push(`– aus ${e.quelle} (Home Assistant)`);
    return teile.join("\n\n");
  }

  static kuerzen(t, n) {
    const x = String(t || "").trim();
    return x.length <= n ? x : `${x.slice(0, n - 1).trimEnd()}…`;
  }

  // Zwischenablage – ohne HTTPS (lokale Adresse, VPN) gibt es navigator.clipboard nicht, dann über ein Textfeld
  static async kopieren(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (x) {
      /* weiter mit dem alten Weg */
    }
    const feld = document.createElement("textarea");
    feld.value = text;
    feld.setAttribute("readonly", "");
    feld.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;";
    document.body.appendChild(feld);
    feld.select();
    try {
      feld.setSelectionRange(0, text.length);
    } catch (x) {
      /* nicht überall nötig */
    }
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (x) {
      ok = false;
    }
    feld.remove();
    return ok;
  }

  // Android-App von Home Assistant (WebView mit der Schnittstelle „externalApp“)
  static androidApp() {
    const ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
    return !!window.externalApp || (/Android/i.test(ua) && /Home ?Assistant\//i.test(ua));
  }

  // Die WebView der Android-App kennt navigator.share nicht – dort öffnet ein intent:-Link die Auswahl „Teilen mit …“
  static async teilen(karte, el, e) {
    const titel = e.betreff || e.titel || "";
    const text = PebsWeitergeben.teilText(e);
    if (PebsWeitergeben.androidApp()) {
      const k = encodeURIComponent;
      window.location.href = `intent:#Intent;action=android.intent.action.SEND;type=text/plain;S.android.intent.extra.SUBJECT=${k(titel)};S.android.intent.extra.TEXT=${k(text)};end`;
      return;
    }
    if (navigator.share) {
      try {
        await navigator.share({ title: titel, text });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return; // Auswahl geschlossen
      }
    }
    const ok = await PebsWeitergeben.kopieren(text);
    PebsWeitergeben.meldung(karte, el, ok ? "Kopiert – in der App einfügen" : "Teilen geht hier nicht", ok);
  }

  static aufgabenDa(karte) {
    const h = karte && karte._hass;
    return !!((h && h.services && h.services.familienaufgaben)
      || (typeof customElements !== "undefined" && customElements.get(PebsWeitergeben.FA_KARTE)));
  }

  // Sprunglink zur Aufgabe auf der Seite mit der Karte von peBs Familienaufgaben (Option „Link“ der Integration)
  static faLink(hass, id) {
    const st = (hass && hass.states) || {};
    let s = st["sensor.familienaufgaben"];
    if (!s) {
      const n = Object.keys(st).find((x) => x.startsWith("sensor.familienaufgaben") && "in_planung" in ((st[x] && st[x].attributes) || {}));
      s = n ? st[n] : null;
    }
    const basis = (s && s.attributes && s.attributes.link) || "/familienaufgaben";
    return `${basis}${basis.includes("?") ? "&" : "?"}aufgabe=${encodeURIComponent(id)}`;
  }

  // Formular von peBs Familienaufgaben vorausgefüllt über dieser Seite (ab Familienaufgaben 1.10.0); ältere Fassungen
  // legen nach Rückfrage direkt an. Abbrechen, Schließen oder die Zurück-Taste legen nichts an.
  static async alsAufgabe(karte, el, e, k) {
    const hass = karte._hass;
    const vorlage = {
      titel: PebsWeitergeben.kuerzen(String(e.aufgabe || e.titel || e.text || "").replace(/\s+/g, " "), 120),
      notiz: PebsWeitergeben.kuerzen(e.notiz || PebsWeitergeben.teilText(e), 5000),
      tags: Array.isArray(e.tags) ? e.tags : e.tags ? [e.tags] : [],
      quelle: e.quelle || "",
      verweis: k,
    };
    const tag = (x) => (/^\d{4}-\d{2}-\d{2}$/.test(String(x || "")) ? String(x) : "");
    if (tag(e.frist)) vorlage.frist = tag(e.frist);
    if (tag(e.geplant)) vorlage.geplant = tag(e.geplant);
    const K = typeof customElements !== "undefined" ? customElements.get(PebsWeitergeben.FA_KARTE) : null;
    let r = null;
    el.disabled = true;
    try {
      if (K && typeof K.neueAufgabe === "function") {
        r = await K.neueAufgabe(hass, vorlage); // null = abgebrochen
      } else if (hass && hass.services && hass.services.familienaufgaben && hass.services.familienaufgaben.speichern) {
        // eslint-disable-next-line no-alert
        if (!confirm(`Aufgabe „${vorlage.titel}“ in peBs Familienaufgaben anlegen?`)) return;
        const aufgabe = { titel: vorlage.titel, notiz: vorlage.notiz, tags: vorlage.tags, verweis: k };
        if (vorlage.frist && vorlage.frist >= PebsWeitergeben.heute()) aufgabe.frist = vorlage.frist;
        if (vorlage.geplant && vorlage.geplant >= PebsWeitergeben.heute()) aufgabe.geplant = vorlage.geplant;
        const w = await hass.callWS({ type: "call_service", domain: "familienaufgaben", service: "speichern", service_data: { aufgabe }, return_response: true });
        const a = (w && w.response) || {};
        if (!a.ok || !a.aufgabe) throw new Error(a.fehler || "Speichern ging nicht.");
        r = { id: a.aufgabe.id, titel: a.aufgabe.titel };
        PebsWeitergeben.meldung(karte, el, "Aufgabe angelegt", true);
      } else {
        PebsWeitergeben.meldung(karte, el, "peBs Familienaufgaben fehlt", false);
      }
    } catch (err) {
      PebsWeitergeben.meldung(karte, el, `Ging nicht: ${(err && err.message) || err}`, false);
    } finally {
      el.disabled = false;
    }
    if (r && r.id) {
      const mitVerweis = !!(hass && hass.services && hass.services.familienaufgaben && hass.services.familienaufgaben.verweise);
      PebsWeitergeben.merken(k, { id: r.id, titel: r.titel || vorlage.titel, link: r.link || PebsWeitergeben.faLink(hass, r.id), verweis: mitVerweis });
      PebsWeitergeben.aktualisieren(karte, k);
      PebsWeitergeben.verweiseLaden(karte, true);
    }
  }

  static heute() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  // Angelegte Aufgaben aus peBs Familienaufgaben (ab 1.13.0): Verweis → { id, titel, status, link } – für alle Karten
  // der Seite zusammen, höchstens einmal je Minute (sofort = nach dem Anlegen); ohne den Dienst bleibt es beim Gerät
  static async verweiseLaden(karte, sofort = false) {
    const hass = karte && karte._hass;
    if (!hass || !hass.services || !hass.services.familienaufgaben || !hass.services.familienaufgaben.verweise) return;
    if (typeof hass.callWS !== "function") return;
    const s = PebsWeitergeben.server || (PebsWeitergeben.server = { zeit: 0, laeuft: null, liste: null });
    if (s.laeuft) {
      if (!sofort) return;
      await s.laeuft;
    }
    if (!sofort && Date.now() - s.zeit < 60000) return;
    const start = Date.now();
    s.zeit = start;
    s.laeuft = (async () => {
      try {
        const w = await hass.callWS({ type: "call_service", domain: "familienaufgaben", service: "verweise", service_data: {}, return_response: true });
        const v = w && w.response && w.response.verweise;
        if (v && typeof v === "object") {
          s.liste = v;
          s.stand = start;
        }
      } catch (x) {
        /* ohne Liste: nur, was dieses Gerät sich gemerkt hat */
      }
    })();
    await s.laeuft;
    s.laeuft = null;
    for (const kk of [...(PebsWeitergeben.karten || [])]) {
      if (!kk.isConnected) PebsWeitergeben.karten.delete(kk);
      else if (kk.shadowRoot && typeof kk.shadowRoot.querySelectorAll === "function") {
        kk.shadowRoot.querySelectorAll("[data-pebs-wg-unten]").forEach((u) => PebsWeitergeben.angelegtZeigen(kk, u.dataset.pebsWgUnten));
      }
    }
  }

  // Aufgabe zu einem Eintrag: aus peBs Familienaufgaben (jedes Gerät), sonst was sich dieses Gerät gemerkt hat
  static angelegt(k) {
    const liste = PebsWeitergeben.server && PebsWeitergeben.server.liste;
    const a = liste && liste[k];
    if (a && a.id) return { id: a.id, titel: a.titel, link: a.link, erledigt: a.status === "erledigt" };
    const g = PebsWeitergeben.gemerkt()[k] || null;
    // mit Verweis angelegt, laut der Liste (geholt nach dem Anlegen) aber nicht mehr da: inzwischen gelöscht
    if (g && (g.verweis || g.server) && liste && (PebsWeitergeben.server.stand || 0) > (g.zeit || 0)) return null;
    return g;
  }

  static angelegtHtml(k) {
    const a = PebsWeitergeben.angelegt(k);
    if (!a || !a.link) return "";
    const esc = PebsWeitergeben.esc;
    return `<span class="pebs-wg-angelegt"><ha-icon icon="mdi:clipboard-check-outline"></ha-icon><span>Als Aufgabe angelegt: <a href="${esc(a.link)}" data-pebs-wg="oeffnen" title="In peBs Familienaufgaben öffnen">${esc(a.titel || "öffnen")}</a>${a.erledigt ? " · erledigt" : ""}</span></span>`;
  }

  // Nur den Hinweis „Als Aufgabe angelegt“ unter einer Leiste erneuern (das Frage-Feld bleibt, wie es ist)
  static angelegtZeigen(karte, k) {
    const w = karte.shadowRoot;
    if (!w || typeof w.querySelectorAll !== "function") return;
    const neu = PebsWeitergeben.angelegtHtml(k);
    w.querySelectorAll(`[data-pebs-wg-unten="${k}"]`).forEach((u) => {
      const alt = u.querySelector(".pebs-wg-angelegt");
      if ((alt ? alt.outerHTML : "") === neu) return;
      if (alt) alt.remove();
      if (neu) u.insertAdjacentHTML("afterbegin", neu);
    });
  }

  // Angelegte Aufgaben je Eintrag auf diesem Gerät (Browser bzw. App) – peBs Familienaufgaben gleicht den Speicher ab,
  // daher nach 20 Sekunden neu lesen
  static gemerkt() {
    if (!PebsWeitergeben.liste || Date.now() - (PebsWeitergeben.listeZeit || 0) > 20000) {
      PebsWeitergeben.listeZeit = Date.now();
      let d = {};
      try {
        d = JSON.parse(window.localStorage.getItem(PebsWeitergeben.SPEICHER) || "{}") || {};
      } catch (x) {
        d = {};
      }
      PebsWeitergeben.liste = d && typeof d === "object" ? d : {};
    }
    return PebsWeitergeben.liste;
  }

  static merken(k, a) {
    PebsWeitergeben.liste = null; // andere Karten haben vielleicht inzwischen etwas gemerkt
    const d = PebsWeitergeben.gemerkt();
    d[k] = { ...a, zeit: Date.now() };
    const alle = Object.entries(d);
    if (alle.length > 300) alle.sort((x, y) => (x[1].zeit || 0) - (y[1].zeit || 0)).slice(0, alle.length - 300).forEach(([n]) => delete d[n]);
    try {
      window.localStorage.setItem(PebsWeitergeben.SPEICHER, JSON.stringify(d));
    } catch (x) {
      /* ohne Speicher nur bis zum Neuladen */
    }
  }

  // Unter den Knöpfen: angelegte Aufgabe, Hinweis nach dem Senden, Frage-Feld, Fragen mit Antworten
  static untenHtml(karte, k, e) {
    const esc = PebsWeitergeben.esc;
    let html = PebsWeitergeben.angelegtHtml(k);
    if (!e || e.fragen === false) return html;
    const h = PebsWeitergeben.hinweise.get(k);
    if (h && Date.now() - h.zeit < 120000) html += `<div class="pebs-wg-klein">${esc(h.text)}</div>`;
    const f = karte.__pebsWgFrage;
    if (f && f.k === k && !f.auf) html += PebsWeitergeben.formularHtml(f, k, e); // „Antworten“: unter der Antwort
    return html + PebsWeitergeben.fragenHtml(karte, k, e);
  }

  // Nach einer Änderung nur die Teile unter den Knöpfen neu zeichnen (die Karte selbst bleibt, wie sie ist)
  static aktualisieren(karte, k) {
    const w = karte.shadowRoot;
    if (!w || typeof w.querySelectorAll !== "function") return;
    const e = karte.__pebsWg && karte.__pebsWg.get(k);
    w.querySelectorAll(`[data-pebs-wg-unten="${k}"]`).forEach((u) => {
      u.innerHTML = PebsWeitergeben.untenHtml(karte, k, e);
    });
  }

  // ---- Claude fragen (über den peBs Assistenten)

  static fragenDa(karte, e) {
    if (!e || e.fragen === false || !e.quelle) return false;
    const h = karte && karte._hass;
    if (!(h && h.services && h.services.pebs_assistent && h.services.pebs_assistent.frage)) return false;
    const c = PebsWeitergeben.fragenCache.get(e.quelle);
    return !(c && c.darf === false);
  }

  static fragenLaden(karte, herkunft, jetzt = false) {
    const hass = karte && karte._hass;
    if (!hass || typeof hass.callWS !== "function") return Promise.resolve();
    let c = PebsWeitergeben.fragenCache.get(herkunft);
    if (!c) {
      c = { zeit: 0, liste: [], darf: true, laedt: null, karten: new Set() };
      PebsWeitergeben.fragenCache.set(herkunft, c);
    }
    c.karten.add(karte);
    if (c.laedt) return c.laedt;
    if (!jetzt && Date.now() - c.zeit < 120000) return Promise.resolve();
    c.laedt = hass.callWS({ type: "pebs_assistent/fragen", herkunft }).then((r) => {
      c.liste = (r && r.fragen) || [];
      c.sofort = !!(r && r.sofort);
      c.naechster = (r && r.naechster_lauf) || "";
      c.darf = true;
    }).catch((err) => {
      if (err && (err.code === "unauthorized" || /unauthori/i.test(String(err.message || err.code || "")))) c.darf = false;
    }).finally(() => {
      c.zeit = Date.now();
      c.laedt = null;
      [...c.karten].forEach((kt) => {
        if (kt.isConnected === false) {
          c.karten.delete(kt);
          return;
        }
        (kt.__pebsWg ? [...kt.__pebsWg.entries()] : []).forEach(([k, e]) => {
          if (e.quelle === herkunft) PebsWeitergeben.aktualisieren(kt, k);
        });
      });
      // Offene Fragen: in einer Minute wieder nachsehen
      clearTimeout(c.uhr);
      if (c.karten.size && c.liste.some((f) => (f.auftraege || []).some((x) => PebsWeitergeben.OFFEN.includes(x.status)))) {
        c.uhr = setTimeout(() => {
          const kt = [...c.karten].find((x) => x.isConnected !== false);
          if (kt) PebsWeitergeben.fragenLaden(kt, herkunft, true);
        }, 60000);
      }
    });
    return c.laedt;
  }

  // auf = Kennung der Antwort von Claude, auf die man antwortet („Antworten“) – das Feld steht dann unter ihr
  static fragenFormular(karte, k, auf = "") {
    const alt = karte.__pebsWgFrage;
    karte.__pebsWgFrage = alt && alt.k === k && (alt.auf || "") === auf ? null : { k, text: "", wann: "sofort", auf };
    if (alt && alt.k !== k) PebsWeitergeben.aktualisieren(karte, alt.k);
    PebsWeitergeben.aktualisieren(karte, k);
    if (karte.__pebsWgFrage) {
      const feld = karte.shadowRoot && karte.shadowRoot.querySelector(`[data-pebs-wg-unten="${k}"] textarea`);
      if (feld) feld.focus();
    }
  }

  static formularHtml(f, k, e) {
    const esc = PebsWeitergeben.esc;
    const c = PebsWeitergeben.fragenCache.get(e.quelle) || {};
    const optionen = [["sofort", c.sofort === false ? "Sofort (ohne Token: beim nächsten Lauf)" : "Sofort"], ["stunden:1", "In 1 Stunde"],
      ["stunden:3", "In 3 Stunden"], ["morgen", "Morgen früh"], ["lauf", "Mit dem nächsten Lauf"]];
    const platz = f.auf ? "Deine Antwort – z. B. „Passt so, ist für mich in Ordnung“"
      : "Frage an Claude zu diesem Eintrag – z. B. „Was ist das?“ oder „Was soll ich tun?“";
    const abhaken = e.erledigen ? " Schreibst du, dass die Sache für dich erledigt oder in Ordnung ist, hakt Claude den Eintrag selbst ab – mit „Rückgängig“ darunter." : "";
    return `<div class="pebs-wg-form${f.auf ? " pebs-wg-antwort" : ""}"><textarea data-pebs-wg-feld="text" rows="2" placeholder="${esc(platz)}">${esc(f.text || "")}</textarea>`
      + `<div class="pebs-wg-zeile"><select data-pebs-wg-feld="wann">${optionen.map(([w, t]) => `<option value="${w}"${w === f.wann ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>`
      + `<button type="button" class="pebs-wg-knopf" data-pebs-wg="senden" data-pebs-wg-k="${k}"><ha-icon icon="mdi:send"></ha-icon><span>Senden</span></button>`
      + `<button type="button" class="pebs-wg-knopf pebs-wg-leise" data-pebs-wg="fragen-zu" data-pebs-wg-k="${k}"><span>Abbrechen</span></button></div>`
      + `<div class="pebs-wg-klein">${f.auf ? "Claude sieht dazu seine Antwort darüber und den Text dieses Eintrags." : "Claude bekommt dazu den Text dieses Eintrags (wie bei „Kopieren“) und kann in peBs Kontoauszüge und Paperless nachsehen – nur lesend."}${abhaken} Beantwortet wird über die Claude-Aufgabe des peBs Assistenten.</div></div>`;
  }

  static async fragenSenden(karte, el, e, k) {
    const f = karte.__pebsWgFrage || {};
    const feld = karte.shadowRoot && karte.shadowRoot.querySelector(`[data-pebs-wg-unten="${k}"] textarea`);
    const text = String((feld && feld.value) || f.text || "").trim();
    if (!text) {
      PebsWeitergeben.meldung(karte, el, "Bitte eine Frage eingeben", false);
      return;
    }
    const [wann, stunden] = String(f.wann || "sofort").split(":");
    if (e.dom) e.text = PebsWeitergeben.bereichText(el, e);
    el.disabled = true;
    try {
      const r = await karte._hass.callWS({
        type: "call_service", domain: "pebs_assistent", service: "frage", return_response: true,
        service_data: {
          herkunft: e.quelle, schluessel: k, titel: PebsWeitergeben.kuerzen(e.titel || "", 160),
          kontext: PebsWeitergeben.kuerzen([e.titel, e.text].filter(Boolean).join("\n\n"), 4000), text, wann,
          ...(stunden ? { stunden: Number(stunden) } : {}), pfad: `${window.location.pathname}${window.location.search}`.slice(0, 300),
          ...(f.auf ? { antwort_auf: f.auf } : {}), ...(e.erledigen ? { erledigen: e.erledigen } : {}),
          ...(PebsWeitergeben.reiterVon(karte) ? { reiter: PebsWeitergeben.reiterVon(karte) } : {}),
        },
      });
      const a = (r && r.response) || {};
      if (!a.ok) throw new Error(a.fehler || "Senden ging nicht.");
      karte.__pebsWgFrage = null;
      PebsWeitergeben.hinweise.set(k, { text: a.hinweis || "Gesendet.", zeit: Date.now() });
      PebsWeitergeben.aktualisieren(karte, k);
      await PebsWeitergeben.fragenLaden(karte, e.quelle, true);
    } catch (err) {
      PebsWeitergeben.meldung(karte, el, `Ging nicht: ${(err && err.message) || err}`, false);
    } finally {
      el.disabled = false;
    }
  }

  // ---- Fragen an Claude zählen (orange Zahl am Eintrag, am Bereich und am Reiter)

  static reiterVon(karte) {
    try {
      const r = karte && typeof karte.pebsReiter === "function" ? karte.pebsReiter() : "";
      const t = String(r || "").trim();
      return /^[^\s<>"'`\\/?#&]{1,40}$/.test(t) ? t : "";
    } catch (x) {
      return "";
    }
  }

  static claudeWerte(karte) {
    const h = karte && karte._hass;
    const st = h && h.states && h.states[PebsWeitergeben.CLAUDE_SENSOR];
    return (st && st.attributes) || {};
  }

  static claudeOffen(karte, ...eintraege) {
    const s = PebsWeitergeben.claudeWerte(karte).claude_schluessel;
    if (!s || typeof s !== "object") return 0;
    return eintraege.flat(4).filter(Boolean).reduce((n, e) => {
      const k = typeof e === "string" ? e : PebsWeitergeben.schluessel(e);
      return n + (Number(s[k]) || 0);
    }, 0);
  }

  static claudeAnzahl(karte, quelle, ...ids) {
    return PebsWeitergeben.claudeOffen(karte, ids.flat(4).filter((id) => id !== undefined && id !== null && id !== "").map((id) => ({ id: String(id), quelle })));
  }

  static claudeJeReiter(karte, quelle, reiter = [], rest = reiter[0]) {
    const r = PebsWeitergeben.claudeWerte(karte).claude_reiter;
    const q = r && typeof r === "object" && r[quelle] && typeof r[quelle] === "object" ? r[quelle] : {};
    const aus = {};
    reiter.forEach((x) => { aus[x] = 0; });
    Object.entries(q).forEach(([x, n]) => {
      const ziel = Object.prototype.hasOwnProperty.call(aus, x) ? x : rest;
      if (ziel !== undefined) aus[ziel] = (aus[ziel] || 0) + (Number(n) || 0);
    });
    return aus;
  }

  static claudeReiter(karte, quelle, reiter) {
    const r = PebsWeitergeben.claudeWerte(karte).claude_reiter;
    const q = r && typeof r === "object" ? r[quelle] : null;
    if (!q || typeof q !== "object") return 0;
    if (reiter === undefined || reiter === null) return Object.values(q).reduce((n, x) => n + (Number(x) || 0), 0);
    return Number(q[String(reiter)]) || 0;
  }

  static claudeZahl(karte, n, opt = {}) {
    const z = Number(n) || 0;
    if (z <= 0) return "";
    if (karte) PebsWeitergeben.binden(karte);
    const titel = opt.titel || `${z === 1 ? "1 Frage" : `${z} Fragen`} an Claude – offen oder die Antwort noch nicht gesehen`;
    return `<span class="pebs-claude-zahl" title="${PebsWeitergeben.esc(titel)}"><ha-icon icon="mdi:chat-question-outline"></ha-icon>${z > 99 ? "99+" : z}</span>`;
  }

  static claudeNeu(karte, hass) {
    const st = hass && hass.states && hass.states[PebsWeitergeben.CLAUDE_SENSOR];
    if (!karte || karte.__pebsClaudeObj === st) return false;
    karte.__pebsClaudeObj = st;
    const a = (st && st.attributes) || {};
    const stand = JSON.stringify([a.claude_schluessel || null, a.claude_reiter || null]);
    const erst = karte.__pebsClaudeStand === undefined;
    if (karte.__pebsClaudeStand === stand) return false;
    karte.__pebsClaudeStand = stand;
    return !erst;
  }

  static zeitText(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const heute = new Date();
    const uhr = d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    if (d.toDateString() === heute.toDateString()) return `heute ${uhr}`;
    const morgen = new Date(heute.getTime() + 86400000);
    if (d.toDateString() === morgen.toDateString()) return `morgen ${uhr}`;
    return `${d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" })} ${uhr}`;
  }

  static fragenHtml(karte, k, e) {
    const c = PebsWeitergeben.fragenCache.get(e.quelle);
    const f = c && (c.liste || []).find((x) => x.schluessel === k);
    if (!f || !(f.auftraege || []).length) return "";
    const esc = PebsWeitergeben.esc;
    const zt = PebsWeitergeben.zeitText;
    const lauf = `beim nächsten Lauf${c.naechster ? ` (${zt(c.naechster)})` : ""}`;
    const liste = f.auftraege.slice(-5);
    const offenesFeld = karte.__pebsWgFrage && karte.__pebsWgFrage.k === k ? karte.__pebsWgFrage : null;
    return liste.map((x, i) => {
      const stand = {
        geplant: `geplant für ${zt(x.faellig)}`,
        faellig: x.wann === "lauf" || !c.sofort ? `kommt ${lauf} dran` : "Claude wird gestartet …",
        laeuft: `Claude arbeitet daran${x.gestartet ? ` (seit ${zt(x.gestartet)})` : ""}`,
        beantwortet: `beantwortet ${zt(x.beantwortet)}`,
        abgebrochen: "abgebrochen",
        fehler: x.fehler || "nicht beantwortet",
      }[x.status] || x.status;
      const neu = x.status === "beantwortet" && (!x.gelesen || PebsWeitergeben.neuGezeigt.has(x.id));
      if (x.status === "beantwortet" && !x.gelesen && !PebsWeitergeben.neuGezeigt.has(x.id)) {
        PebsWeitergeben.neuGezeigt.add(x.id);
        karte._hass.callWS({ type: "call_service", domain: "pebs_assistent", service: "auftrag", service_data: { aktion: "gelesen", auftrag: x.id } }).catch(() => {});
      }
      const offen = PebsWeitergeben.OFFEN.includes(x.status);
      let html = `<div class="pebs-wg-auftrag${neu ? " pebs-wg-neu" : ""}"><div class="pebs-wg-q"><ha-icon icon="mdi:account-question-outline"></ha-icon><div><div class="pebs-wg-text">${esc(x.text)}</div><div class="pebs-wg-klein">${esc(stand)}${neu ? " · <b>neu</b>" : ""}</div></div></div>`;
      if (x.antwort) {
        const quellen = (x.quellen || []).map((q) => q.titel || (q.paperless_id ? `Paperless #${q.paperless_id}` : "")).filter(Boolean);
        const wg = PebsWeitergeben.knoepfe(karte, {
          id: `antwort:${x.id}`, titel: `Antwort von Claude: ${e.titel || ""}`, fragen: false, quelle: e.quelle, tags: e.tags,
          aufgabe: `${e.titel || ""}: ${String(x.text || "").split("\n")[0]}`, kopieren: x.antwort,
          text: [`Frage (${zt(x.erstellt)}):\n${x.text}`, `Antwort von Claude (${zt(x.beantwortet)}):\n${x.antwort}`, x.erledigt && x.erledigt.ok && !x.erledigt.zurueck ? `Von Claude abgehakt: ${x.erledigt.text}` : "", quellen.length ? `Quellen:\n${quellen.map((q) => `• ${q}`).join("\n")}` : "", `Zum Eintrag:\n${e.text || ""}`].filter(Boolean).join("\n\n"),
        }, { kompakt: true });
        html += `<div class="pebs-wg-a"><ha-icon icon="mdi:robot-outline"></ha-icon><div><div class="pebs-wg-text">${esc(x.antwort)}</div>${quellen.length ? `<div class="pebs-wg-klein">Quellen: ${esc(quellen.join(" · "))}</div>` : ""}${PebsWeitergeben.erledigtHtml(k, x)}${wg}</div></div>`;
      }
      // „Antworten“ nur unter der letzten Antwort – das Feld öffnet sich direkt darunter
      const antworten = i === liste.length - 1 && x.status === "beantwortet" ? `<button type="button" class="pebs-wg-knopf" data-pebs-wg="antworten" data-pebs-wg-k="${k}" data-pebs-wg-q="${esc(x.id)}" title="Claude auf diese Antwort antworten – direkt hier"><ha-icon icon="mdi:reply-outline"></ha-icon><span>Antworten</span></button>` : "";
      html += `<div class="pebs-wg-zeile">${antworten}<button type="button" class="pebs-wg-knopf pebs-wg-leise" data-pebs-wg="frage-weg" data-pebs-wg-k="${k}" data-pebs-wg-q="${esc(x.id)}" data-pebs-wg-aktion="${offen ? "abbrechen" : "entfernen"}"><span>${offen ? "Abbrechen" : "Entfernen"}</span></button></div>`;
      if (offenesFeld && offenesFeld.auf === x.id) html += PebsWeitergeben.formularHtml(offenesFeld, k, e);
      return `${html}</div>`;
    }).join("");
  }

  static async frageWeg(karte, el) {
    const k = el.dataset.pebsWgK;
    const e = karte.__pebsWg && karte.__pebsWg.get(k);
    el.disabled = true;
    try {
      await karte._hass.callWS({ type: "call_service", domain: "pebs_assistent", service: "auftrag", return_response: true, service_data: { aktion: el.dataset.pebsWgAktion, auftrag: el.dataset.pebsWgQ } });
    } catch (err) {
      PebsWeitergeben.meldung(karte, el, `Ging nicht: ${(err && err.message) || err}`, false);
    }
    if (e) await PebsWeitergeben.fragenLaden(karte, e.quelle, true);
  }

  // Ab Assistent 1.68.0: Claude hat den Eintrag abgehakt (bzw. es ging nicht, bzw. es ist zurückgenommen)
  static erledigtHtml(k, x) {
    const r = x && x.erledigt;
    if (!r || !r.text) return "";
    const esc = PebsWeitergeben.esc;
    const zt = PebsWeitergeben.zeitText;
    if (r.zurueck) return `<div class="pebs-wg-erl pebs-wg-erl-zurueck"><ha-icon icon="mdi:undo-variant"></ha-icon><span>${esc(r.zurueck_text || "Abhaken zurückgenommen")} · ${esc(zt(r.zurueck))}</span></div>`;
    if (!r.ok) return `<div class="pebs-wg-erl pebs-wg-erl-fehler"><ha-icon icon="mdi:alert-circle-outline"></ha-icon><span>Nicht abgehakt: ${esc(r.text)}</span></div>`;
    return `<div class="pebs-wg-erl"><ha-icon icon="mdi:check-circle-outline"></ha-icon><span>${esc(String(r.text).replace(/\.\s*$/, ""))} – von Claude${r.zeit ? `, ${esc(zt(r.zeit))}` : ""}</span>`
      + `<button type="button" class="pebs-wg-knopf pebs-wg-leise" data-pebs-wg="erledigt-zurueck" data-pebs-wg-k="${k}" data-pebs-wg-q="${esc(x.id)}" title="Den Eintrag wieder öffnen"><ha-icon icon="mdi:undo-variant"></ha-icon><span>Rückgängig</span></button></div>`;
  }

  static async erledigtZurueck(karte, el) {
    const k = el.dataset.pebsWgK;
    const e = karte.__pebsWg && karte.__pebsWg.get(k);
    el.disabled = true;
    try {
      const r = await karte._hass.callWS({ type: "call_service", domain: "pebs_assistent", service: "auftrag", return_response: true, service_data: { aktion: "erledigt_zurueck", auftrag: el.dataset.pebsWgQ } });
      const a = (r && r.response) || {};
      if (!a.ok) throw new Error(a.fehler || "Zurücknehmen ging nicht.");
      PebsWeitergeben.hinweise.set(k, { text: a.text || "Zurückgenommen.", zeit: Date.now() });
    } catch (err) {
      PebsWeitergeben.meldung(karte, el, `Ging nicht: ${(err && err.message) || err}`, false);
    } finally {
      el.disabled = false;
    }
    if (e) await PebsWeitergeben.fragenLaden(karte, e.quelle, true);
  }

  // Kurze Rückmeldung am Knopf (ist er inzwischen neu gezeichnet, am neuen)
  static meldung(karte, el, text, ok = true) {
    const w = karte.shadowRoot;
    if (el && !el.isConnected && w && typeof w.querySelector === "function") {
      el = w.querySelector(`[data-pebs-wg="${el.dataset.pebsWg}"][data-pebs-wg-k="${el.dataset.pebsWgK}"]`) || el;
    }
    if (!el || !el.isConnected) return;
    if (el.__pebsWgVorher === undefined) el.__pebsWgVorher = el.innerHTML;
    el.innerHTML = `<ha-icon icon="${ok ? "mdi:check" : "mdi:alert-circle-outline"}"></ha-icon><span>${PebsWeitergeben.esc(text)}</span>`;
    el.classList.toggle("pebs-wg-ok", !!ok);
    el.classList.toggle("pebs-wg-fehler", !ok);
    clearTimeout(el.__pebsWgUhr);
    el.__pebsWgUhr = setTimeout(() => {
      el.innerHTML = el.__pebsWgVorher;
      el.__pebsWgVorher = undefined;
      el.classList.remove("pebs-wg-ok", "pebs-wg-fehler");
    }, 2500);
  }

  static navigieren(pfad) {
    if (!pfad) return;
    if (/^https?:/i.test(pfad)) {
      window.open(pfad, "_blank", "noopener");
      return;
    }
    window.history.pushState(null, "", pfad);
    window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
  }

  static esc(s) {
    return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
}
PebsWeitergeben.FA_KARTE = "familienaufgaben-karte";
PebsWeitergeben.SPEICHER = "pebs-weitergeben-aufgaben";
PebsWeitergeben.OFFEN = ["geplant", "faellig", "laeuft"];
PebsWeitergeben.liste = null;
PebsWeitergeben.fragenCache = new Map(); // Herkunft → { zeit, liste, darf, sofort, naechster, laedt, karten, uhr }
PebsWeitergeben.hinweise = new Map(); // Schlüssel → Hinweis nach dem Senden
PebsWeitergeben.neuGezeigt = new Set(); // Antworten, die beim Zeigen neu waren (bleiben bis zum Neuladen markiert)
PebsWeitergeben.CLAUDE_SENSOR = "sensor.pebs_assistent_in_arbeit"; // Zahlen der Fragen an Claude (Assistent ab 1.97.0)
PebsWeitergeben.STIL = `.pebs-claude-zahl { display:inline-flex; align-items:center; justify-content:center; gap:2px; box-sizing:border-box;
    min-width:20px; height:20px; padding:0 6px 0 4px; margin-inline-start:6px; border-radius:10px; font-size:12px; font-weight:600; line-height:1;
    letter-spacing:0; vertical-align:middle; flex:none; white-space:nowrap; background:var(--accent-color, #ff9800); color:var(--text-accent-color, #fff); }
  .pebs-claude-zahl ha-icon { --mdc-icon-size:13px; width:13px; height:13px; display:inline-flex; flex:none; margin:0; color:inherit; }
  .pebs-wg { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin:8px 0 2px; }
  .pebs-wg .pebs-wg-knopf.pebs-wg-knopf { all:unset; box-sizing:border-box; display:inline-flex; align-items:center; gap:5px; min-height:30px;
    padding:4px 12px; margin:0; border-radius:16px; border:1px solid var(--divider-color, #ddd); font:inherit; font-size:.85rem; line-height:1.2;
    white-space:nowrap; color:var(--primary-color, #03a9f4); background:transparent; cursor:pointer; -webkit-user-select:none; user-select:none; }
  .pebs-wg .pebs-wg-knopf.pebs-wg-knopf ha-icon { --mdc-icon-size:18px; width:18px; height:18px; display:inline-flex; flex:none; margin:0; color:inherit; }
  .pebs-wg .pebs-wg-knopf.pebs-wg-knopf:hover { background:rgba(var(--rgb-primary-color, 3, 169, 244), .08); }
  .pebs-wg .pebs-wg-knopf.pebs-wg-knopf:focus-visible { outline:2px solid var(--primary-color, #03a9f4); outline-offset:1px; }
  .pebs-wg .pebs-wg-knopf.pebs-wg-knopf[disabled] { opacity:.55; cursor:progress; }
  .pebs-wg .pebs-wg-knopf.pebs-wg-knopf.pebs-wg-ok { color:var(--success-color, #43a047); border-color:currentColor; }
  .pebs-wg .pebs-wg-knopf.pebs-wg-knopf.pebs-wg-fehler { color:var(--error-color, #db4437); border-color:currentColor; white-space:normal; }
  .pebs-wg .pebs-wg-knopf.pebs-wg-knopf.pebs-wg-leise { color:var(--secondary-text-color, #727272); }
  .pebs-wg.pebs-wg-kompakt { margin:6px 0 0; gap:4px; }
  .pebs-wg.pebs-wg-kompakt .pebs-wg-knopf.pebs-wg-knopf { min-height:26px; padding:2px 9px; font-size:.78rem; }
  .pebs-wg.pebs-wg-kompakt .pebs-wg-knopf.pebs-wg-knopf ha-icon { --mdc-icon-size:16px; width:16px; height:16px; }
  .pebs-wg .pebs-wg-unten { flex-basis:100%; min-width:0; display:flex; flex-direction:column; gap:6px; }
  .pebs-wg .pebs-wg-unten:empty { display:none; }
  .pebs-wg .pebs-wg-angelegt { display:flex; align-items:center; gap:6px; font-size:.82rem; color:var(--secondary-text-color, #727272); }
  .pebs-wg .pebs-wg-angelegt ha-icon { --mdc-icon-size:16px; width:16px; height:16px; display:inline-flex; flex:none; margin:0; color:var(--success-color, #43a047); }
  .pebs-wg .pebs-wg-angelegt a { color:var(--primary-color, #03a9f4); cursor:pointer; text-decoration:none; }
  .pebs-wg .pebs-wg-klein { font-size:.78rem; line-height:1.35; color:var(--secondary-text-color, #727272); }
  .pebs-wg .pebs-wg-form { display:flex; flex-direction:column; gap:6px; padding:8px; border:1px solid var(--divider-color, #ddd); border-radius:10px; }
  .pebs-wg .pebs-wg-form textarea { box-sizing:border-box; width:100%; min-height:54px; resize:vertical; margin:0; font:inherit; font-size:.9rem;
    padding:6px 8px; border-radius:8px; border:1px solid var(--divider-color, #ddd); background:var(--card-background-color, #fff); color:var(--primary-text-color, #212121); }
  .pebs-wg .pebs-wg-form select { box-sizing:border-box; max-width:100%; margin:0; font:inherit; font-size:.85rem; padding:4px 6px; border-radius:8px;
    border:1px solid var(--divider-color, #ddd); background:var(--card-background-color, #fff); color:var(--primary-text-color, #212121); }
  .pebs-wg .pebs-wg-zeile { display:flex; flex-wrap:wrap; align-items:center; gap:6px; }
  .pebs-wg .pebs-wg-auftrag { border:1px solid var(--divider-color, #ddd); border-radius:10px; padding:6px 10px; font-size:.88rem; line-height:1.4; }
  .pebs-wg .pebs-wg-auftrag.pebs-wg-neu { border-color:var(--success-color, #43a047); }
  .pebs-wg .pebs-wg-q, .pebs-wg .pebs-wg-a { display:flex; align-items:flex-start; gap:8px; }
  .pebs-wg .pebs-wg-q > div, .pebs-wg .pebs-wg-a > div { min-width:0; flex:1; }
  .pebs-wg .pebs-wg-a { margin-top:6px; padding-top:6px; border-top:1px dashed var(--divider-color, #ddd); }
  .pebs-wg .pebs-wg-q > ha-icon, .pebs-wg .pebs-wg-a > ha-icon { --mdc-icon-size:18px; width:18px; height:18px; display:inline-flex; flex:none; margin:1px 0 0; color:var(--secondary-text-color, #727272); }
  .pebs-wg .pebs-wg-a > ha-icon { color:var(--primary-color, #03a9f4); }
  .pebs-wg .pebs-wg-text { white-space:pre-line; overflow-wrap:anywhere; }
  .pebs-wg .pebs-wg-auftrag .pebs-wg-zeile { margin-top:4px; }
  .pebs-wg .pebs-wg-auftrag .pebs-wg-form.pebs-wg-antwort { margin-top:6px; }
  .pebs-wg .pebs-wg-erl { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-top:6px; padding:4px 8px; border-radius:8px;
    font-size:.85rem; line-height:1.35; background:rgba(67, 160, 71, .1); }
  .pebs-wg .pebs-wg-erl > span { flex:1; min-width:160px; overflow-wrap:anywhere; }
  .pebs-wg .pebs-wg-erl > ha-icon { --mdc-icon-size:18px; width:18px; height:18px; display:inline-flex; flex:none; margin:0; color:var(--success-color, #43a047); }
  .pebs-wg .pebs-wg-erl.pebs-wg-erl-fehler { background:rgba(219, 68, 55, .08); }
  .pebs-wg .pebs-wg-erl.pebs-wg-erl-fehler > ha-icon { color:var(--error-color, #db4437); }
  .pebs-wg .pebs-wg-erl.pebs-wg-erl-zurueck { background:transparent; padding-left:0; color:var(--secondary-text-color, #727272); }
  .pebs-wg .pebs-wg-erl.pebs-wg-erl-zurueck > ha-icon { color:inherit; }
  @media print { .pebs-wg { display:none !important; } }`;
// ------------------------------------------------------------------ Ende „Weitergeben“

class PebsMedikamenteKarte extends HTMLElement {
  // Rückmeldung beim Speichern (Knopf blinkt, dann ✓ oder ✗)
  get _sp() {
    if (!this.__sp) this.__sp = new PebsSpeichern(this.shadowRoot);
    return this.__sp;
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    PebsPosition.anbinden(this.shadowRoot);
    this._mk = new PebsMarkieren(this.shadowRoot);
    PebsLeeren.anbinden(this.shadowRoot); // ✕ zum Leeren in allen Eingabe- und Suchfeldern
    PebsReiter.anbinden(this.shadowRoot); // Reiterleiste bleibt beim Neuzeichnen, wo sie ist
    PebsAuswahl.anbinden(this.shadowRoot, 'select[data-feld="e:art"], select[data-feld="e:teil_name"], select[data-feld$="grund_wahl"]'); // helles Feld mit Liste
    PebsAz.anbinden(this.shadowRoot); // Auswahllisten von A bis Z
    PebsAktualisieren.anbinden(this.shadowRoot); // animierte Aktualisieren-Knöpfe
    this._config = {};
    this._tab = null;
    this._person = "alle"; // Filter: alle | person.… | "-" (ohne Person)
    this._auf = null; // aufgeklappter Artikel
    this._formAuf = null; // {art: zugang|bestand|verbraucht|kopieren|entfernen, id}
    this._form = {}; // Eingaben der kleinen Formulare
    this._edit = null; // Artikel-Formular {id, werte, plan}
    this._scan = null; // Packung scannen {laeuft, fehler, code, treffer, doppelt}
    this._suche = "";
    this._planTage = "alle"; // Einnahmeplan: alle | woche | ende
    this._zeitForm = null; // „Genommen um …“ {k: Schlüssel oder Gruppe, keys, zeit}
    this._wForm = null; // ab 1.35: „Gewechselt um …“ {k: "a:<Artikel>", zeit}
    this._vForm = null; // ab 1.41: offene Zeile im Verlauf {zeile, k, art, a: Angaben, w: Eingaben, grundNeu, loeschen}
    this._gruppeAuf = new Set(); // schon beantwortete Gruppen, die gerade gemeinsam geändert werden
    this._verlaufArt = "bestand"; // Verlauf: bestand | einnahmen
    this._prot = { tage: 30, daten: null, fehler: "" }; // Verlauf › Einnahmen & Verbrauch
    this._protArt = "alle"; // alle | einnahme | verbrauch (ab 1.23)
    this._bSuche = ""; // Bestand: Suche (ab 1.23)
    this._bSort = "reicht"; // Bestand: Sortierung in den Gruppen (BESTAND_SORT)
    this._planForm = null; // offene Uhrzeit im Einnahmeplan {id, i, dazu, zeit}
    this._urlaubForm = null; // Urlaubszeiten {id, person, laeuft, von, art: bis|tage, bis, tage, zeiten, schlaf}
    this._meldungText = null;
    this._gesternAuf = true;
    this._demnaechstAuf = false;
    this._bloecke = new Map(); // Gruppen, die in dieser Sitzung auf- oder zugeklappt wurden: „<Gruppe>:<Person>“ → offen?
    this._blockStandard = {}; // eigener Standard je Gruppe (BLOECKE), in Home Assistant gespeichert
    this._d = null;
    this._fehler = null;
    this.shadowRoot.addEventListener("click", (ev) => this._klick(ev));
    PebsKlappen.anbinden(this.shadowRoot);
    PebsEinblenden.fuer(this).aktionen = (el) => ["nb-zugang", "cgm-lieferungen", "verlauf-artikel", "reiter-hier"].includes(el.dataset.aktion);
    PebsEinblenden.fuer(this).orte = ".knoepfe, .klein, .kopf, .a-zeile, li, p";
    this.shadowRoot.addEventListener("input", (ev) => this._eingabe(ev, false));
    this.shadowRoot.addEventListener("change", (ev) => this._eingabe(ev, true));
    this.shadowRoot.addEventListener("focusout", () => {
      if (this._spaeter) { this._spaeter = false; setTimeout(() => this._renderSchonend(), 50); }
    });
  }

  static getStubConfig() { return {}; }

  setConfig(config) {
    this._config = config || {};
    if (REITER_ALT[this._config.tab]) this._config.tab = REITER_ALT[this._config.tab];
    if (this._config.tab && TABS.some((t) => t[0] === this._config.tab)) this._tab = this._config.tab;
    if (this._config.tab === "einstellungen") PebsLeiste.oeffnen(this, "einst", true, false); // ab 1.21.0: kein Reiter mehr, der blaue Bereich geht auf
    if (this._config.person) this._person = String(this._config.person);
  }

  getCardSize() { return 8; }

  // ab 1.15.0: Reiter für die Fragen an Claude (Baustein „Weitergeben“ schickt ihn mit) und die orange Zahl je Eintrag
  // bzw. Gruppe – Schlüssel wie bei PebsWeitergeben.knoepfe
  pebsReiter() { return this._tab; }
  pebsEinstellungenPlatz() { return PebsLeiste.platz(this); }
  get pebsVersion() { return VERSION; } // steht rechts in der Kopfzeile des grünen und des blauen Bereichs

  _cz(...ids) { return PebsWeitergeben.claudeZahl(this, PebsWeitergeben.claudeAnzahl(this, HERKUNFT, ...ids)); }

  set hass(hass) {
    const erst = !this._hass;
    this._hass = hass;
    if (this._dexcomEl) this._dexcomEl.hass = hass;
    if (this._cgmEinstEl) this._cgmEinstEl.hass = hass;
    if (PebsWeitergeben.claudeNeu(this, hass) && !erst && this._d) this._render();
    const dunkel = !!hass.themes?.darkMode;
    if (dunkel !== this._dunkel) { this._dunkel = dunkel; if (this._d) this._render(); }
    if (erst) { this._ortLesen(false); this._laden(); this._blockStandardLaden(); this._abonnieren(); }
  }

  connectedCallback() {
    if (this._hass) this._abonnieren();
    if (!this._ortHoerer) this._ortHoerer = () => setTimeout(() => this._ortLesen(true), 0);
    window.addEventListener("location-changed", this._ortHoerer);
    window.addEventListener("popstate", this._ortHoerer);
  }

  disconnectedCallback() {
    if (this._abo) { Promise.resolve(this._abo).then((ab) => ab && ab()).catch(() => {}); this._abo = null; }
    if (this._ortHoerer) {
      window.removeEventListener("location-changed", this._ortHoerer);
      window.removeEventListener("popstate", this._ortHoerer);
    }
  }

  /* Adresse mit ?pebs_med=… (Tipp auf eine Nachricht): diesen Reiter öffnen. */
  _ortLesen(zeichnen) {
    const q = new URLSearchParams(location.search);
    // ab 1.28.0 ohne Reiter „CGM“: alte Sprünge dorthin und die Frage aus der Benachrichtigung (?dexcom_frage=, das Fenster
    // öffnet die unsichtbar eingehängte Dexcom-Karte selbst) landen im Bestand
    const roh = q.get(PARAM) || (q.get("dexcom_frage") ? "bestand" : "");
    const t = REITER_ALT[roh] || roh;
    if (t === "einstellungen" && location.search !== this._ortSuche) { // ab 1.21.0: Einstellungen sind der blaue Bereich über der Karte
      this._ortSuche = location.search;
      PebsLeiste.oeffnen(this, "einst", true, false);
      if (zeichnen && this._d) this._render();
      return;
    }
    if (!t || !TABS.some((x) => x[0] === t) || location.search === this._ortSuche) return;
    this._ortSuche = location.search;
    this._tab = t;
    if (zeichnen && this._d) this._render();
  }

  async _abonnieren() {
    if (this._abo || !this._hass?.connection?.subscribeMessage) return;
    this._abo = this._hass.connection.subscribeMessage(() => this._ladenBald(), { type: `${DOMAIN}/abonnieren` }).catch(() => null);
  }

  _ladenBald() { clearTimeout(this._lt); this._lt = setTimeout(() => this._laden(), 400); }

  async _laden() {
    if (!this._hass) return;
    try {
      this._d = await this._hass.callWS({ type: `${DOMAIN}/daten` });
      this._fehler = null;
      this._geladenUm = Date.now();
    } catch (err) {
      this._fehler = err?.message || String(err);
    }
    if (!this._tab) this._tab = this._standardTab();
    if (this._d?.assistent) PebsWeitergeben.fragenLaden(this, HERKUNFT).then(() => this._renderSchonend());
    this._renderSchonend();
    if (this._tab === "verlauf" && this._verlaufArt === "einnahmen") this._protLaden();
  }

  /* Verlauf › Einnahmen: erst laden, wenn man hinschaut. */
  async _protLaden() {
    const tage = this._prot.tage;
    try {
      const r = await this._dienst("protokoll", { tage });
      if (tage !== this._prot.tage) return; // inzwischen anderer Zeitraum
      this._prot = { tage, daten: r.ok ? r : null, fehler: r.ok ? "" : r.fehler || "Nicht geladen." };
    } catch (err) {
      this._prot.fehler = err?.message || String(err);
    }
    this._renderSchonend();
  }

  _standardTab() {
    const d = this._d;
    if (!d) return "bestand";
    return (d.pruefen || []).length || (d.wechsel || []).length || (d.heute || []).some((x) => x.datum === heuteIso()) ? "heute" : "bestand";
  }

  /* Nicht neu zeichnen, während in ein Feld der Karte getippt wird – sonst gingen Eingaben verloren. */
  _renderSchonend() {
    const aktiv = this.shadowRoot.activeElement;
    if (aktiv && ["INPUT", "TEXTAREA", "SELECT"].includes(aktiv.tagName) && !["checkbox", "file"].includes(aktiv.type)) {
      this._spaeter = true;
      return;
    }
    this._render();
  }

  async _dienst(name, daten = {}) {
    const r = await this._hass.callWS({ type: "call_service", domain: DOMAIN, service: name, service_data: daten, return_response: true });
    return (r && r.response) || {};
  }

  _meldung(text, fehler = false) {
    this._meldungText = text ? { text, fehler, zeit: Date.now() } : null;
    clearTimeout(this._mt);
    if (text) this._mt = setTimeout(() => { this._meldungText = null; this._renderSchonend(); }, fehler ? 12000 : 6000);
  }

  // ------------------------------------------------------------------ Hilfen für Daten

  _artikel() { return this._d?.artikel || []; }

  _a(id) { return this._artikel().find((a) => a.id === id); }

  _personName(id) {
    if (!id || id === "-") return "";
    return (this._d?.personen || []).find((p) => p.id === id)?.name || id.replace(/^person\./, "");
  }

  _personPasst(person) {
    if (this._person === "alle") return true;
    return this._person === "-" ? !person : person === this._person;
  }

  _rezeptOffen(a) {
    const worte = norm(a.name).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !/^\d+$/.test(w));
    if (!worte.length) return null;
    const vorname = norm(a.person_name).split(/\s+/)[0];
    return (this._d?.rezepte_offen || []).find((r) => {
      const t = norm(r.medikament);
      if (!worte.some((w) => t.includes(w))) return false;
      return !r.fuer || !vorname || norm(r.fuer).split(/\s+/).includes(vorname);
    }) || null;
  }

  _standChip(a) {
    const s = STAND[a.stand] || STAND.unbekannt;
    return `<span class="chip ${s.klasse}" title="${esc(a.nachbestellen_ab ? `nachbestellen ab ${datumText(a.nachbestellen_ab)}` : "")}"><ha-icon icon="${s.icon}"></ha-icon>${esc(a.stand === "nachbestellen" ? `nachbestellen – ${a.text}` : a.text)}</span>`;
  }

  _chips(a) {
    const teile = [this._standChip(a)];
    if (a.bestellt) teile.push(`<span class="chip akzent"><ha-icon icon="mdi:truck-delivery-outline"></ha-icon>bestellt ${esc(datumText(a.bestellt.slice(0, 10)))}</span>`);
    if (a.verfall && a.verfall_tage !== null && a.verfall_tage <= 60) {
      const k = a.verfall_tage < 0 ? "muss voll" : a.verfall_tage <= 30 ? "sollte" : "";
      teile.push(`<span class="chip ${k}"><ha-icon icon="mdi:calendar-alert"></ha-icon>${a.verfall_tage < 0 ? "verfallen" : "Verfall"} ${esc(datumText(a.verfall))}</span>`);
    }
    if (a.nachschlagen?.status === "laeuft") teile.push(`<span class="chip akzent"><ha-icon icon="mdi:robot-outline"></ha-icon>Claude schlägt nach …</span>`);
    else if (a.nachschlagen) teile.push(`<span class="chip sollte"><ha-icon icon="mdi:robot-outline"></ha-icon>${a.nachschlagen.status === "fertig" ? "bitte prüfen" : "nicht gefunden"}</span>`);
    const r = this._rezeptOffen(a);
    if (r) teile.push(`<span class="chip gut"><ha-icon icon="mdi:file-document-check-outline"></ha-icon>Rezept liegt vor${r.einloesbar_bis ? ` (bis ${esc(datumText(r.einloesbar_bis))})` : ""}</span>`);
    if (a.ohne_bestand && a.stand !== "ohne") teile.push(`<span class="chip"><ha-icon icon="mdi:numeric-off"></ha-icon>nicht bestandsgeführt</span>`);
    if (a.bestand_entity && !a.ohne_bestand) teile.push(`<span class="chip"><ha-icon icon="mdi:link-variant"></ha-icon>aus ${esc(a.bestand_entity)}</span>`);
    return teile.join("");
  }

  // ------------------------------------------------------------------ Zeichnen

  _render() {
    const anker = this._ankerMerken();
    const d = this._d;
    this._plTeile = []; // ab 1.21.0: Erklärungen sammeln, sie stehen hinter dem Fragezeichen
    const titel = this._config.titel || "Medikamente";
    let inhalt;
    let unten = "";
    if (d && DEXCOM_REITER.includes(this._tab) && !d.dexcom?.zeigen) this._tab = "bestand"; // ohne Dexcom-Teil kein Reiter
    if (!d) {
      inhalt = `<div class="kopf"><div class="titel"><ha-icon icon="mdi:pill"></ha-icon><span>${esc(titel)}</span></div></div>`
        + (this._fehler ? `<div class="meldung fehler">${esc(this._fehler)}</div>` : `<div class="leer"><ha-icon icon="mdi:timer-sand"></ha-icon><div>Wird geladen …</div></div>`);
    } else {
      inhalt = this._kopfHtml() + this._meldungHtml() + this._scanHtml() + (this._edit ? this._editHtml() : "") + this._tabsHtml();
      if (this._dexcomAnsicht() && this._dexcomAnsicht() !== "keine") {
        // Die Dexcom-Karte steht dazwischen (eigener Halter, wird nicht neu gezeichnet) – ganz im Reiter „CGM“,
        // ab 1.24.0 als Teilansicht im Reiter „Reklamationen“. Unter Verlauf › Bestand ist sie unsichtbar eingehängt
        // (Ansicht „keine“) und liefert nur Daten und Fenster – die Lieferungen stehen dort in der Buchungsliste (ab 1.25.0).
        const [vor, nach] = this._reklamationenHtml();
        inhalt += vor ? `<div class="inhalt">${vor}</div>` : "";
        unten = `<div class="inhalt">${nach}</div>`;
      } else {
        inhalt += `<div class="inhalt">${this._tabHtml()}</div>`;
      }
    }
    const g = this._geruest();
    g.stil.textContent = this._css() + PebsWeitergeben.STIL;
    g.oben.innerHTML = inhalt;
    g.unten.innerHTML = unten;
    const reiterHilfe = this._plTeile.join("");
    this._plTeile = null;
    PebsEinblenden.fuer(this).zeichnen(); // Aufgeklapptes an Ort und Stelle, vor dem Anbinden der Klicks
    PebsLeiste.zeichnen(this, d ? {
      hilfe: () => [[`Zum Reiter „${esc((TABS.find((x) => x[0] === this._tab) || TABS[0])[1])}“`, reiterHilfe + this._cgmHilfe({ bestand: "sensoren", verlauf: "lieferungen", reklamationen: "reklamationen" }[this._tab])], ["Allgemein", this._hilfeAllgemein() + this._cgmHilfe("allgemein")]],
      einst: () => {
        this._plTeile = [];
        const html = this._einstellungenHtml();
        this._plEinstHilfe = this._plTeile.join("");
        this._plTeile = null;
        return html;
      },
      einstHilfe: () => this._plEinstHilfe || "",
      geaendert: !!this._cgmEinstEl?.pebsGeaendert?.(),
      schonen: true,
      neu: () => this._render(),
    } : {});
    this._dexcomEinsetzen();
    this._cgmZahlSetzen();
    this._cgmEinstEinsetzen();
    this._cgmPostfachSetzen();
    this._ankerSetzen(anker);
  }

  /* Gerüst einmal anlegen: oben und unten werden neu gezeichnet, der Halter dazwischen nie – sonst verlöre die
     eingebettete Dexcom-Karte bei jedem Neuzeichnen offene Dialoge und Eingaben. */
  _geruest() {
    if (!this.__g) {
      this.shadowRoot.innerHTML = `<style></style><ha-card><div class="oben"></div><div class="dexcom-halter" hidden></div><div class="unten"></div>
        <input type="file" accept="image/*" capture="environment" hidden data-feld="foto"></ha-card>`;
      const q = (sel) => this.shadowRoot.querySelector(sel);
      this.__g = { stil: q("style"), oben: q(".oben"), halter: q(".dexcom-halter"), unten: q(".unten") };
      // Klicks in der Dexcom-Karte gehören ihr (sonst zeigte auch diese Karte ihre Zettel)
      this.__g.halter.addEventListener("click", (ev) => ev.stopPropagation());
      // Die Dexcom-Karte hat ihre Daten (neu) geladen: Die Lieferungen stehen unter Verlauf › Bestand in der Buchungsliste
      this.__g.halter.addEventListener("dexcom-daten", () => {
        this._cgmZahlSetzen();
        this._cgmPostfachSetzen();
        if (this._dexcomAnsicht() !== "keine") return;
        const liste = this.shadowRoot.querySelector(".verlauf-liste");
        if (liste) liste.innerHTML = this._verlaufListe();
        // … und die Sensoren am aufgeklappten CGM-Artikel im Bestand (ab 1.26.0) – nur dieser Teil, Formulare bleiben stehen
        const sens = this.shadowRoot.querySelector(".cgm-sensoren");
        if (sens) sens.innerHTML = this._cgmSensorenInnen();
      });
    }
    return this.__g;
  }

  _sensorenSichtbar() {
    return !!this._dexcomAnsicht();
  }

  // Welche Teilansicht der Dexcom-Karte gerade eingebettet ist ("" = keine)
  _dexcomAnsicht() {
    if (!this._d?.dexcom?.zeigen) return "";
    if (this._tab === "reklamationen") return "reklamationen";
    if (this._tab === "verlauf" && this._verlaufArt !== "einnahmen") return "keine";
    // ab 1.27.0 immer eingehängt (unsichtbar): Sensoren am CGM-Artikel, Zahl am Reiter „Reklamationen“, Postfach hinter dem Zahnrad
    return "keine";
  }

  _reklamationenHtml() {
    return ["", this._hilfe("reklamationen", "So funktioniert's", [
      `<b>Neu in 1.24:</b> Die Reklamationen der CGM-Sensoren haben einen eigenen Reiter. Liste und Formular sind dieselben wie früher im Reiter „CGM“: Fälle kommen von selbst aus den Mails des Herstellers, antippen öffnet den Fall mit Verlauf und Ersatzlieferung.`,
      `Einen Sensor als reklamiert kennzeichnest du am Sensor selbst (Reiter „Bestand“ › CGM-Artikel aufklappen › Sensor antippen › „Reklamiert“).`,
    ])];
  }

  /* Beim Neuzeichnen bleibt stehen, was oben im Bild ist (Elemente mit data-anker). */
  _ankerMerken() {
    const liste = this.shadowRoot.querySelectorAll("[data-anker]");
    for (const el of liste) {
      const r = el.getBoundingClientRect();
      if (r.bottom > 70 && r.height) return { sel: el.dataset.anker, top: r.top };
    }
    return null;
  }

  _ankerSetzen(a) {
    if (!a) return;
    const el = this.shadowRoot.querySelector(`[data-anker="${CSS.escape(a.sel)}"]`);
    if (!el) return;
    const diff = el.getBoundingClientRect().top - a.top;
    if (Math.abs(diff) < 2) return;
    let n = this;
    while (n) {
      if (n instanceof Element) {
        const s = getComputedStyle(n);
        if (/(auto|scroll)/.test(s.overflowY) && n.scrollHeight > n.clientHeight + 2) { n.scrollTop += diff; return; }
      }
      n = n.parentNode || n.host;
    }
    window.scrollBy(0, diff);
  }

  _kopfHtml() {
    const d = this._d;
    const z = d.zaehler || {};
    const titel = this._config.titel || "Medikamente";
    const unter = [];
    unter.push(`${z.artikel || 0} ${z.artikel === 1 ? "Artikel" : "Artikel"}`);
    if (z.nachbestellen) unter.push(`<button class="link" data-aktion="reiter-hier" data-wert="nachbestellen"><span class="${z.knapp ? "rot" : "orange"}">${z.nachbestellen} nachbestellen</span></button>`);
    if (z.pruefen) unter.push(`<button class="link" data-aktion="reiter-hier" data-wert="heute"><span class="orange">${z.pruefen} Rezept${z.pruefen === 1 ? "" : "e"} zuordnen</span></button>`);
    if (z.packungen) unter.push(`<button class="link" data-aktion="packungen"><span class="orange">${z.packungen} Packungsfoto${z.packungen === 1 ? "" : "s"} bestätigen</span></button>`);
    if (z.naechste_einnahme) unter.push(`nächste Einnahme ${esc(zeitText(z.naechste_einnahme))}`);
    if (!(d.einstellungen.notify || []).length) unter.push(`<button class="link" data-aktion="tab" data-wert="einstellungen">kein Handy für Erinnerungen</button>`);
    unter.push(pebsStand(this._geladenUm));
    return `<div class="kopf" data-anker="kopf">
      <div><div class="titel"><ha-icon icon="mdi:pill"></ha-icon><span>${esc(titel)}</span></div><div class="unter">${unter.join(" · ")}</div></div>
      <div class="knoepfe oben">
        <button class="knopf flach klein" data-aktion="scannen" title="Code auf der Packung fotografieren: PZN, Verfall, Charge"><ha-icon icon="mdi:barcode-scan"></ha-icon>Packung scannen</button>
        <button class="knopf klein" data-aktion="neu"><ha-icon icon="mdi:plus"></ha-icon>Artikel</button>
        <button class="rund" data-aktion="laden" data-pebs-ak title="Neu laden"><ha-icon icon="mdi:refresh"></ha-icon></button>
      </div>
    </div>`;
  }

  _meldungHtml() {
    const m = this._meldungText;
    return m ? `<div class="meldung${m.fehler ? " fehler" : ""}">${esc(m.text)}</div>` : "";
  }

  _tabsHtml() {
    const d = this._d;
    const z = d.zaehler || {};
    const zahl = {
      heute: (d.heute || []).filter((x) => ["auto", "offen"].includes(x.status)).length + (d.wechsel || []).length + (d.pruefen || []).length,
      nachbestellen: z.nachbestellen || 0,
    };
    const tabs = TABS.filter(([k]) => !DEXCOM_REITER.includes(k) || d.dexcom?.zeigen);
    // ab 1.15.0: Fragen an Claude am Reiter, an dem gefragt wurde (ältere ohne Reiter beim ersten Reiter)
    const cz = PebsWeitergeben.claudeJeReiter(this, HERKUNFT, tabs.map((t) => t[0]), tabs[0] && tabs[0][0]);
    return `<div class="tabs">${tabs.map(([k, t, icon]) => `<button class="tab${this._tab === k ? " an" : ""}" data-aktion="tab" data-wert="${k}"><ha-icon icon="${icon}"></ha-icon>${t}${zahl[k] ? `<span class="zahl">${zahl[k]}</span>` : ""}${PebsWeitergeben.claudeZahl(this, cz[k])}</button>`).join("")}</div>`;
  }

  _personenHtml() {
    const personen = this._d.personen || [];
    const genutzt = new Set(this._artikel().map((a) => a.person || "-"));
    const liste = [["alle", "Alle"], ...personen.filter((p) => genutzt.has(p.id)).map((p) => [p.id, p.name])];
    if (genutzt.has("-")) liste.push(["-", "Ohne Person"]);
    if (liste.length <= 2) return "";
    return `<div class="personen">${liste.map(([k, t]) => `<button class="chip person-chip${this._person === k ? " an" : ""}" data-aktion="person" data-wert="${esc(k)}">${k === "alle" ? "" : '<ha-icon icon="mdi:account"></ha-icon>'}${esc(t)}${this._personZahl(k)}</button>`).join("")}</div>`;
  }

  /* Wie viel je Person im offenen Reiter („Heute“, „Nachbestellen“) zu tun ist; ohne Zahl nichts */
  _personZahl(k) {
    const d = this._d;
    const passt = (p) => k === "alle" || (p || "-") === k;
    let n = 0;
    if (this._tab === "heute") n = (d.heute || []).filter((x) => passt(x.person) && ["auto", "offen"].includes(x.status)).length + (d.wechsel || []).filter((w) => passt(w.person)).length;
    else if (this._tab === "nachbestellen") n = this._artikel().filter((a) => passt(a.person) && !a.pausiert && ["nachbestellen", "knapp", "leer"].includes(a.stand)).length;
    return n ? `<span class="g-zahl">${n}</span>` : "";
  }

  _tabHtml() {
    if (this._tab === "heute") return this._heuteHtml();
    if (this._tab === "plan") return this._planHtml();
    if (this._tab === "nachbestellen") return this._nachbestellenHtml();
    if (this._tab === "verlauf") return this._verlaufHtml();
    if (this._tab === "einstellungen") return this._einstellungenHtml();
    return this._bestandHtml();
  }

  _hilfeAllgemein() {
    return this._hilfe("allgemein", "Fragezeichen und Zahnrad (neu in 1.21)", [
      `Alle Erklärungen stehen jetzt hinter dem <b>Fragezeichen</b> rechts über der Karte – immer nur die zum Reiter, der gerade offen ist, und darunter „Allgemein“.`,
      `Den Reiter „Einstellungen“ gibt es nicht mehr: Das <b>Zahnrad</b> daneben öffnet die Einstellungen direkt unter der Zeile, der offene Reiter bleibt darunter stehen. Dort stehen auch die Schalter „Im Menü mitzählen“. Geändertes wird wie bisher sofort gespeichert.`,
      "<b>Sprung in den Berater – und genau dorthin zurück (neu mit peBs Assistent 1.126):</b> „Im Berater entscheiden“ an einem Rezept landet genau bei diesem Rezept; die Packungsfotos öffnen den passenden Bereich im peBs Assistenten. „Zurück zu Medikamente“ und die Zurück-Geste führen in denselben Reiter an dieselbe Stelle – mit allem, was dort aufgeklappt, gefiltert oder gesucht war. Ist der Eintrag im Berater inzwischen erledigt oder zurückgestellt, geht es hier beim nächsten weiter. Gemerkt wird das nur auf diesem Gerät.",
      "<b>Markieren und kopieren:</b> Texte und Zahlen lange antippen (Handy, Tablet) oder mit der Maus ziehen bzw. doppelt klicken – dann wie gewohnt kopieren. Solange etwas markiert ist, zeichnet sich die Karte nicht neu, damit die Markierung bleibt; danach holt sie es nach.",
      "<b>✕ zum Leeren:</b> Steht in einem Such- oder Eingabefeld etwas, zeigt es rechts ein ✕ – in Suchfeldern immer, in den anderen Feldern, während du darin schreibst (am Rechner auch beim Darüberfahren). Ein Tipp darauf leert das Feld; ein Suchfeld leert sich, ohne dass sich die Tastatur öffnet. Strg+Z holt den Text gleich danach zurück.",
      `Nur die beiden Zeichen öffnen. Der Bereich ist grün (Erklärungen) bzw. blau (Einstellungen) umrandet und lässt sich oben und unten über die Zeile mit dem Pfeil schließen.`,
      `Jede aufklappbare Zeile zeigt rechts einen Doppelpfeil und reagiert auf ganzer Breite; offen steht an ihrem Ende „Zuklappen“. Neu in 1.21.1: Aufklappbare Zeilen sind hinterlegt (zugeklappt grau, offen hellgrün bzw. in den Einstellungen hellblau) und schmaler, in den Einstellungen gibt es keine Trennlinien und Leerräume mehr vor den Überschriften, und die Versionsnummer steht rechts in der Kopfzeile neben dem Pfeil.`,
      `Die Teile für die CGM-Sensoren stehen dort, wo sie hingehören: Sensoren am CGM-Artikel im Bestand, Lieferungen unter Verlauf › Bestand, Reklamationen im eigenen Reiter, Postfach und CGM-Einstellungen hinter dem <b>Zahnrad</b>, die Kästen im Dashboard-Tab „Diabetes-Daten“. Den Reiter „CGM“ mit eigenem Zahnrad gibt es seit 1.28 nicht mehr.`,
    ]);
  }

  _hilfe(key, titel, punkte, nachsatz = "") {
    if (!this._hilfeOffen) {
      this._hilfeOffen = new Set();
      // Der Klick merkt den neuen Zustand sofort (falls gleich neu gezeichnet wird), „toggle“ gleicht danach ab.
      this.shadowRoot.addEventListener("click", (ev) => {
        const d = ev.target.closest?.("summary")?.parentElement;
        if (d?.dataset?.hilfe) { if (d.open) this._hilfeOffen.delete(d.dataset.hilfe); else this._hilfeOffen.add(d.dataset.hilfe); }
      }, true);
      this.shadowRoot.addEventListener("toggle", (ev) => {
        const d = ev.target;
        if (d?.dataset?.hilfe) { if (d.open) this._hilfeOffen.add(d.dataset.hilfe); else this._hilfeOffen.delete(d.dataset.hilfe); }
      }, true);
    }
    const html = `<details class="pebs-hilfe" data-hilfe="${key}" data-anker="hilfe:${key}"${this._hilfeOffen.has(key) ? " open" : ""}><summary><ha-icon icon="mdi:help-circle-outline"></ha-icon><span>${titel}</span><ha-icon class="pebs-hilfe-pfeil" icon="mdi:chevron-down"></ha-icon></summary><div class="pebs-hilfe-text"><ul>${punkte.filter(Boolean).map((p) => `<li>${p}</li>`).join("")}</ul>${nachsatz ? `<p>${nachsatz}</p>` : ""}</div></details>`;
    if (this._plTeile && key !== "allgemein") { this._plTeile.push(html); return ""; } // ab 1.21.0: hinter das Fragezeichen
    return html;
  }

  /* Die Dexcom-Karte bleibt ein Element über das Neuzeichnen hinweg – sonst verlöre sie Dialoge und Eingaben. */
  _dexcomEinsetzen() {
    const halter = this._geruest().halter;
    const ansicht = this._dexcomAnsicht();
    const zeigen = !!ansicht; // eingehängt; sichtbar nur, wenn die Ansicht etwas zeigt
    halter.hidden = !zeigen || ansicht === "keine";
    if (!zeigen) {
      // nur eingehängt, solange der Reiter offen ist (sonst liefen ihre Uhr und das Nachladen mit)
      if (this._dexcomEl?.isConnected) this._dexcomEl.remove();
      return;
    }
    if (!customElements.get("dexcom-karte")) {
      if (!halter.querySelector(".leer")) halter.innerHTML = `<div class="leer klein">Die Dexcom-Karte wird geladen … Erscheint sie nicht, die Seite neu laden.</div>`;
      if (!this._dexcomWarten) this._dexcomWarten = customElements.whenDefined("dexcom-karte").then(() => this._renderSchonend());
      return;
    }
    if (!this._dexcomEl) {
      this._dexcomEl = document.createElement("dexcom-karte");
      this._dexcomEl.setConfig({ ansicht, hilfe: false }); // Erklärungen stehen hinter dem Fragezeichen (_cgmHilfe)
      this._dexcomElAnsicht = ansicht;
    }
    if (this._dexcomElAnsicht !== ansicht) {
      this._dexcomEl.setConfig({ ansicht, hilfe: false });
      this._dexcomElAnsicht = ansicht;
    }
    this._dexcomEl.hass = this._hass;
    if (this._dexcomEl.parentNode !== halter) {
      halter.innerHTML = "";
      halter.appendChild(this._dexcomEl);
    }
  }

  // ------------------------------------------------------------------ Reiter „Heute“

  /* Ab 1.11.0: zu bestätigende Einnahmen – dieselbe Zählung wie am Reiter „Heute“ */
  _offenChip(liste) {
    const n = liste.filter((x) => ["auto", "offen"].includes(x.status)).length;
    return n ? `<span class="g-zahl" title="${n} zu bestätigen">${n}</span>` : "";
  }

  _heuteHtml() {
    const d = this._d;
    let html = this._personenHtml();
    html += this._pruefenHtml();
    const wechsel = (d.wechsel || []).filter((w) => this._personPasst(w.person));
    if (wechsel.length) {
      html += `<section class="g-bereich" style="--f:#f18a59"><h4><ha-icon icon="mdi:swap-horizontal"></ha-icon>Wechsel fällig<span class="g-zahl">${wechsel.length}</span></h4>`;
      html += wechsel.map((w) => {
        const a = this._a(w.artikel);
        if (!a) return "";
        const name = a.person_name ? ` · ${esc(a.person_name)}` : "";
        const knopf = a.bestand_entity ? "" : `<button class="knopf klein" data-aktion="wechsel" data-id="${a.id}"><ha-icon icon="mdi:check"></ha-icon>Gewechselt</button><button class="knopf klein flach" data-aktion="wzeit-form" data-k="a:${a.id}" title="Tag und Uhrzeit des Wechsels selbst eintragen"><ha-icon icon="mdi:clock-edit-outline"></ha-icon>Gewechselt um …</button>`;
        return `<div class="zeile-box" data-anker="w:${a.id}"><ha-icon class="a-icon" icon="${a.icon}"></ha-icon><div class="z-text"><b>${esc(a.name)}</b>${name}<div class="dezent ${w.ueberfaellig ? "rot" : ""}">${w.ueberfaellig ? "überfällig seit" : "fällig"} ${esc(zeitText(w.zp))}${a.verbrauch?.automatisch && !a.bestand_entity && !a.ohne_bestand ? " – wird automatisch abgebucht" : ""}${a.verbrauch?.wechsel_entity ? " – wird von selbst eingetragen, sobald der Sensor den Wechsel meldet" : ""}</div></div>${knopf}${this._wFormHtml(`a:${a.id}`)}</div>`;
      }).join("") + "</section>";
    }
    const liste = (d.heute || []).filter((x) => this._personPasst(x.person));
    const gestern = liste.filter((x) => x.datum !== heuteIso());
    const heute = liste.filter((x) => x.datum === heuteIso());
    if (gestern.length) {
      html += `<details class="gestern" data-anker="gestern"${this._gesternAuf ? " open" : ""}><summary data-aktion="gestern"><ha-icon icon="mdi:calendar-arrow-left"></ha-icon>Gestern – noch nicht bestätigt${this._offenChip(gestern) || ` (${gestern.length})`}</summary>${this._einnahmenHtml(gestern)}</details>`;
    }
    if (heute.length) {
      const n = this._offenChip(heute), inhalt = `<h4><ha-icon icon="mdi:calendar-today"></ha-icon>Heute${n}</h4>${this._einnahmenHtml(heute)}`;
      html += n ? `<section class="g-bereich">${inhalt}</section>` : inhalt;
    } else if (!gestern.length) {
      const plan = this._artikel().some((a) => a.verbrauch?.art === "plan" && !a.pausiert);
      html += `<div class="leer klein"><ha-icon icon="mdi:calendar-check"></ha-icon><div>${plan ? "Heute steht keine Einnahme mehr an." : "Noch kein Artikel mit Einnahmeplan – oben „+ Artikel“."}</div></div>`;
    }
    html += this._hilfe("heute", "So funktioniert's", [
      `<b>Wiederholen und Alarm (neu in 1.14):</b> Solange eine Einnahme hier noch zu bestätigen ist, meldet sich das Handy mehrmals, zuletzt als lauter Alarm. Abstand, Dauer und Alarm stehen unter <b>Einstellungen</b>.`,
      `<b>Fragen an Claude als orange Zahl (neu in 1.15):</b> Hast du über „Claude fragen“ etwas gefragt, steht eine orange Zahl mit Sprechblase am Artikel, an seiner Gruppe, am Einnahmeplan und am Reiter, an dem du gefragt hast – genauso links im Menü und oben am Tab. Sie zählt vom Absenden, bis du die Antwort gesehen hast (Eintrag aufklappen). Grau ist sie, wenn „Fragen an Claude“ hinter dem Zahnrad nicht mitzählt.`,
      `<b>Zuletzt aktualisiert (neu in 1.13):</b> Beim ⟳ steht immer mit Datum und Uhrzeit, wann die Daten zuletzt geholt wurden. Drückst du darauf, dreht es sich, bis es fertig ist – danach steht dort die neue Zeit.`,
      `<b>Orange Zahlen (neu in 1.11):</b> Die Zahl am Reiter verteilt sich auf die Bereiche „Rezept zuordnen“, „Wechsel fällig“, „Gestern“ und „Heute“, darin auf jede Uhrzeit. Einnahmen, die noch zu bestätigen sind, haben einen orangen Strich links. Auch an den Personen steht ihre Zahl. „Heute“ und „Nachbestellen“ zusammen ergeben die Zahl links bei „Gesundheit“.`,
      `<b>Verschoben und Auslassen (neu in 1.10):</b> Hat ein Artikel Abstandsregeln (Bearbeiten › Einnahmeplan), rechnet die Karte mit der <b>tatsächlichen</b> Uhrzeit der vorigen Einnahme desselben Wirkstoffs. War die später als geplant, rückt die nächste nach hinten: „verschoben auf …“, die Nachricht kommt erst dann. Wäre das zu nah am Schlafengehen, steht hier <b>auslassen empfohlen</b>.`,
      `Bei „auslassen empfohlen“ wird <b>nichts abgebucht</b>, bis du „Trotzdem jetzt genommen“ antippst. Trägst du die Uhrzeit der vorigen Einnahme nach oder änderst sie, rechnet die Karte sofort neu. Es ist eine Empfehlung nach deinen eingetragenen Stunden, die Entscheidung bleibt bei dir und deinem Arzt.`,
      "<b>Claude antworten (neu in 1.3):</b> Hast du Claude über „Claude fragen“ zu einem Eintrag gefragt, steht unter der letzten Antwort <b>Antworten</b>. Das Feld öffnet sich genau dort; deine Antwort geht als weitere Frage zum selben Eintrag, und Claude sieht dazu seine Antwort davor.",
      `<b>Uhrzeit der Einnahme (neu in 1.9):</b> <b>Jetzt genommen</b> speichert die Uhrzeit von jetzt, <b>Genommen um …</b> öffnet ein Feld für die Uhrzeit, <b>Um 07:00 genommen</b> heißt: wie geplant. Eine gespeicherte Uhrzeit lässt sich mit „Uhrzeit ändern“ berichtigen. Alle Zeiten stehen unter <b>Verlauf › Einnahmen</b>.`,
      `<b>Alle gemeinsam (neu in 1.9):</b> Stehen zu einer Uhrzeit mehrere Medikamente an, beantwortet die Zeile „Alle 5:“ sie auf einmal – mit denselben Knöpfen. Hast du manche schon einzeln beantwortet, gelten die Knöpfe nur für die offenen. Sind alle beantwortet: „Alle 5 gemeinsam ändern“.`,
      `Hier stehen die Einnahmen laut <b>Einnahmeplan</b> – je Uhrzeit und Person. Zur Einnahmezeit bucht die Integration die Menge <b>automatisch ab</b> (Annahme: genommen) und schickt eine Push-Nachricht mit <b>Genommen</b>, <b>Nicht genommen</b> und <b>Später</b> (Einstellungen › Handys).`,
      `<b>Nicht genommen</b> bucht die Menge zurück in den Vorrat – so bleibt die Stückzahl genau. Antwortest du danach doch mit „genommen“, bucht sie wieder ab. Bestätigen musst du nichts: Unbestätigte Einnahmen gelten als genommen. „Genommen“ in der Push-Nachricht speichert die geplante Uhrzeit.`,
      `Schon vorher genommen? Bei einer geplanten Einnahme „Jetzt genommen“ oder „Genommen um …“ antippen – dann bucht der Zeitplan sie nicht noch einmal ab. „Nicht nehmen“ lässt eine geplante Einnahme aus, „Wieder einplanen“ nimmt das zurück.`,
      `Unbestätigte Einnahmen von gestern stehen oben zum Nachtragen.`,
      `<b>Zeit des Wechsels (neu in 1.35):</b> <b>Gewechselt</b> trägt den Wechsel mit der Uhrzeit von jetzt ein, <b>Gewechselt um …</b> öffnet ein Feld für Tag und Uhrzeit – wenn du erst später daran denkst. Eine schon eingetragene Zeit berichtigst du unter <b>Verlauf</b>: Zeile antippen, Tag und Uhrzeit ändern. Ist am Artikel unter „Bearbeiten“ ein <b>Wechsel aus Sensor</b> eingetragen (z. B. „Reservoir gewechselt“ aus dem Diabetes-System), trägt sich der Wechsel von selbst mit der gemeldeten Zeit ein und bucht ab; hast du vorher schon „Gewechselt“ getippt, wird nur die Zeit berichtigt – nie doppelt abgebucht. Gebucht wird allein nach der Meldung des Sensors, nicht nach dem Rhythmus „alle … Tage“: auch ein vorzeitiger Wechsel (z. B. Set verstopft) zählt. Der Rhythmus bestimmt dann nur noch, ab wann hier „Wechsel fällig“ steht, und er zählt immer ab dem letzten echten Wechsel. Die Meldung kann einige Stunden später ankommen; gemeldet wird immer nur der letzte Wechsel – abgerufen wird alle 5 Minuten, zwei Wechsel nacheinander zählen also normalerweise beide. Meldungen im Abstand von höchstens 30 Minuten gelten als ein Wechsel, weil die Pumpe denselben Vorgang manchmal zweimal meldet. Fehlt doch einmal einer, trägst du ihn mit „Gewechselt um …“ nach – hier oder am Artikel im Reiter „Bestand“.`,
      `<b>Wechsel fällig</b>: Sensor, Infusionsset, Reservoir … (Verbrauch „alle paar Tage“). Mit „automatisch“ wird zum fälligen Zeitpunkt abgebucht; „Gewechselt“ bestätigt das nur. Hast du früher gewechselt, bucht „Gewechselt“ jetzt ab und der nächste Wechsel zählt ab jetzt.`,
      `<b>Rezept: für wen? (neu in 1.31):</b> Passt ein eingelöstes Rezept nicht sicher zu einem Artikel – etwa weil die Person auf dem Rezept nicht zu erkennen war –, entscheidest du das im <b>Persönlichen Assistenten</b> unter „Zu tun“ › „Zu entscheiden“ › „Rezepte: Für wen – zu welchem Artikel?“. Unter „Rezept zuordnen“ steht hier nur noch die Zeile mit <b>Für wen? Im Berater entscheiden</b> – der Tipp springt direkt zu diesem Rezept. Dort wählst du den Artikel (die Person steht dabei) und die Menge. Einen neuen Artikel legst du weiter hier an. Ohne den Assistenten bleibt alles wie bisher in der Karte.`,
      `<b>Eingelöste Rezepte</b>: Markierst du im peBs Assistenten ein Rezept als eingelöst, bucht es sich hier selbst in den Bestand – passend zu Medikament, Stärke und Person. Ist das nicht eindeutig (z. B. dasselbe Medikament für zwei Personen), steht es oben unter „Rezept zuordnen“: Artikel wählen, Menge prüfen, „Buchen“.`,
    ]);
    return html;
  }

  _einnahmenHtml(liste) {
    // nach Uhrzeit, darin nach Person
    const gruppen = new Map();
    for (const x of liste) {
      const k = `${x.datum}|${x.zeit}|${x.person || "-"}`;
      if (!gruppen.has(k)) gruppen.set(k, []);
      gruppen.get(k).push(x);
    }
    let html = "";
    for (const [k, eintraege] of gruppen) {
      const x0 = eintraege[0];
      const name = this._personName(x0.person);
      html += `<div class="einnahmen" data-anker="g:${esc(k)}"><div class="e-kopf"><span class="e-zeit">${esc(x0.zeit)}</span>${name ? `<span class="e-person"><ha-icon icon="mdi:account"></ha-icon>${esc(name)}</span>` : ""}${this._offenChip(eintraege)}</div>${this._gruppeHtml(k, eintraege)}`;
      html += eintraege.map((x) => this._einnahmeHtml(x)).join("") + "</div>";
    }
    return html;
  }

  _einnahmeHtml(x) {
    const a = this._a(x.artikel);
    if (!a) return "";
    const s = EINNAHME[x.status] || EINNAHME.geplant;
    const genommen = x.status === "genommen";
    const knoepfe = this._antwortKnoepfe(x.key, [x]);
    let wann = s.text;
    if (genommen && x.um) wann = x.um_art === "zeit" ? `genommen um ${this._umText(x.um, x.datum)}` : "genommen · laut Plan";
    const h = x.hinweis;
    const leer = h && ["auslassen", "zu_spaet"].includes(h.art);
    if (h?.art === "auslassen") wann = "auslassen empfohlen";
    else if (h?.art === "verschoben" && x.status === "geplant") wann = `verschoben auf ${h.ab} Uhr`;
    const klasse = h ? "sollte" : s.klasse;
    const hinweis = h ? `<div class="e-hinweis${leer ? " aus" : ""}"><ha-icon icon="${leer ? "mdi:sleep" : "mdi:timer-sand"}"></ha-icon><span>${esc(h.text)}</span></div>` : "";
    const grund = x.grund ? ` · ${esc(x.grund)}` : "";
    const erinnern = x.erinnern ? ` · erinnert ${esc(uhr(x.erinnern))}` : "";
    return `<div class="einnahme st-${x.status}${["auto", "offen"].includes(x.status) ? " zaehlt" : ""}"><ha-icon class="a-icon" icon="${a.icon}"></ha-icon><div class="z-text"><b>${esc(a.name)}</b> · ${esc(mengeText(x.menge, a.einheit))}<div class="dezent"><span class="chip ${klasse}"><ha-icon icon="${h ? "mdi:clock-alert-outline" : s.icon}"></ha-icon>${esc(wann)}</span>${x.sonst ? ` · Urlaubszeit, sonst ${esc(x.sonst)}` : ""}${grund}${erinnern}</div>${hinweis}</div><div class="e-knoepfe">${knoepfe}</div>${this._zeitFormHtml(x.key)}</div>`;
  }

  /* Uhrzeit; an einem anderen Tag als geplant mit Datum davor */
  _umText(um, datum) {
    return String(um).slice(0, 10) === datum ? uhr(um) : zeitText(um);
  }

  /* Antworten für eine Einnahme oder mehrere (Gruppe): gleiche Knöpfe, gleiche Bedeutung. */
  _antwortKnoepfe(k, liste) {
    const keys = esc(liste.map((x) => x.key).join(","));
    const h = liste.length === 1 ? liste[0].hinweis : null;
    const zeit = h?.art === "verschoben" ? h.ab : liste[0].zeit;
    const status = new Set(liste.map((x) => x.status));
    const kommt = new Date(liste[0].zp) > new Date();
    const nur = (s) => status.size === 1 && status.has(s);
    const empfohlen = h?.art === "auslassen" && nur("nicht"); // Empfehlung, noch nicht beantwortet
    const erledigt = nur("genommen") || (nur("nicht") && !empfohlen);
    const link = erledigt && liste.length === 1;
    const knopf = (wert, um, text, icon, klasse, titel) => `<button class="${link ? "link" : `knopf klein ${klasse}`}" data-aktion="einnahme" data-keys="${keys}" data-wert="${wert}"${um ? ` data-um="${um}"` : ""} title="${esc(titel)}">${link || !icon ? "" : `<ha-icon icon="${icon}"></ha-icon>`}${text}</button>`;
    const um = `<button class="${link ? "link" : "knopf klein flach"}" data-aktion="zeit-form" data-k="${esc(k)}" data-keys="${keys}" title="Uhrzeit der Einnahme eintragen">${link ? "" : '<ha-icon icon="mdi:clock-edit-outline"></ha-icon>'}${nur("genommen") ? "Uhrzeit ändern" : "Genommen um …"}</button>`;
    const aus = [];
    if (empfohlen) aus.push(knopf("nicht", "", "Ok, auslassen", "mdi:check", "", "Einnahme heute auslassen, der Bestand bleibt"));
    if (empfohlen) aus.push(knopf("genommen", "jetzt", "Trotzdem jetzt genommen", "", "flach", "Mit der Uhrzeit von jetzt speichern"));
    else if (!nur("genommen")) {
      aus.push(knopf("genommen", "jetzt", "Jetzt genommen", "mdi:check", h?.art === "zu_spaet" || (h && kommt) ? "flach" : "gruen-knopf", "Mit der Uhrzeit von jetzt speichern"));
      if (!kommt) aus.push(knopf("genommen", "", `Um ${esc(zeit)} genommen`, "mdi:check", "flach", `Wie geplant um ${zeit} Uhr genommen`));
    }
    aus.push(um);
    if (nur("nicht") && kommt && !empfohlen) aus.push(knopf("zuruecksetzen", "", "Wieder einplanen", "mdi:undo", "flach", "Doch wie geplant nehmen und erinnern"));
    if (!nur("nicht")) aus.push(knopf("nicht", "", nur("genommen") ? "Doch nicht genommen" : kommt ? "Nicht nehmen" : "Nicht genommen", "mdi:close", "rot", kommt ? "Diese Einnahme auslassen" : "Die Menge kommt zurück in den Bestand"));
    return aus.join("");
  }

  /* Alle Einnahmen einer Uhrzeit gemeinsam beantworten. Sind manche schon beantwortet, gelten die Knöpfe nur für die offenen. */
  _gruppeHtml(k, eintraege) {
    const liste = eintraege.filter((x) => this._a(x.artikel));
    if (liste.length < 2) return "";
    // Mit Hinweis (verschoben, auslassen) nie gemeinsam mit den anderen beantworten
    const offen = liste.filter((x) => ["auto", "offen", "geplant"].includes(x.status) && !x.hinweis);
    if (!offen.length && liste.some((x) => x.hinweis)) return "";
    const fertig = !offen.length;
    const auf = this._gruppeAuf.has(k);
    if (fertig && !auf) return `<div class="e-gruppe zu"><button class="link" data-aktion="gruppe-auf" data-wert="${esc(k)}"><ha-icon icon="mdi:check-all"></ha-icon>Alle ${liste.length} gemeinsam ändern</button></div>`;
    // eine offene von mehreren: dafür reichen die Knöpfe an der Zeile
    if (offen.length === 1) return "";
    const ziel = fertig ? liste : offen;
    const titel = ziel.length === liste.length ? `Alle ${liste.length}` : `Die ${ziel.length} offenen`;
    const zu = fertig ? `<button class="link" data-aktion="gruppe-auf" data-wert="${esc(k)}">schließen</button>` : "";
    return `<div class="e-gruppe"><b>${titel}:</b>${this._antwortKnoepfe(`g:${k}`, ziel)}${zu}${this._zeitFormHtml(`g:${k}`)}</div>`;
  }

  /* Ab 1.35: „Gewechselt um …“ am Artikel und in „Heute“. Schon Eingetragenes ändert man im Verlauf (_vFormHtml). */
  _wFormHtml(k) {
    const f = this._wForm;
    if (!f || f.k !== k) return "";
    return `<div class="e-zeitform w-zeitform" data-anker="wform:${esc(k)}"><label>Gewechselt am<input class="feld" type="datetime-local" data-feld="wechselzeit" data-pebs-x="aus" max="${esc(lokalZeit())}" value="${esc(f.zeit)}"></label>
      <button class="knopf klein" data-aktion="wzeit-speichern"><ha-icon icon="mdi:content-save"></ha-icon>Eintragen</button><button class="knopf klein flach" data-aktion="wzeit-zu">Abbrechen</button>
      <div class="dezent">Bucht den Wechsel mit dieser Zeit; der nächste Wechsel zählt ab dann.</div></div>`;
  }

  // ------------------------------------------------------------------ Zeile im Verlauf ändern (ab 1.41)

  /* Jede Zeile im Verlauf öffnet beim Antippen ihr Formular – Buchungen (Verlauf › Bestand, Artikel) und Einträge aus
     „Einnahmen & Verbrauch“. Hier die Angaben dafür, aus einer Buchung b oder einem Eintrag x des Protokolls. */
  _eintragAngaben(x) {
    const plan = x.ein || (x.typ === "einnahme" && String(x.key).includes("|") ? x : null); // Einnahme laut Plan
    const art = plan ? "plan" : x.typ === "einnahme" || (x.art === "verbraucht" && x.um) ? "eingenommen" : x.art || x.wie;
    const ganz = art === "taeglich" || art === "sensor";
    const zeit = plan ? plan.um || plan.zp : ganz ? x.tag || x.datum || x.wirklich : x.wirklich || x.um;
    return {
      k: plan ? x.einnahme || x.key : x.id || x.key, art, artikel: x.artikel, name: x.name, person: x.person || "", einheit: x.einheit || "",
      status: plan ? plan.status : "", zeit: ganz ? String(zeit || "").slice(0, 10) : zeit ? lokalZeit(zeit) : "",
      menge: zahlText(Math.abs(Number(plan ? plan.menge : x.menge) || 0)), bestand: art === "korrektur" ? zahlText(x.bestand) : "",
      grund: (plan ? plan.grund : x.grund) || "", notiz: (plan ? plan.notiz : x.notiz) || "", verfall: x.verfall || "", zu: x.zu || "",
      gebucht: plan ? "" : x.gebucht || x.z || "", sensor: (x.zeit_aus || x.wann_art) === "sensor", geplant: plan ? plan.zp : "",
    };
  }

  /* Attribute der Zeile: ganze Zeile antippbar, Doppelpfeil rechts. zeile = eindeutig je Liste. */
  _eintragKopf(zeile, x) {
    return x.aenderbar ? ` data-aktion="eintrag" data-zeile="${esc(zeile)}" role="button" tabindex="0" title="Ändern oder löschen"${PebsKlappen.kopf(this._vForm?.zeile === zeile)}` : "";
  }

  /* Wechsel, zu denen ein Verbrauch gehören kann (gleiche Person, höchstens 4 Tage entfernt) – zuerst der Artikel, mit
     dem er laut „Bearbeiten“ verbraucht wird, dann der zeitlich nächste. */
  _wechselNahe(artikelId, person, zeit) {
    const t = new Date(zeit || Date.now()).getTime();
    const geber = this._a(artikelId)?.verbrauch?.art === "folge" ? this._a(artikelId).verbrauch.artikel : "";
    const weit = (b) => Math.abs(new Date(b.wirklich || b.wann || b.z).getTime() - t);
    return (this._d?.buchungen || []).filter((b) => b.art === "wechsel" && !b.storniert && b.artikel !== artikelId && (b.person || "") === (person || "") && weit(b) < 4 * 86400000)
      .sort((x, y) => Number(y.artikel === geber) - Number(x.artikel === geber) || weit(x) - weit(y)).slice(0, 4);
  }

  _wechselChips(liste, aktion, gewaehlt) {
    if (!liste.length) return "";
    return `<div class="v-zu"><span class="dezent">Zusammen mit dem Wechsel von:</span>${liste.map((b) => `<button class="chip person-chip${gewaehlt === b.id ? " an" : ""}" data-aktion="${aktion}" data-id="${esc(b.id)}" data-zeit="${esc(b.wirklich || b.wann || b.z)}" title="Übernimmt Tag und Uhrzeit dieses Wechsels"><ha-icon icon="mdi:swap-horizontal"></ha-icon>${esc(b.name)} · ${esc(zeitText(b.wirklich || b.wann || b.z))}</button>`).join("")}</div>`;
  }

  _vFormHtml(zeile) {
    const f = this._vForm;
    if (!f || f.zeile !== zeile) return "";
    const { a, w } = f;
    const fuss = PebsKlappen.fuss(`data-aktion="eintrag" data-zeile="${esc(zeile)}"`);
    const rahmen = (innen) => `<div class="kform v-form" data-anker="vform:${esc(zeile)}">${innen}${fuss}</div>`;
    const plan = a.art === "plan";
    const ganz = a.art === "taeglich" || a.art === "sensor";
    if (f.loeschen) {
      return rahmen(`<div class="v-frage"><b>Diesen Eintrag löschen?</b> ${esc(a.name)}${a.zeit ? ` · ${esc(ganz ? this._tagText(a.zeit) : zeitText(a.zeit))}` : ""}<div class="dezent">Der Bestand wird ausgeglichen; wurde danach gezählt, bleibt der gezählte Bestand.${a.art === "wechsel" ? " Was mit diesem Wechsel abgebucht wurde (z. B. Insulin), kommt mit zurück." : ""}</div></div>
        <div class="knoepfe"><button class="knopf klein rot-voll" data-aktion="eintrag-weg" data-zeile="${esc(zeile)}"><ha-icon icon="mdi:delete"></ha-icon>Ja, löschen</button><button class="knopf klein flach" data-aktion="eintrag-doch">Doch nicht</button></div>`);
    }
    const status = plan ? `<div class="personen v-status">${[["genommen", "Genommen", "mdi:check"], ["nicht", "Nicht genommen", "mdi:close"], ["auto", "Nicht bestätigt", "mdi:help"]].map(([s, n, i]) => `<button class="chip person-chip${w.status === s ? " an" : ""}" data-aktion="eintrag-status" data-wert="${s}"><ha-icon icon="${i}"></ha-icon>${n}</button>`).join("")}</div>` : "";
    const wann = { plan: "Genommen am", eingenommen: "Genommen am", wechsel: "Gewechselt am", verbraucht: "Verbraucht am", folge: "Verbraucht am", korrektur: "Gezählt am" }[a.art] || "Am";
    const zeit = plan && w.status !== "genommen" ? "" : ganz ? `<label>Tag<input class="feld" type="date" data-feld="vf:zeit" data-pebs-x="aus" max="${esc(lokalZeit().slice(0, 10))}" value="${esc(w.zeit)}"></label>`
      : `<label>${wann}<input class="feld wann" type="datetime-local" data-feld="vf:zeit" data-pebs-x="aus" max="${esc(lokalZeit())}" value="${esc(w.zeit)}"></label>`;
    const menge = a.art === "korrektur" ? `<label>Gezählter Bestand<input class="feld kurz" type="text" inputmode="decimal" data-feld="vf:bestand" value="${esc(w.bestand)}"></label><span class="dezent">${esc(a.einheit)}</span>`
      : `<label>Menge<input class="feld kurz" type="text" inputmode="decimal" data-feld="vf:menge" value="${esc(w.menge)}"></label><span class="dezent">${esc(a.einheit)}</span>`;
    const verfall = ["zugang", "scan", "rezept", "rezept_hand"].includes(a.art) ? `<label>Verfall<input class="feld" type="date" data-feld="vf:verfall" value="${esc(w.verfall)}"></label>` : "";
    const zu = ["verbraucht", "folge"].includes(a.art) ? this._wechselChips(this._wechselNahe(a.artikel, a.person, a.zeit), "eintrag-zu", w.zu) : "";
    const grund = plan || a.art === "eingenommen" ? `<div class="formzeile grund"><span class="dezent">Grund</span>${this._grundWahl("vf:grund", w.grund, f.grundNeu)}</div>` : "";
    const anders = a.gebucht && Math.abs(new Date(a.gebucht) - new Date(a.zeit)) > 90000 && !ganz;
    const info = [
      plan && a.geplant ? `Geplant war ${zeitText(a.geplant)}.` : "",
      anders ? `Eingetragen: ${zeitText(a.gebucht)}.` : "",
      a.sensor ? "Die Zeit hat der Sensor gemeldet; änderst du sie, gilt deine." : "",
      a.art === "korrektur" ? "Änderst du den gezählten Bestand, ziehen die späteren Buchungen mit." : "Tag und Uhrzeit ändern nur den Zeitpunkt. Änderst du die Menge, zieht der Bestand mit – außer es wurde danach gezählt.",
    ].filter(Boolean).join(" ");
    return rahmen(`${status}<div class="formzeile">${zeit}${menge}${verfall}</div>${zu}${grund}
      <div class="formzeile v-notiz"><label>Notiz<input class="feld" type="text" maxlength="120" data-feld="vf:notiz" value="${esc(w.notiz)}" placeholder="freiwillig"></label></div>
      <div class="dezent">${esc(info)}</div>
      <div class="knoepfe"><button class="knopf klein" data-aktion="eintrag-speichern" data-zeile="${esc(zeile)}"><ha-icon icon="mdi:content-save"></ha-icon>Speichern</button>${plan ? "" : `<button class="knopf klein flach leise" data-aktion="eintrag-loeschen"><ha-icon icon="mdi:delete-outline"></ha-icon>Löschen</button>`}</div>`);
  }

  /* Nur was sich geändert hat, geht an den Dienst. null = nichts geändert */
  _eintragDaten() {
    const { a, w } = this._vForm;
    const d = {};
    if (a.art === "plan" && w.status !== a.status) d.status = w.status;
    if (w.zu && w.zu !== a.zu) d.zu = w.zu;
    else if (w.zeit !== a.zeit && (a.art !== "plan" || w.status === "genommen")) d.am = w.zeit;
    if (a.art === "korrektur") { if (w.bestand !== a.bestand) d.bestand = zahlLesen(w.bestand) ?? w.bestand; }
    else if (w.menge !== a.menge) d.menge = zahlLesen(w.menge) ?? 0;
    for (const k of ["grund", "notiz", "verfall"]) if (w[k] !== a[k]) d[k] = w[k];
    return Object.keys(d).length ? { eintrag: a.k, ...d } : null;
  }

  /* Nach dem Speichern: Die Zeile steht vielleicht an einem anderen Tag – hinrollen und kurz hervorheben. */
  _eintragZeigen(zeile) {
    const el = [...this.shadowRoot.querySelectorAll('[data-aktion="eintrag"]:not(.pebs-klapp-fuss)')].find((x) => x.dataset.zeile === zeile);
    if (!el) return;
    PebsPosition.zeigen(el);
    el.classList.add("v-neu");
    setTimeout(() => el.classList.remove("v-neu"), 2600);
  }

  /* Meldung unten am Bildschirm (Home Assistant) – im Verlauf ist die Zeile oben in der Karte meist nicht im Bild. */
  _hinweisUnten(text) {
    if (text) this.dispatchEvent(new CustomEvent("hass-notification", { detail: { message: text }, bubbles: true, composed: true }));
  }

  _zeitFormHtml(k) {
    const f = this._zeitForm;
    if (!f || f.k !== k) return "";
    const n = f.keys.length;
    return `<div class="e-zeitform"><label>${n > 1 ? `Alle ${n} genommen um` : "Genommen um"}<input class="feld p-zeitfeld" type="time" data-feld="einnahmezeit" value="${esc(f.zeit)}"></label>
      <button class="knopf klein" data-aktion="zeit-speichern"><ha-icon icon="mdi:content-save"></ha-icon>Speichern</button><button class="knopf klein flach" data-aktion="zeit-zu">Abbrechen</button></div>`;
  }

  /* Grund der Einnahme: Auswahl aus allen bisherigen, „Neuer Grund …“ öffnet ein Textfeld. feld = data-feld des Textes,
     die Auswahl selbst heißt <feld>_wahl. */
  _grundWahl(feld, wert, neu) {
    const liste = this._d.gruende || [];
    const text = `<input class="feld" type="text" maxlength="80" data-feld="${feld}" value="${esc(wert)}" placeholder="z. B. Zahnentzündung">`;
    if (!liste.length) return text;
    const da = !wert || neu || liste.includes(wert) ? liste : [wert, ...liste];
    const opt = (v, t, an) => `<option value="${esc(v)}"${an ? " selected" : ""}>${esc(t)}</option>`;
    return `<select data-pebs-az class="feld" data-feld="${feld}_wahl" data-pebs-aw-neu="${GRUND_NEU}">${opt("", "ohne Grund", !wert && !neu)}${da.map((g) => opt(g, g, !neu && g === wert)).join("")}${opt(GRUND_NEU, "Neuer Grund …", neu)}</select>${neu ? text : ""}`;
  }

  /* Ab 1.31: Fragen werden im peBs Assistenten („Persönlicher Berater“) unter „Zu entscheiden“ beantwortet – nur wenn
     er da ist und die Integration den Dienst dafür hat; sonst bleibt die Bedienung in der Karte. */
  _imBerater() {
    const pa = window.pebsAssistent;
    const h = this._hass;
    return !!(pa && pa.oeffnen && pa.da && pa.da(h) && h && h.services && h.services[DOMAIN] && h.services[DOMAIN].assistent_entscheiden);
  }

  _pruefenHtml() {
    const liste = this._d.pruefen || [];
    if (!liste.length) return "";
    const alle = this._artikel().filter((a) => !a.bestand_entity && !a.ohne_bestand);
    let html = `<h4><ha-icon icon="mdi:file-document-alert-outline"></ha-icon>Rezept zuordnen<span class="g-zahl">${liste.length}</span></h4>`;
    const imBerater = this._imBerater(); // ab 1.31: Artikel (und damit die Person) wird im peBs Assistenten gewählt
    for (const p of liste) {
      if (imBerater) {
        html += `<div class="pruefen" data-anker="pr:${p.id}">
        <div><b>${esc(p.medikament)}</b>${p.menge ? ` · ${esc(p.menge)}` : ""}${p.fuer ? ` · für ${esc(p.fuer)}` : ""}<div class="dezent">Rezept eingelöst ${esc(zeitText(p.z))} – nicht eindeutig zuzuordnen</div></div>
        <div class="knoepfe"><button class="knopf klein" data-aktion="rezept-berater" data-id="${p.id}"><ha-icon icon="mdi:account-question-outline"></ha-icon>Für wen? Im Berater entscheiden</button>
        <button class="knopf klein flach" data-aktion="pruefen-neu" data-id="${p.id}"><ha-icon icon="mdi:pill"></ha-icon>Als neuen Artikel anlegen</button></div>
      </div>`;
        continue;
      }
      const f = (k) => this._form[`pr:${p.id}:${k}`];
      const vorschlag = (p.vorschlag || {}).artikel || "";
      const gewaehlt = f("artikel") ?? vorschlag;
      const a = this._a(gewaehlt);
      const menge = f("menge") ?? (gewaehlt === vorschlag && p.vorschlag?.menge ? zahlText(p.vorschlag.menge) : "");
      const vorne = (p.vorschlaege || []).map((id) => this._a(id)).filter(Boolean);
      const rest = alle.filter((x) => !vorne.includes(x));
      const opt = (x) => `<option value="${x.id}"${x.id === gewaehlt ? " selected" : ""}>${esc(x.name)}${x.person_name ? ` – ${esc(x.person_name)}` : ""}</option>`;
      html += `<div class="pruefen" data-anker="pr:${p.id}">
        <div><b>${esc(p.medikament)}</b>${p.menge ? ` · ${esc(p.menge)}` : ""}${p.fuer ? ` · für ${esc(p.fuer)}` : ""}<div class="dezent">Rezept eingelöst ${esc(zeitText(p.z))} – nicht eindeutig zuzuordnen</div></div>
        <div class="formzeile">
          <select data-pebs-az class="feld" data-feld="pr:${p.id}:artikel"><option value="">Artikel wählen …</option>${vorne.length ? `<optgroup label="Passt wahrscheinlich">${vorne.map(opt).join("")}</optgroup>` : ""}<optgroup label="Alle Artikel">${rest.map(opt).join("")}</optgroup></select>
          <input class="feld kurz" type="text" inputmode="decimal" placeholder="Menge" data-feld="pr:${p.id}:menge" value="${esc(menge)}"><span class="einheit">${esc(a?.einheit || "")}</span>
        </div>
        <div class="knoepfe"><button class="knopf klein" data-aktion="pruefen-buchen" data-id="${p.id}"><ha-icon icon="mdi:plus"></ha-icon>Buchen</button>
        <button class="knopf klein flach" data-aktion="pruefen-neu" data-id="${p.id}"><ha-icon icon="mdi:pill"></ha-icon>Als neuen Artikel anlegen</button>
        <button class="knopf klein flach leise" data-aktion="pruefen-weg" data-id="${p.id}">Verwerfen</button></div>
      </div>`;
    }
    return html;
  }

  // ------------------------------------------------------------------ Reiter „Einnahmeplan“

  /* Je Person: { zeiten: {morgens: [{a, zeit, menge, tage}], …}, ohne: [Artikel ohne feste Uhrzeit], pause: [pausiert] } */
  _planDaten(nur = null) {
    const personen = new Map();
    const heute = heuteIso();
    for (const a of this._artikel()) {
      if (!this._personPasst(a.person) || (a.bis && a.bis < heute)) continue;
      const k = a.person || "-";
      if (!personen.has(k)) personen.set(k, { zeiten: Object.fromEntries(TAGESZEITEN.map(([t]) => [t, []])), ohne: [], pause: [], fehlt: [] });
      const p = personen.get(k);
      if (a.pausiert) p.pause.push(a);
      else if (a.verbrauch?.art === "plan") {
        const plan = (a.verbrauch.plan || []).map((s, i) => ({ a, i, ...s }));
        const da = plan.filter((s) => !nur || tageVoll(s.tage).some((t) => nur.includes(t)));
        for (const s of da) p.zeiten[tageszeit(s.zeit)].push(s);
        // An diesen Tagen nicht eingetragen: jede eigene Uhrzeit (nur diese Tage) ersetzt die nächstgelegene der anderen Tage
        const rest = plan.filter((x) => !da.includes(x));
        const minuten = (z) => Number(z.slice(0, 2)) * 60 + Number(z.slice(3, 5));
        for (const x of da.filter((y) => tageVoll(y.tage).every((t) => nur?.includes(t)))) {
          if (!rest.length) break;
          const nah = rest.reduce((m, y) => (Math.abs(minuten(y.zeit) - minuten(x.zeit)) < Math.abs(minuten(m.zeit) - minuten(x.zeit)) ? y : m));
          rest.splice(rest.indexOf(nah), 1);
        }
        p.fehlt.push(...rest);
      }
      else p.ohne.push(a);
    }
    const lage = (z) => (z < "04:00" ? `1${z}` : `0${z}`); // nach Mitternacht hinter 22 Uhr
    for (const p of personen.values()) {
      for (const l of Object.values(p.zeiten)) l.sort((x, y) => lage(x.zeit).localeCompare(lage(y.zeit)) || x.a.name.localeCompare(y.a.name, "de"));
    }
    return personen;
  }

  _planZeitraum(a) {
    const teile = [];
    if (a.ab && a.ab > heuteIso()) teile.push(`ab ${datumText(a.ab)}`);
    if (a.bis) teile.push(`bis ${datumText(a.bis)}`);
    return teile.join(" ");
  }

  _planText(p) {
    const zeile = (x) => `• ${x.zeit} ${x.a.name}: ${mengeText(x.menge, x.a.einheit)} (${[jedenTag(x.tage) ? "jeden Tag" : x.tage.map((t) => WT[t]).join(", "), this._planZeitraum(x.a)].filter(Boolean).join(", ")})${x.a.notiz ? ` – ${x.a.notiz}` : ""}`;
    const teile = TAGESZEITEN.map(([t, text]) => `${text}:\n${p.zeiten[t].map(zeile).join("\n") || "–"}`);
    if (p.ohne.length) teile.push(`Ohne feste Uhrzeit:\n${p.ohne.map((a) => `• ${a.name}: ${a.verbrauch_text}${a.notiz ? ` – ${a.notiz}` : ""}`).join("\n")}`);
    if (p.pause.length) teile.push(`Pausiert:\n${p.pause.map((a) => `• ${a.name}`).join("\n")}`);
    return teile.join("\n\n");
  }

  // ---- Urlaubszeiten (ab 1.17): befristet andere Uhrzeiten je Tageszeit, der Plan selbst bleibt

  _urlaube(k) { return (this._d?.urlaub || []).filter((u) => (u.person || "-") === k); }

  _urlaubText(u) {
    const zeiten = TAGESZEITEN.filter(([t]) => u.zeiten[t]).map(([t, text]) => `${text} ab ${u.zeiten[t]}`);
    if (u.schlafenszeit) zeiten.push(`Schlafengehen ${u.schlafenszeit}`);
    return zeiten.join(" · ");
  }

  _urlaubRaum(u) { return u.laeuft ? `seit ${datumText(u.von)}, noch bis ${datumText(u.bis)}` : u.von === u.bis ? `nur ${datumText(u.von)}` : `ab ${datumText(u.von)} bis ${datumText(u.bis)}`; }

  _urlaubEnde(u) {
    const tage = Number(u.tage);
    if (!u.von || !Number.isInteger(tage) || tage < 1 || tage > 180) return "";
    const d = new Date(`${u.von}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + tage - 1);
    return `letzter Tag: ${datumText(d.toISOString().slice(0, 10))}`;
  }

  _urlaubHtml(k, p) {
    const f = this._urlaubForm;
    const offen = f && f.person === k;
    let html = "";
    for (const u of this._urlaube(k)) {
      if (offen && f.id === u.id) continue;
      const knopf = !u.laeuft ? "Entfernen" : u.bis > heuteIso() ? "Ab morgen wieder normal" : "";
      html += `<div class="u-box" data-anker="ub:${u.id}"><ha-icon icon="mdi:beach"></ha-icon><div class="z-text"><b>Urlaubszeiten ${esc(this._urlaubRaum(u))}</b><div>${esc(this._urlaubText(u))}</div>
        ${u.konflikt.length ? `<div class="u-warn">Normaler Plan bleibt an manchen Tagen für: ${esc(u.konflikt.join(", "))} (Uhrzeiten passen nicht zusammen)</div>` : ""}
        <div class="knoepfe"><button class="knopf klein flach" data-aktion="urlaub-aendern" data-id="${u.id}"><ha-icon icon="mdi:pencil"></ha-icon>Ändern</button>${knopf ? `<button class="knopf klein flach leise" data-aktion="urlaub-beenden" data-id="${u.id}">${knopf}</button>` : ""}</div></div></div>`;
    }
    if (!offen) return `${html}${TAGESZEITEN.some(([t]) => p.zeiten[t].length) ? `<button class="knopf klein flach u-neu" data-aktion="urlaub-neu" data-person="${esc(k)}"><ha-icon icon="mdi:beach"></ha-icon>${html ? "Weitere Urlaubszeiten" : "Urlaubszeiten"}</button>` : ""}`;
    const zeilen = TAGESZEITEN.filter(([t]) => p.zeiten[t].length || f.zeiten[t]).map(([t, text, icon]) => {
      const sonst = [...new Set(p.zeiten[t].map((x) => x.zeit))].join(", ");
      return `<label><ha-icon icon="${icon}"></ha-icon><span class="u-tz">${text}<small>${sonst ? `sonst ${esc(sonst)}` : ""}</small></span><input class="feld p-zeitfeld" type="time" data-feld="u:z:${t}" value="${esc(f.zeiten[t] || "")}"></label>`;
    }).join("");
    const art = (w, text) => `<button class="${f.art === w ? "an" : ""}" aria-pressed="${f.art === w}" data-aktion="urlaub-art" data-wert="${w}">${text}</button>`;
    return `${html}<div class="p-form u-form" data-anker="uf:${esc(k)}"><div class="unterkopf"><ha-icon icon="mdi:beach"></ha-icon> Urlaubszeiten</div>
      <label><span class="u-tz">Ab<small>auch rückwirkend</small></span><input class="feld" type="date" data-feld="u:von" value="${esc(f.von)}"></label>
      <div class="p-wahl" role="group" aria-label="Wie lange">${art("bis", "Bis Datum")}${art("tage", "Für … Tage")}</div>
      ${f.art === "bis" ? `<label><span class="u-tz">Bis einschließlich</span><input class="feld" type="date" data-feld="u:bis" min="${esc(f.von > heuteIso() ? f.von : heuteIso())}" value="${esc(f.bis)}"></label>`
        : `<label><span class="u-tz">Tage<small>ab dem ersten Tag</small></span><input class="feld u-tage" type="number" inputmode="numeric" min="1" max="180" data-feld="u:tage" value="${esc(f.tage)}"><span class="u-ende">${esc(this._urlaubEnde(f))}</span></label>`}
      ${zeilen}
      <label><ha-icon icon="mdi:bed-outline"></ha-icon><span class="u-tz">Schlafengehen<small>sonst ${esc(this._d.einstellungen.schlafenszeit || "23:00")}</small></span><input class="feld p-zeitfeld" type="time" data-feld="u:schlaf" value="${esc(f.schlaf)}"></label>
      <div class="dezent">Leere Felder bleiben wie im Plan. Stehen zu einer Tageszeit mehrere Uhrzeiten, gilt deine für die erste, die anderen behalten ihren Abstand.</div>
      <div class="knoepfe"><button class="knopf klein" data-aktion="urlaub-speichern"><ha-icon icon="mdi:content-save"></ha-icon>Speichern</button><button class="knopf klein flach" data-aktion="urlaub-zu">Abbrechen</button></div></div>`;
  }

  _planFormHtml(x) {
    const f = this._planForm;
    const g = PLAN_TAGE[this._planTage];
    if (!g.tage || !f || f.id !== x.a.id || f.i !== x.i) return "";
    return `<div class="p-form"><label>Uhrzeit ${esc(g.wann)}<input class="feld p-zeitfeld" type="time" data-feld="planzeit" value="${esc(f.zeit)}"></label>
      <div class="knoepfe"><button class="knopf klein" data-aktion="planzeit-speichern"><ha-icon icon="mdi:content-save"></ha-icon>Speichern</button>
      ${f.dazu ? "" : `<button class="knopf klein flach leise" data-aktion="planzeit-weg" title="Einnahme ${esc(g.wann)} aus dem Plan nehmen">${esc(g.text)} auslassen</button>`}
      <button class="knopf klein flach" data-aktion="planzeit-zu">Abbrechen</button></div></div>`;
  }

  _planHtml() {
    const g = PLAN_TAGE[this._planTage];
    const personen = this._planDaten(g.tage);
    let html = this._personenHtml();
    if (personen.size) {
      html += `<div class="p-wahl" role="group" aria-label="Tage">${Object.entries(PLAN_TAGE).map(([k, x]) => `<button class="${k === this._planTage ? "an" : ""}" aria-pressed="${k === this._planTage}" data-aktion="plan-tage" data-wert="${k}"><ha-icon icon="${x.icon}"></ha-icon>${x.text}</button>`).join("")}</div>`;
      html += `<div class="dezent p-tipp">${g.tage ? `Uhrzeit antippen, um sie nur für ${this._planTage === "ende" ? "Samstag und Sonntag" : "Montag bis Freitag"} zu ändern.` : "Andere Uhrzeit am Wochenende? Oben „Wochenende“ wählen und die Uhrzeit antippen."}</div>`;
    }
    if (!personen.size) html += `<div class="leer klein"><ha-icon icon="mdi:calendar-clock"></ha-icon><div>Noch kein Artikel mit Einnahmeplan – oben „+ Artikel“.</div></div>`;
    const stift = (a) => `<button class="rund" data-aktion="bearbeiten" data-id="${a.id}" title="Bearbeiten" aria-label="${esc(a.name)} bearbeiten"><ha-icon icon="mdi:pencil"></ha-icon></button>`;
    const notiz = (a) => (a.notiz ? `<div class="dezent p-notiz">${esc(a.notiz)}</div>` : "");
    const zeile = (x) => {
      const raum = this._planZeitraum(x.a);
      let tage = jedenTag(x.tage) ? `<span class="dezent">jeden Tag</span>`
        : `<span class="wt" role="img" aria-label="nur ${x.tage.map((t) => WT[t]).join(", ")}">${WT.map((t, i) => `<span class="chip wt-chip${x.tage.includes(i) ? " an" : " aus"}">${t}</span>`).join("")}</span>`;
      if (g.tage) {
        const hier = tageVoll(x.tage).filter((t) => g.tage.includes(t));
        tage = hier.length < g.tage.length ? `<span class="chip">nur ${hier.map((t) => WT[t]).join(", ")}</span>` : "";
      }
      const uz = this._urlaube(x.a.person || "-").map((u) => u.zeilen[x.a.id]?.[x.i]).find(Boolean) || [];
      const urlaub = uz.some((z) => z !== x.zeit) ? `<span class="chip akzent"><ha-icon icon="mdi:beach"></ha-icon>Urlaub ${esc(uz.join(", "))}</span>` : "";
      const zeit = g.tage ? `<button class="p-uhr p-knopf" data-aktion="planzeit" data-id="${x.a.id}" data-i="${x.i}" aria-label="${esc(x.zeit)} ändern: ${esc(x.a.name)}">${esc(x.zeit)}<ha-icon icon="mdi:pencil"></ha-icon></button>` : `<span class="p-uhr">${esc(x.zeit)}</span>`;
      return `<div class="p-zeile" data-anker="pz:${x.a.id}:${x.i}">${zeit}<div class="z-text"><b>${esc(x.a.name)}</b> · ${esc(mengeText(x.menge, x.a.einheit))}${tage || raum || urlaub ? `<div class="p-tage">${tage}${raum ? `<span class="chip">${esc(raum)}</span>` : ""}${urlaub}</div>` : ""}${notiz(x.a)}</div>${g.tage ? "" : stift(x.a)}</div>${this._planFormHtml(x)}`;
    };
    const fehlt = (x) => `<div class="p-zeile" data-anker="pf:${x.a.id}:${x.i}"><ha-icon class="a-icon" icon="${x.a.icon}"></ha-icon><div class="z-text"><b>${esc(x.a.name)}</b> · ${esc(mengeText(x.menge, x.a.einheit))}<div class="dezent">sonst ${esc(x.zeit)}</div></div><button class="knopf klein flach" data-aktion="planzeit" data-id="${x.a.id}" data-i="${x.i}" data-dazu="1"><ha-icon icon="mdi:plus"></ha-icon>Uhrzeit</button></div>${this._planFormHtml(x)}`;
    const einfach = (a, text) => `<div class="p-zeile"><ha-icon class="a-icon" icon="${a.icon}"></ha-icon><div class="z-text"><b>${esc(a.name)}</b><div class="dezent">${esc(text)}</div>${notiz(a)}</div>${stift(a)}</div>`;
    const block = (icon, titel, inhalt) => `<div class="p-block p-tag${inhalt ? "" : " p-leer"}"><div class="p-kopf"><ha-icon icon="${icon}"></ha-icon><span>${titel}</span>${inhalt ? "" : '<span class="dezent">nichts</span>'}</div>${inhalt}</div>`;
    const zuBlock = (art, k, liste) => this._blockHtml(art, k, liste, liste.map((a) => einfach(a, a.verbrauch_text)).join(""));
    const alle = this._planDaten(); // Kopieren und Teilen: immer der ganze Plan
    for (const [k, p] of personen) {
      const name = this._personName(k);
      html += `<div data-anker="plan:${esc(k)}">${name || personen.size > 1 ? `<h4><ha-icon icon="mdi:account"></ha-icon>${esc(name || "Ohne Person")}${this._cz(`plan:${k}`)}</h4>` : ""}`;
      html += this._urlaubHtml(k, alle.get(k) || p);
      html += TAGESZEITEN.map(([t, text, icon]) => block(icon, text, p.zeiten[t].map(zeile).join(""))).join("");
      if (p.fehlt.length) html += block("mdi:calendar-remove-outline", `${g.text}: nicht eingetragen`, p.fehlt.map(fehlt).join(""));
      if (p.ohne.length) html += zuBlock("plan-ohne", k, p.ohne);
      if (p.pause.length) html += zuBlock("plan-pause", k, p.pause);
      html += `${PebsWeitergeben.knoepfe(this, { id: `plan:${k}`, titel: `Einnahmeplan${name ? ` ${name}` : ""}`, text: [...this._urlaube(k).map((u) => `Urlaubszeiten ${this._urlaubRaum(u)}: ${this._urlaubText(u)}`), this._planText(alle.get(k) || p)].join("\n\n"), quelle: HERKUNFT, tags: ["Medikamente"] })}</div>`;
    }
    return html + this._hilfe("plan", "So funktioniert's", [
      `<b>Urlaubszeiten (neu in 1.17):</b> Stehst du eine Weile später auf, tippe oben auf <b>Urlaubszeiten</b>: Beginn wählen, dann <b>Bis Datum</b> oder <b>Für … Tage</b>, und je Tageszeit die neue Uhrzeit eintragen. Danach gilt von selbst wieder der normale Plan. Erinnerung, Abbuchung und „Heute“ richten sich danach, der Plan hier bleibt unverändert; neben jeder Einnahme steht „Urlaub 10:00“.`,
      `Urlaubszeiten gelten an allen Wochentagen und je Person. Stehen morgens 07:00 und 07:30 im Plan und du trägst 10:00 ein, werden daraus 10:00 und 10:30. <b>Schlafengehen</b> gilt in dieser Zeit für die Regel „Vor dem Schlafen“. Was heute schon fällig war, bleibt, wie es ist. Der Beginn darf auch zurückliegen (neu in 1.17.1), auch nachträglich über „Ändern“: Vergangene Einnahmen, Verlauf und Bestand ändern sich dadurch nicht, die neuen Uhrzeiten gelten ab dem Tag des Eintragens. „Ab morgen wieder normal“ beendet sie früher. Ob ein Medikament so verschoben werden darf, weiß die Karte nicht – im Zweifel in der Apotheke fragen.`,
      `<b>Abstandsregeln (neu in 1.10):</b> Der <b>Stift</b> öffnet den Artikel. Unter den Uhrzeiten stehen „Mindestabstand“ (Stunden nach der vorigen Einnahme desselben Wirkstoffs) und „Vor dem Schlafen“. Der Plan hier bleibt, wie er ist. Verschoben oder zum Auslassen empfohlen wird nur der einzelne Tag im Reiter „Heute“, in der Nachricht und in der Hinweiskarte.`,
      `<b>Neu in 1.5:</b> der ganze Einnahmeplan auf einen Blick, je Person nach Tageszeit. „Heute“ zeigt dagegen nur, was heute ansteht und bestätigt werden kann.`,
      `<b>Andere Uhrzeit am Wochenende (neu in 1.6):</b> oben <b>Wochenende</b> wählen, Uhrzeit antippen, neue eintragen, „Speichern“. Montag bis Freitag bleibt, wie es ist. Mit <b>Mo–Fr</b> geht es genauso umgekehrt.`,
      `Steht ein Artikel am Wochenende noch gar nicht im Plan, erscheint er unten unter „nicht eingetragen“: „+ Uhrzeit“ trägt ihn für Samstag und Sonntag mit derselben Menge ein. „auslassen“ nimmt ihn an diesen Tagen wieder heraus.`,
      `Erinnerung und Abbuchung richten sich sofort nach der neuen Uhrzeit. Hast du die Einnahme heute schon genommen und legst sie auf später am selben Tag, erscheint sie heute noch einmal – dann „Nicht nehmen“ antippen.`,
      `<b>Tageszeiten</b> ergeben sich aus der Uhrzeit: ${TAGESZEITEN.map(([, text, , von, bis]) => `${text.toLowerCase()} ${von}–${bis}`).join(", ")} Uhr.`,
      `<b>Farbige Überschriften</b> (neu in 1.8.3): Tageszeiten mit Einnahmen haben einen kräftigen Hintergrund, Tageszeiten ohne Einnahme nur einen ganz blassen.`,
      `<b>Wochentage</b>: Gilt eine Einnahme nicht jeden Tag, sind die Tage mit Einnahme farbig und die ohne blass.`,
      `<b>Ohne feste Uhrzeit</b>: Wechsel alle paar Tage, fest pro Tag, aus einem Sensor oder nach Bedarf. Pausierte Artikel stehen ganz unten, beendete („bis“ vorbei) nicht mehr. Beide Blöcke sind anfangs zugeklappt: Antippen klappt sie auf, <b>Als Standard</b> (neu in 1.7) merkt sich das für das nächste Mal.`,
      `Der <b>Stift</b> öffnet den Artikel: Dort lassen sich Uhrzeit, Menge und Wochentage ändern. Was als <b>Notiz</b> eingetragen ist (z. B. „zum Essen“), steht hier unter dem Artikel.`,
      `<b>Kopieren</b> und <b>Teilen</b> geben den Plan als Text weiter, z. B. für den Arztbesuch.`,
      `Die Karte zeigt nur, was eingetragen ist. Sie prüft nicht, ob der Plan zur Verordnung oder zum Beipackzettel passt.`,
    ]);
  }

  // ------------------------------------------------------------------ Reiter „Bestand“

  _bestandHtml() {
    let html = this._personenHtml();
    if (!this._artikel().length) {
      return html + `<div class="leer"><ha-icon icon="mdi:pill"></ha-icon><div>Noch keine Artikel.</div><button class="knopf" data-aktion="neu"><ha-icon icon="mdi:plus"></ha-icon>Ersten Artikel anlegen</button></div>` + this._bestandHilfe();
    }
    const sort = `<div class="b-leiste"><input class="feld suche" type="search" placeholder="Suchen (Name, Kategorie, PZN)" data-feld="bsuche" value="${esc(this._bSuche)}"><label class="b-sort" title="Reihenfolge innerhalb der Gruppen"><ha-icon icon="mdi:sort"></ha-icon><select class="feld" data-feld="bsort">${BESTAND_SORT.map(([k, t]) => `<option value="${k}"${this._bSort === k ? " selected" : ""}>${t}</option>`).join("")}</select></label></div>`;
    return `${html}${sort}<div class="bestand-liste">${this._bestandListe()}</div>${this._bestandHilfe()}`;
  }

  /* Liste des Reiters Bestand: je Person die Gruppen, darin sortiert (BESTAND_SORT) und nach der Suche gefiltert.
     Bei einer Suche sind die Gruppen mit Treffern offen. */
  _bestandListe() {
    const s = norm(this._bSuche);
    const passt = (a) => !s || norm(`${a.name} ${a.kategorie} ${a.zweck || ""} ${a.wirkstoff || ""} ${a.grund || ""} ${[].concat(a.pzn || []).join(" ")} ${[].concat(a.ean || []).join(" ")}`).includes(s);
    const artikel = this._artikel().filter((a) => this._personPasst(a.person) && passt(a));
    if (!artikel.length) return `<div class="leer klein">Keine Artikel${s ? " zur Suche" : ""}.</div>`;
    let html = "";
    const gruppen = new Map();
    for (const a of artikel) {
      const k = a.person || "-";
      if (!gruppen.has(k)) gruppen.set(k, []);
      gruppen.get(k).push(a);
    }
    for (const [k, liste] of gruppen) {
      if (gruppen.size > 1 || k !== "-") html += `<h4><ha-icon icon="mdi:account"></ha-icon>${esc(this._personName(k) || "Ohne Person")}</h4>`;
      for (const art of ["bestand-med", "bestand-hilf", "bestand-pause"]) {
        const teil = bestandSortiert(liste.filter((a) => bestandBlock(a) === art), this._bSort);
        if (teil.length) html += this._blockHtml(art, k, teil, teil.map((a) => this._artikelHtml(a)).join(""), !!s);
      }
    }
    return html;
  }

  /* Zuklappbare Gruppe: Zahl der Artikel, zugeklappt auch, wie viele nachzubestellen sind, und „Als Standard“. */
  _blockHtml(art, person, liste, inhalt, suche = false) {
    const [titel, icon] = BLOECKE[art];
    const wahl = this._bloecke.get(`${art}:${person}`);
    const standard = this._blockOffenStandard(art);
    const offen = suche || (wahl ?? standard) || (art.startsWith("bestand") && liste.some((a) => a.id === this._auf));
    const warn = liste.filter((a) => !a.pausiert && !a.bestellt && ["nachbestellen", "knapp", "leer"].includes(a.stand));
    const chip = !offen && warn.length ? `<span class="chip ${warn.some((a) => a.stand !== "nachbestellen") ? "muss" : "sollte"}">${warn.length} nachbestellen</span>` : "";
    const merken = wahl !== undefined && wahl !== standard ? `<button class="link p-merken" data-aktion="block-standard" data-block="${art}" data-wert="${wahl ? 1 : 0}" title="„${esc(titel)}“ beim Öffnen immer ${wahl ? "aufgeklappt" : "zugeklappt"} zeigen"><ha-icon icon="mdi:pin-outline"></ha-icon>Als Standard</button>` : "";
    return `<details class="p-block p-zu" data-anker="${art}:${esc(person)}"${offen ? " open" : ""}><summary class="p-kopf" data-aktion="block" data-block="${art}" data-person="${esc(person)}"><ha-icon icon="${icon}"></ha-icon><span>${esc(titel)} (${liste.length})</span>${this._cz(liste.map((a) => `art:${a.id}`))}${chip}<span class="p-rechts">${merken}<ha-icon class="p-pfeil" icon="mdi:chevron-down"></ha-icon></span></summary>${inhalt}</details>`;
  }

  _blockOffenStandard(art) {
    const s = this._blockStandard[art];
    return typeof s === "boolean" ? s : BLOECKE[art][2];
  }

  async _blockStandardLaden() {
    try {
      const r = await this._hass.callWS({ type: "frontend/get_user_data", key: BLOCK_SPEICHER });
      if (r?.value && typeof r.value === "object") { this._blockStandard = r.value; this._renderSchonend(); }
    } catch (_err) { /* dann gelten die Vorgaben aus BLOECKE */ }
  }

  _bestandHilfe() {
    return this._hilfe("bestand", "So funktioniert's", [
      this._cgmArtikel() ? "<b>Reiter „CGM“ entfernt (neu in 1.28):</b> Alles daraus steht jetzt an seinem Platz – die <b>Sensoren</b> am CGM-Artikel hier im Bestand, die <b>Lieferungen</b> unter Verlauf › Bestand zwischen den Buchungen, die <b>Reklamationen</b> im eigenen Reiter, <b>Postfach und CGM-Einstellungen</b> hinter dem Zahnrad über der Karte, die <b>Kästen</b> (laufender Sensor, Bestand, Lieferung, Folgerezept, Transmitter) im Tab „Diabetes-Daten“. Die ganze alte Karte gibt es weiter als eigene Seite „Dexcom“ in der Seitenleiste, falls du sie dort eingeschaltet hast." : "",
      this._cgmArtikel() ? `Früher war das die eigene Integration „peBs Dexcom Sensorbestand“. Seit peBs Medikamente 1.1.0 gehört sie hierher – mit denselben Daten (Ordner /config/dexcom), denselben Sensoren (sensor.dexcom_bestand, sensor.dexcom_sensor_ende, sensor.dexcom_lieferung), derselben Karte für eigene Dashboards (custom:dexcom-karte) und der Seite „Dexcom“ in der Seitenleiste.` : "",
      this._cgmArtikel() ? `<b>Etikett im peBs Assistenten hochladen</b> (neu in 1.16): Ein Foto vom Etikett trägt sich von selbst beim Sensor ein, der bis zu 24 Stunden vor oder nach dem Foto gesetzt wurde – LOT, Haltbarkeit, REF, GTIN und Sensor-Code. Ist der Sensor noch nicht gesetzt, wartet das Foto auf ihn. Nur leere Felder werden gefüllt, der Bestand ändert sich nicht (er zählt Lieferungen minus gesetzte Sensoren). Passt kein Sensor, fragt der Assistent unter „Zu entscheiden“, zu welchem es gehört. Zurücknehmen: dort am Dokument unter „Verarbeitet und weitergeleitet an“ „Nicht dieser Sensor“.` : "",
      this._cgmArtikel() ? `Die Mails von Dexcom und DHL gibt der peBs Assistent hierher weiter (Dienst pebs_medikamente.dexcom_mails_uebernehmen).` : "",
      this._cgmArtikel() ? "<b>Zahl am Reiter „Reklamationen“ (neu in 1.27):</b> Die Zahl nennt die offenen Reklamationen (offen, Ersatz zugesagt, bestellt oder unterwegs). Seit 1.27.1 ist sie orange und zählt im Menü bei „Gesundheit“ mit – abschalten lässt sich das hinter dem Zahnrad unter „Im Menü mitzählen“." : "",
      this._cgmArtikel() ? "<b>Sensoren am CGM-Artikel (neu in 1.26):</b> Klappst du den CGM-Artikel auf (der, dessen Bestand aus den Lieferungen kommt), stehen darunter die <b>Sensoren</b> – die neuesten fünf, mit „Alle … zeigen“ alle. Jede Zeile zeigt, wann der Sensor gesetzt wurde, Modell und LOT, ob er läuft, wie lange er gehalten hat und ob er reklamiert ist. <b>Antippen</b> öffnet das gewohnte Sensor-Formular (gesetzt, endet, LOT, REF, verwendbar bis, hergestellt, GTIN, Transmitter, „Reklamiert“, Verlauf). <b>Sensor von Hand</b> trägt einen Sensor ein, den die Karte nicht selbst erkannt hat; <b>Lieferungen</b> klappt gleich dort auf, <b>Reklamationen</b> wechselt in den Reiter. " : "",
      "<b>Suchen und Sortieren (neu in 1.23):</b> Über der Liste steht ein <b>Suchfeld</b> – es findet nach Name, Kategorie, Zweck und PZN/EAN; beim Suchen klappen die Gruppen mit Treffern von selbst auf. Daneben wählst du die <b>Reihenfolge</b> innerhalb der Gruppen (Medikamente, Hilfsmittel &amp; Zubehör, Pausiert – die Gruppen selbst bleiben): <b>Reicht bis</b> ist die Vorgabe – oben steht, was als Nächstes ausgeht (Leeres ganz oben), also das, was du als Nächstes bestellen müsstest; Artikel ohne Reichweite (Verbrauch unbekannt, nicht bestandsgeführt) stehen unten. <b>Name A bis Z</b>, <b>Neu angelegt zuerst</b> (der zuletzt neu erfasste Artikel oben) und <b>Zuletzt Bestand hinzugefügt</b> (letzter Zugang, eingelöstes Rezept oder gescannte Packung oben; Artikel ohne Zugang unten). Die Wahl gilt, solange die Seite offen ist – beim nächsten Öffnen steht wieder „Reicht bis“.",
      "<b>Insulin mit dem Reservoir abbuchen (neu in 1.36):</b> Unter „Bearbeiten“ gibt es beim Verbrauch <b>Mit jedem Wechsel eines anderen Artikels</b>. Beispiel: Aus einer Flasche mit 10 ml lassen sich drei Reservoire zu 3 ml füllen, der letzte Milliliter wird weggeworfen. Jeder Reservoirwechsel bucht dann 3 ml ab, jeder dritte 4 ml – ohne festen Rhythmus, genau dann, wenn wirklich gewechselt wurde. Wo die angebrochene Flasche steht, liest die Karte aus dem Bestand ab (97 ml = eine Flasche mit 7 ml); stimmt es nicht mehr, genügt „Gezählt“. „Reicht bis“ rechnet mit dem Abstand deiner letzten Wechsel. Löschst du den Wechsel im Verlauf (Zeile antippen), kommt auch das Insulin zurück. Kommt die Meldung des Wechsels erst, nachdem du den Bestand gezählt hast, wird nichts doppelt abgezogen.",
      "<b>Packungen und Flaschen statt Milliliter (neu in 1.22):</b> Besteht eine Packung aus mehreren Teilen – zum Beispiel 5 Flaschen zu je 10 ml –, trägst du das einmal unter „Bearbeiten“ bei <b>Packung besteht aus</b> ein: Anzahl, Name (Flaschen, Ampullen, Pens, Patronen …) und Inhalt je Teil. Die Packungsgröße rechnet die Karte daraus selbst aus (5 × 10 ml = 50 ml). Danach fragen <b>+ Zugang</b> und <b>Gezählt</b> nach <b>Packungen</b> und <b>Flaschen</b> statt nach Millilitern: 3 Packungen sind 15 Flaschen und damit 150 ml. Du kannst beides mischen (2 Packungen + 3 Flaschen) und für eine angebrochene Flasche den Rest in ml dazuschreiben; unter den Feldern steht sofort, was daraus wird. Der Bestand selbst bleibt in ml, und abgebucht wird weiter in ml – unter der Zahl steht zusätzlich, wie viele Flaschen das sind. Anzahl je Packung und Inhalt je Flasche lassen sich unter „Bearbeiten“ jederzeit ändern; der Bestand in ml bleibt dabei unverändert, nur die Umrechnung ist neu. Felder leeren = wieder ohne Unterteilung.",
      "<b>Nicht bestandsgeführt (neu in 1.20):</b> Für Artikel, die du in der Liste haben willst, ohne ihren Bestand zu zählen. Artikel aufklappen und <b>Nicht bestandsgeführt</b> antippen – oder unter „Bearbeiten“ den Haken „Nicht bestandsgeführt“ setzen (geht auch gleich beim Anlegen). Dann zeigt der Artikel keine Zahl mehr, es gibt kein „Zugang“, „Gezählt“ und „Verbraucht“, nichts wird abgebucht, und er taucht nie unter „Nachbestellen“ auf – auch nicht als Meldung aufs Handy und nicht in der orangen Zahl. Einnahmeplan, Erinnerungen, „Genommen“ und „Gewechselt“ laufen ganz normal weiter; „Eingenommen“ hält eine Einnahme als Vermerk fest. Eingelöste Rezepte und Packungsfotos werden für so einen Artikel nicht gebucht. <b>Bestand wieder führen</b> (oder Haken raus) stellt alles zurück: Der Bestand von vorher ist noch da, für die Zeit dazwischen wird nichts nachgebucht – am besten einmal „Gezählt“ antippen und die echte Zahl eintragen.",
      "<b>Volle Breite (neu in 1.19):</b> Die Karte nutzt immer die ganze Breite des Fensters – am Handy, am Tablet und am Rechner. Sie ist nicht mehr auf eine feste Breite begrenzt und steht nicht mehr schmal in der Mitte.",
      "<b>Packungseinheit umbenennen, Einzahl und Mehrzahl (neu in 1.33):</b> Unter „Bearbeiten“ steht neben „Packung besteht aus“ der Knopf <b>„…“ umbenennen</b>: neuen Namen eintragen, „Für alle Artikel ändern“ – alle Artikel, die diesen Namen tragen, bekommen sofort den neuen; Inhalt, Packungsgröße und Bestand bleiben. Eine neue Einheit legst du wie bisher über „Suchen oder neu …“ in der Liste an. <b>Einzahl und Mehrzahl in einem Namen:</b> Schreib die Endung der Mehrzahl in Klammern – „Kartusche(n)“ ergibt „1 Kartusche“ und „3 Kartuschen“, „Set(s)“ ergibt „1 Set“ und „2 Sets“. Das gilt genauso im Feld „Einheit“. Ändert sich in der Mehrzahl mehr als die Endung (Hub/Hübe), schreib die Mehrzahl hin – dann bleibt der Name immer gleich.",
      "<b>Auswahl als helles Feld mit Liste (neu in 1.32):</b> Kategorie, „Packung besteht aus“ (Ampullen, Beutel, Blister …) und Grund – auch der Grund bei Dexcom-Sensoren – sind ein helles Feld mit dem jetzigen Wert und einem Pfeil – wie „Gerätekategorie“ in der Geräteverwaltung. Antippen klappt direkt darunter die Liste auf, der jetzige Wert ist blau hinterlegt; bei langen Listen grenzt oben ein Suchfeld ein (die Tastatur geht erst auf, wenn du hineintippst). Eine Zeile antippen übernimmt den Wert, noch einmal aufs Feld tippen klappt ohne Änderung zu. Wo Neues erlaubt ist, steht im Suchfeld „Suchen oder neu …“: Text eintippen, dann unten „… neu anlegen“ antippen. Das geht beim Grund und bei „Packung besteht aus“: Ein eigener Name (z. B. „Kartuschen“) steht danach bei allen Artikeln in der Liste, solange ihn mindestens ein Artikel benutzt; zum Ändern beim Artikel einen anderen wählen oder neu eintippen. Die Kategorien sind fest.",
      "<b>Auswahllisten von A bis Z (neu in 1.18):</b> Auswahllisten mit Namen – zum Beispiel Personen, Kategorien, Konten oder Gruppen – sind alphabetisch sortiert, ebenso die Vorschläge, die beim Tippen in einem Feld erscheinen. Umlaute stehen bei ihrem Grundbuchstaben (Ä bei A), Groß- und Kleinschreibung spielt keine Rolle. Einträge wie „alle“, „automatisch“ oder „bitte wählen“ bleiben oben, ein Eintrag zum Neuanlegen bleibt unten. Listen mit eigener Reihenfolge – Zeiträume, Jahre, Sortierung, Zustand, Einheiten – bleiben, wie sie sind.",
      "<b>Im peBs Assistenten korrigieren</b> (neu in 1.12): Dort steht unter jedem Dokument „Verarbeitet und weitergeleitet an“. „Keine Packung“ verwirft ein Packungsfoto und nimmt eine daraus gebuchte Menge zurück (7 Tage lang). Rückgängig geht an derselben Stelle.",
      `<b>Grund der Einnahme (neu in 1.9):</b> Für Medikamente, die du nur eine Zeit lang nimmst (Antibiotikum, Schmerzmittel), trägst du unter „Bearbeiten“ den Grund ein. Bisherige Gründe stehen zur Auswahl, „Neuer Grund …“ legt einen neuen an. Er gilt für alle Einnahmen ab dem Datum „Ab“ (ohne „Ab“: ab heute); frühere behalten ihren alten Grund. Nimmst du es später wieder: neues „Ab / bis“ und neuen Grund eintragen.`,
      `<b>Eingenommen (neu in 1.9):</b> Für Medikamente nach Bedarf – Menge, Zeitpunkt und Grund. Das bucht ab und steht unter <b>Verlauf › Einnahmen</b>.`,
      `<b>Gruppen (neu in 1.7):</b> Je Person stehen <b>Medikamente</b> (mit Insulin), <b>Hilfsmittel &amp; Zubehör</b> (Sensoren, Infusionssets, Lanzetten …) und <b>Pausiert</b> getrennt. Antippen klappt eine Gruppe auf oder zu. Weicht das von deinem Standard ab, steht rechts <b>Als Standard</b>: Damit öffnet sich die Gruppe künftig immer so – je Benutzer, auf allen Geräten. Im Reiter „Einnahmeplan“ geht das genauso. Ist in einer zugeklappten Gruppe etwas nachzubestellen, steht es neben dem Namen.`,
      `<b>Je Person ein eigener Bestand.</b> Nimmt jemand anderes dasselbe Mittel, ist das ein eigener Artikel („Für andere Person“) – die Bestände werden nie zusammengezählt. Oben nach Person filtern.`,
      `<b>Verbrauch</b> je Artikel: <i>Einnahmeplan</i> (Uhrzeiten, Menge, Wochentage, optional von–bis), <i>fest pro Tag</i> (z. B. 6 Teststreifen – abgebucht zu Beginn jedes Tages), <i>Wechsel alle paar Tage</i> (Sensor, Infusionsset), <i>aus einem Sensor</i> (z. B. Insulin: Tagesmenge oder Durchschnitt pro Tag aus Home Assistant, plus Zuschlag für Füllen und Verwurf – abgebucht nach Tagesende) oder <i>nach Bedarf</i> (nur von Hand; die Reichweite schätzt die Karte aus dem Verlauf).`,
      `Daraus: <b>reicht bis</b> und <b>nachbestellen ab</b> (Vorlauf in den Einstellungen, je Artikel änderbar). <span class="orange">nachbestellen</span>, <span class="rot">knapp</span> (wenige Tage) und <span class="rot">leer</span> melden sich auch per Push – „Ist bestellt“ stoppt die Erinnerung bis zum nächsten Zugang.`,
      `<b>Auf- und Zuklappen (neu in 1.40):</b> Jede aufklappbare Zeile zeigt rechts einen Doppelpfeil, reagiert auf ganzer Breite und hat am Ende die Zeile „Zuklappen“. „Zugang“ unter Nachbestellen, „Alle im Verlauf“, „Lieferungen“ und „… nachbestellen“ oben öffnen sich gleich dort, wo du tippst – ohne Sprung in einen anderen Reiter.`,
      `Aufklappen: <b>+ Zugang</b> (Packungen × Packungsgröße oder Menge, mit Verfall), <b>Gezählt</b> (genaue Zahl eintragen – die Differenz wird gebucht), <b>Verbraucht</b> (seit 1.41 mit Tag und Uhrzeit, auf Wunsch zusammen mit einem Wechsel), <b>Gewechselt</b>. Falsch eingetragen? Die Zeile unter „Letzte Buchungen“ antippen: ändern oder löschen, ohne Frist.`,
      `<b>Bestand aus Sensor</b>: Ein Artikel kann seinen Bestand aus einer anderen Integration lesen – etwa die CGM-Sensoren aus den Lieferungen (sensor.dexcom_bestand, Ende des aktuellen Sensors aus sensor.dexcom_sensor_ende). Dann zeigt die Karte ihn nur an; gebucht wird dort.`,
      `<b>Packung scannen</b> (oben): Foto vom quadratischen Code auf der Packung. Gelesen werden PZN, Verfall, Charge und Seriennummer – dieselbe Packung lässt sich nur einmal buchen. Passt die PZN zu einem Artikel, reicht „Buchen“.`,
      this._d?.assistent && `<b>Neuer Artikel nur mit EAN (neu in 1.8):</b> Vitamine und andere Nahrungsergänzung haben meist keine PZN. Trag dann die Ziffern unter dem Strichcode als <b>EAN</b> ein – Leerzeichen stören nicht –, der Rest geht wie bei der PZN. Passt die Prüfziffer nicht, wird trotzdem gespeichert: Claude sucht dann auch nach einer verlesenen Ziffer (0/8, 1/7) und berichtigt die EAN, wenn das Produkt eindeutig ist. Du kannst inzwischen schon „Bearbeiten“ öffnen, z. B. für den Einnahmeplan: Gespeichert wird nur, was du dort änderst. Die Nummer mit „X00…“ von Amazon ist keine EAN. „Packung scannen“ liest auch den EAN-Strichcode, wenn der Browser das kann.`,
      this._d?.assistent && `<b>Neuer Artikel nur mit PZN (neu in 1.4):</b> „+ Artikel“, die 8 Ziffern der PZN eintragen, Person wählen, „Speichern“ – mehr nicht. Claude sucht im Internet Bezeichnung, Packungsgröße, Wirkstoff, Stärke und Anwendungsgebiet und trägt sie ein (meist nach ein bis drei Minuten, sonst mit dem nächsten geplanten Lauf). Als Bestand zählt eine volle Packung, wenn du nichts einträgst. Danach steht „bitte prüfen“ am Artikel: mit der Packung vergleichen, „Stimmt so“ – und den Einnahmeplan unter „Bearbeiten“ ergänzen, den kann Claude nicht wissen.`,
      this._d?.assistent && `<b>Packung fotografieren und hochladen (neu in 1.4):</b> Lädst du im peBs Assistenten Fotos von Packungen oder Etiketten hoch, liest Claude Name, Inhalt, Haltbarkeit, Charge und PZN. Danach steht die Packung dort unter „Zu tun“ › „Zu entscheiden“: zum passenden Artikel buchen oder als neuen Artikel anlegen, mit Person und Menge zum Prüfen. Mehrere Fotos derselben Packung (innerhalb einer Stunde) werden ein Vorschlag. Gebucht wird erst, wenn du bestätigst. Oben springt „Packungsfotos bestätigen“ dorthin; zurücknehmen: die Zeile im Verlauf antippen, dann „Löschen“.`,
      this._d?.assistent && `<b>Claude nachschlagen</b> (aufgeklappt): Claude sucht über den peBs Assistenten Packungsgröße, Wirkstoff, Stärke und Anwendungsgebiet – die Antwort steht unter dem Artikel, „Angaben übernehmen“ trägt sie ein.`,
    ]);
  }

  _artikelHtml(a) {
    const auf = this._auf === a.id;
    const name = `${esc(a.name)}${a.pausiert ? ' <span class="chip">pausiert</span>' : ""}`;
    const bestand = a.bestand === null || a.bestand === undefined ? "–" : zahlText(a.bestand);
    return `<div class="artikel${auf ? " auf" : ""} st-${a.stand}" data-anker="art:${a.id}">
      <div class="a-zeile" data-aktion="auf" data-id="${a.id}"${PebsKlappen.kopf(auf)}>
        <ha-icon class="a-icon" icon="${a.icon}"></ha-icon>
        <div class="a-text"><div class="a-name">${name}${this._cz(`art:${a.id}`)}</div><div class="dezent">${esc(a.kategorie)} · ${esc(a.verbrauch_text)}</div><div class="chips">${this._chips(a)}</div></div>
        ${a.ohne_bestand ? `<div class="a-bestand a-ohne" title="Nicht bestandsgeführt – der Bestand wird nicht gezählt"><ha-icon icon="mdi:numeric-off"></ha-icon><small>ohne Bestand</small></div>` : `<div class="a-bestand"><b class="${a.stand === "leer" ? "rot" : ""}">${bestand}</b><small>${esc(a.einheit || "")}</small>${a.bestand_teile?.text && a.bestand > 0 ? `<small class="a-teile" title="So viel ist das in ${esc(teilWort(a))}">= ${esc(a.bestand_teile.text)}</small>` : ""}</div>`}
      </div>
      ${auf ? `${this._detailsHtml(a)}${PebsKlappen.fuss(`data-aktion="auf" data-id="${a.id}"`)}` : ""}
    </div>`;
  }

  _infoZeilen(a) {
    const z = [];
    const v = a.verbrauch || {};
    z.push(["Verbrauch", a.verbrauch_text + (a.ab || a.bis ? ` (${a.ab ? `ab ${datumText(a.ab)}` : ""}${a.ab && a.bis ? " " : ""}${a.bis ? `bis ${datumText(a.bis)}` : ""})` : "")]);
    if (a.pro_tag_text) z.push(["Pro Tag", `${a.pro_tag_text}${{ verlauf: " (aus dem Verlauf geschätzt)", sensor: " (aus dem Sensor)" }[a.quelle] || ""}`]);
    if (v.art === "sensor" && a.sensor_heute) z.push(["Heute bisher", mengeText(a.sensor_heute, a.einheit)]);
    if (a.reicht_bis) z.push(["Reicht bis", `${datumText(a.reicht_bis)}${a.nachbestellen_ab ? ` · nachbestellen ab ${datumText(a.nachbestellen_ab)}` : ""}`]);
    if (a.naechster_wechsel) z.push(["Nächster Wechsel", zeitText(a.naechster_wechsel)]);
    if (a.wechsel_uebrig !== undefined && !a.ohne_bestand) z.push(["Reicht noch für", `${a.wechsel_uebrig} Wechsel`]);
    if (v.art === "intervall" && a.letzter_wechsel) z.push(["Letzter Wechsel", zeitText(a.letzter_wechsel)]);
    if (a.teil && !a.ohne_bestand && a.bestand > 0 && a.bestand_teile?.text) z.push(["Vorrat", `${mengeText(a.bestand, a.einheit)} = ${a.bestand_teile.text}${a.bestand_teile.text_packungen ? ` (${a.bestand_teile.text_packungen})` : ""}`]);
    if (a.packung) z.push(["Packung", mengeText(a.packung, a.einheit) + (a.teil && a.teile_je_packung ? ` = ${teilText(a, a.teile_je_packung)} zu je ${mengeText(a.teil, a.einheit)}` : "")]);
    else if (a.teil) z.push(["Packung", `${teilWort(a)} zu je ${mengeText(a.teil, a.einheit)} – Packungsgröße fehlt`]);
    if (a.ohne_bestand) z.push(["Bestand", "nicht bestandsgeführt – wird nicht gezählt, nicht abgebucht und nicht zum Nachbestellen gemeldet"]);
    else if (a.mindestbestand !== null && a.mindestbestand !== undefined) z.push(["Mindestbestand", mengeText(a.mindestbestand, a.einheit)]);
    if ((a.pzn || []).length) z.push(["PZN", a.pzn.join(", ")]);
    if ((a.ean || []).length) z.push(["EAN", a.ean.join(", ")]);
    if (a.verfall) z.push(["Verfall", datumText(a.verfall)]);
    if (a.wirkstoff || a.staerke) z.push(["Wirkstoff", [a.wirkstoff, a.staerke].filter(Boolean).join(" ")]);
    if (a.grund) z.push(["Grund der Einnahme", a.grund]);
    if (a.zweck) z.push(["Anwendungsgebiet", a.zweck]);
    if (a.bestand_entity && !a.ohne_bestand) z.push(["Bestand aus", a.bestand_entity]);
    if (a.notiz) z.push(["Notiz", a.notiz]);
    if (a.abstand_h) z.push(["Mindestabstand", `${zahlText(a.abstand_h)} Stunden nach der vorigen Einnahme`]);
    if (a.schlaf_h) z.push(["Vor dem Schlafen", `spätestens ${zahlText(a.schlaf_h)} Stunden vor ${this._d.einstellungen.schlafenszeit || "23:00"} Uhr`]);
    if (!a.erinnern) z.push(["Erinnern", "aus"]);
    return z;
  }

  _artikelText(a) {
    return [a.ohne_bestand ? "" : `Bestand: ${a.bestand_text}`, a.text, ...this._infoZeilen(a).map(([k, w]) => `${k}: ${w}`)].filter(Boolean).join("\n");
  }

  _detailsHtml(a) {
    const v = a.verbrauch || {};
    const k = [];
    const knopf = (aktion, icon, text, mehr = "", klasse = "flach") => `<button class="knopf klein ${klasse}" data-aktion="${aktion}" data-id="${a.id}"${mehr}><ha-icon icon="${icon}"></ha-icon>${text}</button>`;
    if (a.ohne_bestand) { // ab 1.20: kein Plus, kein Minus, kein Zählen – nur Einnahme und Wechsel als Vermerk
      if (a.art === "medikament") k.push(knopf("form", "mdi:check", "Eingenommen", ' data-wert="verbraucht"', ""));
      if (v.art === "intervall") k.push(knopf("wechsel", "mdi:swap-horizontal", "Gewechselt"), knopf("wzeit-form", "mdi:clock-edit-outline", "Gewechselt um …", ` data-k="a:${a.id}" title="Tag und Uhrzeit eines Wechsels selbst eintragen, auch einen zusätzlichen"`));
    } else if (!a.bestand_entity) {
      k.push(knopf("form", "mdi:plus", "Zugang", ' data-wert="zugang"', ""));
      k.push(knopf("form", "mdi:counter", "Gezählt", ' data-wert="bestand"'));
      k.push(knopf("form", "mdi:minus", a.art === "medikament" ? "Eingenommen" : "Verbraucht", ' data-wert="verbraucht"'));
      if (v.art === "intervall") k.push(knopf("wechsel", "mdi:swap-horizontal", "Gewechselt"), knopf("wzeit-form", "mdi:clock-edit-outline", "Gewechselt um …", ` data-k="a:${a.id}" title="Tag und Uhrzeit eines Wechsels selbst eintragen, auch einen zusätzlichen"`));
    }
    k.push(a.ohne_bestand
      ? knopf("ohne-bestand", "mdi:counter", "Bestand wieder führen", ' data-wert="0" title="Wieder bestandsgeführt: Zugang, Gezählt, Abbuchen und Nachbestellen wie vorher"')
      : knopf("ohne-bestand", "mdi:numeric-off", "Nicht bestandsgeführt", ' data-wert="1" title="Artikel bleibt in der Liste, aber ohne Bestand: nichts zählen, nichts abbuchen, nichts melden"'));
    if (!a.ohne_bestand) k.push(a.bestellt ? knopf("bestellt", "mdi:truck-remove-outline", "Nicht mehr bestellt", ' data-wert="0"') : knopf("bestellt", "mdi:truck-delivery-outline", "Ist bestellt", ' data-wert="1"'));
    k.push(knopf("bearbeiten", "mdi:pencil", "Bearbeiten"));
    if ((this._d.personen || []).length) k.push(knopf("form", "mdi:account-multiple-plus-outline", "Für andere Person", ' data-wert="kopieren"'));
    k.push(a.pausiert ? knopf("pause", "mdi:play", "Fortsetzen", ' data-wert="fortsetzen"') : knopf("pause", "mdi:pause", "Pausieren", ' data-wert="pausieren"'));
    if (this._d.assistent) k.push(knopf("nachschlagen", "mdi:robot-outline", "Claude nachschlagen", ' title="Packungsgröße, Wirkstoff, Stärke und Anwendungsgebiet nachschlagen lassen"'));
    k.push(knopf("form", "mdi:delete-outline", "Entfernen", ' data-wert="entfernen"', "flach leise"));
    const infos = this._infoZeilen(a).map(([n, w]) => `<div class="i-name">${esc(n)}</div><div class="i-wert">${esc(w)}</div>`).join("");
    const buchungen = (this._d.buchungen || []).filter((b) => b.artikel === a.id).slice(0, 6);
    const bliste = buchungen.length ? `<div class="unterkopf">Letzte Buchungen</div><div class="buchungen">${buchungen.map((b) => this._buchungHtml(b, false, "d")).join("")}</div>
      <button class="link" data-aktion="verlauf-artikel" data-id="${a.id}">Alle im Verlauf</button>` : "";
    const wg = PebsWeitergeben.knoepfe(this, { id: `art:${a.id}`, titel: `${a.name}${a.person_name ? ` (${a.person_name})` : ""}`, text: this._artikelText(a), quelle: HERKUNFT, tags: ["Medikamente"] });
    return `<div class="details">
      ${this._nachschlagenHtml(a)}
      <div class="infos">${infos}</div>
      <div class="knoepfe">${k.join("")}</div>
      ${this._wFormHtml(`a:${a.id}`)}
      ${this._formAuf?.id === a.id ? this._kleinFormHtml(a) : ""}
      ${this._claudeHtml(a)}
      ${this._cgmSensorenHtml(a)}
      ${bliste}
      ${wg}
    </div>`;
  }

  /* Nur mit PZN angelegt (ab 1.4): Stand des Nachschlagens und was noch fehlt. */
  _nachschlagenHtml(a) {
    const n = a.nachschlagen;
    if (!n) return "";
    const nochmal = `<button class="knopf klein flach" data-aktion="pzn-nochmal" data-id="${a.id}"><ha-icon icon="mdi:refresh"></ha-icon>Noch einmal nachschlagen</button>`;
    if (n.status === "laeuft") {
      const lange = Date.now() - new Date(n.seit).getTime() > 15 * 60000;
      return `<div class="vorschlag"><ha-icon icon="mdi:robot-outline"></ha-icon><div>Claude schlägt die ${(a.pzn || []).length ? "PZN" : "EAN"} nach (seit ${esc(zeitText(n.seit))}). Bezeichnung, Packungsgröße und Wirkstoff tragen sich selbst ein.${lange ? ` Das dauert länger als sonst.<div>${nochmal}</div>` : ""}</div></div>`;
    }
    const plan = n.status === "fertig" && a.verbrauch?.art === "bedarf" ? " Nimmst du es regelmäßig, trag unter „Bearbeiten“ noch den Einnahmeplan ein." : "";
    return `<div class="vorschlag"><ha-icon icon="mdi:robot-outline"></ha-icon><div>${esc(n.text)}${plan}
      <div class="knoepfe"><button class="knopf klein" data-aktion="bearbeiten" data-id="${a.id}"><ha-icon icon="mdi:pencil"></ha-icon>Bearbeiten</button>${n.status === "fertig" ? `<button class="knopf klein flach" data-aktion="pzn-ok" data-id="${a.id}"><ha-icon icon="mdi:check"></ha-icon>Stimmt so</button>` : nochmal}</div></div></div>`;
  }

  _claudeAntwort(a) {
    const k = PebsWeitergeben.schluessel({ quelle: HERKUNFT, id: `art:${a.id}` });
    const f = (PebsWeitergeben.fragenCache.get(HERKUNFT)?.liste || []).find((x) => x.schluessel === k);
    const mit = (f?.auftraege || []).filter((x) => x.antwort);
    return mit.length ? mit[mit.length - 1].antwort : "";
  }

  _claudeHtml(a) {
    const antwort = this._claudeAntwort(a);
    if (!antwort || !/:\s*\S/.test(antwort)) return "";
    return `<div class="vorschlag"><ha-icon icon="mdi:robot-outline"></ha-icon><div>Claude hat geantwortet (unten). Packungsgröße, Wirkstoff, Stärke und Anwendungsgebiet daraus eintragen?
      <div><button class="knopf klein" data-aktion="antwort" data-id="${a.id}"><ha-icon icon="mdi:import"></ha-icon>Angaben übernehmen</button></div></div></div>`;
  }

  /* Zeile unter den Feldern „Packungen / Flaschen / einzeln“: was daraus in der Einheit des Artikels wird. */
  _summeWerte(a, pre) {
    const vor = pre === "b" ? teilAufteilung(a, a.bestand) : null;
    const w = (k, standard) => this._form[`${pre}_${k}`] ?? standard;
    return [w("pack", vor ? String(vor.packungen) : ""), w("teile", vor ? String(vor.teile) : ""), w("menge", vor && vor.rest ? String(vor.rest) : "")];
  }

  _summeText(a, pre) {
    const [pack, teile, menge] = this._summeWerte(a, pre);
    const summe = teilSumme(a, a.packung ? pack : "", teile, menge);
    if (summe === null) return pre === "z" ? "Trag ein, was dazugekommen ist – gerechnet wird in " + (a.einheit || "der Einheit") + "." : "Bitte nur Zahlen eintragen.";
    const [n, rest] = teilen(summe, a.teil);
    const inTeilen = `${teilText(a, n)}${rest ? ` + ${mengeText(rest, a.einheit)}` : ""}`;
    if (pre === "z") return `Zugang: ${mengeText(summe, a.einheit)} = ${inTeilen} · neuer Bestand ${mengeText(rund3((Number(a.bestand) || 0) + summe), a.einheit)}`;
    return `Bestand danach: ${mengeText(summe, a.einheit)} = ${inTeilen}`;
  }

  _kleinFormHtml(a) {
    const art = this._formAuf.art;
    const f = (k, standard = "") => esc(this._form[k] ?? standard);
    const abbrechen = `<button class="knopf klein flach" data-aktion="form-zu">Abbrechen</button>`;
    if (a.teil && (art === "zugang" || art === "bestand")) { // ab 1.22: in Packungen und Teilstücken eintragen
      const zu = art === "zugang";
      const pre = zu ? "z" : "b";
      const vor = zu ? { packungen: 0, teile: 0, rest: 0 } : teilAufteilung(a, a.bestand);
      const std = (x) => (zu ? "" : zahlText(x) || "0");
      const packFeld = a.packung ? `<label>Packungen<input class="feld kurz" type="text" inputmode="decimal" data-feld="${pre}_pack" data-summe="${a.id}" value="${f(`${pre}_pack`, std(vor.packungen))}" placeholder="0"></label><span class="dezent">zu je ${esc(a.teile_je_packung ? teilText(a, a.teile_je_packung) : mengeText(a.packung, a.einheit))}</span><span class="dezent">+</span>` : "";
      return `<div class="kform" data-anker="form:${a.id}"><div class="unterkopf">${zu ? "Zugang buchen" : "Gezählt – wie viel ist da?"}</div><div class="formzeile">${packFeld}
        <label>${esc(teilWort(a))}<input class="feld kurz" type="text" inputmode="decimal" data-feld="${pre}_teile" data-summe="${a.id}" value="${f(`${pre}_teile`, std(vor.teile))}" placeholder="0"></label><span class="dezent">zu je ${esc(mengeText(a.teil, a.einheit))}</span><span class="dezent">+</span>
        <label>${zu ? "einzeln" : "angebrochen"}<input class="feld kurz" type="text" inputmode="decimal" data-feld="${pre}_menge" data-summe="${a.id}" value="${f(`${pre}_menge`, zu ? "" : vor.rest ? zahlText(vor.rest) : "")}" placeholder="0"></label><span class="dezent">${esc(a.einheit || "")}</span>
        ${zu ? `<label>Verfall<input class="feld" type="date" data-feld="z_verfall" value="${f("z_verfall")}"></label>` : ""}</div>
        <div class="summe" data-summe-aus="${a.id}">${esc(this._summeText(a, pre))}</div>
        <div class="knoepfe"><button class="knopf klein" data-aktion="${zu ? "zugang" : "gezaehlt"}" data-id="${a.id}"><ha-icon icon="${zu ? "mdi:plus" : "mdi:check"}"></ha-icon>${zu ? "Buchen" : "Übernehmen"}</button>${abbrechen}</div></div>`;
    }
    if (art === "zugang") {
      const pack = a.packung ? `<label>Packungen<input class="feld kurz" type="text" inputmode="decimal" data-feld="z_pack" value="${f("z_pack", "1")}"></label><span class="dezent">à ${esc(mengeText(a.packung, a.einheit))}</span><span class="dezent">oder</span>` : "";
      return `<div class="kform" data-anker="form:${a.id}"><div class="unterkopf">Zugang buchen</div><div class="formzeile">${pack}
        <label>Menge<input class="feld kurz" type="text" inputmode="decimal" data-feld="z_menge" value="${f("z_menge")}" placeholder="${esc(a.einheit || "")}"></label>
        <label>Verfall<input class="feld" type="date" data-feld="z_verfall" value="${f("z_verfall")}"></label></div>
        <div class="knoepfe"><button class="knopf klein" data-aktion="zugang" data-id="${a.id}"><ha-icon icon="mdi:plus"></ha-icon>Buchen</button>${abbrechen}</div></div>`;
    }
    if (art === "bestand") {
      return `<div class="kform" data-anker="form:${a.id}"><div class="unterkopf">Gezählt – wie viel ist da?</div><div class="formzeile">
        <label>Bestand<input class="feld kurz" type="text" inputmode="decimal" data-feld="b_menge" value="${f("b_menge", zahlText(a.bestand))}"></label><span class="dezent">${esc(a.einheit || "")}</span></div>
        <div class="knoepfe"><button class="knopf klein" data-aktion="gezaehlt" data-id="${a.id}"><ha-icon icon="mdi:check"></ha-icon>Übernehmen</button>${abbrechen}</div></div>`;
    }
    if (art === "verbraucht" && a.art === "medikament") {
      return `<div class="kform" data-anker="form:${a.id}"><div class="unterkopf">Eingenommen${a.verbrauch?.art === "plan" ? " – zusätzlich zum Einnahmeplan" : ""}${a.ohne_bestand ? " (nur als Vermerk, nichts wird abgebucht)" : ""}</div><div class="formzeile">
        <label>Menge<input class="feld kurz" type="text" inputmode="decimal" data-feld="v_menge" value="${f("v_menge", "1")}"></label><span class="dezent">${esc(a.einheit || "")}</span>
        <label>Wann<input class="feld wann" type="datetime-local" data-feld="v_um" value="${f("v_um", lokalZeit())}"></label></div>
        <div class="formzeile grund"><span class="dezent">Grund</span>${this._grundWahl("v_grund", this._form.v_grund ?? a.grund ?? "", !!this._form.v_grund_neu)}</div>
        <div class="knoepfe"><button class="knopf klein" data-aktion="eingenommen" data-id="${a.id}"><ha-icon icon="mdi:check"></ha-icon>Speichern</button>${abbrechen}</div></div>`;
    }
    if (art === "verbraucht") {
      return `<div class="kform" data-anker="form:${a.id}"><div class="unterkopf">Verbraucht</div><div class="formzeile">
        <label>Menge<input class="feld kurz" type="text" inputmode="decimal" data-feld="v_menge" value="${f("v_menge", a.verbrauch?.art === "folge" ? zahlText(a.verbrauch.menge) : "1")}"></label><span class="dezent">${esc(a.einheit || "")}</span>
        <label>Wann<input class="feld wann" type="datetime-local" data-feld="v_am" data-pebs-x="aus" max="${esc(lokalZeit())}" value="${f("v_am", lokalZeit())}"></label></div>
        ${this._wechselChips(this._wechselNahe(a.id, a.person, ""), "verbraucht-zu", this._form.v_zu)}
        <div class="knoepfe"><button class="knopf klein" data-aktion="verbraucht" data-id="${a.id}"><ha-icon icon="mdi:minus"></ha-icon>Abbuchen</button>${abbrechen}</div></div>`;
    }
    if (art === "kopieren") {
      const personen = (this._d.personen || []).filter((p) => p.id !== a.person);
      return `<div class="kform" data-anker="form:${a.id}"><div class="unterkopf">Derselbe Artikel für eine andere Person – mit eigenem Bestand (0) und demselben Plan</div><div class="formzeile">
        <select data-pebs-az class="feld" data-feld="k_person">${personen.map((p) => `<option value="${esc(p.id)}"${this._form.k_person === p.id ? " selected" : ""}>${esc(p.name)}</option>`).join("")}${a.person ? `<option value="-"${this._form.k_person === "-" ? " selected" : ""}>Ohne Person</option>` : ""}</select></div>
        <div class="knoepfe"><button class="knopf klein" data-aktion="kopieren" data-id="${a.id}"><ha-icon icon="mdi:content-copy"></ha-icon>Anlegen</button>${abbrechen}</div></div>`;
    }
    if (art === "entfernen") {
      return `<div class="kform warnung" data-anker="form:${a.id}"><div>„${esc(a.name)}“ ${a.person_name ? `(${esc(a.person_name)}) ` : ""}mit Bestand, Einnahmen und Verlauf entfernen? Das lässt sich nicht rückgängig machen – „Pausieren“ hält ihn nur an.</div>
        <div class="knoepfe"><button class="knopf klein rot-voll" data-aktion="entfernen" data-id="${a.id}"><ha-icon icon="mdi:delete"></ha-icon>Ja, entfernen</button>${abbrechen}</div></div>`;
    }
    return "";
  }

  /* ort: in welcher Liste die Zeile steht (v = Verlauf, d = Artikel, a = „Alle im Verlauf“) – dieselbe Buchung kann
     zweimal zu sehen sein, aufgehen soll nur die angetippte. */
  _buchungHtml(b, mitName = true, ort = "v") {
    const art = BUCHUNG[b.art] || b.art;
    const storniert = b.storniert ? " storniert" : "";
    const name = mitName ? `<b>${esc(b.name)}</b>${b.person ? ` · ${esc(this._personName(b.person))}` : ""} · ` : "";
    const text = b.um && b.text ? b.text : !b.text || b.text === art ? art : b.text.startsWith(art) ? b.text : `${art} – ${b.text}`;
    const eigen = b.ein ? [b.ein.grund, b.ein.notiz] : [b.notiz];
    const notiz = eigen.filter((x) => x && !text.includes(x)).map((x) => ` · ${esc(x)}`).join("");
    const zeile = `${ort}:${b.id}`;
    return `<div class="buchung${storniert}"${this._eintragKopf(zeile, b)}><div class="b-zeit">${esc(zeitText(b.wirklich || b.z))}</div><div class="b-text">${name}${esc(text)}${notiz}${b.storniert ? " (zurückgenommen)" : ""}</div><div class="b-menge ${Number(b.menge) < 0 ? "" : "gruen"}">${b.ohne ? "" : vorzeichen(b.menge)}${esc(mengeText(Math.abs(b.menge), b.einheit))}<small>${b.vor_zaehlung ? "schon gezählt" : b.ohne ? "ohne Bestand" : `→ ${esc(zahlText(b.bestand))}`}</small></div></div>${this._vFormHtml(zeile)}`;
  }

  // ------------------------------------------------------------------ Reiter „Nachbestellen“

  _nachbestellenHtml() {
    const alle = this._artikel().filter((a) => this._personPasst(a.person) && !a.pausiert);
    const jetzt = alle.filter((a) => ["nachbestellen", "knapp", "leer"].includes(a.stand))
      .sort((x, y) => String(x.reicht_bis || "0").localeCompare(String(y.reicht_bis || "0")));
    const bald = alle.filter((a) => a.stand === "ok" && a.nachbestellen_ab && tageBis(a.nachbestellen_ab) <= 30)
      .sort((x, y) => x.nachbestellen_ab.localeCompare(y.nachbestellen_ab));
    let html = this._personenHtml();
    if (!jetzt.length) html += `<div class="leer klein"><ha-icon icon="mdi:cart-check"></ha-icon><div>Gerade muss nichts nachbestellt werden.</div></div>`;
    else html += `<section class="g-bereich" style="--f:#f18a59"><h4><ha-icon icon="mdi:cart-arrow-down"></ha-icon>Jetzt nachbestellen<span class="g-zahl">${jetzt.length}</span></h4>${jetzt.map((a) => this._nbHtml(a)).join("")}</section>`;
    if (bald.length) {
      html += `<details class="gestern" data-anker="demnaechst"${this._demnaechstAuf ? " open" : ""}><summary data-aktion="demnaechst"><ha-icon icon="mdi:calendar-clock"></ha-icon>Demnächst (in den nächsten 30 Tagen, ${bald.length})</summary>${bald.map((a) => this._nbHtml(a)).join("")}</details>`;
    }
    const rezepte = this._d.rezepte_offen || [];
    if (rezepte.length) {
      html += `<h4><ha-icon icon="mdi:file-document-outline"></ha-icon>Offene Rezepte im peBs Assistenten</h4><div class="buchungen">${rezepte.map((r) => `<div class="buchung"><div class="b-text"><b>${esc(r.medikament)}</b>${r.fuer ? ` · für ${esc(r.fuer)}` : ""}</div><div class="b-menge ${r.stand === "bald" || r.stand === "abgelaufen" ? "rot" : ""}">${r.einloesbar_bis ? `bis ${esc(datumText(r.einloesbar_bis))}` : ""}</div></div>`).join("")}</div>`;
    }
    html += this._hilfe("nachbestellen", "So funktioniert's", [
      `<b>Orange Zahl (neu in 1.11):</b> Sie zählt genau die Artikel im farbigen Bereich „Jetzt nachbestellen“; „Demnächst“ zählt nicht mit.`,
      `Oben steht, was <span class="orange">nachbestellt</span> werden sollte, <span class="rot">knapp</span> oder <span class="rot">leer</span> ist – nach „reicht bis“ sortiert. „Nachbestellen ab“ = reicht bis minus Vorlauf (Einstellungen, je Artikel änderbar).`,
      `<b>Ist bestellt</b> (Rezept angefragt, Bestellung unterwegs): keine Push-Erinnerung zum Nachbestellen mehr, bis ein Zugang gebucht ist. Knapp und leer melden sich trotzdem.`,
      `Kommt die Packung, „+ Zugang“ – oder das Rezept im peBs Assistenten als eingelöst markieren: Dann bucht es sich selbst hier ein.`,
      `„Rezept liegt vor“ am Artikel: Im peBs Assistenten steht ein offenes Rezept, das zum Namen passt – noch einlösen.`,
    ]);
    return html;
  }

  _nbHtml(a) {
    const zugang = a.bestand_entity ? "" : `<button class="knopf klein" data-aktion="nb-zugang" data-id="${a.id}"><ha-icon icon="mdi:plus"></ha-icon>Zugang</button>`;
    const best = a.bestellt ? `<button class="knopf klein flach" data-aktion="bestellt" data-id="${a.id}" data-wert="0"><ha-icon icon="mdi:truck-remove-outline"></ha-icon>Nicht mehr bestellt</button>`
      : `<button class="knopf klein flach" data-aktion="bestellt" data-id="${a.id}" data-wert="1"><ha-icon icon="mdi:truck-delivery-outline"></ha-icon>Ist bestellt</button>`;
    return `<div class="zeile-box nb" data-anker="nb:${a.id}"><ha-icon class="a-icon" icon="${a.icon}"></ha-icon><div class="z-text"><b>${esc(a.name)}</b>${a.person_name ? ` · ${esc(a.person_name)}` : ""}<div class="dezent">${esc(a.bestand_text)} vorrätig${a.nachbestellen_ab ? ` · nachbestellen ab ${esc(datumText(a.nachbestellen_ab))}` : ""}</div><div class="chips">${this._chips(a)}</div></div><div class="e-knoepfe">${best}${zugang}</div></div>`;
  }

  // ------------------------------------------------------------------ Reiter „Verlauf“

  // geteilt = true (Verlauf › Bestand mit Dexcom-Teil): [vor, nach] – dazwischen steht die Liste der CGM-Lieferungen
  _verlaufHtml(geteilt = false) {
    const ein = this._verlaufArt === "einnahmen";
    const wahl = [["bestand", "Bestand", "mdi:package-variant"], ["einnahmen", "Einnahmen & Verbrauch", "mdi:pill"]]
      .map(([k, t, i]) => `<button class="${this._verlaufArt === k ? "an" : ""}" data-aktion="verlauf-art" data-wert="${k}"><ha-icon icon="${i}"></ha-icon>${t}</button>`).join("");
    const zeitraum = ein ? `<div class="personen">${PROTOKOLL_ART.map(([k, x, i]) => `<button class="chip person-chip${this._protArt === k ? " an" : ""}" data-aktion="prot-art" data-wert="${k}"><ha-icon icon="${i}"></ha-icon>${x}</button>`).join("")}</div><div class="personen">${PROTOKOLL_TAGE.map(([t, x]) => `<button class="chip person-chip${this._prot.tage === t ? " an" : ""}" data-aktion="prot-tage" data-wert="${t}">${x}</button>`).join("")}</div>` : "";
    const kopfTeil = `${this._personenHtml()}<div class="p-wahl">${wahl}</div>${zeitraum}`;
    const rest = `<input class="feld suche" type="search" placeholder="${ein ? "Suchen (Name, Grund, Wechsel …)" : "Suchen (Name, Art, Text)"}" data-feld="suche" value="${esc(this._suche)}">
      <div class="buchungen verlauf-liste">${this._verlaufListe()}</div>`
      + this._hilfe("verlauf", "So funktioniert's", [
        `<b>Einnahmen &amp; Verbrauch (neu in 1.23):</b> Hier steht jetzt alles zusammen, Tag für Tag: die Einnahmen der Medikamente und der Verbrauch der Verbrauchsartikel – wann ein <b>Infusionsset</b>, Reservoir oder Sensor <b>gewechselt</b> wurde (mit Uhrzeit), wie viel <b>Insulin</b> an einem Tag gebraucht wurde (aus dem Sensor), die Tagesmengen (z. B. Teststreifen), was du von Hand als „Verbraucht“ eingetragen hast und wann ein <b>Dexcom-Sensor gesetzt</b> oder ein Transmitter gestartet wurde. Mit <b>Alles / Einnahmen / Verbrauch &amp; Wechsel</b> grenzt du ein, darunter mit dem Zeitraum; die Suche findet auch „Wechsel“ oder „Sensor“. Ein automatischer Wechsel „laut Plan“ ist nur angenommen – „Gewechselt“ im Reiter „Heute“ trägt die echte Uhrzeit ein. Der Verbrauch bleibt ab jetzt wie die Einnahmen rund 3 Jahre gespeichert (bisher 400 Tage). Nicht bestandsgeführte Artikel haben hier nur Wechsel von Hand mit Bestand und „Eingenommen“ – für sie wird nichts abgebucht, also gibt es auch keinen Verbrauch.`,
        `<b>Jede Zeile ändern (neu in 1.41):</b> Tippe eine Zeile an (Doppelpfeil rechts) – in „Einnahmen &amp; Verbrauch“, in „Bestand“ und bei „Letzte Buchungen“ am Artikel. Darunter öffnet sich das Formular: <b>Tag und Uhrzeit</b>, <b>Menge</b>, <b>Notiz</b>, bei Einnahmen dazu <b>Genommen / Nicht genommen / Nicht bestätigt</b> und der <b>Grund</b>, bei Zugängen der <b>Verfall</b>, bei „Gezählt“ der <b>gezählte Bestand</b>. „Löschen“ entfernt den Eintrag nach einer Rückfrage. Das geht ohne Frist für alles, was hier steht. Eine Einnahme laut Plan lässt sich nicht löschen – „Nicht genommen“ nimmt sie zurück.`,
        `<b>Was passiert mit dem Bestand? (neu in 1.41)</b> Tag und Uhrzeit ändern nur den Zeitpunkt, der <b>Bestand bleibt</b>. Änderst du die <b>Menge</b> oder löschst du, zieht der Bestand mit, auch der „Bestand danach“ der späteren Zeilen. Ausnahme: Hast du danach <b>gezählt</b>, bleibt der gezählte Bestand, denn du hast ja gesehen, was da ist. Unten am Bildschirm steht nach dem Speichern, wie hoch der Bestand jetzt ist.`,
        `<b>Verbrauch zu einem Wechsel (neu in 1.41):</b> Gehört z. B. das Insulin zu einem Reservoirwechsel, tippst du im Formular unter <b>Zusammen mit dem Wechsel von</b> den Wechsel an: Der Verbrauch bekommt dessen Tag und Uhrzeit und gehört dann dazu. Verschiebst du den Wechsel, geht er mit; löschst du den Wechsel, kommt die Menge zurück. Dasselbe gibt es gleich beim Eintragen unter „Verbraucht“ am Artikel.`,
        `<b>Wechsel:</b> War es der letzte Wechsel, zählt der nächste ab der neuen Zeit. „aus Sensor“ neben der Uhrzeit heißt: Die Zeit hat der Sensor gemeldet (am Artikel unter „Bearbeiten“ › „Wechsel aus Sensor“). Änderst du sie, gilt deine. <b>Dexcom-Sensoren</b> und Transmitter öffnen beim Antippen ihr eigenes Formular.`,
        `<b>Einnahmen (neu in 1.9):</b> je Tag, was wann genommen wurde – geplante und tatsächliche Uhrzeit. „laut Plan“ heißt: bestätigt ohne eigene Uhrzeit; „nicht bestätigt“ gilt als genommen. Oben stehen die Zeiträume mit <b>Grund</b>, z. B. von wann bis wann du ein Antibiotikum wogegen genommen hast. Gespeichert werden rund 3 Jahre; entfernst du einen Artikel, sind auch seine Einnahmen weg – „Pausieren“ behält sie.`,
        `<b>CGM-Lieferungen (neu in 1.25):</b> Unter „Bestand“ stehen die <b>Lieferungen der CGM-Sensoren</b> (Quartalslieferungen und Ersatzsensoren aus den Mails) mitten in der Liste, nach Datum einsortiert wie jede andere Buchung – erkennbar am Lieferwagen. <b>Antippen</b> öffnet die Lieferung mit Bestellnummer, Zustellung und „Korrigieren“. „+ CGM-Lieferung“ trägt eine von Hand ein. Alle anderen Zeilen öffnen beim Antippen ihr Formular direkt darunter.`,
        `<b>Bestand:</b> Jede Änderung am Bestand – Einnahmen, Zugänge, Rezepte, Tagesmengen, Wechsel, Korrekturen –, neueste zuerst; rechts die Menge und der Bestand danach.`,
        `<b>Datum in „Bestand“ (ab 1.41):</b> Links steht, wann es wirklich war, danach ist auch sortiert. Hast du etwas später eingetragen, steht der Zeitpunkt des Eintragens im Formular. „schon gezählt“ rechts heißt: nicht abgebucht, weil danach gezählt wurde.`,
        `Gespeichert werden die Bestandsbuchungen der letzten 400 Tage.`,
      ]);
    const neu = !ein && this._dexcomAnsicht() === "keine" ? `<div class="personen"><button class="chip" data-aktion="cgm-lieferung-neu" title="Eine CGM-Lieferung von Hand eintragen – sonst kommen sie von selbst aus den Mails"><ha-icon icon="mdi:plus"></ha-icon>CGM-Lieferung</button></div>` : "";
    return kopfTeil + neu + rest;
  }

  _verlaufListe() {
    const s = norm(this._suche);
    if (this._verlaufArt === "einnahmen") return this._protokollListe(s);
    const liste = (this._d.buchungen || []).filter((b) => this._personPasst(b.person)
      && (!s || norm(`${b.name} ${BUCHUNG[b.art] || b.art} ${b.text} ${b.notiz || ""} ${b.ein ? `${b.ein.grund} ${b.ein.notiz}` : ""}`).includes(s)));
    // ab 1.25.0: CGM-Lieferungen aus dem Dexcom-Teil stehen in derselben Liste, nach Datum einsortiert
    const cgm = this._cgmLieferungen().filter((x) => this._personPasst(x.person)
      && (!s || norm(`${x.name} Lieferung CGM ${x.titel} ${x.text} ${x.status}`).includes(s)));
    if (!liste.length && !cgm.length) return `<div class="leer klein">Keine Buchungen${s ? " zur Suche" : ""}.</div>`;
    const ms = (z) => { const n = new Date(z || 0).getTime(); return Number.isFinite(n) ? n : 0; };
    const alle = [...liste.map((x) => ({ t: ms(x.wirklich || x.z), b: x })), ...cgm.map((x) => ({ t: ms(x.zeit), l: x }))].sort((x, y) => y.t - x.t);
    return alle.slice(0, 200).map((x) => (x.l ? this._cgmLieferungHtml(x.l) : this._buchungHtml(x.b))).join("");
  }

  // Lieferungen der CGM-Sensoren aus der (unsichtbar eingehängten) Dexcom-Karte, mit Name und Person des CGM-Artikels
  /* Offene Reklamationen als Zahl am Reiter (ab 1.27.0) – ab 1.27.1 orange: zählt im Menü mit (peBs Menü-Zahlen ab 2.17.0). */
  _cgmOffen() {
    const el = this._dexcomEl;
    return el && typeof el.pebsReklamationenOffen === "function" ? el.pebsReklamationenOffen() : 0;
  }

  _cgmZahlSetzen() {
    const tab = this.shadowRoot.querySelector('.tab[data-wert="reklamationen"]');
    if (!tab) return;
    const n = this._cgmOffen();
    let z = tab.querySelector(".zahl.cgm");
    if (!n) { z?.remove(); return; }
    if (!z) {
      z = document.createElement("span");
      z.className = "zahl cgm"; // orange bzw. grau färbt „peBs Menü-Zahlen“ (Unterpunkt „Reklamationen“)
      tab.insertBefore(z, tab.querySelector(".pebs-claude-zahl"));
    }
    z.textContent = String(n);
    z.title = `${n} offene Reklamation${n === 1 ? "" : "en"}`;
  }

  /* Postfach und CGM-Einstellungen hinter dem Zahnrad (ab 1.27.0); ab 1.29.0 steht das Formular selbst im blauen Bereich. */
  _cgmEinstHtml() {
    if (!this._d?.dexcom?.zeigen) return "";
    // der Stand wird nachträglich gesetzt (_cgmPostfachSetzen), damit sich dieser Text nicht ändert und der Bereich stehen bleibt
    return `<h4><ha-icon icon="mdi:access-point"></ha-icon>CGM-Sensoren (Dexcom)</h4>
      <div class="formzeile cgm-post"><span class="pebs-stand" data-cgm-stand></span>
        <button class="knopf klein flach" data-aktion="cgm-postfach" data-pebs-ak data-pebs-ak-text="Postfach wird gelesen …|Gelesen|Nicht gelesen" title="Jetzt im Postfach nach Mails zu Lieferungen und Reklamationen sehen"><ha-icon icon="mdi:email-search-outline"></ha-icon>Jetzt im Postfach nachsehen</button></div>
      <div class="dezent" data-cgm-meldung></div>
      <div class="cgm-einst" data-cgm-einst></div>`;
  }

  /* Das Einstellungs-Formular der Dexcom-Karte (eigenes Element, Ansicht „einstellungen“) in den blauen Bereich hängen.
   * Das Element bleibt erhalten, auch wenn der Bereich neu gesetzt oder zugeklappt wird – sein Entwurf geht nicht verloren. */
  _cgmEinstEinsetzen() {
    const platz = this.shadowRoot.querySelector("[data-cgm-einst]");
    if (!platz || !this._d?.dexcom?.zeigen || !customElements.get("dexcom-karte")) return;
    if (!this._cgmEinstEl) {
      const el = document.createElement("dexcom-karte");
      el.setConfig({ ansicht: "einstellungen" });
      // nicht gespeicherte Änderungen: oranger Punkt am Zahnrad
      el.addEventListener("dexcom-einst", () => {
        const g = !!el.pebsGeaendert?.();
        const p = this._pl;
        if (p && p.knoten && p.opt && !!p.opt.geaendert !== g) { p.opt.geaendert = g; PebsLeiste.leiste(this); }
      });
      // gespeichert: die übrigen Teile (Sensoren, Lieferungen, Zahl, Postfach-Stand) holen die neuen Daten
      el.addEventListener("dexcom-daten", (ev) => { ev.stopPropagation(); if (this._cgmEinstGeladen) this._dexcomEl?._laden?.(); this._cgmEinstGeladen = true; });
      el.addEventListener("click", (ev) => ev.stopPropagation()); // Klicks darin gehören dem Formular
      this._cgmEinstEl = el;
    }
    this._cgmEinstEl.hass = this._hass;
    if (this._cgmEinstEl.parentNode !== platz) platz.appendChild(this._cgmEinstEl);
  }

  // Erklärungen der Dexcom-Karte für den grünen Bereich (ab 1.29.0)
  _cgmHilfe(was) {
    const el = this._dexcomEl;
    if (!was || !this._d?.dexcom?.zeigen || !el || typeof el.pebsHilfe !== "function") return "";
    const titel = { sensoren: "CGM-Sensoren", lieferungen: "CGM-Lieferungen", reklamationen: "Reklamationen: Ablauf", allgemein: "CGM (Dexcom): Wichtig zu wissen" }[was];
    return String(el.pebsHilfe(was) || "").replace(/data-hilfe="/g, 'data-hilfe="cgm-').replace(/(<summary>[\s\S]*?<span>)[\s\S]*?(<\/span>)/, `$1${titel}$2`);
  }

  _cgmStandText() {
    const el = this._dexcomEl;
    const p = el && typeof el.pebsPostfach === "function" ? el.pebsPostfach() : null;
    return p && p.da ? `Postfach: ${pebsStand(p.stand)}` : "Postfach: wird geladen …";
  }

  _cgmPostfachSetzen() {
    const s = this.shadowRoot.querySelector("[data-cgm-stand]");
    if (s) s.innerHTML = this._cgmStandText();
  }

  // Der Artikel, dessen Bestand der Dexcom-Teil führt (CGM-Sensoren)
  _cgmArtikel() {
    if (!this._d?.dexcom?.zeigen) return null;
    return (this._d.artikel || []).find((a) => a.bestand_entity === "sensor.dexcom_bestand" && !a.ohne_bestand) || null;
  }

  /* Sensoren am CGM-Artikel (ab 1.26.0): Liste aus dem Dexcom-Teil, Antippen öffnet dessen Sensor-Fenster. */
  _cgmSensorenHtml(a) {
    if (this._cgmArtikel()?.id !== a.id) return "";
    return `<div class="cgm-sensoren">${this._cgmSensorenInnen()}</div>`;
  }

  _cgmSensorenInnen() {
    const el = this._dexcomEl;
    const fertig = el && typeof el.pebsSensoren === "function";
    const alle = fertig ? el.pebsSensoren() : [];
    const kopf = `<div class="unterkopf">Sensoren${alle.length ? ` (${alle.length})` : ""}</div>`;
    const neu = `<div class="knoepfe"><button class="knopf klein flach" data-aktion="cgm-sensor-neu" title="Einen Sensor von Hand eintragen – gesetzte Sensoren erkennt die Karte sonst von selbst"><ha-icon icon="mdi:plus"></ha-icon>Sensor von Hand</button><button class="knopf klein flach" data-aktion="cgm-lieferungen" title="Zu den Lieferungen unter Verlauf › Bestand"><ha-icon icon="mdi:truck-delivery-outline"></ha-icon>Lieferungen</button><button class="knopf klein flach" data-aktion="tab" data-wert="reklamationen"><ha-icon icon="mdi:message-alert-outline"></ha-icon>Reklamationen</button></div>`;
    if (!alle.length) return `${kopf}<div class="dezent">${fertig && el._daten ? "Noch keine Sensoren eingetragen." : "Wird geladen …"}</div>${neu}`;
    const zeigen = this._cgmAlle ? alle : alle.slice(0, 5);
    const zeilen = zeigen.map((s) => {
      const marken = s.marken.map((m) => ` <span class="chip ${{ warn: "sollte", rot: "muss", ok: "gut" }[m.cls] || ""}">${esc(m.text)}</span>`).join("");
      return `<div class="buchung cgm-lief" data-aktion="cgm-sensor" data-id="${esc(s.id)}" role="button" tabindex="0" title="Sensor öffnen">
        <div class="b-zeit">${esc(s.zeit ? zeitText(s.zeit) : "–")}</div>
        <div class="b-text"><ha-icon icon="mdi:access-point"></ha-icon><b>${esc(s.titel)}</b>${marken} <span class="link">öffnen</span></div>
        <div class="b-menge ${{ ok: "gruen", rot: "rot" }[s.cls] || ""}">${esc(s.status)}</div></div>`;
    }).join("");
    const mehr = alle.length > 5 ? `<button class="link" data-aktion="cgm-alle"${this._cgmAlle ? "" : " data-pebs-weiter"}>${this._cgmAlle ? "Nur die neuesten zeigen" : `Alle ${alle.length} Sensoren zeigen`}</button>` : "";
    return `${kopf}<div class="buchungen">${zeilen}</div>${mehr}${neu}<div class="dezent">Etikett-Foto einfach in den Eingangsordner hochladen – es trägt sich von selbst beim Sensor ein.</div>`;
  }

  _cgmLieferungen() {
    const el = this._dexcomEl;
    if (this._dexcomAnsicht() !== "keine" || !el || typeof el.pebsLieferungen !== "function") return [];
    const art = this._cgmArtikel() || (this._d.artikel || []).find((a) => a.bestand_entity);
    return el.pebsLieferungen().map((x) => ({ ...x, name: art ? art.name : "CGM-Sensoren", person: art ? art.person : "" }));
  }

  _cgmLieferungHtml(x) {
    const zeit = !x.zeit ? "–" : String(x.zeit).length <= 10 ? this._tagText(x.zeit) : zeitText(x.zeit);
    const marke = x.zuordnen ? ` <span class="chip sollte">zuordnen?</span>` : x.zugestellt ? "" : ` <span class="chip">${esc(x.status)}</span>`;
    return `<div class="buchung cgm-lief${x.aus ? " storniert" : ""}" data-aktion="cgm-lieferung" data-id="${esc(x.id)}" role="button" tabindex="0" title="Lieferung öffnen">
      <div class="b-zeit">${esc(zeit)}</div>
      <div class="b-text"><ha-icon icon="mdi:truck-delivery-outline"></ha-icon><b>${esc(x.name)}</b>${x.person ? ` · ${esc(this._personName(x.person))}` : ""} · Lieferung – ${esc(x.titel)}${x.text ? ` · ${esc(x.text)}` : ""}${x.aus ? " (ausgeblendet)" : ""}${marke} <span class="link">öffnen</span></div>
      <div class="b-menge gruen">${esc(x.menge || "")}<small>${esc(x.zugestellt ? "zugestellt" : x.status)}</small></div></div>`;
  }

  _protokollListe(s) {
    const { daten, fehler } = this._prot;
    if (fehler) return `<div class="meldung fehler">${esc(fehler)}</div>`;
    if (!daten) return `<div class="leer klein">Wird geladen …</div>`;
    const art = this._protArt;
    const passt = (x) => this._personPasst(x.person) && (!s || norm(`${x.name} ${x.grund} ${VERBRAUCH_WIE[x.wie] || ""} ${x.text || ""} ${x.notiz || ""}`).includes(s));
    const person = (x) => (this._person === "alle" && x.person ? ` · ${esc(this._personName(x.person))}` : "");
    const anlaesse = art === "verbrauch" ? [] : (daten.anlaesse || []).filter(passt);
    const liste = (daten.eintraege || []).filter((x) => (art === "alle" || (x.typ || "einnahme") === art) && passt(x));
    let html = "";
    if (anlaesse.length) {
      html += `<div class="unterkopf">Mit Grund eingenommen</div>${anlaesse.slice(0, 30).map((x) => `<div class="buchung anlass"><div class="b-text"><b>${esc(x.grund)}</b> · ${esc(x.name)}${person(x)}</div><div class="b-menge">${esc(this._tagText(x.von))}${x.bis === x.von ? "" : ` – ${esc(this._tagText(x.bis))}`}<small>${x.anzahl} Einnahme${x.anzahl === 1 ? "" : "n"}</small></div></div>`).join("")}`;
    }
    if (!liste.length) return `${html}<div class="leer klein">${art === "verbrauch" ? "Kein Verbrauch und kein Wechsel" : art === "einnahme" ? "Keine Einnahmen" : "Keine Einträge"}${s ? " zur Suche" : ""} in diesem Zeitraum.</div>`;
    const max = 600;
    let tag = "";
    for (const x of liste.slice(0, max)) {
      if (x.datum !== tag) { tag = x.datum; html += `<div class="unterkopf">${esc(this._tagText(tag))}</div>`; }
      if (x.typ === "verbrauch") { html += this._verbrauchZeile(x, person(x)); continue; }
      const zeit = x.status === "nicht" ? `<span class="rot">nicht genommen</span>`
        : x.status === "auto" ? "nicht bestätigt"
          : x.um_art === "zeit" ? `<span class="gruen">${esc(this._umText(x.um, x.datum))}</span>` : `<span class="gruen">laut Plan</span>`;
      const zeile = `p:${x.key}`;
      html += `<div class="buchung ein"${this._eintragKopf(zeile, { aenderbar: true })}><div class="b-zeit">${x.plan ? `geplant ${x.plan_tag ? `${esc(this._tagText(x.plan_tag))} ` : ""}${esc(x.plan)}` : "nach Bedarf"}</div><div class="b-text"><b>${esc(x.name)}</b> · ${esc(mengeText(x.menge, x.einheit))}${person(x)}${x.grund ? ` · ${esc(x.grund)}` : ""}${x.notiz ? ` · ${esc(x.notiz)}` : ""}</div><div class="b-menge">${zeit}</div></div>${this._vFormHtml(zeile)}`;
    }
    if (liste.length > max || daten.gekuerzt) html += `<div class="dezent">Gezeigt sind die neuesten ${Math.min(max, liste.length)} – über die Suche lässt sich eingrenzen.</div>`;
    return html;
  }

  /* Verbrauch und Wechsel im Verlauf (ab 1.23): links die Art, rechts die Uhrzeit – nur wo sie etwas aussagt. */
  _verbrauchZeile(x, person) {
    const dex = String(x.wie).startsWith("dexcom");
    const zeit = !x.uhr ? `<span class="dezent">ganzer Tag</span>` : x.auto ? `${esc(this._umText(x.um, x.datum))}<small>laut Plan</small>` : `<span class="gruen">${esc(this._umText(x.um, x.datum))}</span>${x.zeit_aus === "sensor" ? "<small>aus Sensor</small>" : ""}`;
    const menge = dex ? "" : ` · ${esc(mengeText(x.menge, x.einheit))}`;
    const zeile = `p:${x.key}`;
    // Dexcom-Sensoren und Transmitter stehen im Dexcom-Teil: Antippen öffnet ihr Formular (dort auch Datum und Uhrzeit)
    const kopf = dex ? ` data-aktion="cgm-${x.wie === "dexcom_sensor" ? "sensor" : "transmitter"}" data-id="${esc(String(x.key).slice(3))}" role="button" tabindex="0" title="Öffnen und ändern"` : this._eintragKopf(zeile, x);
    const notiz = x.notiz || (x.wie === "folge" ? x.text : "");
    return `<div class="buchung ein verbrauch${dex ? " cgm-lief" : ""}"${kopf}><div class="b-zeit"><ha-icon icon="${dex ? "mdi:access-point" : ["wechsel", "folge"].includes(x.wie) ? "mdi:swap-horizontal" : "mdi:chart-timeline-variant"}"></ha-icon>${esc(VERBRAUCH_WIE[x.wie] || "Verbrauch")}</div><div class="b-text"><b>${esc(x.name)}</b>${menge}${person}${notiz ? ` · ${esc(notiz)}` : ""}${x.vor_zaehlung ? " · schon gezählt" : x.ohne ? " · ohne Bestand" : ""}${dex ? ` <span class="link">öffnen</span>` : ""}</div><div class="b-menge">${zeit}</div></div>${dex ? "" : this._vFormHtml(zeile)}`;
  }

  /* Tag immer mit Datum (und Jahr, wenn es nicht das laufende ist) */
  _tagText(iso) {
    const d = new Date(`${iso}T12:00:00`);
    const jahr = d.getFullYear() === new Date().getFullYear() ? "" : d.getFullYear();
    return `${WT[(d.getDay() + 6) % 7]} ${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${jahr}`;
  }

  // ------------------------------------------------------------------ Reiter „Einstellungen“

  _einstellungenHtml() {
    const e = this._d.einstellungen;
    const dienste = (this._d.notify_dienste || []).slice().sort((x, y) => Number(!x.startsWith("mobile_app_")) - Number(!y.startsWith("mobile_app_")) || x.localeCompare(y));
    const gewaehlt = new Set(e.notify || []);
    const handy = dienste.length ? dienste.map((n) => `<label class="schalter"><input type="checkbox" data-feld="einst:notify" value="${esc(n)}"${gewaehlt.has(n) ? " checked" : ""}>${esc(n.replace(/^mobile_app_/, "📱 "))}</label>`).join("")
      : `<div class="dezent">Keine Benachrichtigungsdienste gefunden – die Home-Assistant-App auf dem Handy einrichten.</div>`;
    const schalter = (k, text) => `<label class="schalter"><input type="checkbox" data-feld="einst:${k}"${e[k] ? " checked" : ""}>${text}</label>`;
    const zahl = (k, min, max) => `<input class="feld mini-feld" type="number" min="${min}" max="${max}" data-feld="einst:${k}" value="${esc(e[k])}">`;
    return `<div class="einst">
      <h4><ha-icon icon="mdi:cellphone-message"></ha-icon>Handys für Erinnerungen</h4>${handy}
      <div class="knoepfe"><button class="knopf klein flach" data-aktion="test-push"><ha-icon icon="mdi:send"></ha-icon>Test-Push senden</button><button class="knopf klein flach" data-aktion="test-alarm"><ha-icon icon="mdi:alarm"></ha-icon>Alarm testen</button></div>
      <h4><ha-icon icon="mdi:bell-outline"></ha-icon>Push-Nachrichten</h4>
      ${schalter("push_einnahme", "Zur Einnahmezeit – mit Genommen, Nicht genommen, Später")}
      ${schalter("push_wechsel", "Wenn ein Wechsel fällig ist (Sensor, Infusionsset …)")}
      ${schalter("push_nachbestellen", "Zum Nachbestellen (nachbestellen, knapp, leer)")}
      <div class="formzeile">Ruhezeit (nur Nachbestellen): ${zahl("ruhe_von", 0, 23)} bis ${zahl("ruhe_bis", 0, 23)} Uhr</div>
      <div class="formzeile">„Später“ erinnert nach ${zahl("spaeter_min", 5, 240)} Minuten</div>
      <h4><ha-icon icon="mdi:bell-ring-outline"></ha-icon>Wiederholen, bis du antwortest</h4>
      ${schalter("wdh_an", "Unbeantwortete Einnahmen noch einmal melden")}
      <div class="formzeile">Alle ${zahl("wdh_min", 5, 60)} Minuten, höchstens ${zahl("wdh_dauer", 10, 240)} Minuten lang</div>
      <div class="formzeile">Als lauter Alarm ab der ${zahl("wdh_alarm_ab", 0, 20)}. Wiederholung (0 = nie)</div>
      <h4><ha-icon icon="mdi:bed-clock"></ha-icon>Schlafengehen</h4>
      <div class="formzeile">Üblicherweise um <input class="feld" type="time" data-feld="einst:schlafenszeit" value="${esc(e.schlafenszeit || "23:00")}"> Uhr</div>
      <h4><ha-icon icon="mdi:cart-outline"></ha-icon>Nachbestellen</h4>
      <div class="formzeile">${zahl("vorlauf", 0, 120)} Tage bevor der Vorrat endet · knapp ab ${zahl("knapp", 0, 60)} Tagen</div>
      ${(this._d.gruende || []).length ? `<h4><ha-icon icon="mdi:format-list-bulleted"></ha-icon>Gründe in der Auswahlliste</h4><div class="chips">${this._d.gruende.map((g) => `<button class="chip" data-aktion="grund-weg" data-wert="${esc(g)}" title="Nicht mehr vorschlagen – gespeicherte Einnahmen behalten den Grund">${esc(g)}<ha-icon icon="mdi:close"></ha-icon></button>`).join("")}</div>` : ""}
      <h4><ha-icon icon="mdi:link-variant"></ha-icon>Tipp auf eine Nachricht öffnet</h4>
      <input class="feld" type="text" data-feld="einst:link" value="${esc(e.link || "")}" placeholder="leer = Seitenleiste „Medikamente“, sonst z. B. /lovelace/medikamente">
      ${this._d.dexcom?.status && this._d.dexcom.status !== "aus" ? `<h4><ha-icon icon="mdi:access-point"></ha-icon>Dexcom</h4>
      <div class="dezent">${this._d.dexcom.status === "aktiv" ? "Der Dexcom-Teil läuft. Seite „Dexcom“, Postfach-Zugang und Handy: Geräte &amp; Dienste › peBs Medikamente › Konfigurieren › Dexcom." : "Wartet: Die Integration peBs Dexcom Sensorbestand ist noch eingerichtet. Entfernst du sie unter Geräte &amp; Dienste, übernimmt peBs Medikamente sofort mit denselben Daten und Sensoren."}</div>` : ""}
      ${this._cgmEinstHtml()}
      <h4><ha-icon icon="mdi:shield-account-outline"></ha-icon>Zugriff</h4>
      ${schalter("nur_admins", "Nur für Administratoren (Karte und Dienste)")}
      ${this._hilfe("einstellungen", "So funktioniert's", [
        this._d.dexcom?.zeigen ? `<b>CGM-Sensoren (neu in 1.29):</b> Die Einstellungen für Sensoren, Lieferungen, Transmitter, Reklamationen und Benachrichtigungen stehen jetzt hier im blauen Bereich – kein eigenes Fenster mehr. Ändern und unten <b>Speichern</b>; ungespeicherte Änderungen zeigt der orange Punkt am Zahnrad, sie bleiben auch beim Zuklappen erhalten. <b>Änderungen verwerfen</b> holt den gespeicherten Stand zurück. Darüber steht, wann das <b>Postfach</b> zuletzt gelesen wurde; „Jetzt im Postfach nachsehen“ holt die Mails sofort. Die Erklärungen zu Sensoren, Lieferungen und Reklamationen stehen hinter dem Fragezeichen beim jeweiligen Reiter.` : "",
        `<b>Wiederholen, bis du antwortest (neu in 1.14):</b> Bleibt eine Einnahme unbeantwortet, kommt die Nachricht nach der eingestellten Zeit noch einmal, auch wenn du sie weggewischt hast. Schluss ist, sobald du „Genommen“ oder „Nicht genommen“ antippst (Handy oder Karte), die eingestellte Dauer um ist oder bei Artikeln mit „Vor dem Schlafen“ die späteste Uhrzeit erreicht ist. „Später“ macht Pause, danach beginnt das Wiederholen neu.`,
        `<b>Lauter Alarm (neu in 1.14):</b> Ab der eingestellten Wiederholung klingelt es auf Android in Wecker-Lautstärke, auch wenn das Handy stumm oder auf Vibrieren steht. „Nicht stören“ kann ihn trotzdem zurückhalten. „Alarm testen“ oben schickt einen Alarm sofort.`,
        `<b>Eigener Ton (neu in 1.14):</b> Einnahmen kommen auf Android im Kanal „Medikamente“, Nachbestellen und Wechsel im Kanal „Medikamente Vorrat“. Den Ton stellst du am Handy je Kanal ein: Nachricht lange drücken › Zahnrad › Kanal › Ton.`,
        `<b>Schlafengehen (neu in 1.10):</b> gilt für Artikel mit der Regel „Vor dem Schlafen … Stunden“ (Bearbeiten › Einnahmeplan). Beispiel: 23:00 Uhr und 7 Stunden heißt spätestens 16:00 Uhr.`,
        `<b>Gründe in der Auswahlliste (neu in 1.9):</b> ein Tipp auf ✕ nimmt einen Grund (z. B. vertippt) aus der Auswahl. Gespeicherte Einnahmen behalten ihn.`,
        `<b>Handys</b>: An diese Benachrichtigungsdienste gehen die Push-Nachrichten – bei der Home-Assistant-App mit Knöpfen. Ein Tipp auf die Nachricht öffnet die Karte im passenden Reiter.`,
        `<b>Zur Einnahmezeit</b>: eine Nachricht je Uhrzeit und Person mit allem, was dann fällig ist. „Genommen“ bestätigt, „Nicht genommen“ bucht zurück, „Später“ erinnert nach der eingestellten Zeit noch einmal. Bestätigst du in der Karte, verschwindet die Nachricht vom Handy.`,
        `<b>Nachbestellen</b>: höchstens einmal je Stufe (nachbestellen → knapp → leer) und nicht in der Ruhezeit; nach einem Zugang wieder neu. „Ist bestellt“ in der Nachricht stoppt die Stufe „nachbestellen“.`,
        `<b>Vorlauf</b>: so viele Tage vor „reicht bis“ steht ein Artikel unter Nachbestellen – je Artikel änderbar (Bearbeiten). <b>Knapp</b>: Reichweite von höchstens so vielen Tagen.`,
        `<b>Zugriff</b>: Gesundheitsdaten – auf Wunsch sehen nur Administratoren Karte und Daten. Automationen und andere peBs-Integrationen (z. B. der peBs Assistent beim Einlösen eines Rezepts) dürfen weiter buchen.`,
        `Sensoren für eigene Automationen: <code>sensor.pebs_medikamente_nachbestellen</code>, <code>sensor.pebs_medikamente_naechste_einnahme</code>, <code>sensor.pebs_medikamente_zu_pruefen</code>.`,
        `<b>Dexcom</b> (früher die Integration peBs Dexcom Sensorbestand): Postfach bzw. peBs Assistent für die Lieferungs-Mails, Sensorende aus der CGM-Integration, G6-Transmitter, Handy für Dexcom-Meldungen und die Seite „Dexcom“ stellst du unter Einstellungen › Geräte &amp; Dienste › peBs Medikamente › Konfigurieren › Dexcom ein. Solange die frühere Integration noch eingerichtet ist, wartet der Dexcom-Teil; entfernst du sie, übernimmt er sofort mit denselben Daten und Sensoren.`,
        `<b>Ansicht bleibt stehen (neu in 1.2):</b> Was du antippst, bleibt an seiner Stelle auf dem Bildschirm – auch wenn die Karte neu zeichnet oder kurz lädt. Verschwindet es (etwa weil es erledigt ist), rückt das Nächste an seinen Platz. Aufgeklapptes rollt nur so weit ins Bild, dass sein Anfang zu sehen ist – nie mehr von selbst ganz nach oben. Sobald du selbst rollst, hält die Karte nichts mehr fest. <b>Neu in 1.41.2:</b> Passt die Leiste mit den Reitern nicht ganz ins Bild, bleibt auch sie, wo du sie hingeschoben hast – vorher sprang sie beim Antippen an den Anfang zurück.`,
      ])}
    </div>`;
  }

  // ------------------------------------------------------------------ Packung scannen

  _scanHtml() {
    const s = this._scan;
    if (!s) return "";
    const zu = `<button class="rund" data-aktion="scan-zu" title="Schließen"><ha-icon icon="mdi:close"></ha-icon></button>`;
    let html = `<div class="scan" data-anker="scan"><div class="unterkopf zeile"><ha-icon icon="mdi:barcode-scan"></ha-icon><b>Packung scannen</b>${zu}</div>`;
    if (s.laeuft) return html + `<div class="dezent"><ha-icon icon="mdi:timer-sand"></ha-icon> Code wird gelesen …</div></div>`;
    if (s.fehler) {
      html += `<div class="meldung fehler">${esc(s.fehler)}</div>`;
    }
    const manuell = `<div class="formzeile"><input class="feld" type="text" inputmode="numeric" placeholder="oder PZN bzw. EAN eintippen" data-feld="scan_pzn" value="${esc(this._form.scan_pzn || "")}"><button class="knopf klein flach" data-aktion="scan-pzn">Suchen</button><button class="knopf klein flach" data-aktion="scannen"><ha-icon icon="mdi:camera"></ha-icon>Neues Foto</button></div>`;
    if (!s.code) return html + manuell + "</div>";
    const c = s.code;
    const teile = [c.pzn ? `PZN ${c.pzn}` : c.gtin && `EAN ${c.gtin}`, c.verfall && `Verfall ${datumText(c.verfall)}`, c.charge && `Charge ${c.charge}`, c.seriennummer && "mit Seriennummer"].filter(Boolean);
    html += `<div class="dezent">${esc(teile.join(" · "))}</div>`;
    if (s.doppelt) {
      const a = this._a(s.doppelt.artikel);
      html += `<div class="meldung fehler">Diese Packung ist schon gebucht${a ? ` (${esc(a.name)}${a.person_name ? `, ${esc(a.person_name)}` : ""})` : ""} am ${esc(zeitText(s.doppelt.z))}.</div>`;
      return html + manuell + "</div>";
    }
    const treffer = (s.treffer || []).map((id) => this._a(id)).filter(Boolean);
    const zeile = (a) => `<div class="zeile-box"><ha-icon class="a-icon" icon="${a.icon}"></ha-icon><div class="z-text"><b>${esc(a.name)}</b>${a.person_name ? ` · ${esc(a.person_name)}` : ""}<div class="dezent">${a.packung ? `+1 Packung = ${esc(mengeText(a.packung, a.einheit))}` : "Packungsgröße fehlt – Menge eintragen"}</div></div>
      ${a.packung ? "" : `<input class="feld kurz" type="text" inputmode="decimal" placeholder="Menge" data-feld="scan_menge:${a.id}" value="${esc(this._form[`scan_menge:${a.id}`] || "")}">`}<button class="knopf klein" data-aktion="scan-buchen" data-id="${a.id}"><ha-icon icon="mdi:plus"></ha-icon>Buchen</button></div>`;
    if (treffer.length) html += `<div class="unterkopf">Passt zu</div>` + treffer.map(zeile).join("");
    const andere = this._artikel().filter((a) => !a.bestand_entity && !a.ohne_bestand && !treffer.includes(a));
    const gew = this._form.scan_artikel || "";
    html += `<div class="unterkopf">${treffer.length ? "Anderer Artikel" : "Zu welchem Artikel gehört die Packung?"}</div>
      <div class="formzeile"><select data-pebs-az class="feld" data-feld="scan_artikel"><option value="">Artikel wählen …</option>${andere.map((a) => `<option value="${a.id}"${a.id === gew ? " selected" : ""}>${esc(a.name)}${a.person_name ? ` – ${esc(a.person_name)}` : ""}</option>`).join("")}</select>
      <input class="feld kurz" type="text" inputmode="decimal" placeholder="Menge" data-feld="scan_andere_menge" value="${esc(this._form.scan_andere_menge || "")}">
      <button class="knopf klein" data-aktion="scan-buchen" data-id="" ${gew ? "" : "disabled"}><ha-icon icon="mdi:plus"></ha-icon>Buchen</button></div>
      <div class="dezent">Die Nummer wird beim Artikel gemerkt – beim nächsten Mal passt sie gleich. Leer = eine Packung (Packungsgröße des Artikels).</div>
      <div class="knoepfe"><button class="knopf klein flach" data-aktion="scan-neu"><ha-icon icon="mdi:pill"></ha-icon>Neuer Artikel mit dieser ${c.pzn ? "PZN" : "EAN"}</button></div>`;
    return html + manuell + "</div>";
  }

  async _fotoGewaehlt(input) {
    const datei = input.files && input.files[0];
    input.value = "";
    if (!datei) return;
    this._scan = { laeuft: true };
    this._render();
    const r = await codeLesen(datei);
    if (r.fehler) { this._scan = { fehler: r.fehler }; this._render(); return; }
    await this._scanAuswerten(r.text);
  }

  async _scanAuswerten(text) {
    try {
      const r = await this._dienst("scan", { text });
      this._scan = r.ok ? { code: r.code, treffer: r.treffer || [], doppelt: r.doppelt } : { fehler: r.fehler || "Code nicht lesbar." };
      this._form.scan_artikel = "";
    } catch (err) {
      this._scan = { fehler: err?.message || String(err) };
    }
    this._render();
  }

  // ------------------------------------------------------------------ Artikel-Formular

  _neuWerte(vorgabe = {}) {
    const kat = (this._d.kategorien || []).find((k) => k.id === (vorgabe.art || "medikament")) || {};
    const personDefault = this._person !== "alle" && this._person !== "-" ? this._person : "";
    return {
      id: null, standard: kat.einheit || "Tabletten",
      werte: { name: "", person: personDefault, art: kat.id || "medikament", einheit: kat.einheit || "Tabletten", packung: "", teil: "", teil_anzahl: "", teil_name: (kat.id || vorgabe.art) === "insulin" ? "Flaschen" : "Stück", konzentration: "", bestand: "",
        verbrauch_art: kat.verbrauch || "plan", v_menge: "", i_tage: kat.tage ? String(kat.tage) : "3", i_menge: "1", i_automatisch: true, i_ende: "", i_wechsel: "", f_artikel: "", f_menge: "", f_rest: true, letzter_wechsel: lokalZeit(),
        s_entity: "", s_modus: "tag", s_zuschlag: "", ab: "", bis: "", abstand_h: "", schlaf_h: "", erinnern: true, vorlauf: "", mindestbestand: "", pzn: "", ean: "", verfall: "",
        wirkstoff: "", staerke: "", zweck: "", grund: "", notiz: "", bestand_entity: "", ohne_bestand: false, ...vorgabe },
      plan: [{ zeit: "08:00", menge: "1", tage: [] }],
    };
  }

  _bearbeitenWerte(a) {
    const v = a.verbrauch || {};
    const leer = (x) => (x === null || x === undefined ? "" : String(x));
    return {
      id: a.id, standard: a.einheit,
      werte: { name: a.name, person: a.person || "", art: a.art, einheit: a.einheit || "", packung: leer(a.packung), teil: a.teil ? zahlText(a.teil) : "", teil_anzahl: a.teil && a.packung ? zahlText(rund3(a.packung / a.teil)) : "", teil_name: a.teil_roh || a.teil_name || (a.art === "insulin" ? "Flaschen" : "Stück"), konzentration: leer(a.konzentration), bestand: "",
        verbrauch_art: v.art || "bedarf", v_menge: v.art === "taeglich" ? leer(v.menge) : "", i_tage: leer(v.tage || 3), i_menge: leer(v.menge || 1),
        i_automatisch: v.automatisch !== false, i_ende: v.ende_entity || "", i_wechsel: v.wechsel_entity || "", f_artikel: v.art === "folge" ? v.artikel || "" : "", f_menge: v.art === "folge" ? zahlText(v.menge) : "", f_rest: v.art === "folge" ? !!v.rest_weg : true, letzter_wechsel: a.letzter_wechsel ? lokalZeit(a.letzter_wechsel) : "",
        s_entity: v.entity || "", s_modus: v.modus || "tag", s_zuschlag: leer(v.zuschlag || ""), ab: a.ab || "", bis: a.bis || "", abstand_h: a.abstand_h ? zahlText(a.abstand_h) : "", schlaf_h: a.schlaf_h ? zahlText(a.schlaf_h) : "", erinnern: a.erinnern !== false,
        vorlauf: leer(a.vorlauf), mindestbestand: leer(a.mindestbestand), pzn: (a.pzn || []).join(", "), ean: (a.ean || []).join(", "), verfall: a.verfall || "", wirkstoff: a.wirkstoff || "",
        staerke: a.staerke || "", zweck: a.zweck || "", grund: a.grund || "", notiz: a.notiz || "", bestand_entity: a.bestand_entity || "", ohne_bestand: !!a.ohne_bestand },
      plan: (v.plan || [{ zeit: "08:00", menge: 1, tage: [] }]).map((s) => ({ zeit: s.zeit, menge: zahlText(s.menge), tage: [...(s.tage || [])] })),
    };
  }

  _entities(filter) {
    return Object.keys(this._hass?.states || {}).filter(filter).sort();
  }

  _editHtml() {
    const e = this._edit;
    const w = e.werte;
    const d = this._d;
    const feld = (k, typ = "text", mehr = "") => `<input class="feld" type="${typ}" data-feld="e:${k}" value="${esc(w[k] ?? "")}"${mehr}>`;
    const zeile = (titel, inhalt, hinweis = "") => `<label class="ezeile"><span class="e-titel">${titel}</span><span class="e-inhalt">${inhalt}${hinweis ? `<small>${hinweis}</small>` : ""}</span></label>`;
    const sel = (k, optionen) => `<select class="feld" data-feld="e:${k}">${optionen.map(([v, t]) => `<option value="${esc(v)}"${String(w[k]) === String(v) ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>`;
    const personen = [["", "Ohne Person"], ...(d.personen || []).map((p) => [p.id, p.name])];
    const kategorien = (d.kategorien || []).map((k) => [k.id, k.text]);
    const verbrauch = Object.entries(d.verbrauch_arten || {});
    let v = "";
    if (w.verbrauch_art === "plan") {
      v = `<div class="plan">${e.plan.map((z, i) => `<div class="plan-zeile"><input class="feld zeit-feld" type="time" data-feld="p:${i}:zeit" value="${esc(z.zeit)}">
        <input class="feld kurz" type="text" inputmode="decimal" data-feld="p:${i}:menge" value="${esc(z.menge)}" placeholder="Menge"><span class="dezent">${esc(w.einheit)}</span>
        <span class="wt">${WT.map((t, j) => `<button class="chip wt-chip${z.tage.includes(j) ? " an" : ""}" data-aktion="wt" data-i="${i}" data-wert="${j}">${t}</button>`).join("")}</span>
        ${e.plan.length > 1 ? `<button class="mini" data-aktion="plan-weg" data-i="${i}" title="Uhrzeit entfernen"><ha-icon icon="mdi:close"></ha-icon></button>` : ""}</div>`).join("")}
        <button class="link" data-aktion="plan-dazu"><ha-icon icon="mdi:plus"></ha-icon>Uhrzeit</button>
        <div class="dezent">Keine Wochentage gewählt = täglich.</div></div>
        ${zeile("Ab / bis", `<span class="formzeile">${feld("ab", "date")}${feld("bis", "date")}</span>`, "optional, z. B. für eine Kur oder ein Antibiotikum")}
        ${zeile("Mindestabstand", `<span class="formzeile">${feld("abstand_h", "text", ' inputmode="decimal" placeholder="–"')}<span class="dezent">Stunden nach der vorigen Einnahme</span></span>`, this._abstandText(e.id, w))}
        ${zeile("Vor dem Schlafen", `<span class="formzeile">${feld("schlaf_h", "text", ' inputmode="decimal" placeholder="–"')}<span class="dezent">Stunden vor dem Schlafengehen (${esc(d.einstellungen.schlafenszeit || "23:00")} Uhr)</span></span>`, "Wäre es später, empfiehlt die Karte, die Einnahme auszulassen. Leer = keine Regel. Schlafenszeit: Reiter Einstellungen.")}`;
    } else if (w.verbrauch_art === "taeglich") {
      v = zeile("Pro Tag", `<span class="formzeile">${feld("v_menge", "text", ' inputmode="decimal"')}<span class="dezent">${esc(w.einheit)}</span></span>`, w.ohne_bestand ? "nur als Angabe – nicht bestandsgeführt, es wird nichts abgebucht" : "wird zu Beginn jedes Tages abgebucht");
    } else if (w.verbrauch_art === "intervall") {
      const zeiten = this._entities((id) => id.startsWith("sensor.") && this._hass.states[id].attributes?.device_class === "timestamp");
      v = zeile("Wechsel", `<span class="formzeile">${feld("i_menge", "text", ' inputmode="decimal" class="kurz"')}<span class="dezent">${esc(w.einheit)} alle</span>${feld("i_tage", "text", ' inputmode="decimal"')}<span class="dezent">Tage</span></span>`)
        + zeile("Zuletzt gewechselt", feld("letzter_wechsel", "datetime-local"))
        + zeile("", `<label class="schalter"><input type="checkbox" data-feld="e:i_automatisch"${w.i_automatisch ? " checked" : ""}>${w.ohne_bestand ? "automatisch weiterzählen, wenn der Wechsel fällig ist" : "automatisch abbuchen, wenn der Wechsel fällig ist"}</label>`)
        + zeile("Ende aus Sensor", `${feld("i_ende", "text", ' list="pm-zeiten" placeholder="optional, z. B. sensor.dexcom_sensor_ende"')}<datalist id="pm-zeiten">${zeiten.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>`, "Zeitpunkt, an dem der aktuelle endet – dann zählt der statt „zuletzt gewechselt“")
        + zeile("Wechsel aus Sensor", `${feld("i_wechsel", "text", ' list="pm-zeiten" placeholder="optional, z. B. sensor.yourloops_reservoir_gewechselt"')}`, "Sensor, der meldet, wann zuletzt gewechselt wurde – der Wechsel wird dann von selbst mit dieser Zeit eingetragen und abgebucht; „Gewechselt“ bestätigt ihn nur");
    } else if (w.verbrauch_art === "folge") {
      const geber = this._artikel().filter((x) => x.verbrauch?.art === "intervall" && x.id !== e.id);
      v = zeile("Gewechselt wird", sel("f_artikel", [["", "Bitte auswählen …"], ...geber.map((x) => [x.id, `${x.name}${x.person_name ? ` (${x.person_name})` : ""}`])]), "z. B. das Reservoir: Jeder Wechsel dort – aus dem Sensor oder mit „Gewechselt“ – bucht hier mit ab")
        + zeile("Je Wechsel", `<span class="formzeile">${feld("f_menge", "text", ' inputmode="decimal" placeholder="z. B. 3"')}<span class="dezent">${esc(w.einheit)}</span></span>`)
        + zeile("", `<label class="schalter"><input type="checkbox" data-feld="e:f_rest"${w.f_rest ? " checked" : ""}>Rest mit abbuchen, wenn er für den nächsten Wechsel nicht mehr reicht</label>`, "braucht „Packung besteht aus“, z. B. Flaschen zu je 10 ml: 3 + 3 + 4 ml, der letzte Milliliter wird weggeworfen");
    } else if (w.verbrauch_art === "sensor") {
      const zahlen = this._entities((id) => (id.startsWith("sensor.") || id.startsWith("input_number.")) && !Number.isNaN(Number(this._hass.states[id].state)));
      v = zeile("Sensor", `${feld("s_entity", "text", ' list="pm-sensoren" placeholder="z. B. sensor.…_insulin_heute"')}<datalist id="pm-sensoren">${zahlen.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>`)
        + zeile("Der Sensor zeigt", sel("s_modus", [["tag", "die Menge des Tages (beginnt täglich bei 0)"], ["schnitt", "den Durchschnitt pro Tag"]]), w.ohne_bestand ? "nur als Angabe – nicht bestandsgeführt, es wird nichts abgebucht" : "abgebucht wird nach Tagesende")
        + zeile("Zuschlag", `<span class="formzeile">${feld("s_zuschlag", "text", ' inputmode="decimal" placeholder="0"')}<span class="dezent">% (Füllen, Priming, Verwurf)</span></span>`);
    } else {
      v = w.ohne_bestand ? `<div class="dezent">Nach Bedarf – ohne Bestand.${w.art === "medikament" ? " „Eingenommen“ hält eine Einnahme als Vermerk fest." : ""}</div>` : `<div class="dezent">Nur von Hand („${w.art === "medikament" ? "Eingenommen" : "Verbraucht"}“). Die Reichweite schätzt die Karte aus dem Verlauf – oder ein Mindestbestand löst „nachbestellen“ aus.</div>`;
    }
    const nurPzn = !e.id && d.assistent; // ab 1.4: neuer Artikel nur mit PZN – Claude schlägt den Rest nach
    const bestandEnt = this._entities((id) => id.startsWith("sensor.") && !Number.isNaN(Number(this._hass.states[id].state)));
    return `<div class="edit" data-anker="edit">
      <div class="unterkopf zeile"><ha-icon icon="mdi:pill"></ha-icon><b>${e.id ? "Artikel bearbeiten" : "Neuer Artikel"}</b><button class="rund" data-aktion="edit-zu" title="Schließen"><ha-icon icon="mdi:close"></ha-icon></button></div>
      ${nurPzn ? zeile("PZN", feld("pzn", "text", ' inputmode="numeric" placeholder="8 Ziffern von der Packung"'), "") + zeile("EAN", feld("ean", "text", ' inputmode="numeric" placeholder="Ziffern unter dem Strichcode"'), "<b>Nur PZN oder EAN eintragen und speichern reicht:</b> Claude sucht Bezeichnung, Packungsgröße, Wirkstoff, Stärke und Anwendungsgebiet im Internet und trägt sie ein. Den Einnahmeplan ergänzt du danach.") : ""}
      ${zeile("Name", feld("name", "text", ` placeholder="${nurPzn ? "leer lassen, wenn du PZN oder EAN einträgst" : "mit Stärke, z. B. Beispielin 5 mg"}"`))}
      ${zeile("Person", sel("person", personen), "je Person ein eigener Bestand")}
      ${zeile("Kategorie", sel("art", kategorien))}
      ${zeile("Einheit", `${feld("einheit", "text", ' list="pm-einheiten"')}<datalist id="pm-einheiten">${(d.einheiten || []).map((x) => `<option value="${esc(x)}">`).join("")}</datalist>`)}
      ${zeile("Bestand", `<label class="schalter"><input type="checkbox" data-feld="e:ohne_bestand"${w.ohne_bestand ? " checked" : ""}>Nicht bestandsgeführt</label>`, w.ohne_bestand ? "Der Artikel steht in der Liste, aber ohne Bestand: keine Zahlen, kein Plus und Minus, keine Meldung zum Nachbestellen. Einnahmeplan, Erinnerungen und „Gewechselt“ laufen weiter. Haken wieder raus, und alles geht wie vorher – der alte Bestand ist noch da." : "anhaken für Artikel, die du nur in der Liste haben willst, ohne den Bestand zu zählen")}
      ${zeile("Packungsgröße", `<span class="formzeile">${feld("packung", "text", ' inputmode="decimal"')}<span class="dezent">${esc(w.einheit)} je Packung</span></span>`)}
      ${zeile("Packung besteht aus", `<span class="formzeile">${feld("teil_anzahl", "text", ' inputmode="decimal" placeholder="–"')}<select class="feld" data-feld="e:teil_name" data-pebs-az data-pebs-aw-neu data-pebs-aw-schmal aria-label="Woraus die Packung besteht">${[...new Set([...Object.keys(d.teil_namen || { Stück: "Stück" }), w.teil_name].filter(Boolean))].map((x) => `<option value="${esc(x)}"${x === w.teil_name ? " selected" : ""}>${esc(x)}</option>`).join("")}</select><span class="dezent">zu je</span>${feld("teil", "text", ' inputmode="decimal" placeholder="–"')}<span class="dezent">${esc(w.einheit)}</span><button type="button" class="link teil-um" data-aktion="teil-um" title="Diesen Namen bei allen Artikeln ändern, die ihn tragen">${w.teil_um ? "Umbenennen zuklappen" : "„" + esc(w.teil_name || "Stück") + "“ umbenennen …"}</button></span>${w.teil_um ? `<span class="formzeile teil-um-zeile"><span class="dezent">Neuer Name:</span><input class="feld" type="text" maxlength="24" data-feld="e:teil_neu" value="${esc(w.teil_neu ?? w.teil_name ?? "")}" placeholder="z. B. Kartusche(n)"><button type="button" class="knopf klein" data-aktion="teil-um-ok">Für alle Artikel ändern</button></span><span class="dezent teil-um-info">Gilt sofort für alle Artikel mit „${esc(w.teil_name || "Stück")}“. Einzahl und Mehrzahl in einem: „Kartusche(n)“ ergibt „1 Kartusche“ und „3 Kartuschen“.</span>` : ""}`, "Nur ausfüllen, wenn die Packung aus mehreren Teilen besteht – zum Beispiel 5 Flaschen zu je 10 ml. Dann trägst du bei „Zugang“ und „Gezählt“ Packungen und Flaschen ein, gerechnet wird weiter in " + esc(w.einheit || "der Einheit") + "; die Packungsgröße oben ergibt sich aus Anzahl × Inhalt. Beides lässt sich hier jederzeit ändern – der Bestand bleibt dabei, wie er ist. Leer = nicht unterteilt.")}
      ${w.art === "insulin" ? zeile("Konzentration", `<span class="formzeile">${feld("konzentration", "text", ' inputmode="decimal" placeholder="100"')}<span class="dezent">IE je ml (U100 = 100) – für Rezepte in ml</span></span>`) : ""}
      ${e.id || w.ohne_bestand ? "" : zeile("Bestand jetzt", `<span class="formzeile">${feld("bestand", "text", ' inputmode="decimal" placeholder="0"')}<span class="dezent">${esc(w.einheit)}</span></span>`, nurPzn ? "nur mit PZN oder EAN: leer = eine volle Packung, 0 = noch keine" : "")}
      ${zeile("Verbrauch", sel("verbrauch_art", verbrauch))}
      ${v}
      ${w.art === "medikament" ? zeile("Grund der Einnahme", this._grundWahl("e:grund", w.grund, !!w.grund_neu), "optional – für vorübergehende Einnahme, z. B. Antibiotikum oder Schmerzmittel. Gilt ab dem Datum „Ab“, sonst ab heute.") : ""}
      ${zeile("", `<label class="schalter"><input type="checkbox" data-feld="e:erinnern"${w.erinnern ? " checked" : ""}>Push zur Einnahmezeit bzw. beim Wechsel</label>`)}
      <details class="mehr" data-anker="edit-mehr"${this._editMehr ? " open" : ""}><summary data-aktion="edit-mehr">Mehr: Nachbestellen, ${nurPzn ? "" : "PZN, EAN, "}Verfall, Wirkstoff, Bestand aus Sensor …</summary>
        ${w.ohne_bestand ? `<div class="dezent">Vorlauf, Mindestbestand und „Bestand aus Sensor“ gelten nur für bestandsgeführte Artikel – deine Angaben bleiben gespeichert.</div>` : zeile("Vorlauf", `<span class="formzeile">${feld("vorlauf", "text", ' inputmode="numeric" placeholder="Standard"')}<span class="dezent">Tage vor dem Ende nachbestellen</span></span>`)
          + zeile("Mindestbestand", `<span class="formzeile">${feld("mindestbestand", "text", ' inputmode="decimal"')}<span class="dezent">${esc(w.einheit)} – darunter immer nachbestellen</span></span>`)}
        ${nurPzn ? "" : zeile("PZN", feld("pzn", "text", ' inputmode="numeric" placeholder="8 Ziffern, mehrere mit Komma"')) + zeile("EAN", feld("ean", "text", ' inputmode="numeric" placeholder="Ziffern unter dem Strichcode, mehrere mit Komma"'))}
        ${zeile("Verfall", feld("verfall", "date"))}
        ${zeile("Wirkstoff", feld("wirkstoff"))}
        ${zeile("Stärke", feld("staerke", "text", ' placeholder="z. B. 5 mg"'))}
        ${zeile("Anwendungsgebiet", feld("zweck"))}
        ${w.ohne_bestand ? "" : zeile("Bestand aus Sensor", `${feld("bestand_entity", "text", ' list="pm-bestand" placeholder="optional, z. B. sensor.dexcom_bestand"')}<datalist id="pm-bestand">${bestandEnt.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>`, "dann nur anzeigen – gebucht wird in der anderen Integration")}
        ${zeile("Notiz", `<textarea class="feld" rows="2" data-feld="e:notiz">${esc(w.notiz)}</textarea>`)}
      </details>
      <div class="knoepfe"><button class="knopf" data-aktion="edit-speichern"><ha-icon icon="mdi:content-save"></ha-icon>Speichern</button><button class="knopf flach" data-aktion="edit-zu">Abbrechen</button></div>
    </div>`;
  }

  /* Welche Artikel zählen für den Mindestabstand? Gleicher Wirkstoff, gleiche Person (wie logik.gleicher_wirkstoff). */
  _abstandText(id, w) {
    const wirkstoff = String(w.wirkstoff || "").trim().toLowerCase();
    if (!wirkstoff) return "Zählt ab der vorigen Einnahme dieses Artikels. Mit eingetragenem Wirkstoff (unter „Mehr“) zählen auch andere Stärken und Hersteller mit.";
    const andere = this._artikel().filter((a) => a.id !== id && !a.pausiert && (a.person || "") === (w.person || "") && String(a.wirkstoff || "").trim().toLowerCase() === wirkstoff);
    return `Zählt ab der vorigen Einnahme mit dem Wirkstoff ${esc(w.wirkstoff)}${andere.length ? `: auch ${esc(andere.map((a) => a.name).join(", "))}` : ""}. Bei zu kurzem Abstand rückt die Einnahme nach hinten.`;
  }

  _editDaten() {
    const e = this._edit;
    const w = e.werte;
    const verbrauch = { art: w.verbrauch_art };
    if (w.verbrauch_art === "plan") verbrauch.plan = e.plan.map((z) => ({ zeit: z.zeit, menge: zahlLesen(z.menge), tage: z.tage }));
    if (w.verbrauch_art === "taeglich") verbrauch.menge = zahlLesen(w.v_menge);
    if (w.verbrauch_art === "intervall") Object.assign(verbrauch, { tage: zahlLesen(w.i_tage), menge: zahlLesen(w.i_menge) || 1, automatisch: !!w.i_automatisch, ende_entity: w.i_ende.trim(), wechsel_entity: (w.i_wechsel || "").trim() });
    if (w.verbrauch_art === "folge") Object.assign(verbrauch, { artikel: w.f_artikel, menge: zahlLesen(w.f_menge), rest_weg: !!w.f_rest });
    if (w.verbrauch_art === "sensor") Object.assign(verbrauch, { entity: w.s_entity.trim(), modus: w.s_modus, zuschlag: zahlLesen(w.s_zuschlag) || 0 });
    const daten = {
      name: w.name, person: w.person, art: w.art, einheit: w.einheit, packung: zahlLesen(w.teil) && zahlLesen(w.teil_anzahl) ? rund3(zahlLesen(w.teil) * zahlLesen(w.teil_anzahl)) : zahlLesen(w.packung), teil: zahlLesen(w.teil), teil_name: w.teil_name || "", konzentration: zahlLesen(w.konzentration),
      verbrauch, ab: w.ab, bis: w.bis, abstand_h: String(w.abstand_h).trim() && zahlLesen(w.abstand_h) === null ? w.abstand_h : zahlLesen(w.abstand_h), schlaf_h: String(w.schlaf_h).trim() && zahlLesen(w.schlaf_h) === null ? w.schlaf_h : zahlLesen(w.schlaf_h), erinnern: !!w.erinnern, vorlauf: zahlLesen(w.vorlauf), mindestbestand: zahlLesen(w.mindestbestand),
      pzn: w.pzn, ean: w.ean, verfall: w.verfall, wirkstoff: w.wirkstoff, staerke: w.staerke, zweck: w.zweck, grund: w.grund, notiz: w.notiz, bestand_entity: w.bestand_entity.trim(), ohne_bestand: !!w.ohne_bestand,
    };
    if (w.verbrauch_art === "intervall" && w.letzter_wechsel) daten.letzter_wechsel = w.letzter_wechsel;
    if (!e.id) daten.bestand = w.ohne_bestand ? 0 : zahlLesen(w.bestand);
    return daten;
  }

  _editFeld(k, wert) {
    const w = this._edit.werte;
    if (k === "grund_wahl") {
      w.grund_neu = wert === GRUND_NEU;
      w.grund = w.grund_neu ? "" : wert;
      this._render();
      if (w.grund_neu) this.shadowRoot.querySelector('[data-feld="e:grund"]')?.focus();
      return;
    }
    w[k] = wert;
    if (k === "teil" || k === "teil_anzahl" || k === "packung") { // ab 1.22: Anzahl × Inhalt = Packungsgröße, ohne Neuzeichnen
      const setze = (feld, x) => { w[feld] = x; const el = this.shadowRoot.querySelector(`[data-feld="e:${feld}"]`); if (el) el.value = x; };
      const teil = zahlLesen(w.teil), anzahl = zahlLesen(w.teil_anzahl), packung = zahlLesen(w.packung);
      if (k !== "packung" && teil && anzahl) setze("packung", zahlText(rund3(teil * anzahl)));
      else if (k !== "teil_anzahl" && teil && packung) setze("teil_anzahl", zahlText(rund3(packung / teil)));
      return;
    }
    if (k === "art") {
      const kat = (this._d.kategorien || []).find((x) => x.id === wert) || {};
      if (!w.einheit || w.einheit === this._edit.standard) { w.einheit = kat.einheit || w.einheit; this._edit.standard = w.einheit; }
      if (!this._edit.id) { w.verbrauch_art = kat.verbrauch || w.verbrauch_art; if (kat.tage) w.i_tage = String(kat.tage); }
      this._render();
    } else if (k === "verbrauch_art" || k === "ohne_bestand") {
      this._render();
    }
  }

  // ------------------------------------------------------------------ Ereignisse

  _eingabe(ev, change) {
    const el = ev.target;
    const f = el?.dataset?.feld;
    if (!f) return;
    const wert = el.type === "checkbox" ? el.checked : el.value;
    if (f === "foto") { if (change) this._fotoGewaehlt(el); return; }
    if (f.startsWith("e:")) { if (this._edit) { if (el.tagName === "SELECT" && !change) return; this._editFeld(f.slice(2), wert); } return; }
    if (f.startsWith("p:")) {
      const [, i, k] = f.split(":");
      if (this._edit?.plan[Number(i)]) this._edit.plan[Number(i)][k] = wert;
      return;
    }
    if (f === "bsuche") {
      this._bSuche = wert;
      const liste = this.shadowRoot.querySelector(".bestand-liste");
      if (liste) liste.innerHTML = this._bestandListe();
      return;
    }
    if (f === "bsort") { if (change) { this._bSort = wert; this._render(); } return; }
    if (f === "suche") {
      this._suche = wert;
      const liste = this.shadowRoot.querySelector(".verlauf-liste");
      if (liste) liste.innerHTML = this._verlaufListe();
      return;
    }
    if (f.startsWith("einst:")) { if (change) this._einstellung(f.slice(6), el); return; }
    if (f.startsWith("u:")) {
      const u = this._urlaubForm;
      if (!u) return;
      const k = f.slice(2);
      if (k.startsWith("z:")) u.zeiten[k.slice(2)] = wert;
      else u[k] = wert;
      const ende = this.shadowRoot.querySelector(".u-ende"); // ohne Neuzeichnen: sonst ginge der Tipp auf „Speichern“ verloren
      if (ende) ende.textContent = this._urlaubEnde(u);
      return;
    }
    if (f === "planzeit") { if (this._planForm) this._planForm.zeit = wert; return; }
    if (f === "einnahmezeit") { if (this._zeitForm) this._zeitForm.zeit = wert; return; }
    if (f === "wechselzeit") { if (this._wForm) this._wForm.zeit = wert; return; }
    if (f.startsWith("vf:")) { // ab 1.41: Zeile im Verlauf
      const v = this._vForm;
      if (!v) return;
      const k = f.slice(3);
      if (k === "grund_wahl") {
        if (!change) return;
        v.grundNeu = wert === GRUND_NEU;
        v.w.grund = v.grundNeu ? "" : wert;
        this._render();
        if (v.grundNeu) this.shadowRoot.querySelector('[data-feld="vf:grund"]')?.focus();
        return;
      }
      v.w[k] = wert;
      if (k === "zeit" && v.w.zu !== v.a.zu) { // eigene Zeit statt der des Wechsels – ohne Neuzeichnen
        v.w.zu = v.a.zu;
        this.shadowRoot.querySelectorAll('[data-aktion="eintrag-zu"]').forEach((x) => x.classList.toggle("an", x.dataset.id === v.w.zu));
      }
      return;
    }
    if (f === "v_am" && this._form.v_zu) {
      this._form.v_zu = "";
      this.shadowRoot.querySelectorAll('[data-aktion="verbraucht-zu"]').forEach((x) => x.classList.remove("an"));
    }
    if (f === "v_grund_wahl") {
      if (!change) return;
      this._form.v_grund_neu = wert === GRUND_NEU;
      this._form.v_grund = this._form.v_grund_neu ? "" : wert;
      this._render();
      if (this._form.v_grund_neu) this.shadowRoot.querySelector('[data-feld="v_grund"]')?.focus();
      return;
    }
    this._form[f] = wert;
    if (el.dataset.summe) { // ab 1.22: Summe ohne Neuzeichnen – sonst ginge der Tipp auf „Buchen“ verloren
      const a = this._artikel().find((x) => x.id === el.dataset.summe);
      const aus = this.shadowRoot.querySelector(`[data-summe-aus="${el.dataset.summe}"]`);
      if (a && aus) aus.textContent = this._summeText(a, f[0]);
      return;
    }
    if (change && (f === "scan_artikel" || f.endsWith(":artikel"))) {
      if (f.endsWith(":artikel")) delete this._form[f.replace(":artikel", ":menge")];
      this._render();
    }
  }

  async _einstellung(k, el) {
    let wert;
    if (k === "notify") {
      wert = [...this.shadowRoot.querySelectorAll('input[data-feld="einst:notify"]')].filter((x) => x.checked).map((x) => x.value);
    } else if (el.type === "checkbox") {
      wert = el.checked;
    } else if (el.type === "number") {
      wert = Number(el.value);
    } else {
      wert = el.value;
    }
    try {
      const r = await this._dienst("einstellungen", { [k]: wert });
      this._meldung(r.ok ? "Gespeichert." : r.fehler || "Nicht gespeichert.", !r.ok);
    } catch (err) {
      this._meldung(err?.message || String(err), true);
    }
    await this._laden();
  }

  _klick(ev) {
    const el = ev.target.closest?.("[data-aktion]");
    if (!el || el.disabled) return;
    const a = el.dataset.aktion;
    if (a === "nichts") return; // Inhalt eines aufgeklappten Bereichs – Felder (z. B. Datum) sollen normal reagieren
    if (el.tagName === "SUMMARY") {
      // Aufklappen selbst übernimmt der Browser; nur den Zustand merken
      if (a === "gestern") this._gesternAuf = !el.parentElement.open;
      if (a === "demnaechst") this._demnaechstAuf = !el.parentElement.open;
      if (a === "block") { // selbst neu zeichnen: „Als Standard“ erscheint nur, wenn es vom Standard abweicht
        ev.preventDefault();
        const offen = !el.parentElement.open;
        const [art, person] = [el.dataset.block, el.dataset.person];
        this._bloecke.set(`${art}:${person}`, offen);
        const x = this._a(this._auf);
        if (!offen && x && bestandBlock(x) === art && (x.person || "-") === person) this._auf = null; // sonst bliebe die Gruppe offen
        this._render();
      }
      if (a === "edit-mehr") this._editMehr = !el.parentElement.open;
      return;
    }
    ev.preventDefault();
    this._aktion(a, el).catch((err) => { this._meldung(err?.message || String(err), true); this._render(); });
  }

  /* Dienst mit Rückmeldung am Knopf; ok → neu laden. */
  async _mitKnopf(el, name, daten, texte = {}, danach = null) {
    let antwort = null;
    await this._sp.speichern(el, async () => {
      antwort = await this._dienst(name, daten);
      if (!antwort.ok) return antwort.fehler || false;
      return true;
    }, texte);
    if (antwort?.ok) {
      if (danach) danach(antwort);
      if (antwort.hinweis) this._meldung(antwort.hinweis);
      await this._laden();
    }
    return antwort;
  }

  async _aktion(a, el) {
    const id = el.dataset.id;
    const art = id ? this._a(id) : null;
    switch (a) {
      case "tab":
        if (el.dataset.wert === "einstellungen") { PebsLeiste.oeffnen(this, "einst"); PebsPosition.zeigen(this.shadowRoot.getElementById("pl"), { ganz: false }); return; }
        this._tab = el.dataset.wert;
        this._vForm = null;
        this._render();
        if (this._tab === "verlauf" && this._verlaufArt === "einnahmen") await this._protLaden();
        return;
      case "person": this._person = el.dataset.wert; this._render(); return;
      case "laden":
        return PebsAktualisieren.anbinden(this.shadowRoot).aktualisieren(el, async () => { await this._laden(); return this._fehler || true; });
      case "auf":
        this._auf = this._auf === id ? null : id;
        this._formAuf = null;
        this._render();
        return;
      case "neu":
        this._edit = this._neuWerte();
        this._editMehr = false;
        this._render();
        this.shadowRoot.querySelector('[data-feld="e:name"]')?.focus();
        return;
      case "bearbeiten":
        this._edit = this._bearbeitenWerte(art);
        this._edit.anfang = this._editDaten(); // ab 1.8.2: gespeichert wird nur, was hier geändert wurde
        this._editMehr = false;
        this._render();
        PebsPosition.zeigen(this.shadowRoot.querySelector(".edit"));
        return;
      case "edit-zu": this._edit = null; this._render(); return;
      case "urlaub-neu": {
        const morgen = new Date(`${heuteIso()}T12:00:00Z`);
        this._urlaubForm = { id: "", person: el.dataset.person, laeuft: false, von: heuteIso(), art: "bis", bis: "", tage: "7", zeiten: {}, schlaf: "" };
        if (new Date().getHours() >= 20) { morgen.setUTCDate(morgen.getUTCDate() + 1); this._urlaubForm.von = morgen.toISOString().slice(0, 10); }
        this._render();
        PebsPosition.zeigen(this.shadowRoot.querySelector(".u-form"), { ganz: true });
        return;
      }
      case "urlaub-aendern": {
        const u = (this._d.urlaub || []).find((x) => x.id === id);
        if (!u) return;
        this._urlaubForm = { id: u.id, person: u.person || "-", laeuft: u.laeuft, von: u.von, art: "bis", bis: u.bis, tage: String(tageBis(u.bis) - tageBis(u.von) + 1), zeiten: { ...u.zeiten }, schlaf: u.schlafenszeit || "" };
        this._render();
        PebsPosition.zeigen(this.shadowRoot.querySelector(".u-form"), { ganz: true });
        return;
      }
      case "urlaub-art": if (this._urlaubForm) this._urlaubForm.art = el.dataset.wert; this._render(); return;
      case "urlaub-zu": this._urlaubForm = null; this._render(); return;
      case "urlaub-beenden": await this._mitKnopf(el, "urlaub", { aktion: "beenden", id }); return;
      case "urlaub-speichern": {
        const u = this._urlaubForm;
        if (!u) return;
        const daten = { aktion: "speichern", von: u.von, zeiten: u.zeiten, schlafenszeit: u.schlaf };
        if (u.id) daten.id = u.id;
        else if (u.person !== "-") daten.person = u.person;
        daten[u.art] = u.art === "tage" ? Number(u.tage) || 0 : u.bis;
        await this._mitKnopf(el, "urlaub", daten, {}, () => { this._urlaubForm = null; });
        return;
      }
      case "plan-tage": this._planTage = el.dataset.wert; this._planForm = null; this._render(); return;
      case "planzeit": {
        const i = Number(el.dataset.i);
        const f = this._planForm;
        const plan = art?.verbrauch?.plan || [];
        this._planForm = (f && f.id === id && f.i === i) || !plan[i] ? null : { id, i, dazu: !!el.dataset.dazu, zeit: plan[i].zeit, stand: JSON.stringify(plan) };
        this._render();
        return;
      }
      case "planzeit-zu": this._planForm = null; this._render(); return;
      case "planzeit-weg":
      case "planzeit-speichern": {
        const f = this._planForm;
        const x = f && this._a(f.id);
        const tage = PLAN_TAGE[this._planTage].tage;
        if (!x || !tage) return;
        const plan = x.verbrauch?.plan || [];
        if (JSON.stringify(plan) !== f.stand) { this._planForm = null; this._meldung("Der Plan wurde inzwischen geändert – bitte noch einmal antippen.", true); this._render(); return; }
        const zeit = a === "planzeit-weg" ? "" : f.zeit;
        if (a === "planzeit-speichern" && !zeit) { this._meldung("Bitte eine Uhrzeit eintragen.", true); this._render(); return; }
        const neu = planAendern(plan, f.i, tage, zeit, f.dazu);
        if (!neu.length) { this._meldung("Das ist die einzige Einnahme im Plan. Zum Aussetzen den Artikel im Bestand pausieren.", true); this._render(); return; }
        await this._mitKnopf(el, "artikel", { aktion: "aendern", id: f.id, verbrauch: { ...x.verbrauch, plan: neu } }, {}, () => { this._planForm = null; });
        return;
      }
      case "plan-dazu": this._edit.plan.push({ zeit: "20:00", menge: "1", tage: [] }); this._render(); return;
      case "plan-weg": this._edit.plan.splice(Number(el.dataset.i), 1); this._render(); return;
      case "wt": {
        const z = this._edit.plan[Number(el.dataset.i)];
        const t = Number(el.dataset.wert);
        z.tage = z.tage.includes(t) ? z.tage.filter((x) => x !== t) : [...z.tage, t].sort();
        this._render();
        return;
      }
      case "block-standard": {
        const art = el.dataset.block;
        const neu = { ...this._blockStandard, [art]: el.dataset.wert === "1" };
        await this._hass.callWS({ type: "frontend/set_user_data", key: BLOCK_SPEICHER, value: neu });
        this._blockStandard = neu;
        this._meldung(`Gespeichert: „${BLOECKE[art][0]}“ ist künftig ${neu[art] ? "aufgeklappt" : "zugeklappt"}.`);
        this._render();
        return;
      }
      case "edit-speichern": {
        const e = this._edit;
        const daten = { aktion: e.id ? "aendern" : "anlegen", ...(e.id ? { id: e.id } : {}), ...this._editDaten() };
        // Unverändertes nicht mitschicken – sonst überschriebe das offene Formular, was Claude inzwischen eingetragen hat
        if (e.id && e.anfang) for (const k of Object.keys(e.anfang)) if (JSON.stringify(daten[k]) === JSON.stringify(e.anfang[k])) delete daten[k];
        // Nur PZN oder EAN: der vorgegebene Einnahmeplan (08:00, 1 Tablette) gilt nicht – er wäre geraten und bucht ab
        if (!e.id && !String(daten.name || "").trim() && `${daten.pzn || ""}${daten.ean || ""}`.trim() && daten.verbrauch.art === "plan"
          && JSON.stringify(e.plan) === JSON.stringify(this._neuWerte().plan)) daten.verbrauch = { art: "bedarf" };
        const r = await this._mitKnopf(el, "artikel", daten, {}, (antwort) => {
          this._edit = null;
          this._auf = antwort.id;
          this._tab = "bestand";
          if (e.nachPruefen) this._form[`pr:${e.nachPruefen}:artikel`] = antwort.id;
          if (e.nachScan && this._scan) { this._form.scan_artikel = antwort.id; }
        });
        if (r?.ok && r.hinweise?.length) this._meldung(r.hinweise.join(" "));
        if (r?.ok && this._edit === null && (daten.aktion === "anlegen") && this._d) {
          const p = Object.keys(this._form).find((k) => k.endsWith(":artikel") && this._form[k] === r.id);
          if (p) this._tab = "heute";
          this._render();
        }
        return;
      }
      case "form": {
        const wert = el.dataset.wert;
        this._formAuf = this._formAuf?.id === id && this._formAuf.art === wert ? null : { art: wert, id };
        for (const k of ["z_pack", "z_teile", "z_menge", "z_verfall", "b_pack", "b_teile", "b_menge", "v_menge", "v_um", "v_grund", "v_grund_neu"]) delete this._form[k];
        if (wert === "kopieren") this._form.k_person = (this._d.personen || []).find((p) => p.id !== art.person)?.id || "-";
        this._render();
        return;
      }
      case "form-zu": this._formAuf = null; this._render(); return;
      case "zugang": {
        const menge = zahlLesen(this._form.z_menge);
        const daten = { artikel: id, art: "zugang", verfall: this._form.z_verfall || "" };
        if (art.teil) { // ab 1.22: Packungen + Teilstücke + einzeln zählen zusammen
          const [pack, teile, einzeln] = this._summeWerte(art, "z");
          if (!teilSumme(art, art.packung ? pack : "", teile, einzeln)) { this._meldung("Bitte Packungen, " + teilWort(art) + " oder die Menge eintragen.", true); return; }
          Object.assign(daten, { packungen: art.packung ? zahlLesen(pack) || 0 : 0, teile: zahlLesen(teile) || 0, menge: zahlLesen(einzeln) || 0 });
        } else if (menge) daten.menge = menge; else daten.packungen = zahlLesen(this._form.z_pack ?? "1") || 1;
        await this._mitKnopf(el, "buchen", daten, { ok: "✓ Gebucht" }, () => { this._formAuf = null; });
        return;
      }
      case "gezaehlt":
        if (art.teil) { // ab 1.22: gezählt in Packungen und Teilstücken
          const [pack, teile, rest] = this._summeWerte(art, "b");
          if (teilSumme(art, art.packung ? pack : "", teile, rest) === null) { this._meldung("Bitte nur Zahlen eintragen.", true); return; }
          await this._mitKnopf(el, "buchen", { artikel: id, art: "bestand", packungen: art.packung ? zahlLesen(pack) || 0 : 0, teile: zahlLesen(teile) || 0, menge: zahlLesen(rest) || 0 }, { ok: "✓ Übernommen" }, () => { this._formAuf = null; });
          return;
        }
        await this._mitKnopf(el, "buchen", { artikel: id, art: "bestand", menge: zahlLesen(this._form.b_menge ?? art.bestand) }, { ok: "✓ Übernommen" }, () => { this._formAuf = null; });
        return;
      case "verbraucht":
        await this._mitKnopf(el, "buchen", { artikel: id, art: "verbraucht", menge: zahlLesen(this._form.v_menge ?? (art.verbrauch?.art === "folge" ? art.verbrauch.menge : "1")) || 1,
          ...(this._form.v_zu ? { zu: this._form.v_zu } : this._form.v_am ? { am: this._form.v_am } : {}) }, { ok: "✓ Abgebucht" }, () => { this._formAuf = null; this._form.v_zu = ""; this._form.v_am = undefined; });
        return;
      case "verbraucht-zu": // Tag und Uhrzeit eines Wechsels übernehmen
        this._form.v_zu = this._form.v_zu === id ? "" : id;
        this._form.v_am = this._form.v_zu ? lokalZeit(el.dataset.zeit) : undefined;
        this._render();
        return;
      case "eintrag": {
        const zeile = el.dataset.zeile;
        if (this._vForm?.zeile === zeile) { this._vForm = null; this._render(); return; }
        const kennung = zeile.slice(2);
        const x = zeile.startsWith("p:") ? (this._prot.daten?.eintraege || []).find((y) => y.key === kennung) : (this._d.buchungen || []).find((y) => y.id === kennung);
        if (!x) return;
        const angaben = this._eintragAngaben(x);
        this._vForm = { zeile, a: angaben, w: { ...angaben }, grundNeu: false, loeschen: false };
        this._render();
        PebsPosition.zeigen(this.shadowRoot.querySelector(".v-form"), { ganz: true });
        return;
      }
      case "eintrag-status":
        if (this._vForm) { this._vForm.w.status = el.dataset.wert; this._render(); }
        return;
      case "eintrag-zu": {
        const v = this._vForm;
        if (!v) return;
        const weg = v.w.zu === id && v.a.zu !== id;
        v.w.zu = weg ? v.a.zu : id;
        v.w.zeit = weg ? v.a.zeit : lokalZeit(el.dataset.zeit);
        this._render();
        return;
      }
      case "eintrag-loeschen":
      case "eintrag-doch":
        if (this._vForm) { this._vForm.loeschen = a === "eintrag-loeschen"; this._render(); }
        return;
      case "eintrag-speichern":
      case "eintrag-weg": {
        const v = this._vForm;
        if (!v) return;
        const daten = a === "eintrag-weg" ? { eintrag: v.a.k, loeschen: true } : this._eintragDaten();
        if (!daten) { this._vForm = null; this._render(); this._hinweisUnten("Nichts geändert."); return; }
        const r = await this._mitKnopf(el, "eintrag_aendern", daten, { ok: a === "eintrag-weg" ? "✓ Gelöscht" : "✓ Gespeichert" }, (antwort) => {
          this._vForm = null;
          this._hinweisUnten(antwort.hinweis);
          antwort.hinweis = "";
        });
        if (r?.ok) {
          if (this._tab === "verlauf" && this._verlaufArt === "einnahmen") await this._protLaden();
          this._eintragZeigen(v.zeile);
        }
        return;
      }
      case "kopieren": {
        const person = this._form.k_person === "-" ? "" : this._form.k_person;
        await this._mitKnopf(el, "artikel", { aktion: "kopieren", id, person }, { ok: "✓ Angelegt" }, (r) => { this._formAuf = null; this._auf = r.id; this._meldung("Angelegt – Bestand 0: „+ Zugang“ oder „Gezählt“ eintragen."); });
        return;
      }
      case "entfernen":
        await this._mitKnopf(el, "artikel", { aktion: "entfernen", id }, { ok: "✓ Entfernt" }, () => { this._formAuf = null; this._auf = null; });
        return;
      case "teil-um":
        if (this._edit) { const w = this._edit.werte; w.teil_um = !w.teil_um; w.teil_neu = w.teil_name || "Stück"; this._render(); if (w.teil_um) this.shadowRoot.querySelector('[data-feld="e:teil_neu"]')?.focus(); }
        return;
      case "teil-um-ok": {
        if (!this._edit) return;
        const w = this._edit.werte, von = w.teil_name || "Stück", nach = String(w.teil_neu || "").trim();
        if (!nach || nach === von) { this._meldung("Bitte einen anderen Namen eintragen.", true); return; }
        const r = await this._mitKnopf(el, "einstellungen", { teil_von: von, teil_nach: nach }, { ok: "✓ Umbenannt" }, () => {
          w.teil_name = nach; w.teil_um = false; w.teil_neu = "";
          if (this._edit.anfang) this._edit.anfang.teil_name = nach; // schon gespeichert – zählt nicht als Änderung des Formulars
        });
        return r;
      }
      case "ohne-bestand":
        await this._mitKnopf(el, "artikel", { aktion: "aendern", id, ohne_bestand: el.dataset.wert === "1" }, { ok: el.dataset.wert === "1" ? "✓ Ohne Bestand" : "✓ Bestand wird geführt" }, () => { this._formAuf = null; });
        return;
      case "pause":
        await this._mitKnopf(el, "artikel", { aktion: el.dataset.wert, id }, { ok: el.dataset.wert === "pausieren" ? "✓ Pausiert" : "✓ Fortgesetzt" });
        return;
      case "bestellt":
        await this._mitKnopf(el, "bestellt", { artikel: id, bestellt: el.dataset.wert === "1" }, { ok: "✓ Gespeichert" });
        return;
      case "wechsel":
        await this._mitKnopf(el, "wechsel", { artikel: id }, { ok: "✓ Eingetragen" });
        return;
      case "nb-zugang":
        // ab 1.40.0: der Artikel mit dem Formular „Zugang“ öffnet sich gleich hier, ohne Sprung in den Reiter „Bestand“
        this._auf = id;
        this._formAuf = { art: "zugang", id };
        PebsEinblenden.fuer(this).umschalten(el, () => { const a = this._a(id); return a ? this._artikelHtml(a) : ""; });
        return;
      case "einnahme": {
        const status = el.dataset.wert;
        const daten = { keys: el.dataset.keys.split(","), status, ...(el.dataset.um ? { um: el.dataset.um } : {}) };
        const ok = { nicht: "✓ Nicht genommen", zuruecksetzen: "✓ Eingeplant" }[status] || "✓ Genommen";
        await this._mitKnopf(el, "einnahme", daten, { laeuft: "…", ok }, () => { this._zeitForm = null; this._gruppeAuf.clear(); });
        return;
      }
      case "zeit-form": {
        const k = el.dataset.k;
        if (this._zeitForm?.k === k) { this._zeitForm = null; this._render(); return; }
        const keys = el.dataset.keys.split(",");
        const x = (this._d.heute || []).find((y) => y.key === keys[0]) || {};
        // Vorgabe: gespeicherte Zeit, sonst jetzt; bei gestern die geplante
        this._zeitForm = { k, keys, zeit: x.um ? uhr(x.um) : x.datum === heuteIso() ? uhr(new Date()) : x.zeit || "" };
        this._render();
        const feld = this.shadowRoot.querySelector('[data-feld="einnahmezeit"]');
        if (feld) { feld.focus({ preventScroll: true }); PebsPosition.zeigen(feld.closest(".e-zeitform"), { ganz: true }); }
        return;
      }
      case "zeit-zu": this._zeitForm = null; this._render(); return;
      case "wzeit-form": {
        const k = el.dataset.k;
        if (this._wForm?.k === k) { this._wForm = null; this._render(); return; }
        this._wForm = { k, zeit: lokalZeit(el.dataset.zeit || "") };
        this._render();
        const feld = this.shadowRoot.querySelector('[data-feld="wechselzeit"]');
        if (feld) { feld.focus({ preventScroll: true }); PebsPosition.zeigen(feld.closest(".e-zeitform"), { ganz: true }); }
        return;
      }
      case "wzeit-zu":
        this._wForm = null;
        this._render();
        return;
      case "wzeit-speichern": {
        const f = this._wForm;
        if (!f?.zeit) { this._meldung("Bitte Tag und Uhrzeit eintragen.", true); return; }
        await this._mitKnopf(el, "wechsel", { artikel: f.k.slice(2), am: f.zeit }, { ok: "✓ Eingetragen" }, () => { this._wForm = null; });
        return;
      }
      case "zeit-speichern": {
        const f = this._zeitForm;
        if (!f?.zeit) { this._meldung("Bitte eine Uhrzeit eintragen.", true); this._render(); return; }
        await this._mitKnopf(el, "einnahme", { keys: f.keys, status: "genommen", um: f.zeit }, { ok: "✓ Gespeichert" }, () => { this._zeitForm = null; this._gruppeAuf.clear(); });
        return;
      }
      case "gruppe-auf": {
        const k = el.dataset.wert;
        if (!this._gruppeAuf.delete(k)) this._gruppeAuf.add(k);
        this._zeitForm = null;
        this._render();
        return;
      }
      case "eingenommen": {
        const f = this._form;
        const feld = this.shadowRoot.querySelector('[data-feld="v_um"]');
        await this._mitKnopf(el, "buchen", { artikel: id, art: "verbraucht", menge: zahlLesen(f.v_menge ?? "1"), um: f.v_um || feld?.value || "jetzt", grund: f.v_grund ?? art.grund ?? "" }, { ok: "✓ Gespeichert" }, () => { this._formAuf = null; });
        return;
      }
      case "verlauf-art":
        this._verlaufArt = el.dataset.wert;
        this._vForm = null;
        this._render();
        if (this._verlaufArt === "einnahmen") await this._protLaden();
        return;
      case "prot-art":
        this._protArt = el.dataset.wert;
        this._render();
        return;
      case "prot-tage":
        this._prot = { ...this._prot, tage: Number(el.dataset.wert) };
        this._render();
        await this._protLaden();
        return;
      case "grund-weg":
        await this._mitKnopf(el, "einstellungen", { grund_weg: el.dataset.wert }, { laeuft: "…", ok: "✓ Entfernt" });
        return;
      case "cgm-lieferung":
        this._dexcomEl?.pebsLieferungOeffnen?.(id);
        return;
      case "cgm-lieferung-neu":
        this._dexcomEl?.pebsLieferungNeu?.();
        return;
      case "cgm-postfach":
        return PebsAktualisieren.anbinden(this.shadowRoot).aktualisieren(el, async () => {
          const karte = this._dexcomEl;
          if (!karte || typeof karte.pebsPostfachAbrufen !== "function") return "Der CGM-Teil ist noch nicht geladen.";
          const r = await karte.pebsPostfachAbrufen();
          this._cgmPostfachSetzen();
          const m = this.shadowRoot.querySelector("[data-cgm-meldung]");
          if (m) m.textContent = r && r.ok ? r.text : "";
          return r && r.ok ? true : r;
        });
      case "cgm-sensor":
        this._dexcomEl?.pebsSensorOeffnen?.(id);
        return;
      case "cgm-transmitter":
        this._dexcomEl?.pebsTransmitterOeffnen?.(id);
        return;
      case "cgm-sensor-neu":
        this._dexcomEl?.pebsSensorNeu?.();
        return;
      case "cgm-alle": {
        this._cgmAlle = !this._cgmAlle;
        const sens = this.shadowRoot.querySelector(".cgm-sensoren");
        if (sens) sens.innerHTML = this._cgmSensorenInnen();
        return;
      }
      case "reiter-hier": { // ab 1.40.0: „… nachbestellen“ und „Rezepte zuordnen“ in der Kopfzeile öffnen die Liste gleich darunter
        const wert = el.dataset.wert;
        PebsEinblenden.fuer(this).umschalten(el, () => (wert === "heute" ? this._pruefenHtml() : this._nachbestellenHtml()));
        return;
      }
      case "cgm-lieferungen":
        PebsEinblenden.fuer(this).umschalten(el, () => `<div class="buchungen">${this._cgmLieferungen().filter((x) => this._personPasst(x.person)).map((x) => this._cgmLieferungHtml(x)).join("") || `<div class="leer klein">Keine Lieferungen.</div>`}</div>`);
        return;
      case "verlauf-artikel":
        PebsEinblenden.fuer(this).umschalten(el, () => `<div class="buchungen">${(this._d.buchungen || []).filter((b) => (b.artikel ? b.artikel === id : b.name === art?.name && b.person === art?.person)).slice(0, 200).map((b) => this._buchungHtml(b, true, "a")).join("") || `<div class="leer klein">Keine Buchungen.</div>`}</div>`);
        return;
      case "pruefen-buchen": {
        const daten = { id, aktion: "buchen", artikel: this._form[`pr:${id}:artikel`] ?? (this._d.pruefen.find((p) => p.id === id)?.vorschlag?.artikel || "") };
        const m = zahlLesen(this._form[`pr:${id}:menge`]);
        if (m) daten.menge = m;
        await this._mitKnopf(el, "pruefen", daten, { ok: "✓ Gebucht" }, (r) => this._meldung(r.text || "Gebucht."));
        return;
      }
      case "rezept-berater": {
        const ok = await window.pebsAssistent?.oeffnen?.(this._hass, { ansicht: "entscheiden", ziel: DOMAIN, gruppe: "rezepte", eintrag: id, zurueck: location.pathname + location.search, zurueckText: "Zurück zu Medikamente", herkunft: "peBs Medikamente" });
        if (!ok) this._meldung("Der peBs Assistent ist gerade nicht erreichbar.", true);
        return;
      }
      case "pruefen-weg":
        await this._mitKnopf(el, "pruefen", { id, aktion: "verwerfen" }, { ok: "✓ Verworfen" });
        return;
      case "pruefen-neu": {
        const p = this._d.pruefen.find((x) => x.id === id);
        const personId = (this._d.personen || []).find((x) => p?.fuer && norm(x.name).split(/\s+/)[0] === norm(p.fuer).split(/\s+/)[0])?.id || "";
        this._edit = this._neuWerte({ name: p?.medikament || "", person: personId, pzn: p?.pzn || "" });
        this._edit.nachPruefen = id;
        this._render();
        return;
      }
      case "packungen": { // Vorschläge aus Packungsfotos stehen im peBs Assistenten unter „Zu entscheiden“ (ab 1.4)
        const ok = await window.pebsAssistent?.oeffnen?.(this._hass, { ansicht: "entscheiden", ziel: "pebs_medikamente", gruppe: "packungen", zurueck: location.pathname + location.search, zurueckText: "Zurück zu Medikamente", herkunft: "peBs Medikamente" });
        if (!ok) this._meldung("Die Packungsfotos stehen im peBs Assistenten unter „Zu tun“ › „Zu entscheiden“ – dessen Karte ist hier nicht zu finden.", true);
        return;
      }
      case "scannen":
        this.shadowRoot.querySelector('input[data-feld="foto"]').click();
        return;
      case "scan-zu": this._scan = null; this._render(); return;
      case "scan-pzn": {
        const t = String(this._form.scan_pzn || "").replace(/\D/g, "");
        if (!t) return;
        this._scan = { laeuft: true };
        this._render();
        await this._scanAuswerten(t);
        return;
      }
      case "scan-buchen": {
        const c = this._scan?.code || {};
        const artikelId = id || this._form.scan_artikel;
        if (!artikelId) return;
        const menge = zahlLesen(id ? this._form[`scan_menge:${id}`] : this._form.scan_andere_menge);
        const daten = { artikel: artikelId, art: "zugang", verfall: c.verfall, charge: c.charge, seriennummer: c.seriennummer, pzn: c.pzn, ean: c.gtin };
        const ziel = this._a(artikelId);
        if (menge) daten.menge = menge; else if (ziel?.packung) daten.packungen = 1;
        else { this._meldung("Bitte die Menge eintragen (beim Artikel fehlt die Packungsgröße).", true); this._render(); return; }
        await this._mitKnopf(el, "buchen", daten, { ok: "✓ Gebucht" }, () => { this._scan = null; this._auf = artikelId; this._tab = "bestand"; });
        return;
      }
      case "scan-neu": {
        const c = this._scan?.code || {};
        this._edit = this._neuWerte({ pzn: c.pzn || "", ean: c.pzn ? "" : c.gtin || "", verfall: c.verfall || "" });
        this._edit.nachScan = true;
        this._editMehr = true;
        this._render();
        return;
      }
      case "pzn-nochmal":
        await this._mitKnopf(el, "artikel", { aktion: "nachschlagen", id }, { ok: "✓ Gefragt" }, (r) => this._meldung((r.hinweise || []).join(" ")));
        return;
      case "pzn-ok":
        await this._mitKnopf(el, "artikel", { aktion: "aendern", id }, { ok: "✓ Geprüft" });
        return;
      case "nachschlagen":
        return this._nachschlagen(el, art);
      case "antwort":
        await this._mitKnopf(el, "artikel", { aktion: "antwort", id, text: this._claudeAntwort(art) }, { ok: "✓ Übernommen" }, (r) => this._meldung(`Übernommen: ${(r.uebernommen || []).join(", ")}.`));
        return;
      case "test-push":
        await this._mitKnopf(el, "test_push", {}, { laeuft: "Wird gesendet …", ok: "✓ Gesendet", fehler: "✗ Nicht gesendet" });
        return;
      case "test-alarm":
        await this._mitKnopf(el, "test_push", { alarm: true }, { laeuft: "Wird gesendet …", ok: "✓ Gesendet", fehler: "✗ Nicht gesendet" });
        return;
      default:
    }
  }

  /* Claude (über den peBs Assistenten) Packungsgröße, Wirkstoff, Stärke und Anwendungsgebiet nachschlagen lassen –
   * dieselbe Frage wie „Claude fragen“ im Baustein „Weitergeben“, mit fester Bitte um Zeilen „Name: …“ usw. */
  async _nachschlagen(el, a) {
    const e = { id: `art:${a.id}`, quelle: HERKUNFT, titel: `${a.name}${a.person_name ? ` (${a.person_name})` : ""}` };
    const k = PebsWeitergeben.schluessel(e);
    const kontext = [`Artikel: ${a.name}`, `Kategorie: ${a.kategorie}`, `Einheit: ${a.einheit}`, a.packung && `Packungsgröße bisher: ${mengeText(a.packung, a.einheit)}`,
      (a.pzn || []).length && `PZN: ${a.pzn.join(", ")}`, (a.ean || []).length && `EAN: ${a.ean.join(", ")}`, a.wirkstoff && `Wirkstoff: ${a.wirkstoff}`, a.staerke && `Stärke: ${a.staerke}`].filter(Boolean).join("\n");
    await this._sp.speichern(el, async () => {
      const r = await this._hass.callWS({
        type: "call_service", domain: "pebs_assistent", service: "frage", return_response: true,
        service_data: { herkunft: HERKUNFT, schluessel: k, titel: e.titel.slice(0, 160), kontext, text: this._d.nachschlagen_text, wann: "sofort",
          pfad: `${location.pathname}${location.search}`.slice(0, 300) },
      });
      const antwort = r?.response || {};
      if (!antwort.ok) return antwort.fehler || false;
      PebsWeitergeben.hinweise.set(k, { text: antwort.hinweis || "Gesendet.", zeit: Date.now() });
      await PebsWeitergeben.fragenLaden(this, HERKUNFT, true);
      return true;
    }, { laeuft: "Wird gesendet …", ok: "✓ Gefragt – Antwort folgt unten", fehler: "✗ Nicht gesendet" });
    this._render();
  }

  // ------------------------------------------------------------------ Stil

  _css() {
    const dunkel = this._dunkel;
    return `
      :host { display: block; --ink: var(--primary-text-color, ${dunkel ? "#efefef" : "#191919"}); --ink2: var(--secondary-text-color, ${dunkel ? "#9c9c9c" : "#666666"});
        --rand: ${dunkel ? "rgba(255,255,255,.12)" : "rgba(11,11,11,.10)"}; --akzent: var(--primary-color, #257de0); --wash: ${dunkel ? "rgba(255,255,255,.05)" : "rgba(11,11,11,.03)"};
        --rot: ${dunkel ? "#eb6263" : "#c62828"}; --orange: ${dunkel ? "#f2a66f" : "#b35400"}; --gruen: ${dunkel ? "#53c556" : "#1b7f1f"};
        --auf-gruen: ${dunkel ? "#0b1f0c" : "#ffffff"}; --auf-rot: ${dunkel ? "#2b0808" : "#ffffff"}; }
      ha-card { padding: 12px 16px 8px; color: var(--ink); box-sizing: border-box; }
      .kopf { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
      .titel { font-size: 20px; font-weight: 600; display: flex; align-items: center; gap: 8px; } .titel ha-icon { color: var(--akzent); }
      .unter { color: var(--ink2); font-size: 12px; margin: 2px 0 8px; display: flex; flex-wrap: wrap; gap: 2px 4px; align-items: center; }
      .rot { color: var(--rot); } .gruen { color: var(--gruen); } .orange { color: var(--orange); }
      .knoepfe { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin: 8px 0; } .knoepfe.oben { margin: 0; }
      .knopf { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--akzent); background: var(--akzent); color: var(--text-primary-color, #fff); border-radius: 18px; padding: 6px 14px; font: inherit; font-size: 13px; cursor: pointer; white-space: nowrap; text-decoration: none; }
      .knopf.flach { background: transparent; color: var(--akzent); border-color: var(--rand); }
      .knopf.leise { color: var(--ink2); }
      .knopf.klein { font-size: 12px; padding: 4px 10px; } .knopf ha-icon { --mdc-icon-size: 18px; } .knopf.klein ha-icon { --mdc-icon-size: 16px; }
      .knopf.rot { background: transparent; color: var(--rot); border-color: color-mix(in srgb, var(--rot) 45%, transparent); } .knopf.rot-voll { background: var(--rot); border-color: var(--rot); color: var(--auf-rot); }
      .knopf.gruen-knopf { background: var(--gruen); border-color: var(--gruen); color: var(--auf-gruen); }
      .knopf[disabled] { opacity: .5; cursor: default; }
      .rund { border: 0; background: transparent; color: var(--ink2); cursor: pointer; padding: 6px; border-radius: 50%; } .rund:hover { background: var(--wash); }
      .mini { border: 0; background: transparent; color: var(--ink2); cursor: pointer; padding: 2px; } .mini ha-icon { --mdc-icon-size: 18px; }
      .link { border: 0; background: none; color: var(--akzent); cursor: pointer; padding: 0; font: inherit; font-size: 12px; display: inline-flex; align-items: center; gap: 2px; text-align: left; }
      .link ha-icon { --mdc-icon-size: 14px; }
      .tabs { display: flex; gap: 4px; overflow-x: auto; padding: 2px 0 8px; border-bottom: 1px solid var(--rand); scrollbar-width: thin; }
      .tab { display: inline-flex; align-items: center; gap: 4px; border: 0; background: transparent; color: var(--ink2); padding: 6px 10px; border-radius: 16px; cursor: pointer; white-space: nowrap; font: inherit; font-size: 13px; }
      .tab.an { background: color-mix(in srgb, var(--akzent) 14%, transparent); color: var(--akzent); font-weight: 600; } .tab ha-icon { --mdc-icon-size: 18px; }
      .zahl.grau { background: color-mix(in srgb, var(--secondary-text-color, #727272) 20%, transparent) !important; color: var(--primary-text-color, #212121) !important; }
      .cgm-einst { margin-top: 6px; } .cgm-einst dexcom-karte { display: block; }
      .cgm-post { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
      .zahl { background: var(--akzent); color: var(--text-primary-color, #fff); border-radius: 10px; font-size: 11px; padding: 0 6px; font-weight: 600; }
      .inhalt { padding-top: 6px; }
      h4 { font-size: 13px; margin: 14px 0 4px; display: flex; align-items: center; gap: 4px; } h4 ha-icon { --mdc-icon-size: 16px; color: var(--ink2); }
      .meldung { background: color-mix(in srgb, var(--akzent) 12%, transparent); padding: 6px 10px; border-radius: 8px; margin: 6px 0; font-size: 13px; }
      .meldung.fehler { background: color-mix(in srgb, var(--rot) 14%, transparent); }
      .leer { padding: 24px 8px; text-align: center; color: var(--ink2); display: flex; flex-direction: column; align-items: center; gap: 8px; } .leer ha-icon { --mdc-icon-size: 36px; } .leer.klein { padding: 10px; font-size: 13px; }
      .dezent { font-size: 12px; color: var(--ink2); }
      /* eingebettete Dexcom-Karte ohne eigenen Rahmen, über die volle Breite */
      .dexcom-halter { margin: 4px -16px 0; --ha-card-box-shadow: none; --ha-card-border-width: 0; --ha-card-background: transparent; }
      .dexcom-halter > dexcom-karte { display: block; }
      .buchung.cgm-lief { cursor: pointer; } .buchung.cgm-lief:hover { background: color-mix(in srgb, var(--primary-color) 7%, transparent); }
      .buchung.cgm-lief .b-text > ha-icon { --mdc-icon-size: 15px; margin-right: 5px; color: var(--primary-color); vertical-align: -2px; }
      .abschnitt-titel { display: flex; align-items: center; gap: 8px; margin: 14px 0 6px; padding: 6px 10px; border-radius: 8px; background: color-mix(in srgb, var(--primary-text-color) 9%, transparent); font-weight: 600; font-size: 14px; }
      .abschnitt-titel ha-icon { --mdc-icon-size: 18px; color: var(--secondary-text-color); }
      .chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 3px; }
      .chip { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; border-radius: 10px; padding: 1px 8px; border: 1px solid var(--rand); color: var(--ink2); white-space: nowrap; background: transparent; font-family: inherit; line-height: inherit; } .chip ha-icon { --mdc-icon-size: 13px; }
      button.chip { cursor: pointer; margin: 0; }
      .chip.muss { color: var(--rot); border-color: color-mix(in srgb, var(--rot) 50%, transparent); font-weight: 600; }
      .chip.muss.voll { background: var(--rot); color: var(--auf-rot); border-color: var(--rot); }
      .chip.sollte { color: var(--orange); border-color: color-mix(in srgb, var(--orange) 50%, transparent); }
      .chip.gut { color: var(--gruen); border-color: color-mix(in srgb, var(--gruen) 50%, transparent); }
      .chip.akzent { color: var(--akzent); border-color: color-mix(in srgb, var(--akzent) 50%, transparent); }
      .personen { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 8px; }
      .person-chip { font-size: 12px; padding: 3px 10px; } .person-chip.an { background: var(--akzent); color: var(--text-primary-color, #fff); border-color: var(--akzent); }
      .artikel { border: 1px solid var(--rand); border-radius: 12px; margin: 6px 0; overflow: hidden; }
      .artikel.auf { border-color: var(--akzent); box-shadow: 0 0 0 1px var(--akzent); }
      .artikel.st-knapp, .artikel.st-leer { border-left: 4px solid var(--rot); } .artikel.st-nachbestellen { border-left: 4px solid var(--orange); }
      .a-zeile { display: flex; align-items: center; gap: 10px; padding: 8px 10px; cursor: pointer; }
      .a-icon { --mdc-icon-size: 24px; color: var(--akzent); flex: none; }
      .a-text { flex: 1; min-width: 0; } .a-name { font-weight: 600; font-size: 14px; overflow-wrap: anywhere; }
      .a-bestand { text-align: right; flex: none; display: flex; flex-direction: column; line-height: 1.1; } .a-bestand b { font-size: 20px; } .a-bestand small { font-size: 11px; color: var(--ink2); } .a-ohne { align-items: flex-end; } .a-ohne ha-icon { --mdc-icon-size: 20px; color: var(--ink2); }
      .pfeil { color: var(--ink2); flex: none; }
      .details { padding: 4px 12px 10px; border-top: 1px dashed var(--rand); }
      .infos { display: grid; grid-template-columns: max-content 1fr; gap: 3px 12px; font-size: 13px; margin: 8px 0; }
      .i-name { color: var(--ink2); } .i-wert { overflow-wrap: anywhere; white-space: pre-line; }
      .unterkopf { font-size: 12px; font-weight: 600; color: var(--ink2); margin: 10px 0 4px; } .unterkopf.zeile { display: flex; align-items: center; gap: 6px; font-size: 14px; color: var(--ink); margin-top: 0; } .unterkopf.zeile .rund { margin-left: auto; }
      .kform, .scan, .edit, .pruefen { border: 1px solid var(--rand); border-radius: 12px; padding: 8px 10px; margin: 8px 0; background: var(--wash); }
      .kform .summe { font-size: 13px; font-weight: 600; margin: 6px 0 2px; } .a-bestand .a-teile { display: block; white-space: nowrap; }
      .kform.warnung { border-color: var(--rot); font-size: 13px; }
      .scan, .edit { border-color: var(--akzent); }
      .formzeile { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 4px 0; font-size: 13px; }
      .formzeile label, .kform label { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ink2); }
      .formzeile .feld { width: 110px; } .formzeile .feld[type="date"] { width: 150px; } .formzeile select.feld { width: auto; max-width: 100%; }
      .einst input[type="text"].feld { width: 100%; }
      .feld { box-sizing: border-box; border: 1px solid var(--rand); border-radius: 10px; padding: 7px 10px; background: var(--card-background-color, transparent); color: var(--ink); font: inherit; font-size: 13px; min-width: 0; }
      .feld.kurz, .kurz { width: 90px; } .mini-feld { width: 70px; } .zeit-feld { width: 110px; } select.feld { max-width: 100%; }
      .suche { width: 100%; margin: 4px 0 8px; }
      .b-leiste { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 4px 0 8px; } .b-leiste .suche { flex: 1 1 200px; width: auto; margin: 0; }
      .b-sort { display: inline-flex; align-items: center; gap: 4px; flex: 0 1 auto; color: var(--ink2); } .b-sort ha-icon { --mdc-icon-size: 20px; } .b-sort select { max-width: 100%; }
      .buchung.verbrauch .b-zeit { display: inline-flex; align-items: center; gap: 4px; } .buchung.verbrauch .b-zeit ha-icon { --mdc-icon-size: 15px; } .person-chip ha-icon { --mdc-icon-size: 15px; margin-right: 3px; }
      .einheit { font-size: 12px; color: var(--ink2); }
      .schalter { display: flex; align-items: center; gap: 8px; font-size: 13px; margin: 6px 0; cursor: pointer; }
      .g-zahl { display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box; min-width: 20px; height: 20px; padding: 0 6px; border-radius: 10px; font-size: 12px; font-weight: 600; line-height: 1; letter-spacing: 0; flex: none; background: var(--accent-color, #ff9800); color: var(--text-accent-color, #fff); }
      .g-zahl.grau { background: color-mix(in srgb, var(--secondary-text-color, #727272) 20%, transparent); color: var(--primary-text-color, #212121); }
      .g-summe { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 10px 0; font-size: 14px; } .g-gesamt { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; } .g-plus { color: var(--secondary-text-color); }
      .g-chip { display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 13px; cursor: pointer; color: var(--primary-text-color); background: color-mix(in srgb, var(--f, var(--primary-color)) 13%, var(--card-background-color, #fff)); border: 1px solid color-mix(in srgb, var(--f, var(--primary-color)) 40%, transparent); border-radius: 18px; padding: 5px 10px; }
      .g-chip ha-icon { --mdc-icon-size: 18px; color: var(--f, var(--primary-color)); }
      .g-bereich { background: color-mix(in srgb, var(--f, var(--primary-color)) 13%, var(--card-background-color, #fff)); border: 1px solid color-mix(in srgb, var(--f, var(--primary-color)) 40%, transparent); border-left: 6px solid var(--f, var(--primary-color)); border-radius: 12px; padding: 10px 12px; margin: 18px 0; }
      .g-bereich > h3, .g-bereich > h4 { display: flex; align-items: center; gap: 8px; font-size: 16px; margin: 0 0 8px; } .g-bereich > h3 ha-icon, .g-bereich > h4 ha-icon { --mdc-icon-size: 21px; color: var(--f, var(--primary-color)); flex: none; }
      .g-bereich > .einnahmen, .g-bereich > .zeile-box { background: var(--card-background-color, #fff); } .einnahme.zaehlt { border-left: 4px solid var(--accent-color, #ff9800); padding-left: 8px; }
      .zeile-box { display: flex; align-items: center; gap: 10px; border: 1px solid var(--rand); border-radius: 12px; padding: 8px 10px; margin: 6px 0; }
      .zeile-box.nb { align-items: flex-start; }
      .z-text { flex: 1; min-width: 0; font-size: 13px; overflow-wrap: anywhere; }
      .einnahmen { border: 1px solid var(--rand); border-radius: 12px; margin: 6px 0; padding: 4px 10px 6px; }
      .e-kopf { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 4px 0; } .e-zeit { font-size: 18px; font-weight: 700; } .e-person { display: inline-flex; align-items: center; gap: 3px; font-size: 13px; color: var(--ink2); } .e-person ha-icon { --mdc-icon-size: 16px; }
      .e-gruppe { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 13px; background: var(--wash); border-radius: 10px; padding: 6px 8px; margin: 2px 0 6px; } .e-gruppe.zu { background: none; padding: 0 0 4px; margin: 0; }
      .zeile-box:has(.w-zeitform) { flex-wrap: wrap; } .w-zeitform { grid-column: 1 / -1; margin-top: 4px; } .w-zeitform .dezent { flex-basis: 100%; } .w-zeitform input { font-size: 16px; }
      .e-zeitform { flex-basis: 100%; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; background: var(--wash); border-radius: 10px; padding: 6px 8px; box-sizing: border-box; } .e-zeitform label { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; color: var(--ink2); }
      .formzeile .feld.wann { width: 200px; } .formzeile.grund .feld { width: 220px; max-width: 100%; }
      .einnahme { display: flex; align-items: center; gap: 10px; padding: 6px 0; border-top: 1px dashed var(--rand); flex-wrap: wrap; }
      .einnahme.st-genommen .z-text b, .einnahme.st-nicht .z-text b { font-weight: 500; }
      .einnahme.st-nicht .z-text { color: var(--ink2); }
      .e-hinweis { display: flex; gap: 6px; align-items: flex-start; margin-top: 4px; padding: 5px 8px; border-radius: 8px; font-size: 12px; color: var(--ink); background: color-mix(in srgb, var(--orange) 14%, transparent); } .e-hinweis ha-icon { --mdc-icon-size: 16px; color: var(--orange); flex: none; }
      .e-hinweis.aus { background: color-mix(in srgb, var(--rot) 12%, transparent); } .e-hinweis.aus ha-icon { color: var(--rot); }
      .e-knoepfe { display: flex; gap: 6px 10px; flex-wrap: wrap; align-items: center; margin-left: auto; }
      details.p-zu > summary { cursor: pointer; list-style: none; } details.p-zu > summary::-webkit-details-marker { display: none; }
      .p-rechts { margin-left: auto; display: flex; align-items: center; gap: 10px; } .p-zu > summary .p-merken { font-weight: 400; } .p-zu > summary .p-merken ha-icon { --mdc-icon-size: 16px; }
      .p-zu .p-pfeil { transition: transform .2s; } .p-zu[open] .p-pfeil { transform: rotate(180deg); }
      details.gestern { border: 1px dashed var(--rand); border-radius: 12px; padding: 4px 10px; margin: 8px 0; }
      details.gestern > summary { cursor: pointer; font-size: 13px; font-weight: 600; display: flex; align-items: center; gap: 6px; padding: 4px 0; list-style: none; } details.gestern > summary ha-icon { --mdc-icon-size: 16px; color: var(--ink2); }
      details.gestern > summary::-webkit-details-marker { display: none; }
      .buchungen { display: flex; flex-direction: column; }
      .buchung { display: grid; grid-template-columns: 110px 1fr auto; gap: 8px; align-items: baseline; font-size: 12px; padding: 5px 0; border-bottom: 1px solid var(--rand); }
      .buchung[data-aktion="eintrag"]:hover { background: color-mix(in srgb, var(--primary-color) 7%, transparent); }
      .buchung[data-pebs-kopf="auf"] { border-bottom-color: transparent; background: color-mix(in srgb, var(--primary-color) 10%, transparent); border-radius: 8px 8px 0 0; }
      .buchung:not([data-pebs-kopf]) { padding-right: 34px; } .details .buchung:not([data-pebs-kopf]) { padding-right: 34px; }
      .v-form { border: 2px solid var(--primary-color); margin: 0 0 10px; cursor: default; } .v-form .formzeile { margin: 4px 0; } .v-form input.feld { font-size: 16px; } .v-form .formzeile .feld.wann { width: 235px; max-width: 100%; }
      .v-form .v-notiz label { flex: 1 1 100%; } .v-form .v-notiz input { flex: 1; min-width: 0; } .v-form .v-status { margin: 0 0 4px; } .v-frage { font-size: 13px; }
      .v-zu { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 6px 0; } .v-zu .dezent { flex-basis: 100%; }
      .buchung.v-neu { animation: v-neu 2.6s ease-out; } @keyframes v-neu { 0%, 40% { background: color-mix(in srgb, var(--primary-color) 30%, transparent); } 100% { background: transparent; } }
      .buchung.storniert { opacity: .55; } .buchung.storniert .b-text { text-decoration: line-through; }
      .b-zeit { color: var(--ink2); } .b-text { overflow-wrap: anywhere; } .b-menge { text-align: right; white-space: nowrap; font-weight: 600; } .b-menge small { display: block; font-weight: 400; color: var(--ink2); }
      .details .buchung { grid-template-columns: 95px 1fr auto; }
      .vorschlag { display: flex; gap: 8px; align-items: flex-start; font-size: 13px; background: color-mix(in srgb, var(--akzent) 8%, transparent); border-radius: 10px; padding: 6px 8px; margin: 8px 0; } .vorschlag > ha-icon { color: var(--akzent); flex: none; } .vorschlag .knopf { margin-top: 6px; }
      .ezeile { display: grid; grid-template-columns: 140px 1fr; gap: 8px; align-items: center; margin: 6px 0; font-size: 13px; }
      .e-titel { color: var(--ink2); } .e-inhalt { display: flex; flex-direction: column; gap: 2px; min-width: 0; } .e-inhalt > .feld { width: 100%; } .e-inhalt small { color: var(--ink2); font-size: 11px; }
      .plan { margin: 4px 0 4px 148px; display: flex; flex-direction: column; gap: 6px; }
      .plan-zeile { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
      .wt { display: inline-flex; gap: 3px; flex-wrap: wrap; } .wt-chip { padding: 2px 7px; font-size: 11px; } .wt-chip.an { background: var(--akzent); color: var(--text-primary-color, #fff); border-color: var(--akzent); }
      .p-block { border: 1px solid var(--rand); border-radius: 12px; margin: 6px 0; padding: 4px 10px; }
      .p-kopf { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600; padding: 4px 0; } .p-kopf ha-icon { --mdc-icon-size: 20px; color: var(--akzent); } .p-kopf .dezent { margin-left: auto; font-weight: 400; }
      .p-tag > .p-kopf { margin: -4px -10px 0; padding: 9px 10px; border-radius: 11px 11px 0 0; background: color-mix(in srgb, var(--akzent) 26%, transparent); } .p-tag > .p-kopf + .p-zeile { border-top: 0; }
      .p-tag.p-leer > .p-kopf { margin-bottom: -4px; border-radius: 11px; background: color-mix(in srgb, var(--akzent) 7%, transparent); }
      .p-leer .p-kopf { color: var(--ink2); font-weight: 500; } .p-leer .p-kopf ha-icon { color: var(--ink2); }
      .p-zeile { display: flex; align-items: center; gap: 10px; padding: 6px 0; border-top: 1px dashed var(--rand); } .p-uhr { font-size: 16px; font-weight: 700; flex: none; min-width: 46px; }
      .p-zeile .rund ha-icon { --mdc-icon-size: 18px; } .p-tage { display: flex; flex-wrap: wrap; gap: 4px 6px; align-items: center; margin-top: 3px; } .p-notiz { margin-top: 3px; white-space: pre-line; }
      .p-wahl { display: flex; border: 1px solid var(--rand); border-radius: 14px; padding: 3px; gap: 3px; margin: 8px 0 4px; }
      .p-wahl button { flex: 1; min-width: 0; min-height: 40px; display: inline-flex; align-items: center; justify-content: center; gap: 5px; border: 0; border-radius: 11px; background: transparent; color: var(--ink2); font: inherit; font-size: 13px; cursor: pointer; } .p-wahl ha-icon { --mdc-icon-size: 18px; }
      .p-wahl button.an { background: var(--akzent); color: var(--text-primary-color, #fff); font-weight: 600; } .p-tipp { margin: 0 2px 8px; }
      .p-knopf { display: inline-flex; align-items: center; gap: 5px; min-height: 40px; border: 1px solid color-mix(in srgb, var(--akzent) 50%, transparent); border-radius: 12px; background: color-mix(in srgb, var(--akzent) 10%, transparent); color: var(--akzent); font-family: inherit; padding: 4px 10px; cursor: pointer; } .p-knopf ha-icon { --mdc-icon-size: 15px; }
      .p-form { background: var(--wash); border-radius: 12px; padding: 8px 10px; margin: 2px 0 8px; } .p-form label { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; font-size: 13px; color: var(--ink2); } .p-zeitfeld { font-size: 20px; font-weight: 600; width: 150px; }
      .u-box { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; background: color-mix(in srgb, var(--akzent) 10%, transparent); border: 1px solid color-mix(in srgb, var(--akzent) 40%, transparent); border-radius: 12px; padding: 8px 10px; margin: 6px 0; } .u-box > ha-icon { color: var(--akzent); flex: none; } .u-box .knoepfe { margin-top: 6px; } .u-warn { color: var(--orange); margin-top: 3px; }
      .u-neu { margin: 2px 0 6px; } .u-form label { margin: 8px 0; } .u-form label > ha-icon { --mdc-icon-size: 20px; color: var(--akzent); } .u-tz { min-width: 110px; } .u-tz small { display: block; font-size: 11px; } .u-tage { width: 80px; } .u-form .knoepfe { margin-top: 8px; }
      .wt-chip.aus { opacity: .5; }
      details.mehr { margin: 8px 0; } details.mehr > summary { cursor: pointer; font-size: 13px; color: var(--akzent); }
      .einst .schalter { margin: 4px 0; } .version { margin-top: 12px; text-align: right; }
      details.pebs-hilfe { border: 1px dashed var(--divider-color, var(--rand)); border-radius: 10px; padding: 6px 10px; margin: 12px 0 8px; }
      details.pebs-hilfe > summary { cursor: pointer; list-style: none; display: flex; gap: 6px; align-items: center; color: var(--akzent); font-size: 13px; font-weight: 500; }
      details.pebs-hilfe > summary::-webkit-details-marker { display: none; }
      details.pebs-hilfe > summary ha-icon { --mdc-icon-size: 18px; flex: none; }
      details.pebs-hilfe .pebs-hilfe-pfeil { margin-left: auto; transition: transform .2s; }
      details.pebs-hilfe[open] .pebs-hilfe-pfeil { transform: rotate(180deg); }
      .pebs-hilfe-text { font-size: 13px; line-height: 1.45; padding-top: 6px; color: var(--ink); }
      .pebs-hilfe-text ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 5px; }
      .pebs-hilfe-text p { margin: 6px 0 0; } .pebs-hilfe-text b { font-weight: 600; } .pebs-hilfe-text code { font-size: 12px; }
      @media (max-width: 560px) {
        ha-card { padding: 10px 10px 6px; }
        .dexcom-halter { margin: 4px -10px 0; }
        .ezeile { grid-template-columns: 1fr; gap: 2px; } .plan { margin-left: 0; }
        .buchung { grid-template-columns: 1fr auto; } .b-zeit { grid-column: 1 / -1; }
        .e-knoepfe { margin-left: 34px; } .einnahme .z-text { flex: 1 1 210px; }
      }
    `;
  }
}

// ------------------------------------------------------------------ Felder im Karten-Editor (gleich in allen peBs-Karten)
// Macht alle Einstellungen einer Karte im Editor von Home Assistant als Felder änderbar, ohne Code. Karten geben
// PebsFelder.form([...]) in getConfigForm() zurück, Zeilen einer Entitäten-Karte PebsFelder.element([...]) in getConfigElement()
// (dort kennt Home Assistant getConfigForm nicht). Lange Listen immer ans Ende, Überschriften und Farben nach oben.
// Keine Listen in Listen: Home Assistant öffnet je Eintrag ein Fenster, ein zweites darin geht nicht zuverlässig.
class PebsFelder {
  static feld(name, label, selector, hilfe = "", mehr = {}) { return { name, label, selector, hilfe, ...mehr }; }
  static text(name, label, hilfe, mehr) { return PebsFelder.feld(name, label, { text: {} }, hilfe, mehr); }
  static langtext(name, label, hilfe) { return PebsFelder.feld(name, label, { text: { multiline: true } }, hilfe); }
  static texte(name, label, hilfe) { return PebsFelder.feld(name, label, { text: { multiple: true } }, hilfe); }
  static zahl(name, label, min, max, einheit, hilfe, step = 1) {
    return PebsFelder.feld(name, label, { number: { min, max, step, mode: "box", ...(einheit ? { unit_of_measurement: einheit } : {}) } }, hilfe);
  }
  static schalter(name, label, hilfe) { return PebsFelder.feld(name, label, { boolean: {} }, hilfe); }
  static symbol(name, label) { return PebsFelder.feld(name, label, { icon: {} }); }
  static entitaet(name, label, domain, hilfe, mehr) {
    return PebsFelder.feld(name, label, { entity: domain ? { filter: { domain } } : {} }, hilfe, mehr);
  }
  static wahl(name, label, werte, hilfe, mehr = {}) {
    return PebsFelder.feld(name, label, { select: { mode: "dropdown", options: werte.map(([value, text]) => ({ value: String(value), label: text })), ...mehr } }, hilfe);
  }
  static liste(name, label, titel, zweite, felder, hilfe) {
    const fields = Object.fromEntries(felder.map((f) => [f.name, { label: f.label, selector: f.selector, ...(f.required ? { required: true } : {}) }]));
    return PebsFelder.feld(name, label, { object: { multiple: true, label_field: titel, ...(zweite ? { description_field: zweite } : {}), fields } }, hilfe);
  }
  // Aufklappbare Gruppe; mit name liegen die Werte darin unter diesem Namen, sonst direkt in der Karte
  static gruppe(name, title, icon, schema, offen = false) {
    return { name: name || title, type: "expandable", title, icon, expanded: offen, schema, ...(name ? {} : { flatten: true }) };
  }
  static form(schema) {
    return { schema, computeLabel: (s) => s.label || s.title || s.name, computeHelper: (s) => s.hilfe || "" };
  }
  // Geleerte Felder kommen als undefined – sie sollen den Standard der Karte nicht überschreiben
  static sauber(c) { return Object.fromEntries(Object.entries(c || {}).filter(([, w]) => w !== undefined && w !== null)); }
  static element(schema) {
    if (!customElements.get("pebs-felder-editor")) customElements.define("pebs-felder-editor", class extends HTMLElement {
      set hass(h) { this._h = h; if (this._f) this._f.hass = h; }
      setConfig(c) {
        this._c = c;
        if (!this._f) {
          const f = (this._f = document.createElement("ha-form"));
          Object.assign(f, this.felder);
          f.addEventListener("value-changed", (ev) => {
            ev.stopPropagation();
            this._c = { ...this._c, ...ev.detail.value };
            for (const k of Object.keys(this._c)) if (this._c[k] === undefined) delete this._c[k];
            f.data = this._c;
            this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: this._c }, bubbles: true, composed: true }));
          });
          this.appendChild(f);
        }
        this._f.hass = this._h;
        this._f.data = c;
      }
    });
    const e = document.createElement("pebs-felder-editor");
    e.felder = PebsFelder.form(schema);
    return e;
  }
}
// ------------------------------------------------------------------ Ende „Felder im Karten-Editor“

/* Zeile für die Startseite (ab 1.10): zeigt verschobene und nicht empfohlene Einnahmen aus
 * sensor.pebs_medikamente_einnahme_hinweise mit Antwort-Knöpfen – als Zeile in einer Entitäten-Karte
 * (type: custom:pebs-medikamente-hinweis) oder allein. Optional: entity, link (Pfad zur Karte). */
class PebsMedikamenteHinweis extends HTMLElement {
  static getConfigElement() {
    const F = PebsFelder;
    return F.element([
      F.entitaet("entity", "Sensor mit den Hinweisen", "sensor", "Leer = sensor.pebs_medikamente_einnahme_hinweise."),
    ]);
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._auf = false;
    this.shadowRoot.addEventListener("click", (ev) => this._klick(ev));
  }

  setConfig(config) { this._config = { entity: `sensor.${DOMAIN}_einnahme_hinweise`, ...PebsFelder.sauber(config) }; }

  getCardSize() { return 2; }

  set hass(hass) {
    this._hass = hass;
    const liste = hass.states[this._config.entity]?.attributes?.hinweise || [];
    const stand = JSON.stringify(liste);
    if (stand === this._stand) return;
    this._stand = stand;
    this._liste = liste;
    this._laeuft = false;
    this._fehler = "";
    this._zeichnen();
  }

  _zeichnen() {
    const knopf = (i, status, um, text, klasse = "") => `<button class="${klasse}" data-i="${i}" data-status="${status}" data-um="${um}"${this._laeuft ? " disabled" : ""}>${text}</button>`;
    const zeile = (h, i) => {
      const aus = h.art !== "verschoben";
      const titel = { auslassen: "Heute besser auslassen", zu_spaet: "Inzwischen zu spät" }[h.art] || (h.faellig ? "Jetzt möglich" : `Verschoben auf ${esc(h.ab)} Uhr`);
      const knoepfe = h.art === "auslassen" ? knopf(i, "nicht", "", "Ok, auslassen", "voll") + knopf(i, "genommen", "jetzt", "Trotzdem jetzt genommen")
        : h.art === "zu_spaet" ? knopf(i, "nicht", "", "Ausgelassen", "voll") + knopf(i, "genommen", "", "War schon genommen")
          : knopf(i, "genommen", "jetzt", h.faellig ? "Jetzt genommen" : "Schon jetzt genommen", h.faellig ? "voll" : "") + knopf(i, "nicht", "", "Auslassen");
      return `<div class="h${aus ? " aus" : ""}"><ha-icon icon="${aus ? "mdi:sleep" : "mdi:timer-sand"}"></ha-icon><div class="t"><div class="titel">${titel}</div><b>${esc(h.name)}</b>${h.person ? ` · ${esc(h.person)}` : ""}<div class="text">${esc(h.text)}</div><div class="k">${knoepfe}</div></div></div>`;
    };
    this.shadowRoot.innerHTML = `<style>
      :host { display: block; user-select: text; } .h { display: flex; gap: 12px; padding: 10px 12px; margin: 6px 0; border-radius: 12px; font-size: 14px; color: var(--primary-text-color); background: color-mix(in srgb, var(--warning-color, #f2a66f) 16%, transparent); }
      .h.aus { background: color-mix(in srgb, var(--error-color, #c62828) 14%, transparent); } ha-icon { --mdc-icon-size: 28px; flex: none; color: var(--warning-color, #b35400); } .aus ha-icon { color: var(--error-color, #c62828); }
      .t { min-width: 0; flex: 1; overflow-wrap: anywhere; } .titel { font-size: 17px; font-weight: 700; } .text { margin-top: 4px; font-size: 13px; line-height: 1.4; }
      .k { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; } button { font: inherit; font-size: 13px; min-height: 40px; padding: 6px 14px; border-radius: 20px; cursor: pointer; border: 1px solid var(--divider-color); background: var(--card-background-color, transparent); color: var(--primary-text-color); }
      button.voll { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color, #fff); } button[disabled] { opacity: .6; cursor: default; } button.blinkt { animation: bl 1s infinite; } @keyframes bl { 50% { opacity: .35; } }
      .fehler { color: var(--error-color, #c62828); font-size: 13px; } details { font-size: 13px; color: var(--secondary-text-color); margin: 6px 0; } summary { cursor: pointer; }
    </style>${(this._liste || []).map(zeile).join("")}${this._fehler ? `<div class="fehler">${esc(this._fehler)}</div>` : ""}
      <details${this._auf ? " open" : ""}><summary>Wie wird das berechnet?</summary>Grundlage ist die gespeicherte Uhrzeit der vorigen Einnahme desselben Wirkstoffs. Dazu kommt der Mindestabstand, der beim Medikament eingetragen ist. Liegt das Ergebnis zu nah an deiner Schlafenszeit, wird Auslassen empfohlen. Änderst du die Uhrzeit der vorigen Einnahme, rechnet die Karte neu. Sobald du antwortest, verschwindet der Hinweis. Ohne Antwort endet er um Mitternacht.</details>`;
    this.shadowRoot.querySelector("details").addEventListener("toggle", (ev) => { this._auf = ev.target.open; });
  }

  async _klick(ev) {
    const el = ev.target.closest?.("button[data-i]");
    const h = el && this._liste[Number(el.dataset.i)];
    if (!h || this._laeuft) return;
    this._laeuft = true;
    this.shadowRoot.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    el.textContent = "wird gespeichert …";
    el.classList.add("blinkt");
    try {
      const daten = { key: h.key, status: el.dataset.status, ...(el.dataset.um ? { um: el.dataset.um } : {}) };
      const r = await this._hass.callWS({ type: "call_service", domain: DOMAIN, service: "einnahme", service_data: daten, return_response: true });
      if (r?.response && !r.response.ok) throw new Error(r.response.fehler || "Nicht gespeichert.");
      el.classList.remove("blinkt");
      el.textContent = "✓ Gespeichert";
    } catch (err) {
      this._laeuft = false;
      this._fehler = `Nicht gespeichert: ${err?.message || err}`;
      this._zeichnen();
    }
  }
}

/* Eigene Seite in der Seitenleiste: Kopfzeile mit Menü-Knopf (am Handy), darunter die Karte. */
class PebsMedikamentePanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  set hass(hass) { this._hass = hass; this._zeichnen(); }

  get hass() { return this._hass; }

  set narrow(narrow) { this._narrow = narrow; this._zeichnen(); }

  set panel(panel) { this._panel = panel; this._zeichnen(); }

  set route(route) { this._route = route; }

  _zeichnen() {
    if (!this._hass) return;
    if (!this._karte) {
      this.shadowRoot.innerHTML = `
        <style>
          :host { display: block; min-height: 100%; background: var(--primary-background-color); }
          .kopf { position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 4px; height: var(--header-height, 56px); padding: 0 16px 0 4px;
            box-sizing: border-box; background: var(--app-header-background-color, var(--primary-color)); color: var(--app-header-text-color, var(--text-primary-color, #fff));
            border-bottom: var(--app-header-border-bottom, none); padding-top: env(safe-area-inset-top); }
          .kopf button { display: flex; align-items: center; justify-content: center; width: 48px; height: 48px; border: 0; border-radius: 50%; background: none; color: inherit; cursor: pointer; }
          .kopf button[hidden] { display: none; }
          .titel { font-size: 20px; font-weight: 400; margin-left: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
          .inhalt { padding: 8px; box-sizing: border-box; }
        </style>
        <div class="kopf"><button class="menue" title="Menü" aria-label="Menü"><ha-icon icon="mdi:menu"></ha-icon></button><div class="titel"></div></div>
        <div class="inhalt"></div>`;
      this.shadowRoot.querySelector(".menue").addEventListener("click", () => {
        this.dispatchEvent(new Event("hass-toggle-menu", { bubbles: true, composed: true }));
      });
      const karte = document.createElement("pebs-medikamente-karte");
      karte.setConfig((this._panel && this._panel.config && this._panel.config.karte) || {});
      this.shadowRoot.querySelector(".inhalt").appendChild(karte);
      this._karte = karte;
    }
    this.shadowRoot.querySelector(".menue").hidden = !(this._narrow || this._hass.dockedSidebar === "always_hidden");
    this.shadowRoot.querySelector(".titel").textContent = (this._panel && this._panel.title) || "Medikamente";
    this._karte.hass = this._hass;
  }
}

if (!customElements.get("pebs-medikamente-karte")) {
  customElements.define("pebs-medikamente-karte", PebsMedikamenteKarte);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: "pebs-medikamente-karte", name: "peBs Medikamente", description: "Medikamente und Diabetesbedarf je Person: Vorrat, Einnahmeplan, Nachbestellen", preview: false });
  console.info(`%c peBs Medikamente ${VERSION} `, "background:#257de0;color:#fff;border-radius:3px");
}
if (!customElements.get("pebs-medikamente-hinweis")) customElements.define("pebs-medikamente-hinweis", PebsMedikamenteHinweis);
if (!customElements.get("pebs-medikamente-panel")) customElements.define("pebs-medikamente-panel", PebsMedikamentePanel);
