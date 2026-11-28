"""Cooking plume (TadkaGuard) and What-If IAQ copilot grounded in physics & live AQI."""

import logging
from typing import Any

from app.models.schemas import CookingGuidanceAI, CookingPrepRequest, CopilotAnswerAI
from app.services.llm_router import llm_router
from app.services.physics_sim import simulate_cooking_plume

logger = logging.getLogger(__name__)


async def generate_cooking_prep(
    req: CookingPrepRequest,
    outdoor_pm25: float,
    images: list[tuple[bytes, str]] | None = None,
) -> dict[str, Any]:
    """Run TadkaGuard plume math and enrich with tailored AI containment + low-emission swap."""
    sim = simulate_cooking_plume(
        cooking_style=req.cooking_style,
        stove_type=req.stove_type,
        has_exhaust_chimney=req.has_exhaust_chimney,
        kitchen_door_open=req.kitchen_door_open,
        duration_min=req.duration_min,
        outdoor_pm25=outdoor_pm25,
    )

    prompt = (
        f"Family is cooking '{req.dish_name}' ({req.cooking_style} on {req.stove_type} stove, "
        f"{req.duration_min} mins, exhaust={req.has_exhaust_chimney}, door_open={req.kitchen_door_open}).\n"
        f"Math model predicts kitchen peak {sim['peak_kitchen_pm25_baseline']} and bedroom peak "
        f"{sim['peak_bedroom_pm25_baseline']} without closing doors, dropping to "
        f"{sim['peak_bedroom_pm25_guarded']} ({sim['bedroom_exposure_reduction_pct']}% drop) with simple steps.\n"
        "Use everyday spoken English like talking to a family member (avoid technical words like 'VOCs', 'NO2', 'aerosolized', or 'containment'). "
        "Provide 3 simple steps (closing bedroom doors, turning on exhaust early, purifier speed) "
        "and 1 easy low-smoke cooking swap."
    )

    provider = "physics-fallback"
    try:
        ai_out, provider = await llm_router.generate_structured(
            prompt=prompt,
            schema_cls=CookingGuidanceAI,
            images_bytes=images,
        )
        steps = ai_out.containment_steps
        swap = ai_out.low_emission_swap
    except Exception:
        logger.info("Using deterministic TadkaGuard fallback guidance.")
        steps = [
            "Close kids' and elderly bedroom doors now; keep bedroom purifier on Medium (do not run kitchen-facing Turbo that pulls fumes in).",
            "Turn on kitchen chimney/exhaust 3 minutes BEFORE heating oil, and keep a slight gap on the kitchen utility window only if outdoor PM2.5 < kitchen peak.",
            "Run exhaust for 10 minutes after turning off the stove so aerosolized oil clears before reopening bedroom doors.",
        ]
        swap = (
            "Temper spices in a covered pan or switch one side dish to an induction/air-fryer/pressure-cooker "
            "to cut oil smoke and gas NO2 buildup."
            if req.stove_type == "gas"
            else "Pre-roast spices dry or cover the pan during tempering to cut oil-smoke PM2.5 spikes."
        )

    return {
        "provider": provider,
        "dish_name": req.dish_name,
        "metrics": sim,
        "containment_steps": steps,
        "low_emission_swap": swap,
    }


async def answer_copilot(
    question: str,
    household: dict[str, Any],
    room_summary: dict[str, Any] | None,
    aqi_summary: dict[str, Any],
) -> dict[str, Any]:
    """Answer user What-If IAQ questions grounded strictly in their room & live AQI."""
    prompt = (
        f"User question: {question}\n"
        f"Outside air: AQI/NAQI ~{aqi_summary.get('realtime_naqi')}, "
        f"wind: {aqi_summary.get('current_wind_kmh')} km/h, note: {aqi_summary.get('calibration_note')}\n"
        f"Household: {household}\n"
        f"Room details: {room_summary or 'No room scanned yet.'}\n"
        "Answer in warm, simple everyday spoken English (2-3 short sentences). Never use technical jargon like 'VOC', 'infiltration', 'stagnant', or 'dispersion'. "
        "Give one clear action they can do right now."
    )

    try:
        ai_out, provider = await llm_router.generate_structured(
            prompt=prompt,
            schema_cls=CopilotAnswerAI,
        )
        return {
            "provider": provider,
            "answer": ai_out.answer,
            "recommended_action_now": ai_out.recommended_action_now,
        }
    except Exception:
        pm = aqi_summary.get("current_pm25", 250)
        naqi = aqi_summary.get("realtime_naqi", 380)
        wind = aqi_summary.get("current_wind_kmh", 5.0)
        can_open = pm < 160 and wind >= 8.0
        fallback_ans = (
            f"Current calibrated outdoor PM2.5 is {pm} ug/m3 (NAQI ~{naqi}, wind {wind} km/h). "
            + (
                "Conditions allow a brief 10-minute cross-ventilation flush to clear indoor CO2, followed by sealing and running your purifier."
                if can_open
                else "Keep windows sealed right now—opening them will flood indoor air with fine particulates. Wait for the afternoon mixing window."
            )
        )
        return {
            "provider": "physics-fallback",
            "answer": fallback_ans,
            "recommended_action_now": "Open window for 10 mins then purge" if can_open else "Keep sealed & run purifier on Speed 2",
        }
