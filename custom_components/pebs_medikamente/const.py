"""Feste Werte für peBs Medikamente."""

from __future__ import annotations

DOMAIN = "pebs_medikamente"
NAME = "peBs Medikamente"
VERSION = "1.41.1"
HERKUNFT = "peBs Medikamente"  # so heißt die Karte als Herkunft von Fragen an Claude (peBs Assistent)

SPEICHER_SCHLUESSEL = "pebs_medikamente"
SPEICHER_VERSION = 1
SPEICHER_VERZOEGERUNG_S = 5

STATIC_URL = "/pebs_medikamente_static"
KARTE_DATEI = "pebs-medikamente-karte.js"
KARTE_URL = f"{STATIC_URL}/{KARTE_DATEI}?v={VERSION}"
PANEL_PFAD = "pebs-medikamente"
PANEL_ELEMENT = "pebs-medikamente-panel"
STANDARD_TITEL = "Medikamente"
# Dexcom-Teil (früher Integration peBs Dexcom Sensorbestand): eigene Karte custom:dexcom-karte und Seite <dexcom-panel>
DEXCOM_KARTE_URL = f"{STATIC_URL}/pebs-medikamente-dexcom.js?v={VERSION}"

# Optionen (Einrichtung → Konfigurieren)
OPT_SEITENLEISTE = "seitenleiste"
OPT_TITEL = "titel"

# Websocket
WS_DATEN = "pebs_medikamente/daten"
WS_ABO = "pebs_medikamente/abonnieren"
SIGNAL_NEU = "pebs_medikamente_neu"

# Dienste
DIENST_ARTIKEL = "artikel"
DIENST_BUCHEN = "buchen"
DIENST_EINNAHME = "einnahme"
DIENST_WECHSEL = "wechsel"
DIENST_WECHSEL_AENDERN = "wechsel_aendern"  # ab 1.35.0: Zeit eines gebuchten Wechsels berichtigen
DIENST_EINTRAG_AENDERN = "eintrag_aendern"  # ab 1.41.0: eine Zeile im Verlauf ändern oder löschen
DIENST_BESTELLT = "bestellt"
DIENST_REZEPT = "rezept"
DIENST_PRUEFEN = "pruefen"
DIENST_SCAN = "scan"
DIENST_RUECKGAENGIG = "rueckgaengig"
DIENST_EINSTELLUNGEN = "einstellungen"
DIENST_TEST_PUSH = "test_push"
DIENST_URLAUB = "urlaub"  # Urlaubszeiten: befristet andere Einnahmezeiten (ab 1.17.0)
DIENST_LISTE = "liste"
DIENST_PROTOKOLL = "protokoll"  # Einnahmen mit Uhrzeit und Grund (ab 1.9.0)
DIENST_CLAUDE_ANTWORT = "claude_antwort"  # peBs Assistent: Antwort zu einer nachgeschlagenen PZN (ab 1.4.0)
DIENST_PACKUNG = "packung"  # peBs Assistent: Angaben von einem Packungsfoto (ab 1.4.0)
DIENST_ASSISTENT_OFFEN = "assistent_offen"  # „Zu entscheiden“ im peBs Assistenten
DIENST_ASSISTENT_ENTSCHEIDEN = "assistent_entscheiden"
DIENST_VERBUND_KORREKTUR = "verbund_korrektur"  # ab 1.12.0: Dokument im peBs Assistenten zurücknehmen
DIENSTE = (DIENST_ARTIKEL, DIENST_BUCHEN, DIENST_EINNAHME, DIENST_WECHSEL, DIENST_WECHSEL_AENDERN,
           DIENST_EINTRAG_AENDERN, DIENST_BESTELLT, DIENST_REZEPT,
           DIENST_PRUEFEN, DIENST_SCAN, DIENST_RUECKGAENGIG, DIENST_EINSTELLUNGEN, DIENST_TEST_PUSH, DIENST_LISTE,
           DIENST_PROTOKOLL, DIENST_URLAUB,
           DIENST_CLAUDE_ANTWORT, DIENST_PACKUNG, DIENST_ASSISTENT_OFFEN, DIENST_ASSISTENT_ENTSCHEIDEN,
           DIENST_VERBUND_KORREKTUR)
NUR_ANTWORT = (DIENST_SCAN, DIENST_LISTE, DIENST_PROTOKOLL, DIENST_ASSISTENT_OFFEN)
# Dienste des Dexcom-Teils: pebs_medikamente.dexcom_<name> (Felder und Antworten wie früher dexcom_bestand.<name>)
DEXCOM_DIENSTE = ("dexcom_liste", "dexcom_sensor", "dexcom_foto", "dexcom_reklamation", "dexcom_vorzeitig",
                  "dexcom_fall", "dexcom_lieferung", "dexcom_loeschen", "dexcom_inventur", "dexcom_transmitter",
                  "dexcom_rezept", "dexcom_einstellungen", "dexcom_gmail", "dexcom_pruefen", "dexcom_test_push",
                  "dexcom_mails", "dexcom_mails_uebernehmen")
DEXCOM_NUR_ANTWORT = ("dexcom_liste", "dexcom_mails")
# Darf auch ohne Benutzer (Automationen, andere Integrationen wie peBs Assistent) aufgerufen werden – alle Dienste;
# mit Benutzer gilt „nur für Administratoren“ aus den Einstellungen.

# Push (Home-Assistant-App): Knöpfe in der Benachrichtigung
AKTION_EREIGNIS = "mobile_app_notification_action"
AKTION_PRAEFIX = "PEBSMED_"
PUSH_GRUPPE = "pebs_medikamente"
PUSH_KANAL = "Medikamente"  # nur Einnahmen (ab 1.14.0) – der Ton dafür lässt sich in Android getrennt einstellen
PUSH_KANAL_VORRAT = "Medikamente Vorrat"  # Nachbestellen und Wechsel
PUSH_KANAL_ALARM = "alarm_stream"  # Vorgabe der Home-Assistant-App: Wecker-Lautstärke, auch bei stummem Handy
REGEL_FENSTER_TAGE = 2  # so weit zurück sucht der Takt nach verschobenen, noch nicht gebuchten Einnahmen
PUSH_SPAETESTENS_MIN = 30  # ältere fällige Einnahmen (z. B. nach einem Neustart) ohne Push nachbuchen
WECHSEL_PUSH_STUNDEN = 6
NACHBESTELLEN_ALLE_MIN = 10

# Takt
TAKT_S = 60
ERSTER_TAKT_S = 15

STANDARD_EINSTELLUNGEN: dict = {
    "notify": [],
    "push_einnahme": True,
    "push_nachbestellen": True,
    "push_wechsel": True,
    "ruhe_von": 22,
    "ruhe_bis": 7,
    "vorlauf": 14,
    "knapp": 5,
    "spaeter_min": 15,
    "wdh_an": True,
    "wdh_min": 10,
    "wdh_dauer": 60,
    "wdh_alarm_ab": 2,
    "schlafenszeit": "23:00",
    "link": "",
    "nur_admins": False,
}

# peBs Assistent (Rezeptliste): offene Rezepte zum Artikel anzeigen
ASSISTENT_DOMAIN = "pebs_assistent"
ASSISTENT_FRAGE = "frage"
ASSISTENT_REZEPTE = "sensor.pebs_assistent_rezepte"

BUCHUNGEN_KARTE = 400
