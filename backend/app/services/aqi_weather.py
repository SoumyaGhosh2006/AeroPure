"""Open-Meteo Air Quality & Weather client with winter-inversion anomaly calibration.

Fetches hourly PM2.5, PM10, NO2, wind speed, temperature, and humidity without API keys.
"""

from datetime import datetime, timedelta
import asyncio
import logging
from typing import Any
from zoneinfo import ZoneInfo

import httpx

from app.config import get_settings
from app.db import db_store

logger = logging.getLogger(__name__)

_AQ_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
_WX_URL = "https://api.open-meteo.com/v1/forecast"
_WAQI_URL = "https://api.waqi.info/feed/geo:{lat};{lng}/"
_OPENAQ_URL = "https://api.openaq.org/v3/locations"


def us_epa_aqi_to_pm25(aqi: float) -> float:
    """Invert US EPA PM2.5 AQI (used by WAQI) back to raw PM2.5 (ug/m3) before CPCB NAQI conversion."""
    table = [
        (0.0, 50.0, 0.0, 12.0),
        (51.0, 100.0, 12.1, 35.4),
        (101.0, 150.0, 35.5, 55.4),
        (151.0, 200.0, 55.5, 150.4),
        (201.0, 300.0, 150.5, 250.4),
        (301.0, 500.0, 250.5, 500.4),
    ]
    val = max(0.0, float(aqi))
    for i_lo, i_hi, c_lo, c_hi in table:
        if val <= i_hi:
            return round(((val - i_lo) / max(1.0, i_hi - i_lo)) * (c_hi - c_lo) + c_lo, 1)
    return round(500.4 + (val - 500.0) * 1.0, 1)


def pm25_to_indian_naqi(pm25: float) -> int:
    """Convert PM2.5 (ug/m3) to approximate Indian NAQI (0-500+ uncapped for reality check)."""
    breakpoints = [
        (0.0, 30.0, 0, 50),
        (30.0, 60.0, 51, 100),
        (60.0, 90.0, 101, 200),
        (90.0, 120.0, 201, 300),
        (120.0, 250.0, 301, 400),
        (250.0, 500.0, 401, 650),
    ]
    c = max(0.0, pm25)
    for c_lo, c_hi, i_lo, i_hi in breakpoints:
        if c <= c_hi:
            return int(round(((i_hi - i_lo) / (c_hi - c_lo)) * (c - c_lo) + i_lo))
    # Uncapped linear continuation above 500 ug/m3 so severe smog spikes remain visible
    return int(round(650 + (c - 500.0) * 1.1))


async def _fetch_weather_only(lat: float, lng: float, timezone: str) -> tuple[list[float], float, float, float, list[str]]:
    """Fetch 24h wind speed, temperature, and humidity from Open-Meteo Forecast API."""
    timeout = httpx.Timeout(connect=4.0, read=10.0, write=5.0, pool=5.0)
    wx_params = {
        "latitude": lat,
        "longitude": lng,
        "hourly": "temperature_2m,relative_humidity_2m,wind_speed_10m",
        "timezone": timezone,
        "forecast_days": 2,
    }
    now_h = datetime.now(ZoneInfo(timezone)).hour
    try:
        async with httpx.AsyncClient(timeout=timeout, headers={"User-Agent": "Aeropure/1.0"}) as client:
            resp = await client.get(_WX_URL, params=wx_params)
        resp.raise_for_status()
        wx_data = resp.json().get("hourly", {})
        wind_all = [float(x or 5.0) for x in wx_data.get("wind_speed_10m", [])]
        temp_all = [float(x or 15.0) for x in wx_data.get("temperature_2m", [])]
        hum_all = [float(x or 60.0) for x in wx_data.get("relative_humidity_2m", [])]
        times = wx_data.get("time", [])[:24]
        if len(wind_all) >= 24:
            return (
                wind_all[:24],
                wind_all[now_h],
                temp_all[now_h] if len(temp_all) > now_h else 18.0,
                hum_all[now_h] if len(hum_all) > now_h else 62.0,
                times,
            )
    except Exception:
        logger.warning("Open-Meteo weather fetch failed for (%s, %s).", lat, lng)
    fallback_wind = [
        3.2, 2.8, 2.5, 2.4, 2.6, 3.0, 3.8, 4.5, 5.5, 7.2, 9.0, 10.5,
        11.2, 11.8, 12.0, 10.4, 8.2, 5.8, 4.2, 3.6, 3.4, 3.1, 3.0, 3.1,
    ]
    return fallback_wind, fallback_wind[now_h], 18.0, 62.0, [f"T{h:02d}:00" for h in range(24)]


