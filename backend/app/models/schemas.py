"""Strict Pydantic v2 schemas for input validation, AI structured output, and API responses.

All user and AI-extracted payloads are validated for type, bounds, and format before processing.
"""

import math
import re
from typing import Literal
from zoneinfo import ZoneInfo
from pydantic import BaseModel, Field, field_validator, model_validator

CellType = Literal["FREE", "WALL", "WINDOW", "DOOR", "OBSTACLE", "HEAT", "PURIFIER"]
SensitivityType = Literal["infant", "child", "elderly", "asthma", "copd", "pregnancy"]

_HH_MM_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_TIMEZONE_RE = re.compile(r"^[A-Za-z_]+/[A-Za-z0-9_+-]+(?:/[A-Za-z0-9_+-]+)?$|^UTC$")


class HouseholdInput(BaseModel):
    """User location, family vulnerability profile, and purifier hardware."""

    city: str = Field(min_length=2, max_length=80)
    lat: float = Field(ge=-90.0, le=90.0)
    lng: float = Field(ge=-180.0, le=180.0)
    pincode: str = Field(default="", max_length=16, pattern=r"^[A-Za-z0-9\- ]*$")
    timezone: str = Field(default="Asia/Kolkata", max_length=64)
    adults: int = Field(default=2, ge=0, le=15)
    kids: int = Field(default=0, ge=0, le=15)
    elderly: int = Field(default=0, ge=0, le=15)
    sensitivities: list[SensitivityType] = Field(default_factory=list, max_length=6)
    purifier_model: str = Field(default="None / DIY CR Box", min_length=1, max_length=80)
    purifier_cadr_m3h: float = Field(default=230.0, ge=0.0, le=1500.0)
    dinner_time: str = Field(default="20:00")

    @field_validator("timezone")
    @classmethod
    def validate_timezone(cls, v: str) -> str:
        if not _TIMEZONE_RE.match(v):
            raise ValueError("Invalid IANA timezone format (e.g., Asia/Kolkata).")
        return v

    @field_validator("dinner_time")
    @classmethod
    def validate_dinner_time(cls, v: str) -> str:
        if not _HH_MM_RE.match(v):
            raise ValueError("dinner_time must use 24h HH:MM format.")
        return v

    @model_validator(mode="after")
    def require_at_least_one_occupant(self) -> "HouseholdInput":
        if self.adults + self.kids + self.elderly < 1:
            raise ValueError("Household must include at least 1 occupant.")
        return self


