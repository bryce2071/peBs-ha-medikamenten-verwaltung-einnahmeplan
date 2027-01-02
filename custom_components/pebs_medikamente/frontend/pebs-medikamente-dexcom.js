/*
 * Dexcom-Karte (custom:dexcom-karte) – Bestand, Sensoren, Lieferungen und Reklamationen.
 * Teil von peBs Medikamente (ab 1.1.0; früher eigene Integration „peBs Dexcom Sensorbestand“): Daten und Logik über
 * die Dienste pebs_medikamente.dexcom_*; läuft auch noch mit der früheren Integration (dexcom_bestand.*) und der
 * Pyscript-Fassung davor (pyscript.dexcom_*). Enthält zusätzlich das Element „dexcom-panel“ für die Seite „Dexcom“
 * in der Seitenleiste; im Reiter „CGM“ der Karte von peBs Medikamente steckt dieselbe Karte.
 *
 * - Oben: aktueller Sensor (Modell, Tag x von 10, Restzeit, Ende), Kacheln Bestand / Lieferung /
 *   Reklamationen / Folgerezept, Hinweise
 * - Sensoren: jeder gesetzte Sensor mit LOT und Laufzeit; antippen = Details, Reklamieren, Ersatz erhalten,
 *   Bearbeiten, Löschen. „Neuer Sensor“ öffnet die Kamera („Aus Galerie“ nimmt ein schon gemachtes Foto):
 *   der GS1-Data-Matrix-Code auf dem Etikett wird
 *   im Gerät gelesen (BarcodeDetector über https, sonst eigener Leser pebs-medikamente-dm.js) und füllt GTIN, REF/PN,
 *   LOT, Herstell- und Verfallsdatum, ggf. SN; das Foto wird in HA gespeichert (Dienst „foto“) und nach
 *   7 Tagen gelöscht
 * - Vorzeitig beendete Sensoren: zeigt, wie viel früher sie endeten, und fragt nach dem Grund (Auswahlliste,
 *   um eigene Gründe erweiterbar) und ob reklamiert wurde (Dienst „vorzeitig“) – nach dem Eintragen des
 *   nächsten Sensors, über den Hinweis oben und über die Benachrichtigung (Link mit ?dexcom_frage=<id>)
 * - Lieferungen: nächste (angekündigt/überfällig), Quartalspakete, Ersatz, Webshop, DHL-Verlauf;
 *   Art, Anzahl, Modell und Zustellung korrigieren, Lieferung von Hand eintragen
 * - Reklamationen: Support-Fälle aus den Mails und Reklamationen aus der Karte mit Ersatz-Status
 * - Daten über den Dienst „liste“; lädt neu, wenn sich sensor.dexcom_bestand (Attribut version) ändert
 *
 * Konfiguration (alles optional außer type):
 *   type: custom:dexcom-karte
 *   titel: ""
 *   tab: sensoren | lieferungen | reklamationen
 */
const DXK_VERSION = "1.41.1";
const DXK_HERKUNFT = "peBs Dexcom Sensorbestand";
const WT = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const NB = " ";
const TABS = [
  ["sensoren", "Sensoren"],
  ["lieferungen", "Lieferungen"],
  ["reklamationen", "Reklamationen"],
];
const STANDARD = { titel: "", tab: "sensoren", sensor: "sensor.dexcom_bestand", ansicht: "alles", ziel: "/dashboard-diabetes-live/medikamente" };
// Teilansichten (ab 1.24.0): Die Karte zeigt auf Wunsch nur einen Teil – so stehen Kästen, Sensoren, Lieferungen und
// Reklamationen an verschiedenen Stellen (Diabetes-Daten, Reiter der Medikamente-Karte), mit denselben Daten und Fenstern.
//   alles | kacheln (laufender Sensor und Kästen, bunt) | sensoren | lieferungen | reklamationen
//   keine (ab 1.25.0): nichts zeigen – die Karte hält nur Daten und Fenster bereit; die Medikamente-Karte zeichnet die
//   Lieferungen dann selbst in ihre Buchungsliste (pebsLieferungen, pebsLieferungOeffnen, Ereignis „dexcom-daten“),
//   ab 1.26.0 auch die Sensoren am CGM-Artikel im Bestand (pebsSensoren, pebsSensorOeffnen, pebsSensorNeu)
//   einstellungen (ab 1.29.0): nur das Einstellungs-Formular, eingebettet statt als Fenster – steht im blauen Bereich der
//   Medikamente-Karte (eigenes Element, damit sein Entwurf die Fenster der anderen Karte nicht stört); `hilfe: false`
//   lässt in den Teilansichten die Erklärungen weg (sie stehen dann hinter dem Fragezeichen der Medikamente-Karte, pebsHilfe)
const ANSICHTEN = ["alles", "kacheln", "sensoren", "lieferungen", "reklamationen", "keine", "einstellungen"];
const ansichtVon = (cfg) => (ANSICHTEN.includes(cfg && cfg.ansicht) ? cfg.ansicht : "alles");
export const ART_NAME = {
  quartal: "Quartalslieferung",
  ersatz: "Ersatzsensor",
  shop: "Webshop",
  unbekannt: "Sendung (Inhalt unklar)",
  sonstige: "Sonstige Lieferung",
};
export const LIEF_STATUS = {
  bestellt: "bestellt",
  versendet: "versendet",
  unterwegs: "unterwegs",
  heute: "kommt heute",
  verzoegert: "verspätet",
  abholbereit: "abholbereit",
  zurueck: "zurück an Dexcom",
  zugestellt: "zugestellt",
  offen: "offen",
};
export const FALL_STATUS = {
  offen: "noch keine Antwort",
  zugesagt: "Ersatz zugesagt",
  bestellt: "Ersatz bestellt",
  unterwegs: "Ersatz unterwegs",
  erhalten: "Ersatz erhalten",
  abgelehnt: "kein Ersatz",
  erledigt: "abgeschlossen",
};
const FALL_KURZ = { offen: "ohne Antwort", zugesagt: "zugesagt", bestellt: "Ersatz bestellt", unterwegs: "Ersatz unterwegs", erhalten: "Ersatz erhalten", abgelehnt: "abgelehnt", erledigt: "erledigt" };
const GRUENDE = ["Sensorfehler", "Signalverlust", "Aufwärmen fehlgeschlagen", "Ungenaue Werte", "Pflaster gelöst", "Applikator defekt"];
// Auswahl „+ Neuer Grund …“ in der Liste der Gründe (dann erscheint ein Textfeld)
const NEU_GRUND = "__neu__";
const MELDEN = [
  ["wechsel", "Sensorwechsel fällig", "kurz vor Ablauf des aktuellen Sensors"],
  ["neu_erkannt", "Neuer Sensor erkannt", "mit Erinnerung ans Etikett-Foto"],
  ["vorzeitig", "Sensor vorzeitig beendet", "fragt nach dem Grund und ob reklamiert wurde"],
  ["lieferung", "Lieferung überfällig / Bestand knapp", "9–21 Uhr, höchstens alle 3 Tage"],
  ["ersatz", "Ersatz fehlt", "nach einer Reklamation ohne Ersatzpaket"],
  ["rezept", "Folgerezept fällig", "vor dem Termin aus der Dexcom-Mail"],
  ["transmitter", "Transmitter wechseln (G6)", "vor dem letzten Sensorstart mit dem alten und wenn keiner mehr da ist"],
];
const GRUENDE_TX = ["Transmitterfehler", "Koppeln nicht möglich", "Signalverlust", "Batterie vorzeitig leer", "Beschädigt"];
const MODELL_GTIN = { "00386270000927": "G6" };
// Transmitter-Verpackungen (GTIN) – REF/PN beginnt bei Transmittern mit „STT-“, bei Sensoren mit „STS-“
const TX_GTIN = { "00386270003072": "G6" };
const GS = "\u001d";
// GS1-Datenbezeichner auf Dexcom-Etiketten: feste Länge bzw. variabel (bis max. Zeichen)
const GS1_FEST = { "01": 14, "02": 14, "11": 6, "17": 6 };
const GS1_VAR = { "10": 20, "21": 20, "240": 30, "241": 30, "710": 20, "711": 20, "712": 20, "713": 20, "714": 20, "715": 20 };
const TEL_KUNDE = "08007246447";
const TEL_TECHNIK = "08007246449";

// ---------- reine Hilfsfunktionen (ohne DOM, in Node testbar) ----------

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
/* Groß ansehen, zoomen und drucken in der gemeinsamen Ansicht des peBs Assistenten (ab dessen 1.122.0; gleich in allen
   peBs-Karten): Merkmal für einen Link, Knopf oder ein Bild, den Tipp fängt der Assistent ab. Ohne ihn bleibt ein Link ein
   gewöhnlicher Link; Knöpfe nur zeigen, wenn pebsAnsehenDa(). */
const pebsAnsehen = (o) => ` data-pebs-ansehen="${esc(JSON.stringify(o))}"`;
const pebsAnsehenDa = () => typeof window.pebsAssistent?.ansehen === "function";

function pad(n) {
  return String(n).padStart(2, "0");
}

// Datum/Uhrzeit eines ISO-Werts in der Zeitzone von Home Assistant
export function teile(iso, tz) {
  if (!iso) return null;
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const p = {};
    const f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz || undefined, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
    });
    for (const x of f.formatToParts(d)) p[x.type] = x.value;
    const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
    return { j: p.year, m: p.month, t: p.day, h: p.hour === "24" ? "00" : p.hour, min: p.minute, wd: wd < 0 ? d.getDay() : wd };
  } catch (e) {
    return { j: String(d.getFullYear()), m: pad(d.getMonth() + 1), t: pad(d.getDate()), h: pad(d.getHours()), min: pad(d.getMinutes()), wd: d.getDay() };
  }
}

export function heuteIn(tz, date = new Date()) {
  const p = teile(date, tz);
  return p ? `${p.j}-${p.m}-${p.t}` : "";
}

function tagIso(p) {
  return `${p.j}-${p.m}-${p.t}`;
}

function plusTage(isoTag, n) {
  const [j, m, t] = isoTag.split("-").map(Number);
  const d = new Date(Date.UTC(j, m - 1, t + n));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

// „01.03.2026“ – auch für reine Datumswerte „2026-03-01“
export function datumText(iso, tz, mitJahr = true) {
  if (!iso) return "–";
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [j, m, t] = iso.split("-");
    return mitJahr ? `${t}.${m}.${j}` : `${t}.${m}.`;
  }
  const p = teile(iso, tz);
  if (!p) return "–";
  return mitJahr ? `${p.t}.${p.m}.${p.j}` : `${p.t}.${p.m}.`;
}

export function zeitText(iso, tz) {
  const p = teile(iso, tz);
  return p ? `${p.h}:${p.min}` : "";
}

// „heute 20:45“, „morgen 18:45“, „Di 01.12. 20:45“
export function tagZeit(iso, tz, heute, mitZeit = true) {
  const p = teile(iso, tz);
  if (!p) return "–";
  const tag = tagIso(p);
  let s;
  if (tag === heute) s = "heute";
  else if (tag === plusTage(heute, 1)) s = "morgen";
  else if (tag === plusTage(heute, -1)) s = "gestern";
  else s = `${WT[p.wd]} ${p.t}.${p.m}.` + (p.j !== heute.slice(0, 4) ? p.j.slice(2) : "");
  return mitZeit ? `${s} ${p.h}:${p.min}` : s;
}

// Restzeit: „9 T 9 h“, „5 h 20 min“, „12 min“
export function restText(ms) {
  if (!(ms > 0)) return "abgelaufen";
  const min = Math.floor(ms / 60000);
  const t = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  if (t > 0) return `${t}${NB}T ${h}${NB}h`;
  if (h > 0) return `${h}${NB}h ${min % 60}${NB}min`;
  return `${min}${NB}min`;
}

// Stunden als Tage: „6,2 Tage“, „10 Tage“, „1 Tag“, „20 h“
export function tageText(h) {
  if (h === null || h === undefined || Number.isNaN(Number(h))) return "–";
  if (h < 36) return `${Math.round(h)}${NB}h`;
  const t = Math.round(h / 2.4) / 10;
  const s = String(t).replace(".", ",");
  return `${s}${NB}${s === "1" ? "Tag" : "Tage"}`;
}

// Gehalten von Soll: „8,4 von 10 Tagen“, „20 h von 10 Tagen“
export function gehaltenText(h, soll) {
  const s = tageText(soll).replace(/Tage$/, "Tagen");
  if (h === null || h === undefined || Number.isNaN(Number(h))) return `– von ${s}`;
  if (h < 36) return `${tageText(h)} von ${s}`;
  return `${tageText(h).replace(/\s+Tage?$/, "")} von ${s}`;
}

// Zeitspanne in Stunden: „1 Tag 13 h“ (kurz „1 T 13 h“), „2 Tage“, „13 h“, „45 min“
export function dauerText(h, kurz = false) {
  if (h === null || h === undefined || h === "" || Number.isNaN(Number(h))) return "–";
  const min = Math.round(Number(h) * 60);
  if (min < 60) return `${Math.max(0, min)}${NB}min`;
  const std = Math.round(min / 60);
  if (std < 24) return `${std}${NB}h`;
  const t = Math.floor(std / 24);
  const r = std % 24;
  const tage = kurz ? `${t}${NB}T` : `${t}${NB}${t === 1 ? "Tag" : "Tage"}`;
  return r ? `${tage} ${r}${NB}h` : tage;
}

// Auswahlliste der Gründe für ein vorzeitiges Ende (aus den Einstellungen der Integration)
export function gruendeListe(daten) {
  const e = (daten && daten.einstellungen) || {};
  return Array.isArray(e.vorzeitig_gruende) ? e.vorzeitig_gruende.filter((g) => typeof g === "string" && g.trim()) : GRUENDE.slice();
}

// Pulldown mit den Gründen und „+ Neuer Grund …“; ein Grund, der nicht (mehr) in der Liste steht, bleibt wählbar
export function grundAuswahl(gewaehlt, gruende) {
  const liste = gruende.slice();
  if (gewaehlt && gewaehlt !== NEU_GRUND && !liste.includes(gewaehlt)) liste.push(gewaehlt);
  return `<select data-pebs-az data-f="grund" class="voll" data-pebs-aw-neu="${NEU_GRUND}"><option value=""${gewaehlt ? "" : " selected"}>– bitte wählen –</option>${liste.map((g) => `<option value="${esc(g)}"${g === gewaehlt ? " selected" : ""}>${esc(g)}</option>`).join("")}<option value="${NEU_GRUND}"${gewaehlt === NEU_GRUND ? " selected" : ""}>+ Neuer Grund …</option></select>`;
}

// Wert für <input type="datetime-local"> in der HA-Zeitzone
export function alsEingabe(iso, tz) {
  const p = teile(iso, tz);
  return p ? `${p.j}-${p.m}-${p.t}T${p.h}:${p.min}` : "";
}

export function jetztEingabe(tz) {
  return alsEingabe(new Date(), tz);
}

function eingabeZuText(v) {
  return String(v || "").trim().replace("T", " ");
}

// GS1-Datum JJMMTT → JJJJ-MM-TT (TT „00“ = Monatsende)
export function gs1Datum(s) {
  if (!/^\d{6}$/.test(s || "")) return "";
  const j = 2000 + Number(s.slice(0, 2));
  const m = Number(s.slice(2, 4));
  let t = Number(s.slice(4, 6));
  if (m < 1 || m > 12 || t > 31) return "";
  if (t === 0) t = new Date(Date.UTC(j, m, 0)).getUTCDate();
  return `${j}-${pad(m)}-${pad(t)}`;
}

function gs1MitTrenner(s) {
  const out = [];
  let i = 0;
  let schutz = 0;
  while (i < s.length && schutz++ < 30) {
    if (s[i] === GS) {
      i++;
      continue;
    }
    let ai = null;
    for (const n of [2, 3]) {
      const k = s.slice(i, i + n);
      if (GS1_FEST[k] || GS1_VAR[k]) {
        ai = k;
        break;
      }
    }
    if (!ai) break;
    i += ai.length;
    if (GS1_FEST[ai]) {
      out.push([ai, s.slice(i, i + GS1_FEST[ai])]);
      i += GS1_FEST[ai];
    } else {
      let e = s.indexOf(GS, i);
      if (e < 0) e = s.length;
      out.push([ai, s.slice(i, e)]);
      i = e;
    }
  }
  return out;
}

// ohne Trennzeichen: Zerlegung suchen, die alles aufbraucht (jeder Bezeichner höchstens einmal)
function gs1Raten(s, i, benutzt, tiefe) {
  if (i >= s.length) return [];
  if (tiefe > 10) return null;
  for (const n of [2, 3]) {
    const ai = s.slice(i, i + n);
    if (benutzt.includes(ai)) continue;
    if (GS1_FEST[ai]) {
      const v = s.slice(i + n, i + n + GS1_FEST[ai]);
      if (v.length !== GS1_FEST[ai] || !/^\d+$/.test(v)) return null;
      const rest = gs1Raten(s, i + n + v.length, benutzt.concat([ai]), tiefe + 1);
      return rest ? [[ai, v]].concat(rest) : null;
    }
    if (GS1_VAR[ai]) {
      const start = i + n;
      const max = Math.min(GS1_VAR[ai], s.length - start);
      for (let len = 1; len <= max; len++) {
        const rest = start + len === s.length ? [] : gs1Raten(s, start + len, benutzt.concat([ai]), tiefe + 1);
        if (rest) return [[ai, s.slice(start, start + len)]].concat(rest);
      }
      return null;
    }
  }
  return null;
}

// Inhalt eines GS1-Codes vom Etikett: „]d2…“, mit GS-Trennzeichen oder als „(01)…(10)…“
export function gs1Parse(roh) {
  const s = String(roh || "").trim().replace(/^\][A-Za-z]\d/, "");
  let paare;
  if (/^\(\d{2,4}\)/.test(s)) {
    paare = [];
    const re = /\((\d{2,4})\)([^(]*)/g;
    let m;
    while ((m = re.exec(s))) paare.push([m[1], m[2].trim()]);
  } else if (s.includes(GS)) {
    paare = gs1MitTrenner(s);
  } else {
    paare = gs1Raten(s, 0, [], 0) || [];
  }
  const e = {};
  for (const [ai, v] of paare) if (!(ai in e)) e[ai] = v;
  return {
    gtin: e["01"] || e["02"] || "",
    ref: e["241"] || e["240"] || "",
    lot: e["10"] || "",
    hergestellt: gs1Datum(e["11"]),
    verwendbar_bis: gs1Datum(e["17"]),
    sn: e["21"] || "",
    roh: e,
  };
}

// Code von einer Transmitter-Verpackung?
export function istTransmitterCode(g) {
  return !!(g && ((g.gtin && TX_GTIN[g.gtin]) || /^STT-/i.test(g.ref || "")));
}

// Code von einem Sensor-Etikett?
export function istSensorCode(g, gelernt) {
  return !!(g && !istTransmitterCode(g) && ((g.gtin && ((gelernt && gelernt[g.gtin]) || MODELL_GTIN[g.gtin])) || /^STS-/i.test(g.ref || "")));
}

// Seriennummer aus einem Code ohne GS1-Daten (oben auf der Transmitter-Packung steht ein Code nur mit der SN)
export function snAusText(t) {
  let s = String(t || "").trim();
  if (s[0] === "]") s = s.slice(3);
  return /^[0-9A-Z]{6}(-[0-9])?$/i.test(s) ? s.toUpperCase() : "";
}

// Seriennummer ohne Endung „-1“ (die CGM-Integration meldet sie ohne)
export function snKern(sn) {
  return String(sn || "").trim().toUpperCase().replace(/-[0-9]$/, "");
}

export function modellAusGtin(gtin, gelernt) {
  if (!gtin) return "";
  return (gelernt && gelernt[gtin]) || MODELL_GTIN[gtin] || "";
}

// Code im Foto lesen: zuerst der eingebaute BarcodeDetector (nur https, Chrome/Android),
// sonst der eigene Data-Matrix-Leser (pebs-medikamente-dm.js, wird erst bei Bedarf geladen)
export async function barcodeLesen(bild, opt = {}) {
  let nurSn = null;
  const pruefen = (text, quelle) => {
    const g = gs1Parse(text);
    if (g.lot || g.gtin) return { gs1: g, roh: text, quelle };
    const sn = g.sn || snAusText(text);
    if (sn && !nurSn) nurSn = { gs1: { ...g, sn }, roh: text, quelle, nurSn: true };
    return null;
  };
  if (typeof window !== "undefined" && "BarcodeDetector" in window && !opt.ohneDetector) {
    try {
      const formate = await window.BarcodeDetector.getSupportedFormats();
      const wunsch = ["data_matrix", "qr_code", "aztec", "code_128", "pdf417"].filter((x) => formate.includes(x));
      if (wunsch.length) {
        const codes = await new window.BarcodeDetector({ formats: wunsch }).detect(bild);
        for (const c of codes) {
          const r = pruefen(c.rawValue, "detector");
          if (r) return r;
        }
      }
    } catch (e) {
      // weiter mit dem eigenen Leser
    }
  }
  let res = null;
  try {
    const f = Math.min(1, 2400 / Math.max(bild.width, bild.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bild.width * f));
    c.height = Math.max(1, Math.round(bild.height * f));
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bild, 0, 0, c.width, c.height);
    const daten = ctx.getImageData(0, 0, c.width, c.height);
    const dm = await import(new URL(`./pebs-medikamente-dm.js?v=${DXK_VERSION}`, import.meta.url).href);
    await new Promise((r) => setTimeout(r, 30));
    // bei mehreren Codes im Bild weitersuchen, bis einer GS1-Daten hat (Transmitter-Packung: SN-Code oben, UDI unten)
    const vollstaendig = (x) => {
      const g = gs1Parse(x.text);
      return !!(g.lot || g.gtin);
    };
    res = dm.dmLesenRgba(daten.data, c.width, c.height, { zeitMax: opt.zeitMax || 5000, pruefen: vollstaendig });
  } catch (e) {
    if (nurSn && opt.snReicht) return nurSn;
    return { fehler: "leser", roh: [String(e && e.message ? e.message : e)] };
  }
  if (res) {
    const r = pruefen(res.text, "eigen");
    if (r) return r;
  }
  if (nurSn && opt.snReicht) return nurSn;
  if (!res) return { fehler: "nichts" };
  return { fehler: "kein_gs1", roh: [res.text] };
}

export function dhlLink(nr) {
  return "https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=" + encodeURIComponent(nr || "");
}

function icon(name) {
  return `<ha-icon icon="${name}"></ha-icon>`;
}

// Zugeklappte Erklärung; ob offen oder zu, merkt sich die Karte in m.hilfeOffen. Leere Punkte (false, "") fallen weg.
export function hilfeHtml(m, key, titel, punkte, nachsatz = "") {
  const offen = m.hilfeOffen && m.hilfeOffen.has(key);
  return `<details class="pebs-hilfe" data-hilfe="${key}"${offen ? " open" : ""}><summary>${icon("mdi:help-circle-outline")}<span>${titel}</span><span class="pebs-hilfe-pfeil">${icon("mdi:chevron-down")}</span></summary><div class="pebs-hilfe-text"><ul>${punkte.filter(Boolean).map((p) => `<li>${p}</li>`).join("")}</ul>${nachsatz ? `<p>${nachsatz}</p>` : ""}</div></details>`;
}

export function hilfeAllgemeinHtml(m) {
  const assistent = ((m.daten && m.daten.gmail) || {}).quelle === "assistent";
  return hilfeHtml(m, "allgemein", "Wichtig zu wissen", [
    "<b>Mit zwei Fingern zoomen (neu in 1.38):</b> Das Foto eines Etiketts („Foto ansehen“) lässt sich mit zwei Fingern größer und kleiner ziehen; die Stelle zwischen den Fingern bleibt stehen, mit einem Finger schiebst du den Ausschnitt. Am Rechner: Strg + Mausrad. Gezoomt wird nur die Datei in ihrem Rahmen, nicht die ganze Seite.",
    "<b>Groß ansehen und drucken (neu in 1.39):</b> Das Foto eines Etiketts öffnet beim Antippen groß, auch das kleine Vorschaubild beim Fotografieren. Unter dem Foto steht „Foto drucken“. Dort gibt es Plus und Minus, zwei Finger zum Zoomen und „Drucken“: Das schickt es direkt an den Drucker zu Hause (Schwarzweiß voreingestellt; Farbe, Seiten und Exemplare wählst du vorher), gespeichert wird nichts. Das Kreuz oder die Zurück-Taste schließt die Ansicht, du bist wieder an derselben Stelle. Braucht den peBs Assistenten (ab 1.122).",
    "<b>Einstellungen in Feldern (neu in 1.34):</b> Was die CGM-Karte zeigt, änderst du so: Dashboard bearbeiten (Stift oben rechts), dann bei der Karte „Bearbeiten“. Alles steht dort in Feldern, ohne Code.",
    "<b>Entscheiden im Persönlichen Assistenten (neu in 1.30):</b> Kommt eine DHL-Sendung von Dexcom ohne Versand- oder Reklamationsmail, steht die Frage „Was war in der Sendung?“ jetzt im peBs Assistenten unter „Zu tun“ › „Zu entscheiden“ („Dexcom: Was war in der Sendung?“): <b>Inhalt eintragen …</b> fragt nach Art, Anzahl und Modell, <b>Zählt nicht</b> blendet die Sendung aus. Gefragt wird nur nach Sendungen der letzten 60 Tage (neu in 1.30.1) – ältere ändern am heutigen Bestand nichts und lassen sich weiter über „Korrigieren“ eintragen. Hier hat die Sendung den Knopf <b>Im Berater entscheiden</b>, und „Lieferung ist da“ springt bei einer unklaren Sendung ebenfalls direkt dorthin. „Korrigieren“ bleibt für alles Weitere (Zustellung, Notiz, Zeitraum). Ohne den Assistenten (oder mit einer Fassung vor 1.114) bleibt alles wie bisher.",
    "<b>Sprung in den Berater – und genau dorthin zurück (neu mit peBs Assistent 1.126):</b> „Im Berater entscheiden“ landet genau bei der betroffenen Sendung. Sie ist umrandet und steht oben im Bild. „Zurück zum Sensorbestand“ und die Zurück-Geste führen wieder an dieselbe Stelle – mit allem, was dort aufgeklappt war. Ist der Eintrag im Berater inzwischen erledigt oder zurückgestellt, geht es hier beim nächsten weiter. Gemerkt wird das nur auf diesem Gerät.",
    "Der Bestand je Modell rechnet sich so: Bestandsaufnahme (Inventur) plus Lieferungen minus gesetzte Sensoren. „Reicht bis“ schätzt, wann der letzte aufgebraucht ist.",
    assistent
      ? "Lieferungen, Versand, DHL-Meldungen und Support-Fälle kommen vom <b>peBs Assistenten</b>: Er sieht dein Postfach alle 10 Minuten und bei jeder neuen Mail an (nur lesend) und gibt Mails von Dexcom und DHL-Mails zu Dexcom-Sendungen gleich hierher – dort stehen sie auch im Reiter „E-Mails“. Der Briefumschlag oben lässt ihn sofort nachsehen; „Alle neu einlesen“ (Zahnrad › Mails) liest alle Dexcom-Mails seit dem eingestellten Tag über ihn noch einmal."
      : "Lieferungen, Versand, DHL-Meldungen und Support-Fälle liest die Integration selbst aus deinem Postfach (falls eingerichtet) – morgens, mittags und abends, nur lesend: nichts wird als gelesen markiert, verschoben oder gelöscht. Der Briefumschlag oben sieht sofort nach. Hat der peBs Assistent ein Postfach, kann er das übernehmen (Einstellungen › Geräte & Dienste › peBs Medikamente › Konfigurieren › Dexcom › Postfach „Über den peBs Assistenten“).",
    "Einen Sensorwechsel erkennt sie selbst, wenn eine CGM-Integration das Ende der Sitzung meldet. Sonst „Neuer Sensor“: Das Foto vom Etikett füllt GTIN, REF, LOT, Herstell- und Verfallsdatum und Seriennummer aus.",
    "Meldungen aufs Handy: Sensorwechsel fällig, neuer Sensor oder Transmitter erkannt, Sensor vorzeitig beendet, Transmitter wechseln, Lieferung überfällig, Bestand knapp, Ersatz fehlt, Folgerezept fällig – nachts mit Ruhezeit.",
    "Alles lässt sich korrigieren: Eintrag antippen und ändern. Laufzeiten je Modell, welche Meldungen kommen, Ruhezeit, Vorlauf, wie lange Fotos bleiben und die Inventur stehen im Zahnrad.",
    "Fotos vom Etikett bleiben nur einige Tage gespeichert (einstellbar) und liegen nicht öffentlich abrufbar.",
    "<b>Speichern:</b> Der Knopf in der Maske blinkt „Wird gespeichert …“ – danach meldet die Karte, was gespeichert ist. Klappt es nicht, zeigt der Knopf rot „✗ Nicht gespeichert“ und der Grund steht in der Maske.",
    "<b>Markieren und kopieren:</b> Texte und Zahlen lange antippen (Handy, Tablet) oder mit der Maus ziehen bzw. doppelt klicken – dann wie gewohnt kopieren. Solange etwas markiert ist, aktualisiert sich die Karte nicht, damit die Markierung bleibt; danach holt sie es nach.",
    "<b>Weitergeben und fragen:</b> Unter dem Überblick oben (aktueller Sensor, Bestand, Lieferung, Reklamationen, Folgerezept und Hinweise) stehen <b>Kopieren</b>, <b>Teilen</b>, <b>Als Aufgabe</b> und <b>Claude fragen</b>. Teilen schickt den Text an eine App (in der Android-App von Home Assistant „Teilen mit …“, dort „Nur einmal“ wählen), Als Aufgabe öffnet das Formular von peBs Familienaufgaben vorausgefüllt (Tag #Gesundheit, z. B. „Folgerezept besorgen“), Claude fragen schickt die Frage samt Text an den peBs Assistenten – die Antwort steht darunter. Unter der letzten Antwort von Claude steht <b>Antworten</b> (neu in 1.3): Das Feld öffnet sich genau dort, und Claude sieht beim Antworten seine Antwort davor.",
    "<b>Auswahllisten von A bis Z (neu in 1.18):</b> Auswahllisten mit Namen – zum Beispiel Personen, Kategorien, Konten oder Gruppen – sind alphabetisch sortiert, ebenso die Vorschläge, die beim Tippen in einem Feld erscheinen. Umlaute stehen bei ihrem Grundbuchstaben (Ä bei A), Groß- und Kleinschreibung spielt keine Rolle. Einträge wie „alle“, „automatisch“ oder „bitte wählen“ bleiben oben, ein Eintrag zum Neuanlegen bleibt unten. Listen mit eigener Reihenfolge – Zeiträume, Jahre, Sortierung, Zustand, Einheiten – bleiben, wie sie sind.",
    "<b>✕ zum Leeren:</b> Steht in einem Such- oder Eingabefeld etwas, zeigt es rechts ein ✕ – in Suchfeldern immer, in den anderen Feldern, während du darin schreibst (am Rechner auch beim Darüberfahren). Ein Tipp darauf leert das Feld; ein Suchfeld leert sich, ohne dass die Tastatur aufgeht. Strg+Z holt den Text gleich danach zurück. Datum und Uhrzeit haben kein ✕.",
    "<b>Zuletzt aktualisiert (neu in 1.13):</b> Beim ⟳ steht immer mit Datum und Uhrzeit, wann die Daten zuletzt geholt wurden. Drückst du darauf, dreht es sich, bis es fertig ist – danach steht dort die neue Zeit.",
    "<b>Im Postfach nachsehen:</b> Drückst du das Briefsymbol oben, wird es zum ⟳ und dreht sich mit pulsierendem Ring, bis das Postfach geprüft ist – danach kurz ein grünes ✓, bei einem Problem ein rotes ⚠. „Jetzt prüfen“ und „Alle neu einlesen“ in den Einstellungen zeigen es genauso am Knopf („Wird geprüft …“, dann „Geprüft“ mit ✓).",
    "<b>Ansicht bleibt stehen (neu in 1.2):</b> Was du antippst, bleibt an seiner Stelle auf dem Bildschirm – auch wenn die Karte neu zeichnet oder kurz lädt. Verschwindet es (etwa weil es erledigt ist), rückt das Nächste an seinen Platz. Aufgeklapptes rollt nur so weit ins Bild, dass sein Anfang zu sehen ist – nie mehr von selbst ganz nach oben. Sobald du selbst rollst, hält die Karte nichts mehr fest.",
  ]);
}

