# Hinweise für Claude

**Erster Schritt bei jeder Änderung** (Regel des Nutzers vom 2.1.2027): die Prüfliste durchgehen – `docs/pruefliste.md` im Repo
peBs-ha-assistent. Sind alle festen Regeln in dieser Karte enthalten und richtig umgesetzt, und stimmen die Hilfetexte hinter dem
Fragezeichen noch? Was fehlt oder falsch ist, gleich mit ändern und ihm danach sagen. Schnellprüfung (zeigt nur Abweichungen):
`python werkzeuge/karten_pruefen.py <Repo-Ordner>` im Repo peBs-ha-assistent.

## Versionsnummern und Releases

- Jede Änderung an `custom_components/` bekommt eine neue Versionsnummer `x.y.z`: Fehlerbehebung → z, neue Funktion → y, große Umstellung → x.
- Die Nummer steht an diesen Stellen und muss überall gleich sein (der Test `tests/test_paket.py` prüft das):
  - `custom_components/pebs_medikamente/manifest.json` („version“)
  - `custom_components/pebs_medikamente/const.py` (`VERSION`)
  - `custom_components/pebs_medikamente/frontend/pebs-medikamente-karte.js` (`VERSION`)
- Nach dem Push auf `main` legt die Action „Release“ (`.github/workflows/release.yml`) Tag und GitHub-Release mit dieser Nummer an (ohne „v“, z. B. `1.0.0`). Die Commit-Texte seit dem letzten Release werden zu den Release-Notes, die Home Assistant im Update-Dialog zeigt – deshalb als Betreff „x.y.z: Was ist neu“ und darunter kurz auf Deutsch, was sich ändert.
- Ohne neue Nummer gibt es kein Release, und der Marketplace in Home Assistant bietet kein Update an; die Action schlägt dann fehl. Tags und Releases nicht von Hand anlegen oder verschieben.
- In Home Assistant installieren: warten, bis GitHub das Release in der Liste zeigt (`gh api repos/bryce2071/peBs-ha-medikamenten-verwaltung-einnahmeplan/releases --jq '.[0].tag_name'`), dann im Marketplace `update_information` und `download` für dieses Repo. Neustart nie selbst, sondern über die Neustart-Zentrale (Regel des Nutzers seit 29.12.2026): Dienst `pebs_logs_auswertung.neustart` – vor der Installation `aktion: arbeite`, danach `aktion: wunsch` (chat = Thema, was = Integration und Version); erst auf sein „neu starten“ `aktion: ausfuehren`.

## Datenschutz

- Das Repo ist öffentlich: keine echten Namen, Medikamente der Familie, Adressen, Nummern (auch keine echten PZN aus dem Haushalt) in Code, Tests, Kommentaren oder Commits. Beispiele sind frei erfunden („Beispielin 5 mg“, „Max Muster“, PZN mit gültiger Prüfziffer wie 12345678).
- Gesundheitsdaten: Medikamentennamen nur in Sensor-Attributen, die nicht in den Verlauf gehen (`_unrecorded_attributes`); die Diagnose enthält nur Zahlen.
- Echte Daten nur in Home Assistant ansehen; nicht in den Chat übernehmen.

## Aufbau

- Reine Logik ohne Home Assistant (`logik.py`, testbar mit `python -m pytest tests`): Kategorien (`ARTEN`), Verbrauchsarten
  (`VERBRAUCH`: plan, taeglich, intervall, sensor, bedarf), Artikel prüfen (`artikel_pruefen`, `artikel_kopie` für eine
  andere Person, `fortsetzen`), Buchen (`buchen`, `zugang_menge`, `verfall_setzen`), Einnahmeplan (`plan_termine`,
  `plan_faellig`, Schlüssel `<Artikel>|<Tag>|<HH:MM>`, Gruppe `<Tag>|<HH:MM>|<Person>`), Wechsel (`intervall_faellig`,
  `wechsel_von_hand`), Tagesmenge (`taeglich_faellig`), Sensor (`sensor_merken`, `sensor_abschliessen`), Reichweite
  (`tagesverbrauch`, `reichweite` mit Stand ok|nachbestellen|knapp|leer|unbekannt|pausiert|beendet), Nachbestellen
  (`nachbestell_meldungen`, `in_ruhezeit`), Rezept (`menge_lesen`, `menge_umrechnen`, `person_finden`,
  `rezept_zuordnen`), Packung (`code_lesen` für securPharm IFA/GS1 und PZN, `pzn_gueltig`, `scan_zuordnen`), Claude
  (`NACHSCHLAGEN_TEXT`, `antwort_werte`), Anzeige (`heute_liste`, `wechsel_liste`), `aufraeumen`.
- Home-Assistant-Teil: `kern.py` (Klasse `Medikamente`: Speicher `.storage/pebs_medikamente`, Takt jede Minute,
  Push mit Knöpfen über `mobile_app_notification_action` (Aktionen `PEBSMED_OK|NEIN|SPAETER|<Gruppe>`,
  `PEBSMED_GEWECHSELT|<Artikel>`, `PEBSMED_BESTELLT|<Artikel>`), Dienste `_dienst_<name>`, `ergebnis()` für die Karte,
  `zaehler()` für die Sensoren), `__init__.py` (Dienste, Websocket `pebs_medikamente/daten` und `/abonnieren`, Karte und
  Seitenleiste), `config_flow.py` (Menü „Allgemein“ mit Seitenleiste und Titel, „Dexcom“), `sensor.py`, `diagnostics.py`.
- Bestand: Ein Artikel gehört genau einer Person (`person.…` oder leer). Derselbe Artikel für eine andere Person ist ein
  eigener Artikel – nie zusammenzählen. Abgebucht wird beim Plan zur Einnahmezeit (Status `auto`), „nicht genommen“
  bucht zurück (`ABGEBUCHT` in `kern.py` hält Status und Bestand zusammen). Verknüpfte Artikel (`bestand_entity`, z. B.
  `sensor.dexcom_bestand`) werden nie gebucht – nur angezeigt; ihre Nachbestell-Meldungen kommen aus der anderen
  Integration.
- Daten, die nur im Speicher stehen: `stand.plan_bis` und `sensor_tage` werden nicht bei jedem Takt gespeichert (der Takt
  holt nach einem Neustart nach; doppelt gebucht wird nichts, weil jede Einnahme einen Eintrag in `einnahmen` hat).
  `NACHHOLEN_TAGE` muss kleiner bleiben als `EINNAHMEN_TAGE`.
- peBs Assistent (Repo peBs-ha-assistent): Der Assistent ruft bei jedem Wechsel eines Rezepts auf „eingelöst“ bzw. zurück
  auf „offen“ den Dienst `pebs_medikamente.rezept` auf (id, status, medikament, menge, fuer, pzn, art) und zeigt den
  `text` der Antwort am Rezept. Ändern sich Dienst, Felder oder Antwort, dort (`kern.py`, `_rezept_weitergeben`)
  mitziehen. Die Karte liest offene Rezepte aus `sensor.pebs_assistent_rezepte` (Attribut `rezepte`) und fragt Claude
  über `pebs_assistent.frage` (Herkunft „peBs Medikamente“, Schlüssel wie im Baustein „Weitergeben“).
- Nur mit PZN anlegen ab 1.4.0: `artikel` (anlegen) ohne `name`, aber mit `pzn` → vorläufiger Name „PZN …“,
  `a["nachschlagen"]` (status laeuft|fertig|nicht_gefunden|fehler, seit, text, packung_buchen) und Frage an
  `pebs_assistent.frage` mit `antwort_an` {domain, ziel}; der Assistent ruft mit Claudes Antwort `claude_antwort` auf
  (ziel, auftrag, antwort). Regeln für Claude: `logik.PZN_TEXT`. „aendern“ nimmt den Hinweis weg. Solange es läuft,
  keine Meldung zum Nachbestellen. Ab 1.8.0 ebenso mit `ean` (`logik.EAN_TEXT`, `ean_sauber`; von Hand ab 1.8.1
  `ean_eingabe` ohne Zwang zur Prüfziffer, `ean_verlesen` berichtigt genau eine Ziffer);
  hat ein Artikel beides, wird nach der PZN gefragt. Verbrauch ist „nach Bedarf“ – nie einen Einnahmeplan raten.
- Packungsfotos ab 1.4.0: Der Assistent (ab 1.76.0) ruft nach der Auswertung `packung` auf (dokument, paperless_id, titel,
  hochgeladen, packung – Felder wie `logik.packung_pruefen`). `daten["packungen"]` hält je Packung einen Vorschlag (status
  offen|gebucht|verworfen, `fotos`, `packung`); weitere Fotos derselben Packung (`gleiche_packung`, `PACKUNG_FENSTER_MIN`)
  ergänzen ihn, ein schon entschiedenes Dokument kommt nicht wieder. Angezeigt und entschieden wird nur im Assistenten
  („Zu entscheiden“: `assistent_offen`/`assistent_entscheiden`, Feld `dokumente` = Paperless-Kennungen aller Fotos).
  Vorausgewählt wird ein Artikel nur bei PZN, gemerktem Code (`a["codes"]`: gtin/ref nach dem ersten Buchen) oder
  `_name_passt` mit gleicher Kategorie. Ändern sich Dienst oder Felder, im Assistenten (`logik.PACKUNG_ANLEITUNG`,
  `packung_pruefen`, `kern._packung_melden`) mitziehen.
- Dexcom-Etiketten ab 1.16.0 (Wunsch des Nutzers: nie als Artikel anlegen, sondern automatisch in die Dexcom-Verwaltung):
  `dexcom/packung.py` (reine Logik: `erkennen`, `angaben`, `sensor_finden`, `FENSTER` 24 h) und in `kern.py`
  `_packung_dexcom` (nach jedem `packung` und im Takt), `_dexcom_eintragen`, `_dexcom_zuruecknehmen`, `_dexcom_eintrag`.
  Status `wartet` = Foto vor dem Setzen (zählt nicht als offen); `dexcom_frage` = kein Sensor passt bzw. zurückgenommen,
  dann nur noch Frage nach dem Sensor, nie mehr von selbst. `x["dexcom"]` = {id, vorher} zum Zurücknehmen. Nur leere
  Felder füllen und den Bestand nie ändern – er zählt Lieferungen minus gesetzte Sensoren, ein Etikett ist kein Zugang.
  Gleiche LOT bei mehreren Sensoren ist normal (eine Lieferung), also kein Zeichen für ein Doppel. Fotos für eine andere
  Person oder mit eigenem Artikel ohne `bestand_entity` gehen weiter den normalen Weg. `code` und `hergestellt` liefert der
  Assistent ab 1.102.0. Tests: `tests/test_dexcom_etikett.py`.
- Karte `frontend/pebs-medikamente-karte.js`: oben eigene Hilfen, dann die Bausteine „gleich in allen peBs-Karten“
  (Rückmeldung beim Speichern, Aktualisieren-Knopf, ✕ zum Leeren, Markieren, Weitergeben) unverändert aus der Karte
  des peBs Assistenten – ändern sie sich dort, hier ersetzen; danach die Karte selbst und `<pebs-medikamente-panel>`
  für die Seitenleiste. `frontend/pebs-medikamente-dm.js` ist der Data-Matrix-Leser (früher `dexcom-dm.js` aus peBs Dexcom
  Sensorbestand, das nicht mehr weiterentwickelt wird – er wird jetzt hier gepflegt). Ohne eigene `VERSION` (die Action „Release“ prüft jede
  Versionsnummer in `frontend/*.js`).
- „Bearbeiten“ schickt ab 1.8.2 nur geänderte Felder (`_edit.anfang`), damit ein offenes Formular Claudes Angaben nicht
  überschreibt.
