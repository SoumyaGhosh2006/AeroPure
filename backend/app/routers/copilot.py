"""TadkaGuard cooking plume and What-If IAQ copilot routes."""

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status

from app.auth import AuthenticatedUser, get_current_user
from app.db import db_store
from app.models.schemas import CookingPrepRequest, CopilotAskRequest
from app.security import get_client_ip, rate_limiter, validate_and_sanitize_image
from app.services.aqi_weather import fetch_hourly_aqi_and_weather
from app.services.copilot import answer_copilot, generate_cooking_prep

router = APIRouter(prefix="/api/copilot", tags=["copilot"])


@router.post("/cooking-prep")
async def cooking_prep(
    request: Request,
    dish_name: str = Form(min_length=2, max_length=120),
    cooking_style: str = Form(default="tadka"),
    stove_type: str = Form(default="gas"),
    has_exhaust_chimney: bool = Form(default=True),
    kitchen_door_open: bool = Form(default=True),
    duration_min: int = Form(default=25),
    photo: UploadFile | None = File(default=None),
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Predict cooking/tadka PM2.5 bleed and return containment steps + low-emission swap."""
    rate_limiter.check_rate_limit("ai", ip=get_client_ip(request), account_id=user.uid)

    # Strict schema validation via Pydantic
    req_model = CookingPrepRequest(
        dish_name=dish_name,
        cooking_style=cooking_style,  # type: ignore[arg-type]
        stove_type=stove_type,  # type: ignore[arg-type]
        has_exhaust_chimney=has_exhaust_chimney,
        kitchen_door_open=kitchen_door_open,
        duration_min=duration_min,
    )

    images: list[tuple[bytes, str]] | None = None
    if photo is not None:
        raw = await photo.read()
        images = [validate_and_sanitize_image(raw)]

    user_doc = db_store.get_user_doc(user.uid)
    loc = user_doc.get("location", {"lat": 28.6139, "lng": 77.2090, "timezone": "Asia/Kolkata"})
    aqi = await fetch_hourly_aqi_and_weather(loc["lat"], loc["lng"], loc.get("timezone", "Asia/Kolkata"))

    return await generate_cooking_prep(req_model, outdoor_pm25=aqi["current_pm25"], images=images)


@router.post("/ask")
async def ask_copilot(
    payload: CopilotAskRequest,
    request: Request,
    user: AuthenticatedUser = Depends(get_current_user),
):
    """Answer user What-If IAQ questions grounded in their scanned room and live AQI."""
    rate_limiter.check_rate_limit("ai", ip=get_client_ip(request), account_id=user.uid)

    user_doc = db_store.get_user_doc(user.uid)
    loc = user_doc.get("location", {"lat": 28.6139, "lng": 77.2090, "timezone": "Asia/Kolkata"})
    hh = user_doc.get("household", {})
    aqi = await fetch_hourly_aqi_and_weather(loc["lat"], loc["lng"], loc.get("timezone", "Asia/Kolkata"))

    room_summary = None
    if payload.room_id:
        room = db_store.get_subdoc(user.uid, "rooms", payload.room_id)
        if not room:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Referenced room not found.")
        room_summary = {
            "name": room.get("name"),
            "volume_m3": room.get("volume_m3"),
            "leaks": room.get("leaks"),
            "purifier_issue": room.get("purifier_issue"),
            "current_efficiency": room.get("heatmap", {}).get("current_efficiency"),
            "optimal_efficiency": room.get("heatmap", {}).get("optimal_efficiency"),
        }

    return await answer_copilot(payload.question, hh, room_summary, aqi)