export function hilfeTabHtml(m) {
  const titel = "So funktioniert's";
  if (m.tab === "lieferungen") return hilfeHtml(m, "lieferungen", titel, [
    "Lieferungen kommen von selbst aus den Mails: Ankündigung mit Folgerezept, Versand mit Versorgungszeitraum, Webshop-Bestellungen, DHL-Status (unterwegs, kommt heute, verspätet, zugestellt) und Ersatzlieferungen.",
    "„Nächste Lieferung“ zeigt die angekündigte Sendung mit Zustellfrist. Antippen: „ist angekommen“, eigene Frist oder ausblenden.",
    "„+ Lieferung“ trägt eine Sendung von Hand ein. „zuordnen?“ heißt: Die Mail war nicht eindeutig – antippen und Art und Anzahl ergänzen.",
    "Lieferungen vor der letzten Bestandsaufnahme zählen nicht mehr zum Bestand.",
  ]);
  if (m.tab === "reklamationen") return hilfeHtml(m, "reklamationen", titel, [
    "Reklamieren: Sensor (oder Transmitter) antippen → „Reklamieren“.",
    "Support-Fälle aus den Mails ordnet die Integration selbst zu – mit Fallnummer und Antwort wie „Ersatz verschickt“. Ersatzbestellungen und Ersatzpakete (DHL) kommen zum offenen Fall.",
    "Ein Fall bleibt offen, bis der Ersatz da ist; fehlt er zu lange, kommt eine Meldung.",
  ]);
  return hilfeHtml(m, "sensoren", titel, [
    "<b>Neu in 1.24:</b> Die Knöpfe „Neuer Sensor“ (Kamera), „Aus Galerie“ und „Etikett-Foto aufnehmen“ gibt es nicht mehr. Lade das Etikett-Foto einfach in den Eingangsordner hoch (oder im peBs Assistenten) – es trägt sich von selbst beim passenden Sensor ein. „Sensor von Hand“ trägt einen Sensor ohne Foto ein.",
    "<b>Neu in 1.16:</b> Du kannst das Etikett-Foto auch im peBs Assistenten hochladen – es trägt sich dann von selbst bei dem Sensor ein, der bis zu 24 Stunden vor oder nach dem Foto gesetzt wurde. Der Bestand ändert sich dadurch nicht.",
    "Oben steht der laufende Sensor: Tag x von 10 (bzw. 15), Restzeit und Ende samt Nachlaufzeit. Antippen öffnet ihn zum Ändern.",
    "Endet ein Sensor deutlich vor dem geplanten Ende (Standard mehr als 12 Stunden), fragt die Karte nach dem Grund und ob er reklamiert wurde – „Ja“ legt die Reklamation an.",
    "G6: Die Kachel Transmitter zeigt Vorrat, den laufenden Transmitter und bis wann noch ein neuer Sensor damit startet. „Neuer Transmitter“ liest die Codes auf der Verpackung. Beim G7 steckt der Transmitter im Sensor.",
  ]);
}

function fehlerText(err) {
  return (err && (err.message || (err.body && err.body.message) || err.code)) || String(err);
}

function sensorById(daten, id) {
  return ((daten && daten.sensoren) || []).find((s) => s.id === id) || null;
}

function transmitterById(daten, id) {
  return (((daten && daten.transmitter) || {}).liste || []).find((x) => x.id === id) || null;
}

// Sensor oder Transmitter (beide reklamierbar)
function objektById(daten, id) {
  return sensorById(daten, id) || transmitterById(daten, id);
}

function txName(x) {
  return "Transmitter " + (x && x.sn ? x.sn : "ohne Nummer");
}

function ganz(x) {
  return String(Math.round(Number(x) || 0));
}

// Status eines Transmitters (G6, Laufzeit ab Aktivierung)
export function transmitterStatus(x) {
  if (!x) return { text: "", cls: "" };
  if (x.status === "laeuft") return { text: x.tag ? `Tag ${x.tag} von ${ganz(x.soll_tage || 90)}` : "läuft", cls: "ok" };
  if (x.status === "abgelaufen") return { text: "abgelaufen", cls: "warn" };
  if (x.status === "vorzeitig") return { text: `nur ${ganz(x.gehalten_tage)} Tage`, cls: "rot" };
  if (x.status === "verbraucht") return { text: `${ganz(x.gehalten_tage)} Tage genutzt`, cls: "" };
  return { text: x.status || "", cls: "" };
}

// Status eines Sensors für Liste und Kopf
export function sensorStatus(s) {
  if (!s) return { text: "", cls: "" };
  if (s.status === "laeuft") return { text: s.tag ? `läuft · Tag ${s.tag}` : "läuft", cls: "ok" };
  if (s.status === "nachlauf") return { text: "Nachlaufzeit", cls: "warn" };
  if (s.status === "abgelaufen") return { text: "abgelaufen", cls: "warn" };
  if (s.status === "vorzeitig") {
    const ok = s.frueher_h !== null && s.frueher_h !== undefined;
    return { text: ok ? `${dauerText(s.frueher_h, true)} zu früh` : `nur ${tageText(s.gehalten_h)}`, cls: "rot" };
  }
  if (s.status === "verbraucht") return { text: `${tageText(s.gehalten_h)} gehalten`, cls: "" };
  return { text: s.status || "", cls: "" };
}

/** Rückmeldung nach „Jetzt im Postfach nachsehen“: eine automatisch schon gelesene Mail ist keine „neue“ mehr –
 * daher immer die neueste Mail nennen, damit klar ist, dass sie angekommen ist. */
export function gmailMeldung(r, tz, heute) {
  const kurz = (x) => (x && x.datum ? `${tagZeit(x.datum, tz, heute)} · ${x.text || ""}` : "");
  const n = (r && r.neu) || 0;
  if (n === 1 && kurz(r.neu_neueste)) return `1 neue Mail gelesen: ${kurz(r.neu_neueste)}.`;
  if (n > 0) return `${n} neue Mails gelesen${kurz(r.neu_neueste) ? `, neueste: ${kurz(r.neu_neueste)}` : ""}.`;
  return `Keine neuen Mails.${kurz(r && r.neueste) ? ` Zuletzt eingegangen: ${kurz(r.neueste)} (schon eingelesen).` : ""}`;
}

export function fallText(f, tz) {
  if (!f) return "";
  let t = FALL_STATUS[f.status] || f.status || "";
  if (f.status === "erhalten" && f.ersatz_erhalten_am) t += " " + datumText(f.ersatz_erhalten_am, tz, false);
  return t;
}

function fallCls(f) {
  if (!f) return "";
  if (f.status === "erhalten" || f.status === "erledigt") return "ok";
  if (f.status === "abgelehnt") return "";
  return f.historisch ? "" : "warn";
}

function lieferungTitel(L, tz) {
  if (L.art === "quartal" && L.zeitraum_von) return `Quartal ${datumText(L.zeitraum_von, tz, false)}–${datumText(L.zeitraum_bis, tz)}`;
  if (L.art === "ersatz") return (!L.anzahl && L.transmitter ? "Ersatz-Transmitter" : "Ersatzsensor") + (L.faelle && L.faelle.length && !String(L.faelle[0]).startsWith("K-") ? ` · Fall ${L.faelle[0]}` : "");
  if (L.art === "shop") return "Webshop" + (L.bestellnr ? ` ${L.bestellnr}` : "");
  return ART_NAME[L.art] || L.art;
}

function lieferungDatum(L) {
  return L.zugestellt_am || L.versendet || L.bestellt || "";
}

// ---------- Karte (HTML) ----------

function heroHtml(m) {
  const d = m.daten;
  const s = d.aktuell;
  if (!s) {
    return `<div class="hero leerhero" data-a="sensor-neu" role="button" tabindex="0">${icon("mdi:needle")}<div><b>Kein aktueller Sensor</b><span>Neuen Sensor von Hand eintragen</span></div></div>`;
  }
  const jetzt = m.jetzt;
  const start = new Date(s.start || s.gesetzt).getTime();
  const ende = new Date(s.ende).getTime();
  const anteil = Math.max(0, Math.min(1, (jetzt - start) / Math.max(1, ende - start)));
  const rest = ende - jetzt;
  const st = sensorStatus(s);
  const soll = s.soll_h ? Math.round(s.soll_h / 24) : 10;
  let zeile1;
  if (s.status === "laeuft") zeile1 = `noch <b>${restText(rest)}</b>`;
  else if (s.status === "nachlauf") zeile1 = `<b>Nachlaufzeit</b> bis ${esc(tagZeit(s.nachlauf_bis, m.tz, m.heute))}`;
  else zeile1 = `<b>abgelaufen</b> seit ${esc(tagZeit(s.ende, m.tz, m.heute))}`;
  const warnBar = s.status === "laeuft" && rest < 24 * 3600000;
  return `<div class="hero" data-a="sensor" data-id="${esc(s.id)}" role="button" tabindex="0">
  <div class="h1">${icon("mdi:needle")}<span class="hm">${esc(s.modell || "?")}</span><span class="hs ${st.cls}">${s.status === "laeuft" && s.tag ? `Tag ${s.tag} von ${soll}` : esc(st.text)}</span><span class="spacer"></span><span class="hz">${zeile1}</span></div>
  <div class="bar${warnBar ? " warn" : ""}${s.status !== "laeuft" ? " aus" : ""}"><span style="width:${(anteil * 100).toFixed(1)}%"></span></div>
  <div class="h2"><span>gesetzt ${esc(tagZeit(s.gesetzt, m.tz, m.heute))}</span><span>endet ${esc(tagZeit(s.ende, m.tz, m.heute))}</span></div>
  ${s.lot ? `<div class="h3">LOT ${esc(s.lot)}${s.verwendbar_bis ? ` · verwendbar bis ${esc(datumText(s.verwendbar_bis, m.tz))}` : ""}</div>` : (s.quelle === "automatisch" ? `<div class="h3 warnt" data-a="foto-sensor" data-id="${esc(s.id)}" role="button" tabindex="0">${icon("mdi:camera-outline")} Etikett-Daten fehlen – jetzt fotografieren</div>` : "")}
</div>`;
}

function kachel(a, ic, label, wert, unter, cls) {
  return `<button class="kachel${cls ? " " + cls : ""}" data-a="${a}"><span class="kl">${icon(ic)}${esc(label)}</span><span class="kw">${wert}</span><span class="ks">${unter || NB}</span></button>`;
}

function kachelnHtml(m) {
  const d = m.daten;
  const b = d.bestand;
  // Bestand
  let bw;
  let bu;
  let bcls = "";
  if (!b) {
    bw = "<b>?</b>";
    bu = "Inventur fehlt";
    bcls = "warn";
  } else {
    bw = `<b>${b.gesamt}</b><span>${b.gesamt === 1 ? "Sensor" : "Sensoren"}</span>`;
    const teileM = Object.entries(b.je_modell || {}).filter(([, n]) => n !== 0).map(([mo, n]) => `${n}× ${mo}`);
    bu = (teileM.length ? teileM.join(", ") + " · " : "") + (d.reicht_bis ? `reicht bis ${tagZeit(d.reicht_bis, m.tz, m.heute, false)}` : "");
    if (b.gesamt <= 1) bcls = "warn";
    if (b.gesamt < 0) bcls = "rot";
  }
  // Lieferung
  let lw = "<b>–</b>";
  let lu = "nichts angekündigt";
  let lcls = "";
  const unterwegs = (d.lieferungen || []).filter((L) => (d.unterwegs || []).includes(L.id));
  if (unterwegs.length) {
    const L = unterwegs[0];
    lw = `<b class="klein-b">${esc(LIEF_STATUS[L.status] || L.status)}</b>`;
    lu = (L.art === "ersatz" ? "Ersatz" : `${L.anzahl}× ${L.modell || ""}`) + (L.erwartet ? ` · erwartet ${datumText(L.erwartet, m.tz, false)}` : "");
    lcls = "gut";
  } else if (d.naechste) {
    const n = d.naechste;
    if (n.status === "ueberfaellig") {
      lw = `<b class="klein-b">überfällig</b>`;
      lu = `sollte bis ${datumText(n.frist, m.tz, false)} da sein`;
      lcls = "rot";
    } else {
      lw = `<b class="klein-b">angekündigt</b>`;
      lu = n.vorbereitung_ab ? `Vorbereitung ab ${datumText(n.vorbereitung_ab, m.tz, false)}` : `Versand ${datumText(n.versand_geplant, m.tz, false)}`;
    }
  }
  // Reklamationen
  const offen = (d.faelle || []).filter((f) => !f.historisch && ["offen", "zugesagt", "bestellt", "unterwegs"].includes(f.status));
  const rw = `<b>${offen.length}</b><span>offen</span>`;
  let ru = "";
  let rcls = "";
  if (offen.length) {
    ru = fallText(offen[0], m.tz);
    rcls = "warn";
  } else {
    const letzte = (d.faelle || [])[0];
    ru = letzte ? `${datumText(letzte.datum, m.tz, false)}: ${FALL_KURZ[letzte.status] || letzte.status}` : "keine";
  }
  // Folgerezept
  const rz = d.folgerezept;
  let zw = "<b>–</b>";
  let zu = "kein Termin bekannt";
  let zcls = "";
  if (rz) {
    zw = `<b class="klein-b">${esc(datumText(rz.bis, m.tz))}</b>`;
    if (rz.verschickt) {
      zu = `verschickt ${datumText(rz.verschickt_am, m.tz, false)} ✓`;
      zcls = "gut";
    } else {
      const tage = Math.round((new Date(rz.bis + "T12:00:00").getTime() - m.jetzt) / 86400000);
      zu = tage >= 0 ? `noch ${tage} Tage` : "Termin vorbei";
      const vor = (d.einstellungen && d.einstellungen.rezept_vorlauf_tage) || 28;
      if (tage <= vor) zcls = "warn";
    }
  }
  // Transmitter (G6)
  const tx = d.transmitter;
  let txk = "";
  if (tx && tx.relevant) {
    const ta = tx.aktuell;
    const tb = tx.bestand;
    const vor = Number((d.einstellungen || {}).transmitter_vorlauf_tage ?? 7);
    const tw = tb ? `<b>${tb.anzahl}</b><span>im Vorrat</span>` : "<b>?</b><span>Vorrat zählen</span>";
    let tu;
    let tcls = "";
    const bisW = ta && ta.status === "laeuft" && tx.wechsel_am ? (new Date(tx.wechsel_am).getTime() - m.jetzt) / 86400000 : null;
    if (ta && ta.status === "laeuft") {
      tu = (ta.sn ? ta.sn + " · " : "") + (tx.wechsel_am ? `Wechsel ${tagZeit(tx.wechsel_am, m.tz, m.heute, false)}` : `bis ${datumText(ta.ende, m.tz, false)}`);
      if (bisW !== null && bisW <= vor) tcls = "warn";
    } else if (ta) {
      tu = `abgelaufen ${datumText(ta.ende, m.tz, false)} – neuen eintragen`;
      tcls = "warn";
    } else {
      tu = "aktueller noch nicht eingetragen";
    }
    if (tb && (tb.anzahl < 0 || (tb.anzahl === 0 && (tcls === "warn" || (bisW !== null && bisW <= 30))))) tcls = tcls === "warn" || tb.anzahl < 0 ? "rot" : "warn";
    txk = kachel("transmitter", "mdi:access-point", "Transmitter", tw, tu, (tcls ? tcls + " " : "") + "tx");
  }
  return `<div class="kacheln${txk ? " mit-tx" : ""}">
${kachel("tab-sensoren", "mdi:package-variant", "Bestand", bw, bu, bcls)}
${kachel("naechste", "mdi:truck-delivery-outline", "Lieferung", lw, lu, lcls)}
${kachel("tab-reklamationen", "mdi:message-alert-outline", "Reklamationen", rw, ru, rcls)}
${kachel("rezept", "mdi:file-document-outline", "Folgerezept", zw, zu, zcls)}
${txk}
</div>`;
}

