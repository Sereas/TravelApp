"""L3: an expired-but-active share is treated as absent by the owner endpoints."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_id
from backend.app.main import app

TRIP = str(uuid4())


def _share(token: str, expires_at: str | None, created="2026-01-01T00:00:00+00:00") -> dict:
    return {"share_token": token, "created_at": created, "expires_at": expires_at}


def _iso(delta_days: float) -> str:
    return (datetime.now(UTC) + timedelta(days=delta_days)).isoformat()


class _FakeSb:
    """Records every table operation on trip_shares; verify_member_access says owner."""

    def __init__(self, shares: list[dict]):
        self.shares = shares
        self.ops: list[tuple[str, object]] = []  # (op, payload) in call order
        self.round_trips = 0

    def rpc(self, name, params=None):
        self.round_trips += 1
        return MagicMock(execute=lambda: MagicMock(data="owner"))

    def table(self, name):
        assert name == "trip_shares"
        sb = self

        class _Q:
            mode = None
            payload = None

            def select(self, *_a, **_k):
                self.mode = "select"
                return self

            def insert(self, row):
                self.mode, self.payload = "insert", row
                return self

            def update(self, row):
                self.mode, self.payload = "update", row
                return self

            def __getattr__(self, _n):  # eq / order / limit / ...
                return lambda *a, **k: self

            def execute(self):
                sb.round_trips += 1
                sb.ops.append((self.mode, self.payload))
                if self.mode == "select":
                    return MagicMock(data=list(sb.shares))
                if self.mode == "insert":
                    return MagicMock(
                        data=[
                            {
                                "share_token": "freshtoken",
                                "created_at": datetime.now(UTC).isoformat(),
                                **self.payload,
                            }
                        ]
                    )
                return MagicMock(data=[])

        return _Q()


@pytest.fixture
def call():
    user = uuid4()

    async def override_user():
        return user

    def _call(sb, method):
        app.dependency_overrides[get_current_user_id] = override_user
        app.dependency_overrides[get_supabase_client] = lambda: sb
        try:
            return getattr(TestClient(app, raise_server_exceptions=False), method)(
                f"/api/v1/trips/{TRIP}/share"
            )
        finally:
            app.dependency_overrides.clear()

    return _call


def test_get_share_expired_is_404(call):
    sb = _FakeSb([_share("oldtoken", _iso(-1))])
    r = call(sb, "get")
    assert r.status_code == 404
    assert "oldtoken" not in r.text


def test_get_share_unexpired_is_returned(call):
    sb = _FakeSb([_share("good", _iso(10))])
    r = call(sb, "get")
    assert r.status_code == 200
    assert r.json()["share_token"] == "good"


def test_get_share_without_expiry_is_returned(call):
    sb = _FakeSb([_share("forever", None)])
    r = call(sb, "get")
    assert r.status_code == 200 and r.json()["share_token"] == "forever"


def test_get_share_skips_expired_row_when_valid_one_exists(call):
    sb = _FakeSb([_share("old", _iso(-5)), _share("new", _iso(30))])
    r = call(sb, "get")
    assert r.status_code == 200 and r.json()["share_token"] == "new"


def test_get_share_unparseable_expiry_fails_closed(call):
    sb = _FakeSb([_share("weird", "not-a-date")])
    assert call(sb, "get").status_code == 404


def test_post_share_returns_existing_unexpired_without_writes(call):
    sb = _FakeSb([_share("good", _iso(10))])
    r = call(sb, "post")
    assert r.status_code == 200 and r.json()["share_token"] == "good"
    assert [op for op, _ in sb.ops] == ["select"]


def test_post_share_replaces_expired_share(call):
    sb = _FakeSb([_share("old", _iso(-1))])
    r = call(sb, "post")
    assert r.status_code == 200
    assert r.json()["share_token"] == "freshtoken"
    ops = [op for op, _ in sb.ops]
    assert ops == ["select", "update", "insert"]
    assert dict(sb.ops)["update"] == {"is_active": False}
    insert = dict(sb.ops)["insert"]
    assert insert["trip_id"] == TRIP and insert["expires_at"]


def test_post_share_with_no_share_inserts_without_update(call):
    sb = _FakeSb([])
    r = call(sb, "post")
    assert r.status_code == 200
    assert [op for op, _ in sb.ops] == ["select", "insert"]


def test_round_trip_budget(call):
    # chain RPC + select (+ update) + insert; no loops
    sb = _FakeSb([_share("old", _iso(-1))])
    call(sb, "post")
    assert sb.round_trips == 4  # expired-regeneration path only
    sb = _FakeSb([_share("good", _iso(1))])
    call(sb, "post")
    assert sb.round_trips == 2
    sb = _FakeSb([])
    call(sb, "post")
    assert sb.round_trips == 3