- Neue Funktionen in der Karte immer auch in der zugeklappten Erklärung „So funktioniert's“ des Reiters beschreiben.
- Reiter „Einnahmeplan“ ab 1.5.0 (`plan`): Anzeige aus `artikel[].verbrauch.plan` (`_planDaten`, `_planHtml`, `_planText`);
  Tageszeiten in `TAGESZEITEN`. Die Karte bewertet den Plan nicht. Ab 1.6.0 Ansichten in
  `PLAN_TAGE`; `planAendern` ändert eine Einnahme nur an diesen Tagen und speichert über `artikel` › `aendern`.
  Zusammengefasst werden dort nur Zeilen mit gleicher Uhrzeit und Menge ohne gemeinsame Tage (sonst fehlte eine Dosis).
  „nicht eingetragen“ (`fehlt` in `_planDaten`): Einnahmen der übrigen Tage ohne nächstgelegene eigene Uhrzeit in der
  gewählten Ansicht. Kopieren und Teilen geben immer den ganzen Plan weiter.
- Urlaubszeiten ab 1.17.0 (Wunsch des Nutzers vom 28.12.2026: im Urlaub befristet spätere Zeiten, „bis Datum“ oder „für x Tage“):
  `daten["urlaub"][id]` = {person, von, bis, zeiten je Tageszeit, schlafenszeit, basis}, Dienst `urlaub` (speichern|beenden),
  Karte `_urlaubHtml`, Formular `_urlaubForm`. Der Plan wird nie geändert; `logik.tag_plan` rechnet je Einnahmetag
  (4 Uhr bis 4 Uhr) um: erste Einnahme der Tageszeit → Urlaubszeit, spätere behalten ihren Abstand (`basis`, beim Speichern
  festgehalten). Der Schlüssel der Einnahme hat die Urlaubszeit, `e["soll"]` = „Tag|HH:MM“ laut Plan. Keine Dosis doppelt oder
  verloren: eingetragene Einnahmen behalten ihre Uhrzeit (`plan_termine`, `fest`), Speichern lehnt ab, was heute schon vorbei
  wäre oder zusammenfiele, „beenden“ wirkt erst ab dem nächsten Tag, vergangene Einträge bleiben `URLAUB_BEHALTEN_TAGE`.
  `plan_termine`, `tag_termine`, `plan_faellig`, `heute_liste` und `reichweite` deshalb immer mit `daten` aufrufen.
  Ab 1.17.1 darf `von` zurückliegen (Wunsch des Nutzers vom 29.12.2026: Urlaubsbeginn richtig eintragen, auch über „Ändern“):
  `von` ist dann nur Angabe, umgerechnet wird ab `ab` (`urlaub_ab`, Tag des Eintragens) – sonst könnten vergangene Einnahmen
  neu entstehen und abgebucht werden. Tage bei „Für … Tage“ zählen ab `von`.
  Tageszeiten stehen in `logik.TAGESZEITEN` und in der Karte – gleich halten. Tests: `tests/test_urlaub.py`.
- Farbige Tageszeiten im Einnahmeplan ab 1.8.3 (Wunsch des Nutzers): Klasse `p-tag` an den Blöcken aus `block` in
  `_planHtml`; Überschrift mit Einnahmen kräftig (26 % `--akzent`), ohne Einnahme (`p-leer`) deutlich blasser (7 %).
  Neue Tageszeit-Blöcke ebenso; die zuklappbaren Gruppen (`_blockHtml`) haben `p-tag` nicht.
- Zuklappbare Gruppen ab 1.7.0 (Bestand und Einnahmeplan): `BLOECKE` (Titel, Symbol, Vorgabe), `_blockHtml`, Sitzung in
  `_bloecke`, eigener Standard in `_blockStandard` über `frontend/get_user_data`/`set_user_data` (je Benutzer, alle
  Geräte). Eine Gruppe mit dem aufgeklappten Artikel (`_auf`) ist immer offen; Zuklappen setzt `_auf` zurück.
- Uhrzeit und Grund ab 1.9.0: `einnahmen[key]` hat bei „genommen“ `um` (ISO) und `um_art` (`zeit` = selbst angegeben,
  `plan` = bestätigt ohne eigene Uhrzeit), gelesen mit `um_lesen`; ältere Einträge haben beides nicht. `a["grund"]` wird
  beim Buchen in die Einnahme kopiert, `grund_nachtragen` ändert nur Einnahmen ab `ab` (sonst ab heute).
  `daten["gruende"]` = Auswahlliste (Text → zuletzt benutzt). Nach Bedarf: `buchen` › verbraucht mit `um`, `grund` an
  der Buchung. `protokoll()`/`anlaesse()` führen beides zusammen; die Karte holt es erst im Verlauf › Einnahmen
  (Dienst `protokoll`). `EINNAHMEN_TAGE` gilt auch für Buchungen mit `um`. Knöpfe für eine Einnahme und für die Gruppe
  kommen beide aus `_antwortKnoepfe` und schicken `keys`.
  Die Gruppenzeile (`_gruppeHtml`) gilt nur für offene Einnahmen; sind alle beantwortet, öffnet „Alle … gemeinsam ändern“
  sie für alle. „Wieder einplanen“ = Status `zuruecksetzen`, nur solange die Zeit noch nicht war. „Genommen“ in der
  Push-Nachricht speichert die geplante Uhrzeit (`um_art` `plan`), nicht die des Antippens. `einstellungen` › `grund_weg`
  nimmt einen Grund nur aus der Auswahlliste; gespeicherte Einnahmen behalten ihn. Tests: `tests/test_einnahmezeit.py`.
- Abstandsregeln ab 1.10.0: `a["abstand_h"]`, `a["schlaf_h"]`, Einstellung `schlafenszeit`. `logik.regel()` rechnet immer
  neu (nichts wird vorab gespeichert), `regel_hinweis()` macht Text und `art` (verschoben|auslassen|zu_spaet). Der Schlüssel
  der Einnahme behält die geplante Uhrzeit, `e["zp"]` ist die verschobene – Gruppen deshalb aus dem Schlüssel bilden, nicht
  aus `zp`. „Auslassen“ = Status `nicht` mit `empfohlen: True` (unbeantwortet, nicht abgebucht); jede Antwort nimmt
  `empfohlen` weg. `_regeln_pruefen` entfernt unbeantwortete Einträge von heute, wenn sich die Grundlage ändert, der Takt
  legt sie neu an (`REGEL_FENSTER_TAGE`). Push-Aktionen `PEBSMED_AUS|DOCH|<Gruppe>`. Startseite:
  `<pebs-medikamente-hinweis>` liest nur `sensor.pebs_medikamente_einnahme_hinweise`.
- Wiederholen ab 1.14.0 (Wunsch: Einnahme-Nachrichten gehen in der Flut der Meldungen unter): `daten["wdh"][<Gruppe>]` =
  {seit, zuletzt, n}, angelegt mit jeder regulären Einnahme-Nachricht (`_wdh_beginnen` in `_plan` und `_spaeter`),
  abgearbeitet im Takt von `_wiederholen`. Ende: nichts mehr offen (Status `auto`), `wdh_dauer` um, `_grenze_erreicht`
  (Regel „Vor dem Schlafen“) oder abgeschaltet; „Später“ (`e["erinnern"]`) pausiert. „Auslassen empfohlen“ wird nicht
  wiederholt. Einstellungen `wdh_an`, `wdh_min`, `wdh_dauer`, `wdh_alarm_ab` (0 = nie). Kanäle (`_kanal`): `alarm_stream`
  (Vorgabe der Home-Assistant-App, Wecker-Lautstärke), „Medikamente“ nur Einnahmen, „Medikamente Vorrat“ Nachbestellen
  und Wechsel (`p["vorrat"]`). Kanalnamen nicht ändern: Der Nutzer stellt den Ton am Handy je Kanal ein.
  Tests: `tests/test_wiederholen.py`.
- `tests/ha_attrappe.py` bildet die genutzten Home-Assistant-Schnittstellen nach (Kopie aus peBs Assistent, angepasst).
- Dexcom-Teil ab 1.1.0 (`dexcom/`, früher die Integration peBs Dexcom Sensorbestand, Repo
  peBs-ha-dexcom-lieferungen-mailauswertung, Domain `dexcom_bestand`): `logik.py`, `mail.py`, `speicher.py`
  und `kern.py` (Klasse `DexcomKern`) waren unveränderte Kopien von dort (Stand 1.10.1); das alte Repo wird nicht
  weiterentwickelt (Hinweis oben in dessen README/CLAUDE.md), Änderungen nur noch hier; `const.py` und `einrichtung.py` (Optionen) sind angepasst. `teil.py`
  (`DexcomTeil`, am Kern als `kern.dexcom`): Solange ein Eintrag `dexcom_bestand` existiert (auch deaktiviert – seine
  Entitäten belegen die IDs), spiegelt er dessen data/options in `entry.options["dexcom"]` (`an`, `von` = alte
  entry_id, damit `einstellungen.eingerichtet` passt, `data`, `optionen`) und wartet; nach dem Entfernen
  (`SIGNAL_CONFIG_ENTRY_CHANGED` → `async_schedule_reload`) läuft er mit denselben Daten in `<config>/dexcom/`.
  Dienste `pebs_medikamente.dexcom_<name>` (`const.DEXCOM_DIENSTE`, in services.yaml und Übersetzungen mit „dexcom_“
  vorne) gibt es nur, solange der Teil läuft (`_dexcom_dienste_anmelden` in `async_setup_entry`) – daran erkennen der
  peBs Assistent und die Dexcom-Karte, wohin sie sich wenden. Sensoren mit den alten Entitäts-IDs (unique_id `<entry>_dexcom_<key>`, Gerät „Dexcom“), Karte
  `frontend/pebs-medikamente-dexcom.js` (Kopie von `dexcom-karte.js`: `DXK_VERSION` = diese Version, `_dienst` nimmt
  pebs_medikamente, sonst dexcom_bestand (dessen Dienste bleiben nach dem Entfernen bis zum Neustart), sonst pyscript; Leser `pebs-medikamente-dm.js`) und Seite `dexcom-bestand`
  nur, wenn der Teil läuft. Optionen: Menü „Allgemein“/„Dexcom“ (`config_flow.py`, Platzhalter `{hinweis}`).
- Transmitter-Laufzeit (28.12.2026): `_transmitter_quelle` rechnet den Start aus dem gemeldeten Ende minus
  `transmitter_tage`. DBLG1/YourLoops meldet das Ende 110 Tage nach dem Start (nicht 90): Mit 90 lag der Start eines neuen
  Transmitters rund 20 Tage in der Zukunft, `_transmitter_quelle` gab stumm None zurück, und der alte lief weiter. Für
  DBLG1 deshalb `transmitter_tage` 110 einstellen (Karte › Einstellungen › Transmitter › Laufzeit; Vorgabe im Code bleibt 90).
  Je Quartalslieferung (9 Sensoren) kommt ein Transmitter mit und wird mit deren Sensoren benutzt.
- Reiter „CGM“ der Karte – ab 1.28.0 entfernt, siehe unten (hieß bis 1.23.0 „Sensoren“, Schlüssel im Code `sensoren`; nur mit `ergebnis()["dexcom"]["zeigen"]`): bettet `<dexcom-karte>` in einen Halter
  zwischen den neu gezeichneten Teilen „oben“ und „unten“ ein (`_geruest`, `_dexcomEinsetzen`) – sie wird nie neu
  gezeichnet und nur beim Reiterwechsel ausgehängt; Klicks darin stoppen am Halter (sonst zeigte PebsMarkieren
  doppelt Zettel). `?dexcom_frage=` öffnet den Reiter.
- peBs Assistent gibt Dexcom- und DHL-Mails an `pebs_medikamente.dexcom_mails_uebernehmen` (ab Assistent 1.41.0,
  sonst noch an `dexcom_bestand.mails_uebernehmen`); der Dexcom-Teil ruft dort `mails_abrufen` und `postfach_lesen`
  auf. Ändern sich Dienste, Felder oder Antworten, im Assistenten (`const.MAIL_ZIELE`, `mails.py`) mitziehen.

## Nicht bestandsgeführt (ab 1.20.0)

- Wunsch des Nutzers (30.12.2026): Alle Medikamente sollen in der Liste stehen, manche aber ohne Bestandsführung – dann
  keine Zahlen prüfen, kein Plus und Minus; umgestellt auf bestandsgeführt geht alles wieder wie vorher.
