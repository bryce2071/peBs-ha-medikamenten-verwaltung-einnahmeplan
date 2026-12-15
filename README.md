# peBs Medikamente für Home Assistant

Vorrat an **Medikamenten und Diabetesbedarf** – Tabletten, Insulin, Teststreifen, CGM-Sensoren, Infusionssets,
Reservoirs, Pen-Nadeln, Lanzetten … – **je Person getrennt**, mit **Einnahmeplan**, „**reicht bis**“ und
„**nachbestellen ab**“. Zur Einnahmezeit bucht die Integration die Menge ab und schickt eine Push-Nachricht mit
**Genommen**, **Nicht genommen** und **Später**; „Nicht genommen“ bucht zurück, damit die Stückzahl stimmt.
Insulin kann direkt aus einem Sensor kommen (z. B. Insulin pro Tag aus der Pumpen-App), Sensoren und Infusionssets
werden alle paar Tage gewechselt, Teststreifen fest pro Tag verbraucht. **Eingelöste Rezepte** aus dem peBs Assistenten
buchen sich selbst in den Bestand, und eine **Packung** lässt sich über den Code auf der Schachtel erfassen (PZN,
Verfall, Charge – dieselbe Packung nur einmal).

*English: Stock of medication and diabetes supplies (tablets, insulin, test strips, CGM sensors, infusion sets,
pen needles …) per person – the same item for two people is two separate stocks, never added up. Intake schedule with
push reminders (Taken / Not taken / Later; “not taken” puts the dose back into stock), fixed daily use, changes every
few days, consumption from a Home Assistant sensor (e.g. insulin per day) or as needed. Shows how long the stock lasts
and when to reorder, with push notifications. Redeemed German e-prescriptions from peBs Assistent are booked into stock
automatically; packs can be scanned (securPharm Data Matrix: PZN, expiry, batch, serial number). German user
interface.*

## Funktionen

- **Je Person ein eigener Bestand.** Nimmt jemand anderes dasselbe Mittel, ist das ein eigener Artikel („Für andere
  Person“ kopiert Plan und Angaben, der Bestand beginnt bei 0). Bestände werden nie zusammengezählt; die Karte
  filtert nach Person. Personen sind die Personen aus Home Assistant.
- **Kategorien**: Medikament, Insulin, Teststreifen, CGM-Sensor, Infusionsset, Reservoir / Ampulle,
  Pen-Nadeln / Kanülen, Lanzetten, Pflaster / Fixierung, Sonstiges – mit passender Einheit (Tabletten, IE, Streifen,
  Sensoren, Sets …) und Packungsgröße.
- **Verbrauch** je Artikel:
  - **Einnahmeplan**: Uhrzeiten mit Menge (auch ½), Wochentage, optional von–bis (Kur, Antibiotikum). Zur Einnahmezeit
    wird abgebucht (Annahme: genommen).
  - **Fest pro Tag** (z. B. 6 Teststreifen) – abgebucht zu Beginn jedes Tages.
  - **Wechsel alle paar Tage** (Sensor alle 10 Tage, Infusionsset alle 3 Tage) – automatisch beim fälligen Wechsel
    oder von Hand („Gewechselt“; war der Wechsel schon automatisch gebucht, wird nur bestätigt). Optional zählt das
    Ende des aktuellen Sensors aus einem Zeitstempel-Sensor (z. B. `sensor.dexcom_sensor_ende`).
  - **Aus einem Sensor**: Tagesmenge (beginnt täglich bei 0) oder Durchschnitt pro Tag, plus Zuschlag in Prozent für
    Füllen, Priming und Verwurf – abgebucht nach Tagesende.
  - **Nach Bedarf**: nur von Hand („Verbraucht“); die Reichweite wird aus dem Verlauf geschätzt, ein Mindestbestand
    löst „nachbestellen“ aus.
- **Reichweite**: „reicht bis“ (beim Plan genau nach Uhrzeiten und Wochentagen), „nachbestellen ab“ (Vorlauf,
  Standard 14 Tage, je Artikel änderbar), Stand **nachbestellen**, **knapp** (Standard ≤ 5 Tage) oder **leer**.
  „Ist bestellt“ stoppt die Erinnerung bis zum nächsten Zugang. Verfallsdaten unter 60 Tagen stehen am Artikel.
