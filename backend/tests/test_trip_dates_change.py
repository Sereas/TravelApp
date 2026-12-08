"""Tests for the atomic trip-date change flow (contract C3) and the atomic day RPCs.

The database is never touched: the Supabase client is replaced by a scripted
fake that records every ``.execute()`` and every RPC call, so these tests pin

* the request -> RPC parameter mapping,
* the RPC error code -> HTTP status/body mapping,
* the "exactly one DB round-trip" budget of the happy paths,
* that the generate endpoint no longer issues per-day inserts.

The SQL itself cannot be exercised here (see the migration for the desk-checked
semantics).
"""

import inspect
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_id
from backend.app.main import app
from backend.app.routers import itinerary_days, itinerary_option_locations, trips

USER_ID = UUID("11111111-2222-3333-4444-555555555555")


class FakeApiError(Exception):
    """Mimics postgrest APIError: .message / .details attributes."""

    def __init__(self, message: str, details: str | None = None, code: str = "P0001"):
        self.message = message
        self.details = details
        self.code = code
        super().__init__(f"{{'message': {message!r}, 'code': {code!r}, 'details': {details!r}}}")


class _Rpc:
    def __init__(self, fake: "FakeSupabase", name: str, params: dict):
        self._fake = fake
        self._name = name
        self._params = params

    def execute(self):
        self._fake.executes.append(("rpc", self._name))
        self._fake.rpc_calls.append((self._name, self._params))
        outcome = self._fake.rpc_outcomes.get(self._name)
        if isinstance(outcome, Exception):
            raise outcome
        return type("R", (), {"data": outcome})()


class _Table:
    def __init__(self, fake: "FakeSupabase", name: str):
        self._fake = fake
        self._name = name
        self._op = "select"

    def __getattr__(self, item):
        if item in ("insert", "update", "delete", "upsert", "select"):

            def _op(*a, **kw):
                self._op = item
                return self

            return _op
        return lambda *a, **kw: self

    def execute(self):
        self._fake.executes.append(("table", f"{self._name}.{self._op}"))
        return type("R", (), {"data": self._fake.table_data.get(self._name, [])})()


class FakeSupabase:
    def __init__(self, **rpc_outcomes):
        self.rpc_outcomes = rpc_outcomes
        self.rpc_calls: list[tuple[str, dict]] = []
        self.executes: list[tuple[str, str]] = []
        self.table_data: dict[str, list] = {}

    def rpc(self, name, params=None):
        return _Rpc(self, name, params or {})

    def table(self, name):
        return _Table(self, name)

    def calls(self, name: str) -> list[dict]:
        return [p for n, p in self.rpc_calls if n == name]


@pytest.fixture
def api():
    """TestClient that surfaces unhandled errors as 500 responses."""
    c = TestClient(app, raise_server_exceptions=False)
    yield c
    app.dependency_overrides.clear()


def _install(fake: FakeSupabase) -> None:
    async def _user():
        return USER_ID

    app.dependency_overrides[get_current_user_id] = _user
    app.dependency_overrides[get_supabase_client] = lambda: fake


def _applied(trip_id: str, start: str | None, end: str | None, status: str = "applied") -> dict:
    return {
        "status": status,
        "trip": {
            "trip_id": trip_id,
            "trip_name": "Paris",
            "start_date": start,
            "end_date": end,
        },
    }


BASE_BODY = {
    "expected_start_date": "2026-06-01",
    "expected_end_date": "2026-06-10",
    "start_date": "2026-07-01",
    "end_date": "2026-07-10",
}


# ---------------------------------------------------------------------------
# POST /trips/{id}/dates : happy paths and parameter mapping
# ---------------------------------------------------------------------------


def test_change_dates_maps_params_with_defaults(api):
    trip_id = str(uuid4())
    fake = FakeSupabase(change_trip_dates=_applied(trip_id, "2026-07-01", "2026-07-10"))
    _install(fake)

    r = api.post(f"/api/v1/trips/{trip_id}/dates", json=BASE_BODY)

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "applied"
    assert body["trip"] == {
        "id": trip_id,
        "name": "Paris",
        "start_date": "2026-07-01",
        "end_date": "2026-07-10",
        "role": "owner",
    }
    assert fake.calls("change_trip_dates") == [
        {
            "p_trip_id": trip_id,
            "p_user_id": str(USER_ID),
            "p_expected_start": "2026-06-01",
            "p_expected_end": "2026-06-10",
            "p_new_start": "2026-07-01",
            "p_new_end": "2026-07-10",
            "p_mode": "auto",
            "p_offset_days": None,
            "p_delete_day_ids": [],
            "p_keep_day_ids": [],
            "p_generate_missing": False,
            "p_check_expected": True,
            "p_set_start": True,
            "p_set_end": True,
            "p_trip_name": None,
        }
    ]