// HTML eines Bereichs als lesbarer Text (Kacheln als „Name: Wert: Zusatz“)
function htmlText(h) {
  return String(h || "")
    .replace(/<ha-icon[^>]*><\/ha-icon>/g, "")
    .replace(/<\/span><span class="k[ws]">/g, ": ")
    .replace(/<\/(div|button|p|li)>/g, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|\u00a0/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .split("\n").map((z) => z.replace(/\s+/g, " ").replace(/\s+:/g, ":").trim()).filter((z) => z && !/^:?$/.test(z)).join("\n");
}

// Leiste „Weitergeben“ (Kopieren, Teilen, Als Aufgabe, Claude fragen) für den Überblick oben – nur in der Karte (m.wg)
function wgUeberblickHtml(m) {
  if (!m || typeof m.wg !== "function" || !m.daten) return "";
  const text = [heroHtml(m), kachelnHtml(m), hinweiseHtml(m)].map(htmlText).filter(Boolean).join("\n");
  return m.wg("ueberblick", "Dexcom-Sensoren: Überblick", text);
}

function hinweiseHtml(m) {
  const w = (m.daten.warnungen || []).filter((x) => x.art !== "foto");
  if (!w.length) return "";
  const ic = { lieferung: "mdi:truck-alert-outline", knapp: "mdi:package-variant-remove", ersatz: "mdi:message-alert-outline", rezept: "mdi:file-document-alert-outline", bestand: "mdi:alert-outline", inventur: "mdi:clipboard-list-outline", sendung: "mdi:package-variant-closed-check", transmitter: "mdi:access-point" };
  return w.map((x) => (x.art === "vorzeitig" && x.id
    // Frage nach dem Grund: antippen öffnet sie
    ? `<div class="hinweis frage" data-a="vorzeitig-frage" data-id="${esc(x.id)}" role="button" tabindex="0">${icon("mdi:comment-question-outline")}<span>${esc(x.text)}</span>${icon("mdi:chevron-right")}</div>`
    : `<div class="hinweis warn">${icon(ic[x.art] || "mdi:alert-outline")}<span>${esc(x.text)}</span></div>`)).join("");
}

function sensorZeile(s, m) {
  const st = sensorStatus(s);
  const f = s.fall_info;
  const p = teile(s.gesetzt, m.tz);
  const titel = [s.modell || "?", s.lot ? `LOT ${s.lot}` : s.quelle === "automatisch" ? "automatisch erkannt" : s.quelle === "verlauf" ? "aus dem Verlauf" : ""].filter(Boolean).join(" · ");
  const chips = [`<span class="badge ${st.cls}">${esc(st.text)}</span>`];
  const vorzeitig = s.status === "vorzeitig";
  // vorzeitig beendet: Grund (oder die offene Frage danach) und ob reklamiert wurde
  if (vorzeitig && s.frage_offen) chips.push(`<span class="badge warn" data-a="vorzeitig-frage" data-id="${esc(s.id)}" role="button" tabindex="0">${icon("mdi:comment-question-outline")}Grund?</span>`);
  else if (vorzeitig && s.ende_grund) chips.push(`<span class="badge grund" title="${esc(s.ende_grund)}">${esc(s.ende_grund)}</span>`);
  if (s.reklamation && s.reklamation.am) chips.push(`<span class="badge ${fallCls(f)}">${icon("mdi:message-alert-outline")}reklamiert ${esc(datumText(s.reklamation.am, m.tz, false))}${f ? " · " + esc(fallText(f, m.tz)) : ""}</span>`);
  else if (vorzeitig && !s.frage_offen) chips.push(`<span class="badge">nicht reklamiert</span>`);
  if (s.verfall_ueberschritten) chips.push(`<span class="badge rot">Verfall überschritten</span>`);
  if (s.foto && s.foto.id) chips.push(`<span class="badge">${icon("mdi:camera-outline")}Foto</span>`);
  return `<div class="z" data-a="sensor" data-id="${esc(s.id)}" role="button" tabindex="0">
  <div class="zt"><b>${p ? `${p.t}.${p.m}.` : "–"}</b><span>${p ? `${p.h}:${p.min}` : ""}</span></div>
  <div class="zm"><div class="z1"><span class="weg">${esc(titel)}</span></div><div class="z2">${chips.join("")}</div></div>
  <div class="zr">${icon("mdi:chevron-right")}</div>
</div>`;
}

function sensorenHtml(m) {
  const liste = m.daten.sensoren || [];
  // ab 1.24.0 ohne „Neuer Sensor“ (Kamera) und „Aus Galerie“: Das Etikett-Foto kommt über den Eingangsordner bzw. den peBs Assistenten
  const kopf = `<div class="leiste"><button class="knopf2" data-a="sensor-neu">${icon("mdi:plus")}Sensor von Hand</button><span class="klein">Etikett-Foto einfach in den Eingangsordner hochladen – es trägt sich von selbst beim Sensor ein</span></div>`;
  if (!liste.length) return kopf + `<div class="leer">Noch keine Sensoren eingetragen.</div>`;
  return kopf + liste.map((s) => sensorZeile(s, m)).join("");
}

function naechsteZeile(n, m) {
  const ueber = n.status === "ueberfaellig";
  const was = n.vorbereitung_ab ? `Vorbereitung ab ${datumText(n.vorbereitung_ab, m.tz, false)}` : `Versand geplant ${datumText(n.versand_geplant, m.tz, false)}`;
  return `<div class="z naechste${ueber ? " rot" : ""}" data-a="naechste" role="button" tabindex="0">
  <div class="zt">${icon(ueber ? "mdi:truck-alert-outline" : "mdi:truck-outline")}</div>
  <div class="zm"><div class="z1"><span class="weg">Nächste Lieferung</span><span class="badge ${ueber ? "rot" : ""}">${ueber ? "überfällig" : "angekündigt"}</span></div>
  <div class="z2">${esc(was)} · Zustellung bis ${esc(datumText(n.frist, m.tz, false))}</div></div>
  <div class="zr">${icon("mdi:chevron-right")}</div>
</div>`;
}

function lieferungZeile(L, m) {
  const p = teile(lieferungDatum(L), m.tz);
  const st = LIEF_STATUS[L.status] || L.status;
  let z2 = [];
  if (L.anzahl || (L.art !== "unbekannt" && !L.transmitter)) z2.push(L.modell ? `${L.anzahl}×${NB}${L.modell}` : `${L.anzahl}${NB}${L.anzahl === 1 ? "Sensor" : "Sensoren"}`);
  if (L.transmitter) z2.push(`${L.transmitter}${NB}Transmitter`);
  if (L.status === "zugestellt") z2.push(`zugestellt ${datumText(L.zugestellt_am, m.tz, false)}${L.zugestellt_angenommen ? " (angenommen)" : ""}`);
  else z2.push(st + (L.erwartet ? ` · erwartet ${datumText(L.erwartet, m.tz, false)}` : ""));
  const cls = L.aus ? " aus" : "";
  const badge = L.status !== "zugestellt" ? `<span class="badge gut">${esc(st)}</span>` : L.art === "unbekannt" ? `<span class="badge warn">zuordnen?</span>` : "";
  return `<div class="z${cls}" data-a="lieferung" data-id="${esc(L.id)}" role="button" tabindex="0">
  <div class="zt"><b>${p ? `${p.t}.${p.m}.` : "–"}</b><span>${p ? p.j : ""}</span></div>
  <div class="zm"><div class="z1"><span class="weg">${esc(lieferungTitel(L, m.tz))}</span>${badge}</div><div class="z2">${esc(z2.join(" · "))}${L.aus ? " · ausgeblendet" : ""}</div></div>
  <div class="zr">${L.anzahl ? `<b>+${L.anzahl}</b>` : icon("mdi:chevron-right")}</div>
</div>`;
}

function lieferungenHtml(m) {
  const d = m.daten;
  const kopf = `<div class="leiste"><button class="knopf" data-a="lieferung-neu">${icon("mdi:plus")}Lieferung</button><span class="klein">Kommt sonst automatisch aus den Mails</span></div>`;
  const teile2 = [];
  if (d.naechste) teile2.push(naechsteZeile(d.naechste, m));
  const inv = d.inventur && d.inventur.zeit ? new Date(d.inventur.zeit).getTime() : null;
  let getrennt = false;
  for (const L of d.lieferungen || []) {
    const t = lieferungDatum(L) ? new Date(lieferungDatum(L)).getTime() : null;
    if (inv && t && t <= inv && !getrennt) {
      teile2.push(`<div class="tag-kopf"><span>Vor der Bestandsaufnahme am ${esc(datumText(d.inventur.zeit, m.tz))} – zählt nicht mehr</span></div>`);
      getrennt = true;
    }
    teile2.push(lieferungZeile(L, m));
  }
  const g = d.gmail || {};
  const fuss = `<div class="summe">${g.fehler ? `⚠️ ${esc(g.fehler)} · ` : ""}Mails: ${g.mails || 0} von Dexcom/DHL${g.stand ? `, zuletzt geprüft ${esc(tagZeit(g.stand, m.tz, m.heute))}` : ""}</div>`;
  // kurz (ab 1.24.0, für die Teilansicht unter Verlauf › Bestand): zuerst nur die neuesten zeigen
  const kurz = Number(m.cfg && m.cfg.kurz) || 0;
  let mehr = "";
  if (kurz && !m.alleLief && teile2.length > kurz) {
    mehr = `<div class="leiste"><button class="knopf2" data-a="lief-alle" data-pebs-weiter>${icon("mdi:chevron-down")}Alle ${teile2.length} Lieferungen zeigen</button></div>`;
    teile2.length = kurz;
  }
  return kopf + (teile2.length ? teile2.join("") : `<div class="leer">Noch keine Lieferungen erkannt.</div>`) + mehr + fuss;
}

function fallZeile(f, m) {
  const p = teile(f.datum, m.tz);
  const s = f.sensor ? sensorById(m.daten, f.sensor) : null;
  const titel = f.quelle === "mail" ? `Fall ${f.id}` + (f.nummern && f.nummern.length > 1 ? ` (+${f.nummern.length - 1})` : "") : "Reklamation" + (f.nummern && f.nummern[0] ? ` · Fall ${f.nummern[0]}` : "");
  const z2 = [fallText(f, m.tz)];
  if (f.antwort === "kulanz") z2.push("Kulanz");
  if (s) z2.push(`Sensor vom ${datumText(s.gesetzt, m.tz, false)}`);
  const tr = f.sensor && !s ? transmitterById(m.daten, f.sensor) : null;
  if (tr) z2.push(txName(tr));
  if (f.historisch) z2.push("vor der Bestandsführung");
  const icn = f.status === "erhalten" ? "mdi:check-circle-outline" : f.status === "erledigt" ? "mdi:check" : f.status === "abgelehnt" ? "mdi:close-circle-outline" : f.status === "bestellt" ? "mdi:package-variant-closed" : "mdi:clock-outline";
  return `<div class="z" data-a="fall" data-id="${esc(f.id)}" role="button" tabindex="0">
  <div class="zt"><b>${p ? `${p.t}.${p.m}.` : "–"}</b><span>${p ? p.j : ""}</span></div>
  <div class="zm"><div class="z1"><span class="weg">${esc(titel)}</span></div><div class="z2"><span class="badge ${fallCls(f)}">${esc(z2[0])}</span>${esc(z2.slice(1).join(" · "))}</div></div>
  <div class="zr fall-${esc(f.status)}">${icon(icn)}</div>
</div>`;
}

function faelleHtml(m) {
  const liste = m.daten.faelle || [];
  const kopf = `<div class="erkl klein">Reklamieren: Sensor antippen → „Reklamieren“. Support-Fälle aus den Mails (Fallnummer) werden automatisch zugeordnet, Ersatzbestellungen und Ersatzpakete (DHL) dem offenen Fall.</div>`;
  if (!liste.length) return kopf + `<div class="leer">Keine Reklamationen.</div>`;
  const offen = liste.filter((f) => ["offen", "zugesagt", "bestellt", "unterwegs"].includes(f.status) && !f.historisch);
  const rest = liste.filter((f) => !offen.includes(f));
  return kopf + offen.map((f) => fallZeile(f, m)).join("") + (offen.length && rest.length ? `<div class="tag-kopf"><span>Erledigt / früher</span></div>` : "") + rest.map((f) => fallZeile(f, m)).join("");
}

export function karteHtml(m) {
  const d = m.daten;
  const status = m.fehler
    ? `<div class="status fehler">${icon("mdi:alert-circle-outline")}<span>${esc(m.fehler)}</span></div>`
    : m.meldung
      ? `<div class="status ok">${icon("mdi:check")}<span>${esc(m.meldung)}</span></div>`
      : "";
  let inhalt = "";
  const ansicht = ansichtVon(m.cfg);
  if (!d) inhalt = m.fehler ? "" : `<div class="leer">Lade Dexcom-Daten …</div>`;
  else if (m.tab === "lieferungen") inhalt = lieferungenHtml(m);
  else if (m.tab === "reklamationen") inhalt = faelleHtml(m);
  else inhalt = sensorenHtml(m);
  // Teilansichten (ab 1.24.0)
  if (ansicht === "keine") return "";
  if (ansicht === "einstellungen") return `<div class="einst-rahmen">${status}${d ? "" : inhalt}<slot></slot></div>`;
  if (ansicht === "kacheln") {
    return `<ha-card class="teil bunt">${m.cfg.titel ? `<div class="teil-titel">${icon("mdi:access-point")}<span>${esc(m.cfg.titel)}</span></div>` : ""}${status}${d ? heroHtml(m) + kachelnHtml(m) + hinweiseHtml(m) : inhalt}</ha-card>`;
  }
  if (ansicht !== "alles") {
    const stand = d && ansicht !== "reklamationen" ? `<div class="kopf">${m.cfg.titel ? `<div class="titel">${esc(m.cfg.titel)}</div>` : ""}<span class="spacer"></span>${m.laedt ? `<span class="lade" title="Lade …">${icon("mdi:loading")}</span>` : ""}<span class="pebs-stand">${pebsStand((d.gmail || {}).stand)}</span>
  <button class="icon" data-a="gmail" data-pebs-ak${m.gmailLaeuft ? '="laeuft"' : ""} title="Jetzt im Postfach nachsehen">${icon("mdi:email-search-outline")}</button>
  <button class="icon" data-a="einstellungen" title="Einstellungen für Sensoren, Lieferungen und Reklamationen">${icon("mdi:cog-outline")}</button></div>` : "";
    return `<ha-card class="teil">${stand}${status}<div class="inhalt">${d && m.cfg.hilfe !== false ? hilfeTabHtml(m) : ""}${inhalt}</div></ha-card>`;
  }
  return `<ha-card>
<div class="kopf">
  ${m.cfg.titel ? `<div class="titel">${esc(m.cfg.titel)}</div>` : ""}
  <span class="spacer"></span>
  ${m.laedt ? `<span class="lade" title="Lade …">${icon("mdi:loading")}</span>` : ""}
  ${d ? `<span class="pebs-stand">${pebsStand((d.gmail || {}).stand)}</span>` : ""}
  <button class="icon" data-a="gmail" data-pebs-ak${m.gmailLaeuft ? '="laeuft"' : ""} title="Jetzt im Postfach nachsehen"${d ? "" : " disabled"}>${icon("mdi:email-search-outline")}</button>
  <button class="icon" data-a="einstellungen" title="Einstellungen"${d ? "" : " disabled"}>${icon("mdi:cog-outline")}</button>
</div>
${status}
${d ? heroHtml(m) + kachelnHtml(m) + hinweiseHtml(m) + wgUeberblickHtml(m) + hilfeAllgemeinHtml(m) : ""}
<div class="tabs" role="tablist">${TABS.map(([k, n]) => `<button role="tab" data-a="tab" data-v="${k}" class="${m.tab === k ? "an" : ""}" aria-selected="${m.tab === k}">${n}${k === "reklamationen" && d ? zaehler(d) : ""}</button>`).join("")}</div>
<div class="inhalt">${d ? hilfeTabHtml(m) : ""}${inhalt}</div>
</ha-card>`;
}

function zaehler(d) {
  const n = (d.faelle || []).filter((f) => !f.historisch && ["offen", "zugesagt", "bestellt", "unterwegs"].includes(f.status)).length;
  return n ? ` <span class="zahl">${n}</span>` : "";
}

// ---------- Dialoge ----------

function dKopf(titel, d) {
  return `<div class="kopf"><h2>${esc(titel)}</h2><button class="icon" data-a="zu" title="Schließen"${d.busy ? " disabled" : ""}>${icon("mdi:close")}</button></div>`;
}

function dFuss(links, rechts) {
  return `<div class="fuss">${links}<span class="spacer"></span>${rechts}</div>`;
}

function knopf(a, text, cls, d, ic, v) {
  return `<button class="btn${cls ? " " + cls : ""}" data-a="${a}"${v !== undefined ? ` data-v="${esc(v)}"` : ""}${d.busy ? " disabled" : ""}>${ic ? icon(ic) : ""}${esc(text)}</button>`;
}

function feld(label, inhalt, neben) {
  return `<div class="zeile"><label>${esc(label)}</label>${inhalt}${neben ? `<div class="neben">${neben}</div>` : ""}</div>`;
}

function eingabe(f, wert, opt = {}) {
  return `<input type="${opt.type || "text"}"${opt.mode ? ` inputmode="${opt.mode}"` : ""} data-f="${f}" value="${esc(wert)}"${opt.ph ? ` placeholder="${esc(opt.ph)}"` : ""} class="${opt.cls || "voll"}" autocomplete="off"${opt.min !== undefined ? ` min="${opt.min}"` : ""}${opt.max !== undefined ? ` max="${opt.max}"` : ""}${opt.step ? ` step="${opt.step}"` : ""}>`;
}

function textfeld(f, wert, ph) {
  return `<textarea data-f="${f}" rows="2" class="voll"${ph ? ` placeholder="${esc(ph)}"` : ""}>${esc(wert)}</textarea>`;
}

function chips(f, werte, aktiv, namen) {
  return `<div class="chips">${werte.map((w) => `<button class="${w === aktiv ? "an" : ""}" data-a="chip" data-f="${f}" data-v="${esc(w)}">${esc((namen && namen[w]) || w)}</button>`).join("")}</div>`;
}

function schalter(f, an, text, klein) {
  return `<label class="schalter"><input type="checkbox" data-f="${f}"${an ? " checked" : ""}><span>${esc(text)}</span>${klein ? `<small>${esc(klein)}</small>` : ""}</label>`;
}

function wert(label, haupt, neben) {
  if (haupt === null || haupt === undefined || haupt === "") return "";
  return `<div class="wert"><span class="wl">${esc(label)}</span><span class="ww">${haupt}${neben ? `<small>${neben}</small>` : ""}</span></div>`;
}

function fehlerZeile(d) {
  return d.fehler ? `<div class="fehler">${esc(d.fehler)}</div>` : "";
}

function sensorAnsicht(d, m) {
  const s = sensorById(m.daten, d.id) || d.e;
  const st = sensorStatus(s);
  const r = s.reklamation;
  const f = s.fall_info;
  const tz = m.tz;
  const quelle = { foto: "Etikett-Foto", hand: "von Hand", automatisch: "automatisch erkannt (CGM-Integration)", verlauf: "aus dem HA-Verlauf nachgetragen" }[s.quelle] || s.quelle;
  let lauf = "";
  if (s.status === "laeuft") lauf = `noch ${restText(new Date(s.ende).getTime() - m.jetzt)}`;
  else if (s.gehalten_h !== null && s.gehalten_h !== undefined) lauf = gehaltenText(s.gehalten_h, s.soll_h);
  const vorzeitig = s.status === "vorzeitig";
  // wie viel früher als geplant (auch bei einem normalen Wechsel kurz vor dem Ende)
  const frueher = s.frueher_h !== null && s.frueher_h !== undefined && s.frueher_h >= 0.5 && s.entfernt_eff
    ? wert("Früher beendet", `<b>${esc(dauerText(s.frueher_h))}</b> vor dem geplanten Ende`, vorzeitig ? "" : "gilt als normaler Wechsel")
    : "";
  let vorz = "";
  if (vorzeitig) {
    const vz = s.vorzeitig || null;
    const reklamiertText = r && r.am ? "ja" : vz ? "nein" : "";
    vorz = `<div class="abschnitt">Vorzeitiges Ende</div>
${s.frage_offen ? `<div class="frage">${icon("mdi:comment-question-outline")}<span>Warum wurde der Sensor ${esc(dauerText(s.frueher_h))} früher beendet${r && r.am ? "" : " – und wurde er reklamiert"}?</span></div>` : ""}
${wert("Grund", s.ende_grund ? esc(s.ende_grund) : "")}
${wert("Reklamiert", reklamiertText, reklamiertText === "nein" ? "Später doch reklamiert? Unten unter „Reklamiert …“ eintragen." : "")}
<div class="aktionen">${knopf("vorzeitig", s.frage_offen ? "Grund angeben" : "Ändern", s.frage_offen ? "haupt" : "", d, s.frage_offen ? "mdi:comment-question-outline" : "mdi:pencil-outline")}</div>`;
  }
  let rek = "";
  if (r && r.am) {
    rek = `<div class="abschnitt">Reklamation</div>
${wert("Reklamiert", esc(datumText(r.am, tz)))}
${wert("Fall", r.fall ? esc(r.fall) : f && f.quelle === "mail" ? esc(f.id) + " <small>(automatisch zugeordnet)</small>" : "")}
${wert("Ausgefallen", r.ausfall_am ? esc(tagZeit(r.ausfall_am, tz, m.heute)) : "")}
${wert("Grund", r.grund ? esc(r.grund) : "")}
${wert("Ersatz", f ? `<span class="badge ${fallCls(f)}">${esc(fallText(f, tz))}</span>` : "", f && f.antwort_datum ? `Dexcom-Antwort ${esc(datumText(f.antwort_datum, tz))}${f.antwort === "kulanz" ? " (Kulanz)" : ""}` : "")}
${wert("Notiz", r.notiz ? esc(r.notiz) : "")}
<div class="aktionen">
${f && ["offen", "zugesagt", "bestellt", "unterwegs"].includes(f.status) ? knopf("rek-ersatz", "Ersatz erhalten", "haupt", d, "mdi:package-variant-closed-check") : ""}
${f && f.status === "erhalten" && r.ersatz_erhalten_am ? knopf("rek-ersatz-offen", "Ersatz doch nicht da", "", d) : ""}
${r.erledigt ? knopf("rek-offen", "Wieder öffnen", "", d) : knopf("rek-erledigt", "Abschließen", "", d, "mdi:check")}
${knopf("rek-aendern", "Ändern", "", d, "mdi:pencil-outline")}
${knopf("rek-entfernen", "Entfernen", "rot", d)}
</div>`;
  } else {
    rek = `<div class="abschnitt">Reklamation</div>
<div class="info klein">${icon("mdi:information-outline")}<span>${s.status === "vorzeitig" ? `Hat nur ${tageText(s.gehalten_h)} gehalten. ` : ""}Bei Dexcom reklamieren (Webportal dexcom.com/DETechSupport oder ${TEL_TECHNIK.replace(/^0800(\d{3})(\d{4})$/, "0800 $1 $2")}), dann hier markieren. Die Fallnummer aus der Bestätigungsmail wird automatisch zugeordnet, das Ersatzpaket per DHL-Mail erkannt.</span></div>
<div class="aktionen">${knopf("reklamieren", "Reklamiert …", s.frage_offen ? "" : "haupt", d, "mdi:message-alert-outline")}</div>`;
  }
  const verlauf = (s.verlauf || []).slice().reverse().map((v) => `<div class="mz"><span class="mn">${esc(v.was)}</span><span>${esc(tagZeit(v.z, tz, m.heute))}</span></div>`).join("");
  return `${dKopf(`${s.modell || "Sensor"} vom ${datumText(s.gesetzt, tz)}`, d)}
<div class="inhalt">
${wert("Status", `<span class="badge ${st.cls}">${esc(st.text)}</span>`, lauf)}
${wert("Gesetzt", esc(tagZeit(s.gesetzt, tz, m.heute)), s.start && s.start !== s.gesetzt ? `Sitzung ab ${esc(tagZeit(s.start, tz, m.heute))}` : "")}
${wert(s.status === "laeuft" ? "Endet" : "Ende (Soll)", esc(tagZeit(s.ende, tz, m.heute)), s.nachlauf_bis ? `Nachlaufzeit bis ${esc(tagZeit(s.nachlauf_bis, tz, m.heute))}` : "")}
${wert("Entfernt", s.entfernt_eff && s.status !== "laeuft" ? esc(tagZeit(s.entfernt_eff, tz, m.heute)) + (s.entfernt_manuell ? "" : " <small>(nächster Sensor)</small>") : "")}
${frueher}
${vorz}
<div class="abschnitt">Etikett</div>
${wert("LOT", s.lot ? `<b>${esc(s.lot)}</b>` : `<span class="klein">fehlt</span>`)}
${wert("REF / PN", esc(s.ref || ""))}
${wert("Verwendbar bis", s.verwendbar_bis ? esc(datumText(s.verwendbar_bis, tz)) + (s.verfall_ueberschritten ? ` <span class="badge rot">überschritten</span>` : "") : "")}
${wert("Hergestellt", s.hergestellt ? esc(datumText(s.hergestellt, tz)) : "")}
${wert("GTIN", esc(s.gtin || ""))}
${wert("Sensor-Code", esc(s.code || ""))}
${s.modell === "G6" && s.transmitter_info ? wert("Transmitter", `<button class="link" data-a="tx-oeffnen" data-v="${esc(s.transmitter_info.id)}">${esc(s.transmitter_info.sn || "ohne Nummer")}</button>`, s.sn && s.sn !== s.transmitter_info.sn && !s.sn_uebernommen ? `am Sensor eingetragen: ${esc(s.sn)}` : "")
    : wert(s.modell === "G6" ? "Transmitter-SN" : "Seriennummer", esc(s.sn || ""), s.sn_uebernommen ? "übernommen" : "")}
${wert("Quelle", esc(quelle))}
${wert("Notiz", s.notiz ? esc(s.notiz) : "")}
${fotoBereich(s, d, m)}
${rek}
${verlauf ? `<details class="verlauf"><summary>Verlauf</summary>${verlauf}</details>` : ""}
${fehlerZeile(d)}
</div>
${dFuss(knopf("loeschen", "Löschen", "rot", d), knopf("bearbeiten", "Bearbeiten", "", d, "mdi:pencil-outline") + knopf("zu", "Schließen", "haupt", d))}`;
}

function fotoLoeschTag(s, m) {
  const tage = Number((m.daten && m.daten.einstellungen && m.daten.einstellungen.foto_tage) || 7);
  const t = new Date(new Date(s.foto.zeit).getTime() + tage * 86400000);
  return datumText(t.toISOString(), m.tz, false);
}

function fotoBereich(s, d, m) {
  if (s.foto && s.foto.id) {
    return `<div class="aktionen">${d.fotoBild ? "" : knopf("foto-ansehen", d.fotoLaedt ? "Lade Foto …" : "Foto ansehen", "", d, "mdi:image-outline")}${knopf("foto-loeschen", "Foto löschen", "rot", d)}</div>
${d.fotoBild ? `<div class="pebs-zb"><img class="foto" src="${esc(d.fotoBild)}" alt="Etikett-Foto"${pebsAnsehen({ titel: "Etikett-Foto" })}></div>${pebsAnsehenDa() ? `<div class="aktionen"><button type="button" class="btn"${pebsAnsehen({ bild: d.fotoBild, titel: "Etikett-Foto", drucken: true })}>${icon("mdi:printer-outline")}Foto drucken</button></div>` : ""}` : ""}
<div class="klein">Foto wird am ${esc(fotoLoeschTag(s, m))} automatisch gelöscht.</div>`;
  }
  return ""; // ab 1.24.0: keine Knöpfe „Etikett-Foto aufnehmen“ und „Aus Galerie“ mehr
}

function fotoKopf(d) {
  const f = d.foto;
  if (!f) return `<div class="aktionen">${knopf("foto-nochmal", "Etikett fotografieren", "haupt", d, "mdi:camera")}${knopf("foto-galerie", "Aus Galerie", "", d, "mdi:image-outline")}</div><div class="klein">Liest LOT, REF/PN, Verfall und GTIN aus dem kleinen quadratischen Code auf dem Etikett – nah ran und scharf. Ein schon gemachtes Foto über „Aus Galerie“ wählen.</div>`;
  const ic = f.status === "ok" ? "mdi:check-circle-outline" : f.status === "lesen" ? "mdi:loading" : "mdi:alert-outline";
  return `<div class="fotozeile"><img class="vorschau" src="${esc(f.url)}" alt="Foto"${pebsAnsehen({ titel: "Foto" })}><div class="fotoinfo"><div class="fotostatus ${esc(f.status)}">${icon(ic)}<span>${esc(f.text)}</span></div>${f.fehler ? `<div class="fehler">${esc(f.fehler)}</div>` : ""}${d.txVorschlag ? knopf("tx-aus-foto", "Als Transmitter eintragen", "haupt", d, "mdi:radio-tower") : ""}${knopf("foto-nochmal", "Neues Foto", "", d, "mdi:camera-retake-outline")}${knopf("foto-galerie", "Aus Galerie", "", d, "mdi:image-outline")}</div></div>`;
}

function txFotoKopf(d) {
  const f = d.foto;
  if (!f) return `<div class="aktionen">${knopf("tx-foto-nochmal", "Verpackung fotografieren", "haupt", d, "mdi:camera")}${knopf("tx-foto-galerie", "Aus Galerie", "", d, "mdi:image-outline")}</div><div class="klein">Liest Seriennummer, LOT und Verfall aus den quadratischen Codes auf der Transmitter-Packung – am besten beide Codes scharf im Bild. Ein schon gemachtes Foto über „Aus Galerie“ wählen.</div>`;
  const ic = f.status === "ok" ? "mdi:check-circle-outline" : f.status === "lesen" ? "mdi:loading" : "mdi:alert-outline";
  return `<div class="fotozeile"><img class="vorschau" src="${esc(f.url)}" alt="Foto"${pebsAnsehen({ titel: "Foto" })}><div class="fotoinfo"><div class="fotostatus ${esc(f.status)}">${icon(ic)}<span>${esc(f.text)}</span></div>${knopf("tx-foto-nochmal", "Neues Foto", "", d, "mdi:camera-retake-outline")}${knopf("tx-foto-galerie", "Aus Galerie", "", d, "mdi:image-outline")}</div></div>`;
}

function sensorForm(d, m) {
  const f = d.f;
  const neu = !d.id;
  const modelle = (m.daten && m.daten.modelle) || ["G6", "G7", "G7 15 Tage", "ONE+"];
  return `${dKopf(neu ? "Sensor eintragen" : "Sensor bearbeiten", d)}
<div class="inhalt">
${fotoKopf(d)}
${feld("Modell", chips("modell", modelle, f.modell))}
${feld("Gesetzt am", eingabe("gesetzt", f.gesetzt, { type: "datetime-local", cls: "mittel2" }))}
${feld("LOT", eingabe("lot", f.lot, { ph: "z. B. 1234567" }))}
${feld("REF / PN", eingabe("ref", f.ref, { ph: "z. B. 1234-56" }))}
${feld("Verwendbar bis", eingabe("verwendbar_bis", f.verwendbar_bis, { type: "date", cls: "mittel2" }))}
${feld("Hergestellt", eingabe("hergestellt", f.hergestellt, { type: "date", cls: "mittel2" }))}
${feld("Sensor-Code", eingabe("code", f.code, { mode: "numeric", cls: "mittel", ph: "4-stellig" }))}
${feld(f.modell === "G6" ? "Transmitter-SN" : "Seriennummer", eingabe("sn", f.sn, { ph: f.modell === "G6" ? "8XXXXX" : "" }))}
${feld("GTIN", eingabe("gtin", f.gtin, { mode: "numeric" }))}
${neu ? "" : feld("Entfernt am", eingabe("entfernt", f.entfernt, { type: "datetime-local", cls: "mittel2" }), "nur bei Ausfall – sonst gilt der nächste Sensor")}
${feld("Notiz", textfeld("notiz", f.notiz))}
${schalter("aus_bestand", f.aus_bestand, "Aus dem eigenen Bestand genommen", "Aus: zählt nicht gegen den Bestand (z. B. Probe-Sensor)")}
${fehlerZeile(d)}
</div>
${dFuss(knopf("zurueck-ansicht", neu ? "Abbrechen" : "Zurück", "", d), knopf("sensor-speichern", "Speichern", "haupt", d, "mdi:content-save-outline"))}`;
}

// Grund wählen: Pulldown der Gründe, bei „+ Neuer Grund …“ zusätzlich ein Textfeld (kommt in die Liste)
function grundFelder(f, m) {
  return feld("Grund", grundAuswahl(f.grund, gruendeListe(m.daten)))
    + (f.grund === NEU_GRUND ? feld("", eingabe("grund_neu", f.grund_neu, { ph: "Neuer Grund, z. B. beim Sport abgerissen" }), "Wird in die Auswahlliste aufgenommen (Einstellungen → Vorzeitiges Ende)") : "");
}

function reklamationForm(d, m) {
  const f = d.f;
  const tx = d.art === "transmitter";
  const gruende = GRUENDE_TX;
  return `${dKopf(tx ? "Transmitter reklamieren" : "Reklamation", d)}
<div class="inhalt">
${feld("Reklamiert am", eingabe("am", f.am, { type: "date", cls: "mittel2" }))}
${feld("Ausgefallen am", eingabe("ausfall_am", f.ausfall_am, { type: "datetime-local", cls: "mittel2" }), tx ? "Wann der Transmitter nicht mehr ging (beendet ihn)" : "Wann der Sensor nicht mehr ging (setzt auch „entfernt“)")}
${feld("Fallnummer", eingabe("fall", f.fall, { ph: "z. B. 1-01234567 (optional)" }), "Kommt per Mail und wird sonst automatisch zugeordnet")}
${tx ? `${feld("Grund", `<div class="chips">${gruende.map((g) => `<button class="${f.grund === g ? "an" : ""}" data-a="chip" data-f="grund" data-v="${esc(g)}">${esc(g)}</button>`).join("")}</div>`)}
${feld("", eingabe("grund", f.grund, { ph: "oder eigener Grund" }))}` : grundFelder(f, m)}
${feld("Notiz", textfeld("notiz", f.notiz))}
${fehlerZeile(d)}
</div>
${dFuss(knopf("zurueck-ansicht", "Zurück", "", d), knopf("rek-speichern", "Speichern", "haupt", d, "mdi:content-save-outline"))}`;
}

// Frage nach dem vorzeitigen Ende: Grund (Pulldown, erweiterbar), reklamiert ja/nein, ggf. richtiges Ende
function vorzeitigForm(d, m) {
  const s = sensorById(m.daten, d.id) || d.e;
  const f = d.f;
  const tz = m.tz;
  const r = s.reklamation && s.reklamation.am ? s.reklamation : null;
  const fi = s.fall_info;
  const ab = Number((m.daten && m.daten.einstellungen && m.daten.einstellungen.vorzeitig_ab_h) ?? 12);
  const kopf = s.frueher_h !== null && s.frueher_h !== undefined
    ? `${esc(s.modell || "Sensor")} vom ${esc(datumText(s.gesetzt, tz))}: <b>${esc(dauerText(s.frueher_h))} früher</b> beendet als geplant (${esc(tagZeit(s.ende, tz, m.heute))}) – gehalten: ${esc(gehaltenText(s.gehalten_h, s.soll_h))}.`
    : `${esc(s.modell || "Sensor")} vom ${esc(datumText(s.gesetzt, tz))} wurde vor dem geplanten Ende beendet.`;
  let rek;
  if (r) {
    rek = wert("Reklamiert", `ja, am ${esc(datumText(r.am, tz))}`, fi ? esc(fallText(fi, tz)) : "Reklamation im Sensor ändern oder entfernen");
  } else {
    rek = feld("Reklamiert?", chips("reklamiert", ["ja", "nein"], f.reklamiert, { ja: "Ja", nein: "Nein" }), "Bei Dexcom gemeldet (Webportal oder Telefon)?");
    if (f.reklamiert === "ja") {
      rek += feld("Reklamiert am", eingabe("am", f.am, { type: "date", cls: "mittel2" }))
        + feld("Fallnummer", eingabe("fall", f.fall, { ph: "z. B. 1-01234567 (optional)" }), "Kommt per Mail und wird sonst automatisch zugeordnet – danach wird auf das Ersatzpaket geachtet");
    } else if (f.reklamiert === "nein") {
      rek += `<div class="info klein">${icon("mdi:information-outline")}<span>Dexcom ersetzt Sensoren, die vor dem Ende ausfallen: dexcom.com/DETechSupport oder <a href="tel:${TEL_TECHNIK}">${TEL_TECHNIK.replace(/^0800(\d{3})(\d{4})$/, "0800 $1 $2")}</a>. Später doch reklamiert? Im Sensor unter „Reklamiert …“ eintragen.</span></div>`;
    }
  }
  return `${dKopf("Sensor vorzeitig beendet", d)}
<div class="inhalt">
${d.hinweis ? `<div class="info klein">${icon("mdi:check-circle-outline")}<span>${esc(d.hinweis)}</span></div>` : ""}
<div class="frage">${icon("mdi:timer-alert-outline")}<span>${kopf}</span></div>
${grundFelder(f, m)}
${rek}
${feld("Beendet am", eingabe("beendet", f.beendet, { type: "datetime-local", cls: "mittel2" }), s.entfernt_manuell ? "von Hand eingetragen" : "laut nächstem Sensor – ändern, wenn er früher ausgefallen ist")}
<p class="leise">Gefragt wird, wenn ein Sensor mehr als ${esc(String(ab).replace(".", ","))}${NB}h vor dem geplanten Ende beendet wurde (Einstellungen → Vorzeitiges Ende).</p>
${fehlerZeile(d)}
</div>
${dFuss(knopf(d.direkt ? "zu" : "zurueck-ansicht", d.direkt ? "Später" : "Zurück", "", d), knopf("vorzeitig-speichern", "Speichern", "haupt", d, "mdi:content-save-outline"))}`;
}

function loeschFrage(d, text, zurueck, ja) {
  return `${dKopf("Löschen?", d)}
<div class="inhalt"><p>${esc(text)}</p>${fehlerZeile(d)}</div>
${dFuss(knopf(zurueck, "Abbrechen", "", d), knopf(ja, "Löschen", "rot-voll", d, "mdi:delete-outline"))}`;
}

function txZeile(x, m, an) {
  const st = transmitterStatus(x);
  const f = x.fall_info;
  const chips = [`<span class="badge ${st.cls}">${esc(st.text)}</span>`];
  if (x.reklamation && x.reklamation.am) chips.push(`<span class="badge ${fallCls(f)}">reklamiert${f ? " · " + esc(fallText(f, m.tz)) : ""}</span>`);
  else if (x.status === "vorzeitig") chips.push(`<span class="badge warn">reklamieren?</span>`);
  return `<div class="mz tx${an ? " an" : ""}" data-a="tx-zeigen" data-v="${esc(x.id)}" role="button" tabindex="0"><span class="mn">${esc(x.sn || "ohne Nummer")} · ab ${esc(datumText(x.start, m.tz))}</span><span class="chipzeile">${chips.join("")}</span></div>`;
}

function transmitterAnsicht(d, m) {
  const daten = m.daten || {};
  const tx = daten.transmitter || {};
  const tz = m.tz;
  const x = (d.id && transmitterById(daten, d.id)) || (d.id ? d.e : null);
  const tb = tx.bestand;
  const e = daten.einstellungen || {};
  let oben;
  if (x) {
    const st = transmitterStatus(x);
    const r = x.reklamation;
    const f = x.fall_info;
    const aktuell = tx.aktuell && x.id === tx.aktuell.id;
    const quelle = { hand: "von Hand", automatisch: "automatisch erkannt (CGM-Integration)" }[x.quelle] || x.quelle;
    let lauf = "";
    if (x.status === "laeuft") lauf = `noch ${restText(new Date(x.ende).getTime() - m.jetzt)}`;
    else if (x.gehalten_tage !== null && x.gehalten_tage !== undefined) lauf = `${ganz(x.gehalten_tage)} von ${ganz(x.soll_tage)} Tagen`;
    let rek;
    if (r && r.am) {
      rek = `<div class="abschnitt">Reklamation</div>
${wert("Reklamiert", esc(datumText(r.am, tz)))}
${wert("Fall", r.fall ? esc(r.fall) : f && f.quelle === "mail" ? esc(f.id) + " <small>(automatisch zugeordnet)</small>" : "")}
${wert("Ausgefallen", r.ausfall_am ? esc(tagZeit(r.ausfall_am, tz, m.heute)) : "")}
${wert("Grund", r.grund ? esc(r.grund) : "")}
${wert("Ersatz", f ? `<span class="badge ${fallCls(f)}">${esc(fallText(f, tz))}</span>` : "", f && f.antwort_datum ? `Dexcom-Antwort ${esc(datumText(f.antwort_datum, tz))}` : "")}
${wert("Notiz", r.notiz ? esc(r.notiz) : "")}
<div class="aktionen">
${f && ["offen", "zugesagt", "bestellt", "unterwegs"].includes(f.status) ? knopf("rek-ersatz", "Ersatz erhalten", "haupt", d, "mdi:package-variant-closed-check") : ""}
${f && f.status === "erhalten" && r.ersatz_erhalten_am ? knopf("rek-ersatz-offen", "Ersatz doch nicht da", "", d) : ""}
${r.erledigt ? knopf("rek-offen", "Wieder öffnen", "", d) : knopf("rek-erledigt", "Abschließen", "", d, "mdi:check")}
${knopf("rek-aendern", "Ändern", "", d, "mdi:pencil-outline")}
${knopf("rek-entfernen", "Entfernen", "rot", d)}
</div>`;
    } else {
      rek = `<div class="abschnitt">Reklamation</div>
<div class="info klein">${icon("mdi:information-outline")}<span>${x.status === "vorzeitig" ? `Hat nur ${ganz(x.gehalten_tage)} Tage gehalten. ` : ""}Geht der Transmitter vorzeitig kaputt: bei Dexcom reklamieren (dexcom.com/DETechSupport oder ${TEL_TECHNIK.replace(/^0800(\d{3})(\d{4})$/, "0800 $1 $2")}), dann hier markieren. Die Fallnummer wird automatisch zugeordnet, das Ersatzpaket per DHL erkannt und als Transmitter gezählt.</span></div>
<div class="aktionen">${knopf("reklamieren", "Reklamiert …", "", d, "mdi:message-alert-outline")}</div>`;
    }
    const verlauf = (x.verlauf || []).slice().reverse().map((v) => `<div class="mz"><span class="mn">${esc(v.was)}</span><span>${esc(tagZeit(v.z, tz, m.heute))}</span></div>`).join("");
    oben = `${wert("Status", `<span class="badge ${st.cls}">${esc(st.text)}</span>`, lauf)}
${wert("Seriennummer", x.sn ? `<b>${esc(x.sn)}</b>` : `<span class="klein">nicht eingetragen</span>`)}
${wert("In Betrieb seit", esc(tagZeit(x.start, tz, m.heute)), x.quelle === "automatisch" ? "Ende laut CGM-Integration minus Laufzeit" : "")}
${wert(x.status === "laeuft" ? "Läuft bis" : "Ende (Soll)", esc(tagZeit(x.ende, tz, m.heute)))}
${x.status === "laeuft" ? wert("Neuer Sensor bis", esc(tagZeit(x.start_bis, tz, m.heute)), "danach startet mit ihm keine Sensorsitzung mehr (weniger als eine Sensorlaufzeit übrig)") : ""}
${aktuell && tx.wechsel_am ? wert("Wechseln", `<b>${esc(tagZeit(tx.wechsel_am, tz, m.heute))}</b>`, "voraussichtlich beim Sensorwechsel") : ""}
${wert("Nicht mehr benutzt", x.entfernt_eff && x.status !== "laeuft" ? esc(tagZeit(x.entfernt_eff, tz, m.heute)) + (x.entfernt_manuell ? "" : " <small>(nächster Transmitter)</small>") : "")}
${wert("Sensoren", x.sensoren_n ? String(x.sensoren_n) : "")}
${wert("LOT", esc(x.lot || ""))}
${wert("Verwendbar bis", x.verwendbar_bis ? esc(datumText(x.verwendbar_bis, tz)) : "")}
${!x.lot || !x.sn ? `<div class="h3 warnt" data-a="tx-foto" role="button" tabindex="0">${icon("mdi:camera-outline")} ${x.sn ? "LOT und Verfall fehlen" : "Seriennummer fehlt"} – Verpackung fotografieren</div>` : ""}
${wert("Quelle", esc(quelle))}
${wert("Notiz", x.notiz ? esc(x.notiz) : "")}
${rek}
${verlauf ? `<details class="verlauf"><summary>Verlauf</summary>${verlauf}</details>` : ""}`;
  } else {
    oben = `<div class="info klein">${icon("mdi:information-outline")}<span>Noch kein Transmitter eingetragen. Der G6-Transmitter hält bis zu ${ganz(e.transmitter_tage || 90)} Tage ab der ersten Kopplung; mit weniger als einer Sensorlaufzeit Rest startet kein neuer Sensor mehr. Den laufenden unter „Neuer Transmitter“ eintragen${tx.relevant ? "" : " (nur bei Dexcom G6)"}.</span></div>`;
  }
  const vorrat = `<div class="abschnitt">Vorrat</div>
${tb ? wert("Im Vorrat", `<b>${tb.anzahl}</b> unbenutzt`, `gezählt ${esc(tagZeit(tb.seit, tz, m.heute))}: ${tb.inventur} · seitdem +${tb.geliefert} geliefert, −${tb.verbraucht} in Betrieb genommen`)
    : `<div class="info klein">${icon("mdi:counter")}<span>Vorrat noch nicht gezählt. Einmal zählen, danach rechnet die Karte selbst: jede G6-Quartalslieferung bringt ${ganz(e.transmitter_je_lieferung ?? 1)} mit, jeder neue Transmitter geht ab.</span></div>`}
${tb && tb.aelteste ? wert("Ältester", `aus der Lieferung vom ${esc(datumText(tb.aelteste.versendet, tz))}`, `in Betrieb nehmen bis ${esc(datumText(tb.aelteste.aktivieren_bis, tz))} (Dexcom: innerhalb von 5 Monaten nach Versand)`) : ""}
${d.zaehlen ? `${feld("Unbenutzt", eingabe("anzahl", d.f.anzahl, { type: "number", mode: "numeric", cls: "schmal", min: 0, max: 50 }), "Transmitter, die noch verpackt im Vorrat liegen")}<div class="aktionen">${knopf("tx-zaehlen-speichern", "Übernehmen", "haupt", d, "mdi:check")}${knopf("tx-zaehlen-ab", "Abbrechen", "", d)}</div>`
    : `<div class="aktionen">${knopf("tx-zaehlen", tb ? "Neu zählen …" : "Vorrat zählen …", tb ? "" : "haupt", d, "mdi:counter")}</div>`}`;
  const zeilen = (tx.liste || []).map((y) => txZeile(y, m, x && y.id === x.id)).join("");
  return `${dKopf(x ? txName(x) : "Transmitter", d)}
<div class="inhalt">
${oben}
${vorrat}
<div class="abschnitt">Alle Transmitter</div>
${zeilen || `<div class="klein">Noch keine eingetragen.</div>`}
<div class="aktionen">${knopf("tx-foto-neu", "Neuer Transmitter", "", d, "mdi:camera")}${knopf("tx-foto-neu-galerie", "Aus Galerie", "", d, "mdi:image-outline")}${knopf("tx-neu", "von Hand", "", d, "mdi:plus")}</div>
${fehlerZeile(d)}
</div>
${dFuss(x ? knopf("tx-loeschen", "Löschen", "rot", d) : "", (x ? knopf("tx-bearbeiten", "Bearbeiten", "", d, "mdi:pencil-outline") : "") + knopf("zu", "Schließen", "haupt", d))}`;
}

function transmitterForm(d, m) {
  const f = d.f;
  const neu = !!d.neu || !d.id;
  return `${dKopf(neu ? "Neuer Transmitter" : "Transmitter bearbeiten", d)}
<div class="inhalt">
${txFotoKopf(d)}
${neu && !d.foto ? `<div class="info klein">${icon("mdi:information-outline")}<span>Die Seriennummer steht auf dem Transmitter und seiner Verpackung. Liefert die CGM-Integration das Transmitter-Ende (z. B. YourLoops), wird ein neuer Transmitter auch von selbst eingetragen.</span></div>` : ""}
${feld("Seriennummer", eingabe("sn", f.sn, { ph: "z. B. 8XXXXX" }))}
${feld("In Betrieb seit", eingabe("gestartet", f.gestartet, { type: "datetime-local", cls: "mittel2" }), "erste Kopplung (mit dem ersten Sensor)")}
${feld("LOT", eingabe("lot", f.lot))}
${feld("Verwendbar bis", eingabe("verwendbar_bis", f.verwendbar_bis, { type: "date", cls: "mittel2" }))}
${neu ? "" : feld("Nicht mehr benutzt seit", eingabe("entfernt", f.entfernt, { type: "datetime-local", cls: "mittel2" }), "nur bei Ausfall – sonst gilt der nächste Transmitter")}
${feld("Notiz", textfeld("notiz", f.notiz))}
${schalter("aus_bestand", f.aus_bestand, "Aus dem eigenen Vorrat genommen", "Aus: zählt nicht gegen den Vorrat (z. B. Leihgerät)")}
${fehlerZeile(d)}
</div>
${dFuss(knopf("zurueck-ansicht", neu ? "Abbrechen" : "Zurück", "", d), knopf("tx-speichern", "Speichern", "haupt", d, "mdi:content-save-outline"))}`;
}

function lieferungAnsicht(d, m) {
  const L = ((m.daten && m.daten.lieferungen) || []).find((x) => x.id === d.id) || d.e;
  const tz = m.tz;
  const dhl = (L.dhl || []).slice().reverse().map((x) => `<div class="mz"><span class="mn">${esc(LIEF_STATUS[x.status] || x.status)}${x.fenster ? ` ${esc(x.fenster)} Uhr` : ""}${x.erwartet && x.status !== "zugestellt" ? ` · erwartet ${esc(datumText(x.erwartet, tz, false))}` : ""}</span><span>${esc(tagZeit(x.datum, tz, m.heute))}</span></div>`).join("");
  const faelle = (L.faelle || []).map((id) => (String(id).startsWith("K-") ? "Reklamation aus der Karte" : `Fall ${id}`)).join(", ");
  const unklar = L.art === "unbekannt";
  // ab 1.30.1: im Berater stehen nur Sendungen der letzten 60 Tage – ältere ändern am Bestand nichts
  const frisch = Date.now() - Date.parse(L.zugestellt_am || L.versendet || "") < 61 * 86400000;
  const berater = m.imBerater && !L.aus && frisch;
  return `${dKopf(lieferungTitel(L, tz), d)}
<div class="inhalt">
${unklar ? `<div class="frage">${icon("mdi:help-circle-outline")}<span>DHL-Sendung von Dexcom ohne Versand- oder Reklamationsmail. ${berater ? "Was darin war, entscheidest du im Persönlichen Assistenten." : "Unter „Korrigieren“ Art und Anzahl eintragen, damit der Bestand stimmt."}</span></div>${berater ? `<div class="knoepfe">${knopf("berater", "Im Berater entscheiden", "haupt", d, "mdi:account-tie-voice-outline")}</div>` : ""}` : ""}
${wert("Status", `<span class="badge ${L.status === "zugestellt" ? "ok" : "gut"}">${esc(LIEF_STATUS[L.status] || L.status)}</span>`, L.zugestellt_angenommen ? "angenommen („kommt heute“ ohne spätere Zustellmeldung)" : "")}
${wert("Art", esc(ART_NAME[L.art] || L.art), L.herkunft === "kundendienst" ? "Versand laut Antwort des Kundenservice (ohne Versandbestätigung)" : L.herkunft === "abgeleitet" ? "ohne Versandmail – als fällige Lieferung erkannt; sonst unter „Korrigieren“ ändern" : "")}
${wert("Inhalt", (L.modell ? `${L.anzahl}× ${esc(L.modell)}` : `${L.anzahl} ${L.anzahl === 1 ? "Sensor" : "Sensoren"} (Modell unbekannt)`) + (L.transmitter ? ` + ${L.transmitter} Transmitter` : ""), L.art === "quartal" && !(L.korrigiert || []).includes("anzahl") ? "Anzahl nach Einstellung – in der Mail steht keine" : "")}
${wert("Zeitraum", L.zeitraum_von ? `${esc(datumText(L.zeitraum_von, tz))} – ${esc(datumText(L.zeitraum_bis, tz))}` : "", L.teil ? (L.letzte ? "vorerst letzte Teillieferung" : "Teillieferung") : "")}
${wert("Bestellt", L.bestellt ? esc(tagZeit(L.bestellt, tz, m.heute)) : "")}
${wert("Bestellnummer", L.bestellnr && L.art !== "shop" ? esc(L.bestellnr) : "")}
${wert("Versendet", L.versendet ? esc(tagZeit(L.versendet, tz, m.heute)) : "")}
${wert("Zugestellt", L.zugestellt_am ? esc(tagZeit(L.zugestellt_am, tz, m.heute)) : "")}
${wert("Sendung", L.sendungsnr ? `<a href="${esc(dhlLink(L.sendungsnr))}" target="_blank" rel="noreferrer">${esc(L.sendungsnr)}</a>` : "")}
${wert("Zu", faelle ? esc(faelle) : "")}
${wert("Folgerezept", L.folgerezept ? "bis " + esc(datumText(L.folgerezept, tz)) : "")}
${wert("Notiz", L.notiz ? esc(L.notiz) : "")}
${dhl ? `<div class="abschnitt">DHL</div>${dhl}` : ""}
<div class="aktionen">
${L.status !== "zugestellt" ? knopf("lief-zugestellt", "Ist angekommen", "haupt", d, "mdi:package-variant-closed-check") : knopf("lief-nicht", "Nicht angekommen", "", d)}
${L.manuell ? "" : L.aus ? knopf("lief-ein", "Wieder zählen", "", d) : knopf("lief-aus", "Ausblenden", "", d, "mdi:eye-off-outline")}
${!L.manuell && (L.korrigiert || []).length ? knopf("lief-reset", "Korrektur zurücksetzen", "", d) : ""}
</div>
${fehlerZeile(d)}
</div>
${dFuss(L.manuell ? knopf("lief-loeschen", "Löschen", "rot", d) : "", knopf("lief-form", "Korrigieren", "", d, "mdi:pencil-outline") + knopf("zu", "Schließen", "haupt", d))}`;
}

function lieferungForm(d, m) {
  const f = d.f;
  const neu = !d.id;
  const modelle = (m.daten && m.daten.modelle) || ["G6", "G7"];
  const arten = ["quartal", "ersatz", "shop", "sonstige"].concat(neu ? [] : ["unbekannt"]);
  return `${dKopf(neu ? "Lieferung eintragen" : "Lieferung korrigieren", d)}
<div class="inhalt">
${d.hinweis ? `<div class="frage">${icon("mdi:information-outline")}<span>${esc(d.hinweis)}</span></div>` : ""}
${feld("Art", chips("art", arten, f.art, { quartal: "Quartal", ersatz: "Ersatz", shop: "Webshop", sonstige: "Sonstige", unbekannt: "unklar" }))}
${feld("Anzahl", eingabe("anzahl", f.anzahl, { type: "number", mode: "numeric", cls: "schmal", min: 0, max: 60 }), "Sensoren in diesem Paket")}
${f.modell === "G6" || f.art === "ersatz" || (f.transmitter && f.transmitter !== "0") ? feld("Transmitter", eingabe("transmitter", f.transmitter, { type: "number", mode: "numeric", cls: "schmal", min: 0, max: 10 }), "G6-Transmitter im Paket – leer = automatisch (1 je G6-Quartalslieferung, 1 als Ersatz für einen reklamierten)") : ""}
${feld("Modell", chips("modell", modelle, f.modell))}
${feld("Versendet am", eingabe("versendet", f.versendet, { type: "datetime-local", cls: "mittel2" }), neu ? "" : "leer = laut Mail")}
${feld("Zugestellt am", eingabe("zugestellt_am", f.zugestellt_am, { type: "datetime-local", cls: "mittel2" }), neu ? "" : "leer = laut DHL")}
${f.art === "quartal" ? feld("Versorgungszeitraum", `<div class="von-bis">${eingabe("zeitraum_von", f.zeitraum_von, { type: "date", cls: "mittel2" })}<span>bis</span>${eingabe("zeitraum_bis", f.zeitraum_bis, { type: "date", cls: "mittel2" })}</div>`, neu ? "" : "leer = laut Mail") : ""}
${feld("Sendungsnummer", eingabe("sendungsnr", f.sendungsnr, { mode: "numeric", ph: "DHL-Sendungsnummer" }), neu ? "" : "leer = laut Mail")}
${feld("Notiz", textfeld("notiz", f.notiz))}
${fehlerZeile(d)}
</div>
${dFuss(knopf(neu ? "zu" : "zurueck-ansicht", neu ? "Abbrechen" : "Zurück", "", d), knopf("lief-speichern", "Speichern", "haupt", d, "mdi:content-save-outline"))}`;
}

function fallAnsicht(d, m) {
  const f = ((m.daten && m.daten.faelle) || []).find((x) => x.id === d.id) || d.e;
  const tz = m.tz;
  const karte = f.quelle === "karte";
  const s = f.sensor ? sensorById(m.daten, f.sensor) : null;
  const L = f.lieferung ? ((m.daten && m.daten.lieferungen) || []).find((x) => x.id === f.lieferung) : null;
  const sensoren = (m.daten.sensoren || []).slice(0, 25);
  const txListe = (m.daten.transmitter || {}).liste || [];
  const tr = f.sensor ? transmitterById(m.daten, f.sensor) : null;
  const gewaehlt = d.f.sensor ?? f.sensor ?? "";
  const txOpt = txListe.length ? `<optgroup label="Transmitter">${txListe.map((x) => `<option value="${esc(x.id)}"${x.id === gewaehlt ? " selected" : ""}>${esc(`${txName(x)} vom ${datumText(x.start, tz)}`)}</option>`).join("")}</optgroup>` : "";
  const auswahl = `<select data-pebs-az data-f="sensor" class="voll"><option value="">– ${txListe.length ? "nichts zugeordnet" : "keinem Sensor"} –</option>${txListe.length ? `<optgroup label="Sensoren">` : ""}${sensoren.map((x) => `<option value="${esc(x.id)}"${x.id === (d.f.sensor ?? f.sensor ?? "") ? " selected" : ""}>${esc(`${x.modell || "?"} vom ${datumText(x.gesetzt, tz)}${x.lot ? " · LOT " + x.lot : ""}`)}</option>`).join("")}${txListe.length ? "</optgroup>" : ""}${txOpt}</select>`;
  const antwort = { ersatz: "Ersatz verschickt", kulanz: "Ersatz aus Kulanz", abgelehnt: "abgelehnt", info: "Antwort ohne Ersatz-Zusage" }[f.antwort] || "";
  return `${dKopf(karte ? "Reklamation" : `Fall ${f.id}`, d)}
<div class="inhalt">
${wert("Status", `<span class="badge ${fallCls(f)}">${esc(fallText(f, tz))}</span>`, f.historisch ? "vor Beginn der Bestandsführung – keine Erinnerung" : "")}
${wert("Eingereicht", esc(tagZeit(f.datum, tz, m.heute)), karte ? "aus der Karte (ohne Support-Mail)" : f.nummern && f.nummern.length > 1 ? `Fallnummern ${esc(f.nummern.join(", "))} – vermutlich doppelt abgeschickt` : "")}
${karte ? wert("Dexcom-Antwort", antwort ? esc(antwort) : `<span class="klein">keine Mail</span>`)
    : feld("Dexcom-Antwort", `<select data-f="antwort" class="voll">${[["mail", "wie aus den Mails"], ["keine", "keine Antwort"], ["ersatz", "Ersatz verschickt"], ["kulanz", "Ersatz aus Kulanz"], ["abgelehnt", "abgelehnt"], ["info", "Antwort ohne Ersatz-Zusage"]].map(([v, t]) => `<option value="${v}"${v === (d.f.antwort ?? (f.antwort_korrigiert ? f.antwort || "keine" : "mail")) ? " selected" : ""}>${esc(t)}</option>`).join("")}</select>`,
      f.antwort_korrigiert ? "von Hand geändert" : antwort ? `laut Mail: ${esc(antwort)}${f.antwort_datum ? ` · ${esc(datumText(f.antwort_datum, tz))}` : ""}` : "keine Antwort-Mail erkannt")}
${wert("Ersatzpaket", L ? `${esc(LIEF_STATUS[L.status] || L.status)}${L.zugestellt_am ? " " + esc(datumText(L.zugestellt_am, tz)) : ""}${L.bestellnr && L.status === "bestellt" ? ` · Bestellnr. ${esc(L.bestellnr)}` : ""}` : f.ersatz_erhalten_am ? "erhalten " + esc(datumText(f.ersatz_erhalten_am, tz)) + " (von Hand)" : `<span class="klein">nicht erkannt</span>`)}
${karte ? (tr ? wert("Transmitter", esc(`${tr.sn || "ohne Nummer"} vom ${datumText(tr.start, tz)}`)) : wert("Sensor", s ? esc(`${s.modell} vom ${datumText(s.gesetzt, tz)}`) : "")) : feld(txListe.length ? "Gehört zu" : "Sensor", auswahl)}
${karte ? "" : feld("Notiz", textfeld("notiz", d.f.notiz ?? f.notiz ?? ""))}
<div class="aktionen">
${["offen", "zugesagt", "bestellt", "unterwegs"].includes(f.status) ? knopf("fall-ersatz", "Ersatz erhalten", "haupt", d, "mdi:package-variant-closed-check") : ""}
${f.status === "erledigt" ? knopf("fall-offen", "Wieder öffnen", "", d) : knopf("fall-erledigt", "Abschließen", "", d, "mdi:check")}
${karte && s ? knopf("fall-sensor", "Zum Sensor", "", d, "mdi:needle") : ""}
${tr ? knopf("fall-tx", "Zum Transmitter", "", d, "mdi:access-point") : ""}
</div>
${fehlerZeile(d)}
</div>
${dFuss("", (karte ? "" : knopf("fall-speichern", "Speichern", "", d, "mdi:content-save-outline")) + knopf("zu", "Schließen", "haupt", d))}`;
}

function naechsteAnsicht(d, m) {
  const n = (m.daten && m.daten.naechste) || null;
  const tz = m.tz;
  const unterwegs = ((m.daten && m.daten.lieferungen) || []).filter((L) => (m.daten.unterwegs || []).includes(L.id));
  let inhalt;
  if (n) {
    inhalt = `${wert("Status", `<span class="badge ${n.status === "ueberfaellig" ? "rot" : ""}">${n.status === "ueberfaellig" ? `überfällig seit ${n.tage_ueber} ${n.tage_ueber === 1 ? "Tag" : "Tagen"}` : "angekündigt"}</span>`)}
${wert("Angekündigt", esc((n.angekuendigt || []).map((x) => datumText(x, tz, false)).join(", ")), "Mails „Information zu Ihrer Versorgung“")}
${wert(n.vorbereitung_ab ? "Vorbereitung ab" : "Versand geplant", esc(datumText(n.vorbereitung_ab || n.versand_geplant, tz)))}
${d.frist ? feld("Zustellung bis", eingabe("frist", d.f.frist, { type: "date", cls: "mittel2" }), "z. B. nach Auskunft von Dexcom")
    : wert("Zustellung bis", esc(datumText(n.frist, tz)), n.frist_manuell ? "von Hand geändert" : n.vorbereitung_ab ? "Dexcom: „bis zu zwei Wochen“ ab Vorbereitung" : "geplanter Versand + einige Tage")}
${n.status === "ueberfaellig" ? `<div class="frage">${icon("mdi:phone-outline")}<span>Noch keine Versandbestätigung. Dexcom-Kundenservice: <a href="tel:${TEL_KUNDE}">0800 724 6447</a> (Mo–Fr 8–17 Uhr) oder de.info@dexcom.com.</span></div>` : ""}`;
  } else if (unterwegs.length) {
    const L = unterwegs[0];
    inhalt = `${wert("Status", esc(LIEF_STATUS[L.status] || L.status))}${wert("Erwartet", L.erwartet ? esc(datumText(L.erwartet, tz)) : "")}${wert("Sendung", L.sendungsnr ? `<a href="${esc(dhlLink(L.sendungsnr))}" target="_blank" rel="noreferrer">${esc(L.sendungsnr)}</a>` : "")}`;
  } else {
    inhalt = `<p>Gerade ist keine Lieferung angekündigt oder unterwegs. Sobald Dexcom die nächste ankündigt („Information zu Ihrer Versorgung“), steht sie hier.</p>`;
  }
  if (n && d.frist) {
    inhalt += `<div class="aktionen">${knopf("naechste-frist-speichern", "Frist speichern", "haupt", d, "mdi:content-save-outline")}${n.frist_manuell ? knopf("naechste-frist-reset", "Wie aus der Mail", "", d) : ""}${knopf("naechste-frist-ab", "Abbrechen", "", d)}</div>`;
  } else if (n) {
    inhalt += `<div class="aktionen">${knopf("naechste-da", "Ist angekommen", "haupt", d, "mdi:package-variant-closed-check")}${knopf("naechste-frist", "Frist ändern", "", d, "mdi:calendar-edit")}${knopf("naechste-erledigt", "Ausblenden", "", d, "mdi:eye-off-outline")}</div>`;
  } else if (m.daten && m.daten.naechste_ausgeblendet) {
    inhalt += `<div class="aktionen">${knopf("naechste-offen", "Ausgeblendete Ankündigung zeigen", "", d, "mdi:eye-outline")}</div>`;
  }
  return `${dKopf("Nächste Lieferung", d)}
<div class="inhalt">${inhalt}${fehlerZeile(d)}</div>
${dFuss(knopf("gmail-dlg", "Im Postfach nachsehen", "", d, "mdi:email-search-outline").replace("<button ", '<button data-pebs-ak data-pebs-ak-text="Wird geprüft …|Geprüft|Nicht geprüft" '), knopf("zu", "Schließen", "haupt", d))}`;
}

function rezeptAnsicht(d, m) {
  const rz = m.daten && m.daten.folgerezept;
  const tz = m.tz;
  const terminFeld = feld("Im Original bis", eingabe("bis", d.f.bis ?? (rz ? rz.bis : ""), { type: "date", cls: "mittel2" }), "Termin aus dem Rezept bzw. der Dexcom-Mail");
  if (!rz) return `${dKopf("Folgerezept", d)}<div class="inhalt"><p>Aus den Dexcom-Mails ist noch kein Termin bekannt – du kannst ihn hier eintragen.</p>${terminFeld}${fehlerZeile(d)}</div>${dFuss(knopf("zu", "Schließen", "", d), knopf("rezept-termin", "Termin speichern", "haupt", d, "mdi:content-save-outline"))}`;
  return `${dKopf("Folgerezept", d)}
<div class="inhalt">
${d.termin ? terminFeld : wert("Im Original bis", `<b>${esc(datumText(rz.bis, tz))}</b>`, rz.manuell ? "von Hand eingetragen" : `aus der Dexcom-Mail vom ${esc(datumText(rz.aus_mail, tz))}`)}
${d.termin ? `<div class="aktionen">${knopf("rezept-termin", "Termin speichern", "haupt", d, "mdi:content-save-outline")}${rz.manuell ? knopf("rezept-termin-reset", "Wie aus den Mails", "", d) : ""}${knopf("rezept-termin-ab", "Abbrechen", "", d)}</div>` : ""}
${wert("Status", rz.verschickt ? `verschickt am ${esc(datumText(rz.verschickt_am, tz))} ✓` : "noch nicht verschickt")}
${!rz.verschickt && !d.termin ? feld("Verschickt am", eingabe("verschickt_am", d.f.verschickt_am ?? heuteIn(tz), { type: "date", cls: "mittel2" })) : ""}
${!d.termin ? `<div class="aktionen">${knopf("rezept-termin-form", "Termin ändern", "", d, "mdi:calendar-edit")}</div>` : ""}
<div class="info klein">${icon("mdi:information-outline")}<span>Dexcom braucht das Rezept im Original per Post (Dexcom Deutschland GmbH, Rotterdamer Platz 10, 55120 Mainz – Anschrift laut Dexcom, Stand November 2026). Zu früh eingereichte Rezepte verlieren ihre Gültigkeit.</span></div>
${fehlerZeile(d)}
</div>
${dFuss(rz.verschickt ? knopf("rezept-offen", "Doch nicht verschickt", "", d) : "", rz.verschickt ? knopf("zu", "Schließen", "haupt", d) : knopf("zu", "Schließen", "", d) + knopf("rezept-verschickt", "Rezept verschickt", "haupt", d, "mdi:email-fast-outline"))}`;
}

function einstellungenHtml(d, m) {
  const f = d.f;
  const daten = m.daten;
  const tz = m.tz;
  const modelle = daten.modelle || ["G6", "G7", "G7 15 Tage", "ONE+"];
  const b = daten.bestand;
  const inv = daten.inventur;
  const meld = (daten.meldungen || []).slice(0, 6).map((x) => `<div class="mz"><span class="mn">${esc(x.titel)}</span><span>${esc(x.text)}</span><span>${esc(tagZeit(x.z, tz, m.heute))}</span></div>`).join("");
  const tx = daten.transmitter || {};
  const pk = (daten.papierkorb || []).map((x) => `<div class="mz"><span class="mn">${esc(x.art === "transmitter" ? `${txName(x)} vom ${datumText(x.gesetzt, tz)}` : `${x.modell || "?"} vom ${datumText(x.gesetzt, tz)}${x.lot ? " · LOT " + x.lot : ""}`)}</span><span><button class="link" data-a="wiederherstellen" data-v="${esc(x.id)}">wiederherstellen</button></span></div>`).join("");
  const g = daten.gmail || {};
  return `${dKopf("Einstellungen", d)}
<div class="inhalt">
<div class="abschnitt">Bestand</div>
<div class="info klein">${icon("mdi:clipboard-list-outline")}<span>${b ? `Jetzt ${b.gesamt} ${b.gesamt === 1 ? "Sensor" : "Sensoren"} (${Object.entries(b.je_modell || {}).map(([k, v]) => `${v}× ${k}`).join(", ")}).` : "Noch keine Inventur."} ${inv ? `Zählung: ${esc(tagZeit(inv.zeit, tz, m.heute))} – seitdem zählen Lieferungen (+) und gesetzte Sensoren (−).` : ""}${tx.relevant ? ` Transmitter im Vorrat: ${tx.bestand ? tx.bestand.anzahl : "noch nicht gezählt"}.` : ""}</span></div>
${d.inventur ? `<div class="inv">${modelle.map((mo) => `<label>${esc(mo)}${eingabe("inv_" + mo, f["inv_" + mo], { type: "number", mode: "numeric", cls: "schmal", min: 0, max: 100 })}</label>`).join("")}${tx.relevant ? `<label>Transmitter${eingabe("inv_tx", f.inv_tx, { type: "number", mode: "numeric", cls: "schmal", min: 0, max: 50, ph: "–" })}</label>` : ""}</div>
<div class="aktionen">${knopf("inventur-speichern", "Bestand übernehmen", "haupt", d, "mdi:check")}${knopf("inventur-ab", "Abbrechen", "", d)}</div>` : `<div class="aktionen">${knopf("inventur", "Bestand jetzt zählen …", "", d, "mdi:counter")}</div>`}
<div class="abschnitt">Lieferungen</div>
${feld("Modell neuer Lieferungen", chips("modell_lieferung", modelle, f.modell_lieferung), "Die Dexcom-Mails nennen kein Modell")}
${feld("Sensoren je Quartal", eingabe("quartal_anzahl", f.quartal_anzahl, { type: "number", mode: "numeric", cls: "schmal", min: 0, max: 60 }))}
${feld("Transmitter je Quartal", eingabe("transmitter_je_lieferung", f.transmitter_je_lieferung, { type: "number", mode: "numeric", cls: "schmal", min: 0, max: 5 }), "nur bei G6-Lieferungen (G7 hat ihn im Sensor)")}
<div class="abschnitt">Transmitter (G6)</div>
${feld("Laufzeit", eingabe("transmitter_tage", f.transmitter_tage, { type: "number", mode: "numeric", cls: "schmal", min: 30, max: 200 }), "Tage ab der ersten Kopplung (Dexcom: bis zu 90)")}
${feld("Erinnerung", eingabe("transmitter_vorlauf_tage", f.transmitter_vorlauf_tage, { type: "number", mode: "numeric", cls: "schmal", min: 0, max: 60 }), "Tage vor dem Sensorwechsel, an dem ein neuer Transmitter fällig ist")}
<div class="abschnitt">Vorzeitiges Ende</div>
${feld("Nachfragen ab", eingabe("vorzeitig_ab_h", f.vorzeitig_ab_h, { type: "number", mode: "decimal", cls: "schmal", min: 0, max: 96, step: "1" }), "Stunden vor dem geplanten Ende – wer früher wechselt, wird nach dem Grund gefragt und ob reklamiert wurde; ein Wechsel kurz vorher gilt als normal")}
<div class="zeile oben"><label>Gründe</label><div class="gliste">${(f.gruende || []).map((g, i) => `<span class="gchip">${esc(g)}<button class="x" data-a="grund-weg" data-v="${i}" title="Entfernen" aria-label="${esc(g)} entfernen"${d.busy ? " disabled" : ""}>×</button></span>`).join("") || `<span class="leise">keine – beim Beantworten „+ Neuer Grund …“ wählen</span>`}</div></div>
${feld("", eingabe("grund_neu", f.grund_neu, { ph: "Neuer Grund" }) + knopf("grund-dazu", "Hinzufügen", "", d, "mdi:plus"), "Schon gespeicherte Sensoren behalten ihren Grund, auch wenn er hier entfernt wird")}
<div class="abschnitt">Laufzeit je Modell</div>
<table class="lz"><tr><th></th><th>Tage</th><th>Nachlauf (h)</th></tr>${modelle.map((mo) => `<tr><td>${esc(mo)}</td><td>${eingabe("lz_" + mo + "_tage", f["lz_" + mo + "_tage"], { type: "number", mode: "decimal", cls: "schmal", min: 1, max: 30, step: "0.5" })}</td><td>${eingabe("lz_" + mo + "_nach", f["lz_" + mo + "_nach"], { type: "number", mode: "numeric", cls: "schmal", min: 0, max: 48 })}</td></tr>`).join("")}</table>
<div class="abschnitt">Benachrichtigungen</div>
${MELDEN.map(([k, n, t]) => schalter("m_" + k, f["m_" + k], n, t)).join("")}
${feld("Sensorwechsel", eingabe("wechsel_vorlauf_h", f.wechsel_vorlauf_h, { type: "number", mode: "decimal", cls: "schmal", min: 0, max: 48, step: "0.5" }), "Stunden vor Ablauf (nachts vorgezogen auf 21:30)")}
${feld("Ersatz fehlt nach", eingabe("ersatz_tage", f.ersatz_tage, { type: "number", mode: "numeric", cls: "schmal", min: 1, max: 60 }), "Tagen ohne Ersatzpaket")}
${feld("Rezept-Erinnerung", eingabe("rezept_vorlauf_tage", f.rezept_vorlauf_tage, { type: "number", mode: "numeric", cls: "schmal", min: 1, max: 120 }), "Tage vor dem Termin (zusätzlich 7 Tage vorher)")}
${feld("Bestand knapp ab", eingabe("knapp_tage", f.knapp_tage, { type: "number", mode: "numeric", cls: "schmal", min: 0, max: 60 }), "Tagen Restreichweite ohne Lieferung unterwegs")}
${feld("Fotos behalten", eingabe("foto_tage", f.foto_tage, { type: "number", mode: "numeric", cls: "schmal", min: 1, max: 60 }), "Tage, dann wird das Etikett-Foto gelöscht")}
${feld("Handy", eingabe("notify", f.notify, { ph: "mobile_app_…" }), `notify-Dienst · <button class="link" data-a="test-push">Test senden</button>`)}
${schalter("erkennung", f.erkennung, "Sensor- und Transmitterwechsel automatisch erkennen", "über die CGM-Entitäten (Auswahl unter peBs Medikamente › Konfigurieren › Dexcom)")}
<div class="abschnitt">Mails</div>
<div class="info klein">${icon("mdi:email-outline")}<span>${g.fehler ? esc(g.fehler) + " · " : ""}${g.mails || 0} Mails von Dexcom, Support und DHL seit ${esc(datumText(f.gmail_ab, tz))}${g.stand ? `, zuletzt ${g.quelle === "assistent" ? "neue bekommen" : "geprüft"} ${esc(tagZeit(g.stand, tz, m.heute))}` : ""}.${g.neueste ? ` Neueste Mail: ${esc(tagZeit(g.neueste.datum, tz, m.heute))} · ${esc(g.neueste.text)}.` : ""} ${g.quelle === "assistent" ? "Das Postfach sieht der peBs Assistent an (alle 10 Minuten, nur lesend) und gibt die Dexcom-Mails gleich hierher; „Jetzt prüfen“ lässt ihn sofort nachsehen." : "Nur lesen – nichts wird markiert oder verschoben."}</span></div>
<div class="aktionen">${knopf("gmail-dlg", "Jetzt prüfen", "", d, "mdi:email-search-outline").replace("<button ", '<button data-pebs-ak data-pebs-ak-text="Wird geprüft …|Geprüft|Nicht geprüft" ')}${knopf("gmail-neu", "Alle neu einlesen", "", d, "mdi:refresh").replace("<button ", '<button data-pebs-ak data-pebs-ak-text="Wird eingelesen …|Eingelesen|Nicht eingelesen" ')}</div>
${meld ? `<div class="abschnitt">Letzte Meldungen</div>${meld}` : ""}
${pk ? `<div class="abschnitt">Papierkorb</div>${pk}` : ""}
<div class="klein fusszeile">Karte ${DXK_VERSION} · Daten ${esc(daten.karte || "")}</div>
${fehlerZeile(d)}
</div>
${dFuss(knopf("zu", "Abbrechen", "", d), knopf("einst-speichern", "Speichern", "haupt", d, "mdi:content-save-outline"))}`;
}

export function dialogHtml(d, m) {
  if (d.art === "sensor") {
    if (d.schritt === "form") return sensorForm(d, m);
    if (d.schritt === "reklamation") return reklamationForm(d, m);
    if (d.schritt === "vorzeitig") return vorzeitigForm(d, m);
    if (d.schritt === "loeschen") return loeschFrage(d, "Diesen Sensor-Eintrag in den Papierkorb legen? Er zählt dann nicht mehr gegen den Bestand.", "zurueck-ansicht", "sensor-del");
    return sensorAnsicht(d, m);
  }
  if (d.art === "sensor-neu") return sensorForm(d, m);
  if (d.art === "transmitter") {
    if (d.schritt === "form") return transmitterForm(d, m);
    if (d.schritt === "reklamation") return reklamationForm(d, m);
    if (d.schritt === "loeschen") return loeschFrage(d, "Diesen Transmitter-Eintrag in den Papierkorb legen? Er zählt dann nicht mehr gegen den Vorrat.", "zurueck-ansicht", "tx-del");
    return transmitterAnsicht(d, m);
  }
  if (d.art === "lieferung") {
    if (d.schritt === "form") return lieferungForm(d, m);
    if (d.schritt === "loeschen") return loeschFrage(d, "Diese von Hand eingetragene Lieferung löschen?", "zurueck-ansicht", "lief-del");
    return lieferungAnsicht(d, m);
  }
  if (d.art === "lieferung-neu") return lieferungForm(d, m);
  if (d.art === "fall") return fallAnsicht(d, m);
  if (d.art === "naechste") return naechsteAnsicht(d, m);
  if (d.art === "rezept") return rezeptAnsicht(d, m);
  if (d.art === "einstellungen") return einstellungenHtml(d, m);
  return "";
}

// ---------- CSS ----------

const KARTEN_CSS = `
:host { display: block; }
ha-card { padding: 10px 12px 10px; }
.kopf { display: flex; align-items: center; gap: 2px; flex-wrap: wrap; min-height: 8px; }
.titel { font-size: 1.1em; font-weight: 500; margin: 2px 0 4px; }
.spacer { flex: 1; }
.pebs-stand { font-size: 12px; line-height: 1.35; color: var(--secondary-text-color); }
.icon { border: 0; background: none; color: var(--secondary-text-color); padding: 6px; border-radius: 50%; cursor: pointer; display: inline-flex; }
.icon[disabled] { opacity: .35; cursor: default; }
.lade { display: inline-flex; color: var(--secondary-text-color); padding: 6px; }
.lade ha-icon { animation: dreh 1s linear infinite; }
@keyframes dreh { to { transform: rotate(360deg); } }
.status { display: flex; align-items: center; gap: 6px; font-size: .88em; margin: 2px 2px 4px; line-height: 1.35; }
.status ha-icon { --mdc-icon-size: 18px; flex: none; }
.status.ok { color: var(--success-color, #43a047); }
.status.fehler { color: var(--error-color, #db4437); }
.hero { border-radius: 14px; padding: 12px 14px 10px; background: var(--secondary-background-color, rgba(127,127,127,.08)); cursor: pointer; margin: 2px 0 8px; }
.hero:focus-visible, .z:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 1px; }
.h1 { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.h1 ha-icon { color: var(--primary-color); }
.hm { font-size: 1.25em; font-weight: 600; }
.hs { font-size: .9em; color: var(--secondary-text-color); }
.hs.warn { color: #c77700; }
.hz { font-size: .95em; white-space: nowrap; }
.hz b { font-size: 1.15em; }
.bar { height: 8px; border-radius: 4px; background: rgba(127,127,127,.2); margin: 9px 0 6px; overflow: hidden; }
.bar span { display: block; height: 100%; border-radius: 4px; background: var(--primary-color); }
.bar.warn span { background: #f0a020; }
.bar.aus span { background: var(--error-color, #db4437); }
.h2 { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; font-size: .84em; color: var(--secondary-text-color); }
.h3 { font-size: .82em; color: var(--secondary-text-color); margin-top: 4px; display: flex; align-items: center; gap: 4px; }
.h3 ha-icon { --mdc-icon-size: 16px; }
.warnt { color: #c77700; }
.leerhero { display: flex; gap: 12px; align-items: center; }
.leerhero div { display: flex; flex-direction: column; }
.leerhero span { font-size: .85em; color: var(--secondary-text-color); }
ha-card.teil { padding: 4px 0 6px; background: none; border: 0; box-shadow: none; }
.teil-titel { display: flex; align-items: center; gap: 8px; margin: 0 2px 8px; font-size: 1.05em; color: var(--secondary-text-color); }
.teil-titel ha-icon { --mdc-icon-size: 20px; }
/* Ansicht „kacheln“: wie die bunten Kästen in „Diabetes-Daten“ – weißer Kasten mit Rand, Symbol in farbigem Feld */
ha-card.bunt .hero, ha-card.bunt .kachel { background: var(--ha-card-background, var(--card-background-color, #fff)); border: 1px solid var(--divider-color, rgba(127,127,127,.25)); border-radius: 16px; }
ha-card.bunt .hero { padding: 16px 18px 14px; margin: 0 0 12px; }
ha-card.bunt .kacheln { gap: 12px; margin: 0 0 4px; }
ha-card.bunt .kachel { padding: 14px 16px; gap: 3px; border-left-width: 1px; --kf: #7e57c2; }
ha-card.bunt .kachel:nth-child(1) { --kf: #00897b; } ha-card.bunt .kachel:nth-child(2) { --kf: #1e88e5; } ha-card.bunt .kachel:nth-child(3) { --kf: #f4511e; } ha-card.bunt .kachel:nth-child(4) { --kf: #8e24aa; } ha-card.bunt .kachel:nth-child(5) { --kf: #3949ab; }
ha-card.bunt .kachel.warn { --kf: #f0a020; border-color: #f0a020; } ha-card.bunt .kachel.rot { --kf: var(--error-color, #db4437); border-color: var(--error-color, #db4437); } ha-card.bunt .kachel.gut { border-color: var(--divider-color, rgba(127,127,127,.25)); }
ha-card.bunt .kl { font-size: 1em; font-weight: 500; color: var(--primary-text-color); gap: 10px; margin-bottom: 6px; }
ha-card.bunt .kl ha-icon { --mdc-icon-size: 22px; width: 40px; height: 40px; border-radius: 12px; display: inline-flex; align-items: center; justify-content: center; color: var(--kf); background: color-mix(in srgb, var(--kf) 16%, transparent); }
ha-card.bunt .kw b { font-size: 1.7em; }
ha-card.bunt .kw b.klein-b { font-size: 1.25em; }
.kacheln { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin: 0 0 8px; }
@media (min-width: 900px) { :host(.breit) .kacheln { grid-template-columns: repeat(4, 1fr); } }
.kachel { text-align: left; border: 0; border-radius: 12px; padding: 9px 11px; background: var(--secondary-background-color, rgba(127,127,127,.08)); color: var(--primary-text-color); font: inherit; cursor: pointer; display: flex; flex-direction: column; gap: 1px; min-width: 0; border-left: 4px solid transparent; }
.kachel.warn { border-left-color: #f0a020; }
.kachel.rot { border-left-color: var(--error-color, #db4437); }
.kachel.gut { border-left-color: var(--success-color, #43a047); }
.kacheln > .kachel.tx { grid-column: 1 / -1; }
@media (min-width: 900px) { :host(.breit) .kacheln.mit-tx { grid-template-columns: repeat(5, 1fr); } :host(.breit) .kacheln > .kachel.tx { grid-column: auto; } }
.kl { display: flex; align-items: center; gap: 6px; font-size: .84em; color: var(--secondary-text-color); margin-bottom: 2px; }
.kl ha-icon { --mdc-icon-size: 17px; }
.kw { display: flex; align-items: baseline; gap: 5px; white-space: nowrap; }
.kw b { font-size: 1.3em; font-weight: 600; }
.kw b.klein-b { font-size: 1.05em; }
.kw span { font-size: .78em; color: var(--secondary-text-color); }
.ks { font-size: .75em; color: var(--secondary-text-color); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hinweis { display: flex; align-items: center; gap: 8px; font-size: .85em; border-radius: 8px; padding: 7px 10px; margin: 4px 0; background: rgba(127,127,127,.09); color: var(--primary-text-color); line-height: 1.35; }
.hinweis ha-icon { --mdc-icon-size: 18px; flex: none; }
.hinweis.warn { background: rgba(250,178,25,.16); }
.hinweis.frage { background: rgba(250,178,25,.26); cursor: pointer; }
.hinweis.frage > span { flex: 1; }
.hinweis.frage:focus-visible, .badge[role=button]:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 1px; }
.badge[role=button] { cursor: pointer; }
.badge.grund { display: inline-block; max-width: 15em; overflow: hidden; text-overflow: ellipsis; }
.tabs { display: flex; border: 1px solid var(--divider-color); border-radius: 18px; overflow: hidden; margin: 8px 0 4px; }
.tabs button { flex: 1; border: 0; background: none; color: var(--primary-text-color); padding: 8px 2px; font: inherit; font-size: .9em; cursor: pointer; min-width: 0; }
.tabs button.an { background: var(--primary-color); color: var(--text-primary-color, #fff); }
.zahl { display: inline-block; min-width: 1.2em; padding: 0 4px; border-radius: 9px; background: #f0a020; color: #fff; font-size: .8em; font-weight: 600; }
.leiste { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 8px 0 4px; }
.knopf { display: inline-flex; align-items: center; gap: 2px; border: 0; border-radius: 18px; padding: 6px 14px 6px 9px; background: var(--primary-color); color: var(--text-primary-color, #fff); font: inherit; font-size: .92em; cursor: pointer; }
.knopf ha-icon { --mdc-icon-size: 18px; }
.knopf2 { display: inline-flex; align-items: center; gap: 2px; border: 1px solid var(--divider-color); border-radius: 18px; padding: 5px 12px 5px 8px; background: none; color: var(--primary-text-color); font: inherit; font-size: .9em; cursor: pointer; }
.knopf2 ha-icon { --mdc-icon-size: 18px; }
.h3.warnt { cursor: pointer; text-decoration: underline; }
.klein { font-size: .82em; color: var(--secondary-text-color); }
.erkl { margin: 6px 2px 4px; line-height: 1.4; }
.z { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 10px; background: var(--secondary-background-color, rgba(127,127,127,.08)); margin: 4px 0; cursor: pointer; }
.z.aus { opacity: .5; }
.z.naechste { border-left: 4px solid var(--divider-color); }
.z.naechste.rot { border-left-color: var(--error-color, #db4437); }
.zt { display: flex; flex-direction: column; min-width: 3.1em; font-variant-numeric: tabular-nums; line-height: 1.3; }
.zt b { font-weight: 600; }
.zt span { font-size: .8em; color: var(--secondary-text-color); }
.zt ha-icon { color: var(--secondary-text-color); }
.zm { flex: 1; min-width: 0; }
.z1 { display: flex; align-items: center; gap: 6px; min-width: 0; }
.weg { font-weight: 500; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.z2 { display: flex; align-items: center; gap: 6px; font-size: .82em; color: var(--secondary-text-color); margin-top: 3px; flex-wrap: wrap; line-height: 1.35; }
.zr { white-space: nowrap; text-align: right; color: var(--secondary-text-color); }
.zr b { color: var(--primary-text-color); font-weight: 600; }
.zr.fall-erhalten ha-icon { color: var(--success-color, #43a047); }
.zr.fall-offen ha-icon, .zr.fall-zugesagt ha-icon, .zr.fall-bestellt ha-icon { color: #f0a020; }
.badge { display: inline-flex; align-items: center; gap: 3px; font-size: .92em; padding: 1px 8px; border-radius: 9px; background: rgba(127,127,127,.18); color: var(--primary-text-color); white-space: nowrap; font-weight: 500; flex: none; }
.badge ha-icon { --mdc-icon-size: 13px; }
.badge.ok { background: rgba(67,160,71,.2); }
.badge.gut { background: rgba(42,120,214,.2); }
.badge.warn { background: rgba(250,178,25,.32); }
.badge.rot { background: rgba(219,68,55,.25); }
.tag-kopf { margin: 14px 2px 4px; font-weight: 500; font-size: .84em; color: var(--secondary-text-color); }
.summe { font-size: .78em; color: var(--secondary-text-color); margin: 10px 2px 0; line-height: 1.4; }
.leer { color: var(--secondary-text-color); padding: 18px 8px; text-align: center; line-height: 1.6; }
ha-icon { --mdc-icon-size: 20px; }
details.pebs-hilfe { border: 1px dashed var(--divider-color); border-radius: 10px; padding: 6px 10px; margin: 8px 0; }
details.pebs-hilfe > summary { cursor: pointer; list-style: none; display: flex; gap: 6px; align-items: center; color: var(--primary-color); font-size: .9em; font-weight: 500; }
details.pebs-hilfe > summary::-webkit-details-marker { display: none; }
details.pebs-hilfe > summary ha-icon { --mdc-icon-size: 18px; flex: none; }
details.pebs-hilfe .pebs-hilfe-pfeil { margin-left: auto; display: inline-flex; transition: transform .2s; }
details.pebs-hilfe[open] .pebs-hilfe-pfeil { transform: rotate(180deg); }
.pebs-hilfe-text { font-size: .88em; line-height: 1.45; padding-top: 6px; color: var(--primary-text-color); }
.pebs-hilfe-text ul { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 5px; }
.pebs-hilfe-text p { margin: 6px 0 0; }
.pebs-hilfe-text b { font-weight: 500; }
`;

const EINGEBETTET_CSS = `
.box.eingebettet { max-width: none; max-height: none; overflow: visible; border-radius: 0; box-shadow: none; background: transparent; width: auto; }
.eingebettet > .kopf { display: none; }
.eingebettet .inhalt { padding: 0; }
.eingebettet .abschnitt { margin: 8px -12px 8px; padding: 6px 12px; font-size: 13.5px; font-weight: 700; color: var(--primary-text-color); background: var(--pl-kopf, color-mix(in srgb, var(--primary-text-color) 28%, var(--ha-card-background, var(--card-background-color, #fff)))); }
.eingebettet .fuss { position: static; background: transparent; padding: 10px 0 4px; border-top: 0; }
.eingebettet .fusszeile { display: none; }
`;
const DIALOG_CSS = `
.hg { position: fixed; inset: 0; background: rgba(0,0,0,.5); z-index: 10000; display: flex; align-items: flex-end; justify-content: center; }
@media (min-width: 600px) { .hg { align-items: center; } }
.box { background: var(--card-background-color, var(--ha-card-background, #fff)); color: var(--primary-text-color, #212121); width: 100%; max-width: 560px; max-height: 92vh; overflow: auto; border-radius: 16px 16px 0 0; box-shadow: 0 8px 30px rgba(0,0,0,.35); font-family: var(--ha-font-family-body, Roboto, Noto, sans-serif); font-size: 15px; -webkit-overflow-scrolling: touch; }
@media (min-width: 600px) { .box { border-radius: 16px; } }
.kopf { position: sticky; top: 0; background: var(--card-background-color, var(--ha-card-background, #fff)); display: flex; align-items: center; padding: 14px 12px 6px 16px; gap: 8px; z-index: 2; }
.kopf h2 { margin: 0; font-size: 1.12em; font-weight: 500; flex: 1; }
.inhalt { padding: 0 16px 10px; }
.zeile { display: flex; align-items: center; gap: 8px; margin: 10px 0; flex-wrap: wrap; }
.zeile > label { min-width: 7.2em; color: var(--secondary-text-color); font-size: .9em; }
input, select, textarea { font: inherit; font-size: 16px; color: var(--primary-text-color); background: var(--input-fill-color, rgba(127,127,127,.1)); border: 1px solid var(--divider-color, rgba(127,127,127,.3)); border-radius: 8px; padding: 7px 9px; min-width: 0; box-sizing: border-box; }
textarea { resize: vertical; }
input[type=checkbox] { width: 20px; height: 20px; padding: 0; accent-color: var(--primary-color); flex: none; }
input::placeholder, textarea::placeholder { color: var(--secondary-text-color); opacity: .75; }
.voll { flex: 1; min-width: 10em; }
.schmal { width: 5.2em; }
.mittel { width: 8em; }
.mittel2 { width: 13.5em; max-width: 100%; }
.von-bis { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; flex: 1; }
.von-bis .mittel2 { width: 10.5em; }
.neben { color: var(--secondary-text-color); font-size: .8em; flex-basis: 100%; margin: -4px 0 0 calc(7.2em + 8px); line-height: 1.35; }
.schalter { display: flex; align-items: center; gap: 10px; margin: 12px 0; cursor: pointer; flex-wrap: wrap; }
.schalter small { color: var(--secondary-text-color); font-size: .8em; flex-basis: 100%; margin-left: 30px; margin-top: -6px; line-height: 1.35; }
.chips { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; flex: 1; }
.chips button { padding: 6px 12px; border-radius: 16px; border: 1px solid var(--divider-color, rgba(127,127,127,.3)); background: none; color: var(--primary-text-color); font: inherit; font-size: .92em; cursor: pointer; }
.chips button.an { background: var(--primary-color); color: var(--text-primary-color, #fff); border-color: var(--primary-color); }
.abschnitt { margin: 18px 0 2px; font-weight: 500; font-size: .9em; color: var(--primary-color); }
.wert { display: flex; gap: 10px; padding: 7px 0; border-bottom: 1px solid var(--divider-color, rgba(127,127,127,.18)); }
.wl { width: 8em; flex: none; color: var(--secondary-text-color); font-size: .9em; padding-top: 1px; }
.ww { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.ww small { display: block; color: var(--secondary-text-color); font-size: .82em; margin-top: 1px; }
.ww a { color: var(--primary-color); }
.badge { display: inline-flex; align-items: center; gap: 3px; font-size: .88em; padding: 1px 8px; border-radius: 9px; background: rgba(127,127,127,.18); white-space: nowrap; font-weight: 500; }
.badge.ok { background: rgba(67,160,71,.2); }
.badge.gut { background: rgba(42,120,214,.2); }
.badge.warn { background: rgba(250,178,25,.32); }
.badge.rot { background: rgba(219,68,55,.25); }
.info { display: flex; align-items: flex-start; gap: 8px; font-size: .9em; color: var(--primary-text-color); background: rgba(127,127,127,.09); border-radius: 8px; padding: 8px 10px; margin: 8px 0; line-height: 1.4; }
.info.klein { font-size: .84em; }
.info ha-icon { --mdc-icon-size: 18px; flex: none; color: var(--secondary-text-color); }
.frage { display: flex; gap: 8px; align-items: flex-start; background: rgba(250,178,25,.18); border-radius: 8px; padding: 10px; margin: 10px 0; font-size: .92em; line-height: 1.4; }
.frage ha-icon { --mdc-icon-size: 20px; color: #f0a020; flex: none; }
.frage a { color: var(--primary-color); font-weight: 500; }
.aktionen { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0 4px; }
.mz { display: flex; flex-direction: column; gap: 1px; padding: 6px 2px; border-top: 1px solid var(--divider-color); font-size: .86em; color: var(--secondary-text-color); }
.mz .mn { color: var(--primary-text-color); font-weight: 500; }
.mz.tx { flex-direction: row; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; cursor: pointer; border-radius: 6px; padding-left: 6px; padding-right: 6px; }
.mz.tx.an { background: rgba(127,127,127,.12); }
.mz.tx.an .mn { color: var(--primary-color); }
.chipzeile { display: inline-flex; gap: 4px; flex-wrap: wrap; }
.fotozeile { display: flex; gap: 12px; align-items: flex-start; margin: 10px 0 4px; }
.vorschau { width: 112px; height: 112px; object-fit: cover; border-radius: 10px; flex: none; background: rgba(127,127,127,.15); }
.fotoinfo { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; min-width: 0; }
.fotostatus { display: flex; gap: 6px; align-items: flex-start; font-size: .88em; line-height: 1.4; }
.fotostatus ha-icon { --mdc-icon-size: 18px; flex: none; }
.fotostatus.ok ha-icon { color: var(--success-color, #43a047); }
.fotostatus.warn ha-icon { color: #f0a020; }
.fotostatus.lesen ha-icon { animation: dreh 1s linear infinite; }
@keyframes dreh { to { transform: rotate(360deg); } }
.pebs-zb { overflow: auto; max-width: 100%; max-height: 75vh; touch-action: pan-x pan-y; -webkit-overflow-scrolling: touch; }
.foto { display: block; max-width: 100%; max-height: 60vh; border-radius: 10px; margin: 6px 0; }
details.verlauf { margin: 14px 0 4px; }
details.verlauf summary { cursor: pointer; color: var(--secondary-text-color); font-size: .9em; }
table.lz { border-collapse: collapse; margin: 4px 0; }
table.lz th { font-weight: 500; font-size: .82em; color: var(--secondary-text-color); text-align: left; padding: 2px 6px; }
table.lz td { padding: 3px 6px; }
.zeile.oben { align-items: flex-start; }
.zeile.oben > label { padding-top: 6px; }
.leise { font-size: .82em; color: var(--secondary-text-color); line-height: 1.4; margin: 12px 0 4px; }
.gliste { display: flex; gap: 5px; flex-wrap: wrap; align-items: center; flex: 1; min-width: 0; }
.gchip { display: inline-flex; align-items: center; gap: 2px; padding: 2px 2px 2px 10px; border-radius: 14px; border: 1px solid var(--divider-color, rgba(127,127,127,.3)); font-size: .9em; }
.gchip .x { border: 0; background: none; color: var(--secondary-text-color); padding: 0 7px; font: inherit; font-size: 1.25em; line-height: 1.2; cursor: pointer; border-radius: 50%; }
.gchip .x:hover { color: var(--error-color, #db4437); }
.gchip .x[disabled] { opacity: .4; cursor: default; }
.inv { display: flex; gap: 10px; flex-wrap: wrap; margin: 8px 0; }
.inv label { display: flex; flex-direction: column; gap: 3px; font-size: .85em; color: var(--secondary-text-color); }
.link { border: 0; background: none; color: var(--primary-color); font: inherit; padding: 0; cursor: pointer; text-decoration: underline; }
.fehler { color: var(--error-color, #db4437); font-size: .9em; margin: 10px 0; }
.fusszeile { margin-top: 14px; }
.fuss { position: sticky; bottom: 0; background: var(--card-background-color, var(--ha-card-background, #fff)); display: flex; gap: 8px; padding: 10px 16px 14px; border-top: 1px solid var(--divider-color, rgba(127,127,127,.3)); align-items: center; flex-wrap: wrap; }
.spacer { flex: 1; }
.btn { display: inline-flex; align-items: center; gap: 6px; border: 0; border-radius: 18px; padding: 8px 14px; font: inherit; font-size: .95em; cursor: pointer; background: rgba(127,127,127,.15); color: var(--primary-text-color); }
.btn ha-icon { --mdc-icon-size: 18px; }
.btn.haupt { background: var(--primary-color); color: var(--text-primary-color, #fff); }
.btn.rot { color: var(--error-color, #db4437); background: none; padding-left: 8px; padding-right: 8px; }
.btn.rot-voll { background: var(--error-color, #db4437); color: #fff; }
.btn[disabled], .icon[disabled] { opacity: .5; cursor: default; }
.icon { border: 0; background: none; color: var(--secondary-text-color); padding: 6px; border-radius: 50%; cursor: pointer; display: inline-flex; }
p { margin: 8px 0; line-height: 1.45; }
ha-icon { --mdc-icon-size: 20px; }
`;

// ---------- Element ----------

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

// ------------------------------------------------------------------ Mit zwei Fingern zoomen (gleich in allen peBs-Karten)
// Jede angezeigte Datei (Seiten eines PDFs, Bild, Foto) lässt sich mit zwei Fingern größer und kleiner ziehen – die Stelle
// zwischen den Fingern bleibt dabei stehen. Am Rechner dasselbe mit Strg + Mausrad bzw. der Zwei-Finger-Geste am Touchpad.
// Gezoomt wird nur die Datei in ihrem Rahmen (der Behälter mit eigenem Rollbalken), nie die ganze Seite.
// Einbinden: PebsZoom.anbinden(shadowRoot, { wahl, stand, ende, min, max }) – mehrfaches Anbinden schadet nicht.
//   wahl   CSS-Auswahl der Behälter (rollbar, enthalten <img> bzw. <canvas>), z. B. ".ent-dok-seiten"
//   stand  (behaelter) → jetziger Zoom der Karte (1 = so breit wie der Platz); fehlt er, merkt sich der Baustein den Zoom
//   ende   (behaelter, zoom) → nach der Geste: die Karte übernimmt den Zoom (Knöpfe, Prozent, PDF scharf neu zeichnen)
// Während der Geste setzt der Baustein nur die Breite der Bilder/Seiten (Höhe folgt) und hält die Stelle fest; der Behälter
// trägt solange die Klasse „pebs-zoomt“, mit Zoom über 1 die Klasse „pebs-gezoomt“ (z. B. für align-items: flex-start).
// Im CSS der Karte für die Behälter: touch-action: pan-x pan-y (sonst zoomt mancher Browser die ganze Seite).
// Einzelnes Foto ohne Zoom-Knöpfe: <div class="pebs-zb"><img …></div>, dazu { wahl: ".pebs-zb", min: 1 } ohne stand/ende und
// im CSS .pebs-zb { overflow: auto; max-height: …; touch-action: pan-x pan-y; } – bei 100 % sieht es aus wie vorher.
// PDF nach der Geste: PebsZoom.scharf(…) zeichnet die Seiten in der neuen Größe nach und tauscht sie erst aus, wenn sie
// fertig sind (kein weißes Aufblitzen, der Ausschnitt bleibt). PebsZoom.skala(…) begrenzt die Bildpunkte je Seite.
const PebsZoom = {
  MIN: 0.5,
  MAX: 5, // gleiche Grenzen wie in der Vorschau des peBs Assistenten (dort eigenes Verfahren: _fingerZoom)
  PIXEL: 16000000, // höchstens so viele Bildpunkte je gezeichneter Seite – mehr zeigt das Gerät als leere Fläche
  PIXEL_ALLE: 80000000, // und für alle gezeichneten Seiten zusammen (Arbeitsspeicher am Handy)
  /* Maßstab für pdf.js: Seite v1 (Maßstab 1) in css Pixel Breite, scharf für die Pixeldichte, aber nie zu groß */
  skala(v1, css, seiten = 1) {
    const dichte = Math.min(window.devicePixelRatio || 1, 3);
    const grenze = Math.min(PebsZoom.PIXEL, PebsZoom.PIXEL_ALLE / Math.max(1, seiten));
    return Math.min((css / v1.width) * dichte, Math.sqrt(grenze / Math.max(1, v1.width * v1.height)));
  },
  /* Gezeichnete Seiten (canvas 1 = Seite 1 …) in ihrer jetzigen Breite scharf neu zeichnen. gilt() = false bricht ab. */
  async scharf(pdf, behaelter, gilt, aufgaben = []) {
    const alte = [...behaelter.querySelectorAll("canvas")];
    for (let i = 0; i < alte.length; i++) {
      if (!gilt()) return;
      try {
        const seite = await pdf.getPage(i + 1);
        const alt = alte[i];
        const viewport = seite.getViewport({ scale: PebsZoom.skala(seite.getViewport({ scale: 1 }), alt.offsetWidth, alte.length) });
        const neu = document.createElement("canvas");
        neu.width = Math.floor(viewport.width);
        neu.height = Math.floor(viewport.height);
        neu.className = alt.className;
        neu.style.cssText = alt.style.cssText;
        const aufgabe = seite.render({ canvas: neu, viewport });
        aufgaben.push(aufgabe);
        await aufgabe.promise;
        if (!gilt()) return;
        neu.style.cssText = alt.style.cssText;
        alt.replaceWith(neu);
      } catch (_err) { return; } // abgebrochen: die bisherigen Seiten bleiben stehen
    }
  },
  anbinden(wurzel, wahlen = {}) {
    if (!wurzel || !wahlen.wahl) return;
    const liste = wurzel.__pebsZoom || (wurzel.__pebsZoom = []);
    if (liste.some((w) => w.wahl === wahlen.wahl)) return;
    liste.push(wahlen);
    if (liste.length > 1) return; // die Hörer gibt es schon
    let g = null; // laufende Geste
    const finde = (ziel) => {
      for (const w of liste) {
        const el = ziel?.closest?.(w.wahl);
        if (el) return { el, w };
      }
      return null;
    };
    const teile = (el) => [...el.querySelectorAll("img, canvas")].filter((t) => t.offsetWidth > 0);
    const beginnen = (el, w, x, y) => {
      const jetzt = Number(w.stand ? w.stand(el) : el.__pebsZ) || 1;
      const alle = teile(el);
      // die Stelle unter den Fingern: das Bild bzw. die Seite dort und der Punkt darin als Anteil
      const weg = (t) => { const q = t.getBoundingClientRect(); return Math.max(q.top - y, y - q.bottom, 0); };
      const bei = alle.length ? alle.reduce((m, t) => (weg(t) < weg(m) ? t : m)) : null;
      const q = bei?.getBoundingClientRect();
      return {
        el, w, z0: jetzt, z: jetzt, bei,
        rx: q ? (x - q.left) / q.width : 0, ry: q ? (y - q.top) / q.height : 0,
        teile: alle.map((t) => ({ t, basis: t.offsetWidth / jetzt })),
      };
    };
    const setzen = (z, x, y) => {
      z = Math.min(g.w.max || PebsZoom.MAX, Math.max(g.w.min || PebsZoom.MIN, z));
      g.z = z; g.x = x; g.y = y;
      const normal = !g.w.ende && z <= 1.01; // einzelnes Foto: bei 100 % wieder genau wie vorher
      for (const { t, basis } of g.teile) {
        t.style.maxWidth = t.style.maxHeight = normal ? "" : "none";
        t.style.width = normal ? "" : `${Math.round(basis * z)}px`;
        t.style.height = normal ? "" : "auto";
      }
      g.el.classList.add("pebs-zoomt");
      g.el.classList.toggle("pebs-gezoomt", z > 1.01);
      const q = g.bei?.getBoundingClientRect();
      if (!q) return;
      g.el.scrollLeft += q.left + g.rx * q.width - x;
      g.el.scrollTop += q.top + g.ry * q.height - y;
    };
    const beenden = () => {
      if (!g) return;
      if (g.x !== undefined && g.z !== 1 && Math.abs(g.z - 1) < 0.06) setzen(1, g.x, g.y); // knapp daneben: wieder volle Breite
      const fertig = g;
      g = null;
      fertig.el.classList.remove("pebs-zoomt");
      const z = Math.round(fertig.z * 100) / 100;
      fertig.el.__pebsZ = z;
      if (Math.abs(z - fertig.z0) < 0.005) return;
      try { fertig.w.ende?.(fertig.el, z); } catch (_err) { /* die Ansicht bleibt, wie sie ist */ }
    };
    const mitte = (a, b) => [(a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2];
    const abstand = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;

    wurzel.addEventListener("touchstart", (ev) => {
      if (ev.touches.length !== 2) { if (ev.touches.length > 2) beenden(); return; }
      const f = finde(ev.target);
      if (!f) return;
      const [a, b] = ev.touches;
      const [x, y] = mitte(a, b);
      g = beginnen(f.el, f.w, x, y);
      g.d0 = abstand(a, b);
      if (ev.cancelable) ev.preventDefault();
    }, { passive: false });
    wurzel.addEventListener("touchmove", (ev) => {
      if (!g || ev.touches.length !== 2) return;
      if (ev.cancelable) ev.preventDefault();
      const [a, b] = ev.touches;
      const [x, y] = mitte(a, b);
      setzen(g.z0 * (abstand(a, b) / g.d0), x, y);
    }, { passive: false });
    const los = (ev) => { if (g && ev.touches.length < 2) beenden(); };
    wurzel.addEventListener("touchend", los);
    wurzel.addEventListener("touchcancel", los);

    // Rechner: Strg + Mausrad, Zwei-Finger-Geste am Touchpad (kommt als Mausrad mit Strg an)
    let radZeit = 0;
    wurzel.addEventListener("wheel", (ev) => {
      if (!ev.ctrlKey) return;
      const f = finde(ev.target);
      if (!f) return;
      ev.preventDefault();
      if (!g || g.el !== f.el || g.rad !== true) {
        beenden();
        g = beginnen(f.el, f.w, ev.clientX, ev.clientY);
        g.rad = true;
      }
      const schritt = Math.max(-60, Math.min(60, ev.deltaY));
      setzen(g.z * Math.exp(-schritt / 300), ev.clientX, ev.clientY);
      clearTimeout(radZeit);
      radZeit = setTimeout(() => { if (g?.rad) beenden(); }, 260);
    }, { passive: false });
  },
};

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

// Knöpfe in der Maske, die etwas speichern – sie zeigen „Wird gespeichert …“, dann ✓ oder ✗
const DXK_SPEICHERN = new Set(["sensor-speichern", "rek-speichern", "vorzeitig-speichern", "lief-speichern", "fall-speichern",
  "tx-speichern", "tx-zaehlen-speichern", "naechste-frist-speichern", "rezept-termin", "inventur-speichern", "einst-speichern"]);

if (typeof HTMLElement !== "undefined" && typeof customElements !== "undefined" && !customElements.get("dexcom-karte")) {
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

  class DexcomKarte extends HTMLElement {
    static getConfigForm() {
      const F = PebsFelder;
      return F.form([
        F.wahl("ansicht", "Was die Karte zeigt", [["alles", "Alles"], ["kacheln", "Laufender Sensor und Kästen"], ["sensoren", "Nur Sensoren"], ["lieferungen", "Nur Lieferungen"], ["reklamationen", "Nur Reklamationen"]]),
        F.text("titel", "Überschrift"),
        F.wahl("tab", "Reiter beim ersten Öffnen (nur bei „Alles“)", TABS),
        F.text("ziel", "Seite, die ein Tipp auf einen Kasten öffnet", "Adresse in Home Assistant, leer = Tab „Medikamente“."),
        F.entitaet("sensor", "Sensor für den Bestand (meist leer lassen)", "sensor", "Leer = sensor.dexcom_bestand."),
      ]);
    }

    // Rückmeldung beim Speichern in der Maske; die Maske wird jedes Mal neu angelegt
    get _spDlg() {
      const wurzel = this._dlgHost && this._dlgHost.shadowRoot;
      if (!wurzel) return null;
      if (!this.__spDlg || this.__spDlg.wurzel !== wurzel) this.__spDlg = new PebsSpeichern(wurzel);
      return this.__spDlg;
    }

    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      PebsPosition.anbinden(this.shadowRoot);
      this._mk = new PebsMarkieren(this.shadowRoot);
      PebsLeeren.anbinden(this.shadowRoot); // ✕ zum Leeren in allen Eingabe- und Suchfeldern
      PebsAuswahl.anbinden(this.shadowRoot, 'select[data-f="grund"]'); // helles Feld mit Liste
      PebsAz.anbinden(this.shadowRoot); // Auswahllisten von A bis Z
      PebsAktualisieren.anbinden(this.shadowRoot); // animierte Aktualisieren-Knöpfe
      this._daten = null;
      this._ladeNr = 0;
      this._laedt = false;
      this._fehler = "";
      this._meldung = "";
      this._dlg = null;
      this._dlgHost = null;
      this._gmailLaeuft = false;
      this._hilfeOffen = new Set(); // offene Erklärungen (data-hilfe)
      // Der Klick merkt den neuen Zustand sofort (falls gleich neu gezeichnet wird), „toggle“ gleicht danach ab.
      this.shadowRoot.addEventListener("click", (e) => {
        const d = e.target && e.target.closest ? e.target.closest("summary")?.parentElement : null;
        if (d && d.dataset && d.dataset.hilfe) { if (d.open) this._hilfeOffen.delete(d.dataset.hilfe); else this._hilfeOffen.add(d.dataset.hilfe); }
      }, true);
      this.shadowRoot.addEventListener("toggle", (e) => {
        const d = e.target;
        if (d && d.dataset && d.dataset.hilfe) { if (d.open) this._hilfeOffen.add(d.dataset.hilfe); else this._hilfeOffen.delete(d.dataset.hilfe); }
      }, true);
      this.shadowRoot.addEventListener("click", (e) => this._klick(e));
      this.shadowRoot.addEventListener("keydown", (e) => {
        const t = e.target;
        if ((e.key === "Enter" || e.key === " ") && t && t.dataset && t.dataset.a && t.getAttribute("role") === "button") {
          e.preventDefault();
          this._klick(e);
        }
      });
    }

    static getStubConfig() {
      return {};
    }

    setConfig(config) {
      this._cfg = { ...STANDARD, ...PebsFelder.sauber(config) };
      const teil = ansichtVon(this._cfg);
      if (TABS.some(([k]) => k === teil)) this._tab = teil; // feste Teilansicht (ab 1.24.0)
      else if (this._tabFest) this._tab = "";
      this._tabFest = TABS.some(([k]) => k === teil);
      if (!this._tab) {
        let t = "";
        try { t = localStorage.getItem("dxk_tab") || ""; } catch (e) { /* egal */ }
        const gueltig = (x) => TABS.some(([k]) => k === x);
        this._tab = gueltig(t) ? t : gueltig(this._cfg.tab) ? this._cfg.tab : "sensoren";
      }
      if (this._hass) this._render();
    }

    set hass(hass) {
      this._hass = hass;
      if (!this._cfg) return;
      const st = this._sensor(hass);
      const ver = st && st.attributes ? st.attributes.version : undefined;
      if (!this._gestartet) {
        this._gestartet = true;
        this._ver = ver;
        this._render();
        this._laden();
        return;
      }
      if (ver !== undefined && ver !== this._ver) {
        this._ver = ver;
        clearTimeout(this._verTimer);
        this._verTimer = setTimeout(() => this._laden(), 800);
      }
    }

    getCardSize() {
      return 9;
    }

    getGridOptions() {
      return { columns: 12, min_columns: 6 };
    }

    connectedCallback() {
      this._sichtbar = () => {
        if (document.visibilityState === "visible" && this._hass && this._daten) this._laden();
      };
      document.addEventListener("visibilitychange", this._sichtbar);
      // Antippen einer Benachrichtigung, während HA schon offen ist: HA navigiert ohne neu zu laden
      if (!this._ort) {
        this._ort = () => setTimeout(() => this._linkPruefen(), 50);
        window.addEventListener("location-changed", this._ort);
      }
      clearInterval(this._uhr);
      this._uhr = setInterval(() => {
        if (this._daten && !this._dlg) this._render();
      }, 60000);
      if (this._hass && this._daten) this._laden();
    }

    disconnectedCallback() {
      clearTimeout(this._verTimer);
      clearTimeout(this._meldungTimer);
      clearInterval(this._uhr);
      if (this._sichtbar) document.removeEventListener("visibilitychange", this._sichtbar);
      if (this._ort) {
        window.removeEventListener("location-changed", this._ort);
        this._ort = null;
      }
      if (!this._eingebettet()) this._dialogZu(); // das eingebettete Formular behält seinen Entwurf (Bereich zugeklappt, neu gesetzt)
      if (this._fotoInput) {
        this._fotoInput.remove();
        this._fotoInput = null;
      }
    }

    // ---- Daten ----

    async _dienst(name, daten) {
      // peBs Medikamente (pebs_medikamente.dexcom_* gibt es nur, solange dessen Dexcom-Teil läuft), sonst die frühere
      // Integration (dexcom_bestand.* – ihre Dienste bleiben nach dem Entfernen bis zum Neustart angemeldet, deshalb erst
      // an zweiter Stelle), zuletzt die Pyscript-Fassung (pyscript.dexcom_*)
      const s = this._hass.services || {};
      const [domain, service] = s.pebs_medikamente && s.pebs_medikamente.dexcom_liste ? ["pebs_medikamente", name]
        : s.dexcom_bestand ? ["dexcom_bestand", name.replace(/^dexcom_/, "")] : ["pyscript", name];
      const res = await this._hass.callWS({ type: "call_service", domain, service, service_data: daten || {}, return_response: true });
      return (res && res.response) || {};
    }

    // Sensor der Integration notfalls auch unter einer anderen Entitäts-ID finden
    _sensor(hass) {
      const st = hass.states[this._cfg.sensor];
      if (st) return st;
      const id = Object.keys(hass.states).find((e) => {
        const a = e.startsWith("sensor.dexcom_bestand") && hass.states[e].attributes;
        return a && "version" in a && "je_modell" in a;
      });
      return id ? hass.states[id] : null;
    }

    async _laden() {
      if (!this._hass) return;
      const nr = ++this._ladeNr;
      this._laedt = true;
      this._render();
      try {
        const antwort = await this._dienst("dexcom_liste", {});
        if (nr !== this._ladeNr) return;
        if (!antwort || antwort.ok === false || !antwort.sensoren) throw new Error((antwort && antwort.fehler) || "keine Daten");
        this._daten = antwort;
        this._fehler = "";
        // für die Medikamente-Karte: Sie zeichnet die Lieferungen in ihrer Buchungsliste (ab 1.25.0)
        this.dispatchEvent(new CustomEvent("dexcom-daten", { bubbles: true, composed: true }));
      } catch (err) {
        if (nr !== this._ladeNr) return;
        this._fehler = "Dexcom-Daten nicht erreichbar: " + fehlerText(err);
      }
      this._laedt = false;
      this._render();
      this._einstAuffrischen();
      if (this._eingebettet()) return; // nur das Formular: keine Fenster, keine Frage aus der Benachrichtigung
      if (this._dlg && !this._dlg.busy && ["sensor", "lieferung", "fall", "naechste", "rezept", "transmitter"].includes(this._dlg.art) && this._dlg.schritt === "ansicht") this._dialogRender(false);
      this._linkPruefen();
    }

    _tz() {
      return (this._hass && this._hass.config && this._hass.config.time_zone) || undefined;
    }

    _modell() {
      return {
        cfg: this._cfg,
        alleLief: !!this._alleLief,
        daten: this._daten,
        tab: this._tab,
        imBerater: this._imBerater(), // ab 1.30.0
        tz: this._tz(),
        heute: heuteIn(this._tz()),
        jetzt: Date.now(),
        laedt: this._laedt,
        fehler: this._fehler,
        meldung: this._meldung,
        gmailLaeuft: this._gmailLaeuft,
        hilfeOffen: this._hilfeOffen,
        wg: (id, titel, text) => PebsWeitergeben.knoepfe(this, { id, titel, text, quelle: DXK_HERKUNFT, tags: ["Gesundheit"] }, { kompakt: true }),
      };
    }

    _render() {
      if (this._mk.halten(() => this._render())) return;
      if (!this._cfg || !this._hass) return;
      this.classList.toggle("breit", this.offsetWidth >= 700);
      this.shadowRoot.innerHTML = `<style>${KARTEN_CSS}</style>${karteHtml(this._modell())}`;
    }

    _melden(text) {
      this._meldung = text;
      clearTimeout(this._meldungTimer);
      this._meldungTimer = setTimeout(() => {
        this._meldung = "";
        this._render();
      }, 6000);
      this._render();
    }

    // ---- Klicks in der Karte ----

    _klick(e) {
      const el = e.composedPath().find((x) => x && x.dataset && x.dataset.a);
      if (!el || el.disabled) return;
      const a = el.dataset.a;
      const id = el.dataset.id;
      const d = this._daten;
      if (a === "lief-alle") { this._alleLief = true; this._render(); }
      else if (a === "tab") this._tabSetzen(el.dataset.v);
      else if (a === "tab-sensoren") this._tabSetzen("sensoren");
      else if (a === "tab-reklamationen") this._tabSetzen("reklamationen");
      else if (a === "einstellungen") { if (d) this._dialogEinstellungen(); }
      else if (a === "gmail") PebsAktualisieren.anbinden(this.shadowRoot).aktualisieren(el, () => this._gmail(false)); // animierter Knopf
      else if (a === "foto-neu") this._fotoAufnehmen("");
      else if (a === "foto-neu-galerie") this._fotoAufnehmen("", true);
      else if (a === "foto-sensor") this._fotoAufnehmen(id);
      else if (a === "sensor") {
        const s = sensorById(d, id);
        if (s) this._dialogSensor(s);
      } else if (a === "sensor-neu") this._dialogSensorNeu();
      else if (a === "lieferung") {
        const L = ((d && d.lieferungen) || []).find((x) => x.id === id);
        if (L) this._dialogOeffnen({ art: "lieferung", id: L.id, e: L, schritt: "ansicht", f: {} });
      } else if (a === "lieferung-neu") this._dialogLieferungNeu();
      else if (a === "fall") {
        const f = ((d && d.faelle) || []).find((x) => x.id === id);
        if (f) this._dialogOeffnen({ art: "fall", id: f.id, e: f, schritt: "ansicht", f: {} });
      } else if (a === "naechste") this._dialogOeffnen({ art: "naechste", schritt: "ansicht", f: {} });
      else if (a === "rezept") this._dialogOeffnen({ art: "rezept", schritt: "ansicht", f: {} });
      else if (a === "transmitter") this._dialogTransmitter("");
      else if (a === "vorzeitig-frage") this._dialogVorzeitig(id, {});
    }

    // ---- Vorzeitiges Ende ----

    _vorzeitigFelder(s) {
      const tz = this._tz();
      const vz = s.vorzeitig || {};
      const r = s.reklamation || {};
      return {
        grund: vz.grund || (r.am ? r.grund || "" : ""), grund_neu: "",
        reklamiert: r.am ? "ja" : vz.reklamiert === false ? "nein" : vz.reklamiert === true ? "ja" : "",
        am: heuteIn(tz), fall: "", beendet: s.entfernt_eff ? alsEingabe(s.entfernt_eff, tz) : "",
      };
    }

    // Frage öffnen – aus der Sensor-Ansicht (Zurück führt dorthin) oder direkt (Hinweis, Benachrichtigung, nach dem Eintragen)
    _dialogVorzeitig(sid, extra) {
      const s = sensorById(this._daten, sid);
      if (!s) return;
      const f = this._vorzeitigFelder(s);
      const d = this._dlg;
      if (d && d.art === "sensor" && d.id === s.id && d.schritt === "ansicht" && !(extra && extra.direkt)) {
        Object.assign(d, { schritt: "vorzeitig", fehler: "", f, beendetAlt: f.beendet, direkt: false, hinweis: "" });
        this._dialogRender(true);
        return;
      }
      this._dialogOeffnen({ art: "sensor", id: s.id, e: s, schritt: "vorzeitig", f, beendetAlt: f.beendet, direkt: true, hinweis: "", ...(extra || {}) });
    }

    // Nach dem Speichern eines Sensors: endete dieser oder der Sensor davor vorzeitig und ist der Grund offen?
    _offeneFrageNach(id) {
      const liste = (this._daten && this._daten.sensoren) || [];
      const i = liste.findIndex((x) => x.id === id);
      if (i < 0) return null;
      if (liste[i].frage_offen) return liste[i];
      const vor = liste[i + 1];
      return vor && vor.frage_offen ? vor : null;
    }

    // Link aus der Benachrichtigung (…?dexcom_frage=<Sensor-ID>): Frage öffnen und den Zusatz aus der Adresse nehmen
    _linkPruefen() {
      if (!this._daten || this._dlg || typeof window === "undefined") return;
      let sid = "";
      try {
        sid = new URLSearchParams(window.location.search).get("dexcom_frage") || "";
      } catch (e) {
        return;
      }
      if (!sid) return;
      try {
        const u = new URL(window.location.href);
        u.searchParams.delete("dexcom_frage");
        window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
      } catch (e) {
        // Adresse bleibt – egal
      }
      const s = sensorById(this._daten, sid);
      if (!s) return;
      if (s.status === "vorzeitig") this._dialogVorzeitig(s.id, {});
      else this._dialogSensor(s);
    }

    async _vorzeitigSpeichern() {
      const d = this._dlg;
      const f = d.f;
      const s = sensorById(this._daten, d.id) || d.e;
      const neuerGrund = f.grund === NEU_GRUND;
      const grund = String(neuerGrund ? f.grund_neu || "" : f.grund || "").trim().replace(/\s+/g, " ");
      if (!grund) return this._dlgFehler(neuerGrund ? "Bitte den neuen Grund eintragen." : "Bitte einen Grund auswählen – oder „+ Neuer Grund …“.");
      const reklamiert = !!(s.reklamation && s.reklamation.am);
      if (!reklamiert && !["ja", "nein"].includes(f.reklamiert)) return this._dlgFehler("Bitte angeben, ob der Sensor reklamiert wurde.");
      const daten = { sensor_id: d.id, grund };
      if (neuerGrund || (grund && f.grund_eigen === grund)) daten.merken = true;
      if (!reklamiert) {
        daten.reklamiert = f.reklamiert === "ja";
        if (daten.reklamiert) {
          if (f.am) daten.am = f.am;
          if (String(f.fall || "").trim()) daten.fall = String(f.fall).trim();
        }
      }
      if (f.beendet && f.beendet !== d.beendetAlt) daten.entfernt = eingabeZuText(f.beendet);
      const meldung = daten.reklamiert ? "Gespeichert – Reklamation angelegt, ich achte auf das Ersatzpaket." : "Grund gespeichert.";
      return this._ausfuehren("dexcom_vorzeitig", daten, meldung, !d.direkt);
    }

    _txFelder(x) {
      const tz = this._tz();
      return {
        sn: (x && x.sn) || "", gestartet: x ? alsEingabe(x.gestartet || x.start, tz) : jetztEingabe(tz), lot: (x && x.lot) || "",
        verwendbar_bis: (x && x.verwendbar_bis) || "", entfernt: x && x.entfernt ? alsEingabe(x.entfernt, tz) : "", notiz: (x && x.notiz) || "",
        aus_bestand: !x || x.aus_bestand !== false, anzahl: "",
      };
    }

    _dialogTransmitter(id) {
      const tx = (this._daten && this._daten.transmitter) || {};
      const x = (id && transmitterById(this._daten, id)) || tx.aktuell || (tx.liste || [])[0] || null;
      this._dialogOeffnen({ art: "transmitter", id: x ? x.id : "", e: x, schritt: "ansicht", f: this._txFelder(x), zaehlen: false, neu: false });
    }

    async _txSpeichern() {
      const d = this._dlg;
      const f = d.f;
      if (!f.gestartet) return this._dlgFehler("Bitte angeben, seit wann der Transmitter in Betrieb ist.");
      const neu = !!d.neu || !d.id;
      const daten = { aktion: "speichern", sn: f.sn.trim(), gestartet: eingabeZuText(f.gestartet), lot: f.lot.trim(), verwendbar_bis: f.verwendbar_bis || "", notiz: f.notiz, aus_bestand: !!f.aus_bestand };
      if (!neu) {
        daten.id = d.id;
        daten.entfernt = f.entfernt ? eingabeZuText(f.entfernt) : "";
      } else {
        for (const k of Object.keys(daten)) if (daten[k] === "") delete daten[k];
      }
      this._beschaeftigt(true);
      try {
        const r = await this._dienst("dexcom_transmitter", daten);
        if (!r || r.ok === false) throw new Error((r && r.fehler) || "fehlgeschlagen");
        await this._laden();
        if (this._dlg) {
          const x = transmitterById(this._daten, r.id);
          Object.assign(this._dlg, { id: r.id, e: x || this._dlg.e, neu: false, schritt: "ansicht", busy: false, fehler: "", zaehlen: false });
          this._dialogRender(true);
        }
        this._melden(r.aktion === "zusammengefuehrt" ? "Mit dem Transmitter gleicher Nummer zusammengeführt." : neu ? "Transmitter eingetragen." : "Gespeichert.");
      } catch (err) {
        this._dlgFehler(fehlerText(err));
      }
      return undefined;
    }

    /* Für die Medikamente-Karte (ab 1.25.0): Lieferungen als einfache Einträge für ihre Buchungsliste. */
    pebsLieferungen() {
      const d = this._daten;
      if (!d) return [];
      const tz = (this._hass && this._hass.config && this._hass.config.time_zone) || undefined;
      return (d.lieferungen || []).map((L) => {
        const st = LIEF_STATUS[L.status] || L.status;
        const menge = [];
        if (L.anzahl) menge.push(`+${L.anzahl} ${L.anzahl === 1 ? "Sensor" : "Sensoren"}`);
        if (L.transmitter) menge.push(`+${L.transmitter} Transmitter`);
        const teile2 = [];
        if (L.modell) teile2.push(L.modell);
        if (L.bestellnr && L.art !== "shop") teile2.push(`Bestellung ${L.bestellnr}`);
        if (L.status === "zugestellt") teile2.push(`zugestellt ${datumText(L.zugestellt_am, tz, false)}${L.zugestellt_angenommen ? " (angenommen)" : ""}`);
        else teile2.push(st + (L.erwartet ? `, erwartet ${datumText(L.erwartet, tz, false)}` : ""));
        return {
          id: L.id, zeit: lieferungDatum(L), titel: lieferungTitel(L, tz), text: teile2.join(" · "), menge: menge.join(", "),
          status: st, zugestellt: L.status === "zugestellt", aus: !!L.aus, zuordnen: L.art === "unbekannt",
        };
      });
    }

    /* Für die Medikamente-Karte (ab 1.27.0): Postfach-Stand, Abruf und Einstellungen stehen dort hinter dem Zahnrad. */
    pebsPostfach() {
      const d = this._daten;
      return { da: !!d, stand: (d && d.gmail && d.gmail.stand) || "", laeuft: !!this._gmailLaeuft };
    }

    // true = geholt (text = was gefunden wurde), sonst der Grund als Text
    async pebsPostfachAbrufen() {
      if (!this._daten) return "Die Daten sind noch nicht geladen.";
      this._fehler = "";
      const r = await this._gmail(false);
      if (r === true) return { ok: true, text: this._meldung || "" };
      return typeof r === "string" && r ? r : "Das Postfach wird gerade schon abgerufen.";
    }

    pebsEinstellungenOeffnen() {
      if (this._daten) this._dialogEinstellungen();
      return !!this._daten;
    }

    // offene Reklamationen (dieselbe Zählung wie im Kasten „Reklamationen“)
    pebsReklamationenOffen() {
      const d = this._daten;
      return d ? (d.faelle || []).filter((f) => !f.historisch && ["offen", "zugesagt", "bestellt", "unterwegs"].includes(f.status)).length : 0;
    }

    /* Für die Medikamente-Karte (ab 1.26.0): Sensoren als einfache Einträge für den CGM-Artikel im Bestand. */
    pebsSensoren() {
      const d = this._daten;
      if (!d) return [];
      const tz = (this._hass && this._hass.config && this._hass.config.time_zone) || undefined;
      return (d.sensoren || []).map((s) => {
        const st = sensorStatus(s);
        const f = s.fall_info;
        const vorzeitig = s.status === "vorzeitig";
        const marken = [];
        if (vorzeitig && s.frage_offen) marken.push({ text: "Grund?", cls: "warn" });
        else if (vorzeitig && s.ende_grund) marken.push({ text: s.ende_grund, cls: "" });
        if (s.reklamation && s.reklamation.am) marken.push({ text: `reklamiert ${datumText(s.reklamation.am, tz, false)}${f ? " · " + fallText(f, tz) : ""}`, cls: fallCls(f) });
        else if (vorzeitig && !s.frage_offen) marken.push({ text: "nicht reklamiert", cls: "" });
        if (s.verfall_ueberschritten) marken.push({ text: "Verfall überschritten", cls: "rot" });
        if (s.foto && s.foto.id) marken.push({ text: "Foto", cls: "" });
        const titel = [s.modell || "?", s.lot ? `LOT ${s.lot}` : s.quelle === "automatisch" ? "automatisch erkannt" : s.quelle === "verlauf" ? "aus dem Verlauf" : ""].filter(Boolean).join(" · ");
        return { id: s.id, zeit: s.gesetzt, titel, status: st.text, cls: st.cls, marken, laeuft: s.status === "laeuft" };
      });
    }

    pebsSensorOeffnen(id) {
      const s = ((this._daten && this._daten.sensoren) || []).find((x) => x.id === id);
      if (s) this._dialogSensor(s);
      return !!s;
    }

    // ab 1.41.0: Transmitter aus dem Verlauf der Medikamente-Karte öffnen
    pebsTransmitterOeffnen(id) {
      const x = this._daten && transmitterById(this._daten, id);
      if (x) this._dialogTransmitter(id);
      return !!x;
    }

    pebsSensorNeu() {
      if (this._daten) this._dialogSensorNeu();
    }

    pebsLieferungOeffnen(id) {
      const L = ((this._daten && this._daten.lieferungen) || []).find((x) => x.id === id);
      if (L) this._dialogOeffnen({ art: "lieferung", id: L.id, e: L, schritt: "ansicht", f: {} });
      return !!L;
    }

    pebsLieferungNeu() {
      if (this._daten) this._dialogLieferungNeu();
    }

    _tabSetzen(v) {
      const ansicht = ansichtVon(this._cfg);
      if (ansicht === "kacheln") {
        // die Kästen stehen allein (z. B. in „Diabetes-Daten“): Antippen springt in die Medikamente-Karte
        const reiter = { sensoren: "bestand", reklamationen: "reklamationen", lieferungen: "verlauf" }[v] || "bestand";
        if (this._cfg.ziel) {
          history.pushState(null, "", `${this._cfg.ziel}?pebs_med=${reiter}`);
          window.dispatchEvent(new CustomEvent("location-changed"));
        }
        return;
      }
      if (ansicht !== "alles") return; // feste Teilansicht
      this._tab = v;
      try { localStorage.setItem("dxk_tab", v); } catch (err) { /* egal */ }
      this._render();
    }

    // ---- Dialoge öffnen ----

    _dialogOeffnen(d) {
      this._dlg = { busy: false, fehler: "", ...d };
      this._dialogZeigen();
    }

    _sensorFelder(s) {
      const tz = this._tz();
      return {
        modell: s.modell || "G7", gesetzt: alsEingabe(s.gesetzt, tz), lot: s.lot || "", ref: s.ref || "",
        verwendbar_bis: s.verwendbar_bis || "", hergestellt: s.hergestellt || "", code: s.code || "", sn: s.sn_uebernommen ? "" : s.sn || "",
        gtin: s.gtin || "", entfernt: s.entfernt ? alsEingabe(s.entfernt, tz) : "", notiz: s.notiz || "", aus_bestand: s.aus_bestand !== false,
      };
    }

    _dialogSensor(s) {
      this._dialogOeffnen({ art: "sensor", id: s.id, e: s, schritt: "ansicht", f: this._sensorFelder(s) });
    }

    _dialogSensorNeu() {
      const d = this._daten || {};
      const e = d.einstellungen || {};
      const b = d.bestand;
      let modell = (d.aktuell && d.aktuell.modell) || e.modell_lieferung || "G7";
      if (b && b.je_modell && !(b.je_modell[modell] > 0)) {
        const pos = Object.entries(b.je_modell).filter(([, n]) => n > 0).sort((x, y) => y[1] - x[1]);
        if (pos.length) modell = pos[0][0];
      }
      this._dialogOeffnen({
        art: "sensor-neu", id: "", schritt: "form",
        f: { modell, gesetzt: jetztEingabe(this._tz()), lot: "", ref: "", verwendbar_bis: "", hergestellt: "", code: "", sn: "", gtin: "", entfernt: "", notiz: "", aus_bestand: true },
      });
    }

    /* ab 1.30.0: „Was war in der Sendung?“ wird im peBs Assistenten („Persönlicher Assistent“) unter „Zu entscheiden“
       beantwortet – hier bleibt der Hinweis mit Sprung direkt zum Eintrag. Ohne Assistent (oder älter als 1.114)
       bleibt die Bedienung über „Korrigieren“. */
    _imBerater() {
      const pa = window.pebsAssistent;
      const h = this._hass;
      return !!(pa && pa.oeffnen && pa.da && pa.da(h) && h && h.services && h.services.pebs_medikamente && h.services.pebs_medikamente.assistent_entscheiden);
    }

    async _zumBerater(id) {
      const pa = window.pebsAssistent;
      const ok = pa && pa.oeffnen && await pa.oeffnen(this._hass, { ansicht: "entscheiden", ziel: "pebs_medikamente", gruppe: "dexcom_lieferung", eintrag: id,
        zurueck: location.pathname + location.search, zurueckText: "Zurück zum Sensorbestand", herkunft: DXK_HERKUNFT });
      if (ok) this._dialogZu();
      else if (this._dlg) this._dlgFehler("Der peBs Assistent ist gerade nicht erreichbar.");
    }

    _naechsteDa() {
      const daten = this._daten || {};
      const e = daten.einstellungen || {};
      const tz = this._tz();
      const grenze = Date.now() - 30 * 86400000;
      const unklar = (daten.lieferungen || [])
        .filter((L) => !L.manuell && !L.aus && L.art === "unbekannt" && Date.parse(L.zugestellt_am || L.versendet || "") > grenze)
        .sort((x, y) => String(y.versendet || "").localeCompare(String(x.versendet || "")))[0];
      if (unklar && this._imBerater()) return this._zumBerater(unklar.id); // ab 1.30.0: die Frage steht im Berater
      if (unklar) {
        const f = this._liefFelder(unklar);
        Object.assign(f, { art: "quartal", anzahl: String(e.quartal_anzahl ?? 9), modell: e.modell_lieferung || "G7", transmitter: "" });
        if (!f.zugestellt_am) f.zugestellt_am = jetztEingabe(tz);
        this._dlg = {
          art: "lieferung", id: unklar.id, e: unklar, schritt: "form", busy: false, fehler: "", f, orig: this._liefFelder(unklar),
          hinweis: `Die DHL-Sendung vom ${datumText(unklar.versendet || unklar.zugestellt_am, tz)} hatte keine Versandmail von Dexcom – als diese Lieferung zählen? Anzahl und Modell prüfen und speichern.`,
          meldung: "Als Lieferung gezählt.",
        };
        return this._dialogRender(true);
      }
      this._dlg = {
        art: "lieferung-neu", id: "", schritt: "form", busy: false, fehler: "",
        f: { art: "quartal", anzahl: String(e.quartal_anzahl ?? 9), modell: e.modell_lieferung || "G7", zugestellt_am: jetztEingabe(tz), versendet: "", zeitraum_von: "", zeitraum_bis: "", sendungsnr: "", notiz: "", transmitter: "" },
        orig: {}, hinweis: "Die angekündigte Lieferung ist da, aber ohne Mail? Hier eintragen – dann zählt sie zum Bestand und die Ankündigung ist erledigt.",
        meldung: "Lieferung eingetragen – Ankündigung erledigt.",
      };
      return this._dialogRender(true);
    }

    _dialogLieferungNeu() {
      const e = (this._daten && this._daten.einstellungen) || {};
      this._dialogOeffnen({
        art: "lieferung-neu", id: "", schritt: "form",
        f: { art: "ersatz", anzahl: "1", modell: e.modell_lieferung || "G7", zugestellt_am: jetztEingabe(this._tz()), versendet: "", zeitraum_von: "", zeitraum_bis: "", sendungsnr: "", notiz: "", transmitter: "" },
        orig: {}, hinweis: "",
      });
    }

    _dialogEinstellungen() {
      const e = this._daten.einstellungen || {};
      const f = {
        modell_lieferung: e.modell_lieferung || "G7", quartal_anzahl: String(e.quartal_anzahl ?? 9), wechsel_vorlauf_h: String(e.wechsel_vorlauf_h ?? 2),
        ersatz_tage: String(e.ersatz_tage ?? 7), rezept_vorlauf_tage: String(e.rezept_vorlauf_tage ?? 28), knapp_tage: String(e.knapp_tage ?? 7),
        notify: e.notify || "", erkennung: e.erkennung !== false, gmail_ab: e.gmail_ab || "", foto_tage: String(e.foto_tage ?? 7),
        transmitter_tage: String(e.transmitter_tage ?? 90), transmitter_je_lieferung: String(e.transmitter_je_lieferung ?? 1),
        transmitter_vorlauf_tage: String(e.transmitter_vorlauf_tage ?? 7),
        inv_tx: (this._daten.transmitter || {}).bestand ? String(this._daten.transmitter.bestand.anzahl) : "",
        vorzeitig_ab_h: String(e.vorzeitig_ab_h ?? 12), gruende: gruendeListe(this._daten), grund_neu: "",
      };
      for (const [k] of MELDEN) f["m_" + k] = !!(e.melden || {})[k];
      for (const mo of this._daten.modelle || []) {
        const lz = (e.laufzeit || {})[mo] || {};
        f["lz_" + mo + "_tage"] = String(lz.tage ?? 10);
        f["lz_" + mo + "_nach"] = String(lz.nachlauf_h ?? 0);
        f["inv_" + mo] = String(((this._daten.bestand || {}).je_modell || {})[mo] ?? 0);
      }
      this._dialogOeffnen({ art: "einstellungen", schritt: "form", f, inventur: false });
      if (this._dlg) this._dlg.f0 = JSON.stringify(f); // Vergleich für „nicht gespeicherte Änderungen“
      this._einstMelden();
    }

    /* Eingebettet (Ansicht „einstellungen“, ab 1.29.0): Das Formular steht in der Karte statt in einem Fenster. */
    _eingebettet() {
      return ansichtVon(this._cfg) === "einstellungen";
    }

    pebsGeaendert() {
      const d = this._dlg;
      return !!(d && d.art === "einstellungen" && d.f0 && JSON.stringify(d.f) !== d.f0);
    }

    _einstMelden() {
      if (this._eingebettet()) this.dispatchEvent(new CustomEvent("dexcom-einst", { bubbles: true, composed: true }));
    }

    // nach dem Laden: Formular anlegen bzw. mit den neuen Daten füllen – nicht, während darin getippt wird oder etwas geändert ist
    _einstAuffrischen() {
      if (!this._eingebettet() || !this._daten) return;
      if (this._dlg && (this._dlg.busy || this.pebsGeaendert())) return;
      const aktiv = this._dlgHost && this._dlgHost.shadowRoot && this._dlgHost.shadowRoot.activeElement;
      if (this._dlg && aktiv && /^(INPUT|TEXTAREA|SELECT)$/.test(aktiv.tagName)) return;
      const inventur = !!(this._dlg && this._dlg.inventur);
      this._dialogEinstellungen();
      if (inventur && this._dlg) { this._dlg.inventur = true; this._dialogRender(false); }
    }

    /* Erklärungen für die Medikamente-Karte (ab 1.29.0): sensoren | lieferungen | reklamationen | allgemein */
    pebsHilfe(was) {
      try {
        const m = { ...this._modell(), hilfeOffen: new Set() };
        return was === "allgemein" ? hilfeAllgemeinHtml(m) : hilfeTabHtml({ ...m, tab: was });
      } catch (e) {
        return "";
      }
    }

    _dialogZeigen() {
      if (!this._dlgHost) {
        const host = document.createElement("div");
        host.setAttribute("data-dexcom", "dialog");
        const root = host.attachShadow({ mode: "open" });
        PebsLeeren.anbinden(root); // ✕ zum Leeren in allen Eingabe- und Suchfeldern
        PebsZoom.anbinden(root, { wahl: ".pebs-zb", min: 1 }); // Foto mit zwei Fingern größer ziehen
        PebsAuswahl.anbinden(root, 'select[data-f="grund"]'); // helles Feld mit Liste
        PebsAz.anbinden(root); // Auswahllisten von A bis Z
        PebsAktualisieren.anbinden(root); // animierte Aktualisieren-Knöpfe
        root.addEventListener("click", (e) => this._dlgKlick(e));
        root.addEventListener("change", (e) => this._dlgFeld(e, true));
        root.addEventListener("input", (e) => this._dlgFeld(e, false));
        this._esc = (e) => {
          if (e.key === "Escape" && this._dlg && !this._dlg.busy) this._dialogZu();
        };
        if (this._eingebettet()) {
          this._esc = null; // kein Fenster: Escape schließt nichts
          this.appendChild(host); // im <slot> der Karte
        } else {
          document.addEventListener("keydown", this._esc);
          document.body.appendChild(host);
        }
        this._dlgHost = host;
      }
      this._dialogRender(true);
    }

    _dialogRender(oben) {
      if (!this._dlgHost || !this._dlg) return;
      const root = this._dlgHost.shadowRoot;
      const alteBox = root.querySelector(".box");
      const scroll = alteBox && !oben ? alteBox.scrollTop : 0;
      this._dlgHost.style.colorScheme = this._hass.themes && this._hass.themes.darkMode ? "dark" : "light";
      if (this._eingebettet()) {
        // im blauen Bereich: kein Hintergrund, kein Kopf, „Änderungen verwerfen“ statt „Abbrechen“
        const html = dialogHtml(this._dlg, this._modell()).replace(/(data-a="zu"[^>]*>)Abbrechen</, "$1Änderungen verwerfen<");
        root.innerHTML = `<style>${DIALOG_CSS}${EINGEBETTET_CSS}</style><div class="box eingebettet">${html}</div>`;
        this._einstMelden();
        return;
      }
      root.innerHTML = `<style>${DIALOG_CSS}</style><div class="hg" data-a="hg"><div class="box" role="dialog" aria-modal="true">${dialogHtml(this._dlg, this._modell())}</div></div>`;
      const box = root.querySelector(".box");
      if (box) box.scrollTop = scroll;
    }

    _dialogZu() {
      if (this._eingebettet()) {
        // bleibt stehen: nach „Speichern“ bzw. „Änderungen verwerfen“ neu aus den gespeicherten Einstellungen
        this._dlg = null;
        if (this._daten) this._dialogEinstellungen();
        return;
      }
      if (this._dlg && this._dlg.foto && this._dlg.foto.url) URL.revokeObjectURL(this._dlg.foto.url);
      if (this._dlgHost) {
        this._dlgHost.remove();
        this._dlgHost = null;
      }
      if (this._esc) document.removeEventListener("keydown", this._esc);
      this._esc = null;
      this._dlg = null;
    }

    _dlgFeld(e, geaendert) {
      const el = e.composedPath().find((x) => x && x.dataset && x.dataset.f);
      if (!el || !this._dlg || el.tagName === "BUTTON") return;
      const k = el.dataset.f;
      this._dlg.f[k] = el.type === "checkbox" ? el.checked : el.value;
      if (k === "grund" && el.tagName === "SELECT") { // über das Suchfeld neu angelegt (Baustein PebsAuswahl): in die Liste aufnehmen
        const o = el.options[el.selectedIndex];
        this._dlg.f.grund_eigen = o && o.hasAttribute("data-pebs-aw-eigen") ? el.value : "";
      }
      this._einstMelden();
      if (geaendert && (el.type === "checkbox" || el.tagName === "SELECT")) this._dialogRender(false);
    }

    // Speichern-Knöpfe laufen über die Rückmeldung; ob es geklappt hat, zeigt _dlgFehler (Grund steht in der Maske)
    _dlgKlick(e) {
      const el = e.composedPath().find((x) => x && x.dataset && x.dataset.a);
      const a = el && el.dataset.a;
      const sp = a && DXK_SPEICHERN.has(a) && this._dlg && !this._dlg.busy && !el.disabled ? this._spDlg : null;
      if (!sp) return this._dlgAktion(e);
      sp.speichern(el, async () => {
        this._spFehlschlag = false;
        const r = await this._dlgAktion(e);
        return this._spFehlschlag || r === null ? false : true;
      });
      return undefined;
    }

    _dlgAktion(e) {
      const pfad = e.composedPath();
      const el = pfad.find((x) => x && x.dataset && x.dataset.a);
      if (!el || !this._dlg) return;
      const d = this._dlg;
      const a = el.dataset.a;
      if (a === "hg") {
        if (pfad[0] === el && !d.busy) this._dialogZu();
        return;
      }
      if (d.busy || el.disabled) return;
      if (a === "berater") return this._zumBerater(d.id); // ab 1.30.0
      if (a === "zu") return this._dialogZu();
      if (a === "chip") {
        d.f[el.dataset.f] = el.dataset.v;
        return this._dialogRender(false);
      }
      const neu = (schritt, extra) => {
        if (d.foto && (schritt !== "form" || (extra && extra.f))) {
          if (d.foto.url) URL.revokeObjectURL(d.foto.url);
          d.foto = null;
        }
        Object.assign(d, { schritt, fehler: "" }, extra || {});
        this._dialogRender(true);
      };
      switch (a) {
        case "bearbeiten":
          return neu("form", { f: this._sensorFelder(sensorById(this._daten, d.id) || d.e) });
        case "zurueck-ansicht":
          if (d.art === "sensor-neu") return this._dialogZu();
          return neu("ansicht");
        case "loeschen":
          return neu("loeschen");
        case "sensor-del":
          return this._ausfuehren("dexcom_loeschen", { sensor_id: d.id }, "Sensor in den Papierkorb gelegt.");
        case "sensor-speichern":
          return this._sensorSpeichern();
        case "reklamieren": {
          const s = objektById(this._daten, d.id) || d.e;
          const tz = this._tz();
          return neu("reklamation", { f: { am: heuteIn(tz), ausfall_am: s.entfernt_eff && s.status !== "laeuft" ? alsEingabe(s.entfernt_eff, tz) : jetztEingabe(tz), fall: "", grund: (s.vorzeitig && s.vorzeitig.grund) || "", grund_neu: "", notiz: "" } });
        }
        case "rek-aendern": {
          const s = objektById(this._daten, d.id) || d.e;
          const r = s.reklamation || {};
          const tz = this._tz();
          return neu("reklamation", { f: { am: r.am ? alsEingabe(r.am, tz).slice(0, 10) : heuteIn(tz), ausfall_am: r.ausfall_am ? alsEingabe(r.ausfall_am, tz) : "", fall: r.fall || "", grund: r.grund || "", grund_neu: "", notiz: r.notiz || "" } });
        }
        case "rek-speichern":
          return this._rekSpeichern();
        case "vorzeitig":
          return this._dialogVorzeitig(d.id, {});
        case "vorzeitig-speichern":
          return this._vorzeitigSpeichern();
        case "grund-weg": {
          const i = Number(el.dataset.v);
          if (Array.isArray(d.f.gruende) && i >= 0 && i < d.f.gruende.length) d.f.gruende.splice(i, 1);
          return this._dialogRender(false);
        }
        case "grund-dazu": {
          const g = String(d.f.grund_neu || "").trim().replace(/\s+/g, " ");
          if (!g) return this._dlgFehler("Bitte zuerst den neuen Grund eintragen.");
          if (!Array.isArray(d.f.gruende)) d.f.gruende = [];
          if (!d.f.gruende.some((x) => x.toLowerCase() === g.toLowerCase())) d.f.gruende.push(g);
          d.f.grund_neu = "";
          d.fehler = "";
          return this._dialogRender(false);
        }
        case "rek-ersatz":
          return this._ausfuehren("dexcom_reklamation", { sensor_id: d.id, aktion: "ersatz_erhalten" }, "Ersatz als erhalten vermerkt.", true);
        case "rek-ersatz-offen":
          return this._ausfuehren("dexcom_reklamation", { sensor_id: d.id, aktion: "ersatz_offen" }, "Ersatz wieder offen.", true);
        case "rek-erledigt":
          return this._ausfuehren("dexcom_reklamation", { sensor_id: d.id, aktion: "erledigt" }, "Reklamation abgeschlossen.", true);
        case "rek-offen":
          return this._ausfuehren("dexcom_reklamation", { sensor_id: d.id, aktion: "wieder_offen" }, "Reklamation wieder offen.", true);
        case "rek-entfernen":
          return this._ausfuehren("dexcom_reklamation", { sensor_id: d.id, aktion: "aufheben" }, "Reklamation entfernt.", true);
        case "lief-form": {
          const L = ((this._daten && this._daten.lieferungen) || []).find((x) => x.id === d.id) || d.e;
          return neu("form", { hinweis: "", f: this._liefFelder(L), orig: this._liefFelder(L) });
        }
        case "lief-speichern":
          return this._liefSpeichern();
        case "lief-zugestellt":
          return this._ausfuehren("dexcom_lieferung", { id: d.id, aktion: "zugestellt" }, "Als angekommen vermerkt.", true);
        case "lief-nicht":
          return this._ausfuehren("dexcom_lieferung", { id: d.id, aktion: "nicht_zugestellt" }, "Als nicht angekommen vermerkt.", true);
        case "lief-aus":
          return this._ausfuehren("dexcom_lieferung", { id: d.id, aktion: "ausblenden" }, "Lieferung ausgeblendet – zählt nicht mehr.", true);
        case "lief-ein":
          return this._ausfuehren("dexcom_lieferung", { id: d.id, aktion: "einblenden" }, "Lieferung zählt wieder.", true);
        case "lief-reset":
          return this._ausfuehren("dexcom_lieferung", { id: d.id, aktion: "zuruecksetzen" }, "Korrektur zurückgesetzt.", true);
        case "lief-loeschen":
          return neu("loeschen");
        case "lief-del":
          return this._ausfuehren("dexcom_lieferung", { id: d.id, aktion: "loeschen" }, "Lieferung gelöscht.");
        case "fall-ersatz":
          return this._fallAktion("ersatz_erhalten", "Ersatz als erhalten vermerkt.");
        case "fall-erledigt":
          return this._fallAktion("erledigt", "Abgeschlossen.");
        case "fall-offen":
          return this._fallAktion("offen", "Wieder offen.");
        case "fall-speichern":
          return this._fallSpeichern();
        case "tx-bearbeiten":
          return neu("form", { neu: false, f: this._txFelder(transmitterById(this._daten, d.id) || d.e) });
        case "tx-neu":
          return neu("form", { neu: true, f: this._txFelder(null) });
        case "tx-foto-neu":
          neu("form", { neu: true, f: this._txFelder(null) });
          return this._txKamera();
        case "tx-foto":
          neu("form", { neu: false, f: this._txFelder(transmitterById(this._daten, d.id) || d.e) });
          return this._txKamera();
        case "tx-foto-nochmal":
          return this._txKamera();
        case "tx-foto-galerie":
          return this._txKamera(true);
        case "tx-foto-neu-galerie":
          neu("form", { neu: true, f: this._txFelder(null) });
          return this._txKamera(true);
        case "tx-aus-foto": {
          const v = d.txVorschlag || {};
          const foto = d.foto;
          d.foto = null;
          this._dialogOeffnen({ art: "transmitter", id: "", e: null, schritt: "form", neu: true, zaehlen: false,
            f: { ...this._txFelder(null), ...v }, foto: foto ? { ...foto, status: "ok", text: v.text || foto.text } : null });
          return undefined;
        }
        case "tx-speichern":
          return this._txSpeichern();
        case "tx-loeschen":
          return neu("loeschen");
        case "tx-del":
          return this._ausfuehren("dexcom_transmitter", { aktion: "loeschen", id: d.id }, "Transmitter in den Papierkorb gelegt.");
        case "tx-zeigen": {
          const x = transmitterById(this._daten, el.dataset.v);
          if (!x) return undefined;
          return neu("ansicht", { id: x.id, e: x, zaehlen: false, neu: false, f: this._txFelder(x) });
        }
        case "tx-oeffnen":
        case "fall-tx": {
          const fx = a === "fall-tx" ? ((this._daten && this._daten.faelle) || []).find((y) => y.id === d.id) || d.e : null;
          const x = transmitterById(this._daten, a === "fall-tx" ? fx && fx.sensor : el.dataset.v);
          if (x) this._dialogOeffnen({ art: "transmitter", id: x.id, e: x, schritt: "ansicht", f: this._txFelder(x), zaehlen: false, neu: false });
          return undefined;
        }
        case "tx-zaehlen": {
          const tb = ((this._daten && this._daten.transmitter) || {}).bestand;
          d.zaehlen = true;
          d.f.anzahl = tb ? String(tb.anzahl) : "";
          return this._dialogRender(false);
        }
        case "tx-zaehlen-ab":
          d.zaehlen = false;
          return this._dialogRender(false);
        case "tx-zaehlen-speichern": {
          const v = String(d.f.anzahl ?? "").trim();
          if (!/^\d+$/.test(v)) return this._dlgFehler("Bitte die Anzahl als ganze Zahl angeben.");
          d.zaehlen = false;
          return this._ausfuehren("dexcom_transmitter", { aktion: "zaehlen", anzahl: Number(v) }, "Transmitter-Vorrat übernommen.", true);
        }
        case "fall-sensor": {
          const f = ((this._daten && this._daten.faelle) || []).find((x) => x.id === d.id) || d.e;
          const s = sensorById(this._daten, f.sensor);
          if (s) this._dialogSensor(s);
          return undefined;
        }
        case "foto-sensor":
        case "foto-nochmal":
          return this._fotoAufnehmen(d.id || "");
        case "foto-galerie":
          return this._fotoAufnehmen(d.id || "", true);
        case "foto-ansehen":
          return this._fotoAnsehen();
        case "foto-loeschen":
          d.fotoBild = null;
          return this._ausfuehren("dexcom_foto", { aktion: "loeschen", sensor_id: d.id }, "Foto gelöscht.", true);
        case "gmail-dlg": // animierter Knopf: ⟳ dreht sich, bis das Postfach geprüft ist
          return PebsAktualisieren.anbinden(this._dlgHost.shadowRoot).aktualisieren(el, () => this._gmail(false, true));
        case "gmail-neu":
          return PebsAktualisieren.anbinden(this._dlgHost.shadowRoot).aktualisieren(el, () => this._gmail(true, true));
        case "rezept-verschickt":
          return this._ausfuehren("dexcom_rezept", { aktion: "verschickt", ...(d.f.verschickt_am ? { am: d.f.verschickt_am } : {}) }, "Folgerezept als verschickt vermerkt – keine Erinnerung mehr.");
        case "rezept-termin-form":
          d.termin = true;
          return this._dialogRender(false);
        case "rezept-termin-ab":
          d.termin = false;
          delete d.f.bis;
          return this._dialogRender(false);
        case "rezept-termin":
        case "rezept-termin-reset": {
          const bis = a === "rezept-termin-reset" ? "" : String(d.f.bis ?? ((this._daten && this._daten.folgerezept) || {}).bis ?? "");
          if (a === "rezept-termin" && !bis) return this._dlgFehler("Bitte ein Datum angeben.");
          d.termin = false;
          delete d.f.bis;
          return this._ausfuehren("dexcom_rezept", { aktion: "termin", bis }, bis ? "Termin gespeichert." : "Termin wieder aus den Mails.", true);
        }
        case "naechste-da":
          return this._naechsteDa();
        case "naechste-frist": {
          const n = (this._daten && this._daten.naechste) || {};
          d.frist = true;
          d.f.frist = n.frist || "";
          return this._dialogRender(false);
        }
        case "naechste-frist-ab":
          d.frist = false;
          return this._dialogRender(false);
        case "naechste-frist-speichern":
        case "naechste-frist-reset": {
          const am = a === "naechste-frist-reset" ? "" : String(d.f.frist || "");
          if (a === "naechste-frist-speichern" && !am) return this._dlgFehler("Bitte ein Datum angeben.");
          d.frist = false;
          return this._ausfuehren("dexcom_lieferung", { aktion: "ankuendigung_frist", am }, am ? "Frist geändert." : "Frist wieder wie aus der Mail.", true);
        }
        case "naechste-erledigt":
          return this._ausfuehren("dexcom_lieferung", { aktion: "ankuendigung_erledigt" }, "Ankündigung ausgeblendet.", true);
        case "naechste-offen":
          return this._ausfuehren("dexcom_lieferung", { aktion: "ankuendigung_offen" }, "Ankündigung wird wieder gezeigt.", true);
        case "rezept-offen":
          return this._ausfuehren("dexcom_rezept", { aktion: "offen" }, "Folgerezept wieder offen.", true);
        case "inventur":
          d.inventur = true;
          return this._dialogRender(false);
        case "inventur-ab":
          d.inventur = false;
          return this._dialogRender(false);
        case "inventur-speichern":
          return this._inventurSpeichern();
        case "einst-speichern":
          return this._einstSpeichern();
        case "test-push":
          return this._testPush();
        case "wiederherstellen":
          return this._ausfuehren("dexcom_loeschen", { sensor_id: el.dataset.v, wiederherstellen: true }, "Wiederhergestellt.", true);
        default:
          return undefined;
      }
    }

    // ---- Etikett-Foto ----

    _fotoDialog(sensorId) {
      const d = this._dlg;
      if (d && (d.id || "") === (sensorId || "") && (d.art === "sensor-neu" || (d.art === "sensor" && d.schritt === "form"))) return true;
      if (!sensorId) {
        this._dialogSensorNeu();
        return true;
      }
      const s = sensorById(this._daten, sensorId);
      if (!s) return false;
      if (d && d.art === "sensor" && d.id === sensorId) {
        Object.assign(d, { schritt: "form", fehler: "", f: this._sensorFelder(s) });
        this._dialogRender(true);
      } else this._dialogOeffnen({ art: "sensor", id: s.id, e: s, schritt: "form", f: this._sensorFelder(s) });
      return true;
    }

    // galerie = ein schon gemachtes Foto wählen statt gleich die Kamera zu öffnen
    _fotoAufnehmen(sensorId, galerie = false) {
      if (!this._fotoDialog(sensorId)) return;
      this._fotoZiel = sensorId || "";
      this._fotoEingabe(galerie).click();
    }

    _txKamera(galerie = false) {
      this._fotoZiel = { art: "tx" };
      this._fotoEingabe(galerie).click();
    }

    // Ein unsichtbares Datei-Feld für alle Fotos: mit „capture“ öffnet der Browser gleich die Kamera,
    // ohne („Aus Galerie“) die Auswahl eines vorhandenen Fotos (Galerie bzw. Dateien)
    _fotoEingabe(galerie = false) {
      if (!this._fotoInput) {
        const inp = document.createElement("input");
        inp.type = "file";
        inp.accept = "image/*";
        inp.setAttribute("data-dexcom", "foto");
        inp.style.display = "none";
        inp.addEventListener("change", () => {
          const datei = inp.files && inp.files[0];
          inp.value = "";
          if (!datei) return;
          const z = this._fotoZiel;
          if (z && typeof z === "object" && z.art === "tx") this._txFotoVerarbeiten(datei);
          else this._fotoVerarbeiten(datei, z);
        });
        document.body.appendChild(inp);
        this._fotoInput = inp;
      }
      if (galerie) this._fotoInput.removeAttribute("capture");
      else this._fotoInput.setAttribute("capture", "environment");
      return this._fotoInput;
    }

    async _txFotoVerarbeiten(datei) {
      const d = this._dlg;
      if (!d || d.art !== "transmitter" || d.schritt !== "form") return;
      const tz = this._tz();
      if (d.foto && d.foto.url) URL.revokeObjectURL(d.foto.url);
      const foto = { url: URL.createObjectURL(datei), status: "lesen", text: "Verpackung wird gelesen …", fehler: "" };
      d.foto = foto;
      this._dialogRender(false);
      let bild;
      try {
        bild = await createImageBitmap(datei);
      } catch (err) {
        foto.status = "warn";
        foto.text = "Das Foto ließ sich nicht öffnen.";
        if (this._dlg === d) this._dialogRender(false);
        return;
      }
      const erg = await barcodeLesen(bild, { snReicht: true });
      if (bild.close) bild.close();
      if (this._dlg !== d || d.foto !== foto) return;
      const g = erg.gs1;
      if (!g) {
        foto.status = "warn";
        foto.text = {
          nichts: "Kein Code erkannt. Die quadratischen Codes auf der Packung nah und scharf fotografieren (gut beleuchtet, ohne Spiegelung) – oder die Felder abtippen.",
          kein_gs1: "Code gelesen, aber ohne Packungsdaten. Felder bitte prüfen.",
          leser: "Der Code-Leser ließ sich nicht laden. Felder bitte abtippen.",
        }[erg.fehler] || "Verpackung nicht gelesen.";
      } else if (istSensorCode(g, ((this._daten && this._daten.einstellungen) || {}).gtin_modell)) {
        foto.status = "warn";
        foto.text = "Das ist ein Sensor-Etikett, keine Transmitter-Packung. Neue Sensoren unter „Neuer Sensor“ eintragen.";
      } else if (!d.neu && d.id && d.f.sn && g.sn && snKern(d.f.sn) !== snKern(g.sn)) {
        foto.status = "warn";
        foto.text = `Diese Packung gehört zu Transmitter ${g.sn}, nicht zu ${d.f.sn.trim()} – falsche Packung? Nichts übernommen.`;
      } else {
        for (const k of ["sn", "lot", "verwendbar_bis"]) if (g[k]) d.f[k] = g[k];
        const teile = [g.sn && `SN ${g.sn}`, g.lot && `LOT ${g.lot}`, g.verwendbar_bis && `verwendbar bis ${datumText(g.verwendbar_bis, tz)}`].filter(Boolean);
        if (erg.nurSn) {
          foto.status = "warn";
          foto.text = `Gelesen: ${teile.join(" · ")}. Für LOT und Verfall auch den unteren Code (UDI) scharf aufs Foto – oder abtippen.`;
        } else {
          foto.status = "ok";
          foto.text = "Gelesen: " + teile.join(" · ") + (istTransmitterCode(g) ? "" : ". Unbekannte Packung – Felder bitte prüfen.");
        }
      }
      this._dialogRender(false);
    }

    async _fotoVerarbeiten(datei, sensorId) {
      const tz = this._tz();
      if (!this._fotoDialog(sensorId)) return;
      const d = this._dlg;
      if (d.foto && d.foto.url) URL.revokeObjectURL(d.foto.url);
      const foto = { url: URL.createObjectURL(datei), status: "lesen", text: "Etikett wird gelesen …", fehler: "", upload: null };
      d.foto = foto;
      d.txVorschlag = null;
      this._dialogRender(false);
      let bild;
      try {
        bild = await createImageBitmap(datei);
      } catch (err) {
        foto.status = "warn";
        foto.text = "Das Foto ließ sich nicht öffnen.";
        if (this._dlg === d) this._dialogRender(false);
        return;
      }
      foto.upload = this._fotoHochladen(bild).catch((err) => {
        foto.fehler = "Foto nicht gespeichert: " + fehlerText(err);
        if (this._dlg === d && d.foto === foto) this._dialogRender(false);
        return null;
      });
      const erg = await barcodeLesen(bild);
      if (bild.close) bild.close();
      if (this._dlg !== d || d.foto !== foto) return;
      d.txVorschlag = null;
      if (erg.gs1 && istTransmitterCode(erg.gs1)) {
        const g = erg.gs1;
        const teile = [g.sn && `SN ${g.sn}`, g.lot && `LOT ${g.lot}`, g.verwendbar_bis && `verwendbar bis ${datumText(g.verwendbar_bis, tz)}`].filter(Boolean);
        d.txVorschlag = { sn: g.sn || "", lot: g.lot || "", verwendbar_bis: g.verwendbar_bis || "", text: "Gelesen: " + teile.join(" · ") };
        foto.status = "warn";
        foto.text = "Das ist eine Transmitter-Packung (" + teile.join(" · ") + ") – als Transmitter eintragen?";
      } else if (erg.gs1) {
        const g = erg.gs1;
        for (const k of ["lot", "ref", "verwendbar_bis", "hergestellt", "gtin", "sn"]) if (g[k]) d.f[k] = g[k];
        const mod = modellAusGtin(g.gtin, ((this._daten && this._daten.einstellungen) || {}).gtin_modell);
        if (mod) d.f.modell = mod;
        foto.status = "ok";
        foto.text = "Gelesen: " + [g.lot && `LOT ${g.lot}`, g.ref && `REF/PN ${g.ref.replace(/-/g, "‑")}`, g.verwendbar_bis && `verwendbar bis ${datumText(g.verwendbar_bis, tz)}`, g.sn && `SN ${g.sn}`].filter(Boolean).join(" · ") + (mod ? "" : ". Modell bitte prüfen – neue Packung.");
      } else {
        foto.status = "warn";
        foto.text = {
          nichts: "Kein Code erkannt. Den kleinen quadratischen Code auf dem Etikett nah und scharf fotografieren (gut beleuchtet, ohne Spiegelung) – oder die Felder abtippen.",
          kein_gs1: "Code gelesen, aber ohne Etikett-Daten. Felder bitte prüfen.",
          leser: "Der Code-Leser ließ sich nicht laden. Felder bitte abtippen.",
        }[erg.fehler] || "Etikett nicht gelesen.";
      }
      this._dialogRender(false);
    }

    _fotoHochladen(bild) {
      // gleich zeichnen (das Bild wird danach freigegeben), dann hochladen
      const f = Math.min(1, 1600 / Math.max(bild.width, bild.height));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(bild.width * f));
      c.height = Math.max(1, Math.round(bild.height * f));
      c.getContext("2d").drawImage(bild, 0, 0, c.width, c.height);
      const url = c.toDataURL("image/jpeg", 0.82);
      return this._dienst("dexcom_foto", { aktion: "hochladen", daten: url.split(",")[1] }).then((r) => {
        if (!r || r.ok === false || !r.foto_id) throw new Error((r && r.fehler) || "keine Antwort");
        return r.foto_id;
      });
    }

    async _fotoAnsehen() {
      const d = this._dlg;
      const s = sensorById(this._daten, d.id);
      if (!s || !s.foto) return;
      d.fotoLaedt = true;
      this._dialogRender(false);
      try {
        const r = await this._dienst("dexcom_foto", { aktion: "holen", foto_id: s.foto.id });
        if (!r || r.ok === false) throw new Error((r && r.fehler) || "Foto nicht da");
        if (this._dlg !== d) return;
        d.fotoBild = `data:${r.mime || "image/jpeg"};base64,${r.daten}`;
        d.fotoLaedt = false;
        this._dialogRender(false);
      } catch (err) {
        d.fotoLaedt = false;
        this._dlgFehler(fehlerText(err));
      }
    }

    _beschaeftigt(an) {
      if (!this._dlg) return;
      this._dlg.busy = an;
      if (an) this._dlg.fehler = "";
      this._dialogRender(false);
    }

    _dlgFehler(text) {
      this._spFehlschlag = true; // für die Rückmeldung am Speichern-Knopf
      if (!this._dlg) return;
      this._dlg.busy = false;
      this._dlg.fehler = text;
      this._dialogRender(false);
    }

    async _ausfuehren(dienst, daten, meldung, offenLassen) {
      this._beschaeftigt(true);
      try {
        const r = await this._dienst(dienst, daten);
        if (r && r.ok === false) throw new Error(r.fehler || "fehlgeschlagen");
        if (offenLassen && this._dlg) {
          this._dlg.busy = false;
          this._dlg.schritt = "ansicht";
          await this._laden();
          if (this._dlg) this._dialogRender(false);
          this._melden(meldung);
        } else {
          this._dialogZu();
          this._melden(meldung);
          this._laden();
        }
        return r;
      } catch (err) {
        this._dlgFehler(fehlerText(err));
        return null;
      }
    }

    async _sensorSpeichern() {
      const d = this._dlg;
      const f = d.f;
      if (!f.gesetzt) return this._dlgFehler("Bitte angeben, wann der Sensor gesetzt wurde.");
      const daten = {
        modell: f.modell, gesetzt: eingabeZuText(f.gesetzt), lot: f.lot.trim(), ref: f.ref.trim(), verwendbar_bis: f.verwendbar_bis || "",
        hergestellt: f.hergestellt || "", code: f.code.trim(), sn: f.sn.trim(), gtin: f.gtin.trim(), notiz: f.notiz, aus_bestand: !!f.aus_bestand,
      };
      if (d.id) {
        daten.id = d.id;
        if (f.entfernt) daten.entfernt = eingabeZuText(f.entfernt);
      } else {
        daten.quelle = "hand";
      }
      for (const k of Object.keys(daten)) if (daten[k] === "" && !d.id) delete daten[k];
      this._beschaeftigt(true);
      let fotoHinweis = "";
      if (d.foto && d.foto.upload) {
        const fid = await d.foto.upload;
        if (fid) {
          daten.foto = fid;
          const alt = d.id ? sensorById(this._daten, d.id) : null;
          if (!alt || ["automatisch", "hand", "verlauf"].includes(alt.quelle)) daten.quelle = "foto";
        } else fotoHinweis = " Foto konnte nicht gespeichert werden.";
      }
      try {
        const r = await this._dienst("dexcom_sensor", daten);
        if (!r || r.ok === false) throw new Error((r && r.fehler) || "fehlgeschlagen");
        const text = (r.aktion === "zusammengefuehrt" ? "Mit dem automatisch erkannten Sensor zusammengeführt." : d.id ? "Gespeichert." : "Sensor eingetragen.") + fotoHinweis;
        await this._laden();
        const s = sensorById(this._daten, r.id);
        if (d.foto && d.foto.url) URL.revokeObjectURL(d.foto.url);
        // Endete dadurch ein Sensor vorzeitig (meist der vorige), gleich nach dem Grund fragen
        const frage = this._offeneFrageNach(r.id);
        if (frage) {
          this._dlg = null;
          this._dialogVorzeitig(frage.id, { direkt: true, hinweis: frage.id === r.id ? text : `${text} Jetzt noch zum vorigen Sensor:` });
          this._melden(text);
          return undefined;
        }
        if (s) {
          this._dlg = { art: "sensor", id: s.id, e: s, schritt: "ansicht", busy: false, fehler: "", f: this._sensorFelder(s) };
          this._dialogRender(true);
        } else this._dialogZu();
        this._melden(text);
      } catch (err) {
        this._dlgFehler(fehlerText(err));
      }
      return undefined;
    }

    async _rekSpeichern() {
      const d = this._dlg;
      const f = d.f;
      if (!f.am) return this._dlgFehler("Bitte das Datum der Reklamation angeben.");
      const neuerGrund = d.art !== "transmitter" && f.grund === NEU_GRUND;
      const grund = String(neuerGrund ? f.grund_neu || "" : f.grund || "").trim().replace(/\s+/g, " ");
      if (neuerGrund && !grund) return this._dlgFehler("Bitte den neuen Grund eintragen.");
      const daten = { sensor_id: d.id, aktion: "setzen", am: f.am, fall: f.fall.trim(), grund, notiz: f.notiz };
      if (neuerGrund || (d.art !== "transmitter" && grund && f.grund_eigen === grund)) daten.grund_merken = true;
      if (f.ausfall_am) daten.ausfall_am = eingabeZuText(f.ausfall_am);
      return this._ausfuehren("dexcom_reklamation", daten, "Reklamation gespeichert – ich achte auf das Ersatzpaket.", true);
    }

    _liefFelder(L) {
      const tz = this._tz();
      return {
        art: L.art, anzahl: String(L.anzahl ?? ""), modell: L.modell || ((this._daten.einstellungen || {}).modell_lieferung || "G7"),
        zugestellt_am: L.zugestellt_am && !L.zugestellt_angenommen ? alsEingabe(L.zugestellt_am, tz) : "",
        versendet: L.versendet ? alsEingabe(L.versendet, tz) : "", zeitraum_von: L.zeitraum_von || "", zeitraum_bis: L.zeitraum_bis || "",
        sendungsnr: L.sendungsnr || "", notiz: L.notiz || "", transmitter: String(L.transmitter ?? ""),
      };
    }

    async _liefSpeichern() {
      const d = this._dlg;
      const f = d.f;
      const zusatzTx = {};
      const anz = String(f.anzahl ?? "").trim();
      if (anz !== "" && !/^\d+$/.test(anz)) return this._dlgFehler("Anzahl bitte als ganze Zahl.");
      const txAnz = String(f.transmitter ?? "").trim();
      if (txAnz !== "" && !/^\d+$/.test(txAnz)) return this._dlgFehler("Transmitter bitte als ganze Zahl.");
      if (!d.id ? txAnz !== "" : txAnz !== String((d.orig || {}).transmitter ?? "").trim()) zusatzTx.transmitter = txAnz === "" ? "" : Number(txAnz);
      if ((f.zeitraum_von || "") && (f.zeitraum_bis || "") && f.zeitraum_bis < f.zeitraum_von) return this._dlgFehler("Der Versorgungszeitraum endet vor seinem Beginn.");
      const zusatz = { ...zusatzTx };
      for (const k of ["versendet", "zeitraum_von", "zeitraum_bis", "sendungsnr"]) {
        if (k.startsWith("zeitraum") && f.art !== "quartal" && !(d.orig || {})[k]) continue;
        const wert = k === "versendet" ? eingabeZuText(f[k]) : String(f[k] || "").trim();
        const alt = k === "versendet" ? eingabeZuText((d.orig || {})[k]) : String((d.orig || {})[k] || "").trim();
        if (!d.id ? wert !== "" : wert !== alt) zusatz[k] = wert;
      }
      if (!d.id) {
        if (anz === "") return this._dlgFehler("Bitte die Anzahl angeben.");
        const daten = { aktion: "neu", art: f.art, anzahl: Number(anz), modell: f.modell, zugestellt_am: eingabeZuText(f.zugestellt_am), notiz: f.notiz, ...zusatz };
        return this._ausfuehren("dexcom_lieferung", daten, d.meldung || "Lieferung eingetragen.");
      }
      const daten = { id: d.id, aktion: "speichern", art: f.art, modell: f.modell, notiz: f.notiz, zugestellt_am: eingabeZuText(f.zugestellt_am), ...zusatz };
      if (anz !== "") daten.anzahl = Number(anz);
      return this._ausfuehren("dexcom_lieferung", daten, d.meldung || "Lieferung korrigiert.", true);
    }

    async _fallAktion(aktion, meldung) {
      const d = this._dlg;
      const f = ((this._daten && this._daten.faelle) || []).find((x) => x.id === d.id) || d.e;
      if (f.quelle === "karte") {
        const map = { ersatz_erhalten: "ersatz_erhalten", erledigt: "erledigt", offen: "wieder_offen" };
        return this._ausfuehren("dexcom_reklamation", { sensor_id: f.sensor, aktion: map[aktion] }, meldung, true);
      }
      return this._ausfuehren("dexcom_fall", { fall_id: f.id, aktion }, meldung, true);
    }

    async _fallSpeichern() {
      const d = this._dlg;
      const f = ((this._daten && this._daten.faelle) || []).find((x) => x.id === d.id) || d.e;
      this._beschaeftigt(true);
      try {
        if (d.f.sensor !== undefined && (d.f.sensor || "") !== (f.sensor || "")) {
          const r = await this._dienst("dexcom_fall", { fall_id: f.id, aktion: "zuordnen", sensor_id: d.f.sensor || "", fall_datum: f.datum });
          if (r && r.ok === false) throw new Error(r.fehler);
        }
        if (d.f.notiz !== undefined && d.f.notiz !== (f.notiz || "")) {
          const r = await this._dienst("dexcom_fall", { fall_id: f.id, aktion: "notiz", notiz: d.f.notiz });
          if (r && r.ok === false) throw new Error(r.fehler);
        }
        const antwortAlt = f.antwort_korrigiert ? f.antwort || "keine" : "mail";
        if (d.f.antwort !== undefined && d.f.antwort !== antwortAlt) {
          const r = await this._dienst("dexcom_fall", { fall_id: f.id, aktion: "antwort", antwort: d.f.antwort });
          if (r && r.ok === false) throw new Error(r.fehler);
        }
        this._dialogZu();
        this._melden("Gespeichert.");
        this._laden();
      } catch (err) {
        this._dlgFehler(fehlerText(err));
      }
    }

    async _inventurSpeichern() {
      const f = this._dlg.f;
      const bestand = {};
      for (const mo of this._daten.modelle || []) {
        const v = String(f["inv_" + mo] ?? "").trim();
        if (v === "") continue;
        if (!/^\d+$/.test(v)) return this._dlgFehler(`Bestand ${mo}: bitte eine ganze Zahl.`);
        bestand[mo] = Number(v);
      }
      const txv = String(f.inv_tx ?? "").trim();
      if (txv !== "" && !/^\d+$/.test(txv)) return this._dlgFehler("Transmitter: bitte eine ganze Zahl.");
      this._beschaeftigt(true);
      try {
        const r = await this._dienst("dexcom_inventur", txv !== "" ? { bestand, transmitter: Number(txv) } : { bestand });
        if (!r || r.ok === false) throw new Error((r && r.fehler) || "fehlgeschlagen");
        await this._laden();
        if (this._dlg) {
          this._dlg.busy = false;
          this._dlg.inventur = false;
          this._dialogRender(false);
        }
        this._melden("Bestand übernommen.");
      } catch (err) {
        this._dlgFehler(fehlerText(err));
      }
      return undefined;
    }

    async _einstSpeichern() {
      const f = this._dlg.f;
      const laufzeit = {};
      for (const mo of this._daten.modelle || []) laufzeit[mo] = { tage: f["lz_" + mo + "_tage"], nachlauf_h: f["lz_" + mo + "_nach"] };
      const melden = {};
      for (const [k] of MELDEN) melden[k] = !!f["m_" + k];
      // eingetippt, aber nicht „Hinzufügen“ gedrückt: trotzdem übernehmen
      const gruende = Array.isArray(f.gruende) ? f.gruende.slice() : [];
      const offen = String(f.grund_neu || "").trim().replace(/\s+/g, " ");
      if (offen && !gruende.some((x) => x.toLowerCase() === offen.toLowerCase())) gruende.push(offen);
      const e = {
        laufzeit, melden, modell_lieferung: f.modell_lieferung, quartal_anzahl: f.quartal_anzahl, wechsel_vorlauf_h: f.wechsel_vorlauf_h,
        ersatz_tage: f.ersatz_tage, rezept_vorlauf_tage: f.rezept_vorlauf_tage, knapp_tage: f.knapp_tage, notify: f.notify, erkennung: !!f.erkennung,
        foto_tage: f.foto_tage, transmitter_tage: f.transmitter_tage, transmitter_je_lieferung: f.transmitter_je_lieferung,
        transmitter_vorlauf_tage: f.transmitter_vorlauf_tage, vorzeitig_ab_h: f.vorzeitig_ab_h, vorzeitig_gruende: gruende,
      };
      return this._ausfuehren("dexcom_einstellungen", { einstellungen: e }, "Einstellungen gespeichert.");
    }

    async _testPush() {
      this._beschaeftigt(true);
      try {
        const r = await this._dienst("dexcom_test_push", {});
        this._dlg.busy = false;
        this._dlg.fehler = r && r.ok ? "" : "Senden ging nicht – notify-Dienst prüfen.";
        this._dialogRender(false);
        if (r && r.ok) this._melden("Test-Benachrichtigung gesendet.");
      } catch (err) {
        this._dlgFehler(fehlerText(err));
      }
    }

    // Meldet dem animierten Knopf: true = geprüft, Text/false = Fehler, null = lief schon
    async _gmail(neu, ausDialog) {
      if (this._gmailLaeuft) return null;
      this._gmailLaeuft = true;
      if (ausDialog) this._beschaeftigt(true);
      this._render();
      try {
        const r = await this._dienst("dexcom_gmail", { neu: !!neu });
        if (r && r.ok === false) throw new Error(r.fehler || "Postfach nicht erreichbar");
        this._gmailLaeuft = false;
        if (ausDialog && this._dlg) {
          this._dlg.busy = false;
          this._dialogRender(false);
        }
        await this._laden();
        if (ausDialog && this._dlg) this._dialogRender(false);
        this._melden(gmailMeldung(r, this._tz(), heuteIn(this._tz())));
        return true;
      } catch (err) {
        this._gmailLaeuft = false;
        if (ausDialog && this._dlg) this._dlgFehler(fehlerText(err));
        else {
          this._fehler = "Mails: " + fehlerText(err);
          this._render();
        }
        return ausDialog ? false : fehlerText(err);
      }
    }
  }

  customElements.define("dexcom-karte", DexcomKarte);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "dexcom-karte",
    name: "Dexcom-Karte",
    description: "Dexcom-Sensoren: Bestand, aktueller Sensor, Lieferungen und Reklamationen (peBs Medikamente)",
  });
  console.info(`%c DEXCOM-KARTE %c ${DXK_VERSION} `, "background:#3f7fe0;color:#fff;border-radius:3px 0 0 3px", "background:#ddd;color:#000;border-radius:0 3px 3px 0");
}

