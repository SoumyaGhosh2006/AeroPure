"""Daily 3-Action Routine, 24h CO2/PM2.5 dual-curve simulation, and alarm scheduling."""

from datetime import datetime
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Request

from app.auth import AuthenticatedUser, get_current_user
from app.db import db_store
from app.security import get_client_ip, rate_limiter
from app.services.aqi_weather import fetch_hourly_aqi_and_weather
from app.services.notifier import schedule_daily_alarms
from app.services.physics_sim import simulate_24h_and_flush

router = APIRouter(prefix="/api/routine", tags=["routine"])


@router.get("/today")
async def get_today_routine(
    request: Request,
    sealing_applied: bool = Query(default=True),
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Compute today's calibrated AQI, CO2-vs-PM2.5 simulation, 3 Timed Actions, and mobile alarms."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)

    user_doc = db_store.get_user_doc(user.uid)
    loc = user_doc.get("location", {"city": "Delhi", "lat": 28.6139, "lng": 77.2090, "timezone": "Asia/Kolkata"})
    hh = user_doc.get(
        "household",
        {"adults": 2, "kids": 0, "elderly": 0, "purifier_cadr_m3h": 230.0, "dinner_time": "20:00"},
    )
    rooms = list(db_store.list_subdocs(user.uid, "rooms").values())
    primary_room = rooms[0] if rooms else None

    room_vol = float(primary_room["volume_m3"]) if primary_room else 38.0
    purifier_eff = float(primary_room["heatmap"]["current_efficiency"]) if primary_room else 0.78
    dinner_time = hh.get("dinner_time", "20:00")
    dinner_hour = int(dinner_time.split(":")[0])
    tz_name = loc.get("timezone", "Asia/Kolkata")

    aqi = await fetch_hourly_aqi_and_weather(loc["lat"], loc["lng"], tz_name)
    sim = simulate_24h_and_flush(
        hourly_outdoor_pm25=aqi["hourly_pm25"],
        hourly_wind_kmh=aqi["hourly_wind_kmh"],
        room_volume_m3=room_vol,
        adults=int(hh.get("adults", 2)),
        kids=int(hh.get("kids", 0)),
        elderly=int(hh.get("elderly", 0)),
        cadr_m3h=float(hh.get("purifier_cadr_m3h", 230.0)),
        purifier_efficiency=purifier_eff,
        sealing_applied=sealing_applied,
        dinner_hour=dinner_hour,
    )

    flush_h = sim["optimal_flush_hour"]
    flush_label = f"{flush_h:02d}:15 - {flush_h:02d}:{15 + sim['flush_duration_min']:02d}"
    actions = [
        {
            "id": "seal",
            "time_window": "Morning & Night",
            "title": "Keep Room Sealed Against Inversion",
            "instruction": (
                f"Outdoor PM2.5 is {aqi['current_pm25']} ug/m3 (NAQI ~{aqi['realtime_naqi']}). "
                "Keep balcony gap sealed and run purifier on Medium (Speed 2)."
            ),
            "impact": f"Cuts daily inhaled PM2.5 by {sim['pm25_ug_avoided_daily']} ug (~{sim['cigarettes_equiv_avoided']} cigs/day avoided)",
        },
        {
            "id": "flush",
            "time_window": flush_label,
            "title": f"Safe {sim['flush_duration_min']}-Min CO2 Flush Window",
            "instruction": (
                f"Best outdoor dispersion window (~{sim['outdoor_pm25_at_flush']} ug/m3). "
                "Open balcony + room door for 12 mins, then close and run Turbo for 10 mins."
            ),
            "impact": f"Drops CO2 from {int(sim['co2_before_flush_ppm'])} -> {int(sim['co2_after_flush_ppm'])} ppm (prevents {int(sim['peak_co2_sealed_ppm'])} ppm fog)",
        },
        {
            "id": "evening",
            "time_window": f"15m before {dinner_time}",
            "title": "Pre-Cooking Plume & Low-Emission Swap",
            "instruction": (
                "Close bedroom doors before tadka, pre-run kitchen exhaust 3 mins early, and skip incense/coils tonight."
            ),
            "impact": f"Saves ~{sim['hepa_days_saved_monthly']} HEPA filter days/mo (~₹{sim['inr_saved_monthly']}/mo saved)",
        },
    ]

    date_str = datetime.now(ZoneInfo(tz_name)).strftime("%Y-%m-%d")
    alerts = schedule_daily_alarms(
        uid=user.uid,
        date_str=date_str,
        timezone=tz_name,
        flush_hour=flush_h,
        flush_min_duration=sim["flush_duration_min"],
        co2_before=sim["co2_before_flush_ppm"],
        co2_after=sim["co2_after_flush_ppm"],
        outdoor_pm25_flush=sim["outdoor_pm25_at_flush"],
        dinner_time=dinner_time,
    )

    plan_doc = {
        "date": date_str,
        "city": loc.get("city", "Delhi"),
        "aqi_summary": {k: v for k, v in aqi.items() if not k.startswith("hourly_")},
        "actions": actions,
        "direct_impact": {
            "pm25_ug_avoided_daily": sim["pm25_ug_avoided_daily"],
            "cigarettes_equiv_avoided": sim["cigarettes_equiv_avoided"],
            "peak_co2_sealed_ppm": sim["peak_co2_sealed_ppm"],
            "peak_co2_plan_ppm": sim["peak_co2_plan_ppm"],
            "hepa_days_saved_monthly": sim["hepa_days_saved_monthly"],
            "inr_saved_monthly": sim["inr_saved_monthly"],
        },
        "flush_window": {
            "time_window": flush_label,
            "optimal_flush_hour": flush_h,
            "duration_min": sim["flush_duration_min"],
            "outdoor_pm25_at_flush": sim["outdoor_pm25_at_flush"],
        },
        "simulation_24h": sim["curve_24h"],
        "scheduled_alarms_count": len(alerts),
    }
    db_store.put_subdoc(user.uid, "daily_plans", date_str, plan_doc)
    return plan_doc
