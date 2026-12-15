# Hinweise für Claude

## Versionsnummern und Releases

- Jede Änderung an `custom_components/` bekommt eine neue Versionsnummer `x.y.z`: Fehlerbehebung → z, neue Funktion → y, große Umstellung → x.
- Die Nummer steht an diesen Stellen und muss überall gleich sein (der Test `tests/test_paket.py` prüft das):
  - `custom_components/pebs_medikamente/manifest.json` („version“)
  - `custom_components/pebs_medikamente/const.py` (`VERSION`)
  - `custom_components/pebs_medikamente/frontend/pebs-medikamente-karte.js` (`VERSION`)
- Nach dem Push auf `main` legt die Action „Release“ (`.github/workflows/release.yml`) Tag und GitHub-Release mit dieser Nummer an (ohne „v“, z. B. `1.0.0`). Die Commit-Texte seit dem letzten Release werden zu den Release-Notes, die Home Assistant im Update-Dialog zeigt – deshalb als Betreff „x.y.z: Was ist neu“ und darunter kurz auf Deutsch, was sich ändert.
- Ohne neue Nummer gibt es kein Release, und der Marketplace in Home Assistant bietet kein Update an; die Action schlägt dann fehl. Tags und Releases nicht von Hand anlegen oder verschieben.
- In Home Assistant installieren: warten, bis GitHub das Release in der Liste zeigt (`gh api repos/bryce2071/peBs-ha-medikamenten-verwaltung-einnahmeplan/releases --jq '.[0].tag_name'`), dann im Marketplace `update_information` und `download` für dieses Repo, danach Home Assistant neu starten. Arbeiten gleichzeitig andere Sitzungen über dieselbe MCP-Verbindung mit Home Assistant, starten sie nach ihren Updates ebenfalls neu – vor Prüfungen im Supervisor-Log nachsehen.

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
  Seitenleiste), `config_flow.py` (nur Seitenleiste und Titel), `sensor.py`, `diagnostics.py`.
- Bestand: Ein Artikel gehört genau einer Person (`person.…` oder leer). Derselbe Artikel für eine andere Person ist ein
  eigener Artikel – nie zusammenzählen. Abgebucht wird beim Plan zur Einnahmezeit (Status `auto`), „nicht genommen“
  bucht zurück (`ABGEBUCHT` in `kern.py` hält Status und Bestand zusammen). Verknüpfte Artikel (`bestand_entity`, z. B.
  `sensor.dexcom_bestand`) werden nie gebucht – nur angezeigt; ihre Nachbestell-Meldungen kommen aus der anderen
  Integration.
- Daten, die nur im Speicher stehen: `stand.plan_bis` und `sensor_tage` werden nicht bei jedem Takt gespeichert (der Takt
  holt nach einem Neustart nach; doppelt gebucht wird nichts, weil jede Einnahme einen Eintrag in `einnahmen` hat).
  `NACHHOLEN_TAGE` muss kleiner bleiben als `EINNAHMEN_TAGE`.
- peBs Assistent (Repo peBs-Assistent): Der Assistent ruft bei jedem Wechsel eines Rezepts auf „eingelöst“ bzw. zurück
  auf „offen“ den Dienst `pebs_medikamente.rezept` auf (id, status, medikament, menge, fuer, pzn, art) und zeigt den
  `text` der Antwort am Rezept. Ändern sich Dienst, Felder oder Antwort, dort (`kern.py`, `_rezept_weitergeben`)
  mitziehen. Die Karte liest offene Rezepte aus `sensor.pebs_assistent_rezepte` (Attribut `rezepte`) und fragt Claude
  über `pebs_assistent.frage` (Herkunft „peBs Medikamente“, Schlüssel wie im Baustein „Weitergeben“).
- Karte `frontend/pebs-medikamente-karte.js`: oben eigene Hilfen, dann die Bausteine „gleich in allen peBs-Karten“
  (Rückmeldung beim Speichern, Aktualisieren-Knopf, ✕ zum Leeren, Markieren, Weitergeben) unverändert aus der Karte
  des peBs Assistenten – ändern sie sich dort, hier ersetzen; danach die Karte selbst und `<pebs-medikamente-panel>`
  für die Seitenleiste. `frontend/pebs-medikamente-dm.js` ist der Data-Matrix-Leser aus peBs Dexcom Sensorbestand
  (`dexcom-dm.js`); Verbesserungen dort hierher übernehmen. Ohne eigene `VERSION` (die Action „Release“ prüft jede
  Versionsnummer in `frontend/*.js`).
- Neue Funktionen in der Karte immer auch in der zugeklappten Erklärung „So funktioniert's“ des Reiters beschreiben.
- `tests/ha_attrappe.py` bildet die genutzten Home-Assistant-Schnittstellen nach (Kopie aus peBs Assistent, angepasst).

## Geplant

- peBs Dexcom Sensorbestand ganz übernehmen (Lieferungen aus Mails, Etikett-Fotos, Transmitter, Reklamationen, vorzeitig
  beendete Sensoren) – bis dahin ist der Dexcom-Bestand ein verknüpfter Artikel (`bestand_entity`).
