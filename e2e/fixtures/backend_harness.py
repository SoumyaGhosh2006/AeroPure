"""Ephemeral Mode 3 FastAPI launcher for E2E opaque-box HTTP tests.

Never modifies backend/ files or backend/.env. Patches Firebase Admin verification and
local JSON store path into a temporary directory before running uvicorn on an ephemeral port.
"""

import argparse
import base64
import json
from pathlib import Path
import sys
import time


def _decode_jwt_payload(token: str) -> dict:
    parts = token.split(".")
    if len(parts) != 3:
        raise ValueError("Not a 3-part JWT")
    b64 = parts[1]
    b64 += "=" * (-len(b64) % 4)
    return json.loads(base64.urlsafe_b64decode(b64.encode("ascii")).decode("utf-8"))


def main() -> None:
    parser = argparse.ArgumentParser(description="Aeropure E2E Mode 3 Backend Harness")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--store", required=True)
    parser.add_argument("--backend-dir", required=True)
    args = parser.parse_args()

    backend_dir = str(Path(args.backend_dir).resolve())
    if backend_dir not in sys.path:
        sys.path.insert(0, backend_dir)

    from firebase_admin import auth as fb_auth
    import app.auth as app_auth
    import app.db as app_db

    def mock_verify_id_token(token: str, check_revoked: bool = True) -> dict:
        if token == "valid-token":
            return {"uid": "e2e-user-1", "email": "tester@aeropure.example"}
        if token == "valid-token-2":
            return {"uid": "e2e-user-2", "email": "tester2@aeropure.example"}
        if token == "expired-token":
            raise fb_auth.ExpiredIdTokenError("Token expired", cause=ValueError("expired"))
        if token == "revoked-token":
            raise fb_auth.RevokedIdTokenError("Token revoked")
        if token.endswith(".e2e-mock-sig"):
            try:
                payload = _decode_jwt_payload(token)
            except Exception as exc:
                raise fb_auth.InvalidIdTokenError("Malformed mock JWT", cause=exc) from exc
            exp = payload.get("exp")
            if isinstance(exp, (int, float)) and exp < time.time():
                raise fb_auth.ExpiredIdTokenError("Token expired", cause=ValueError("expired"))
            uid = str(payload.get("user_id") or payload.get("sub") or "").strip()
            if not uid:
                raise fb_auth.InvalidIdTokenError("Missing uid in mock JWT")
            return {"uid": uid, "email": payload.get("email")}
        raise fb_auth.InvalidIdTokenError("Invalid Firebase ID token")

    fb_auth.verify_id_token = mock_verify_id_token
    app_auth.init_firebase = lambda _s=None: True
    app_db.init_firebase = lambda _s=None: False
    app_db.db_store._local_path = Path(args.store)

    import app.main as app_main
    import uvicorn

    app_main.init_firebase = lambda _s=None: True

    uvicorn.run(app_main.app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
