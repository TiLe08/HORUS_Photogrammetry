"""Weather and solar resource data with an on-disk cache.
pvgis_tmy: typical meteorological year from PVGIS (EU JRC, SARAH-3 satellite data in Europe), the usual basis
           for yield forecasts. openmeteo: a real historical year (ERA5 + satellite radiation via Open-Meteo).
horizon:   far horizon profile from PVGIS (terrain, mountains) for shading beyond the modelled area."""
from __future__ import annotations
import calendar, hashlib, json, time
from datetime import datetime, timezone
import httpx
from .config import CACHE, load_settings

PVGIS = "https://re.jrc.ec.europa.eu/api/v5_3"
UA = {"User-Agent": "HORUS-PV-planner"}


def _cache(key: str):
    p = CACHE / "weather" / (hashlib.sha1(key.encode()).hexdigest()[:20] + ".json")
    return p


def _get_json(url: str, params: dict, key: str, max_age_days: float = 180) -> dict:
    cp = _cache(key + json.dumps(params, sort_keys=True))
    if cp.exists() and time.time() - cp.stat().st_mtime < max_age_days * 86400:
        return json.loads(cp.read_text())
    r = httpx.get(url, params=params, timeout=90, headers=UA, follow_redirects=True)
    r.raise_for_status()
    data = r.json()
    cp.parent.mkdir(parents=True, exist_ok=True)
    cp.write_text(json.dumps(data))
    return data


def pvgis_tmy(lat: float, lon: float) -> dict:
    d = _get_json(f"{PVGIS}/tmy", {"lat": round(lat, 4), "lon": round(lon, 4), "outputformat": "json"}, "tmy")
    rows = d["outputs"]["tmy_hourly"]
    out = {"source": "pvgis_tmy", "label": "PVGIS 5.3 TMY", "lat": lat, "lon": lon, "time": [], "ghi": [], "dni": [],
           "dhi": [], "temp": [], "wind": [], "months": d["outputs"].get("months_selected")}
    for r in rows:
        t = r.get("time(UTC)") or r.get("time")
        dt = datetime.strptime(t, "%Y%m%d:%H%M").replace(tzinfo=timezone.utc)
        # TMY mixes years: map onto a fixed non-leap year so the series is continuous
        dt = dt.replace(year=2023)
        out["time"].append(int(dt.timestamp()) + 1800)
        out["ghi"].append(float(r["G(h)"]))
        out["dni"].append(float(r["Gb(n)"]))
        out["dhi"].append(float(r["Gd(h)"]))
        out["temp"].append(float(r["T2m"]))
        out["wind"].append(float(r["WS10m"]))
    order = sorted(range(len(out["time"])), key=lambda i: out["time"][i])
    for k in ("time", "ghi", "dni", "dhi", "temp", "wind"):
        out[k] = [out[k][i] for i in order]
    return out


def openmeteo_year(lat: float, lon: float, year: int) -> dict:
    key = load_settings().get("open_meteo_key") or ""
    base = "https://customer-archive-api.open-meteo.com" if key else "https://archive-api.open-meteo.com"
    params = {"latitude": round(lat, 4), "longitude": round(lon, 4), "start_date": f"{year}-01-01",
              "end_date": f"{year}-12-31", "timezone": "GMT", "wind_speed_unit": "ms",
              "hourly": "shortwave_radiation,direct_normal_irradiance,diffuse_radiation,temperature_2m,wind_speed_10m"}
    if key:
        params["apikey"] = key
    d = _get_json(f"{base}/v1/archive", params, "om", 3650)
    h = d["hourly"]
    times = [int(datetime.fromisoformat(t).replace(tzinfo=timezone.utc).timestamp()) - 1800 for t in h["time"]]
    f = lambda a: [0.0 if v is None else float(v) for v in a]
    return {"source": "openmeteo", "label": f"Open-Meteo ERA5/satellite {year}", "lat": lat, "lon": lon,
            "time": times, "ghi": f(h["shortwave_radiation"]), "dni": f(h["direct_normal_irradiance"]),
            "dhi": f(h["diffuse_radiation"]), "temp": f(h["temperature_2m"]), "wind": f(h["wind_speed_10m"])}


def horizon(lat: float, lon: float) -> dict:
    """Far horizon: list of (compass azimuth deg, elevation deg)."""
    d = _get_json(f"{PVGIS}/printhorizon", {"lat": round(lat, 4), "lon": round(lon, 4), "outputformat": "json"},
                  "hor", 3650)
    prof = d["outputs"]["horizon_profile"]
    pts = sorted(((float(p["A"]) + 180) % 360, float(p["H_hor"])) for p in prof)
    return {"source": "PVGIS", "profile": pts}


def synthetic(lat: float, lon: float) -> dict:
    """Offline fallback: clear-sky model (Haurwitz) scaled with a typical monthly clearness for mid latitudes,
    diffuse split after Erbs. Good enough to compare layouts and shading without internet, NOT for quotes."""
    import numpy as np
    t = np.arange(8760) * 3600 + int(datetime(2023, 1, 1, tzinfo=timezone.utc).timestamp()) + 1800
    n = t / 86400 + 2440587.5 - 2451545.0
    L = np.mod(280.460 + 0.9856474 * n, 360)
    g = np.radians(np.mod(357.528 + 0.9856003 * n, 360))
    lam = np.radians(L + 1.915 * np.sin(g) + 0.020 * np.sin(2 * g))
    eps = np.radians(23.439 - 0.0000004 * n)
    ra = np.arctan2(np.cos(eps) * np.sin(lam), np.cos(lam))
    dec = np.arcsin(np.sin(eps) * np.sin(lam))
    gmst = np.mod(18.697374558 + 24.06570982441908 * n, 24)
    ha = np.radians((gmst + lon / 15) * 15) - ra
    phi = np.radians(lat)
    cz = np.clip(np.sin(phi) * np.sin(dec) + np.cos(phi) * np.cos(dec) * np.cos(ha), 0, 1)
    ghi_cs = np.where(cz > 0.02, 1098 * cz * np.exp(-0.057 / np.maximum(cz, 0.02)), 0)
    month = np.array([datetime.fromtimestamp(int(x), timezone.utc).month - 1 for x in t])
    # monthly ratio of real to clear-sky irradiation, rising with lower latitude (Central Europe ~0.45 winter, 0.62 summer)
    base = np.array([0.42, 0.48, 0.52, 0.58, 0.60, 0.62, 0.63, 0.62, 0.58, 0.52, 0.44, 0.40])
    km = np.clip(base + (50 - abs(lat)) * 0.006, 0.3, 0.8)
    # each day is either clear (0.95 of clear sky) or overcast (0.25); the share of clear days matches the month
    rng = np.random.default_rng(int(abs(lat) * 100 + abs(lon) * 10))
    day = (np.arange(8760) // 24)
    clear = rng.random(366) < (km[month[::24][:366] if len(month[::24]) >= 366 else np.r_[month[::24], month[-1]]] - 0.25) / 0.7
    k = np.where(clear[day], 0.95, 0.25)
    ghi = ghi_cs * k
    I0 = 1367 * (1 + 0.033 * np.cos(2 * np.pi * (n % 365.25) / 365))
    kt = np.where(cz > 0.02, ghi / np.maximum(I0 * cz, 1), 0)
    fd = np.where(kt <= 0.22, 1 - 0.09 * kt, np.where(kt <= 0.8, 0.9511 - 0.1604 * kt + 4.388 * kt**2 - 16.638 * kt**3
                                                       + 12.336 * kt**4, 0.165))
    dhi = ghi * fd
    dni = np.where(cz > 0.05, (ghi - dhi) / np.maximum(cz, 0.05), 0)
    doy = (n % 365.25)
    tmean = 25 - 0.32 * abs(lat)
    temp = tmean - 9 * np.cos(2 * np.pi * (doy - 15) / 365) * np.sign(lat or 1) - 4 * np.cos(2 * np.pi * (((t / 3600) + lon / 15) % 24 - 3) / 24)
    r = lambda a: [round(float(x), 1) for x in a]
    return {"source": "synthetic", "label": "Offline estimate (clear-sky model, not for quotes)", "lat": lat, "lon": lon,
            "time": [int(x) for x in t], "ghi": r(ghi), "dni": r(dni), "dhi": r(dhi), "temp": r(temp), "wind": [2.5] * 8760}


def get(lat: float, lon: float, source: str = "pvgis_tmy", year: int | None = None) -> dict:
    if source == "synthetic":
        return synthetic(lat, lon)
    if source == "openmeteo":
        y = year or (datetime.now().year - 1)
        return openmeteo_year(lat, lon, y)
    return pvgis_tmy(lat, lon)
