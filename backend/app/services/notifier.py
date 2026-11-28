"""Alarm-style mobile push notification scheduler (APScheduler -> Firebase Cloud Messaging).

Generates daily timed alerts (Seal, Safe Flush, Re-Seal, Pre-Cooking, Night Sleep) and dispatches
FCM pushes so mobile users act at the exact optimal moment without remembering to open the app.
"""

from datetime import datetime, timedelta
import logging
from typing import Any
from zoneinfo import ZoneInfo

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from firebase_admin import messaging

from app.auth import init_firebase
from app.config import get_settings
from app.db import db_store

logger = logging.getLogger(__name__)
scheduler = AsyncIOScheduler()


def _in_quiet_hours(now_hhmm: str, quiet_start: str, quiet_end: str) -> bool:
    if quiet_start <= quiet_end:
        return quiet_start <= now_hhmm <= quiet_end
    return now_hhmm >= quiet_start or now_hhmm <= quiet_end


def schedule_daily_alarms(
    uid: str,
    date_str: str,
    timezone: str,
    flush_hour: int,
    flush_min_duration: int,
    co2_before: float,
    co2_after: float,
    outdoor_pm25_flush: float,
    dinner_time: str,
) -> list[dict[str, Any]]:
    """Build and persist today's alarm-style notification schedule for a user."""
    tz = ZoneInfo(timezone)
    today = datetime.now(tz).date()

    def _iso_at(hour: int, minute: int) -> str:
        dt = datetime(today.year, today.month, today.day, hour, minute, tzinfo=tz)
        return dt.isoformat()

    d_hour, d_min = (int(x) for x in dinner_time.split(":"))
    pre_cook_dt = datetime(today.year, today.month, today.day, d_hour, d_min, tzinfo=tz) - timedelta(minutes=15)
    reseal_dt = datetime(today.year, today.month, today.day, flush_hour, 15, tzinfo=tz) + timedelta(
        minutes=flush_min_duration
    )

    alerts = [
        {
            "alert_id": f"{date_str}:morning_seal",
            "type": "morning_seal",
            "trigger_at_iso": _iso_at(7, 30),
            "title": "Morning Smog Seal Active",
            "body": "Winter inversion peak outside. Keep balcony sealed and purifier on Speed 2.",
            "impact_credit": {"pm25_ug_avoided": 45.0, "filter_days_saved": 0.4, "inr_saved": 5},
            "status": "pending",
        },
        {
            "alert_id": f"{date_str}:safe_flush_start",
            "type": "safe_flush_start",
            "trigger_at_iso": _iso_at(flush_hour, 15),
            "title": f"{flush_min_duration}-Min Fresh Air Window Open!",
            "body": (
                f"Outdoor PM2.5 dipped (~{outdoor_pm25_flush} ug/m3). Open balcony & door now to drop "
                f"CO2 from {int(co2_before)} -> {int(co2_after)} ppm."
            ),
            "impact_credit": {"pm25_ug_avoided": 25.0, "filter_days_saved": 0.3, "inr_saved": 4, "co2_peaks_avoided": 1},
            "status": "pending",
        },
        {
            "alert_id": f"{date_str}:safe_flush_end",
            "type": "safe_flush_end",
            "trigger_at_iso": reseal_dt.isoformat(),
            "title": "Time's Up — Re-Seal Windows Now",
            "body": "Close balcony door & run purifier on Turbo for 10 mins to scrub residual PM2.5.",
            "impact_credit": {"pm25_ug_avoided": 60.0, "filter_days_saved": 0.5, "inr_saved": 7},
            "status": "pending",
        },
        {
            "alert_id": f"{date_str}:pre_cooking",
            "type": "pre_cooking",
            "trigger_at_iso": pre_cook_dt.isoformat(),
            "title": "Cooking Soon? Start TadkaGuard",
            "body": "Close kids' bedroom door & turn on kitchen exhaust 3 mins before tadka.",
            "impact_credit": {"pm25_ug_avoided": 85.0, "filter_days_saved": 0.8, "inr_saved": 11},
            "status": "pending",
        },
        {
            "alert_id": f"{date_str}:sleep_mode",
            "type": "sleep_mode",
            "trigger_at_iso": _iso_at(22, 30),
            "title": "Switch Purifier to Night Quiet Mode",
            "body": "Room PM2.5 is stabilized. Drop to Speed 1/Quiet to save 40% energy & extend HEPA life.",
            "impact_credit": {"pm25_ug_avoided": 20.0, "filter_days_saved": 0.4, "inr_saved": 6},
            "status": "pending",
        },
    ]

    existing = db_store.list_subdocs(uid, "scheduled_alerts")
    for alert in alerts:
        aid = alert["alert_id"]
        # Preserve already sent/acked state if re-computing routine during the same day
        if aid in existing and existing[aid].get("status") in ("sent", "acked"):
            alert["status"] = existing[aid]["status"]
        db_store.put_subdoc(uid, "scheduled_alerts", aid, alert)
    return alerts