- **Push-Nachrichten** (Home-Assistant-App, andere Benachrichtigungsdienste ohne Knöpfe):
  - zur Einnahmezeit: eine Nachricht je Uhrzeit und Person – **Genommen** / **Nicht genommen** (bei mehreren:
    „Alle genommen“ und „Auswählen …“) / **In 15 Min.**; in der Karte bestätigt, verschwindet sie vom Handy;
  - Wechsel fällig: **Gewechselt** / Öffnen;
  - nachbestellen, knapp, leer: höchstens einmal je Stufe, nicht in der Ruhezeit, mit **Ist bestellt**.
- **Bestand buchen**: Zugang (Packungen × Packungsgröße oder Menge, mit Verfall), Gezählt (genaue Zahl – die Differenz
  wird gebucht), Verbraucht, Wechsel. Buchungen von Hand lassen sich 7 Tage lang zurücknehmen. Der Verlauf zeigt alle
  Buchungen der letzten 400 Tage.
- **Rezepte** (mit [peBs Assistent](https://github.com/bryce2071/peBs-Assistent) ab 1.40.0): Wird ein Rezept dort als
  eingelöst markiert, ruft der Assistent den Dienst `pebs_medikamente.rezept` auf. Passt es sicher zu einem Artikel
  (PZN, oder Name mit gleicher Stärke – bei „für …“ der Person mit diesem Vornamen) und ist die Menge klar
  („3 x 100 St“, „N3“ = eine Packung, „5x3 ml“ = 1500 IE bei U100), wird gebucht; sonst steht es in der Karte unter
  „Rezept zuordnen“. Wird das Rezept wieder geöffnet, wird der Zugang zurückgenommen. Offene Rezepte aus dem
  Assistenten stehen beim passenden Artikel („Rezept liegt vor“).
- **Packung scannen**: Foto vom quadratischen Code (securPharm-Data-Matrix, IFA- und GS1-Format) oder PZN eintippen.
  Gelesen werden PZN, Verfall, Charge und Seriennummer; mit Seriennummer lässt sich dieselbe Packung nur einmal buchen.
  Der Code wird im Gerät gelesen (BarcodeDetector über https, sonst ein eigener Leser ohne fremde Bibliotheken).
- **Claude nachschlagen** (mit peBs Assistent): Claude sucht Packungsgröße, Wirkstoff, Stärke und Anwendungsgebiet;
  „Angaben übernehmen“ trägt sie beim Artikel ein. Unter jedem Artikel außerdem der Baustein „Weitergeben“ (Kopieren,
  Teilen, Als Aufgabe, Claude fragen) wie in allen peBs-Karten.
- **Bestand aus Sensor**: Ein Artikel kann seinen Bestand aus einer anderen Integration lesen – etwa die CGM-Sensoren
  aus peBs Dexcom Sensorbestand (`sensor.dexcom_bestand`). Dann zeigt die Karte ihn nur an.
- **Karte** `custom:pebs-medikamente-karte` (wird automatisch geladen) und eigene Seite **Medikamente** in der
  Seitenleiste. Reiter Heute, Bestand, Nachbestellen, Verlauf, Einstellungen – jeweils mit zugeklappter Erklärung
  „So funktioniert's“.

## Voraussetzungen

- Home Assistant 2025.6 oder neuer.
- Für Push mit Knöpfen: die Home-Assistant-App auf dem Handy (`notify.mobile_app_…`).
- Optional: [peBs Assistent](https://github.com/bryce2071/peBs-Assistent) für Rezepte und „Claude nachschlagen“.

## Installation

1. Im Marketplace (HACS) dieses Repository als benutzerdefiniertes Repository vom Typ „Integration“ hinzufügen,
   **peBs Medikamente** herunterladen und Home Assistant neu starten.
2. Einstellungen → Geräte & Dienste → Integration hinzufügen → **peBs Medikamente** (Seitenleiste ja/nein).
3. In der Karte unter **Einstellungen** das Handy für Erinnerungen wählen und „Test-Push senden“.
4. Artikel anlegen („+ Artikel“), Person, Kategorie, Bestand und Verbrauch eintragen.

## Karte

```yaml
type: custom:pebs-medikamente-karte
tab: heute          # optional: heute | bestand | nachbestellen | verlauf | einstellungen
person: person.max  # optional: nur diese Person
titel: Medikamente  # optional
```

Ein Link mit `?pebs_med=heute` (bzw. `bestand`, `nachbestellen`, …) öffnet den Reiter – so öffnet ein Tipp auf eine
Push-Nachricht gleich die passende Stelle.

## Sensoren

| Sensor | Zustand | Attribute (nicht im Verlauf gespeichert) |
|---|---|---|
| `sensor.pebs_medikamente_nachbestellen` | Artikel mit nachbestellen, knapp oder leer | `knapp`, `artikel` (Name, Person, Stand, reicht bis, bestellt) |
| `sensor.pebs_medikamente_naechste_einnahme` | Zeitpunkt der nächsten Einnahme | `unbestaetigt`, `heute` (Uhrzeit, Name, Person, Status) |
| `sensor.pebs_medikamente_zu_pruefen` | eingelöste Rezepte zum Zuordnen | – |

## Dienste

| Dienst | Wofür |
|---|---|
| `artikel` | anlegen, aendern, kopieren (für andere Person), pausieren, fortsetzen, antwort (Angaben aus Claudes Antwort), entfernen |
| `buchen` | zugang (menge oder packungen, verfall, charge, seriennummer, pzn), verbraucht, bestand (gezählt), korrektur |
| `einnahme` | key, keys oder gruppe; status genommen, nicht, zuruecksetzen, spaeter |
| `wechsel` | Wechsel eintragen (bestätigt einen schon automatisch gebuchten) |
| `bestellt` | Artikel als bestellt markieren bzw. nicht mehr |
| `rezept` | für peBs Assistent: id, status (eingeloest, offen), medikament, menge, fuer, pzn – Antwort `gebucht`, `text` |
| `pruefen` | Rezept zuordnen: buchen (artikel, menge) oder verwerfen |
| `scan` | Code einer Packung auswerten → `code` (pzn, verfall, charge, seriennummer), `treffer`, `doppelt` |
| `rueckgaengig` | Buchung von Hand der letzten 7 Tage zurücknehmen |
| `einstellungen` | notify, push_einnahme, push_nachbestellen, push_wechsel, ruhe_von, ruhe_bis, vorlauf, knapp, spaeter_min, link, nur_admins |
| `test_push` | Test-Nachricht an die gewählten Handys |
| `liste` | alle Artikel mit Bestand, Reichweite und Stand (für Automationen) |

Verbrauch im Dienst `artikel` (Feld `verbrauch`):

```yaml
verbrauch: {art: plan, plan: [{zeit: "08:00", menge: 1}, {zeit: "20:00", menge: 0.5, tage: [0, 2, 4]}]}
verbrauch: {art: taeglich, menge: 6}
verbrauch: {art: intervall, tage: 3, menge: 1, automatisch: true, ende_entity: ""}
verbrauch: {art: sensor, entity: sensor.insulin_pro_tag, modus: schnitt, zuschlag: 10}
verbrauch: {art: bedarf}
```

## Datenschutz

- Alles bleibt in Home Assistant (`.storage/pebs_medikamente`); nichts geht an fremde Dienste. Nur „Claude
  nachschlagen“ schickt Name, Kategorie, Einheit, Packungsgröße, PZN, Wirkstoff und Stärke des Artikels an den
  peBs Assistenten (ohne Person).
- Namen von Medikamenten stehen in den Sensoren nur in Attributen, die nicht in den Verlauf geschrieben werden.
- Die Diagnose enthält nur Zahlen (je Kategorie, Verbrauchsart, Buchungsart) – keine Namen von Medikamenten, Personen
  oder Handys.
- Auf Wunsch sehen nur Administratoren Karte und Daten (Einstellungen › Zugriff). Automationen und andere
  peBs-Integrationen dürfen weiter buchen.

## Lizenz

MIT