def test_change_dates_happy_path_is_exactly_one_round_trip(api):
    trip_id = str(uuid4())
    fake = FakeSupabase(change_trip_dates=_applied(trip_id, "2026-07-01", "2026-07-10"))
    _install(fake)

    r = api.post(f"/api/v1/trips/{trip_id}/dates", json=BASE_BODY)

    assert r.status_code == 200
    assert fake.executes == [("rpc", "change_trip_dates")]


def test_change_dates_shift_mode_forwards_offset_and_generate_flag(api):
    trip_id = str(uuid4())
    fake = FakeSupabase(change_trip_dates=_applied(trip_id, "2026-07-01", "2026-07-10"))
    _install(fake)

    r = api.post(
        f"/api/v1/trips/{trip_id}/dates",
        json={**BASE_BODY, "reconcile": "shift", "offset_days": 30, "generate_missing_days": True},
    )

    assert r.status_code == 200
    params = fake.calls("change_trip_dates")[0]
    assert params["p_mode"] == "shift"
    assert params["p_offset_days"] == 30
    assert params["p_generate_missing"] is True


def test_change_dates_per_day_forwards_id_lists(api):
    trip_id = str(uuid4())
    d1, d2 = str(uuid4()), str(uuid4())
    fake = FakeSupabase(change_trip_dates=_applied(trip_id, "2026-07-01", "2026-07-10"))
    _install(fake)

    r = api.post(
        f"/api/v1/trips/{trip_id}/dates",
        json={**BASE_BODY, "reconcile": "per_day", "delete_day_ids": [d1], "keep_day_ids": [d2]},
    )

    assert r.status_code == 200
    params = fake.calls("change_trip_dates")[0]
    assert params["p_mode"] == "per_day"
    assert params["p_delete_day_ids"] == [d1]
    assert params["p_keep_day_ids"] == [d2]


def test_change_dates_null_expected_and_null_new_dates_are_forwarded(api):
    """A trip with no dates (expected null) can get dates; dates can be cleared."""
    trip_id = str(uuid4())
    fake = FakeSupabase(change_trip_dates=_applied(trip_id, None, None))
    _install(fake)

    r = api.post(
        f"/api/v1/trips/{trip_id}/dates",
        json={
            "expected_start_date": "2026-06-01",
            "expected_end_date": "2026-06-10",
            "start_date": None,
            "end_date": None,
        },
    )

    assert r.status_code == 200
    assert r.json()["trip"]["start_date"] is None
    params = fake.calls("change_trip_dates")[0]
    assert params["p_new_start"] is None and params["p_new_end"] is None
    assert params["p_expected_start"] == "2026-06-01"


def test_change_dates_unchanged_status_passes_through(api):
    trip_id = str(uuid4())
    fake = FakeSupabase(
        change_trip_dates=_applied(trip_id, "2026-07-01", "2026-07-10", status="unchanged")
    )
    _install(fake)

    r = api.post(f"/api/v1/trips/{trip_id}/dates", json=BASE_BODY)

    assert r.status_code == 200
    assert r.json()["status"] == "unchanged"
    assert r.json()["trip"]["start_date"] == "2026-07-01"


# ---------------------------------------------------------------------------
# POST /trips/{id}/dates : error mapping
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("code", ["ACCESS_DENIED", "TRIP_NOT_FOUND"])
def test_change_dates_not_owner_or_missing_is_404(api, code):
    trip_id = str(uuid4())
    fake = FakeSupabase(change_trip_dates=FakeApiError(code))
    _install(fake)

    r = api.post(f"/api/v1/trips/{trip_id}/dates", json=BASE_BODY)

    assert r.status_code == 404
    assert r.json()["detail"] == "Resource not found or not owned"


def test_change_dates_invalid_range_from_rpc_is_422(api):
    fake = FakeSupabase(change_trip_dates=FakeApiError("INVALID_RANGE"))
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/dates", json=BASE_BODY)

    assert r.status_code == 422


