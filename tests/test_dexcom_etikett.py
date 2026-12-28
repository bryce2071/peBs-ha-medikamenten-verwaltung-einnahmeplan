"""Dexcom-Etiketten aus dem peBs Assistenten (ab 1.16.0): tragen sich beim gesetzten Sensor ein, ohne Artikel und ohne
den Bestand zu ändern. Alle Beispieldaten sind frei erfunden."""

import copy

from conftest import dienst, einrichten, tablette, zeit
import ha_attrappe
import pytest

ETIKETT = {"name": "Dexcom G6 Sensor", "art": "cgm", "einheit": "Sensoren", "ref": "1111-22", "charge": "7000001",
           "verfall": "2027-08-31", "code": "1234", "seriennummer": "TX9", "sicherheit": "mittel"}


async def start(hass):
    kern = await einrichten(hass, {"seitenleiste": True, "titel": "M", "dexcom": {
        "an": True, "data": {"mail": "keine"}, "optionen": {"mail": "keine", "seitenleiste": False}}})
    assert kern.dexcom.status == "aktiv"
    assert (await dienst(hass, "dexcom_inventur", bestand={"G6": 5}, zeit="2026-12-01 08:00"))["ok"]
    await tablette(hass, name="Dexcom G6 Sensor", art="cgm", pzn="", bestand_entity="sensor.dexcom_bestand", bestand=0,
                   verbrauch={"art": "bedarf"})
    return kern


async def foto(hass, dok="d1", um="2026-12-07T11:00:00+01:00", **mehr):
    return await dienst(hass, "packung", dokument=dok, paperless_id=int(dok[1:]), titel="Etikett", hochgeladen=um,
                        packung={**ETIKETT, **mehr})


async def setzen(hass, wann, **mehr):
    r = await dienst(hass, "dexcom_sensor", modell="G6", gesetzt=wann, quelle="automatisch", **mehr)
    assert r["ok"], r
    return r["id"]


async def offen(hass):
    return (await dienst(hass, "assistent_offen"))["gruppen"][0]["eintraege"]


def sensor(kern, sid):
    return next(s for s in kern.dexcom.kern.daten["sensoren"] if s["id"] == sid)


@pytest.mark.asyncio
async def test_etikett_geht_an_den_laufenden_sensor(hass):
    kern = await start(hass)
    sid = await setzen(hass, "2026-12-07 10:30")
    vorher = hass.states.get("sensor.dexcom_bestand").state
    r = await foto(hass)
    assert r["ok"] and not r["offen"] and "07.12.2026 10:30" in r["text"] and "7000001" in r["text"], r
    s = sensor(kern, sid)
    assert (s["lot"], s["ref"], s["verwendbar_bis"], s["code"], s["quelle"]) == ("7000001", "1111-22", "2027-08-31",
                                                                                "1234", "foto")
    assert s["sn"] != "TX9"  # G6: Die Seriennummer gehört zum Transmitter
    assert hass.states.get("sensor.dexcom_bestand").state == vorher == "4"
    assert not await offen(hass) and len(kern.daten["artikel"]) == 1 and not kern.zaehler()["packungen"]
    # zurücknehmen, dann fragt es nur noch nach dem Sensor
    assert (await dienst(hass, "verbund_korrektur", dokument="d1"))["posten"][0]["weg_text"] == "Nicht dieser Sensor"
    assert (await dienst(hass, "verbund_korrektur", dokument="d1", aktion="weg"))["ok"]
    s = sensor(kern, sid)
    assert not s["lot"] and not s["verwendbar_bis"] and s["quelle"] == "automatisch"
    assert (await dienst(hass, "verbund_korrektur", dokument="d1", aktion="zurueck"))["ok"]
    await kern._takt()
    [e] = await offen(hass)
    assert [f["key"] for f in e["felder"]] == ["sensor"] and "Artikel" not in e["aktionen"][0]["name"]
    assert not (await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="eintragen", werte={}))["ok"]
    r = await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="eintragen", werte={"sensor": sid})
    assert r["ok"] and sensor(kern, sid)["lot"] == "7000001" and not await offen(hass)