def _scale_diurnal_curve(cur_pm25: float, now_h: int) -> list[float]:
    """Scale a standard Indian diurnal PM2.5 curve smoothly around the live ground-station PM2.5 reading."""
    shape = [
        1.15, 1.2, 1.25, 1.28, 1.25, 1.18, 1.1, 1.0, 0.9, 0.78, 0.68, 0.62,
        0.58, 0.55, 0.52, 0.56, 0.66, 0.82, 0.96, 1.05, 1.12, 1.16, 1.18, 1.15,
    ]
    ref = max(0.2, shape[now_h])
    return [round(max(2.0, cur_pm25 * (s / ref)), 1) for s in shape]


async def _fetch_waqi_station(lat: float, lng: float, token: str) -> tuple[float, float | None, str] | None:
    """Fetch official ground-station PM2.5 from WAQI (inverted from US EPA AQI to ug/m3)."""
    timeout = httpx.Timeout(connect=4.0, read=10.0, write=5.0, pool=5.0)
    url = _WAQI_URL.format(lat=lat, lng=lng)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(url, params={"token": token})
        resp.raise_for_status()
        body = resp.json()
        if body.get("status") != "ok":
            return None
        data = body.get("data") or {}
        iaqi = data.get("iaqi") or {}
        raw_aqi = (iaqi.get("pm25") or {}).get("v") or data.get("aqi")
        if raw_aqi is None or str(raw_aqi) == "-":
            return None
        pm25_ug = us_epa_aqi_to_pm25(float(raw_aqi))
        pm10_aqi = (iaqi.get("pm10") or {}).get("v")
        pm10_ug = round(pm25_ug * 1.6, 1) if pm10_aqi is None else round(float(pm10_aqi), 1)
        station_name = str((data.get("city") or {}).get("name") or "Nearby Ground Station")
        return pm25_ug, pm10_ug, station_name
    except Exception as exc:
        logger.warning("WAQI fetch failed (%s) for (%s, %s).", type(exc).__name__, lat, lng)
        return None


async def _fetch_openaq_station(lat: float, lng: float, api_key: str) -> tuple[float, str] | None:
    """Secondary ground-station PM2.5 from OpenAQ v3 (raw ug/m3)."""
    timeout = httpx.Timeout(connect=4.0, read=10.0, write=5.0, pool=5.0)
    headers = {"X-API-Key": api_key}
    try:
        async with httpx.AsyncClient(timeout=timeout, headers=headers) as client:
            loc_resp = await client.get(
                _OPENAQ_URL,
                params={"coordinates": f"{lat:.4f},{lng:.4f}", "radius": 25000, "parameters_id": 2, "limit": 3},
            )
            loc_resp.raise_for_status()
            results = loc_resp.json().get("results") or []
            for loc_item in results:
                loc_id = loc_item.get("id")
                name = str(loc_item.get("name") or "OpenAQ Station")
                sensor_ids = {
                    s.get("id")
                    for s in (loc_item.get("sensors") or [])
                    if (s.get("parameter") or {}).get("name") == "pm25"
                }
                if not loc_id or not sensor_ids:
                    continue
                lat_resp = await client.get(f"{_OPENAQ_URL}/{loc_id}/latest")
                lat_resp.raise_for_status()
                for m in lat_resp.json().get("results") or []:
                    if m.get("sensorsId") in sensor_ids and m.get("value") is not None:
                        return float(m["value"]), name
    except Exception as exc:
        logger.warning("OpenAQ fetch failed (%s) for (%s, %s).", type(exc).__name__, lat, lng)
    return None