def test_change_dates_invalid_mode_from_rpc_is_422(api):
    fake = FakeSupabase(change_trip_dates=FakeApiError("INVALID_MODE"))
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/dates", json=BASE_BODY)

    assert r.status_code == 422


def test_change_dates_conflict_is_409_with_code(api):
    fake = FakeSupabase(change_trip_dates=FakeApiError("TRIP_DATES_CONFLICT"))
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/dates", json=BASE_BODY)

    assert r.status_code == 409
    assert r.json() == {"detail": {"code": "TRIP_DATES_CONFLICT"}}


def test_change_dates_reconcile_stale_is_409_with_code(api):
    fake = FakeSupabase(change_trip_dates=FakeApiError("RECONCILE_STALE"))
    _install(fake)

    r = api.post(
        f"/api/v1/trips/{uuid4()}/dates",
        json={**BASE_BODY, "reconcile": "per_day", "delete_day_ids": [str(uuid4())]},
    )

    assert r.status_code == 409
    assert r.json() == {"detail": {"code": "RECONCILE_STALE"}}


def test_change_dates_reconcile_required_returns_ids_from_details(api):
    a, b = str(uuid4()), str(uuid4())
    fake = FakeSupabase(change_trip_dates=FakeApiError("RECONCILE_REQUIRED", details=f"{a},{b}"))
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/dates", json=BASE_BODY)

    assert r.status_code == 409
    assert r.json() == {"detail": {"code": "RECONCILE_REQUIRED", "non_empty_day_ids": [a, b]}}


def test_change_dates_reconcile_required_parses_ids_from_plain_exception_text(api):
    """Error objects without .details still carry the ids in their string form."""
    a = str(uuid4())
    fake = FakeSupabase(
        change_trip_dates=Exception(f"{{'message': 'RECONCILE_REQUIRED', 'details': '{a}'}}")
    )
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/dates", json=BASE_BODY)

    assert r.status_code == 409
    assert r.json()["detail"]["non_empty_day_ids"] == [a]


def test_change_dates_unknown_db_error_is_500(api):
    fake = FakeSupabase(change_trip_dates=FakeApiError("connection reset"))
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/dates", json=BASE_BODY)

    assert r.status_code == 500


def test_change_dates_unexpected_rpc_payload_is_500(api):
    fake = FakeSupabase(change_trip_dates=None)
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/dates", json=BASE_BODY)

    assert r.status_code == 500


# ---------------------------------------------------------------------------
# POST /trips/{id}/dates : request validation (never reaches the DB)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "patch",
    [
        {"start_date": "2026-07-10", "end_date": "2026-07-01"},  # reversed range
        {"start_date": "07/01/2026"},  # malformed date
        {"reconcile": "bogus"},
        {"offset_days": "abc"},
        {"delete_day_ids": ["not-a-uuid"]},
    ],
)
def test_change_dates_invalid_body_is_422_without_db_call(api, patch):
    fake = FakeSupabase()
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/dates", json={**BASE_BODY, **patch})

    assert r.status_code == 422
    assert fake.executes == []


def test_change_dates_overlapping_delete_and_keep_is_422(api):
    fake = FakeSupabase()
    _install(fake)
    same = str(uuid4())

    r = api.post(
        f"/api/v1/trips/{uuid4()}/dates",
        json={
            **BASE_BODY,
            "reconcile": "per_day",
            "delete_day_ids": [same],
            "keep_day_ids": [same],
        },
    )

    assert r.status_code == 422
    assert fake.executes == []


def test_change_dates_requires_expected_fields(api):
    """Compare-and-swap is mandatory on this endpoint."""
    fake = FakeSupabase()
    _install(fake)

    r = api.post(
        f"/api/v1/trips/{uuid4()}/dates",
        json={"start_date": "2026-07-01", "end_date": "2026-07-10"},
    )

    assert r.status_code == 422
    assert fake.executes == []


# ---------------------------------------------------------------------------
# PATCH /trips/{id}: date changes go through the same RPC
# ---------------------------------------------------------------------------