- `a["ohne_bestand"]` (bool, Dienst `artikel` anlegen/aendern, Feld `ohne_bestand`; `logik.gefuehrt(a)`, `wahr`).
  `reichweite` gibt dann Stand `ohne` („nicht bestandsgeführt“) mit `bestand: None` zurück – keine Stufe in
  `STAND_STUFE`, also nie in „Nachbestellen“, im Zähler oder als Push. Der gespeicherte `a["bestand"]` bleibt unberührt.
- Nichts wird gebucht: `logik.buchen` ändert den Bestand nicht (Buchung mit `ohne: True` nur als Vermerk – so bleibt
  „Eingenommen“ mit `um` im Verlauf › Einnahmen); Tagesmenge und Sensor ruhen (`taeglich_faellig`, `sensor_*`); der
  Einnahmeplan legt Einnahmen ohne Buchung an (`e["ohne"]`, danach bucht `_einnahme_bestand` für diese Einnahme nie);
  automatische Wechsel zählen `letzter_wechsel` weiter, ohne Buchung. Dienst `buchen` lehnt Zugang, Gezählt, Korrektur
  und Verbraucht ab (`OHNE_FEHLER`), `rezept`/`pruefen`/Packungsfoto buchen nicht. `_storno` einer `ohne`-Buchung ändert
  den Bestand nie.
- Zurück auf bestandsgeführt: `logik.wieder_gefuehrt` setzt `taeglich_bis`/`sensor_bis` auf heute – nichts wird für die
  Zeit dazwischen nachgebucht, der alte Bestand gilt weiter.
- Karte: Haken „Nicht bestandsgeführt“ im Formular (blendet „Bestand jetzt“, Vorlauf, Mindestbestand, „Bestand aus
  Sensor“ aus – die Angaben bleiben gespeichert), Knopf „Nicht bestandsgeführt“ / „Bestand wieder führen“ am
  aufgeklappten Artikel (Aktion `ohne-bestand`), statt der Zahl „ohne Bestand“, `STAND.ohne`. Erklärt zugeklappt in
  „So funktioniert's“ des Reiters Bestand. Neue Stellen, die buchen oder den Bestand zeigen, immer mit
  `L.gefuehrt(a)` bzw. `a.ohne_bestand` absichern. Tests: `tests/test_ohne_bestand.py`.

## Teilstücke einer Packung: Flaschen statt Milliliter (ab 1.22.0)

- Wunsch des Nutzers (31.12.2026): Eine Packung enthält 5 Durchstechflaschen zu je 10 ml. Er will bei „Zugang“ und
  „Gezählt“ die Zahl der Flaschen oder der Packungen eintragen (3 Packungen = 15 Flaschen), nicht Milliliter ausrechnen;
  gerechnet und abgebucht wird weiter in Millilitern; Anzahl und Inhalt will er jederzeit ändern können.
- Artikel: `a["teil"]` (Inhalt eines Teilstücks in der Einheit des Artikels, None = nicht unterteilt) und
  `a["teil_name"]` (Mehrzahl, Namen in `logik.TEILE` mit Einzahl; eigene Namen erlaubt, leer = „Stück“). `a["packung"]`
  bleibt die Packungsgröße in der Einheit. Dienst `artikel`: `teil`, `teil_name`, `teile_je_packung` (dann
  `packung` = Anzahl × `teil`). Ändern lässt den Bestand unberührt – nur die Umrechnung ist neu.
- Der Bestand bleibt immer in der Einheit (`a["bestand"]`); Teilstücke sind nur Eingabe und Anzeige. Deshalb brauchen
  Einnahmeplan, Sensor-Verbrauch, Reichweite, Rezepte und Packungsfotos keine Änderung.
- Logik: `menge_summe` (Packungen × Packung + Teilstücke × Inhalt + Menge; 0 ist gültig), `zugang_menge(…, teile=)` (mit
  `teile` zählt alles zusammen, ohne `teile` wie bisher: Menge vor Packungen), `aufteilung` (nur Anzeige: „13 Flaschen +
  4 ml“, „2 Packungen + 3 Flaschen + 4 ml“), `eingabe_text` (Text der Buchung, so wie eingetragen), `teil_wort`,
  `teil_text`, `teile_je_packung`. Dienst `buchen`: `teile` bei `zugang`; bei `bestand` mit `packungen`/`teile` ist die
  Summe der gezählte Bestand.
- Für die Karte (`anzeige`): `teil_name`, `teil_einzahl`, `teile_je_packung`, `bestand_teile`; `ergebnis()["teil_namen"]`.
- Karte: Helfer `teilSumme`, `teilAufteilung`, `teilen` (gleiche Regeln wie die Logik – gleich halten). Hat der Artikel
  `teil`, zeigt `_kleinFormHtml` für Zugang und Gezählt die Felder Packungen / Teilstücke / einzeln bzw. angebrochen
  (`z_pack`, `z_teile`, `z_menge`, `b_pack`, `b_teile`, `b_menge`; „Gezählt“ ist mit dem jetzigen Bestand vorbelegt) und
  darunter die Summe (`_summeText`, wird in `_eingabe` ohne Neuzeichnen gesetzt, Attribut `data-summe`). Die Karte schickt
  dann immer `packungen`, `teile` und `menge` (leer = 0). „Bearbeiten“: Zeile „Packung besteht aus“ (`teil_anzahl` nur im
  Formular, `teil_name`, `teil`); `_editFeld` rechnet Packungsgröße bzw. Anzahl ohne Neuzeichnen mit.
- Erklärt zugeklappt in „So funktioniert's“ des Reiters Bestand. Tests: `tests/test_teile.py`. Geprüft am 31.12.2026 im
  Test-Browser (echtes Chrome, nachgebautes Home Assistant, erfundene Daten): beide Formulare, Summe, Bearbeiten.
- Noch nicht gebaut: „Claude nachschlagen“ und Packungsfotos tragen die Unterteilung nicht von selbst ein („5 x 10 ml“
  wird weiter nur zur Packungsgröße 50 ml).

## Position halten (gemeinsamer Baustein)

- `PebsPosition` steht vor den übrigen gemeinsamen Bausteinen und ist in allen peBs-Karten gleich (zuletzt aus peBs
  Einkäufe, Stand 28.12.2026) – Änderungen in allen Karten mitziehen. Eingebunden mit `PebsPosition.anbinden(this.shadowRoot)`
  direkt nach `attachShadow`: Was angetippt wurde, bleibt beim Neuzeichnen an seiner Stelle (verschwindet es, rückt das
  Nächste nach); ohne Tippen bleibt stehen, was oben im Bild ist. Eigenes Rollen, Mausrad, Tasten und eine Größenänderung
  des Bildes (Handy-Tastatur) beenden den Halt.
- Von selbst rollt die Karte nur über `PebsPosition.zeigen(el)`: nur so weit, dass der Anfang zu sehen ist
  (`{ ganz: true }`: das ganze Element, wenn es passt) – kein `scrollIntoView` mit `block: "start"`/`"center"`, nie von
  selbst ganz nach oben. `{ oben: true }` nur für Sprünge aus einer anderen Karte (Link mit Parameter).
- `PebsPosition` ab 1.9.1: fängt `wurzel.innerHTML = …` ab und hält die Höhe der Karte, bis die neue `ha-card` ihren
  Inhalt zeigt (Lit zeichnet erst im nächsten Microtask – vorher rollte die Seite beim Tippen ganz nach oben); beim
  Tippen gelten zuerst Elemente mit `data-…`/`id`, dann erst Klassen. Gleich in allen peBs-Karten (seit 24.12.2026).
- `PebsPosition` ab 1.15.2 (28.12.2026) wieder gleich wie in allen peBs-Karten (aus peBs Einkäufe): kennt „Weitere zeigen“-Knöpfe: Mit dem Attribut `data-pebs-weiter` am Knopf (bei Umschaltern nur zugeklappt) hält er fest, was über dem Knopf steht, und neue Zeilen wachsen nach unten.
- Baustein „Weitergeben“ ab 1.15.2 (28.12.2026) wieder gleich wie in den übrigen peBs-Karten: zusätzlich `reiterVon` und `claudeOffen`/`claudeAnzahl`/`claudeJeReiter`/`claudeZahl` zum Zählen der Fragen an Claude (hier noch nicht genutzt).

## Mit zwei Fingern zoomen (ab 1.38, gemeinsamer Baustein)

- Wunsch des Nutzers vom 2.1.2027: jede angezeigte oder geöffnete Datei (PDF, Bild, Foto) mit zwei Fingern größer und kleiner
  ziehen – Regel für alle peBs-Karten, auch für neue Stellen, die eine Datei zeigen.
- Baustein `PebsZoom` (steht vor „✕ zum Leeren“, Beschreibung in seinem Kopf) – gleich in Geräteverwaltung, Garantieablaufliste,
  Krankenkassenleistungen, Fahrtenbuch, Hausanalyse, Medikamente (Dexcom-Teil) und News; Änderungen überall mitziehen. Der
  peBs Assistent hat seit 1.120.0 ein eigenes Verfahren (`_fingerZoom`) mit gleichem Verhalten: 50 bis 500 %, knapp neben
  100 % rastet es ein, die Stelle zwischen den Fingern bleibt stehen.
- Hier: Etikett-Foto im Dialog des Dexcom-Teils (`pebs-medikamente-dexcom.js`) im Rahmen `.pebs-zb`.
- Erklärt zugeklappt unter „Wichtig zu wissen“ (Punkt „Mit zwei Fingern zoomen“).

## ✕ zum Leeren (gemeinsamer Baustein)

- Regel für alle peBs-Karten (Wunsch des Nutzers vom 8.12.2026): in jedem Eingabe- und Suchfeld ein ✕ zum Löschen des
  Eingetippten. `PebsLeeren` in `custom_components/pebs_medikamente/frontend/pebs-medikamente-dexcom.js` und
  `custom_components/pebs_medikamente/frontend/pebs-medikamente-karte.js` steht vor „Markieren und kopieren“ und ist
  in allen peBs-Karten mit Eingabefeldern gleich – Änderungen in allen Karten mitziehen; für neue Karten unverändert
  aus einer bestehenden nehmen. Eingebunden mit `PebsLeeren.anbinden(this.shadowRoot)` in `DexcomKarte`
  (`pebs-medikamente-dexcom.js`), `PebsLeeren.anbinden(root)` in `DexcomKarte` (`pebs-medikamente-dexcom.js`) und
  `PebsLeeren.anbinden(this.shadowRoot)` in `PebsMedikamenteKarte` (`pebs-medikamente-karte.js`). Neue Felder brauchen
  nichts: Der Baustein kennzeichnet sie selbst (MutationObserver, Attribut `data-pebs-x`).
- Verhalten: Steht etwas im Feld, zeigt es rechts ein ✕ – in Suchfeldern immer (`type="search"` oder „such“, „search“,
  „filter“ in Name, Klasse, Platzhalter bzw. `data-*` → `data-pebs-x="suche"`), in anderen Feldern nur mit Fokus, am
  Rechner auch beim Darüberfahren. Schmale Felder (unter 110 px, `data-pebs-x-eng`) bekommen ein kleineres ✕,
  mehrzeilige eins oben rechts (links vom Rollbalken). Tipp aufs ✕: Feld leer, `input` sofort, `change` beim Verlassen
  des Felds wie beim Tippen – oder sofort, wenn es nicht ausgewählt war; ein nicht ausgewähltes Suchfeld bekommt dabei
  keinen Fokus (am Handy geht keine Tastatur auf). Strg+Z gleich danach holt den Text zurück.
- Technik: Das ✕ ist ein Hintergrundbild im Feld (kein zusätzliches Element, das Layout bleibt); der Tipp in seinen
  Bereich wird in der Capture-Phase der Wurzel abgefangen (`pointerdown`, `mousedown`, `click`). Felder ohne
  Platzhalter bekommen `placeholder=" "`, damit `:placeholder-shown` „leer“ erkennt. Seit 28.12.2026 (Version 1.15.1)
  prüft auch `mousedown` den Tipp, wenn kein `pointerdown` ankam – am Handy schluckt der Griff zum Vergrößern
  niedriger Textfelder (unten rechts, für Finger rund 30 px groß) sonst die Berührung, nur `mousedown` und `click`
  kommen an.
