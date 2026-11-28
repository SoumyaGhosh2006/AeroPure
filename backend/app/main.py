"""FastAPI application entrypoint, global leak-free error handling, and scheduler lifespan."""

from contextlib import asynccontextmanager
import hmac
import logging
import uuid

from fastapi import FastAPI, Header, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.auth import init_firebase
from app.config import get_settings
from app.routers import copilot, household, notifications, rooms, routine
from app.security import get_client_ip, rate_limiter
from app.services.llm_router import llm_router
from app.services.notifier import poll_and_dispatch_due_alerts, start_scheduler, stop_scheduler

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_firebase()
    start_scheduler()
    try:
        yield
    finally:
        stop_scheduler()


settings = get_settings()
app = FastAPI(
    title=settings.app_name,
    version="1.0.0",
    docs_url="/docs" if settings.app_env.lower() != "production" else None,
    redoc_url=None,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.middleware("http")
async def attach_request_id(request: Request, call_next):
    req_id = uuid.uuid4().hex[:12]
    request.state.request_id = req_id
    response = await call_next(request)
    response.headers["X-Request-Id"] = req_id
    # Basic security headers
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    return response


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    req_id = getattr(request.state, "request_id", "unknown")
    fields = [".".join(str(x) for x in err.get("loc", [])) for err in exc.errors()]
    logger.warning("Validation failed req=%s fields=%s", req_id, fields)
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={"error": "Invalid input parameters.", "fields": fields, "request_id": req_id},
    )


@app.exception_handler(HTTPException)
async def http_error_handler(request: Request, exc: HTTPException):
    req_id = getattr(request.state, "request_id", "unknown")
    headers = dict(exc.headers) if exc.headers else None
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": str(exc.detail), "request_id": req_id},
        headers=headers,
    )


@app.exception_handler(Exception)
async def unhandled_error_handler(request: Request, exc: Exception):
    """Log full stack trace server-side; return only a generic safe message to the client."""
    req_id = getattr(request.state, "request_id", "unknown")
    logger.exception("Unhandled error req=%s path=%s", req_id, request.url.path)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"error": "An internal error occurred. Please try again later.", "request_id": req_id},
    )


@app.get("/api/health", tags=["system"])
async def health(request: Request):
    """Public health check reporting active AI tiers and Firebase mode (no secrets exposed)."""
    rate_limiter.check_rate_limit("public", ip=get_client_ip(request))
    return {
        "status": "ok",
        "env": settings.app_env,
        "firebase_active": init_firebase(settings),
        "ai_providers_configured": llm_router.available_providers(),
    }


app.include_router(household.router)
app.include_router(rooms.router)
app.include_router(routine.router)
app.include_router(copilot.router)
app.include_router(notifications.router)


@app.post("/api/cron/checkpoint")
async def trigger_checkpoint_cron(
    request: Request,
    x_cron_secret: str | None = Header(default=None, alias="X-Cron-Secret"),
):
    """External cron trigger (07:30, 14:15, 17:30, 21:30 IST) to recalibrate & send due FCM alarms."""
    rate_limiter.check_rate_limit("public", ip=get_client_ip(request))
    expected = settings.cron_secret.get_secret_value().strip()
    if not expected:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Cron secret not configured.")
    if not x_cron_secret or not hmac.compare_digest(x_cron_secret, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid cron secret.")
    await poll_and_dispatch_due_alerts()
    return {"status": "ok", "ran_at": uuid.uuid4().hex[:8]}
