"""Persistence layer: Cloud Firestore when Firebase is configured, with local JSON fallback for dev.

Keeps user-scoped records strictly partitioned by verified uid (`users/{uid}/...`).
"""

import json
import logging
from pathlib import Path
import threading
from typing import Any

from firebase_admin import firestore

from app.auth import init_firebase

logger = logging.getLogger(__name__)

_LOCAL_STORE_PATH = Path(__file__).resolve().parent.parent / ".local_data" / "store.json"


class DatabaseStore:
    """Unified CRUD wrapper over Cloud Firestore and local thread-safe JSON storage."""

    def __init__(self, local_path: Path | None = None) -> None:
        self._lock = threading.Lock()
        self._local_path = local_path or _LOCAL_STORE_PATH

    def _get_firestore(self):
        if init_firebase():
            return firestore.client()
        return None

    def _read_local(self) -> dict[str, Any]:
        if not self._local_path.exists():
            return {"users": {}}
        try:
            return json.loads(self._local_path.read_text(encoding="utf-8"))
        except Exception:
            logger.exception("Local store read failed; returning empty store.")
            return {"users": {}}

    def _write_local(self, data: dict[str, Any]) -> None:
        self._local_path.parent.mkdir(parents=True, exist_ok=True)
        self._local_path.write_text(json.dumps(data, indent=2), encoding="utf-8")

    def get_user_doc(self, uid: str) -> dict[str, Any]:
        db = self._get_firestore()
        if db is not None:
            snap = db.collection("users").document(uid).get()
            return snap.to_dict() or {}
        with self._lock:
            return self._read_local().get("users", {}).get(uid, {})

    def set_user_doc(self, uid: str, payload: dict[str, Any], merge: bool = True) -> None:
        db = self._get_firestore()
        if db is not None:
            db.collection("users").document(uid).set(payload, merge=merge)
            return
        with self._lock:
            store = self._read_local()
            users = store.setdefault("users", {})
            existing = users.get(uid, {}) if merge else {}
            existing.update(payload)
            users[uid] = existing
            self._write_local(store)

    def put_subdoc(self, uid: str, subcollection: str, doc_id: str, payload: dict[str, Any]) -> None:
        db = self._get_firestore()
        if db is not None:
            db.collection("users").document(uid).collection(subcollection).document(doc_id).set(payload)
            return
        with self._lock:
            store = self._read_local()
            user = store.setdefault("users", {}).setdefault(uid, {})
            col = user.setdefault(f"_{subcollection}", {})
            col[doc_id] = payload
            self._write_local(store)

    def get_subdoc(self, uid: str, subcollection: str, doc_id: str) -> dict[str, Any] | None:
        db = self._get_firestore()
        if db is not None:
            snap = db.collection("users").document(uid).collection(subcollection).document(doc_id).get()
            return snap.to_dict() if snap.exists else None
        with self._lock:
            user = self._read_local().get("users", {}).get(uid, {})
            return user.get(f"_{subcollection}", {}).get(doc_id)

    def list_subdocs(self, uid: str, subcollection: str) -> dict[str, dict[str, Any]]:
        db = self._get_firestore()
        if db is not None:
            docs = db.collection("users").document(uid).collection(subcollection).stream()
            return {d.id: (d.to_dict() or {}) for d in docs}
        with self._lock:
            user = self._read_local().get("users", {}).get(uid, {})
            return dict(user.get(f"_{subcollection}", {}))

    def delete_subdoc(self, uid: str, subcollection: str, doc_id: str) -> bool:
        db = self._get_firestore()
        if db is not None:
            db.collection("users").document(uid).collection(subcollection).document(doc_id).delete()
            return True
        with self._lock:
            store = self._read_local()
            col = store.get("users", {}).get(uid, {}).get(f"_{subcollection}", {})
            if doc_id in col:
                del col[doc_id]
                self._write_local(store)
                return True
            return False

    def list_all_user_ids(self) -> list[str]:
        db = self._get_firestore()
        if db is not None:
            return [d.id for d in db.collection("users").stream()]
        with self._lock:
            return list(self._read_local().get("users", {}).keys())

    def get_global_doc(self, collection: str, doc_id: str) -> dict[str, Any] | None:
        db = self._get_firestore()
        if db is not None:
            snap = db.collection(collection).document(doc_id).get()
            return snap.to_dict() if snap.exists else None
        with self._lock:
            return self._read_local().get(f"_{collection}", {}).get(doc_id)

    def set_global_doc(self, collection: str, doc_id: str, payload: dict[str, Any]) -> None:
        db = self._get_firestore()
        if db is not None:
            db.collection(collection).document(doc_id).set(payload)
            return
        with self._lock:
            store = self._read_local()
            col = store.setdefault(f"_{collection}", {})
            col[doc_id] = payload
            self._write_local(store)


db_store = DatabaseStore()