- Ohne ✕ bleiben Datum und Uhrzeit, Haken, Schieber und Dateiauswahl, schreibgeschützte Felder und Felder mit
  `data-pebs-x="aus"` – für Felder mit eigenem Knopf zum Leeren (hier keins).
- Erklärt zugeklappt in der Karte (Punkt „✕ zum Leeren“).

## Zahlen vom Menü bis zum Eintrag (ab 1.11.0, Regel für alle peBs-Karten)

- Wunsch des Nutzers: Jede Zahl im Menü führt über Tab → Reiter der Karte → Bereich bis zum einzelnen Eintrag; auf jeder
  Ebene ergibt die Summe die Zahl darüber. Keine Zahl neben der Kartenüberschrift. Orange (`.g-zahl`) zählt im Menü mit,
  `.g-zahl.grau` ist nur eine Anzahl. Die Zahl links, am Tab und die Farben setzt „peBs Menü-Zahlen“
  (`www/peBs-menue-zahlen/peBs-menue-zahlen.js` in Home Assistant, Liste PUNKTE) – ändert sich hier, was zählt, dort mitziehen.
- Hier: `_offenChip` (Status auto/offen, je Bereich und Uhrzeit), `_personZahl` (je Person im offenen Reiter),
  `section.g-bereich`; der Reiter behält `.tab .zahl`.

## Fragen an Claude als orange Zahl (ab 1.15.0, Regel für alle peBs-Karten mit „Claude fragen“)

- Wunsch des Nutzers (27.12.2026): Alles, was er in Home Assistant in ein Claude-Feld eingibt, bekommt eine orange Zahl
  und zählt in jedem Bereich mit, wo das geht – vom Absenden, bis die Antwort gesehen ist.
- Der Baustein „Weitergeben“ (gleich in allen peBs-Karten, Stand peBs Assistent 1.97.0) schickt beim Fragen den Reiter
  mit (`pebsReiter()` der Karte) und hat die Helfer `claudeAnzahl` (je Eintrag, Schlüssel wie bei
  `PebsWeitergeben.knoepfe`), `claudeJeReiter` (Fragen ohne oder mit unbekanntem Reiter zählen beim angegebenen Reiter,
  so ergeben die Reiter zusammen alle Fragen der Karte), `claudeZahl` (orange mit Sprechblase, `.pebs-claude-zahl`) und
  `claudeNeu` (in `set hass`: neu zeichnen, wenn sich die Zahlen ändern). Daten: `sensor.pebs_assistent_in_arbeit`,
  Attribute `claude_schluessel` und `claude_reiter`. peBs Menü-Zahlen färbt die Zahl grau, wenn „Fragen an Claude“ der
  Karte nicht mitzählt.
- Hier: Reiter über `claudeJeReiter` (ältere Fragen ohne Reiter beim ersten sichtbaren Reiter), `_cz(...ids)` je Artikel (`art:<id>`), je Gruppe (Summe ihrer Artikel, Kopf von `_blockHtml`) und am Einnahmeplan je Person (`plan:<Person>`). Die kleinen Karten (Dexcom, Hinweise) haben kein „Claude fragen“. Hilfe: Punkt in „Wichtig zu wissen“.
- Neue Einträge mit „Claude fragen“ bekommen die Zahl ebenso, neue Bereiche die Summe ihrer Einträge.

## Korrigieren aus dem peBs Assistenten (ab 1.12.0)

- Dienst `verbund_korrektur` (Vertrag: `docs/verbund.md` im Repo peBs-ha-assistent, Punkt 9; `aktion` stand | weg | zurueck |
  aendern | annehmen, `paperless_id`/`dokument`, `id`, `wert`). „Keine Packung“ verwirft ein Packungsfoto und nimmt eine daraus gebuchte Menge zurück (7 Tage lang). Code: `kern._dienst_verbund_korrektur`; `packungen[…].buchung` merkt die Buchung.
  Die Karte des Assistenten zeigt die Knöpfe unter „Verarbeitet und weitergeleitet an“ – ändern sich Felder, dort mitziehen.

## Dubletten (Regel für alle peBs-Integrationen, festgelegt am 27.12.2026)

- Wunsch des Nutzers: Vor jedem automatischen Anlegen oder Übernehmen prüfen, ob es das schon gibt.
  - Sicher doppelt: das neue Exemplar von selbst weg, das ältere bleibt mit allem, was daran hängt. Nur eine Meldung
    „… war eine Dublette“ – keine Aufgabe, zählt nirgends mit –, mit „Zurückholen“, wo es geht.
  - Unsicher: eine Frage „Ist das doppelt?“ mit Ja und Nein und beiden Dokumenten bzw. Einträgen direkt darunter
    (nebeneinander, am Handy untereinander). Nur dann eine Aufgabe.
  - Anderes Datum, anderer Betrag, andere Nummer oder eine andere Person im Haushalt: kein Doppel, keine Frage.
- Dokumente (Paperless, Synology Drive) prüft und löscht nur peBs Assistent; hier geht es um die eigenen Einträge.
  Vorbild: Repo peBs-ha-assistent, `dubletten_logik.py`, `dubletten.py`, in der Karte `_dublettenHtml` und
  `_dubletteFrageHtml` (dort in der CLAUDE.md: „Dubletten ab“).
- Diese Regel ist hier nur festgehalten. Was es in dieser Integration schon gegen Doppeltes gibt, steht oben; bei der
  nächsten passenden Änderung angleichen. Verlangt eine Regel oben ausdrücklich ein OK vor dem Löschen, vorher fragen.

## Aktualisieren-Knopf und „Zuletzt aktualisiert“ (feste Regel für alle peBs-Karten, 27.12.2026)

- Jeder Knopf, der Daten neu holt, nutzt den gemeinsamen Baustein `PebsAktualisieren` (Attribut `data-pebs-ak`, unverändert
  aus den anderen Karten): Solange es läuft, dreht sich das ⟳; danach kurz ✓ (grün) oder rot mit dem Grund. Holt die
  Integration von selbst Daten, setzt die Karte `data-pebs-ak="laeuft"`.
- Beim Knopf steht immer `pebsStand(zeit)`: „Zuletzt aktualisiert: TT.MM.JJJJ, HH:MM Uhr“ – mit Datum, nicht „Stand“,
  „heute“ oder „vor 5 Min.“. `zeit` ist der letzte gelungene Abruf der Integration; lädt der Knopf nur die Ansicht neu,
  der Zeitpunkt dieses Ladens. Nach dem Aktualisieren muss dort die neue Zeit stehen.
- `pebsStand` steht direkt hinter `PebsAktualisieren` und ist in allen peBs-Karten gleich.

## „Antworten“ im Baustein „Weitergeben“ (gemeinsamer Baustein, ab 1.3.0)

- Wunsch des Nutzers (20.12.2026): direkt unter Claudes Antwort antworten können, ohne woandershin zu springen.
- Unter der letzten beantworteten Rückfrage aus „Claude fragen“ steht „Antworten“ – das Feld öffnet sich genau dort
  (`fragenFormular(karte, k, auf)`), gesendet über `pebs_assistent.frage` mit `antwort_auf`; Claude sieht dabei Frage
  und Antwort davor. Erklärung zugeklappt in der Hilfe („Claude antworten (neu in 1.3)“). Abhaken durch Claude
  (`erledigen` → `<domain>.eintrag_erledigt`, peBs Assistent ab 1.68.0) gibt diese Karte nicht mit – ohne ändert sich
  nichts. Den Baustein in allen peBs-Karten gleich halten (Vorlage: eine aktuelle Karte, z. B. peBs Kontoauszüge).

## Veröffentlichung: Lizenz, Haftungsausschluss, keine echten Daten

Das Repo ist öffentlich. Seit 6.12.2026 gilt (so für alle peBs-Repos festgelegt):

- Lizenz MIT (Datei `LICENSE`). Die README endet mit dem Abschnitt „Haftungsausschluss“ (privates Hobbyprojekt,
  kostenlos und ohne Gewähr, Nutzung auf eigene Gefahr, darunter eine englische Zeile) – beim Überarbeiten der
  README stehen lassen.
- Tests, Beispiele und Kommentare nur mit erfundenen Namen und Orten (z. B. „Musterstadt“): keine echten Namen,
  Adressen, Koordinaten, Kennzeichen, Vertrags- oder Versichertennummern, Zugangsdaten oder Messwerte.

## Auswahllisten von A bis Z (gemeinsamer Baustein, ab 1.18.0)

- Regel für alle peBs-Karten (Wunsch des Nutzers vom 30.12.2026): alle Pull-Down-Felder alphabetisch von A bis Z – deutsch
  sortiert, Groß/klein egal, Umlaute beim Grundbuchstaben, Zahlen nach ihrem Wert.
- Baustein `PebsAz` (steht vor „✕ zum Leeren“, in allen peBs-Karten gleich – Änderungen überall mitziehen), eingebunden mit
  `PebsAz.anbinden(…)` direkt nach `PebsLeeren.anbinden(…)`. Er sortiert nach jedem Zeichnen jede `<datalist>` und jedes
  `<select>` mit dem Attribut `data-pebs-az`; die Auswahl bleibt erhalten. Oben bleiben Einträge mit leerem Wert („alle“,
  „automatisch“, „bitte wählen“), unten Einträge zum Neuanlegen (Wert beginnt mit „+“ oder „__“, oder ist „-“).
- Kein `data-pebs-az` bekommen Listen mit eigener Reihenfolge: Zeiträume, Jahre, Sortierung, Zustand, Einheiten, Stufen,
  Ja/Nein. Eine `<datalist>` mit eigener Reihenfolge bekommt `data-pebs-az="aus"`.
- Hier gekennzeichnet – `pebs-medikamente-karte.js`: `class="feld" data-feld="${feld}_wahl"`, `class="feld" data-feld="pr:${p.id}:artikel"`, `class="feld" data-feld="k_person"`, `class="feld" data-feld="scan_artikel"`; `pebs-medikamente-dexcom.js`: `data-f="grund" class="voll"`, `data-f="sensor" class="voll"`.
- Neue Auswahllisten mit Namen (Personen, Kategorien, Konten, Gruppen …) immer mit `data-pebs-az` anlegen. Vorbild für
  Sortieren schon beim Erzeugen: peBs Geräteverwaltung (`az`, `azPaare`). Erklärt zugeklappt in der Hilfe der Karte
  („Auswahllisten von A bis Z“).

## Volle Breite (ab 1.19.0)

Regel des Nutzers (30.12.2026) für alle peBs-Karten: Die Karte nutzt immer die ganze Breite (100 %), passend zum Gerät.
Keine feste Höchstbreite (`max-width` in Pixeln) und kein `margin: 0 auto` am äußeren Rahmen der Karte (`:host`, `ha-card`,
äußerster Behälter). Begrenzt werden dürfen nur einzelne Teile im Inneren (Fenster, Hinweiszettel, Fließtext, einzelne Felder).
Im Dashboard steht eine Karte, die allein auf einer Ansicht ist, in einer Ansicht vom Typ `panel` – eine Abschnitts-Ansicht
(`sections`) begrenzt die Breite selbst. In der Karte zugeklappt erklärt („Volle Breite“).

## Fragezeichen und Zahnrad (ab 1.21.0, gemeinsamer Baustein `PebsLeiste`)

- Regel des Nutzers für alle peBs-Karten (30.12.2026, Muster: peBs FRITZ!Box-Infos 1.14.0): Erklärungen stehen nur hinter
  einem Fragezeichen, Einstellungen nur hinter einem Zahnrad – beide rechts außen in einer schmalen Zeile über der Karte.
  Nur die Zeichen öffnen (nicht die Zeile, kein Pfeil nach unten). Der Bereich geht direkt darunter auf: Erklärungen grün
  umrandet, Einstellungen blau (`#1976d2`), Kopf- und Fußzeile in der Rahmenfarbe mit Pfeil nach oben, beide schließen auf
  ganzer Breite. Abschnitte der Erklärungen als kräftige Balken: „Zu den Einstellungen“ (nur solange sie offen sind),
  „Zum Reiter …“ (nur der gerade offene Reiter – nicht überall dieselbe Hilfe), „Allgemein“.
