"""Dexcom-Teil von peBs Medikamente – früher die eigene Integration „peBs Dexcom Sensorbestand“ (dexcom_bestand).

Bestand je Modell, aktueller Sensor und Sensorende, Etikett-Fotos, Lieferungen aus Mails (Ankündigung, Versand,
Webshop, DHL), G6-Transmitter, Reklamationen und vorzeitig beendete Sensoren, Push-Meldungen mit Ruhezeit. Die Logik
(``logik.py``), Datei- und Mailzugriffe (``speicher.py``, ``mail.py``) und der Ablauf (``kern.py``) sind unverändert
übernommen; ``teil.py`` bindet sie in peBs Medikamente ein. Daten weiter in ``<config>/dexcom/``.
"""
