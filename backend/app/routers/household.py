"""Household profile and Direct Impact Ledger routes."""

from dataclasses import asdict
import math
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
import httpx

from app.auth import AuthenticatedUser, get_current_user
from app.db import db_store
from app.models.schemas import HouseholdInput, LocationUpdateRequest
from app.security import get_client_ip, rate_limiter
from app.services.purifier_catalog import PURIFIER_CATALOG, resolve_purifier_cadr

router = APIRouter(prefix="/api/household", tags=["household"])


def has_valid_location(user_doc: dict[str, Any] | None) -> bool:
    """Return True if user_doc contains numeric, finite, in-bounds lat/lng coordinates."""
    if not isinstance(user_doc, dict):
        return False
    loc = user_doc.get("location")
    if not isinstance(loc, dict):
        return False
    lat = loc.get("lat")
    lng = loc.get("lng")
    return (
        isinstance(lat, (int, float))
        and not isinstance(lat, bool)
        and math.isfinite(lat)
        and -90.0 <= lat <= 90.0
        and isinstance(lng, (int, float))
        and not isinstance(lng, bool)
        and math.isfinite(lng)
        and -180.0 <= lng <= 180.0
    )


def require_user_location(user_doc: dict[str, Any] | None) -> dict[str, Any]:
    """Return user's saved location dict or raise HTTP 400 when live location is missing."""
    if not has_valid_location(user_doc):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Live location is required. Please share your location first.",
        )
    assert isinstance(user_doc, dict)
    return user_doc["location"]


@router.get("/purifier-catalog")
async def get_purifier_catalog(request: Request):
    """Public lookup of tested purifier CADRs & filter costs for onboarding dropdown."""
    rate_limiter.check_rate_limit("public", ip=get_client_ip(request))
    return {"purifiers": [asdict(p) for p in PURIFIER_CATALOG]}


@router.get("/reverse-geocode")
async def reverse_geocode(
    request: Request,
    lat: float = Query(ge=-90.0, le=90.0),
    lng: float = Query(ge=-180.0, le=180.0),
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Resolve GPS coordinates to a readable neighborhood/city name (Nominatim -> BigDataCloud)."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)
    timeout = httpx.Timeout(connect=2.5, read=5.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.get(
                "https://nominatim.openstreetmap.org/reverse",
                params={"lat": lat, "lon": lng, "format": "jsonv2", "zoom": 14},
                headers={"User-Agent": "Aeropure/1.0 (https://aeropure.app)"},
            )
            resp.raise_for_status()
            data = resp.json()
            addr = data.get("address", {})
            parts = [
                addr.get("suburb") or addr.get("neighbourhood") or addr.get("town") or addr.get("city_district"),
                addr.get("city") or addr.get("state_district") or addr.get("county"),
                addr.get("state"),
            ]
            label = ", ".join(dict.fromkeys(p for p in parts if p))
            if not label:
                label = data.get("display_name", "").split(",")[0].strip()
            if label:
                return {"place_name": label}
    except Exception:
        pass

    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            bdc = await client.get(
                "https://api.bigdatacloud.net/data/reverse-geocode-client",
                params={"latitude": lat, "longitude": lng, "localityLanguage": "en"},
            )
            bdc.raise_for_status()
            d = bdc.json()
            parts = [d.get("locality") or d.get("city"), d.get("principalSubdivision")]
            label = ", ".join(dict.fromkeys(p for p in parts if p))
            return {"place_name": label}
    except Exception:
        return {"place_name": ""}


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


@router.patch("/location")
async def update_location(
    payload: LocationUpdateRequest,
    request: Request,
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Update user's live coordinates (and optional timezone) without overwriting household profile."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)
    existing = db_store.get_user_doc(user.uid)
    existing_loc = dict(existing.get("location") or {}) if isinstance(existing.get("location"), dict) else {}
    updated_loc: dict[str, Any] = {
        **existing_loc,
        "lat": payload.lat,
        "lng": payload.lng,
        "timezone": payload.timezone or existing_loc.get("timezone") or "UTC",
    }
    db_store.set_user_doc(user.uid, {"location": updated_loc}, merge=True)
    return {"status": "saved", "uid": user.uid, "location": updated_loc}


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
        "configured": bool(has_valid_location(doc) and doc.get("household")),
        "location": doc.get("location"),
        "household": doc.get("household"),
        "impact_totals": doc.get(
            "impact_totals",
            {"pm25_ug_avoided": 0.0, "filter_days_saved": 0.0, "inr_saved": 0, "co2_peaks_avoided": 0},
        ),
    }