- Baustein `PebsLeiste` (Block „Fragezeichen und Zahnrad (gleich in allen peBs-Karten)“, Vorlage: peBs-ha-update-ueberwachung (ab 1.3.0)) –
  unverändert übernehmen. Er hält Zeile und Bereiche in einem eigenen Knoten (`#pl`) und setzt ihn nach jedem Zeichnen an
  den Anfang des Schattenbaums: `PebsLeiste.zeichnen(this, { hilfe, einst, einstHilfe, geaendert, neu })` direkt nach
  dem Zeichnen, vor dem Anbinden der Klicks. Offen/zu: `PebsLeiste.offen(karte, name)`, `PebsLeiste.oeffnen(…)`.
- peBs Menü-Zahlen (ab 2.14.0): `pebsEinstellungenPlatz()` gibt `PebsLeiste.platz(this)` zurück – bei offenen
  Einstellungen `#pl-mz`, sonst `null`. Dort stehen die Schalter „Im Menü mitzählen“; Menü-Zahlen zeigt für die Karte kein
  eigenes Zahnrad mehr. Hat die Karte keine eigenen Einstellungen, zeigt sie das Zahnrad nur, wenn Menü-Zahlen nachfragt.
- In dieser Karte:
  - Karte `pebs-medikamente-karte.js`: Reiter „Einstellungen“ entfernt (nicht mehr in `TABS`); `_einstellungenHtml()` steht im blauen Bereich (`schonen: true`, Speichern wie bisher über `data-feld="einst:…"`).
  - `_hilfe()` sammelt in `this._plTeile`; `_hilfeAllgemein()` ist neu. Sprünge auf den früheren Reiter (`data-aktion="tab" data-wert="einstellungen"`, `?pebs_med=einstellungen`, `tab: einstellungen`) öffnen den blauen Bereich.
  - Die eingebettete Dexcom-Karte (`pebs-medikamente-dexcom.js`) ist seit 1.29.0 mit umgezogen (Einstellungen im blauen, Erklärungen im grünen Bereich, siehe unten).
- Auf- und Zuklappen: gemeinsamer Baustein `PebsKlappen` (unverändert aus peBs News 1.10.0), eingebunden mit
  `PebsKlappen.anbinden(shadowRoot)` – Doppelpfeil rechts an jeder aufklappbaren Zeile, ganze Zeile antippbar, Zeile
  „Zuklappen“ am Ende; ausnehmen mit `data-pebs-klapp="aus"`. Keine eigene `summary::after`-Gestaltung in der Karte.
- Neue Erklärungen weiter mit `_hilfe(…)` im betroffenen Reiter schreiben – sie landen von selbst hinter dem Fragezeichen.
  Nicht wieder unten in den Reiter oder als eigenen Reiter „Hilfe“/„Einstellungen“ bauen.
- Geprüft am 30.12.2026 im Test-Browser (echtes Chrome mit nachgebautem Home Assistant: Fragezeichen, Reiterwechsel,
  Zuklappen, Platz für Menü-Zahlen übersteht das Neuzeichnen); im echten Home Assistant vom Nutzer noch nicht angesehen.

### Zeilenfarben, Version in der Kopfzeile (ab 1.21.1, Baustein `PebsLeiste` wie in peBs-ha-youtube 1.26.5)

- Aufklappbare Zeilen im grünen und blauen Bereich hinterlegt (`--pl-zeile` grau, `--pl-zeile-offen` hellgrün/hellblau, oben und „Zuklappen“ unten) und schmaler.
- Im blauen Bereich keine Trennlinien (`section`, `hr`) und kein Leerraum vor den Überschriften-Balken.
- Versionsnummer rechts in der Kopfzeile: Getter `pebsVersion` der Karte (oder `version` an `PebsLeiste.zeichnen`); eigene Versionszeilen in Erklärungen/Einstellungen entfernt.

## Verlauf „Einnahmen & Verbrauch“ und Sortieren im Bestand (ab 1.23.0)

- Wunsch des Nutzers (31.12.2026): Der Verlauf soll nicht nur die Einnahmen der Medikamente zeigen, sondern auch die
  Verbrauchsartikel – wann Insulin gebraucht, ein Infusionsset oder ein Sensor gewechselt wurde –, gern zusammen. Im Reiter
  „Bestand“ eine Suche und Sortierungen innerhalb der Gruppen: A–Z, neu angelegt, zuletzt Bestand hinzugefügt und – als
  Vorgabe und am wichtigsten – nach „reicht bis“ (oben steht, was als Nächstes ausgeht).
- Verlauf: Der zweite Umschalter heißt „Einnahmen & Verbrauch“ (`_verlaufArt` bleibt `einnahmen`). Dienst `protokoll`
  liefert Einnahmen (`typ: einnahme`, `logik.protokoll`) und Verbrauch (`typ: verbrauch`) gemischt, neueste zuerst
  (`protokoll_sortiert`); `verbrauch: false` gibt nur die Einnahmen. Verbrauch kommt aus
  - `logik.verbrauch_protokoll`: Buchungen der Arten `VERBRAUCH_ARTEN` (wechsel, taeglich, sensor, verbraucht ohne `um`),
    nicht storniert. `wie` = Art, `uhr` = Uhrzeit sagt etwas aus (Wechsel, von Hand), `auto` = automatisch („laut Plan“).
    Sensor-Verbrauch (Insulin) gilt für `b["tag"]` (neu an der Buchung); ältere Buchungen ohne `tag`: Tag vor der Buchung.
    Wechsel von Hand hat `b["wann"]` (die angegebene Zeit; `z` bleibt der Zeitpunkt des Buchens). `um` nicht dafür nehmen –
    `um` heißt „Eingenommen mit Uhrzeit“ und steht bei den Einnahmen.
  - `kern._dexcom_verlauf`: gesetzte Dexcom-Sensoren (`gesetzt`) und gestartete Transmitter (`gestartet`) aus dem
    Dexcom-Teil – der verknüpfte Artikel wird nie gebucht. Person = die des Artikels mit `bestand_entity`
    `sensor.dexcom_bestand`.
  - Nicht bestandsgeführte Artikel und Artikel mit `bestand_entity` buchen nichts, also steht dort kein Verbrauch.
- `aufraeumen`: Verbrauchsbuchungen bleiben wie Einnahmen `EINNAHMEN_TAGE` (vorher `BUCHUNGEN_TAGE`).
- Karte: `PROTOKOLL_ART` (Alles / Einnahmen / Verbrauch & Wechsel, `_protArt`, Aktion `prot-art`), `VERBRAUCH_WIE`,
  `_verbrauchZeile`. Die Suche findet auch die Art („Wechsel“, „Sensor“).
- Bestand: `_bestandHtml` zeichnet Suchfeld (`data-feld="bsuche"`, `_bSuche`) und Sortierung (`data-feld="bsort"`,
  `_bSort`, `BESTAND_SORT`, `bestandSortiert`) über `.bestand-liste`; `_bestandListe` wird beim Tippen allein neu
  gesetzt (Feld behält den Fokus). Bei einer Suche sind Gruppen mit Treffern offen (`_blockHtml(…, suche)`).
  Sortiert wird nur innerhalb der Gruppen. „Reicht bis“: leer zuerst, dann nach `reicht_bis`, ohne Reichweite unten,
  nicht bestandsgeführt/pausiert zuletzt. Die Wahl gilt nur für die Sitzung – Vorgabe bleibt „Reicht bis“ (so gewollt).
  Dafür liefert `ergebnis()` je Artikel `nr` (Reihenfolge des Anlegens = Reihenfolge in `daten["artikel"]`) und
  `zugang_zuletzt` (`logik.zugang_zuletzt`: letzte Buchung der `ZUGANG_ARTEN` mit Plus).
- Erklärt zugeklappt in „So funktioniert's“ der Reiter Bestand und Verlauf. Tests: `tests/test_verlauf.py`. Geprüft am
  31.12.2026 im Test-Browser (echtes Chrome, erfundene Daten): alle vier Sortierungen, Suche, die drei Filter im Verlauf.

## CGM-Teile ziehen in die Medikamente-Karte um (ab 1.24.0, in Schritten)

- Wunsch des Nutzers (31.12.2026): Die Dexcom-Karte war das Erste, was er gebaut hat, und ist überholt – Sensoren und Bestand
  stehen doppelt (Reiter „CGM“ und „Bestand“). Ihre Teile sollen in die normalen Bereiche: Kästen in den Dashboard-Tab
  „Diabetes-Daten“ (unter „Aktuell“, über „Alarm: Loop unterbrochen“, bunt wie die Kästen dort), Lieferungen unter
  Verlauf › Bestand (dort stehen die Zugänge), Reklamationen als eigener Reiter, Sensoren an den CGM-Artikel im Bestand.
  Die Logik (Postfach, automatisch angelegte Lieferungen und Reklamationen, Etikett-Erkennung) bleibt. Die Knöpfe
  „Neuer Sensor“ (Kamera), „Aus Galerie“ und „Etikett-Foto aufnehmen“ sind weg – das Foto kommt über den Eingangsordner.
- Technik: Die Dexcom-Karte (`pebs-medikamente-dexcom.js`) hat Teilansichten – Einstellung `ansicht`: `alles` (Vorgabe) |
  `kacheln` (laufender Sensor und Kästen, Klasse `bunt`; Antippen von Bestand/Reklamationen springt nach `ziel`
  + `?pebs_med=…`) | `sensoren` | `lieferungen` (mit `kurz: n` zuerst nur die neuesten n, Knopf „Alle … zeigen“) |
  `reklamationen`. `ANSICHTEN`, `ansichtVon`, Verzweigung in `karteHtml`, fester Reiter in `setConfig`/`_tabSetzen`.
  Fenster (Lieferung, Fall, Sensor, Einstellungen) sind dieselben wie in der ganzen Karte.
- Medikamente-Karte: `_dexcomAnsicht()` sagt, welche Teilansicht im Halter steht – Reiter „CGM“ (`alles`), neuer Reiter
  „Reklamationen“ (`DEXCOM_REITER`, nur mit Dexcom-Teil; `_reklamationenHtml`), Verlauf › Bestand (`lieferungen`,
  `_verlaufHtml(true)` gibt [vor, nach] mit den Überschriften „Lieferungen (CGM)“ und „Buchungen“). Es gibt weiter nur ein
  `<dexcom-karte>`-Element; beim Wechsel bekommt es `setConfig({ ansicht, kurz })`.
- Dashboard: Karte `custom:dexcom-karte` mit `ansicht: kacheln` im Tab „Diabetes-Daten“ (nur in Home Assistant, nicht im Repo).
- Stand 1.24.0: Schritte „Reklamationen“, „Lieferungen“ und „Kästen“ sind gebaut; der Reiter „CGM“ steht noch daneben.
  Offen: Sensoren (Liste und Formular) an den CGM-Artikel im Bestand, Postfach-Stand und Dexcom-Einstellungen hinter das
  Zahnrad der Medikamente-Karte, orange Zahl am Reiter „Reklamationen“, danach Reiter „CGM“ und doppelten Bestand entfernen.
- Geprüft am 31.12.2026 im Test-Browser (echtes Chrome, nachgebautes Home Assistant): alle vier Teilansichten, Fenster einer
  Lieferung, Reiterwechsel in der Medikamente-Karte; im echten Home Assistant vom Nutzer noch nicht angesehen.

### CGM-Lieferungen in der Buchungsliste (ab 1.25.0)

- Wunsch des Nutzers (31.12.2026): Unter Verlauf › Bestand sollen die CGM-Lieferungen „einfach so erscheinen, als wenn sie
  nichts anderes wären“ – eine Liste, nicht getrennt; Antippen öffnet ihr Formular (seit 1.41.0 haben auch alle anderen
  Zeilen eins, siehe „Jede Zeile im Verlauf ändern“).