class LocationUpdateRequest(BaseModel):
    """Live browser geolocation update payload."""

    lat: float = Field(ge=-90.0, le=90.0)
    lng: float = Field(ge=-180.0, le=180.0)
    timezone: str | None = Field(default=None, max_length=64)

    @field_validator("lat", "lng", mode="before")
    @classmethod
    def reject_bool_or_non_finite_coords(cls, v):
        if isinstance(v, bool):
            raise ValueError("Coordinate must be a number, not boolean.")
        if isinstance(v, float) and not math.isfinite(v):
            raise ValueError("Coordinate must be a finite number.")
        return v

    @field_validator("timezone")
    @classmethod
    def validate_optional_timezone(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if not v:
            return None
        if not _TIMEZONE_RE.match(v):
            raise ValueError("Invalid IANA timezone format.")
        try:
            ZoneInfo(v)
        except Exception as exc:
            raise ValueError("Unknown IANA timezone.") from exc
        return v


class RoomDimensions(BaseModel):
    length_m: float = Field(ge=1.5, le=20.0)
    width_m: float = Field(ge=1.5, le=20.0)
    height_m: float = Field(default=3.0, ge=2.0, le=6.0)

    @property
    def volume_m3(self) -> float:
        return round(self.length_m * self.width_m * self.height_m, 2)


class RoomLeak(BaseModel):
    leak_type: str = Field(min_length=2, max_length=60)
    location_desc: str = Field(min_length=2, max_length=140)
    severity: Literal["low", "medium", "high"]
    diy_fix: str = Field(min_length=4, max_length=220)
    estimated_cost_inr: int = Field(default=0, ge=0, le=50000)


class RoomOpening(BaseModel):
    wall: Literal["north", "south", "east", "west"]
    kind: Literal["WINDOW", "DOOR"]
    start_pct: float = Field(ge=0.0, le=95.0)
    end_pct: float = Field(ge=5.0, le=100.0)


class RoomObstacle(BaseModel):
    label: str = Field(min_length=2, max_length=40)
    x_pct: float = Field(ge=0.0, le=95.0)
    y_pct: float = Field(ge=0.0, le=95.0)
    w_pct: float = Field(ge=5.0, le=90.0)
    h_pct: float = Field(ge=5.0, le=90.0)


class RoomPointPct(BaseModel):
    x_pct: float = Field(ge=0.0, le=100.0)
    y_pct: float = Field(ge=0.0, le=100.0)


class VisionRoomGeometry(BaseModel):
    """Compact geometric primitives returned by Vision AI (rasterized deterministically to 20x20)."""

    dimensions_m: RoomDimensions
    openings: list[RoomOpening] = Field(min_length=1, max_length=10)
    obstacles: list[RoomObstacle] = Field(min_length=1, max_length=12)
    heat_sources: list[RoomPointPct] = Field(default_factory=list, max_length=6)
    purifier_xy_pct: RoomPointPct | None = None
    leaks: list[RoomLeak] = Field(min_length=1, max_length=12)
    purifier_detected: bool
    purifier_issue: str = Field(min_length=3, max_length=240)
    summary: str = Field(min_length=10, max_length=400)


class VisionRoomExtraction(BaseModel):
    """Final rasterized 20x20 room geometry & leak schema stored and fed to physics_sim."""

    dimensions_m: RoomDimensions
    grid_20x20: list[list[CellType]] = Field(min_length=20, max_length=20)
    leaks: list[RoomLeak] = Field(default_factory=list, max_length=12)
    purifier_detected: bool = False
    purifier_issue: str = Field(default="", max_length=240)
    summary: str = Field(min_length=5, max_length=400)

    @field_validator("grid_20x20")
    @classmethod
    def validate_square_grid(cls, grid: list[list[CellType]]) -> list[list[CellType]]:
        if len(grid) != 20 or any(len(row) != 20 for row in grid):
            raise ValueError("grid_20x20 must be exactly 20 rows by 20 columns.")
        return grid


class SimulateMoveRequest(BaseModel):
    purifier_x: int = Field(ge=0, le=19)
    purifier_y: int = Field(ge=0, le=19)
    sealing_applied: bool = Field(default=False)
    is_window_open: bool = Field(default=False)


class CookingPrepRequest(BaseModel):
    dish_name: str = Field(min_length=2, max_length=120)
    cooking_style: Literal["tadka", "deep_fry", "stir_fry", "boil_steam", "baking"] = "tadka"
    stove_type: Literal["gas", "induction", "electric"] = "gas"
    has_exhaust_chimney: bool = True
    kitchen_door_open: bool = True
    duration_min: int = Field(default=25, ge=5, le=180)


class CookingGuidanceAI(BaseModel):
    containment_steps: list[str] = Field(min_length=2, max_length=5)
    low_emission_swap: str = Field(min_length=5, max_length=260)


class CopilotAskRequest(BaseModel):
    question: str = Field(min_length=3, max_length=500)
    room_id: str | None = Field(default=None, max_length=64, pattern=r"^[A-Za-z0-9_-]*$")


class CopilotAnswerAI(BaseModel):
    answer: str = Field(min_length=5, max_length=1200)
    recommended_action_now: str = Field(min_length=3, max_length=240)


class NotificationRegisterRequest(BaseModel):
    fcm_token: str = Field(min_length=10, max_length=512)
    device_type: Literal["android_pwa", "ios_pwa", "desktop_web"] = "android_pwa"
    timezone: str = Field(default="Asia/Kolkata", max_length=64)
    enabled: bool = True
    quiet_start: str = Field(default="23:00")
    quiet_end: str = Field(default="06:30")

    @field_validator("timezone")
    @classmethod
    def validate_tz(cls, v: str) -> str:
        if not _TIMEZONE_RE.match(v):
            raise ValueError("Invalid timezone.")
        return v

    @field_validator("quiet_start", "quiet_end")
    @classmethod
    def validate_hhmm(cls, v: str) -> str:
        if not _HH_MM_RE.match(v):
            raise ValueError("Quiet hours must use HH:MM format.")
        return v


class NotificationAckRequest(BaseModel):
    alert_id: str = Field(min_length=2, max_length=80, pattern=r"^[A-Za-z0-9_:-]+$")
    action: Literal["done", "snooze"]
    snooze_minutes: int = Field(default=15, ge=5, le=120)
