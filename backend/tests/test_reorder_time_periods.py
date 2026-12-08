"""Reorder stops with time periods (contract C4).

PATCH .../options/{o}/locations/reorder accepts an optional ``time_periods`` map so
that order and period are written atomically by one RPC. Omitting the map keeps the
previous behaviour (and the previous RPC argument list).
"""

from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_id
from backend.app.main import app

USER_ID = UUID("11111111-2222-3333-4444-555555555555")


class _Rpc:
    def __init__(self, fake, name, params):
        self._fake, self._name, self._params = fake, name, params

    def execute(self):
        self._fake.executes.append(f"rpc:{self._name}")
        if self._name == "verify_member_access":
            return type("R", (), {"data": "owner"})()
        self._fake.rpc_calls.append((self._name, self._params))
        outcome = self._fake.rpc_outcomes.get(self._name)
        if isinstance(outcome, Exception):
            raise outcome
        return type("R", (), {"data": outcome})()


class _Table:
    def __init__(self, fake, name):
        self._fake, self._name = fake, name

    def __getattr__(self, item):
        return lambda *a, **kw: self

    def execute(self):
        self._fake.executes.append(f"table:{self._name}")
        return type("R", (), {"data": self._fake.rows.get(self._name, [])})()


class _Fake:
    def __init__(self, ol_ids, rpc_outcomes=None):
        self.executes: list[str] = []
        self.rpc_calls: list[tuple[str, dict]] = []
        self.rpc_outcomes = rpc_outcomes or {}
        self.rows = {
            "option_locations": [
                {
                    "id": i,
                    "option_id": "o",
                    "location_id": str(uuid4()),
                    "sort_order": n,
                    "time_period": "morning",
                }
                for n, i in enumerate(ol_ids)
            ]
        }

    def rpc(self, name, params=None):
        return _Rpc(self, name, params or {})

    def table(self, name):
        return _Table(self, name)


@pytest.fixture
def api():
    c = TestClient(app, raise_server_exceptions=False)
    yield c
    app.dependency_overrides.clear()


def _url(trip, day, option):
    return f"/api/v1/trips/{trip}/days/{day}/options/{option}/locations/reorder"


def _install(fake):
    async def _user():
        return USER_ID

    app.dependency_overrides[get_current_user_id] = _user
    app.dependency_overrides[get_supabase_client] = lambda: fake


def _ids(n=3):
    return [str(uuid4()) for _ in range(n)]


def test_time_periods_map_is_forwarded_to_the_rpc(api):
    a, b, c = _ids()
    fake = _Fake([a, b, c])
    _install(fake)

    r = api.patch(
        _url(uuid4(), uuid4(), uuid4()),
        json={"ol_ids": [b, a, c], "time_periods": {b: "evening", c: "night"}},
    )

    assert r.status_code == 200, r.text
    ((name, params),) = fake.rpc_calls
    assert name == "reorder_option_locations"
    assert params["p_ol_ids"] == [b, a, c]
    assert params["p_time_periods"] == {b: "evening", c: "night"}


@pytest.mark.parametrize("body_extra", [{}, {"time_periods": None}, {"time_periods": {}}])
def test_omitted_or_empty_map_keeps_previous_rpc_arguments(api, body_extra):
    a, b = _ids(2)
    fake = _Fake([a, b])
    _install(fake)

    r = api.patch(_url(uuid4(), uuid4(), uuid4()), json={"ol_ids": [b, a], **body_extra})

    assert r.status_code == 200
    ((_, params),) = fake.rpc_calls
    assert set(params) == {"p_option_id", "p_ol_ids"}


def test_round_trip_count_is_unchanged_by_the_map(api):
    a, b = _ids(2)
    plain, with_map = _Fake([a, b]), _Fake([a, b])

    _install(plain)
    api.patch(_url(uuid4(), uuid4(), uuid4()), json={"ol_ids": [b, a]})
    _install(with_map)
    api.patch(
        _url(uuid4(), uuid4(), uuid4()),
        json={"ol_ids": [b, a], "time_periods": {a: "afternoon"}},
    )

    assert with_map.executes == plain.executes
    assert with_map.executes.count("rpc:reorder_option_locations") == 1


@pytest.mark.parametrize("bad", ["lunch", "", "MORNING", "dawn"])
def test_invalid_period_value_is_422_before_any_db_write(api, bad):
    a, b = _ids(2)
    fake = _Fake([a, b])
    _install(fake)

    r = api.patch(
        _url(uuid4(), uuid4(), uuid4()), json={"ol_ids": [b, a], "time_periods": {a: bad}}
    )

    assert r.status_code == 422
    assert fake.rpc_calls == []


def test_period_for_id_not_in_ol_ids_is_422(api):
    a, b = _ids(2)
    fake = _Fake([a, b])
    _install(fake)

    r = api.patch(
        _url(uuid4(), uuid4(), uuid4()),
        json={"ol_ids": [b, a], "time_periods": {str(uuid4()): "evening"}},
    )

    assert r.status_code == 422
    assert fake.rpc_calls == []


def test_foreign_ol_id_in_ol_ids_and_map_is_rejected(api):
    """An id from another option is neither in this option nor reorderable."""
    a, b = _ids(2)
    foreign = str(uuid4())
    fake = _Fake([a, b])
    _install(fake)

    r = api.patch(
        _url(uuid4(), uuid4(), uuid4()),
        json={"ol_ids": [a, foreign], "time_periods": {foreign: "night"}},
    )

    assert r.status_code == 422
    assert fake.rpc_calls == []


def test_rpc_side_validation_error_maps_to_422(api):
    """Defence in depth: the SQL function re-validates keys and periods."""
    a, b = _ids(2)
    err = Exception("{'message': 'INVALID_TIME_PERIOD', 'code': 'P0001'}")
    fake = _Fake([a, b], {"reorder_option_locations": err})
    _install(fake)

    r = api.patch(
        _url(uuid4(), uuid4(), uuid4()),
        json={"ol_ids": [b, a], "time_periods": {a: "evening"}},
    )

    assert r.status_code == 422


def test_unknown_rpc_error_is_not_swallowed(api):
    a, b = _ids(2)
    fake = _Fake([a, b], {"reorder_option_locations": Exception("connection reset")})
    _install(fake)

    r = api.patch(_url(uuid4(), uuid4(), uuid4()), json={"ol_ids": [b, a]})

    assert r.status_code == 500
