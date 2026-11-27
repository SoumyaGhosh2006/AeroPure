"""Integration & security tests: auth, input validation, upload safety, rate limits, error leakage."""

from io import BytesIO
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image
import pytest

from app.config import Settings
from app.db import db_store
from app.main import app
from app.security import TieredRateLimiter, validate_and_sanitize_image


@pytest.fixture(autouse=True)
def isolated_local_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Isolate unit tests from live Firestore/external Firebase calls even when .env is populated."""
    monkeypatch.setattr(db_store, "_local_path", tmp_path / "test_store.json")
    monkeypatch.setattr("app.auth.init_firebase", lambda *_a, **_kw: False)
    monkeypatch.setattr("app.db.init_firebase", lambda *_a, **_kw: False)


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


def test_health_endpoint():
    with TestClient(app) as client:
        resp = client.get("/api/health")
        assert resp.status_code == 200
        body = resp.json()
        assert body["status"] == "ok"
        assert "X-Request-Id" in resp.headers


def test_input_validation_rejects_bad_household_payload():
    with TestClient(app) as client:
        # Invalid latitude, 0 occupants, invalid dinner_time
        resp = client.post(
            "/api/household",
            headers={"X-Dev-User": "test_u1"},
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
    def boom(*_args, **_kwargs):
        raise RuntimeError("SECRET_DB_PATH=C:/secret/internal.db")

    monkeypatch.setattr(db_store, "get_user_doc", boom)
    with TestClient(app, raise_server_exceptions=False) as client:
        resp = client.get("/api/household", headers={"X-Dev-User": "test_u2"})
        assert resp.status_code == 500
        body = resp.json()
        assert "SECRET_DB_PATH" not in str(body)
        assert "Traceback" not in str(body)
        assert "request_id" in body


def test_end_to_end_backend_flow_offline_fallback():
    headers = {"X-Dev-User": "family_delhi_1"}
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
        assert len(routine_json["actions"]) == 3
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
