"""Konstanten des Dexcom-Teils (früher Integration „peBs Dexcom Sensorbestand“, Domain dexcom_bestand)."""

from __future__ import annotations

ALT_DOMAIN = "dexcom_bestand"  # frühere eigene Integration: läuft sie noch, wartet der Dexcom-Teil
NAME = "Dexcom Sensorbestand"
GERAET = "Dexcom"  # Gerätename; die Sensoren heißen damit „Dexcom Bestand“, „Dexcom Sensorende“, „Dexcom Lieferung“

# Daten: <config>/dexcom/ (wie in der früheren Integration und der Pyscript-Fassung davor)
ORDNER = "dexcom"
DATEINAME = "dexcom.json"
MAILDATEINAME = "mails.json"
FOTOORDNER = "fotos"
FOTO_MAX = 6_000_000
SICHERUNGEN = 14

# Anzeige (gleiche Entitäts-IDs wie vorher)
SENSOR_BESTAND = "sensor.dexcom_bestand"
SENSOR_ENDE = "sensor.dexcom_sensor_ende"
SENSOR_LIEFERUNG = "sensor.dexcom_lieferung"
SIGNAL_AKTUALISIERT = "pebs_medikamente_dexcom_aktualisiert"

# Karte und Seitenleiste (Karte custom:dexcom-karte, Seite <dexcom-panel> wie vorher)
KARTE_DATEI = "pebs-medikamente-dexcom.js"
PANEL_PFAD = "dexcom-bestand"
PANEL_ELEMENT = "dexcom-panel"

# Einstellungen (in peBs Medikamente: Optionen des Eintrags unter „dexcom“ → „optionen“)
OPT_DEXCOM = "dexcom"
CONF_MAIL = "mail"  # "imap:<entry_id>" | "eigen" | "assistent" | "keine"
MAIL_EIGEN = "eigen"
MAIL_KEINE = "keine"
MAIL_ASSISTENT = "assistent"  # Mails kommen vom peBs Assistenten (sein Postfach, ab Assistent 1.20.0)
ASSISTENT_DOMAIN = "pebs_assistent"
CONF_SERVER = "server"
CONF_PORT = "port"
CONF_BENUTZER = "benutzer"
CONF_PASSWORT = "passwort"
CONF_ORDNER = "ordner"
CONF_MAILS_AB = "mails_ab"
CONF_SENSORENDE = "sensorende"
CONF_TRANSMITTER_ENDE = "transmitter_ende"  # Zeitstempel: Ende des laufenden G6-Transmitters
CONF_TRANSMITTER_ID = "transmitter_id"  # Entität mit der Transmitter-ID (Attribut transmitter_id oder Zustand)
CONF_NOTIFY = "notify"
OPT_SEITENLEISTE = "seitenleiste"
OPT_TITEL = "titel"
OPT_LINK = "link"
STANDARD_TITEL = "Dexcom"
STANDARD_LINK = f"/{PANEL_PFAD}"
STANDARD_SERVER = "imap.gmail.com"
STANDARD_PORT = 993

# Startwerte aus der Einrichtung der früheren Integration (nur für ein neues System ohne Daten)
CONF_ANFANG = "anfang"

# Sugar Sense (liefert das Sensorende) – Hinweis in den Optionen, falls nicht installiert
SUGARSENSE_DOMAIN = "sugarsense"
SUGARSENSE_REPO = "https://github.com/sugarsense/ha-sugarsense"

# Dienste: in peBs Medikamente mit „dexcom_“ vorne (pebs_medikamente.dexcom_liste …), Felder und Antworten wie vorher
DIENSTE = (
    "liste",
    "sensor",
    "foto",
    "reklamation",
    "vorzeitig",
    "fall",
    "lieferung",
    "loeschen",
    "inventur",
    "transmitter",
    "rezept",
    "einstellungen",
    "gmail",
    "pruefen",
    "test_push",
    "mails",
    "mails_uebernehmen",
)
NUR_ANTWORT = ("liste", "mails")

# Uhrzeiten
UHR_SICHERUNG = "03:30"
MAIL_ZEITEN = ("07:35", "12:35", "18:35")
START_VERZOEGERUNG = 60  # Sekunden nach dem Start, bis Mails und Sensorende geprüft werden
