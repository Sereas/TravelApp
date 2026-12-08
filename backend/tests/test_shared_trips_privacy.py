"""S2: the public share response is an allowlist; no booking/private data can leak."""

import json
import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app.db.supabase import get_supabase_client
from backend.app.main import app

MIGRATION = (
    Path(__file__).resolve().parents[2]
    / "supabase"
    / "migrations"
    / "20261208120000_shared_trip_public_projection.sql"
)

# Keys that must never appear anywhere in the public response.
FORBIDDEN_KEYS = {
    "booking",
    "booking_id",
    "booking_status",
    "booking_time",
    "booking_party_size",
    "booking_confirmation_code",
    "booking_booked_by_name",
    "booking_date_start",
    "booking_date_end",
    "booking_price_amount",
    "booking_price_currency",
    "requires_booking",
    "loc_requires_booking",
    "google_place_id",
    "confirmation_code",
    "booked_by_name",
    "booked_by_member_id",
    "party_size",
    "party_members",
    "price_amount",
    "price_currency",
    "booking_url",
    "created_by",
    "option_created_by",
    "added_by_email",
    "added_by_user_id",
    "user_id",
}

SENTINELS = [
    "SENTINEL-CONF-CODE-9X",
    "SENTINEL-BOOKER-NAME",
    "SENTINEL-PARTY-GUEST",
    "SENTINEL-PRICE-777.77",
    "SENTINEL-BOOKING-URL",
    "SENTINEL-PLACE-ID",
    "SENTINEL-CREATED-BY",
    "SENTINEL-EMAIL@example.com",
    "SENTINEL-REQUIRES",
    "SENTINEL-STATUS",
    "2031-03-03",  # booking date
    "23:59:58",  # booking time
]

LOC_ID = "11111111-1111-1111-1111-111111111111"
OL_ID = "22222222-2222-2222-2222-222222222222"
DAY_ID = "33333333-3333-3333-3333-333333333333"
OPT_ID = "44444444-4444-4444-4444-444444444444"

ALLOWED_LOCATION_KEYS = {
    "id",
    "name",
    "city",
    "address",
    "google_link",
    "category",
    "note",
    "working_hours",
    "useful_link",
    "latitude",
    "longitude",
    "image_url",
    "user_image_url",
    "user_image_crop",
    "attribution_name",
    "attribution_uri",
}


