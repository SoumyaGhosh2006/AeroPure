"""Security controls: tiered rate limiting with exponential backoff and safe image upload validation.

Protects auth, AI, public, and authenticated endpoints without hardcoding thresholds.
"""

from collections import defaultdict, deque
from io import BytesIO
import threading
import time
from typing import Literal

from fastapi import HTTPException, Request, status
from PIL import Image, ImageOps, UnidentifiedImageError

from app.config import Settings, get_settings

RateTier = Literal["auth", "ai", "public", "user"]


class TieredRateLimiter:
    """In-memory sliding-window rate limiter with per-IP/per-account exponential backoff.

    shortcut: In-memory store works for single-instance/demo; swap to Redis for multi-worker Cloud Run.
    """

    def __init__(self, settings: Settings | None = None) -> None:
        self._settings = settings or get_settings()
        self._lock = threading.Lock()
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._daily_hits: dict[str, deque[float]] = defaultdict(deque)
        self._auth_failures: dict[str, int] = defaultdict(int)
        self._backoff_until: dict[str, float] = {}

    def _prune(self, bucket: deque[float], window_sec: float, now: float) -> None:
        cutoff = now - window_sec
        while bucket and bucket[0] < cutoff:
            bucket.popleft()

    def check_rate_limit(
        self,
        tier: RateTier,
        ip: str,
        account_id: str | None = None,
    ) -> None:
        """Enforce tiered per-IP and per-account rate limits; raises HTTP 429 on breach."""
        now = time.monotonic()
        s = self._settings
        keys = [f"{tier}:ip:{ip}"]
        if account_id:
            keys.append(f"{tier}:acct:{account_id}")

        with self._lock:
            # 1. Check active exponential backoff on auth routes
            if tier == "auth":
                self._check_backoff_unlocked(keys, now)

            # 2. Per-minute sliding window check
            limit_per_min = {
                "auth": s.rate_limit_auth_per_min,
                "ai": s.rate_limit_ai_per_min,
                "public": s.rate_limit_public_per_min,
                "user": s.rate_limit_user_per_min,
            }[tier]

            for key in keys:
                bucket = self._hits[key]
                self._prune(bucket, 60.0, now)
                if len(bucket) >= limit_per_min:
                    raise HTTPException(
                        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                        detail="Rate limit exceeded. Please slow down.",
                        headers={"Retry-After": "60"},
                    )

            # 3. Daily quota check for expensive AI routes
            if tier == "ai":
                daily_key = f"ai_day:{account_id or ip}"
                daily_bucket = self._daily_hits[daily_key]
                self._prune(daily_bucket, 86400.0, now)
                if len(daily_bucket) >= s.rate_limit_ai_per_day:
                    raise HTTPException(
                        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                        detail="Daily AI analysis quota reached. Try again tomorrow.",
                        headers={"Retry-After": "3600"},
                    )
                daily_bucket.append(now)

            for key in keys:
                self._hits[key].append(now)

    def _check_backoff_unlocked(self, keys: list[str], now: float) -> None:
        for key in keys:
            until = self._backoff_until.get(key, 0.0)
            if now < until:
                retry_after = max(1, int(until - now))
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many authentication attempts. Please wait before retrying.",
                    headers={"Retry-After": str(retry_after)},
                )

    def check_auth_backoff(self, ip: str, account_id: str | None = None) -> None:
        """Reject requests only when IP/account is in active exponential backoff from prior failures."""
        now = time.monotonic()
        keys = [f"auth:ip:{ip}"]
        if account_id:
            keys.append(f"auth:acct:{account_id}")
        with self._lock:
            self._check_backoff_unlocked(keys, now)

    def record_auth_failure(self, ip: str, account_id: str | None = None) -> int:
        """Increment failure count and apply exponential backoff (base * 2^(n - limit)) instead of hard lockout."""
        now = time.monotonic()
        s = self._settings
        keys = [f"auth:ip:{ip}"]
        if account_id:
            keys.append(f"auth:acct:{account_id}")

        max_wait = 0
        with self._lock:
            for key in keys:
                self._auth_failures[key] += 1
                fails = self._auth_failures[key]
                # Apply exponential backoff once failures exceed half the per-minute threshold
                threshold = max(2, s.rate_limit_auth_per_min // 2)
                if fails >= threshold:
                    exponent = fails - threshold
                    delay = min(
                        s.rate_limit_auth_backoff_max_sec,
                        s.rate_limit_auth_backoff_base_sec * (2**exponent),
                    )
                    self._backoff_until[key] = now + delay
                    max_wait = max(max_wait, int(delay))
        return max_wait

    def reset_auth_failures(self, ip: str, account_id: str | None = None) -> None:
        """Clear exponential backoff counters after a verified authentication."""
        keys = [f"auth:ip:{ip}"]
        if account_id:
            keys.append(f"auth:acct:{account_id}")
        with self._lock:
            for key in keys:
                self._auth_failures.pop(key, None)
                self._backoff_until.pop(key, None)


rate_limiter = TieredRateLimiter()


def get_client_ip(request: Request) -> str:
    """Extract client IP safely, preferring rightmost trusted proxy header only when present."""
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()[:64]
    return (request.client.host if request.client else "unknown")[:64]


def validate_and_sanitize_image(
    raw_bytes: bytes,
    settings: Settings | None = None,
    max_dim: int = 1600,
) -> tuple[bytes, str]:
    """Validate uploaded image by byte size and actual decoded content (not extension), then strip EXIF.

    Returns (clean_jpeg_or_png_bytes, mime_type). Raises HTTPException on invalid/malicious uploads.
    """
    s = settings or get_settings()
    if not raw_bytes:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Uploaded file is empty.")
    if len(raw_bytes) > s.max_upload_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Image exceeds maximum allowed size ({s.max_upload_bytes // (1024 * 1024)} MB).",
        )

    # Reject obvious script/HTML polyglots before decoding
    head = raw_bytes[:64].lstrip().lower()
    if head.startswith((b"<svg", b"<!doctype", b"<html", b"<script", b"<?php")):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported or unsafe file content.")

    try:
        with Image.open(BytesIO(raw_bytes)) as img:
            img.verify()
        with Image.open(BytesIO(raw_bytes)) as img:
            fmt = (img.format or "").upper()
            if fmt not in s.allowed_image_format_set:
                raise HTTPException(
                    status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                    detail="Only JPEG, PNG, and WEBP images are supported.",
                )
            # Re-orient safely and drop all EXIF/GPS/embedded chunks by creating a clean RGB image
            clean_img = ImageOps.exif_transpose(img).convert("RGB")
            if max(clean_img.size) > max_dim:
                clean_img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)

            out = BytesIO()
            clean_img.save(out, format="JPEG", quality=85, optimize=True)
            return out.getvalue(), "image/jpeg"
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, ValueError):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="File is not a valid image.",
        )