async def fetch_hourly_aqi_and_weather(
    lat: float,
    lng: float,
    timezone: str = "Asia/Kolkata",
) -> dict[str, Any]:
    """Fetch live station AQI (WAQI -> OpenAQ -> Open-Meteo -> Persistent DB Cache) with CPCB NAQI calibration."""
    settings = get_settings()
    now_utc = datetime.now(ZoneInfo("UTC"))
    now_local = datetime.now(ZoneInfo(timezone))
    now_hour = now_local.hour
    grid_key = f"{round(lat, 2):.2f}_{round(lng, 2):.2f}"

    # 1. Persistent grid-cell cache check (< 20 min old)
    cached_doc = db_store.get_global_doc("aqi_cache", grid_key)
    waqi_token = settings.waqi_api_token.get_secret_value().strip()
    openaq_key = settings.openaq_api_key.get_secret_value().strip()

    if cached_doc and cached_doc.get("fetched_at"):
        try:
            fetched_at = datetime.fromisoformat(cached_doc["fetched_at"])
            age_sec = (now_utc - fetched_at).total_seconds()
            prefer_station = bool(waqi_token and cached_doc.get("source") == "open-meteo-live")
            if age_sec < 1200 and not prefer_station and "payload" in cached_doc:
                return cached_doc["payload"]
        except Exception:
            pass

    def _save_cache(payload: dict[str, Any]) -> dict[str, Any]:
        db_store.set_global_doc(
            "aqi_cache",
            grid_key,
            {
                "grid_key": grid_key,
                "pm25": payload["current_pm25"],
                "naqi": payload["realtime_naqi"],
                "station_name": payload.get("station_name", ""),
                "source": payload["source"],
                "fetched_at": now_utc.isoformat(),
                "payload": payload,
            },
        )
        return payload

    # 2. Primary: WAQI Ground Station
    if waqi_token:
        waqi_hit = await _fetch_waqi_station(lat, lng, waqi_token)
        if waqi_hit:
            pm25_ug, pm10_ug, station_name = waqi_hit
            wind_24, cur_wind, cur_temp, cur_hum, times = await _fetch_weather_only(lat, lng, timezone)
            payload = _build_calibrated_payload(
                pm25_24=_scale_diurnal_curve(pm25_ug, now_hour),
                wind_24=wind_24,
                current_pm25=pm25_ug,
                current_pm10=pm10_ug or round(pm25_ug * 1.6, 1),
                current_wind=cur_wind,
                current_temp=cur_temp,
                current_hum=cur_hum,
                times=times,
                source="waqi-station",
                station_name=station_name,
            )
            return _save_cache(payload)

    # 3. Secondary: OpenAQ v3 Ground Station
    if openaq_key:
        oaq_hit = await _fetch_openaq_station(lat, lng, openaq_key)
        if oaq_hit:
            pm25_ug, station_name = oaq_hit
            wind_24, cur_wind, cur_temp, cur_hum, times = await _fetch_weather_only(lat, lng, timezone)
            payload = _build_calibrated_payload(
                pm25_24=_scale_diurnal_curve(pm25_ug, now_hour),
                wind_24=wind_24,
                current_pm25=pm25_ug,
                current_pm10=round(pm25_ug * 1.6, 1),
                current_wind=cur_wind,
                current_temp=cur_temp,
                current_hum=cur_hum,
                times=times,
                source="openaq-station",
                station_name=station_name,
            )
            return _save_cache(payload)

    # 4. Tertiary: Open-Meteo Air Quality + Weather (skip on production cloud IP when no station token is set to avoid 429 stalls)
    skip_cloud_openmeteo = settings.app_env.lower() == "production" and not waqi_token and not openaq_key
    timeout = httpx.Timeout(connect=2.5, read=3.5, write=4.0, pool=4.0)
    aq_params = {
        "latitude": lat,
        "longitude": lng,
        "hourly": "pm2_5,pm10,nitrogen_dioxide",
        "timezone": timezone,
        "forecast_days": 2,
    }
    wx_params = {
        "latitude": lat,
        "longitude": lng,
        "hourly": "temperature_2m,relative_humidity_2m,wind_speed_10m",
        "timezone": timezone,
        "forecast_days": 2,
    }
    headers = {"User-Agent": "Aeropure/1.0"}

    if not skip_cloud_openmeteo:
        try:
            async with httpx.AsyncClient(timeout=timeout, headers=headers) as client:
                aq_resp, wx_resp = await asyncio.gather(
                    client.get(_AQ_URL, params=aq_params),
                    client.get(_WX_URL, params=wx_params),
                )
            aq_resp.raise_for_status()
            wx_resp.raise_for_status()
            aq_data = aq_resp.json().get("hourly", {})
            wx_data = wx_resp.json().get("hourly", {})

            pm25_all = [float(x or 0.0) for x in aq_data.get("pm2_5", [])]
            pm10_all = [float(x or 0.0) for x in aq_data.get("pm10", [])]
            wind_all = [float(x or 5.0) for x in wx_data.get("wind_speed_10m", [])]
            temp_all = [float(x or 15.0) for x in wx_data.get("temperature_2m", [])]
            hum_all = [float(x or 60.0) for x in wx_data.get("relative_humidity_2m", [])]
            times = aq_data.get("time", [])

            if len(pm25_all) >= 24 and len(wind_all) >= 24:
                payload = _build_calibrated_payload(
                    pm25_24=pm25_all[:24],
                    wind_24=wind_all[:24],
                    current_pm25=pm25_all[now_hour],
                    current_pm10=pm10_all[now_hour] if len(pm10_all) > now_hour else pm25_all[now_hour] * 1.6,
                    current_wind=wind_all[now_hour],
                    current_temp=temp_all[now_hour] if len(temp_all) > now_hour else 18.0,
                    current_hum=hum_all[now_hour] if len(hum_all) > now_hour else 62.0,
                    times=times[:24],
                    source="open-meteo-live",
                )
                return _save_cache(payload)
        except Exception as exc:
            logger.warning("Open-Meteo fetch failed (%s) for (%s, %s).", type(exc).__name__, lat, lng)

    # 5. Last Resort: Return last-known reading from persistent DB cache flagged as stale
    if cached_doc and "payload" in cached_doc:
        stale_payload = dict(cached_doc["payload"])
        try:
            age_hrs = max(1, round((now_utc - datetime.fromisoformat(cached_doc["fetched_at"])).total_seconds() / 3600))
        except Exception:
            age_hrs = 1
        stale_payload["is_stale"] = True
        stale_payload["stale_hours"] = age_hrs
        stale_payload["source"] = "stale-db-cache"
        return stale_payload

    # 6. Offline/test-only fallback when no upstream API is reachable and no DB cache exists yet
    fallback_pm25 = [
        110, 115, 120, 125, 128, 122, 115, 105, 95, 85, 78, 72,
        68, 64, 62, 66, 75, 90, 102, 110, 115, 118, 120, 115,
    ]
    fallback_wind = [
        3.2, 2.8, 2.5, 2.4, 2.6, 3.0, 3.8, 4.5, 5.5, 7.2, 9.0, 10.5,
        11.2, 11.8, 12.0, 10.4, 8.2, 5.8, 4.2, 3.6, 3.4, 3.1, 3.0, 3.1,
    ]
    return _build_calibrated_payload(
        pm25_24=[float(x) for x in fallback_pm25],
        wind_24=[float(x) for x in fallback_wind],
        current_pm25=float(fallback_pm25[now_hour]),
        current_pm10=float(fallback_pm25[now_hour] * 1.55),
        current_wind=float(fallback_wind[now_hour]),
        current_temp=18.0,
        current_hum=65.0,
        times=[f"T{h:02d}:00" for h in range(24)],
        source="offline-estimate",
    )