def _poisoned_payload() -> dict:
    private_location = {
        "id": LOC_ID,
        "name": "Eiffel Tower",
        "city": "Paris",
        "address": "Champ de Mars",
        "google_link": "https://maps.example/x",
        "category": "Viewpoint",
        "note": "Bring a jacket",
        "working_hours": "9-18",
        "useful_link": "https://example.com/tickets",
        "latitude": 48.85,
        "longitude": 2.29,
        "image_url": "https://img.example/p.jpg",
        "user_image_url": "https://img.example/u.jpg",
        "user_image_crop": {"x": 1, "y": 2, "zoom": 1.5},
        "attribution_name": "Photographer",
        "attribution_uri": "https://example.com/attr",
        # --- private, must be dropped ---
        "requires_booking": "SENTINEL-REQUIRES",
        "google_place_id": "SENTINEL-PLACE-ID",
        "created_by": "SENTINEL-CREATED-BY",
        "added_by_email": "SENTINEL-EMAIL@example.com",
        "booking_status": "SENTINEL-STATUS",
        "booking_time": "23:59:58",
        "booking_date_start": "2031-03-03",
        "booking_date_end": "2031-03-04",
        "booking_confirmation_code": "SENTINEL-CONF-CODE-9X",
        "booking_booked_by_name": "SENTINEL-BOOKER-NAME",
        "booked_by_member_id": "SENTINEL-BOOKER-NAME",
        "party_members": [{"name": "SENTINEL-PARTY-GUEST"}],
        "booking_party_size": 4,
        "booking_price_amount": "SENTINEL-PRICE-777.77",
        "booking_price_currency": "EUR",
        "booking_url": "SENTINEL-BOOKING-URL",
        "booking": {"confirmation_code": "SENTINEL-CONF-CODE-9X"},
    }
    row = {
        "day_id": DAY_ID,
        "day_date": "2026-06-01",
        "day_sort_order": 0,
        "day_created_at": "2026-01-01T00:00:00+00:00",
        "day_active_option_id": OPT_ID,
        "option_id": OPT_ID,
        "option_index": 1,
        "option_starting_city": "Paris",
        "option_ending_city": "Paris",
        "option_created_by": "SENTINEL-CREATED-BY",
        "option_created_at": "2026-01-01T00:00:00+00:00",
        "ol_id": OL_ID,
        "location_id": LOC_ID,
        "ol_sort_order": 0,
        "time_period": "morning",
        "loc_name": "Eiffel Tower",
        "loc_city": "Paris",
        "loc_address": "Champ de Mars",
        "loc_google_link": "https://maps.example/x",
        "loc_category": "Viewpoint",
        "loc_note": "Bring a jacket",
        "loc_working_hours": "9-18",
        "loc_useful_link": "https://example.com/tickets",
        "loc_latitude": 48.85,
        "loc_longitude": 2.29,
        "loc_photo_url": "https://img.example/p.jpg",
        "loc_user_image_url": "https://img.example/u.jpg",
        "loc_user_image_crop": {"x": 1, "y": 2, "zoom": 1.5},
        "loc_attribution_name": "Photographer",
        "loc_attribution_uri": "https://example.com/attr",
        # --- private, must be dropped ---
        "loc_requires_booking": "SENTINEL-REQUIRES",
        "loc_google_place_id": "SENTINEL-PLACE-ID",
        "booking_id": "SENTINEL-STATUS",
        "booking_status": "SENTINEL-STATUS",
        "booking_time": "23:59:58",
        "booking_party_size": 4,
        "booking_confirmation_code": "SENTINEL-CONF-CODE-9X",
        "booking_booked_by_name": "SENTINEL-BOOKER-NAME",
        "booking_date_start": "2031-03-03",
        "booking_date_end": "2031-03-04",
        "booking_price_amount": "SENTINEL-PRICE-777.77",
        "booking_price_currency": "EUR",
    }
    return {
        "trip": {
            "trip_name": "Paris Trip",
            "start_date": "2026-06-01",
            "end_date": "2026-06-10",
            "user_id": "SENTINEL-EMAIL@example.com",
        },
        "locations": [private_location],
        "itinerary_rows": [row],
    }


class _Res:
    def __init__(self, data):
        self.data = data

    def execute(self):
        return self


class _Sb:
    def __init__(self, shared):
        self.shared = shared
        self.rpc_calls: list[str] = []

    def rpc(self, name, params=None):
        self.rpc_calls.append(name)
        if name == "get_shared_trip_data":
            return _Res(self.shared)
        if name == "get_itinerary_routes":
            return _Res(
                [
                    {
                        "route_id": "55555555-5555-5555-5555-555555555555",
                        "option_id": OPT_ID,
                        "label": "Walk",
                        "transport_mode": "walk",
                        "duration_seconds": 600,
                        "distance_meters": 800,
                        "sort_order": 0,
                        "stop_option_location_ids": [OL_ID],
                        "segments": [],
                    }
                ]
            )
        return _Res(None)

    def table(self, name):
        raise AssertionError(f"unexpected table access: {name}")


@pytest.fixture
def shared_get(client: TestClient):
    def _get(payload):
        sb = _Sb(payload)
        app.dependency_overrides[get_supabase_client] = lambda: sb
        try:
            return client.get("/api/v1/shared/tok"), sb
        finally:
            app.dependency_overrides.clear()

    return _get


def _walk(node, keys: set, strings: list):
    if isinstance(node, dict):
        for k, v in node.items():
            keys.add(k)
            _walk(v, keys, strings)
    elif isinstance(node, list):
        for v in node:
            _walk(v, keys, strings)
    elif isinstance(node, str):
        strings.append(node)


def test_no_private_key_or_sentinel_anywhere_in_response(shared_get):
    r, _ = shared_get(_poisoned_payload())
    assert r.status_code == 200
    body = r.json()
    keys: set = set()
    strings: list = []
    _walk(body, keys, strings)
    assert not (keys & FORBIDDEN_KEYS), keys & FORBIDDEN_KEYS
    raw = json.dumps(body)
    for s in SENTINELS:
        assert s not in raw, s


