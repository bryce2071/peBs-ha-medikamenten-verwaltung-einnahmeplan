# peBs Medikamente für Home Assistant

Vorrat an **Medikamenten und Diabetesbedarf** – Tabletten, Insulin, Teststreifen, CGM-Sensoren, Infusionssets,
Reservoirs, Pen-Nadeln, Lanzetten … – **je Person getrennt**, mit **Einnahmeplan**, „**reicht bis**“ und
„**nachbestellen ab**“. Zur Einnahmezeit bucht die Integration die Menge ab und schickt eine Push-Nachricht mit
**Genommen**, **Nicht genommen** und **Später**; „Nicht genommen“ bucht zurück, damit die Stückzahl stimmt.
Insulin kann direkt aus einem Sensor kommen (z. B. Insulin pro Tag aus der Pumpen-App), Sensoren und Infusionssets
werden alle paar Tage gewechselt, Teststreifen fest pro Tag verbraucht. **Eingelöste Rezepte** aus dem peBs Assistenten
buchen sich selbst in den Bestand, und eine **Packung** lässt sich über den Code auf der Schachtel erfassen (PZN,
Verfall, Charge – dieselbe Packung nur einmal). Ab 1.1.0 gehört auch die **Dexcom-Sensorverwaltung** dazu (früher
die eigene Integration peBs Dexcom Sensorbestand): Sensoren, Lieferungen aus den Mails, Transmitter und Reklamationen.

*English: Stock of medication and diabetes supplies (tablets, insulin, test strips, CGM sensors, infusion sets,
pen needles …) per person – the same item for two people is two separate stocks, never added up. Intake schedule with
push reminders (Taken / Not taken / Later; “not taken” puts the dose back into stock), fixed daily use, changes every
few days, consumption from a Home Assistant sensor (e.g. insulin per day) or as needed. Shows how long the stock lasts
and when to reorder, with push notifications. Redeemed German e-prescriptions from peBs Assistent are booked into stock
automatically; packs can be scanned (securPharm Data Matrix: PZN, expiry, batch, serial number). Since 1.1.0 it also
contains the Dexcom sensor management formerly published as peBs Dexcom Sensorbestand. German user interface.*

Alle Einstellungen der Karte lassen sich ab 1.34.0 im Karten-Editor von Home Assistant in Feldern ändern.

Ab 1.41.0 ist jede Zeile im Verlauf änderbar: antippen, Tag und Uhrzeit, Menge, Status (genommen / nicht genommen), Grund oder Notiz berichtigen oder den Eintrag löschen. Der Bestand folgt der Menge; was danach gezählt wurde, bleibt. Ein Verbrauch lässt sich mit einem Tipp zu einem Wechsel legen (Dienst `pebs_medikamente.eintrag_aendern`).

Ab 1.35.0 lässt sich die Zeit eines Wechsels (Infusionsset, Reservoir, Sensor …) nachträglich berichtigen: „Gewechselt um …“ im Reiter „Heute“, im Verlauf die Zeile antippen – der Bestand bleibt dabei unverändert. Mit „Wechsel aus Sensor“ am Artikel trägt sich ein Wechsel von selbst ein, sobald ein Zeitstempel-Sensor ihn meldet (Dienst `pebs_medikamente.wechsel_aendern`).

Ab 1.36.0 gibt es den Verbrauch „Mit jedem Wechsel eines anderen Artikels“: Jeder Reservoirwechsel bucht z. B. 3 ml Insulin ab, ein Flaschenrest, der für keine Füllung mehr reicht, wird mit abgezogen.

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
  - unbeantwortet (ab 1.14.0): noch einmal alle 10 Minuten, höchstens 60 Minuten lang, ab der 2. Wiederholung als Alarm
    in Wecker-Lautstärke (Android, auch bei stummem Handy; „Nicht stören“ kann ihn zurückhalten). Schluss bei einer
    Antwort oder der spätesten Uhrzeit („Vor dem Schlafen“). Abstand, Dauer und Alarm sind einstellbar;
  - eigener Ton: Einnahmen im Android-Kanal „Medikamente“, Nachbestellen und Wechsel in „Medikamente Vorrat“;
  - Wechsel fällig: **Gewechselt** / Öffnen;
  - nachbestellen, knapp, leer: höchstens einmal je Stufe, nicht in der Ruhezeit, mit **Ist bestellt**.