- Dexcom-Karte: Ansicht `keine` zeichnet nichts, lädt aber Daten und hält die Fenster bereit. Schnittstelle für die
  Medikamente-Karte: `pebsLieferungen()` (id, zeit, titel, text, menge, status, zugestellt, aus, zuordnen),
  `pebsLieferungOeffnen(id)`, `pebsLieferungNeu()`, Ereignis `dexcom-daten` nach jedem Laden.
- Medikamente-Karte: Unter Verlauf › Bestand ist `_dexcomAnsicht()` = `keine` (Element im versteckten Halter).
  `_verlaufListe` mischt `_cgmLieferungen()` nach Zeit unter die Buchungen (`_cgmLieferungHtml`, Klasse `cgm-lief`, Aktionen
  `cgm-lieferung`, `cgm-lieferung-neu`). Der Abschnitt „Lieferungen (CGM)“ aus 1.24.0 ist wieder weg. Der Bestand wird hier
  nicht gebucht – die Zeile zeigt nur an; gezählt wird weiter im Dexcom-Teil (Lieferungen minus gesetzte Sensoren).

### Sensoren am CGM-Artikel im Bestand (ab 1.26.0)

- Nächster Schritt des Umzugs: Am aufgeklappten CGM-Artikel (`_cgmArtikel()`: `bestand_entity` = `sensor.dexcom_bestand`) steht
  die Liste der Sensoren (`_cgmSensorenHtml`, `_cgmSensorenInnen`, Behälter `.cgm-sensoren`; zuerst 5, `_cgmAlle`). Aktionen
  `cgm-sensor` (öffnet das Sensor-Fenster der Dexcom-Karte), `cgm-sensor-neu`, `cgm-alle`, `cgm-lieferungen` (Verlauf › Bestand
  mit Suche „Lieferung“). Im Reiter „Bestand“ ist `_dexcomAnsicht()` dafür `keine`, sobald es den CGM-Artikel gibt.
- Dexcom-Karte: `pebsSensoren()` (id, zeit, titel, status, cls, marken, laeuft), `pebsSensorOeffnen(id)`, `pebsSensorNeu()`.
  Nach `dexcom-daten` setzt die Medikamente-Karte nur `.cgm-sensoren` neu (offene Formulare im Bestand bleiben stehen).

### Postfach und CGM-Einstellungen hinter dem Zahnrad, Zahl am Reiter „Reklamationen“ (ab 1.27.0)

- Die Dexcom-Karte ist jetzt in jedem Reiter eingehängt (`_dexcomAnsicht()` gibt sonst immer `keine`), unsichtbar im Halter.
- Blauer Bereich: Abschnitt „CGM-Sensoren (Dexcom)“ (`_cgmEinstHtml`) mit Postfach-Stand (`pebsStand`, `[data-cgm-stand]`),
  „Jetzt im Postfach nachsehen“ (Aktion `cgm-postfach`, `PebsAktualisieren`; Ergebnis in `[data-cgm-meldung]`) und
  „CGM-Einstellungen öffnen“ (Aktion `cgm-einstellungen` → das Einstellungs-Fenster der Dexcom-Karte; seit
  1.29.0 steht das Formular selbst im blauen Bereich). Dexcom-Karte: `pebsPostfach()`, `pebsPostfachAbrufen()`, `pebsEinstellungenOeffnen()`.
- Reiter „Reklamationen“: graue Zahl der offenen Fälle (`pebsReklamationenOffen()`, `_cgmOffen`, `_cgmZahlSetzen` nach jedem
  `dexcom-daten` und nach dem Zeichnen). Ab 1.27.1 (Wunsch des Nutzers vom 31.12.2026) orange: zählt im Menü mit –
  „peBs Menü-Zahlen“ ab 2.17.0, Unterpunkt `reklamationen` der Medikamente-Karte, Quelle `sensor.dexcom_bestand`, Attribut
  `offene_reklamationen` (dieselbe Zählung wie `pebsReklamationenOffen()` – gleich halten). Die Karte setzt nur `.zahl`, die Farbe kommt von dort.

### Reiter „CGM“ entfernt (ab 1.28.0)

- `TABS` hat keinen Eintrag `sensoren` mehr, `_sensorenHtml` ist weg, `_dexcomAnsicht()` gibt nur noch `reklamationen` oder
  `keine`. Alte Sprünge (`?pebs_med=sensoren`, `tab: sensoren`, `?dexcom_frage=`) landen über `REITER_ALT` im Bestand; das
  Fenster zur Frage öffnet die unsichtbar eingehängte Dexcom-Karte selbst.
- Die Dexcom-Karte bleibt als Lieferant (Daten, Fenster) und für die Teilansichten: `kacheln` im Dashboard-Tab
  „Diabetes-Daten“, `reklamationen` im Reiter, `alles` auf der eigenen Seite `dexcom-bestand` (Seitenleiste, Option).
- Hinweise der Dexcom-Karte (Warnungen, „Grund?“) stehen nur in den Kästen in „Diabetes-Daten“, nicht in der Medikamente-Karte.

### CGM-Einstellungen im blauen Bereich, CGM-Erklärungen hinter dem Fragezeichen (ab 1.29.0)

- Wunsch des Nutzers (31.12.2026): auch die CGM-Einstellungen und die Hilfe wie bei den anderen Karten – blauer bzw. grüner Bereich.
- Dexcom-Karte: Ansicht `einstellungen` zeigt nur das Einstellungs-Formular, eingebettet statt als Fenster (`_eingebettet()`,
  Wirt als Kind der Karte im `<slot>`, `EINGEBETTET_CSS`: kein Kopf, Abschnitte als Balken, Fuß „Änderungen verwerfen“ /
  „Speichern“). `_dialogZu` baut dort das Formular neu aus den Daten, `disconnectedCallback` lässt es stehen (Entwurf bleibt),
  `_einstAuffrischen` füllt es nach dem Laden neu – nie, solange etwas geändert ist oder ein Feld ausgewählt ist.
  `pebsGeaendert()` (Vergleich mit `_dlg.f0`), Ereignis `dexcom-einst`, `pebsHilfe(was)`, Einstellung `hilfe: false`.
- Medikamente-Karte: zweites `<dexcom-karte>`-Element `_cgmEinstEl` (eigener Entwurf, stört die Fenster von `_dexcomEl` nicht),
  nach jedem Zeichnen in `[data-cgm-einst]` gehängt (`_cgmEinstEinsetzen`); oranger Punkt über `p.opt.geaendert` +
  `PebsLeiste.leiste`; nach seinem Laden holt `_dexcomEl` die Daten neu. Der Text des Abschnitts ändert sich nicht (Postfach-Stand
  wird nachträglich gesetzt), damit der Baustein mit `schonen` den Bereich stehen lässt.
- Erklärungen: `_cgmHilfe(was)` hängt die Texte der Dexcom-Karte an „Zum Reiter …“ (Bestand → Sensoren, Verlauf → Lieferungen,
  Reklamationen) und an „Allgemein“; Schlüssel `cgm-…`. In den Teilansichten der Dexcom-Karte stehen sie nicht mehr.
- Geprüft am 31.12.2026 im Test-Browser (echtes Chrome, echte Daten): Tippen, Punkt, Zuklappen mit Entwurf, Neuzeichnen,
  Fenster der anderen Karte daneben, Verwerfen, Speichern, Erklärungen je Reiter.

## Entscheiden im peBs Assistenten: Dexcom-Sendung (ab 1.30.0)

- Wunsch des Nutzers (31.12.2026/1.1.2027): Fragen stehen nur noch im Persönlichen Assistenten (peBs Assistent ab
  1.114.0, „Zu entscheiden“), ein Tipp in der Karte springt direkt zum Eintrag. Neu: Gruppe `dexcom_lieferung`
  („Dexcom: Was war in der Sendung?“) nach `packungen` – DHL-Sendungen mit Art `unbekannt`, nicht von Hand, nicht
  ausgeblendet. `logik.dexcom_lieferung_eintraege` (aus der Sicht `dexcom.kern._dienst_liste`) und
  `logik.dexcom_lieferung_auftrag` (Aktionen `eintragen` mit art/anzahl/modell → Dexcom-Dienst `lieferung` speichern,
  `ausblenden`); `kern._dienst_assistent_entscheiden` verzweigt nach dem Feld `gruppe`. `DEXCOM_ART`/`DEXCOM_MODELLE`
  in `logik.py` mit `dexcom/logik.py` (`ARTEN`, `MODELLE`) gleich halten. Test: `tests/test_logik.py`.
- Dexcom-Karte: `_imBerater()`, `_zumBerater(id)`; in `lieferungAnsicht` Knopf „Im Berater entscheiden“
  (`data-a="berater"`, `m.imBerater`), `_naechsteDa` springt bei einer unklaren Sendung dorthin. „Korrigieren“ bleibt.
- Es bleiben in den Karten: „Gezählt – wie viel ist da?“ (Eintragen), Korrigieren, Papierkorb-Rückfragen.
- 1.30.1: Gefragt wird nur nach Sendungen der letzten `logik.DEXCOM_FRAGE_TAGE` (60) Tage – beim ersten Lauf standen sechs Sendungen von 2021 bis 2024 im Assistenten. Die Karte zeigt den Knopf ebenfalls nur so lange.

## Entscheiden im peBs Assistenten: Rezept – für wen, zu welchem Artikel? (ab 1.31.0)

Wunsch des Nutzers vom 1.1.2027: die Frage „Für wen?“ überall im Persönlichen Assistenten, wo es Sinn macht.

- Eingelöste Rezepte, die `_dienst_rezept` nicht sicher zuordnen konnte (`daten["pruefen"]`, Einträge mit `rezept`),
  stehen unter „Zu entscheiden“ als Gruppe `rezepte` („Rezepte: Für wen – zu welchem Artikel?“) – nach `packungen`,
  vor `dexcom_lieferung` (`kern._rezepte_gruppe`). Achtung: `pr["art"]` ist die Art des Rezepts, nicht „rezept“.
- Der Artikel trägt die Person: Feld `artikel` (Auswahl „Name (Person)“, nur bestandsgeführte ohne verknüpften
  Bestand) und `menge` (leer = Menge vom Rezept). Der Hinweis sagt, was auf dem Rezept stand (Person erkannt /
  Name passt zu niemandem / keine Person) und nennt die wahrscheinlichen Artikel.
- Aktionen `buchen` (Formular) und `verwerfen` laufen über `_dienst_pruefen` – derselbe Weg wie in der Karte.
- Karte (`_pruefenHtml`): Ist der Assistent da (`_imBerater()`), steht je Rezept nur noch die Zeile mit
  „Für wen? Im Berater entscheiden“ (Sprung mit `gruppe: "rezepte", eintrag: <pruefen-id>`) und „Als neuen Artikel
  anlegen“ (Dateneingabe bleibt in der Karte). Ohne Assistent: Auswahl, Menge, Buchen, Verwerfen wie bisher.
- Test: `tests/test_kern.py::test_rezept_fuer_wen_im_assistenten`. Erklärung in der Karte: Reiter „Heute“, Hilfe.

## Auswahl als helles Feld mit Liste (ab 1.32.0, gemeinsamer Baustein `PebsAuswahl`, Fassung 2)

- Entscheidung des Nutzers (1.1.2027, aus der Liste aller 166 Auswahlfelder): Nur die von ihm genannten Felder bekommen
  das helle Feld mit Liste wie „Gerätekategorie“ in peBs Geräteverwaltung – hier: Kategorie (`e:art`), „Packung besteht aus“ (`e:teil_name`, mit Neu), Grund (`…grund_wahl`, mit Neu) und der Grund im Dexcom-Teil (`data-f="grund"`, mit Neu). Alle anderen Auswahlfelder
  (Filter, Sortierung, Person, Einstellungen, Einheiten …) bleiben normale Auswahlfelder – nicht von selbst umbauen.
- `PebsAuswahl` (Fassung 2) steht vor „✕ zum Leeren“ und ist in allen Karten mit diesem Baustein gleich – Änderungen
  überall mitziehen. Eingebunden mit `PebsAuswahl.anbinden(wurzel, "<Auswahl>")` nach `PebsLeeren.anbinden(…)`; welche
  Felder, steht nur in dieser Auswahl. Das `<select>` bzw. `<input list>` bleibt im HTML, der Baustein blendet es aus
  und löst beim Wählen `change` (bei Feldern auch `input`) aus.