def test_patch_with_dates_uses_rpc_only_one_round_trip_and_skips_cas(api):
    trip_id = str(uuid4())
    fake = FakeSupabase(change_trip_dates=_applied(trip_id, "2026-08-01", "2026-08-15"))
    _install(fake)

    r = api.patch(
        f"/api/v1/trips/{trip_id}",
        json={"name": "Renamed", "start_date": "2026-08-01", "end_date": "2026-08-15"},
    )

    assert r.status_code == 200, r.text
    assert r.json() == {
        "id": trip_id,
        "name": "Paris",
        "start_date": "2026-08-01",
        "end_date": "2026-08-15",
        "role": "owner",
    }
    assert fake.executes == [("rpc", "change_trip_dates")]
    params = fake.calls("change_trip_dates")[0]
    assert params["p_check_expected"] is False
    assert params["p_mode"] == "auto"
    assert params["p_generate_missing"] is False
    assert params["p_trip_name"] == "Renamed"
    assert params["p_set_start"] is True and params["p_set_end"] is True
    assert params["p_new_start"] == "2026-08-01" and params["p_new_end"] == "2026-08-15"


def test_patch_with_single_date_leaves_the_other_untouched(api):
    trip_id = str(uuid4())
    fake = FakeSupabase(change_trip_dates=_applied(trip_id, "2026-08-01", "2026-08-10"))
    _install(fake)

    r = api.patch(f"/api/v1/trips/{trip_id}", json={"start_date": "2026-08-01"})

    assert r.status_code == 200
    params = fake.calls("change_trip_dates")[0]
    assert params["p_set_start"] is True
    assert params["p_set_end"] is False
    assert params["p_trip_name"] is None


def test_patch_clearing_a_date_passes_null_with_set_flag(api):
    trip_id = str(uuid4())
    fake = FakeSupabase(change_trip_dates=_applied(trip_id, None, None))
    _install(fake)

    r = api.patch(f"/api/v1/trips/{trip_id}", json={"start_date": None, "end_date": None})

    assert r.status_code == 200
    params = fake.calls("change_trip_dates")[0]
    assert params["p_new_start"] is None and params["p_set_start"] is True
    assert params["p_new_end"] is None and params["p_set_end"] is True


def test_patch_with_dates_cannot_orphan_days_reconcile_required_is_409(api):
    ids = [str(uuid4())]
    fake = FakeSupabase(change_trip_dates=FakeApiError("RECONCILE_REQUIRED", details=ids[0]))
    _install(fake)

    r = api.patch(f"/api/v1/trips/{uuid4()}", json={"start_date": "2026-08-01"})

    assert r.status_code == 409
    assert r.json()["detail"] == {"code": "RECONCILE_REQUIRED", "non_empty_day_ids": ids}


def test_patch_with_dates_not_owner_is_404(api):
    fake = FakeSupabase(change_trip_dates=FakeApiError("ACCESS_DENIED"))
    _install(fake)

    r = api.patch(f"/api/v1/trips/{uuid4()}", json={"end_date": "2026-08-01"})

    assert r.status_code == 404
    assert r.json()["detail"] == "Resource not found or not owned"


def test_patch_name_only_keeps_old_two_step_path_and_never_calls_dates_rpc(api):
    trip_id = str(uuid4())
    fake = FakeSupabase(verify_member_access="owner")
    fake.table_data["trips"] = [
        {"trip_id": trip_id, "trip_name": "Renamed", "start_date": None, "end_date": None}
    ]
    _install(fake)

    r = api.patch(f"/api/v1/trips/{trip_id}", json={"name": "Renamed"})

    assert r.status_code == 200
    assert r.json()["name"] == "Renamed"
    assert fake.calls("change_trip_dates") == []
    assert fake.executes == [("rpc", "verify_member_access"), ("table", "trips.update")]


# ---------------------------------------------------------------------------
# POST /trips/{id}/days/generate : one atomic RPC
# ---------------------------------------------------------------------------


def _day_json(trip_id: str, date: str | None, order: int) -> dict:
    return {
        "day_id": str(uuid4()),
        "trip_id": trip_id,
        "date": date,
        "sort_order": order,
        "created_at": "2026-01-01T12:00:00.123456+00:00",
        "active_option_id": None,
    }


def test_generate_days_is_a_single_rpc_with_no_table_writes(api):
    trip_id = str(uuid4())
    days = [_day_json(trip_id, f"2026-06-0{i + 1}", i) for i in range(3)]
    fake = FakeSupabase(generate_trip_days=days)
    _install(fake)

    r = api.post(f"/api/v1/trips/{trip_id}/days/generate")

    assert r.status_code == 201, r.text
    assert [d["date"] for d in r.json()] == ["2026-06-01", "2026-06-02", "2026-06-03"]
    assert [d["sort_order"] for d in r.json()] == [0, 1, 2]
    assert r.json()[0]["id"] == days[0]["day_id"]
    assert fake.calls("generate_trip_days") == [{"p_trip_id": trip_id, "p_user_id": str(USER_ID)}]
    # exactly one round-trip: no per-day inserts, no separate access check/reads
    assert fake.executes == [("rpc", "generate_trip_days")]


