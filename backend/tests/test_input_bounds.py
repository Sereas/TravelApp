"""M8: request ids are typed UUIDs and free-text / list inputs are bounded.

A malformed id used to reach PostgREST and surface as a 500; now it is a 422 raised by
request validation before any database call. Valid requests keep the same wire format:
every id handed to supabase is a plain ``str`` (JSON serialisable).
"""

from __future__ import annotations

import json
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_id
from backend.app.main import app
from backend.app.models.schemas import (
    AddOptionLocationBody,
    CreateRouteBody,
    ReconcileDaysBody,
    ReorderDaysBody,
    ReorderOptionLocationsBody,
    ReorderOptionsBody,
    UpdateDayBody,
    UpdateRouteBody,
    UpsertBookingBody,
)


class _RecordingSupabase:
    """Records every rpc/insert payload and asserts it is JSON serialisable."""

    def __init__(self, table_rows=None):
        self.rpc_calls: list[tuple[str, dict]] = []
        self.table_calls = 0
        self._table_rows = table_rows if table_rows is not None else []

    def rpc(self, name, params=None):
        params = params or {}
        json.dumps(params)  # a UUID object here would fail PostgREST serialisation
        self.rpc_calls.append((name, params))
        data = "owner" if name == "verify_member_access" else []
        return MagicMock(execute=lambda: MagicMock(data=data))

    def table(self, _name):
        self.table_calls += 1
        sb = self

        class _Chain:
            def __getattr__(self, _n):
                return lambda *a, **k: self

            def insert(self, row, *a, **k):
                json.dumps(row)
                return self

            def execute(self):
                return MagicMock(data=sb._table_rows)

        return _Chain()


@pytest.fixture
def api():
    user = uuid4()

    async def override_user():
        return user

    sb = _RecordingSupabase()
    app.dependency_overrides[get_current_user_id] = override_user
    app.dependency_overrides[get_supabase_client] = lambda: sb
    try:
        yield TestClient(app, raise_server_exceptions=False), sb
    finally:
        app.dependency_overrides.clear()


def _u() -> str:
    return str(uuid4())


T, D, OID = _u(), _u(), _u()
BASE = f"/api/v1/trips/{T}"
OPT = f"{BASE}/days/{D}/options/{OID}"


# --------------------------------------------------------------------------- #
# Malformed ids -> 422 on representative endpoints, no DB access
# --------------------------------------------------------------------------- #


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("patch", f"{BASE}/days/reorder", {"day_ids": ["nope"]}),
        ("post", f"{BASE}/days/reconcile", {"action": "delete", "day_ids": ["x'; drop"]}),
        ("patch", f"{BASE}/days/{D}", {"active_option_id": "not-a-uuid"}),
        ("patch", f"{BASE}/days/{D}/options/reorder", {"option_ids": ["nope"]}),
        (
            "post",
            f"{OPT}/locations",
            {"location_id": "nope", "sort_order": 0, "time_period": "morning"},
        ),
        (
            "post",
            f"{OPT}/locations/batch",
            [{"location_id": "nope", "sort_order": 0, "time_period": "morning"}],
        ),
        ("patch", f"{OPT}/locations/reorder", {"ol_ids": ["nope"]}),
        (
            "patch",
            f"{OPT}/locations/reorder",
            {"ol_ids": [_u()], "time_periods": {"nope": "morning"}},
        ),
        (
            "post",
            f"{OPT}/routes",
            {"transport_mode": "walk", "option_location_ids": [_u(), "nope"]},
        ),
        ("patch", f"{OPT}/routes/{_u()}", {"option_location_ids": ["a", "b"]}),
        ("put", f"{BASE}/locations/{_u()}/booking", {"booked_by_member_id": "nope"}),
        (
            "put",
            f"{BASE}/locations/{_u()}/booking",
            {"party_members": [{"member_id": "nope", "name": "Ann"}]},
        ),
    ],
)
def test_malformed_id_is_422_before_any_db_call(api, method, path, body):
    client, sb = api
    r = getattr(client, method)(path, json=body)
    assert r.status_code == 422, r.text
    assert sb.rpc_calls == []
    assert sb.table_calls == 0


# --------------------------------------------------------------------------- #
# Valid ids still pass and reach supabase as plain strings
# --------------------------------------------------------------------------- #


def test_reorder_options_valid_ids_are_sent_as_strings(api):
    client, sb = api
    ids = [_u(), _u()]
    sb._table_rows = [
        {"option_id": i, "day_id": D, "option_index": n + 1} for n, i in enumerate(ids)
    ]
    r = client.patch(f"{BASE}/days/{D}/options/reorder", json={"option_ids": ids})
    assert r.status_code == 200, r.text
    rpc = next(p for n, p in sb.rpc_calls if n == "reorder_day_options")
    assert rpc["p_option_ids"] == ids


def test_reconcile_delete_sends_string_day_ids(api):
    client, sb = api
    ids = [_u(), _u()]
    r = client.post(f"{BASE}/days/reconcile", json={"action": "delete", "day_ids": ids})
    assert r.status_code == 204, r.text
    rpc = next(p for n, p in sb.rpc_calls if n == "delete_days_batch")
    assert rpc["p_day_ids"] == ids


def test_create_route_sends_string_stop_ids_and_echoes_them(api):
    client, sb = api
    stops = [_u(), _u()]

    def rpc(name, params=None):
        params = params or {}
        json.dumps(params)
        sb.rpc_calls.append((name, params))
        if name == "verify_member_access":
            return MagicMock(execute=lambda: MagicMock(data="owner"))
        return MagicMock(
            execute=lambda: MagicMock(
                data={
                    "route_id": _u(),
                    "option_id": OID,
                    "transport_mode": "walk",
                    "label": None,
                }
            )
        )

    sb.rpc = rpc
    r = client.post(f"{OPT}/routes", json={"transport_mode": "walk", "option_location_ids": stops})
    assert r.status_code == 201, r.text
    rpc_params = next(p for n, p in sb.rpc_calls if n == "create_route_with_stops")
    assert rpc_params["p_option_location_ids"] == stops
    assert r.json()["option_location_ids"] == stops


