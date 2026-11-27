"""Household profile and Direct Impact Ledger routes."""

from dataclasses import asdict
from fastapi import APIRouter, Depends, Request

from app.auth import AuthenticatedUser, get_current_user
from app.db import db_store
from app.models.schemas import HouseholdInput
from app.security import get_client_ip, rate_limiter
from app.services.purifier_catalog import PURIFIER_CATALOG, resolve_purifier_cadr

router = APIRouter(prefix="/api/household", tags=["household"])


@router.get("/purifier-catalog")
async def get_purifier_catalog(request: Request):
    """Public lookup of tested purifier CADRs & filter costs for onboarding dropdown."""
    rate_limiter.check_rate_limit("public", ip=get_client_ip(request))
    return {"purifiers": [asdict(p) for p in PURIFIER_CATALOG]}


@router.post("")
async def upsert_household(
    payload: HouseholdInput,
    request: Request,
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Save or update user location, vulnerable occupants, purifier specs, and dinner time."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)

    existing = db_store.get_user_doc(user.uid)
    impact_totals = existing.get(
        "impact_totals",
        {"pm25_ug_avoided": 0.0, "filter_days_saved": 0.0, "inr_saved": 0, "co2_peaks_avoided": 0},
    )

    doc = {
        "location": {
            "city": payload.city,
            "lat": payload.lat,
            "lng": payload.lng,
            "pincode": payload.pincode,
            "timezone": payload.timezone,
        },
        "household": {
            "adults": payload.adults,
            "kids": payload.kids,
            "elderly": payload.elderly,
            "sensitivities": payload.sensitivities,
            "purifier_model": payload.purifier_model,
            "purifier_cadr_m3h": resolve_purifier_cadr(payload.purifier_model, payload.purifier_cadr_m3h),
            "dinner_time": payload.dinner_time,
        },
        "impact_totals": impact_totals,
    }
    db_store.set_user_doc(user.uid, doc, merge=True)
    return {"status": "saved", "uid": user.uid, **doc}


@router.get("")
async def get_household(
    request: Request,
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Fetch user's household profile and cumulative Direct Impact Ledger."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)
    doc = db_store.get_user_doc(user.uid)
    return {
        "uid": user.uid,
        "configured": bool(doc.get("location") and doc.get("household")),
        "location": doc.get("location"),
        "household": doc.get("household"),
        "impact_totals": doc.get(
            "impact_totals",
            {"pm25_ug_avoided": 0.0, "filter_days_saved": 0.0, "inr_saved": 0, "co2_peaks_avoided": 0},
        ),
    }
