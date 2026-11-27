"""Open-Meteo Air Quality & Weather client with winter-inversion anomaly calibration.

Fetches hourly PM2.5, PM10, NO2, wind speed, temperature, and humidity without API keys.
"""

from datetime import datetime
import asyncio
import logging
from typing import Any
from zoneinfo import ZoneInfo

import httpx

logger = logging.getLogger(__name__)

_AQ_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
_WX_URL = "https://api.open-meteo.com/v1/forecast"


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


async def fetch_hourly_aqi_and_weather(
    lat: float,
    lng: float,
    timezone: str = "Asia/Kolkata",
) -> dict[str, Any]:
    """Fetch 24h hourly PM2.5 and weather forecasts from Open-Meteo with resilient fallback."""
    timeout = httpx.Timeout(connect=3.0, read=10.0, write=5.0, pool=5.0)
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

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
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
            # Slice 24 hours starting from today's 00:00
            pm25_24 = pm25_all[:24]
            wind_24 = wind_all[:24]
            now_hour = datetime.now(ZoneInfo(timezone)).hour
            cur_pm25 = pm25_24[now_hour]
            cur_wind = wind_24[now_hour]
            cur_temp = temp_all[now_hour] if len(temp_all) > now_hour else 14.0
            cur_hum = hum_all[now_hour] if len(hum_all) > now_hour else 65.0
            cur_pm10 = pm10_all[now_hour] if len(pm10_all) > now_hour else cur_pm25 * 1.6

            return _build_calibrated_payload(
                pm25_24=pm25_24,
                wind_24=wind_24,
                current_pm25=cur_pm25,
                current_pm10=cur_pm10,
                current_wind=cur_wind,
                current_temp=cur_temp,
                current_hum=cur_hum,
                times=times[:24],
                source="open-meteo-live",
            )
    except Exception:
        logger.warning("Open-Meteo live fetch failed for (%s, %s); using winter smog fallback curve.", lat, lng)

    # Deterministic severe winter smog profile fallback (keeps local tests and offline demos working)
    fallback_pm25 = [
        310, 325, 340, 355, 360, 350, 330, 295, 260, 220, 185, 160,
        145, 138, 132, 142, 168, 210, 255, 290, 315, 330, 335, 320,
    ]
    fallback_wind = [
        3.2, 2.8, 2.5, 2.4, 2.6, 3.0, 3.8, 4.5, 5.5, 7.2, 9.0, 10.5,
        11.2, 11.8, 12.0, 10.4, 8.2, 5.8, 4.2, 3.6, 3.4, 3.1, 3.0, 3.1,
    ]
    now_h = datetime.now(ZoneInfo(timezone)).hour
    return _build_calibrated_payload(
        pm25_24=[float(x) for x in fallback_pm25],
        wind_24=[float(x) for x in fallback_wind],
        current_pm25=float(fallback_pm25[now_h]),
        current_pm10=float(fallback_pm25[now_h] * 1.55),
        current_wind=float(fallback_wind[now_h]),
        current_temp=11.5,
        current_hum=72.0,
        times=[f"T{h:02d}:00" for h in range(24)],
        source="winter-smog-fallback",
    )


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
) -> dict[str, Any]:
    naqi_realtime = pm25_to_indian_naqi(current_pm25)
    rolling_24h_avg = sum(pm25_24) / len(pm25_24)
    naqi_rolling = pm25_to_indian_naqi(rolling_24h_avg)

    inversion_risk = current_wind < 6.0 and current_temp < 16.0
    anomaly_flag = inversion_risk or (naqi_realtime - min(500, naqi_rolling) >= 45)

    if naqi_realtime > 500:
        cal_note = (
            f"Real-time exposure is ~{naqi_realtime} NAQI (exceeds standard 500 cap; "
            f"24h rolling average shows ~{min(500, naqi_rolling)})."
        )
    elif inversion_risk:
        cal_note = (
            f"Low wind ({current_wind:.1f} km/h) & cool air ({current_temp:.1f}°C) indicate a winter inversion "
            "trapping street-level PM2.5; real exposure may exceed lagged station averages."
        )
    else:
        cal_note = "Dispersion wind is moderate; afternoon mixing creates a safer ventilation window."

    return {
        "source": source,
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
