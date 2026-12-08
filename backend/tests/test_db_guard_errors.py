"""DB guard violations (OPTION_NOT_IN_DAY, CROSS_TRIP_REFERENCE / SQLSTATE 23514) are 4xx.

The migrations added guards inside move_option_to_day and a cross-trip trigger. A request
that trips one must produce a generic client error, never a 500 and never raw DB text.
"""

from __future__ import annotations

from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from backend.app.core.db_errors import guard_violation_http_error, rpc_error_text
from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_id
from backend.app.main import app

LEAK = "Key (location_id)=(9f0c6bd5-0000-0000-0000-000000000000) violates secret_table_xyz"


def _api_error(message: str, code: str = "P0001") -> APIError:
    return APIError({"message": message, "code": code, "details": LEAK, "hint": None})


# --------------------------------------------------------------------------- #
# Unit: classification
# --------------------------------------------------------------------------- #


def test_option_not_in_day_maps_to_404():
    exc = guard_violation_http_error(_api_error("OPTION_NOT_IN_DAY"))
    assert exc is not None
    assert exc.status_code == 404
    assert "secret_table_xyz" not in str(exc.detail)


@pytest.mark.parametrize(
    "err",
    [
        _api_error("CROSS_TRIP_REFERENCE", "23514"),
        _api_error("CROSS_TRIP_REFERENCE"),
        _api_error('new row for relation "option_locations" violates check constraint', "23514"),
    ],
)
def test_cross_trip_and_check_violation_map_to_400(err):
    exc = guard_violation_http_error(err)
    assert exc is not None
    assert exc.status_code == 400
    assert "secret_table_xyz" not in str(exc.detail)
    assert "option_locations" not in str(exc.detail)


def test_status_override_for_routes():
    exc = guard_violation_http_error(_api_error("CROSS_TRIP_REFERENCE", "23514"), status_code=422)
    assert exc is not None and exc.status_code == 422


@pytest.mark.parametrize(
    "err",
    [
        _api_error("something else", "23505"),
        RuntimeError("boom"),
        _api_error("connection reset", "08006"),
    ],
)
def test_unrelated_errors_are_not_claimed(err):
    assert guard_violation_http_error(err) is None


def test_rpc_error_text_includes_message_and_details():
    text = rpc_error_text(_api_error("OPTION_NOT_IN_DAY"))
    assert "OPTION_NOT_IN_DAY" in text and "secret_table_xyz" in text


# --------------------------------------------------------------------------- #
# Endpoints
# --------------------------------------------------------------------------- #


class _Sb:
    """verify_member_access ok; `fail_rpc` / `fail_table_insert` raise the given error."""

    def __init__(self, error, fail_rpc: str | None = None, fail_insert: str | None = None):
        self.error = error
        self.fail_rpc = fail_rpc
        self.fail_insert = fail_insert

    def rpc(self, name, params=None):
        if name == self.fail_rpc:
            raise self.error
        data = "owner" if name == "verify_member_access" else []
        return MagicMock(execute=lambda: MagicMock(data=data))

    def table(self, name):
        sb = self

        class _Chain:
            _insert = False

            def __getattr__(self, _n):
                return lambda *a, **k: self

            def insert(self, *a, **k):
                self._insert = True
                return self

            def execute(self):
                if self._insert and name == sb.fail_insert:
                    raise sb.error
                if name == "locations":
                    return MagicMock(data=[{"location_id": LOC, "trip_id": T}])
                if name == "trip_days":
                    return MagicMock(data=[{"day_id": D, "date": "2026-06-01", "sort_order": 0}])
                if name == "day_options":
                    return MagicMock(data=[{"option_id": OID}, {"option_id": _O2}])
                return MagicMock(data=[])

        return _Chain()


T, D, OID, LOC, _O2 = (str(uuid4()) for _ in range(5))
OPT = f"/api/v1/trips/{T}/days/{D}/options/{OID}"


def _call(sb, method, path, body):
    user = uuid4()

    async def override_user():
        return user

    app.dependency_overrides[get_current_user_id] = override_user
    app.dependency_overrides[get_supabase_client] = lambda: sb
    try:
        return TestClient(app, raise_server_exceptions=False).request(method, path, json=body)
    finally:
        app.dependency_overrides.clear()


def _assert_clean(r, status_code):
    assert r.status_code == status_code, r.text
    assert "secret_table_xyz" not in r.text
    assert "9f0c6bd5" not in r.text
    assert "23514" not in r.text


def test_reassign_date_option_not_in_day_is_404():
    # sole-option + no conflict path would skip the RPC, so force a conflict day.
    sb = _Sb(_api_error("OPTION_NOT_IN_DAY"), fail_rpc="move_option_to_day")
    r = _call(
        sb,
        "post",
        f"/api/v1/trips/{T}/days/{D}/reassign-date",
        {"new_date": "2026-06-05", "option_id": OID},
    )
    _assert_clean(r, 404)


def test_reassign_date_cross_trip_is_400():
    sb = _Sb(_api_error("CROSS_TRIP_REFERENCE", "23514"), fail_rpc="move_option_to_day")
    r = _call(
        sb,
        "post",
        f"/api/v1/trips/{T}/days/{D}/reassign-date",
        {"new_date": "2026-06-05", "option_id": OID},
    )
    _assert_clean(r, 400)


def test_reassign_date_unknown_db_error_is_still_generic_500():
    sb = _Sb(_api_error("deadlock detected", "40P01"), fail_rpc="move_option_to_day")
    r = _call(
        sb,
        "post",
        f"/api/v1/trips/{T}/days/{D}/reassign-date",
        {"new_date": "2026-06-05", "option_id": OID},
    )
    assert r.status_code == 500
    assert r.json() == {"detail": "Internal server error"}


def test_batch_insert_cross_trip_is_400():
    sb = _Sb(_api_error("CROSS_TRIP_REFERENCE", "23514"), fail_rpc="batch_insert_option_locations")
    r = _call(
        sb,
        "post",
        f"{OPT}/locations/batch",
        [{"location_id": LOC, "sort_order": 0, "time_period": "morning"}],
    )
    _assert_clean(r, 400)


def test_single_option_location_insert_cross_trip_is_400():
    sb = _Sb(_api_error("CROSS_TRIP_REFERENCE", "23514"), fail_insert="option_locations")
    r = _call(
        sb,
        "post",
        f"{OPT}/locations",
        {"location_id": LOC, "sort_order": 0, "time_period": "morning"},
    )
    _assert_clean(r, 400)


def test_route_create_cross_trip_is_422():
    sb = _Sb(_api_error("CROSS_TRIP_REFERENCE", "23514"), fail_rpc="create_route_with_stops")
    r = _call(
        sb,
        "post",
        f"{OPT}/routes",
        {"transport_mode": "walk", "option_location_ids": [str(uuid4()), str(uuid4())]},
    )
    _assert_clean(r, 422)


def test_route_update_cross_trip_is_422():
    sb = _Sb(_api_error("CROSS_TRIP_REFERENCE", "23514"), fail_rpc="update_route_with_stops")
    r = _call(
        sb,
        "patch",
        f"{OPT}/routes/{uuid4()}",
        {"option_location_ids": [str(uuid4()), str(uuid4())]},
    )
    _assert_clean(r, 422)


def test_update_day_active_option_guard_is_4xx():
    sb = _Sb(_api_error("CROSS_TRIP_REFERENCE", "23514"), fail_rpc="update_day_with_option_check")
    r = _call(sb, "patch", f"/api/v1/trips/{T}/days/{D}", {"active_option_id": OID})
    _assert_clean(r, 400)