def test_location_has_exact_allowed_keys(shared_get):
    r, _ = shared_get(_poisoned_payload())
    body = r.json()
    assert set(body["locations"][0].keys()) <= ALLOWED_LOCATION_KEYS
    stop = body["itinerary"]["days"][0]["options"][0]["locations"][0]
    assert set(stop["location"].keys()) <= ALLOWED_LOCATION_KEYS
    assert set(stop.keys()) == {"id", "location_id", "sort_order", "time_period", "location"}


def test_notes_and_user_images_come_through(shared_get):
    r, _ = shared_get(_poisoned_payload())
    body = r.json()
    for loc in (
        body["locations"][0],
        body["itinerary"]["days"][0]["options"][0]["locations"][0]["location"],
    ):
        assert loc["note"] == "Bring a jacket"
        assert loc["user_image_url"] == "https://img.example/u.jpg"
        assert loc["user_image_crop"] == {"x": 1, "y": 2, "zoom": 1.5}
        assert loc["image_url"] == "https://img.example/p.jpg"


def test_none_values_are_omitted(shared_get):
    payload = _poisoned_payload()
    payload["locations"][0]["note"] = None
    r, _ = shared_get(payload)
    assert "note" not in r.json()["locations"][0]


def test_routes_still_attached_and_round_trips_unchanged(shared_get):
    r, sb = shared_get(_poisoned_payload())
    opt = r.json()["itinerary"]["days"][0]["options"][0]
    assert opt["routes"][0]["transport_mode"] == "walk"
    assert "created_by" not in opt
    assert sb.rpc_calls == ["get_shared_trip_data", "get_itinerary_routes"]


def test_empty_itinerary(shared_get):
    payload = _poisoned_payload()
    payload["itinerary_rows"] = []
    r, sb = shared_get(payload)
    assert r.json()["itinerary"] == {"days": []}
    assert sb.rpc_calls == ["get_shared_trip_data"]


def test_unknown_token_404(shared_get):
    r, _ = shared_get(None)
    assert r.status_code == 404


def test_public_models_have_no_booking_fields():
    from backend.app.models import schemas

    for name in (
        "PublicLocationSummary",
        "PublicItineraryOptionLocation",
        "PublicItineraryOption",
        "PublicItineraryDay",
        "PublicItineraryResponse",
        "SharedTripResponse",
    ):
        fields = set(getattr(schemas, name).model_fields)
        assert not any("booking" in f or "party" in f or "price" in f for f in fields), name
        assert not (fields & {"google_place_id", "created_by", "added_by_email"}), name
    assert not hasattr(schemas, "SharedLocationSummary")


# ---------------------------------------------------------------------------
# Static checks of the SQL migration
# ---------------------------------------------------------------------------


def _function_body() -> str:
    sql = MIGRATION.read_text()
    body = re.search(r"\$\$(.*)\$\$", sql, re.S)
    assert body, "function body not found"
    # strip -- comments
    return re.sub(r"--[^\n]*", "", body.group(1))


def test_migration_body_never_mentions_private_columns():
    body = _function_body()
    for token in ("confirmation_code", "booked_by", "party_", "price_", "booking_url"):
        assert token not in body, token
    # google_place_id may only appear in the photo JOIN condition, never projected.
    stripped = re.sub(r"ON\s+pp\.google_place_id\s*=\s*l\.google_place_id", "", body, flags=re.I)
    assert "google_place_id" not in stripped
    for forbidden in ("created_by", "added_by", "user_id"):
        assert forbidden not in body, forbidden


def test_migration_declares_owner_constants_and_keeps_token_validation():
    body = _function_body()
    assert re.search(r"c_notes\s+CONSTANT\s+boolean\s*:=\s*true", body, re.I)
    assert re.search(r"c_user_images\s+CONSTANT\s+boolean\s*:=\s*true", body, re.I)
    assert re.search(r"c_booking_status\s+CONSTANT\s+boolean\s*:=\s*false", body, re.I)
    assert re.search(r"c_booking_when\s+CONSTANT\s+boolean\s*:=\s*false", body, re.I)
    assert "ts.is_active = true" in body
    assert "ts.expires_at IS NULL OR ts.expires_at > now()" in body


def test_migration_is_stable_and_invoker():
    sql = re.sub(r"--[^\n]*", "", MIGRATION.read_text())
    assert re.search(r"\bSTABLE\b", sql)
    assert not re.search(r"SECURITY\s+DEFINER", sql, re.I)
    assert "SELECT *" not in sql.upper()