- Fassung 2 kann: `<input list="…">` (Vorschläge als Liste, Neues über „Suchen oder neu …“, leeren über die erste
  Zeile; `data-pebs-aw-neu="aus"` = nur Vorhandenes), `<select data-pebs-aw-neu>` (Neues über das Suchfeld, die neue
  `<option>` trägt `data-pebs-aw-eigen`; der Wert des Attributs nennt eine Option, die nicht gezeigt wird),
  `data-pebs-aw-schmal` (nur so breit wie der Text).
- Eigene Namen für „Packung besteht aus“ (Wunsch: „editierbar und hinzufügbar“): `logik.teil_namen` = feste `TEILE` plus
  Namen, die ein Artikel benutzt (`ergebnis()["teil_namen"]`); ein eigener Name hat keine Einzahl und verschwindet, wenn
  ihn kein Artikel mehr trägt. Test `test_eigene_teil_namen_in_der_auswahl`.
- Grund: „Neuer Grund …“ steht nicht mehr in der Liste (Attributwert), Neues kommt als normaler Wert; Dexcom merkt es
  über `f.grund_eigen` (`_dlgFeld`) und schickt dann `merken`/`grund_merken` wie bei „+ Neuer Grund …“.
- Geprüft am 1.1.2027: der Baustein allein im Test-Browser (Handybreite); diese Karte nicht im Bild.

## Packungseinheit umbenennen, Einzahl und Mehrzahl in einem Namen (ab 1.33.0)

- Wunsch des Nutzers (1.1.2027): eine vorhandene Einheit von „Packung besteht aus“ umbenennen, und alle Artikel, die sie
  tragen, bekommen den neuen Namen von selbst; Einzahl/Mehrzahl über „Kartusche(n)“ – „für alle Mehrzahlfelder“.
- `logik.formen(name)` („Kartusche(n)“ → Einzahl „Kartusche“, Mehrzahl „Kartuschen“; Endung 1–3 Buchstaben in Klammern
  direkt am Wort) und `logik.wort(name, anzahl, einzahl)` – gilt für Teilstücke (`teil_wort`) und die Einheit
  (`menge_text`). Karte: `wortFormen`/`wortForm` (gleiche Regel – gleich halten), `mengeText`. Neue Felder mit
  Mehrzahl-Namen immer über `wort` bzw. `wortForm` ausgeben.
- Gespeichert bleibt der Name, wie eingegeben (`a["teil_name"]` = „Kartusche(n)“). `ergebnis()` liefert je Artikel
  `teil_name` (Mehrzahl, für die Anzeige), `teil_einzahl` und `teil_roh` (gespeicherter Name, fürs Formular).
- Umbenennen: Dienst `einstellungen` mit `teil_von`/`teil_nach` → `logik.teil_umbenennen` (alle Artikel mit dem Namen;
  Teilstücke ohne Namen zählen als „Stück“; nur der Name ändert sich). Karte: Knopf „… umbenennen“ neben der Auswahl
  im Formular (`teil-um`, `teil-um-ok`, Werte `teil_um`/`teil_neu` im Formular). Feste Namen (`TEILE`) bleiben in der Liste.
- Test: `tests/test_teile.py::test_einzahl_mehrzahl_in_einem_namen_und_umbenennen`. Karte nur mit `node --check` geprüft.

## Felder im Karten-Editor (ab 1.34.0)

- Wunsch des Nutzers (1.1.2027): alles im gewohnten Editor von Home Assistant in Feldern ändern, nie nur im Code.
- Gemeinsamer Baustein `PebsFelder` (gleich in allen peBs-Karten): Karten geben `PebsFelder.form([...])` in `getConfigForm()`
  zurück, Zeilen einer Entitäten-Karte `PebsFelder.element([...])` in `getConfigElement()`. Jede neue Einstellung dort eintragen.
- Regeln: lange Listen ans Ende, Überschriften nach oben; keine Listen in Listen (flache Felder nehmen und in `setConfig`
  umrechnen); Schalter nur so, dass „aus“ der Standard ist (`ohne_…`), weil ein fehlender Wert als „aus“ erscheint; Auswahlwerte
  als Text. `PebsFelder.sauber(config)` vor dem Mischen mit Standardwerten, geleerte Felder kommen als `undefined`.

## Zeit eines Wechsels ändern, „Gewechselt um …“ und Wechsel aus Sensor (ab 1.35.0)

- Wunsch des Nutzers (2.1.2027): Im Verlauf eine Änderungsmöglichkeit – „Gewechselt“ (Reservoir, Infusionsset) wird oft erst
  Stunden später angetippt, gespeichert war dann die Zeit des Antippens, ohne Tag und Uhrzeit wählen zu können. Idee dazu:
  die Zeit von selbst übernehmen. Die Zeit, seit der „Wechsel fällig“ in „Heute“ steht, taugt dafür nicht (das ist nur
  letzter Wechsel + Intervall, sichtbar ab 0 Uhr des Tages) – richtig ist die Meldung des Diabetes-Systems.
- Zeit ändern: Dienst `wechsel_aendern` (buchung, am) → `logik.wechsel_zeit_aendern`. Ändert nur `b["wann"]` (dazu
  `wann_art` hand|sensor, `wann_vorher` = ursprüngliche Zeit, `geaendert`, Text) – nie Menge oder Bestand, keine Frist.
  `letzter_wechsel` folgt, wenn die Buchung der letzte Wechsel war oder wird (`wechsel_letzte`); `vorher` des folgenden
  Wechsels wird mitgezogen, damit „rückgängig“ auf die berichtigte Zeit zurückfällt. `z` bleibt der Zeitpunkt des Buchens.
  Seit 1.41.0 zeigen und sortieren beide Listen nach der wirklichen Zeit (`eintrag_zeit`), nicht mehr nach `z`.
- `wann_art` an neuen Wechsel-Buchungen: `jetzt` („Gewechselt“ ohne Zeit), `hand` (Zeit angegeben oder geändert), `sensor`.
  Ältere Buchungen haben es nicht: `wechsel_angetippt` wertet dann `wann` ≈ `z` (90 s) als „nur angetippt“.
- Wechsel aus Sensor: `verbrauch.wechsel_entity` (Zeitstempel-Sensor „zuletzt gewechselt“; Feld „Wechsel aus Sensor“ unter
  „Bearbeiten“, leer = alles wie bisher). `kern._wechsel_sensor` im Minutentakt → `logik.wechsel_aus_sensor`:
  Ab 1.35.1 zählt allein die gemeldete Zeit, nie das Intervall (Wunsch des Nutzers vom 2.1.2027: der Rhythmus verschiebt
  sich ständig; 1.35.0 übersah Wechsel, die weniger als ein halbes Intervall nach dem letzten lagen). Stammt der letzte
  Wechsel vom Sensor: jede Meldung mehr als `WECHSEL_GLEICH` (30 min) später → abbuchen (`quelle: sensor`, `wann` =
  gemeldete Zeit). War er nur angetippt: Meldung zwischen dem Wechsel davor (`vorher`) und 1 h nach dem Tipp
  (`WECHSEL_TIPP_VORHER`) → derselbe Wechsel, nur die Zeit berichtigen; später → neu. Selbst eingetragene Zeit bleibt.
  Nur bei „laut Plan“ angenommenen Wechseln gilt noch das halbe Intervall. Der Sensor kennt nur den letzten Wechsel: zwei
  Wechsel zwischen zwei Abrufen ergeben eine Buchung (in der Hilfe erklärt). Das Intervall steuert sonst nur „Wechsel
  fällig“ und die Reichweite. Jede gemeldete Zeit wird genau einmal
  verarbeitet (`a["sensor_wechsel"]`), ein zurückgenommener Wechsel kommt also nicht wieder. „Gewechselt“ nach einer
  Sensor-Buchung bestätigt nur (`wechsel_von_hand` kennt `quelle: sensor`) und lässt deren Zeit stehen. Nicht
  bestandsgeführte und verknüpfte Artikel: nur `letzter_wechsel`. Die Meldung des Diabetes-Systems kommt oft erst 1–17
  Stunden nach dem Wechsel in Home Assistant an – deshalb nie auf „sofort“ bauen.
- Karte: `_wForm` {k: `a:<Artikel>` („Gewechselt um …“ in „Heute“ und am Artikel), zeit}, `_wFormHtml`, Aktionen
  `wzeit-form|wzeit-zu|wzeit-speichern`, Feld `wechselzeit`. Das frühere „Zeit ändern“ an der Zeile im Verlauf gibt es seit
  1.41.0 nicht mehr – dort öffnet jede Zeile ihr Formular (unten, „Jede Zeile im Verlauf ändern“); der Dienst bleibt.
- Tests: `tests/test_wechsel_zeit.py`. Geprüft am 2.1.2027 im Test-Browser (echtes Chrome): Formular in „Heute“, in
  Verlauf › Bestand und in „Einnahmen & Verbrauch“, die Dienstaufrufe stimmen.

## Verbrauch „Mit jedem Wechsel eines anderen Artikels“ (ab 1.36.0)

- Wunsch des Nutzers (2.1.2027): Insulin nicht nach Rhythmus („10 ml alle 3 Tage“) rechnen, sondern je Reservoirwechsel 3 ml.
  Eine Flasche mit 10 ml reicht für drei Reservoire, der letzte Milliliter bleibt zum luftfreien Aufziehen drin und wird
  weggeworfen – also 3 + 3 + 4 ml.
- `verbrauch` = {art: `folge`, artikel: Kennung des gewechselten Artikels (muss `intervall` haben, `_folge_pruefen`), menge,
  rest_weg}. `logik.folge_menge` rechnet je Wechsel (Abzug, weggeworfener Rest) allein aus Bestand und Teilstückgröße (`teil`):
  Die angebrochene Flasche ist `bestand % teil`, es gibt keinen eigenen Zähler – „Gezählt“ stellt also auch das richtig.
- Gebucht wird in `kern._folge_buchen`, aufgerufen an jeder Stelle, an der ein Wechsel neu entsteht (Sensor, „Gewechselt“, Push,
  laut Plan) – beim bloßen Bestätigen oder Zeit-Ändern nicht. Buchung `art: folge`, `wann` = Wechselzeit, `zu` = Kennung der
  Wechsel-Buchung: `_storno` des Wechsels nimmt sie mit zurück, `wechsel_zeit_aendern` zieht `wann` mit. Neue Stellen, die
  Wechsel buchen, müssen `_folge_buchen` ebenfalls aufrufen.
- Wurde der Bestand nach dem Wechsel gezählt (`korrektur`/`anfang` mit `z` nach der Wechselzeit), wird nicht noch einmal
  abgezogen – die Sensor-Meldung kommt oft Stunden später.
- Reichweite: `folge_anzahl` (so viele Wechsel reicht der Vorrat, `wechsel_uebrig`) × `wechsel_abstand` (Schnitt der letzten zehn
  echten Abstände, ab drei Abständen; vorher der Rhythmus). „Wechsel fällig“ gibt es für solche Artikel nicht.
- Kopie für eine andere Person: Verbrauch wird „nach Bedarf“. Alle aktiven Artikel mit demselben Geber buchen ab – eine zweite
  Insulinpackung als eigener Artikel deshalb pausieren. Tests: `tests/test_folge.py`.

## Zusätzlichen Wechsel von Hand nachtragen (ab 1.36.1)

- „Gewechselt um …“ steht auch am Artikel im Reiter „Bestand“. Liegt die Zeit mehr als 30 min (`WECHSEL_GLEICH`) neben einem
  Sensor-Wechsel, ist es ein zusätzlicher Wechsel und bucht ab; näher dran bestätigt sie ihn nur und ändert die Zeit. Liegt sie vor
  dem letzten bekannten Wechsel, bleibt `letzter_wechsel` stehen (Buchung ohne `vorher`).
