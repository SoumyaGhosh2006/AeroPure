"""Daily 3-Action Routine, 24h CO2/PM2.5 dual-curve simulation, and alarm scheduling."""

from datetime import datetime
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Request

from app.auth import AuthenticatedUser, get_current_user
from app.db import db_store
from app.routers.household import require_user_location
from app.security import get_client_ip, rate_limiter
from app.services.aqi_weather import fetch_hourly_aqi_and_weather
from app.services.notifier import schedule_daily_alarms
from app.services.physics_sim import simulate_24h_and_flush

router = APIRouter(prefix="/api/routine", tags=["routine"])


CHECKPOINTS: list[tuple[str, int, int, str]] = [
    ("morning", 7, 30, "Morning Check (7:30 AM)"),
    ("afternoon", 14, 15, "Afternoon Fresh Air (2:15 PM)"),
    ("evening", 17, 30, "Evening Seal (5:30 PM)"),
    ("night", 21, 30, "Night Prep (9:30 PM)"),
]


def active_checkpoint(now: datetime) -> tuple[str, str]:
    """Return the latest 4-checkpoint slot reached by `now`."""
    cur_mins = now.hour * 60 + now.minute
    chosen = CHECKPOINTS[0]
    for cp_id, h, m, label in CHECKPOINTS:
        if cur_mins >= h * 60 + m:
            chosen = (cp_id, h, m, label)
    return chosen[0], chosen[3]


async def compute_user_routine(
    uid: str,
    user_doc: dict,
    sealing_applied: bool = True,
) -> dict:
    """Fetch live Open-Meteo AQI/weather, detect ±50 NAQI spikes, and build dynamic checkpoint actions."""
    loc = require_user_location(user_doc)
    hh = user_doc.get("household") or {
        "adults": 2,
        "kids": 0,
        "elderly": 0,
        "purifier_cadr_m3h": 230.0,
        "dinner_time": "20:00",
    }
    rooms = list(db_store.list_subdocs(uid, "rooms").values())
    primary_room = rooms[0] if rooms else None

    room_vol = float(primary_room["volume_m3"]) if primary_room else 38.0
    purifier_eff = float(primary_room["heatmap"]["current_efficiency"]) if primary_room else 0.78
    dinner_time = hh.get("dinner_time", "20:00")
    dinner_hour = int(dinner_time.split(":")[0])
    tz_name = loc.get("timezone") or "UTC"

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

    now = datetime.now(ZoneInfo(tz_name))
    date_str = now.strftime("%Y-%m-%d")
    cp_id, cp_label = active_checkpoint(now)
    cur_naqi = int(aqi["realtime_naqi"])

    prev_plan = db_store.get_subdoc(uid, "daily_plans", date_str)
    prev_naqi = int(prev_plan["aqi_summary"]["realtime_naqi"]) if prev_plan and "aqi_summary" in prev_plan else cur_naqi
    naqi_delta = cur_naqi - prev_naqi
    sudden_change = abs(naqi_delta) >= 50

    flush_h = sim["optimal_flush_hour"]
    flush_label = f"{flush_h:02d}:15 - {flush_h:02d}:{15 + sim['flush_duration_min']:02d}"

    actions: list[dict] = []
    if cur_naqi >= 101 or sudden_change and naqi_delta > 0:
        seal_title = "Sudden Spike: Close Windows Now" if sudden_change and naqi_delta >= 50 else "Keep Windows & Doors Closed"
        actions.append(
            {
                "id": "seal",
                "time_window": "Right Now" if sudden_change else cp_label.split("(")[0].strip(),
                "title": seal_title,
                "instruction": (
                    f"Outside air is at {cur_naqi} NAQI"
                    + (f" (jumped +{naqi_delta} since last check). " if sudden_change and naqi_delta > 0 else ". ")
                    + "Keep balcony and window gaps closed."
                ),
                "impact": f"Cuts daily smoke breathed in (~{sim['cigarettes_equiv_avoided']} fewer cigs/day)",
            }
        )

    if cur_naqi <= 120 or cp_id in ("morning", "afternoon") or abs(now.hour - flush_h) <= 1:
        actions.append(
            {
                "id": "flush",
                "time_window": "Right Now" if cur_naqi <= 80 else flush_label,
                "title": f"Safe {sim['flush_duration_min']}-Min Fresh Air Break",
                "instruction": (
                    "Outside air is clearer in this window. "
                    "Open your balcony and room door for 12 mins to clear stuffy indoor air, then close up."
                ),
                "impact": f"Clears stuffy indoor CO2 ({int(sim['co2_before_flush_ppm'])} → {int(sim['co2_after_flush_ppm'])} ppm)",
            }
        )

    if now.hour <= dinner_hour:
        actions.append(
            {
                "id": "evening",
                "time_window": f"15m before {dinner_time}",
                "title": "Evening Cooking Smoke Protection",
                "instruction": (
                    "Shut bedroom doors before cooking or tadka, turn on the kitchen exhaust 3 mins early, and skip incense/coils tonight."
                ),
                "impact": f"Saves ~{sim['hepa_days_saved_monthly']} filter days/mo (~₹{sim['inr_saved_monthly']}/mo saved)",
            }
        )

    if cp_id == "night" or now.hour >= 21:
        actions.append(
            {
                "id": "night",
                "time_window": "Before Sleep",
                "title": "Bedroom Night Prep",
                "instruction": "Close outer windows, check bedroom door-bottom gap, and keep sleeping air calm overnight.",
                "impact": "Protects 8 hours of overnight breathing",
            }
        )

    alerts = schedule_daily_alarms(
        uid=uid,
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
        "city": loc.get("city") or "Live Location",
        "location": {"lat": loc["lat"], "lng": loc["lng"], "timezone": tz_name},
        "aqi_summary": {k: v for k, v in aqi.items() if not k.startswith("hourly_")},
        "checkpoint": {
            "id": cp_id,
            "label": cp_label,
            "checked_at_time": now.strftime("%I:%M %p").lstrip("0"),
            "sudden_change": sudden_change,
            "naqi_delta": naqi_delta,
            "source": "Open-Meteo Live",
        },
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
    db_store.put_subdoc(uid, "daily_plans", date_str, plan_doc)
    db_store.set_user_doc(
        uid,
        {"last_checkpoint_key": f"{date_str}:{cp_id}", "last_checkpoint_naqi": cur_naqi},
        merge=True,
    )
    return plan_doc


@router.get("/today")
async def get_today_routine(
    request: Request,
    sealing_applied: bool = Query(default=True),
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Compute today's live Open-Meteo AQI, 4-checkpoint recalibration, and dynamic actions."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)
    user_doc = db_store.get_user_doc(user.uid)
    return await compute_user_routine(user.uid, user_doc, sealing_applied=sealing_applied)
