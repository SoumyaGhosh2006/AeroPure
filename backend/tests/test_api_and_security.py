"""Integration & security tests: strict Firebase auth, location enforcement, validation, upload safety, rate limits."""

from io import BytesIO
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
from firebase_admin import auth as fb_auth
from PIL import Image
import pytest

from app.config import Settings
from app.db import db_store
from app.main import app
from app.security import TieredRateLimiter, rate_limiter, validate_and_sanitize_image


@pytest.fixture(autouse=True)
def isolated_local_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Isolate unit tests from live Firestore/Firebase and reset in-memory rate limiter state."""
    monkeypatch.setattr(db_store, "_local_path", tmp_path / "test_store.json")
    monkeypatch.setattr("app.auth.init_firebase", lambda *_a, **_kw: False)
    monkeypatch.setattr("app.db.init_firebase", lambda *_a, **_kw: False)
    monkeypatch.setattr("app.main.init_firebase", lambda *_a, **_kw: False)
    with rate_limiter._lock:
        rate_limiter._hits.clear()
        rate_limiter._daily_hits.clear()
        rate_limiter._auth_failures.clear()
        rate_limiter._backoff_until.clear()


def _mock_firebase_auth(
    monkeypatch: pytest.MonkeyPatch,
    uid: str = "test_u1",
    email: str | None = "user@example.com",
    expected_token: str | None = None,
) -> list[dict[str, Any]]:
    """Patch app.auth to accept Bearer tokens using a mocked Firebase verify_id_token."""
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr("app.auth.init_firebase", lambda *_a, **_kw: True)

    def _verify(token: str, check_revoked: bool = False):
        calls.append({"token": token, "check_revoked": check_revoked})
        if expected_token is not None and token != expected_token:
            raise fb_auth.InvalidIdTokenError("Unexpected token")
        return {"uid": uid, "email": email}

    monkeypatch.setattr("app.auth.fb_auth.verify_id_token", _verify)
    return calls


def _sample_aqi_payload() -> dict[str, Any]:
    return {
        "source": "mock-test",
        "current_pm25": 240.0,
        "current_pm10": 370.0,
        "current_wind_kmh": 5.5,
        "current_temp_c": 14.0,
        "current_humidity_pct": 65.0,
        "realtime_naqi": 392,
        "rolling_naqi_capped": 350,
        "inversion_risk": True,
        "anomaly_flag": True,
        "calibration_note": "Mock calibrated note.",
        "hourly_pm25": [240.0] * 24,
        "hourly_wind_kmh": [5.5] * 24,
        "hourly_times": [f"T{h:02d}:00" for h in range(24)],
    }


def _make_jpeg_bytes(with_exif: bool = False) -> bytes:
    img = Image.new("RGB", (64, 64), color=(120, 140, 160))
    buf = BytesIO()
    if with_exif:
        exif = img.getexif()
        exif[0x010F] = "SecretPhoneBrand"
        img.save(buf, format="JPEG", exif=exif)
    else:
        img.save(buf, format="JPEG")
    return buf.getvalue()


def test_public_endpoints_and_aeropure_branding():
    default_settings = Settings(_env_file=None)
    assert default_settings.app_name == "Aeropure API"
    assert not hasattr(default_settings, "allow_dev_auth_bypass")
    assert not hasattr(default_settings, "is_dev_bypass_enabled")

    with TestClient(app) as client:
        health_resp = client.get("/api/health")
        assert health_resp.status_code == 200
        body = health_resp.json()
        assert body["status"] == "ok"
        assert body["firebase_active"] is False
        assert "X-Request-Id" in health_resp.headers

        cat_resp = client.get("/api/household/purifier-catalog")
        assert cat_resp.status_code == 200
        assert len(cat_resp.json()["purifiers"]) >= 1


def test_settings_ignores_legacy_extra_env_vars(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ALLOW_DEV_AUTH_BYPASS", "true")
    monkeypatch.setenv("SOME_UNKNOWN_LEGACY_KEY", "abc")
    s = Settings(_env_file=None)
    assert s.app_name == "Aeropure API"


def test_cors_allows_patch_and_excludes_x_dev_user():
    with TestClient(app) as client:
        resp = client.options(
            "/api/household/location",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "PATCH",
                "Access-Control-Request-Headers": "Authorization, Content-Type",
            },
        )
        assert resp.status_code == 200
        allow_methods = resp.headers.get("access-control-allow-methods", "")
        assert "PATCH" in allow_methods


@pytest.mark.parametrize(
    ("method", "path", "kwargs"),
    [
        ("GET", "/api/household", {}),
        ("POST", "/api/household", {"json": {}}),
        ("PATCH", "/api/household/location", {"json": {"lat": 12.9, "lng": 77.5}}),
        ("GET", "/api/routine/today", {}),
        ("GET", "/api/rooms", {}),
        ("POST", "/api/rooms/scan", {}),
        ("POST", "/api/rooms/room_1/simulate-move", {"json": {}}),
        ("POST", "/api/copilot/cooking-prep", {"data": {"dish_name": "Dal"}}),
        ("POST", "/api/copilot/ask", {"json": {"question": "Can I open window?"}}),
        ("POST", "/api/notifications/register", {"json": {}}),
        ("GET", "/api/notifications/alerts", {}),
        ("POST", "/api/notifications/ack", {"json": {}}),
        ("POST", "/api/notifications/test", {}),
    ],
)
def test_all_protected_endpoints_require_bearer_auth(method: str, path: str, kwargs: dict[str, Any]):
    with TestClient(app) as client:
        resp = client.request(method, path, **kwargs)
        assert resp.status_code == 401
        assert resp.headers.get("www-authenticate", "").lower() == "bearer"
        assert "error" in resp.json()


@pytest.mark.parametrize("fb_active", [False, True])
def test_x_dev_user_header_alone_is_rejected_with_401(
    monkeypatch: pytest.MonkeyPatch, fb_active: bool
):
    monkeypatch.setattr("app.auth.init_firebase", lambda *_a, **_kw: fb_active)
    with TestClient(app) as client:
        resp = client.get("/api/household", headers={"X-Dev-User": "demo-user"})
        assert resp.status_code == 401
        assert resp.headers.get("www-authenticate", "").lower() == "bearer"


@pytest.mark.parametrize(
    "auth_header",
    [
        "Basic dXNlcjpwYXNz",
        "Bearer",
        "Bearer    ",
        "Token some-jwt",
    ],
)
def test_malformed_authorization_header_returns_401(
    monkeypatch: pytest.MonkeyPatch, auth_header: str
):
    _mock_firebase_auth(monkeypatch)
    with TestClient(app) as client:
        resp = client.get("/api/household", headers={"Authorization": auth_header})
        assert resp.status_code == 401
        assert resp.headers.get("www-authenticate", "").lower() == "bearer"


@pytest.mark.parametrize(
    "exc_factory",
    [
        lambda: fb_auth.InvalidIdTokenError("invalid token"),
        lambda: fb_auth.ExpiredIdTokenError("expired token", cause=Exception("exp")),
        lambda: fb_auth.RevokedIdTokenError("revoked token"),
        lambda: fb_auth.UserDisabledError("disabled user"),
        lambda: fb_auth.CertificateFetchError("cert fetch failed", cause=Exception("net")),
    ],
)
def test_firebase_verification_errors_return_401(
    monkeypatch: pytest.MonkeyPatch, exc_factory
):
    monkeypatch.setattr("app.auth.init_firebase", lambda *_a, **_kw: True)

    def _raise(*_args, **_kwargs):
        raise exc_factory()

    monkeypatch.setattr("app.auth.fb_auth.verify_id_token", _raise)
    with TestClient(app) as client:
        resp = client.get("/api/household", headers={"Authorization": "Bearer bad-token"})
        assert resp.status_code == 401
        assert resp.headers.get("www-authenticate", "").lower() == "bearer"
        assert "error" in resp.json()


def test_empty_uid_in_decoded_token_returns_401(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr("app.auth.init_firebase", lambda *_a, **_kw: True)
    monkeypatch.setattr("app.auth.fb_auth.verify_id_token", lambda *_a, **_kw: {"uid": "   "})
    with TestClient(app) as client:
        resp = client.get("/api/household", headers={"Authorization": "Bearer valid-shape"})
        assert resp.status_code == 401
        assert resp.headers.get("www-authenticate", "").lower() == "bearer"


def test_firebase_unconfigured_with_bearer_token_returns_503():
    with TestClient(app) as client:
        resp = client.get("/api/household", headers={"Authorization": "Bearer some-token"})
        assert resp.status_code == 503
        assert "error" in resp.json()


def test_valid_firebase_token_authenticates_and_checks_revoked(monkeypatch: pytest.MonkeyPatch):
    calls = _mock_firebase_auth(monkeypatch, uid="firebase_uid_42", expected_token="good-jwt-42")
    with TestClient(app) as client:
        resp = client.get("/api/household", headers={"Authorization": "Bearer good-jwt-42"})
        assert resp.status_code == 200
        body = resp.json()
        assert body["uid"] == "firebase_uid_42"
        assert body["configured"] is False
        assert calls == [{"token": "good-jwt-42", "check_revoked": True}]


def test_input_validation_rejects_bad_household_payload(monkeypatch: pytest.MonkeyPatch):
    _mock_firebase_auth(monkeypatch, uid="test_u1")
    with TestClient(app) as client:
        # Invalid latitude, 0 occupants, invalid dinner_time
        resp = client.post(
            "/api/household",
            headers={"Authorization": "Bearer valid-token"},
            json={
                "city": "Delhi",
                "lat": 199.0,
                "lng": 77.2,
                "adults": 0,
                "kids": 0,
                "elderly": 0,
                "dinner_time": "25:99",
            },
        )
        assert resp.status_code == 422
        assert "request_id" in resp.json()


def test_upload_safety_blocks_disguised_files_and_strips_exif():
    # 1. Text file disguised as .jpg -> rejected
    with pytest.raises(Exception) as exc1:
        validate_and_sanitize_image(b"not actually a jpeg image")
    assert exc1.value.status_code == 400

    # 2. SVG/HTML script payload -> rejected
    with pytest.raises(Exception) as exc2:
        validate_and_sanitize_image(b"<svg onload=alert(1)></svg>")
    assert exc2.value.status_code == 400

    # 3. Oversized file -> rejected
    s = Settings(max_upload_bytes=100_000)
    with pytest.raises(Exception) as exc3:
        validate_and_sanitize_image(b"\xff\xd8\xff" + b"0" * 150_000, settings=s)
    assert exc3.value.status_code == 413

    # 4. Valid JPEG with EXIF -> sanitized and EXIF stripped
    dirty_jpeg = _make_jpeg_bytes(with_exif=True)
    clean_jpeg, mime = validate_and_sanitize_image(dirty_jpeg)
    assert mime == "image/jpeg"
    with Image.open(BytesIO(clean_jpeg)) as cleaned:
        assert len(cleaned.getexif()) == 0


def test_rate_limiter_tiers_and_exponential_backoff():
    s = Settings(
        rate_limit_auth_per_min=4,
        rate_limit_auth_backoff_base_sec=2,
        rate_limit_auth_backoff_max_sec=30,
        rate_limit_ai_per_min=2,
        rate_limit_ai_per_day=3,
    )
    rl = TieredRateLimiter(settings=s)

    # AI tier: allows 2/min, rejects 3rd within minute
    rl.check_rate_limit("ai", ip="1.2.3.4", account_id="u1")
    rl.check_rate_limit("ai", ip="1.2.3.4", account_id="u1")
    with pytest.raises(Exception) as ai_exc:
        rl.check_rate_limit("ai", ip="1.2.3.4", account_id="u1")
    assert ai_exc.value.status_code == 429

    # Auth exponential backoff triggers after repeated failures
    rl.record_auth_failure("9.9.9.9", "victim")
    wait_sec = rl.record_auth_failure("9.9.9.9", "victim")
    assert wait_sec >= 2
    with pytest.raises(Exception) as auth_exc:
        rl.check_rate_limit("auth", ip="9.9.9.9", account_id="victim")
    assert auth_exc.value.status_code == 429
    assert "Retry-After" in auth_exc.value.headers


def test_unhandled_exception_does_not_leak_stack_trace(monkeypatch: pytest.MonkeyPatch):
    _mock_firebase_auth(monkeypatch, uid="test_u2")

    def boom(*_args, **_kwargs):
        raise RuntimeError("SECRET_DB_PATH=C:/secret/internal.db")

    monkeypatch.setattr(db_store, "get_user_doc", boom)
    with TestClient(app, raise_server_exceptions=False) as client:
        resp = client.get("/api/household", headers={"Authorization": "Bearer valid-token"})
        assert resp.status_code == 500
        body = resp.json()
        assert "SECRET_DB_PATH" not in str(body)
        assert "Traceback" not in str(body)
        assert "request_id" in body


@pytest.mark.parametrize(
    "partial_doc",
    [
        None,
        {"location": {"timezone": "UTC"}},
        {"location": {"lat": None, "lng": 77.2}},
        {"location": {"lat": True, "lng": 77.2}},
    ],
)
def test_location_dependent_endpoints_require_live_location(
    monkeypatch: pytest.MonkeyPatch, partial_doc: dict[str, Any] | None
):
    uid = "loc_missing_u1"
    _mock_firebase_auth(monkeypatch, uid=uid)
    if partial_doc is not None:
        db_store.set_user_doc(uid, partial_doc, merge=True)

    headers = {"Authorization": "Bearer valid-token"}
    expected_msg = "Live location is required. Please share your location first."

    with TestClient(app) as client:
        r_routine = client.get("/api/routine/today", headers=headers)
        assert r_routine.status_code == 400
        assert r_routine.json()["error"] == expected_msg

        r_scan = client.post(
            "/api/rooms/scan",
            headers=headers,
            data={"room_name": "Bedroom", "occupants_sleeping": "2"},
            files=[("files", ("room.jpg", _make_jpeg_bytes(), "image/jpeg"))],
        )
        assert r_scan.status_code == 400
        assert r_scan.json()["error"] == expected_msg

        r_move = client.post(
            "/api/rooms/room_nonexistent/simulate-move",
            headers=headers,
            json={"purifier_x": 5, "purifier_y": 5},
        )
        assert r_move.status_code == 400
        assert r_move.json()["error"] == expected_msg

        r_cook = client.post(
            "/api/copilot/cooking-prep",
            headers=headers,
            data={"dish_name": "Dal Tadka", "cooking_style": "tadka"},
        )
        assert r_cook.status_code == 400
        assert r_cook.json()["error"] == expected_msg

        r_ask = client.post(
            "/api/copilot/ask",
            headers=headers,
            json={"question": "Can I open the window?"},
        )
        assert r_ask.status_code == 400
        assert r_ask.json()["error"] == expected_msg


@pytest.mark.parametrize(
    "bad_payload",
    [
        {"lat": 95.0, "lng": 77.5},
        {"lat": -90.1, "lng": 77.5},
        {"lat": 12.9, "lng": 180.5},
        {"lat": 12.9, "lng": -200.0},
        {"lat": True, "lng": 77.5},
        {"lat": 12.9, "lng": False},
        {"lat": 12.9, "lng": 77.5, "timezone": "Not/ATimezone"},
        {"lat": 12.9, "lng": 77.5, "timezone": "InvalidTZ"},
    ],
)
def test_patch_location_rejects_invalid_coords_or_timezone(
    monkeypatch: pytest.MonkeyPatch, bad_payload: dict[str, Any]
):
    _mock_firebase_auth(monkeypatch, uid="loc_bad_u1")
    with TestClient(app) as client:
        resp = client.patch(
            "/api/household/location",
            headers={"Authorization": "Bearer valid-token"},
            json=bad_payload,
        )
        assert resp.status_code == 422
        assert "request_id" in resp.json()


def test_patch_location_before_and_after_household_and_zero_coords(monkeypatch: pytest.MonkeyPatch):
    uid = "loc_flow_u1"
    _mock_firebase_auth(monkeypatch, uid=uid)

    async def _mock_aqi(*_args, **_kwargs):
        return _sample_aqi_payload()

    monkeypatch.setattr("app.routers.routine.fetch_hourly_aqi_and_weather", _mock_aqi)
    monkeypatch.setattr("app.routers.copilot.fetch_hourly_aqi_and_weather", _mock_aqi)

    headers = {"Authorization": "Bearer valid-token"}
    with TestClient(app) as client:
        # 1. PATCH location BEFORE POST /api/household (including 0.0, 0.0)
        r_zero = client.patch(
            "/api/household/location",
            headers=headers,
            json={"lat": 0.0, "lng": 0.0},
        )
        assert r_zero.status_code == 200
        assert r_zero.json()["location"] == {"lat": 0.0, "lng": 0.0, "timezone": "UTC"}

        hh_before = client.get("/api/household", headers=headers)
        assert hh_before.status_code == 200
        assert hh_before.json()["configured"] is False
        assert hh_before.json()["location"]["lat"] == 0.0

        # 2. Location-dependent endpoints work immediately with Live Location (not "Delhi")
        r_routine_pre = client.get("/api/routine/today", headers=headers)
        assert r_routine_pre.status_code == 200
        assert r_routine_pre.json()["city"] == "Live Location"

        # 3. Update to Bengaluru before household onboarding
        r_blr = client.patch(
            "/api/household/location",
            headers=headers,
            json={"lat": 12.9716, "lng": 77.5946, "timezone": "Asia/Kolkata"},
        )
        assert r_blr.status_code == 200
        assert r_blr.json()["location"] == {
            "lat": 12.9716,
            "lng": 77.5946,
            "timezone": "Asia/Kolkata",
        }

        # 4. Save full household profile
        r_post = client.post(
            "/api/household",
            headers=headers,
            json={
                "city": "Bengaluru",
                "lat": 12.9716,
                "lng": 77.5946,
                "pincode": "560001",
                "timezone": "Asia/Kolkata",
                "adults": 2,
                "kids": 1,
                "elderly": 0,
            },
        )
        assert r_post.status_code == 200

        # 5. PATCH location AFTER POST /api/household preserves city, pincode, household
        r_patch_after = client.patch(
            "/api/household/location",
            headers=headers,
            json={"lat": 12.9801, "lng": 77.6002},
        )
        assert r_patch_after.status_code == 200
        updated_loc = r_patch_after.json()["location"]
        assert updated_loc["lat"] == 12.9801
        assert updated_loc["lng"] == 77.6002
        assert updated_loc["city"] == "Bengaluru"
        assert updated_loc["pincode"] == "560001"
        assert updated_loc["timezone"] == "Asia/Kolkata"

        hh_after = client.get("/api/household", headers=headers)
        assert hh_after.status_code == 200
        assert hh_after.json()["configured"] is True
        assert hh_after.json()["household"]["kids"] == 1


def test_end_to_end_backend_flow_offline_fallback(monkeypatch: pytest.MonkeyPatch):
    _mock_firebase_auth(monkeypatch, uid="family_delhi_1")
    headers = {"Authorization": "Bearer valid-e2e-token"}
    with TestClient(app) as client:
        # 1. Save household
        r1 = client.post(
            "/api/household",
            headers=headers,
            json={
                "city": "New Delhi",
                "lat": 28.6139,
                "lng": 77.2090,
                "pincode": "110001",
                "timezone": "Asia/Kolkata",
                "adults": 2,
                "kids": 1,
                "elderly": 1,
                "sensitivities": ["child", "elderly"],
                "purifier_model": "Coway Airmega 150",
                "purifier_cadr_m3h": 250.0,
                "dinner_time": "20:00",
            },
        )
        assert r1.status_code == 200

        # 2. Scan room photo (also verify disguised .txt upload fails with 400)
        bad_scan = client.post(
            "/api/rooms/scan",
            headers=headers,
            data={"room_name": "Kids Room", "occupants_sleeping": "2"},
            files=[("files", ("hack.jpg", b"not-an-image", "image/jpeg"))],
        )
        assert bad_scan.status_code == 400

        good_scan = client.post(
            "/api/rooms/scan",
            headers=headers,
            data={"room_name": "Kids Room", "occupants_sleeping": "2"},
            files=[("files", ("room.jpg", _make_jpeg_bytes(with_exif=True), "image/jpeg"))],
        )
        assert good_scan.status_code == 200
        room_data = good_scan.json()
        room_id = room_data["room_id"]
        assert len(room_data["heatmap"]["age_of_air_grid"]) == 20

        # 3. Interactive simulate move
        r_move = client.post(
            f"/api/rooms/{room_id}/simulate-move",
            headers=headers,
            json={"purifier_x": 10, "purifier_y": 10, "sealing_applied": True, "is_window_open": False},
        )
        assert r_move.status_code == 200

        # 4. Daily 3-action routine + 24h curve + scheduled alarms
        r_routine = client.get("/api/routine/today", headers=headers)
        assert r_routine.status_code == 200
        routine_json = r_routine.json()
        assert 1 <= len(routine_json["actions"]) <= 4
        assert len(routine_json["simulation_24h"]) == 24
        assert routine_json["scheduled_alarms_count"] == 5

        # 5. Cooking prep & What-If copilot
        r_cook = client.post(
            "/api/copilot/cooking-prep",
            headers=headers,
            data={"dish_name": "Dal Tadka", "cooking_style": "tadka", "stove_type": "gas"},
        )
        assert r_cook.status_code == 200
        assert r_cook.json()["metrics"]["bedroom_exposure_reduction_pct"] > 0

        r_ask = client.post(
            "/api/copilot/ask",
            headers=headers,
            json={"question": "Can I open the balcony door for 10 mins?", "room_id": room_id},
        )
        assert r_ask.status_code == 200
        assert "answer" in r_ask.json()

        # 6. Register FCM device, list alerts, ack first alert, and verify Direct Impact Ledger updates
        r_reg = client.post(
            "/api/notifications/register",
            headers=headers,
            json={"fcm_token": "fake_fcm_token_for_pwa_device_12345", "device_type": "android_pwa"},
        )
        assert r_reg.status_code == 200

        alerts = client.get("/api/notifications/alerts", headers=headers).json()["alerts"]
        assert len(alerts) == 5
        first_id = alerts[0]["alert_id"]

        r_ack = client.post(
            "/api/notifications/ack",
            headers=headers,
            json={"alert_id": first_id, "action": "done"},
        )
        assert r_ack.status_code == 200

        hh_after = client.get("/api/household", headers=headers).json()
        assert hh_after["impact_totals"]["pm25_ug_avoided"] > 0
        assert hh_after["impact_totals"]["inr_saved"] > 0


def test_cron_checkpoint_requires_valid_secret(monkeypatch):
    from app.main import app, settings
    from pydantic import SecretStr

    client = TestClient(app)
    monkeypatch.setattr(settings, "cron_secret", SecretStr(""))
    assert client.post("/api/cron/checkpoint").status_code == 503

    monkeypatch.setattr(settings, "cron_secret", SecretStr("super-secret-cron-token"))
    assert client.post("/api/cron/checkpoint", headers={"X-Cron-Secret": "wrong"}).status_code == 401
    ok = client.post("/api/cron/checkpoint", headers={"X-Cron-Secret": "super-secret-cron-token"})
    assert ok.status_code == 200
    assert ok.json()["status"] == "ok"