@pytest.mark.asyncio
async def test_foto_vor_dem_setzen_wartet(hass):
    kern = await start(hass)
    await setzen(hass, "2026-12-01 10:00", lot="7000001", verwendbar_bis="2027-08-31")  # gleiche Lieferung, länger her
    r = await foto(hass)
    assert r["ok"] and not r["offen"] and "nächsten gesetzten" in r["text"]
    await kern._takt()
    assert not await offen(hass) and not kern.zaehler()["packungen"]
    sid = await setzen(hass, "2026-12-07 11:55")
    await kern._takt()
    assert sensor(kern, sid)["lot"] == "7000001"


@pytest.mark.asyncio
async def test_kein_sensor_nach_einem_tag_fragt(hass):
    kern = await start(hass)
    await foto(hass)
    ha_attrappe.UHR.stellen(zeit(8, 12))
    await kern._takt()
    [e] = await offen(hass)
    assert e["aktionen"][-1]["name"] == "Keinem Sensor zuordnen" and len(e["aktionen"]) == 1
    assert (await dienst(hass, "assistent_entscheiden", id=e["id"], aktion="verwerfen"))["ok"] and not await offen(hass)


@pytest.mark.asyncio
async def test_widerspruch_und_schon_eingetragen(hass):
    kern = await start(hass)
    sid = await setzen(hass, "2026-12-07 10:30", lot="7000001", verwendbar_bis="2027-08-31", ref="1111-22", code="1234")
    stand = copy.deepcopy(sensor(kern, sid))
    assert "steht schon" in (await foto(hass))["text"] and sensor(kern, sid) == stand
    assert "nächsten" in (await foto(hass, "d2", charge="7000002"))["text"] and sensor(kern, sid) == stand
    assert "nächsten" in (await foto(hass, "d3", name="Dexcom G7 Sensor"))["text"]


@pytest.mark.asyncio
async def test_offener_eintrag_von_frueher_und_neu_ausgewertet(hass):
    kern = await start(hass)
    sid = await setzen(hass, "2026-12-07 10:30")
    await foto(hass, code="")
    x = next(iter(kern.daten["packungen"].values()))
    x.pop("dexcom")
    x["status"] = "offen"  # wie vor 1.16.0
    kern.dexcom.kern.daten["sensoren"][0].update(lot="", ref="")
    await kern._takt()
    assert sensor(kern, sid)["lot"] == "7000001" and not await offen(hass)
    await foto(hass)  # neu ausgewertet, jetzt mit Code
    assert sensor(kern, sid)["code"] == "1234" and set(x["dexcom"]["vorher"]) >= {"lot", "code"}


@pytest.mark.asyncio
async def test_transmitter_andere_person_und_anderes_zubehoer(hass):
    kern = await start(hass)
    assert (await dienst(hass, "dexcom_transmitter", sn="8XYZ12", gestartet="2026-12-01 10:00"))["ok"]
    r = await foto(hass, name="Dexcom G6 Transmitter", seriennummer="8XYZ12")
    assert not r["offen"] and kern.dexcom.kern.daten["transmitter"][0]["lot"] == "7000001"
    assert (await foto(hass, "d2", fuer="Mia"))["offen"]
    assert (await foto(hass, "d3", name="Dexcom Überpflaster", art="pflaster", ref="", charge="9"))["offen"]
    assert all(e["aktionen"][0]["name"] == "Als Artikel anlegen" for e in await offen(hass))


@pytest.mark.asyncio
async def test_ohne_dexcom_teil_wie_bisher(hass):
    await einrichten(hass)
    assert (await foto(hass))["offen"] and (await offen(hass))[0]["aktionen"][0]["name"] == "Als Artikel anlegen"