- Warum 30 min: In den YourLoops-Daten des Nutzers (29.8.2026–1.1.2027, 44 Reservoirwechsel) kamen zwei Meldungen nach 3 bzw. 1 min
  doppelt – derselbe Vorgang, kein zweites Reservoir. Echte kurze Abstände gibt es beim Katheter (Set neu gesetzt nach 1,2 h,
  sonst ab 26 h). Nicht „zwei Meldungen kurz hintereinander = zwei Wechsel“ einbauen.
- Abruf von YourLoops alle 5 min; der Dienst `yourloops.meldungen` hätte die ganze Liste der Wechsel, falls der Sensor (nur der
  letzte) je nicht reicht. Der Nutzer will das nicht automatisch, sondern trägt Ausnahmen selbst ein (2.1.2027).

## Jede Frage bringt ihre Belege mit (ab 1.37.0, Regel für alle peBs-Integrationen)

- Nutzer, 2.1.2027: Jede Frage im Persönlichen Assistenten muss alles direkt dabeihaben, was man zum Beantworten braucht.
- Rezept: `logik.rezept_belege` (Dokument, Tabelle „Vom Rezept“ mit Medikament, Menge, Person, Dosierung und den passenden
  Artikeln mit Bestand). Das Dokument schickt peBs Assistent ab 1.119.0 im Dienst `rezept` mit (`dokument`, `paperless_id`).
- Dexcom-Sendung: `logik.sendung_belege` (Mails von DHL, Link zur Sendungsverfolgung unter `quellen`, letzte bekannte
  Lieferungen zum Vergleich). Packungsfotos hatten ihre Fotos schon.
- Prüfen: `pebs_assistent.fragen_pruefen` nennt Fragen ohne Belege. Tests: `test_belege_in_der_frage` (logik, kern).

## Groß ansehen und drucken (ab 1.39.0, gemeinsame Ansicht im peBs Assistenten)

- Wunsch des Nutzers vom 2.1.2027: „Drucken“ und Zoomen mit zwei Fingern überall, wo ein Dokument, ein Foto „oder sonst
  irgendwas“ angezeigt oder geöffnet wird. Die Ansicht liegt einmal im peBs Assistenten (ab 1.122.0,
  `frontend/pebs-ansehen.js`; Abschnitt „Gemeinsame Ansicht“ in dessen CLAUDE.md, Angaben in dessen README).
- Hier nur das Merkmal `data-pebs-ansehen` (Helfer `pebsAnsehen`, `pebsAnsehenDa`, `pebsPaperless` – gleich in allen
  peBs-Karten): Den Tipp fängt der Assistent am `document` ab, die Karte sieht ihn nicht. Ohne Assistenten bleibt alles wie
  vorher. Stellen: Etikett-Foto und Vorschaubilder beim Fotografieren (`pebs-medikamente-dexcom.js`).
- Neue Stellen, die eine Datei zeigen oder öffnen, ebenso bauen – nicht mit `window.open` auf eine Datei. Ausdrückliche
  Knöpfe „In Paperless“ und „Öffnen“ bleiben.


## Aufklappen statt Springen, Doppelpfeil an jeder Zeile (ab 1.40.0)

- Regeln des Nutzers (2.1.2027) für alle peBs-Karten: (1) „So wenig wie möglich rumspringen“ – was er antippt, öffnet sich
  genau dort als aufklappender Bereich; springen darf nur der Weg in den Persönlichen Berater. (2) Jede aufklappbare Zeile
  hat rechts einen Doppelpfeil (kein einfacher Pfeil links – der sieht aus wie ein Haken), reagiert auf ganzer Breite und
  hat unten eine Zeile „Zuklappen“, ebenfalls auf ganzer Breite.
- Baustein `PebsKlappen` (Stand 02.01.2027, gleich in allen Karten) kann das auch für Bereiche mit eigenem Verfahren:
  `${PebsKlappen.kopf(offen)}` in die Zeile oben (`kopf(offen, true)` mit dem Wort „aufklappen“, `kopf(offen, false, true)`,
  wenn der Inhalt in derselben Zeile steckt), `${PebsKlappen.fuss('data-aktion="…"')}` ans Ende mit denselben data-Angaben,
  `${PebsKlappen.kopfKlein(offen)}` an kleine Knöpfe. Keine eigenen `mdi:chevron-up/down` mehr in solche Zeilen.
- Baustein `PebsEinblenden` („An Ort und Stelle aufklappen“, gleich in allen Karten): `PebsEinblenden.fuer(this)` mit `.aktionen` (wer
  bekommt den Doppelpfeil) und `.orte`; beim Antippen `.umschalten(el, () => html)`, nach jedem Zeichnen und vor dem Anbinden der
  Klicks `.zeichnen()`, beim Wechsel des Reiters `.leeren()`.

## Jede Zeile im Verlauf ändern (ab 1.41.0)

- Wunsch des Nutzers (2.1.2027, Bildschirmfoto „Einnahmen & Verbrauch“: ein nachts eingetragener Insulin-Verbrauch stand am
  falschen Tag statt beim Reservoirwechsel): Alle Buchungen müssen änderbar sein – Datum „und was auch immer noch dazugehört“.
- Dienst `eintrag_aendern` (eintrag = Kennung der Buchung oder Schlüssel der Einnahme; am, zu, menge, bestand, status, grund,
  notiz, verfall, loeschen). Nur mitgeschickte Felder ändern sich. `kern._dienst_eintrag_aendern` → `_einnahme_aendern`
  (laut Plan; auch über ihre Buchungen `einnahme`/`nicht_genommen`) oder `_buchung_aendern`. Erst alles prüfen, dann ändern.
- Regeln für den Bestand (gelten auch für neue Stellen):
  - Tag und Uhrzeit ändern nie den Bestand. Liegt zwischen alter und neuer Zeit eine Zählung, sagt es die Antwort.
  - Menge: `logik.menge_aendern` zieht den Bestand und den „Bestand danach“ der späteren Buchungen mit – bis zur nächsten
    Zählung (`gezaehlt`): Die nimmt den Unterschied in ihrer Menge auf, der gezählte Bestand bleibt.
  - Löschen = `_zuruecknehmen` → `_storno`, ohne die 7 Tage von `rueckgaengig`. Wurde danach gezählt (`gezaehlt_danach`),
    bucht das Zurücknehmen nichts (gilt seit 1.41.0 für jedes `_storno`). Ein älterer Wechsel lässt `letzter_wechsel` stehen.
  - Wird etwas mit einer Zeit vor der letzten Zählung eingetragen (`buchen` › verbraucht mit `am`/`um`, Status einer älteren
    Einnahme), steckt es schon im gezählten Bestand: Buchung mit `ohne` und `vor_zaehlung` („schon gezählt“), nichts
    abgebucht – dieselbe Regel wie bei `_folge_buchen`. Zählungen tragen `gezaehlt: True`, ältere erkennt man am Text „Gezählt“.
- Zeiten: `logik.eintrag_zeit` = `um` oder `wann` oder `z`; `z` bleibt der Zeitpunkt des Buchens. `ergebnis()["buchungen"]` ist
  danach sortiert (`wirklich`), Verlauf › Bestand zeigt und sortiert ebenso. Eine Einnahme laut Plan darf bis zu 7 Tage
  (`AENDERN_SPANNE`) neben dem Plan liegen; ab 12 Stunden Abstand steht sie am wirklichen Tag (`plan_tag` = geplanter Tag).
- Verbrauch zu einem Wechsel: `zu` = Kennung der Wechsel-Buchung, auch für „Verbraucht“ von Hand (nicht nur `folge`). Er geht
  mit, wenn der Wechsel verschoben oder gelöscht wird; eine danach von Hand geänderte eigene Zeit bleibt stehen.
- Notiz: bei „Verbraucht“ und „Zugang“ der Text der Buchung, sonst Feld `notiz` (`notiz_lesen`, `notiz_setzen`).
- Karte: `_vForm` {zeile, a: Angaben, w: Eingaben, grundNeu, loeschen}; `_eintragAngaben` (aus Buchung oder Protokoll-Eintrag),
  `_eintragKopf` (Zeile antippbar mit Doppelpfeil), `_vFormHtml`, `_eintragDaten` (nur Geändertes), Felder `vf:<name>`, Aktionen
  `eintrag|eintrag-status|eintrag-zu|eintrag-loeschen|eintrag-doch|eintrag-weg|eintrag-speichern`. Kennung der Zeile mit
  Vorsatz je Liste (`p:` Einnahmen & Verbrauch, `v:` Bestand, `d:` am Artikel, `a:` „Alle im Verlauf“), damit nur die angetippte
  aufgeht. Nach dem Speichern rollt die Karte zur Zeile (sie kann an einem anderen Tag stehen) und hebt sie kurz hervor; der
  Hinweis zum Bestand kommt unten am Bildschirm (`hass-notification`). Dexcom-Sensoren und Transmitter öffnen ihr eigenes
  Fenster (`pebsSensorOeffnen`, `pebsTransmitterOeffnen`).
- „Verbraucht“ am Artikel hat seitdem „Wann“ und „Zusammen mit dem Wechsel von“ (`v_am`, `v_zu`).
- Tests: `tests/test_eintrag_aendern.py`. Geprüft am 2.1.2027 im Test-Browser (echtes Chrome, echte Dienste der Integration,
  erfundene Daten, Tablet- und Handybreite): Verbrauch auf den Wechsel legen, Einnahme ändern, löschen, zuklappen, am Artikel.

## Rückweg aus dem peBs Assistenten (Erklärung ab 1.41.1)

- Regel des Nutzers vom 2.1.2027 für alle peBs-Karten: Ein Sprung in den Berater endet genau beim Eintrag, „Zurück zu …“ und die
  Zurück-Geste führen wieder an dieselbe Stelle hier – ist der Eintrag dort erledigt, zum nächsten.
- Das macht allein `pebs-rueckweg.js` im Repo peBs-ha-assistent (ab 1.126.0, Abschnitt „Sprung direkt zum Eintrag“ in dessen
  CLAUDE.md); hier ist dafür kein Code nötig. Voraussetzung: Der Knopf trägt die Kennung in einem `data-`Merkmal, und dieselbe geht
  als `eintrag` an `oeffnen`. Neue Felder für Reiter oder Filter dort in `FELDER` aufnehmen oder in `pebsZustand()` nennen.
- Erklärt hinter dem Fragezeichen („Sprung in den Berater – und genau dorthin zurück“); `werkzeuge/karten_pruefen.py` prüft das.
- Läuft seit dem Neustart am 2.1.2027 um 16:32; `eintrag_aendern` mit `zu` dort an einer echten Buchung benutzt (Zeit übernommen,
  Bestand unverändert). Das Formular in der Karte hat der Nutzer noch nicht zurückgemeldet.

## Reiterleiste halten (ab 1.41.2, gemeinsamer Baustein `PebsReiter`)

- Anlass (2.1.2027, zuerst in peBs Kontoauszüge 1.69.1 aufgefallen): Passt die Reiterleiste `.tabs` nicht ins Bild, sprang sie bei jedem
  Neuzeichnen an den Anfang zurück, der angetippte Reiter war nicht mehr zu sehen.
- `PebsReiter` steht vor „✕ zum Leeren“ und ist in allen Karten damit gleich – Änderungen überall mitziehen. Eingebunden mit
  `PebsReiter.anbinden(this.shadowRoot)` nach `PebsLeeren.anbinden(…)`. Er merkt sich, wie weit die Leiste gerollt ist, setzt das vor dem
  nächsten Bild wieder ein und rollt nach einem Reiterwechsel nur so weit, dass der gewählte ganz zu sehen ist.
- Der gewählte Reiter muss `an`, `aktiv` oder `aria-selected="true"` tragen. Karten, deren Leiste beim Neuzeichnen dasselbe Element bleibt
  (BVB, FRITZ!Box, Kaufwünsche), brauchen ihn nicht. Kontoauszüge hat dafür `_reiterHalten`.
- Geprüft am 2.1.2027 im Test-Browser (echtes Chrome, leere Inhalte, 360, 390 und 820 px breit), nicht auf einem echten Gerät.
