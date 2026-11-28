"""Firebase Authentication initialization and FastAPI dependency verification.

Never trusts client-supplied uid; derives user identity solely from verified Firebase ID tokens.
"""

from dataclasses import dataclass
import json
import logging
from pathlib import Path

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import firebase_admin
from firebase_admin import auth as fb_auth
from firebase_admin import credentials

from app.config import Settings, get_settings
from app.security import get_client_ip, rate_limiter

logger = logging.getLogger(__name__)

_firebase_initialized = False
bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthenticatedUser:
    uid: str
    email: str | None = None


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
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    settings: Settings = Depends(get_settings),
) -> AuthenticatedUser:
    """Verify Firebase Bearer token and enforce auth rate limits with exponential backoff."""
    ip = get_client_ip(request)
    rate_limiter.check_auth_backoff(ip=ip)

    if (
        credentials is None
        or credentials.scheme.lower() != "bearer"
        or not credentials.credentials.strip()
    ):
        rate_limiter.record_auth_failure(ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    fb_active = init_firebase(settings)
    if not fb_active:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication service unavailable.",
        )

    token = credentials.credentials.strip()
    try:
        decoded = fb_auth.verify_id_token(token, check_revoked=True)
        uid = str(decoded.get("uid") or "").strip()
        if not uid:
            raise ValueError("Missing uid in decoded Firebase token.")
        rate_limiter.reset_auth_failures(ip, uid)
        return AuthenticatedUser(uid=uid, email=decoded.get("email"))
    except (
        fb_auth.InvalidIdTokenError,
        fb_auth.ExpiredIdTokenError,
        fb_auth.RevokedIdTokenError,
        fb_auth.UserDisabledError,
        fb_auth.CertificateFetchError,
        ValueError,
        KeyError,
    ):
        rate_limiter.record_auth_failure(ip)
        logger.warning("Firebase ID token verification failed from IP %s", ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication failed. Please sign in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    except Exception:
        rate_limiter.record_auth_failure(ip)
        logger.warning("Unexpected Firebase ID token verification error from IP %s", ip)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication failed. Please sign in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )
