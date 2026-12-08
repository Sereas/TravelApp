"""Booking endpoints: the RPC is the access check (one round-trip for PUT/DELETE)."""

import pytest
from fastapi.testclient import TestClient

from backend.app.db.supabase import get_supabase_client
from backend.app.main import app

from .conftest import TEST_USER_ID

TRIP_ID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890"
LOC_ID = "b1b2c3d4-e5f6-7890-abcd-ef1234567890"
URL = f"/api/v1/trips/{TRIP_ID}/locations/{LOC_ID}/booking"

BOOKING_ROW = {
    "id": "c1b2c3d4-e5f6-7890-abcd-ef1234567890",
    "location_id": LOC_ID,
    "trip_id": TRIP_ID,
    "status": "pending",
    "booking_time": None,
    "party_size": 2,
    "party_members": None,
    "booked_by_member_id": None,
    "booked_by_name": None,
    "confirmation_code": None,
    "booking_url": None,
    "notes": None,
    "price_amount": None,
    "price_currency": None,
    "booking_date_start": None,
    "booking_date_end": None,
    "created_at": "2026-01-01T00:00:00+00:00",
    "updated_at": "2026-01-01T00:00:00+00:00",
}


class _Exec:
    def __init__(self, owner, name, params):
        self._owner = owner
        self._name = name
        self._params = params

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


def test_put_passes_jwt_user_and_uses_single_round_trip(client: TestClient, auth, use_sb):
    sb = use_sb({"upsert_location_booking": BOOKING_ROW})
    r = client.put(URL, json={"status": "pending", "party_size": 2}, headers=auth)
    assert r.status_code == 200
    assert r.json()["id"] == BOOKING_ROW["id"]
    assert len(sb.executes) == 1
    name, params = sb.executes[0]
    assert name == "upsert_location_booking"
    assert params["p_user_id"] == TEST_USER_ID
    assert params["p_trip_id"] == TRIP_ID
    assert params["p_location_id"] == LOC_ID


@pytest.mark.parametrize("msg", ["ACCESS_DENIED", "LOCATION_NOT_IN_TRIP"])
def test_put_access_or_location_error_is_404_generic(client, auth, use_sb, msg):
    use_sb({"upsert_location_booking": Exception(f"{{'message': '{msg}'}}")})
    r = client.put(URL, json={"status": "pending"}, headers=auth)
    assert r.status_code == 404
    assert r.json()["detail"] == "Resource not found or not owned"


def test_put_invalid_member_is_422(client, auth, use_sb):
    use_sb({"upsert_location_booking": Exception("INVALID_MEMBER")})
    r = client.put(
        URL,
        json={"booked_by_member_id": "d1b2c3d4-e5f6-7890-abcd-ef1234567890"},
        headers=auth,
    )
    assert r.status_code == 422


def test_put_unknown_error_is_not_swallowed(client, auth, use_sb):
    use_sb({"upsert_location_booking": Exception("boom")})
    c = TestClient(app, raise_server_exceptions=False)
    r = c.put(URL, json={"status": "pending"}, headers=auth)
    assert r.status_code == 500


def test_put_requires_auth(client, use_sb, valid_jwt):
    sb = use_sb({})
    r = client.put(URL, json={"status": "pending"})
    assert r.status_code in (401, 403)
    assert sb.executes == []


@pytest.mark.parametrize("rpc_result", [True, False])
def test_delete_is_idempotent_204_single_round_trip(client, auth, use_sb, rpc_result):
    sb = use_sb({"clear_location_booking": rpc_result})
    r = client.delete(URL, headers=auth)
    assert r.status_code == 204
    assert len(sb.executes) == 1
    name, params = sb.executes[0]
    assert name == "clear_location_booking"
    assert params == {
        "p_user_id": TEST_USER_ID,
        "p_trip_id": TRIP_ID,
        "p_location_id": LOC_ID,
    }


@pytest.mark.parametrize("msg", ["LOCATION_NOT_IN_TRIP", "ACCESS_DENIED"])
def test_delete_not_in_trip_or_not_member_is_404(client, auth, use_sb, msg):
    use_sb({"clear_location_booking": Exception(msg)})
    r = client.delete(URL, headers=auth)
    assert r.status_code == 404
    assert r.json()["detail"] == "Resource not found or not owned"


def test_delete_unknown_error_is_not_swallowed(auth, use_sb):
    use_sb({"clear_location_booking": Exception("boom")})
    c = TestClient(app, raise_server_exceptions=False)
    assert c.delete(URL, headers=auth).status_code == 500