- **Bestand buchen**: Zugang (Packungen × Packungsgröße oder Menge, mit Verfall), Gezählt (genaue Zahl – die Differenz
  wird gebucht), Verbraucht, Wechsel. Jede Buchung lässt sich im Verlauf ändern oder löschen. Der Verlauf zeigt alle
  Buchungen der letzten 400 Tage.
- **Rezepte** (mit [peBs Assistent](https://github.com/bryce2071/peBs-ha-assistent) ab 1.40.0): Wird ein Rezept dort als
  eingelöst markiert, ruft der Assistent den Dienst `pebs_medikamente.rezept` auf. Passt es sicher zu einem Artikel
  (PZN, oder Name mit gleicher Stärke – bei „für …“ der Person mit diesem Vornamen) und ist die Menge klar
  („3 x 100 St“, „N3“ = eine Packung, „5x3 ml“ = 1500 IE bei U100), wird gebucht; sonst steht es in der Karte unter
  „Rezept zuordnen“. Wird das Rezept wieder geöffnet, wird der Zugang zurückgenommen. Offene Rezepte aus dem
  Assistenten stehen beim passenden Artikel („Rezept liegt vor“).
- **Packung scannen**: Foto vom quadratischen Code (securPharm-Data-Matrix, IFA- und GS1-Format) oder PZN eintippen.
  Gelesen werden PZN, Verfall, Charge und Seriennummer; mit Seriennummer lässt sich dieselbe Packung nur einmal buchen.
  Der Code wird im Gerät gelesen (BarcodeDetector über https, sonst ein eigener Leser ohne fremde Bibliotheken).
- **Neuer Artikel nur mit PZN** (ab 1.4.0, mit peBs Assistent ab 1.76.0): „+ Artikel“, PZN eintragen, speichern. Claude
  schlägt Bezeichnung, Kategorie, Packungsgröße, Wirkstoff, Stärke und Anwendungsgebiet im Internet nach; der Assistent
  gibt die Antwort an `pebs_medikamente.claude_antwort`, und die Angaben tragen sich selbst ein. Ohne Angabe zählt eine
  volle Packung als Bestand. Übernommen wird nur, wenn die Antwort dieselbe PZN nennt; danach steht „bitte prüfen“ am
  Artikel. Den Einnahmeplan trägt man selbst ein. Noch einmal: Dienst `artikel` mit `aktion: nachschlagen`.
- **EAN** (ab 1.8.0): geht genauso wie die PZN – für Nahrungsergänzung und anderes ohne PZN.
- **Packungsfotos** (ab 1.4.0, mit peBs Assistent ab 1.76.0): Fotos von Packungen und Etiketten im Assistenten hochladen.
  Claude liest Name, Inhalt, Haltbarkeit, Charge und PZN; der Assistent gibt sie an `pebs_medikamente.packung` weiter. Dort
  wird daraus ein Vorschlag unter „Zu entscheiden“ (Dienste `assistent_offen`, `assistent_entscheiden`): zum passenden
  Artikel buchen (PZN, gemerkte GTIN/REF oder Name mit gleicher Stärke und Größe) oder neu anlegen – mit Person, Menge,
  Haltbarkeit und Einnahme. Mehrere Fotos derselben Packung innerhalb einer Stunde werden ein Vorschlag. Kam in den letzten
  14 Tagen schon ein Zugang dazu, steht das dabei. Gebucht wird erst nach Bestätigung.
- **Dexcom-Etiketten** (ab 1.16.0): Läuft der Dexcom-Teil, wird aus dem Foto eines Dexcom-Etiketts kein Artikel. Die Angaben
  tragen sich von selbst bei dem Sensor ein, der bis zu 24 Stunden vor oder nach dem Foto gesetzt wurde (nur leere Felder,
  der Bestand bleibt gleich); vor dem Setzen wartet das Foto. Passt kein Sensor, fragt „Zu entscheiden“ nach dem Sensor.
  Ein Transmitter-Etikett geht über die Seriennummer an den Transmitter. Zurücknehmen lässt es sich im Assistenten.
- **Claude nachschlagen** (mit peBs Assistent): Claude sucht Packungsgröße, Wirkstoff, Stärke und Anwendungsgebiet;
  „Angaben übernehmen“ trägt sie beim Artikel ein. Unter jedem Artikel außerdem der Baustein „Weitergeben“ (Kopieren,
  Teilen, Als Aufgabe, Claude fragen) wie in allen peBs-Karten.
- **Bestand aus Sensor**: Ein Artikel kann seinen Bestand aus einer anderen Integration lesen – etwa die
  Dexcom-Sensoren (`sensor.dexcom_bestand`). Dann zeigt die Karte ihn nur an; gebucht wird dort.
- **Dexcom-Sensoren** (ab 1.1.0, früher die Integration
  [peBs Dexcom Sensorbestand](https://github.com/bryce2071/peBs-ha-dexcom-lieferungen-mailauswertung)):
  Bestand je Modell, aktueller Sensor mit Restzeit, Sensorwechsel per Etikett-Foto oder aus der CGM-Integration,
  Lieferungen, Versand und DHL aus den Mails (eigenes Postfach oder über den peBs Assistenten), G6-Transmitter,
  Reklamationen und vorzeitig beendete Sensoren. Reiter **CGM** in der Karte, dazu wie bisher die Karte
  `custom:dexcom-karte`, die Seite **Dexcom** in der Seitenleiste und die Sensoren `sensor.dexcom_bestand`,
  `sensor.dexcom_sensor_ende` und `sensor.dexcom_lieferung`. Siehe [Umzug von peBs Dexcom Sensorbestand](#umzug-von-pebs-dexcom-sensorbestand).
- **Einnahmeplan** (ab 1.5.0): Reiter mit dem ganzen Plan je Person – morgens, mittags, nachmittags, abends, nachts, mit
  Wochentagen und Notiz, darunter zugeklappt alles ohne feste Uhrzeit und Pausiertes; als Text zum Kopieren und Teilen. Ab 1.6.0 Umschalter
  Alle Tage, Mo–Fr und Wochenende: Uhrzeit antippen und nur für diese Tage ändern.
- **Urlaubszeiten** (ab 1.17.0): befristet andere Uhrzeiten je Tageszeit und Person, z. B. morgens 10:00 und mittags
  16:00 – bis zu einem Datum oder für die nächsten x Tage, danach gilt von selbst wieder der normale Plan. Optional mit
  späterer Schlafenszeit für die Abstandsregeln. Der Beginn darf zurückliegen (ab 1.17.1), Vergangenes bleibt unverändert. Auch als Dienst `pebs_medikamente.urlaub`.
- **Nicht bestandsgeführt** (ab 1.20.0): Artikel, die nur in der Liste stehen sollen. Knopf „Nicht bestandsgeführt“ am
  aufgeklappten Artikel oder Haken unter „Bearbeiten“ (auch beim Anlegen; Dienst `artikel` mit `ohne_bestand`). Dann
  gibt es keine Zahl, kein „Zugang“, „Gezählt“ und „Verbraucht“, nichts wird abgebucht, nichts zum Nachbestellen
  gemeldet. Einnahmeplan, Erinnerungen und „Gewechselt“ laufen weiter. „Bestand wieder führen“ stellt alles zurück: Der
  alte Bestand ist noch da, für die Zeit dazwischen wird nichts nachgebucht.
- **Packungen und Flaschen statt Milliliter** (ab 1.22.0): Besteht eine Packung aus mehreren Teilen (z. B. 5 Flaschen zu
  je 10 ml), steht das unter „Bearbeiten“ bei „Packung besteht aus“ (Anzahl, Name, Inhalt je Teil). „Zugang“ und
  „Gezählt“ fragen dann nach Packungen und Flaschen – 3 Packungen = 15 Flaschen = 150 ml –, auch gemischt und mit einem
  Rest für Angebrochenes. Bestand und Abbuchen bleiben in der Einheit des Artikels; unter der Zahl steht, wie viele
  Flaschen das sind. Dienste: `artikel` mit `teil`, `teil_name`, `teile_je_packung`; `buchen` mit `teile`.
- **Gruppen zum Auf- und Zuklappen** (ab 1.7.0): im Bestand Medikamente, Hilfsmittel & Zubehör und Pausiert, im
  Einnahmeplan „Ohne feste Uhrzeit“ und Pausiert. „Als Standard“ merkt je Benutzer, ob eine Gruppe offen oder zu ist.
- **Uhrzeit der Einnahme** (ab 1.9.0): „Jetzt genommen“, „Genommen um …“ (mit Uhrzeitfeld), „Um 08:00 genommen“ (wie
  geplant) oder „Nicht genommen“ – je Medikament oder für alle einer Uhrzeit gemeinsam.
- **Grund der Einnahme** (ab 1.9.0): für vorübergehende Medikamente (Antibiotikum, Schmerzmittel), bisherige Gründe
  stehen zur Auswahl. „Eingenommen“ trägt Medikamente nach Bedarf mit Zeitpunkt und Grund ein.
- **Abstandsregeln** (ab 1.10.0): je Artikel „Mindestabstand“ (Stunden nach der vorigen Einnahme desselben Wirkstoffs bei
  derselben Person, auch andere Stärke) und „Vor dem Schlafen“ (Stunden vor der Schlafenszeit aus den Einstellungen).
  Gerechnet wird mit der tatsächlichen Uhrzeit. Die Einnahme rückt an dem Tag nach hinten, Nachricht und Abbuchung kommen
  erst dann. Wäre es zu spät, wird **auslassen empfohlen** und nichts abgebucht, bis man „Trotzdem genommen“ antippt.
  Für die Startseite: Zeile `custom:pebs-medikamente-hinweis` (auch in einer Entitäten-Karte), sichtbar machen mit
  `sensor.pebs_medikamente_einnahme_hinweise` über 0. Eine Empfehlung nach eigenen Vorgaben, kein ärztlicher Rat.
- **Verlauf › Einnahmen** (ab 1.9.0): was wann genommen wurde, geplant und tatsächlich, dazu die Zeiträume je Grund –
  gespeichert für rund drei Jahre.
- **Karte** `custom:pebs-medikamente-karte` (wird automatisch geladen) und eigene Seite **Medikamente** in der
  Seitenleiste. Reiter Heute, Einnahmeplan, Bestand, Sensoren (mit Dexcom), Nachbestellen, Verlauf, Einstellungen – jeweils mit
  zugeklappter Erklärung „So funktioniert's“.

## Voraussetzungen

- Home Assistant 2025.6 oder neuer.
- Für Push mit Knöpfen: die Home-Assistant-App auf dem Handy (`notify.mobile_app_…`).
- Optional: [peBs Assistent](https://github.com/bryce2071/peBs-ha-assistent) für Rezepte und „Claude nachschlagen“.

## Installation

1. Im Marketplace (HACS) dieses Repository als benutzerdefiniertes Repository vom Typ „Integration“ hinzufügen,
   **peBs Medikamente** herunterladen und Home Assistant neu starten.
2. Einstellungen → Geräte & Dienste → Integration hinzufügen → **peBs Medikamente** (Seitenleiste ja/nein).
3. In der Karte unter **Einstellungen** das Handy für Erinnerungen wählen und „Test-Push senden“.
4. Artikel anlegen („+ Artikel“), Person, Kategorie, Bestand und Verbrauch eintragen.
5. Optional Dexcom: Einstellungen → Geräte & Dienste → peBs Medikamente → Konfigurieren → **Dexcom** – einschalten,
   Postfach (oder „Über den peBs Assistenten“), Sensorende der CGM-Integration, Handy und Seite „Dexcom“ wählen.

## Umzug von peBs Dexcom Sensorbestand

1. peBs Medikamente ab 1.1.0 installieren und Home Assistant neu starten. Solange peBs Dexcom Sensorbestand
   eingerichtet ist, **übernimmt** peBs Medikamente nur dessen Einstellungen (Postfach, Sensorende, Transmitter,
   Seitenleiste, Link) und **wartet** – nichts läuft doppelt.
2. Unter Einstellungen → Geräte & Dienste den Eintrag **peBs Dexcom Sensorbestand** entfernen. Die Daten im Ordner
   `/config/dexcom/` bleiben dabei liegen. peBs Medikamente lädt sich sofort neu und übernimmt mit denselben Daten,
   denselben Sensor-IDs (`sensor.dexcom_bestand` …), derselben Karte `custom:dexcom-karte` und der Seite „Dexcom“.
3. Die Seite im Browser bzw. in der App einmal neu laden. Danach kann das alte Repository im Marketplace entfernt
   werden. Automationen rufen statt `dexcom_bestand.<dienst>` jetzt `pebs_medikamente.dexcom_<dienst>` auf.

## Karte

```yaml
type: custom:pebs-medikamente-karte
tab: heute          # optional: heute | plan | bestand | nachbestellen | verlauf | einstellungen
person: person.max  # optional: nur diese Person
titel: Medikamente  # optional
```

Ein Link mit `?pebs_med=heute` (bzw. `plan`, `bestand`, `sensoren`, `nachbestellen`, …) öffnet den Reiter – so öffnet ein Tipp
auf eine Push-Nachricht gleich die passende Stelle; `?dexcom_frage=<Sensor>` (Link der Dexcom-Meldung zu einem
vorzeitig beendeten Sensor) öffnet den Reiter Sensoren mit der Frage.

```yaml
type: custom:dexcom-karte  # die Dexcom-Karte allein, wie früher
tab: sensoren              # optional: sensoren | lieferungen | reklamationen
```

## Sensoren

| Sensor | Zustand | Attribute (nicht im Verlauf gespeichert) |
|---|---|---|
| `sensor.pebs_medikamente_nachbestellen` | Artikel mit nachbestellen, knapp oder leer | `knapp`, `artikel` (Name, Person, Stand, reicht bis, bestellt) |
| `sensor.pebs_medikamente_naechste_einnahme` | Zeitpunkt der nächsten Einnahme | `unbestaetigt`, `heute` (Uhrzeit, Name, Person, Status) |
| `sensor.pebs_medikamente_einnahme_hinweise` | Anzahl verschobener oder nicht empfohlener Einnahmen heute | `hinweise` (key, name, person, art, zeit, ab, text) |
| `sensor.pebs_medikamente_zu_pruefen` | eingelöste Rezepte zum Zuordnen | – |
| `sensor.dexcom_bestand` | Dexcom-Sensoren im Haus | `je_modell`, `reicht_bis`, `lieferung`, `offene_reklamationen`, `transmitter` …; `version` zählt jede Änderung |
| `sensor.dexcom_sensor_ende` | Ende des aktuellen Sensors (Zeitstempel) | `modell`, `gesetzt`, `status`, `tag` |
| `sensor.dexcom_lieferung` | nächste Lieferung (–, angekündigt, überfällig, versendet, unterwegs, kommt heute …) | `text` |

Die drei Dexcom-Sensoren gibt es nur, wenn der Dexcom-Teil läuft.

## Dienste

| Dienst | Wofür |
|---|---|
| `artikel` | anlegen, aendern, kopieren (für andere Person), pausieren, fortsetzen, antwort (Angaben aus Claudes Antwort), entfernen |
| `buchen` | zugang (menge oder packungen, verfall, charge, seriennummer, pzn), verbraucht (mit um, grund = Einnahme nach Bedarf), bestand (gezählt), korrektur |
| `einnahme` | key, keys oder gruppe; status genommen, nicht, zuruecksetzen, spaeter; um = jetzt, HH:MM oder Zeitpunkt |
| `wechsel` | Wechsel eintragen (bestätigt einen schon automatisch gebuchten) |
| `bestellt` | Artikel als bestellt markieren bzw. nicht mehr |
| `rezept` | für peBs Assistent: id, status (eingeloest, offen), medikament, menge, fuer, pzn – Antwort `gebucht`, `text` |
| `pruefen` | Rezept zuordnen: buchen (artikel, menge) oder verwerfen |
| `scan` | Code einer Packung auswerten → `code` (pzn, verfall, charge, seriennummer), `treffer`, `doppelt` |
| `rueckgaengig` | Buchung von Hand der letzten 7 Tage zurücknehmen |
| `einstellungen` | notify, push_einnahme, push_nachbestellen, push_wechsel, ruhe_von, ruhe_bis, vorlauf, knapp, spaeter_min, wdh_an, wdh_min, wdh_dauer, wdh_alarm_ab (0 = nie), link, nur_admins, grund_weg (Grund aus der Auswahlliste nehmen) |
| `test_push` | Test-Nachricht an die gewählten Handys (alarm: als lauter Alarm) |
| `liste` | alle Artikel mit Bestand, Reichweite und Stand (für Automationen) |
| `protokoll` | Einnahmen mit geplanter und tatsächlicher Uhrzeit und Grund (tage, artikel, person) → `eintraege`, `anlaesse` |
| `dexcom_*` | nur, wenn der Dexcom-Teil läuft – die Dienste der früheren Integration peBs Dexcom Sensorbestand mit gleichen Feldern und Antworten: `dexcom_liste`, `dexcom_sensor`, `dexcom_foto`, `dexcom_reklamation`, `dexcom_vorzeitig`, `dexcom_fall`, `dexcom_lieferung`, `dexcom_loeschen`, `dexcom_inventur`, `dexcom_transmitter`, `dexcom_rezept`, `dexcom_einstellungen`, `dexcom_gmail`, `dexcom_pruefen`, `dexcom_test_push`, `dexcom_mails`, `dexcom_mails_uebernehmen` (für den peBs Assistenten) |

Verbrauch im Dienst `artikel` (Feld `verbrauch`):

```yaml
verbrauch: {art: plan, plan: [{zeit: "08:00", menge: 1}, {zeit: "20:00", menge: 0.5, tage: [0, 2, 4]}]}
verbrauch: {art: taeglich, menge: 6}
verbrauch: {art: intervall, tage: 3, menge: 1, automatisch: true, ende_entity: ""}
verbrauch: {art: sensor, entity: sensor.insulin_pro_tag, modus: schnitt, zuschlag: 10}
verbrauch: {art: bedarf}
```

## Datenschutz

- Alles bleibt in Home Assistant (`.storage/pebs_medikamente`, Dexcom in `/config/dexcom/`); nichts geht an fremde
  Dienste. Das Postfach wird nur gelesen (nichts als gelesen markiert, verschoben oder gelöscht). Nur „Claude
  nachschlagen“ schickt Name, Kategorie, Einheit, Packungsgröße, PZN, Wirkstoff und Stärke des Artikels an den
  peBs Assistenten (ohne Person).
- Namen von Medikamenten stehen in den Sensoren nur in Attributen, die nicht in den Verlauf geschrieben werden.
- Die Diagnose enthält nur Zahlen (je Kategorie, Verbrauchsart, Buchungsart) – keine Namen von Medikamenten, Personen
  oder Handys.
- Auf Wunsch sehen nur Administratoren Karte und Daten (Einstellungen › Zugriff). Automationen und andere
  peBs-Integrationen dürfen weiter buchen.

## Lizenz

MIT

## Neu in 1.23

- **Verlauf › Einnahmen & Verbrauch:** Neben den Einnahmen steht jetzt auch der Verbrauch der Verbrauchsartikel – Wechsel
  (Infusionsset, Reservoir, Sensor) mit Uhrzeit, Insulin je Tag (aus dem Sensor), Tagesmengen, „Verbraucht“ von Hand und
  gesetzte Dexcom-Sensoren. Filter „Alles / Einnahmen / Verbrauch & Wechsel“. Der Verbrauch bleibt rund 3 Jahre gespeichert.
- **Bestand:** Suchfeld und Sortierung innerhalb der Gruppen – „Reicht bis“ (Vorgabe: oben steht, was als Nächstes ausgeht),
  „Name A bis Z“, „Neu angelegt zuerst“, „Zuletzt Bestand hinzugefügt“.

## Haftungsausschluss

Privates Hobbyprojekt – kostenlos und ohne Gewähr. Die Nutzung erfolgt auf eigene Gefahr; prüfe Ergebnisse und
Einstellungen selbst, bevor du dich darauf verlässt. Kein Medizinprodukt und keine ärztliche oder pharmazeutische Beratung –
Einnahmen, Vorrat und Erinnerungen bitte selbst im Blick behalten.

*Private hobby project, provided free of charge and without any warranty – use at your own risk.*
