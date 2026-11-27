"""Firebase Authentication initialization and FastAPI dependency verification.

Never trusts client-supplied uid; derives user identity solely from verified Firebase ID tokens
(or explicit local dev bypass when APP_ENV=development and Firebase is not configured).
"""

from dataclasses import dataclass
import json
import logging
from pathlib import Path

from fastapi import Depends, Header, HTTPException, Request, status
import firebase_admin
from firebase_admin import auth as fb_auth
from firebase_admin import credentials

from app.config import Settings, get_settings
from app.security import get_client_ip, rate_limiter

logger = logging.getLogger(__name__)

_firebase_initialized = False


@dataclass(frozen=True)
class AuthenticatedUser:
    uid: str
    email: str | None = None
    is_dev_bypass: bool = False


def init_firebase(settings: Settings | None = None) -> bool:
    """Initialize Firebase Admin SDK once if credentials are supplied. Returns True if active."""
    global _firebase_initialized
    if _firebase_initialized or firebase_admin._apps:
        _firebase_initialized = True
        return True

    s = settings or get_settings()
    cred_json = s.firebase_credentials_json.get_secret_value().strip()
    cred_path = s.firebase_credentials_path.strip()

    try:
        if cred_json:
            cred = credentials.Certificate(json.loads(cred_json))
            firebase_admin.initialize_app(cred)
            _firebase_initialized = True
        elif cred_path and Path(cred_path).is_file():
            cred = credentials.Certificate(cred_path)
            firebase_admin.initialize_app(cred)
            _firebase_initialized = True
    except Exception:
        logger.exception("Failed to initialize Firebase Admin SDK.")
        return False

    return _firebase_initialized


async def get_current_user(
    request: Request,
    authorization: str | None = Header(default=None),
    x_dev_user: str | None = Header(default=None),
    settings: Settings = Depends(get_settings),
) -> AuthenticatedUser:
    """Verify Firebase Bearer token and enforce auth rate limits with exponential backoff."""
    ip = get_client_ip(request)
    fb_active = init_firebase(settings)

    # Enforce active exponential backoff if prior auth failures occurred; allow verified requests under user/ai tiers
    account_hint = x_dev_user.strip()[:64] if x_dev_user else None
    rate_limiter.check_auth_backoff(ip=ip, account_id=account_hint)

    if authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()
        if not token:
            rate_limiter.record_auth_failure(ip, account_hint)
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid authorization header.")

        if not fb_active:
            if settings.is_dev_bypass_enabled:
                rate_limiter.reset_auth_failures(ip, account_hint)
                return AuthenticatedUser(uid=x_dev_user or "demo-user", is_dev_bypass=True)
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Authentication service unavailable.")

        try:
            decoded = fb_auth.verify_id_token(token, check_revoked=True)
            uid = str(decoded["uid"])
            rate_limiter.reset_auth_failures(ip, uid)
            return AuthenticatedUser(uid=uid, email=decoded.get("email"), is_dev_bypass=False)
        except Exception:
            rate_limiter.record_auth_failure(ip, account_hint)
            logger.warning("Firebase ID token verification failed from IP %s", ip)
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Authentication failed. Please sign in again.",
            )

    # Local dev bypass ONLY when explicitly enabled in development and Firebase is unconfigured
    if settings.is_dev_bypass_enabled and not fb_active:
        uid = (x_dev_user or "demo-user").strip()
        if not uid or len(uid) > 64 or not uid.replace("-", "").replace("_", "").isalnum():
            rate_limiter.record_auth_failure(ip, account_hint)
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid dev user identifier.")
        rate_limiter.reset_auth_failures(ip, uid)
        return AuthenticatedUser(uid=uid, is_dev_bypass=True)

    rate_limiter.record_auth_failure(ip, account_hint)
    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")