def send_fcm_push(tokens: list[str], title: str, body: str, alert_id: str) -> dict[str, Any]:
    """Send high-priority mobile push notification via Firebase Cloud Messaging."""
    if not tokens:
        return {"sent": 0, "mode": "no-tokens"}
    if not init_firebase():
        logger.info("[DEV PUSH PREVIEW] alert=%s title=%r", alert_id, title)
        return {"sent": len(tokens), "mode": "dev-log-only"}

    sent_count = 0
    for token in tokens:
        msg = messaging.Message(
            notification=messaging.Notification(title=title, body=body),
            data={"alert_id": alert_id, "click_action": "AEROPURE_ALARM"},
            token=token,
            android=messaging.AndroidConfig(priority="high"),
        )
        try:
            messaging.send(msg)
            sent_count += 1
        except Exception:
            logger.warning("FCM send failed for alert %s.", alert_id)
    return {"sent": sent_count, "mode": "fcm-live"}


async def poll_and_dispatch_due_alerts() -> None:
    """Background tick: dispatch pending alerts whose trigger time has arrived."""
    for uid in db_store.list_all_user_ids():
        user_doc = db_store.get_user_doc(uid)
        prefs = user_doc.get("notification_prefs", {})
        if not prefs.get("enabled", True):
            continue

        tokens = [t.get("token") for t in user_doc.get("fcm_tokens", []) if t.get("token")]
        tz_name = prefs.get("timezone") or user_doc.get("location", {}).get("timezone", "Asia/Kolkata")
        try:
            now = datetime.now(ZoneInfo(tz_name))
        except Exception:
            now = datetime.now(ZoneInfo("UTC"))

        if _in_quiet_hours(now.strftime("%H:%M"), prefs.get("quiet_start", "23:00"), prefs.get("quiet_end", "06:30")):
            continue

        # 4-checkpoint background recalibration (07:30, 14:15, 17:30, 21:30) using free Open-Meteo data
        loc = user_doc.get("location") or {}
        if loc.get("lat") is not None and loc.get("lng") is not None:
            from app.routers.routine import active_checkpoint, compute_user_routine

            cp_id, cp_label = active_checkpoint(now)
            cp_key = f"{now.strftime('%Y-%m-%d')}:{cp_id}"
            if user_doc.get("last_checkpoint_key") != cp_key:
                try:
                    plan = await compute_user_routine(uid, user_doc)
                    cp_info = plan.get("checkpoint", {})
                    cur_naqi = int(plan["aqi_summary"]["realtime_naqi"])
                    if cp_info.get("sudden_change") or cur_naqi >= 200:
                        send_fcm_push(
                            tokens,
                            f"Air Check ({cur_naqi} NAQI)",
                            f"{cp_label}: Today's actions updated for current outdoor air.",
                            cp_key,
                        )
                except Exception:
                    logger.warning("Checkpoint recalibration failed for user %s.", uid)

        alerts = db_store.list_subdocs(uid, "scheduled_alerts")
        for aid, alert in alerts.items():
            if alert.get("status") != "pending":
                continue
            try:
                trig = datetime.fromisoformat(alert["trigger_at_iso"])
            except Exception:
                continue
            # Fire if within 15 minutes past trigger time
            if timedelta(0) <= (now - trig) <= timedelta(minutes=15):
                send_fcm_push(tokens, alert["title"], alert["body"], aid)
                alert["status"] = "sent"
                alert["sent_at_iso"] = now.isoformat()
                db_store.put_subdoc(uid, "scheduled_alerts", aid, alert)


def start_scheduler() -> None:
    s = get_settings()
    if s.enable_notification_scheduler and not scheduler.running:
        scheduler.add_job(
            poll_and_dispatch_due_alerts,
            "interval",
            seconds=s.scheduler_poll_interval_sec,
            id="fcm_alarm_dispatcher",
            replace_existing=True,
        )
        scheduler.start()


def stop_scheduler() -> None:
    if scheduler.running:
        scheduler.shutdown(wait=False)