def _fmt_hour(h: int) -> str:
    h = h % 24
    suffix = "AM" if h < 12 else "PM"
    disp = h % 12 or 12
    return f"{disp}:00 {suffix}"


async def fetch_room_environment_insights(
    lat: float,
    lng: float,
    timezone: str = "Asia/Kolkata",
    grid: list[list[str]] | None = None,
) -> dict[str, Any]:
    """Use the last 14 days of hourly air quality at the user's coordinates to build practical daily room advice."""
    timeout = httpx.Timeout(connect=3.0, read=10.0, write=5.0, pool=5.0)
    aq_params = {
        "latitude": lat,
        "longitude": lng,
        "hourly": "pm2_5",
        "timezone": timezone,
        "past_days": 14,
        "forecast_days": 1,
    }
    hourly_avgs = [110.0] * 24
    data_source = "14-day coordinate estimate"

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(_AQ_URL, params=aq_params)
        resp.raise_for_status()
        pm25_list = resp.json().get("hourly", {}).get("pm2_5", [])
        if len(pm25_list) >= 48:
            buckets: list[list[float]] = [[] for _ in range(24)]
            for idx, val in enumerate(pm25_list):
                if val is not None:
                    buckets[idx % 24].append(float(val))
            hourly_avgs = [
                round(sum(b) / len(b), 1) if b else 110.0
                for b in buckets
            ]
            data_source = "Last 14 days at your coordinates"
    except Exception:
        logger.warning("14-day Open-Meteo history fetch failed; using fallback hourly profile.")

    # Find best 3-hour window (lowest 14-day avg PM2.5) and worst 4-hour window (highest avg PM2.5)
    best_start = min(range(8, 18), key=lambda h: sum(hourly_avgs[(h + k) % 24] for k in range(3)))
    worst_start = max(range(24), key=lambda h: sum(hourly_avgs[(h + k) % 24] for k in range(4)))

    best_naqi = pm25_to_indian_naqi(sum(hourly_avgs[(best_start + k) % 24] for k in range(3)) / 3.0)
    worst_naqi = pm25_to_indian_naqi(sum(hourly_avgs[(worst_start + k) % 24] for k in range(4)) / 4.0)

    open_window = f"{_fmt_hour(best_start)} – {_fmt_hour(best_start + 3)}"
    close_window = f"{_fmt_hour(worst_start)} – {_fmt_hour(worst_start + 4)}"

    # Check room geometry for natural cross-ventilation (windows/doors on >=2 distinct walls)
    walls_with_openings = set()
    if grid and len(grid) == 20:
        for i in range(20):
            if grid[0][i] in ("WINDOW", "DOOR"):
                walls_with_openings.add("North")
            if grid[19][i] in ("WINDOW", "DOOR"):
                walls_with_openings.add("South")
            if grid[i][0] in ("WINDOW", "DOOR"):
                walls_with_openings.add("West")
            if grid[i][19] in ("WINDOW", "DOOR"):
                walls_with_openings.add("East")

    if len(walls_with_openings) >= 2:
        airflow_tip = (
            f"Open openings on {' & '.join(sorted(walls_with_openings)[:2])} walls together during {open_window} "
            "for 10–15 minutes to push trapped stale air out naturally (no purifier needed)."
        )
    else:
        airflow_tip = (
            f"This room only has openings on one side. Angle a regular table or ceiling fan toward the window during {open_window} "
            "to clear out still corners without needing an air purifier."
        )

    tips = [
        f"Keep windows closed during {close_window} (14-day peak ~{worst_naqi} NAQI at your location).",
        f"Best fresh-air window: open up between {open_window} (14-day cleanest ~{best_naqi} NAQI).",
        airflow_tip,
        "Wet-mop floors instead of dry sweeping in the morning so settled dust does not float back up.",
    ]

    return {
        "source": data_source,
        "best_open_window": open_window,
        "best_open_naqi": best_naqi,
        "close_window": close_window,
        "close_naqi": worst_naqi,
        "tips": tips,
    }


