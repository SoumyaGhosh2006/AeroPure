"""Room scan & 2D spatial airflow / Age-of-Air heatmap routes."""

import base64
from dataclasses import asdict
import io
import re
import uuid

from fastapi import APIRouter, Body, Depends, File, Form, HTTPException, Request, UploadFile, status
from PIL import Image

from app.auth import AuthenticatedUser, get_current_user
from app.db import db_store
from app.models.schemas import SimulateMoveRequest
from app.routers.household import require_user_location
from app.security import get_client_ip, rate_limiter, validate_and_sanitize_image
from app.services.aqi_weather import fetch_hourly_aqi_and_weather, fetch_room_environment_insights
from app.services.physics_sim import compute_room_heatmap
from app.services.room_vision import inspect_room_photos

router = APIRouter(prefix="/api/rooms", tags=["rooms"])
_ROOM_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def _make_photo_thumb(raw_bytes: bytes, label: str) -> dict[str, str]:
    """Create a compact (~15 KB) JPEG data-URL thumbnail so room photos persist across refreshes."""
    img = Image.open(io.BytesIO(raw_bytes)).convert("RGB")
    img.thumbnail((360, 360))
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=68)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return {"label": label, "data_url": f"data:image/jpeg;base64,{b64}"}


@router.post("/scan")
async def scan_room(
    request: Request,
    room_name: str = Form(default="Master Bedroom", min_length=2, max_length=60),
    occupants_sleeping: int = Form(default=2, ge=1, le=12),
    room_id: str = Form(default=""),
    wall_labels: str = Form(default=""),
    files: list[UploadFile] = File(...),
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Upload 1-4 directional room photos -> validate safely -> AI geometry/leak extraction -> 2D Age-of-Air heatmap."""
    ip = get_client_ip(request)
    rate_limiter.check_rate_limit("ai", ip=ip, account_id=user.uid)

    if not files or len(files) > 4:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Upload between 1 and 4 room photos.")
    if room_id and not _ROOM_ID_RE.match(room_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid room_id format.")

    user_doc = db_store.get_user_doc(user.uid)
    loc = require_user_location(user_doc)
    hh = user_doc.get("household") or {}

    sanitized_images: list[tuple[bytes, str]] = []
    for f in files:
        raw = await f.read()
        sanitized_images.append(validate_and_sanitize_image(raw))

    labels = [x.strip() for x in wall_labels.split(",") if x.strip()] if wall_labels else []
    default_labels = ["north", "east", "south", "west"]
    wall_photos = [
        _make_photo_thumb(img_bytes, labels[i] if i < len(labels) else default_labels[i])
        for i, (img_bytes, _) in enumerate(sanitized_images)
    ]

    cadr = float(hh.get("purifier_cadr_m3h", 230.0))
    purifier_model = hh.get("purifier_model", "Standard HEPA Purifier")

    aqi = await fetch_hourly_aqi_and_weather(loc["lat"], loc["lng"], loc.get("timezone") or "UTC")
    extracted, provider = await inspect_room_photos(sanitized_images, room_name, purifier_model)
    insights = await fetch_room_environment_insights(
        loc["lat"], loc["lng"], loc.get("timezone") or "UTC", grid=extracted.grid_20x20
    )

    heatmap = compute_room_heatmap(
        grid=extracted.grid_20x20,
        room_volume_m3=extracted.dimensions_m.volume_m3,
        cadr_m3h=cadr,
        outdoor_pm25=aqi["current_pm25"],
        outdoor_wind_kmh=aqi["current_wind_kmh"],
        is_window_open=False,
    )

    target_room_id = room_id or f"room_{uuid.uuid4().hex[:10]}"
    room_record = {
        "room_id": target_room_id,
        "name": room_name,
        "occupants_sleeping": occupants_sleeping,
        "provider": provider,
        "dimensions_m": extracted.dimensions_m.model_dump(),
        "volume_m3": extracted.dimensions_m.volume_m3,
        "grid_20x20": extracted.grid_20x20,
        "leaks": [lk.model_dump() for lk in extracted.leaks],
        "purifier_detected": extracted.purifier_detected,
        "purifier_issue": extracted.purifier_issue,
        "summary": extracted.summary,
        "wall_photos": wall_photos,
        "insights": insights,
        "heatmap": asdict(heatmap),
    }
    db_store.put_subdoc(user.uid, "rooms", target_room_id, room_record)
    return room_record


@router.patch("/{room_id}")
async def rename_room(
    room_id: str,
    request: Request,
    name: str = Body(..., embed=True, min_length=2, max_length=60),
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Rename an existing room."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)
    if not _ROOM_ID_RE.match(room_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid room_id format.")
    room = db_store.get_subdoc(user.uid, "rooms", room_id)
    if not room:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Room not found.")
    room["name"] = name.strip()
    db_store.put_subdoc(user.uid, "rooms", room_id, room)
    return room


@router.delete("/{room_id}/photos")
async def clear_room_photos(
    room_id: str,
    request: Request,
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Delete saved wall photos for a room so the user can retake and recalibrate."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)
    if not _ROOM_ID_RE.match(room_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid room_id format.")
    room = db_store.get_subdoc(user.uid, "rooms", room_id)
    if not room:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Room not found.")
    room["wall_photos"] = []
    db_store.put_subdoc(user.uid, "rooms", room_id, room)
    return room


@router.delete("/{room_id}")
async def delete_room(
    room_id: str,
    request: Request,
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Delete a room card."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)
    if not _ROOM_ID_RE.match(room_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid room_id format.")
    db_store.delete_subdoc(user.uid, "rooms", room_id)
    return {"status": "deleted", "room_id": room_id}


@router.get("")
async def list_rooms(request: Request, user: AuthenticatedUser = Depends(get_current_user)):
    """List all scanned rooms and their saved heatmaps for the authenticated user."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)
    rooms = db_store.list_subdocs(user.uid, "rooms")
    return {"rooms": list(rooms.values())}


@router.post("/{room_id}/simulate-move")
async def simulate_purifier_move(
    room_id: str,
    payload: SimulateMoveRequest,
    request: Request,
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Recompute the 2D Age-of-Air & PM2.5 heatmap interactively when moving purifier or opening window."""
    rate_limiter.check_rate_limit("user", ip=get_client_ip(request), account_id=user.uid)
    if not _ROOM_ID_RE.match(room_id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid room_id format.")

    user_doc = db_store.get_user_doc(user.uid)
    loc = require_user_location(user_doc)
    hh = user_doc.get("household") or {}

    room = db_store.get_subdoc(user.uid, "rooms", room_id)
    if not room:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Room not found.")

    cadr = float(hh.get("purifier_cadr_m3h", 230.0))

    aqi = await fetch_hourly_aqi_and_weather(loc["lat"], loc["lng"], loc.get("timezone") or "UTC")
    heatmap = compute_room_heatmap(
        grid=room["grid_20x20"],
        room_volume_m3=float(room["volume_m3"]),
        cadr_m3h=cadr,
        outdoor_pm25=aqi["current_pm25"],
        outdoor_wind_kmh=aqi["current_wind_kmh"],
        is_window_open=payload.is_window_open,
        override_purifier_xy=(payload.purifier_x, payload.purifier_y),
    )
    return {"room_id": room_id, "sealing_applied": payload.sealing_applied, "heatmap": asdict(heatmap)}
