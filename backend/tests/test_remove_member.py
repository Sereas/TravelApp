"""DELETE /trips/{trip}/members/{member}: one RPC round-trip; the RPC is the access check."""

import pytest
from fastapi.testclient import TestClient

from backend.app.db.supabase import get_supabase_client
from backend.app.main import app

from .conftest import TEST_USER_ID

TRIP_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
MEMBER_ID = "d1b2c3d4-e5f6-7890-abcd-ef1234567890"
URL = f"/api/v1/trips/{TRIP_ID}/members/{MEMBER_ID}"


class _Exec:
    def __init__(self, owner, name, params):
        self._owner, self._name, self._params = owner, name, params

    def execute(self):
        self._owner.executes.append((self._name, self._params))
        outcome = self._owner.outcomes.get(self._name)
        if isinstance(outcome, Exception):
            raise outcome
        return type("R", (), {"data": outcome})()


class MockSb:
    """Records every rpc().execute(); any table access is a test failure."""

    def __init__(self, outcomes):
        self.outcomes = outcomes
        self.executes: list[tuple[str, dict]] = []

    def rpc(self, name, params=None):
        return _Exec(self, name, params)

    def table(self, name):
        raise AssertionError(f"unexpected table access: {name}")


@pytest.fixture
def auth(valid_jwt):
    return {"Authorization": f"Bearer {valid_jwt}"}


@pytest.fixture
def use_sb():
    def _use(outcomes):
        sb = MockSb(outcomes)
        app.dependency_overrides[get_supabase_client] = lambda: sb
        return sb

    yield _use
    app.dependency_overrides.clear()


def _rpc_err(code: str, db_text: str = "") -> Exception:
    return Exception(f"{{'message': '{code}', 'details': '{db_text}'}}")


def test_owner_removes_editor_single_round_trip(client: TestClient, auth, use_sb):
    sb = use_sb({"remove_trip_member": {"removed": True, "invites_revoked": 1}})
    r = client.delete(URL, headers=auth)
    assert r.status_code == 204
    assert r.content == b""
    assert sb.executes == [
        (
            "remove_trip_member",
            {"p_trip_id": TRIP_ID, "p_user_id": TEST_USER_ID, "p_member_id": MEMBER_ID},
        )
    ]


def test_editor_removes_self_returns_204_and_zero_revoked(client, auth, use_sb):
    sb = use_sb({"remove_trip_member": {"removed": True, "invites_revoked": 0}})
    r = client.delete(URL, headers=auth)
    assert r.status_code == 204
    assert len(sb.executes) == 1


def test_editor_removing_another_editor_is_403(client, auth, use_sb):
    use_sb({"remove_trip_member": _rpc_err("FORBIDDEN")})
    r = client.delete(URL, headers=auth)
    assert r.status_code == 403
    assert r.json()["detail"] == "Only the owner can remove other members"


def test_removing_owner_is_400(client, auth, use_sb):
    use_sb({"remove_trip_member": _rpc_err("OWNER_CANNOT_BE_REMOVED")})
    r = client.delete(URL, headers=auth)
    assert r.status_code == 400
    assert r.json()["detail"] == "Cannot remove the trip owner"


def test_unknown_or_foreign_member_is_404(client, auth, use_sb):
    use_sb({"remove_trip_member": _rpc_err("MEMBER_NOT_FOUND")})
    r = client.delete(URL, headers=auth)
    assert r.status_code == 404
    assert r.json()["detail"] == "Member not found"


def test_non_member_is_404_generic(client, auth, use_sb):
    use_sb({"remove_trip_member": _rpc_err("ACCESS_DENIED")})
    r = client.delete(URL, headers=auth)
    assert r.status_code == 404
    assert r.json()["detail"] == "Resource not found or not owned"


def test_unknown_db_error_is_500_without_leaking_text(client, auth, use_sb):
    use_sb({"remove_trip_member": _rpc_err("boom", "secret@example.com row key")})
    safe_client = TestClient(app, raise_server_exceptions=False)
    r = safe_client.delete(URL, headers=auth)
    assert r.status_code == 500
    assert "secret@example.com" not in r.text
