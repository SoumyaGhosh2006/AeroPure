"""Mobile push notification (FCM) registration, alarm schedule listing, and Done/Snooze ack routes."""

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.auth import AuthenticatedUser, get_current_user
from app.db import db_store
from app.models.schemas import NotificationAckRequest, NotificationRegisterRequest
from app.security import get_client_ip, rate_limiter
from app.services.notifier import send_fcm_push

router = APIRouter(prefix="/api/notifications", tags=["notifications"])


@router.post("/register")
async def register_device(
    payload: NotificationRegisterRequest,
    request: Request,
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Save mobile PWA FCM token, timezone, and quiet hours."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)

    user_doc = db_store.get_user_doc(user.uid)
    tokens = [t for t in user_doc.get("fcm_tokens", []) if t.get("token") != payload.fcm_token]
    tokens.append(
        {
            "token": payload.fcm_token,
            "device_type": payload.device_type,
            "updated_at": datetime.now(ZoneInfo("UTC")).isoformat(),
        }
    )

    db_store.set_user_doc(
        user.uid,
        {
            "fcm_tokens": tokens[-5:],  # Keep up to 5 recent devices per user
            "notification_prefs": {
                "enabled": payload.enabled,
                "timezone": payload.timezone,
                "quiet_start": payload.quiet_start,
                "quiet_end": payload.quiet_end,
            },
        },
        merge=True,
    )
    return {"status": "registered", "devices_count": len(tokens[-5:])}


@router.get("/alerts")
async def list_alerts(request: Request, user: AuthenticatedUser = Depends(get_current_user)):
    """List scheduled and recent alarm notifications for the current user."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)
    alerts = db_store.list_subdocs(user.uid, "scheduled_alerts")
    ordered = sorted(alerts.values(), key=lambda a: a.get("trigger_at_iso", ""))
    return {"alerts": ordered}


@router.post("/ack")
async def ack_alert(
    payload: NotificationAckRequest,
    request: Request,
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Mark an alarm Done (crediting Direct Impact Ledger) or Snooze it."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)

    alert = db_store.get_subdoc(user.uid, "scheduled_alerts", payload.alert_id)
    if not alert:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Alert not found.")

    if payload.action == "snooze":
        orig = datetime.fromisoformat(alert["trigger_at_iso"])
        alert["trigger_at_iso"] = (orig + timedelta(minutes=payload.snooze_minutes)).isoformat()
        alert["status"] = "pending"
        db_store.put_subdoc(user.uid, "scheduled_alerts", payload.alert_id, alert)
        return {"status": "snoozed", "alert": alert}

    # Credit Direct Impact Ledger only once per alert
    if alert.get("status") != "acked":
        user_doc = db_store.get_user_doc(user.uid)
        totals = user_doc.get(
            "impact_totals",
            {"pm25_ug_avoided": 0.0, "filter_days_saved": 0.0, "inr_saved": 0, "co2_peaks_avoided": 0},
        )
        credit = alert.get("impact_credit", {})
        totals["pm25_ug_avoided"] = round(float(totals.get("pm25_ug_avoided", 0.0)) + float(credit.get("pm25_ug_avoided", 0.0)), 1)
        totals["filter_days_saved"] = round(float(totals.get("filter_days_saved", 0.0)) + float(credit.get("filter_days_saved", 0.0)), 1)
        totals["inr_saved"] = int(totals.get("inr_saved", 0)) + int(credit.get("inr_saved", 0))
        totals["co2_peaks_avoided"] = int(totals.get("co2_peaks_avoided", 0)) + int(credit.get("co2_peaks_avoided", 0))
        db_store.set_user_doc(user.uid, {"impact_totals": totals}, merge=True)

    alert["status"] = "acked"
    db_store.put_subdoc(user.uid, "scheduled_alerts", payload.alert_id, alert)
    return {"status": "acked", "alert": alert}


@router.post("/test")
async def trigger_test_push(request: Request, user: AuthenticatedUser = Depends(get_current_user)):
    """Send an immediate test push notification to verify mobile PWA/FCM delivery."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)
    user_doc = db_store.get_user_doc(user.uid)
    tokens = [t.get("token") for t in user_doc.get("fcm_tokens", []) if t.get("token")]
    result = send_fcm_push(
        tokens=tokens,
        title="AirSeal & Flush Test Alarm",
        body="Notifications are active! You'll get timed Flush & TadkaGuard reminders here.",
        alert_id="test_alarm",
    )
    return {"status": "dispatched", **result}