def _build_calibrated_payload(
    pm25_24: list[float],
    wind_24: list[float],
    current_pm25: float,
    current_pm10: float,
    current_wind: float,
    current_temp: float,
    current_hum: float,
    times: list[str],
    source: str,
    station_name: str = "",
) -> dict[str, Any]:
    naqi_realtime = pm25_to_indian_naqi(current_pm25)
    rolling_24h_avg = sum(pm25_24) / len(pm25_24)
    naqi_rolling = pm25_to_indian_naqi(rolling_24h_avg)

    inversion_risk = current_wind < 6.0 and current_temp < 16.0
    anomaly_flag = inversion_risk or (naqi_realtime - min(500, naqi_rolling) >= 45)

    if naqi_realtime > 500:
        cal_note = (
            f"Right now outside air is ~{naqi_realtime} NAQI (worse than the 500 cap shown on most apps, "
            f"which average over 24 hours and show ~{min(500, naqi_rolling)})."
        )
    elif inversion_risk:
        cal_note = (
            f"Calm wind ({current_wind:.1f} km/h) and cool air ({current_temp:.1f}°C) are trapping smoke near the ground; "
            "street air may feel worse than standard app averages."
        )
    else:
        cal_note = "A light breeze is helping clear the air; afternoon gives a safer window to air out your home."

    return {
        "source": source,
        "station_name": station_name,
        "is_stale": False,
        "stale_hours": 0,
        "current_pm25": round(current_pm25, 1),
        "current_pm10": round(current_pm10, 1),
        "current_wind_kmh": round(current_wind, 1),
        "current_temp_c": round(current_temp, 1),
        "current_humidity_pct": round(current_hum, 1),
        "realtime_naqi": naqi_realtime,
        "rolling_naqi_capped": min(500, naqi_rolling),
        "inversion_risk": inversion_risk,
        "anomaly_flag": anomaly_flag,
        "calibration_note": cal_note,
        "hourly_pm25": pm25_24,
        "hourly_wind_kmh": wind_24,
        "hourly_times": times,
    }