def test_generate_days_empty_result_returns_empty_list(api):
    fake = FakeSupabase(generate_trip_days=[])
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/days/generate")

    assert r.status_code == 201
    assert r.json() == []


@pytest.mark.parametrize(
    ("code", "status_code"),
    [
        ("ACCESS_DENIED", 404),
        ("TRIP_NOT_FOUND", 404),
        ("DATES_REQUIRED", 400),
        ("INVALID_RANGE", 400),
    ],
)
def test_generate_days_error_mapping(api, code, status_code):
    fake = FakeSupabase(generate_trip_days=FakeApiError(code))
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/days/generate")

    assert r.status_code == status_code
    assert fake.executes == [("rpc", "generate_trip_days")]


def test_generate_days_unknown_db_error_is_500(api):
    fake = FakeSupabase(generate_trip_days=FakeApiError("boom"))
    _install(fake)

    assert api.post(f"/api/v1/trips/{uuid4()}/days/generate").status_code == 500


# ---------------------------------------------------------------------------
# POST /trips/{id}/days : one atomic RPC (day + main option)
# ---------------------------------------------------------------------------


def test_create_day_is_a_single_rpc_and_forwards_date(api):
    trip_id = str(uuid4())
    day = _day_json(trip_id, "2026-06-05", 4)
    fake = FakeSupabase(create_day_with_main_option=day)
    _install(fake)

    r = api.post(f"/api/v1/trips/{trip_id}/days", json={"date": "2026-06-05"})

    assert r.status_code == 201, r.text
    assert r.json()["id"] == day["day_id"]
    assert r.json()["sort_order"] == 4
    assert r.json()["date"] == "2026-06-05"
    assert fake.calls("create_day_with_main_option") == [
        {"p_trip_id": trip_id, "p_user_id": str(USER_ID), "p_date": "2026-06-05"}
    ]
    assert fake.executes == [("rpc", "create_day_with_main_option")]


def test_create_day_without_date_sends_null(api):
    trip_id = str(uuid4())
    fake = FakeSupabase(create_day_with_main_option=_day_json(trip_id, None, 0))
    _install(fake)

    r = api.post(f"/api/v1/trips/{trip_id}/days", json={})

    assert r.status_code == 201
    assert r.json()["date"] is None
    assert fake.calls("create_day_with_main_option")[0]["p_date"] is None


def test_create_day_not_a_member_is_404(api):
    fake = FakeSupabase(create_day_with_main_option=FakeApiError("ACCESS_DENIED"))
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/days", json={})

    assert r.status_code == 404
    assert r.json()["detail"] == "Resource not found or not owned"


def test_create_day_empty_rpc_payload_is_500(api):
    fake = FakeSupabase(create_day_with_main_option=None)
    _install(fake)

    r = api.post(f"/api/v1/trips/{uuid4()}/days", json={})

    assert r.status_code == 500


# ---------------------------------------------------------------------------
# Deprecated reconcile endpoint keeps working
# ---------------------------------------------------------------------------


def test_legacy_reconcile_endpoint_still_calls_its_rpc(api):
    trip_id = str(uuid4())
    fake = FakeSupabase(verify_member_access="owner", shift_day_dates=None)
    _install(fake)

    r = api.post(
        f"/api/v1/trips/{trip_id}/days/reconcile",
        json={"action": "shift", "offset_days": 3},
    )

    assert r.status_code == 204
    assert fake.calls("shift_day_dates") == [{"p_trip_id": trip_id, "p_offset_days": 3}]
    assert "deprecated" in (itinerary_days.reconcile_days.__doc__ or "").lower()


# ---------------------------------------------------------------------------
# A5: pure-sync handlers must be plain `def`
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("module", [trips, itinerary_days, itinerary_option_locations])
def test_handlers_are_plain_def(module):
    offenders = [
        route.endpoint.__name__
        for route in module.router.routes
        if inspect.iscoroutinefunction(route.endpoint)
    ]
    assert offenders == []