def test_booking_upsert_sends_string_member_ids(api):
    client, sb = api
    member = _u()
    client.put(
        f"{BASE}/locations/{_u()}/booking",
        json={"booked_by_member_id": member, "party_members": [{"member_id": member, "name": "A"}]},
    )
    # Mock returns no row -> handler's own 500; what matters is the RPC payload was built.
    rpc = next(p for n, p in sb.rpc_calls if n == "upsert_location_booking")
    assert rpc["p_booked_by_member_id"] == member
    assert rpc["p_party_members"] == [{"member_id": member, "name": "A"}]


def test_reorder_option_locations_time_periods_sent_as_string_keys(api):
    client, sb = api
    a, b = _u(), _u()
    sb._table_rows = [{"id": a}, {"id": b}]
    r = client.patch(
        f"{OPT}/locations/reorder",
        json={"ol_ids": [a, b], "time_periods": {a: "morning", b: "evening"}},
    )
    assert r.status_code in (200, 500), r.text
    rpc = next(p for n, p in sb.rpc_calls if n == "reorder_option_locations")
    assert rpc["p_time_periods"] == {a: "morning", b: "evening"}
    assert rpc["p_ol_ids"] == [a, b]


# --------------------------------------------------------------------------- #
# Bounds: over-limit lists and strings -> 422; at-limit still valid
# --------------------------------------------------------------------------- #


def test_reorder_lists_are_capped_at_500():
    ReorderDaysBody(day_ids=[uuid4() for _ in range(500)])
    ReorderOptionsBody(option_ids=[uuid4() for _ in range(500)])
    ReorderOptionLocationsBody(ol_ids=[uuid4() for _ in range(500)])
    with pytest.raises(ValidationError):
        ReorderDaysBody(day_ids=[uuid4() for _ in range(501)])
    with pytest.raises(ValidationError):
        ReorderOptionsBody(option_ids=[uuid4() for _ in range(501)])
    with pytest.raises(ValidationError):
        ReorderOptionLocationsBody(ol_ids=[uuid4() for _ in range(501)])


def test_reconcile_and_time_period_collections_are_capped():
    ReconcileDaysBody(action="delete", day_ids=[uuid4() for _ in range(500)])
    with pytest.raises(ValidationError):
        ReconcileDaysBody(action="delete", day_ids=[uuid4() for _ in range(501)])
    ids = [uuid4() for _ in range(501)]
    with pytest.raises(ValidationError):
        ReorderOptionLocationsBody(ol_ids=ids[:500], time_periods={i: "morning" for i in ids})


def test_route_stops_are_capped_and_label_bounded():
    CreateRouteBody(
        transport_mode="walk", option_location_ids=[uuid4() for _ in range(200)], label="x" * 255
    )
    with pytest.raises(ValidationError):
        CreateRouteBody(transport_mode="walk", option_location_ids=[uuid4() for _ in range(201)])
    with pytest.raises(ValidationError):
        CreateRouteBody(
            transport_mode="walk", option_location_ids=[uuid4(), uuid4()], label="x" * 256
        )
    with pytest.raises(ValidationError):
        UpdateRouteBody(label="x" * 256)
    with pytest.raises(ValidationError):
        UpdateRouteBody(option_location_ids=[uuid4() for _ in range(201)])


def test_batch_add_locations_capped_at_200(api):
    client, sb = api
    item = {"location_id": _u(), "sort_order": 0, "time_period": "morning"}
    r = client.post(f"{OPT}/locations/batch", json=[item] * 201)
    assert r.status_code == 422
    assert sb.rpc_calls == []


def test_location_text_fields_are_bounded():
    from backend.app.models.schemas import AddLocationBody, UpdateLocationBody

    AddLocationBody(name="n", google_place_id="p" * 512, google_source_type="s" * 100)
    for model in (AddLocationBody, UpdateLocationBody):
        extra = {"name": "n"} if model is AddLocationBody else {}
        with pytest.raises(ValidationError):
            model(google_place_id="p" * 513, **extra)
        with pytest.raises(ValidationError):
            model(google_source_type="s" * 101, **extra)


def test_booking_party_members_bounded():
    UpsertBookingBody(party_members=[{"member_id": None, "name": f"g{i}"} for i in range(50)])
    with pytest.raises(ValidationError):
        UpsertBookingBody(party_members=[{"member_id": None, "name": "g"} for _ in range(51)])
    with pytest.raises(ValidationError):
        UpsertBookingBody(party_members=[{"member_id": None, "name": "x" * 256}])
    with pytest.raises(ValidationError):
        UpsertBookingBody(clear_fields=["notes"] * 100)


def test_integer_fields_have_upper_bounds():
    with pytest.raises(ValidationError):
        AddOptionLocationBody(location_id=uuid4(), sort_order=2**40, time_period="morning")
    with pytest.raises(ValidationError):
        UpdateDayBody(sort_order=2**40)
    with pytest.raises(ValidationError):
        ReconcileDaysBody(action="shift", offset_days=10**9)


def test_ids_round_trip_as_uuid_objects_in_models():
    from uuid import UUID

    i = uuid4()
    assert ReorderDaysBody(day_ids=[str(i)]).day_ids == [i]
    assert isinstance(UpdateDayBody(active_option_id=str(i)).active_option_id, UUID)
