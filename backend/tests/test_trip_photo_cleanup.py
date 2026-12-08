"""M14: deleting a trip removes its user-photos objects (best-effort, bounded, batched)."""

from __future__ import annotations

from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_id
from backend.app.main import app
from backend.app.services import storage_cleanup
from backend.app.services.storage_cleanup import (
    MAX_STORAGE_LIST_CALLS,
    REMOVE_CHUNK_SIZE,
    cleanup_location_photo_objects,
    cleanup_trip_photo_objects,
)

TRIP = str(uuid4())


class _CapLogger:
    """Stand-in for a structlog logger: records (event, kwargs) per call."""

    def __init__(self):
        self.events: list[dict] = []

    def _rec(self, event, **kw):
        self.events.append({"event": event, **kw})

    info = warning = error = exception = _rec


@pytest.fixture
def logs(monkeypatch):
    cap = _CapLogger()
    monkeypatch.setattr(storage_cleanup, "logger", cap)
    return cap.events


def _folder(name: str) -> dict:
    return {"name": name, "id": None, "metadata": None}


def _file(name: str) -> dict:
    return {"name": name, "id": str(uuid4()), "metadata": {"size": 10}}


class _Storage:
    """In-memory bucket: `tree` maps a listed prefix to its entries."""

    def __init__(self, tree: dict[str, list[dict]], fail_remove: bool = False):
        self.tree = tree
        self.fail_remove = fail_remove
        self.listed: list[str] = []
        self.removed: list[list[str]] = []
        bucket = MagicMock()
        bucket.list.side_effect = self._list
        bucket.remove.side_effect = self._remove
        self.sb = MagicMock()
        self.sb.storage.from_.return_value = bucket
        self.bucket = bucket

    def _list(self, path=None, options=None):
        self.listed.append(path)
        entries = self.tree.get(path, [])
        opts = options or {}
        off, lim = opts.get("offset", 0), opts.get("limit", 100)
        return entries[off : off + lim]

    def _remove(self, paths):
        if self.fail_remove:
            raise RuntimeError("storage exploded")
        self.removed.append(list(paths))
        return []


def _all_removed(st: _Storage) -> set[str]:
    return {p for chunk in st.removed for p in chunk}


def test_removes_location_folders_and_legacy_files():
    loc_a, loc_b = str(uuid4()), str(uuid4())
    st = _Storage(
        {
            TRIP: [_folder(loc_a), _folder(loc_b), _file(f"{uuid4()}.jpg")],
            f"{TRIP}/{loc_a}": [_file("u1"), _file("u2")],
            f"{TRIP}/{loc_b}": [_file("u3")],
        }
    )
    cleanup_trip_photo_objects(st.sb, TRIP)
    removed = _all_removed(st)
    assert {f"{TRIP}/{loc_a}/u1", f"{TRIP}/{loc_a}/u2", f"{TRIP}/{loc_b}/u3"} <= removed
    assert any(p.endswith(".jpg") and p.count("/") == 1 for p in removed)
    assert all(p.startswith(f"{TRIP}/") for p in removed)
    st.sb.storage.from_.assert_called_with("user-photos")


def test_nothing_to_remove_makes_no_remove_call():
    st = _Storage({TRIP: []})
    cleanup_trip_photo_objects(st.sb, TRIP)
    assert st.bucket.remove.call_count == 0


def test_remove_is_chunked_one_call_per_chunk():
    n = REMOVE_CHUNK_SIZE * 2 + 5
    loc = str(uuid4())
    st = _Storage({TRIP: [_folder(loc)], f"{TRIP}/{loc}": [_file(f"o{i}") for i in range(n)]})
    cleanup_trip_photo_objects(st.sb, TRIP)
    assert len(_all_removed(st)) == n
    assert len(st.removed) == 3
    assert all(len(c) <= REMOVE_CHUNK_SIZE for c in st.removed)


def test_list_calls_are_capped(logs):
    folders = [_folder(str(uuid4())) for _ in range(MAX_STORAGE_LIST_CALLS * 3)]
    st = _Storage({TRIP: folders})
    cleanup_trip_photo_objects(st.sb, TRIP)
    assert st.bucket.list.call_count <= MAX_STORAGE_LIST_CALLS
    assert any(e["event"] == "trip_photo_cleanup_truncated" for e in logs)


def test_pagination_of_large_trip_prefix_is_followed():
    folders = [_folder(str(uuid4())) for _ in range(storage_cleanup.LIST_PAGE_SIZE + 3)]
    st = _Storage({TRIP: folders})
    cleanup_trip_photo_objects(st.sb, TRIP)
    assert TRIP in st.listed
    # second page was requested: the trip prefix is listed more than once
    assert st.listed.count(TRIP) == 2


def test_storage_failure_never_raises_and_logs_no_text(logs):
    st = _Storage({TRIP: [_file("x.png")]}, fail_remove=True)
    cleanup_trip_photo_objects(st.sb, TRIP)  # must not raise
    blob = str(logs)
    assert "storage exploded" not in blob
    assert any(e["event"] == "trip_photo_cleanup_failed" for e in logs)
    assert not any(e.get("exc_info") for e in logs)


def test_list_failure_never_raises():
    sb = MagicMock()
    sb.storage.from_.return_value.list.side_effect = RuntimeError("boom")
    cleanup_trip_photo_objects(sb, TRIP)


def test_location_helper_still_removes_folder_and_legacy_paths():
    loc = str(uuid4())
    st = _Storage({f"{TRIP}/{loc}": [_file("u1")]})
    cleanup_location_photo_objects(st.sb, TRIP, loc)
    removed = _all_removed(st)
    assert f"{TRIP}/{loc}/u1" in removed
    assert f"{TRIP}/{loc}.jpg" in removed


# --------------------------------------------------------------------------- #
# Endpoint wiring
# --------------------------------------------------------------------------- #


class _DbSb:
    """DB side: verify_member_access -> owner. Storage side: records calls."""

    def __init__(self, delete_error: Exception | None = None):
        self.delete_error = delete_error
        self.storage = MagicMock()
        self.storage.from_.return_value.list.return_value = []

    def rpc(self, name, params=None):
        return MagicMock(execute=lambda: MagicMock(data="owner"))

    def table(self, _name):
        sb = self

        class _Q:
            def __getattr__(self, _n):
                return lambda *a, **k: self

            def execute(self):
                if sb.delete_error:
                    raise sb.delete_error
                return MagicMock(data=[])

        return _Q()


def _delete(sb):
    user = uuid4()

    async def override_user():
        return user

    app.dependency_overrides[get_current_user_id] = override_user
    app.dependency_overrides[get_supabase_client] = lambda: sb
    try:
        return TestClient(app, raise_server_exceptions=False).delete(f"/api/v1/trips/{TRIP}")
    finally:
        app.dependency_overrides.clear()


def test_delete_trip_triggers_storage_cleanup_after_db_delete():
    sb = _DbSb()
    r = _delete(sb)
    assert r.status_code == 204
    sb.storage.from_.assert_called_with("user-photos")
    sb.storage.from_.return_value.list.assert_any_call(TRIP, {"limit": 1000, "offset": 0})


def test_delete_trip_skips_cleanup_when_db_delete_fails():
    sb = _DbSb(delete_error=RuntimeError("db down"))
    r = _delete(sb)
    assert r.status_code == 500
    assert sb.storage.mock_calls == []


def test_delete_trip_succeeds_even_if_storage_is_broken():
    sb = _DbSb()
    sb.storage.from_.side_effect = RuntimeError("storage down")
    assert _delete(sb).status_code == 204