// ------------------------------------------------------------------ Seitenleiste
// Eigene Seite „Dexcom“ (von der Integration angemeldet): Kopfzeile mit Menüknopf + Karte.
if (typeof HTMLElement !== "undefined" && typeof customElements !== "undefined") {
  class DexcomPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
  }

  set hass(hass) {
    this._hass = hass;
    this._zeichnen();
  }

  get hass() {
    return this._hass;
  }

  set narrow(narrow) {
    this._narrow = narrow;
    this._zeichnen();
  }

  set panel(panel) {
    this._panel = panel;
    this._zeichnen();
  }

  set route(route) {
    this._route = route;
  }

  _zeichnen() {
    if (!this._hass) return;
    if (!this._karte) {
      this.shadowRoot.innerHTML = `
        <style>
          :host { display: block; min-height: 100%; background: var(--primary-background-color); }
          .kopf {
            position: sticky; top: 0; z-index: 2;
            display: flex; align-items: center; gap: 4px;
            height: var(--header-height, 56px); padding: 0 16px 0 4px; box-sizing: border-box;
            background: var(--app-header-background-color, var(--primary-color));
            color: var(--app-header-text-color, var(--text-primary-color, #fff));
            border-bottom: var(--app-header-border-bottom, none);
            padding-top: env(safe-area-inset-top);
          }
          .kopf button {
            display: flex; align-items: center; justify-content: center;
            width: 48px; height: 48px; border: 0; border-radius: 50%;
            background: none; color: inherit; cursor: pointer;
          }
          .kopf button[hidden] { display: none; }
          .titel { font-size: 20px; font-weight: 400; margin-left: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
          .inhalt { padding: 8px; box-sizing: border-box; }
        </style>
        <div class="kopf">
          <button class="menue" title="Menü" aria-label="Menü"><ha-icon icon="mdi:menu"></ha-icon></button>
          <div class="titel"></div>
        </div>
        <div class="inhalt"></div>`;
      this.shadowRoot.querySelector(".menue").addEventListener("click", () => {
        this.dispatchEvent(new Event("hass-toggle-menu", { bubbles: true, composed: true }));
      });
      const karte = document.createElement("dexcom-karte");
      const cfg = (this._panel && this._panel.config && this._panel.config.karte) || {};
      karte.setConfig(cfg);
      this.shadowRoot.querySelector(".inhalt").appendChild(karte);
      this._karte = karte;
    }
    const menue = this.shadowRoot.querySelector(".menue");
    menue.hidden = !(this._narrow || this._hass.dockedSidebar === "always_hidden");
    const titel = (this._panel && this._panel.title) || "Dexcom";
    this.shadowRoot.querySelector(".titel").textContent = titel;
    this._karte.hass = this._hass;
  }
}

  if (!customElements.get("dexcom-panel")) {
    customElements.define("dexcom-panel", DexcomPanel);
  }
}
