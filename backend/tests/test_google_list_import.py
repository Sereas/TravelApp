"""Tests for POST /api/v1/trips/{trip_id}/locations/import-google-list."""

from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from backend.app.clients.google_list_scraper import ScrapedPlace
from backend.app.clients.google_places import (
    GoogleListParseError,
    PlaceResolution,
)
from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import (
    get_current_user_email,
    get_current_user_id,
    get_google_places_client_optional,
)
from backend.app.main import app

TRIP_ID = str(uuid4())
USER_ID = uuid4()
USER_EMAIL = "test@example.com"


def _make_resolution(place_id: str, name: str) -> PlaceResolution:
    return PlaceResolution(
        place_id=place_id,
        name=name,
        formatted_address="123 Test St, Paris, France",
        latitude=48.86,
        longitude=2.34,
        types=["restaurant"],
        first_photo_resource=None,
    )


def _mock_supabase(existing_place_ids: list[str] | None = None):
    """Build a mock Supabase client with trip ownership + existing locations + cache."""
    sb = MagicMock()

    trip_row = {"trip_id": TRIP_ID, "user_id": str(USER_ID)}

    def _table(name):
        t = MagicMock()
        if name == "trips":
            t.select.return_value.eq.return_value.eq.return_value.execute.return_value = MagicMock(
                data=[trip_row]
            )
        elif name == "locations":
            rows = [{"google_place_id": pid} for pid in (existing_place_ids or [])]
            select_mock = MagicMock()
            select_mock.eq.return_value.execute.return_value = MagicMock(data=rows)
            t.select.return_value = select_mock

            def _insert(data):
                m = MagicMock()
                m.execute.return_value = MagicMock(data=data)
                return m

            t.insert.side_effect = _insert
        elif name == "place_detail_cache":
            # Cache lookups always miss (no cached places in tests)
            t.select.return_value.eq.return_value.execute.return_value = MagicMock(data=[])
            # Cache writes succeed
            t.upsert.return_value.execute.return_value = MagicMock(data=[{}])
        return t

    sb.table.side_effect = _table

    def _rpc(name, params):
        if name in ("verify_member_access", "verify_resource_chain"):
            m = MagicMock()
            m.execute.return_value = MagicMock(data="owner")
            return m
        if name == "reserve_google_usage":
            m = MagicMock()
            m.execute.return_value = MagicMock(data="ok")
            return m
        m = MagicMock()
        m.execute.return_value = MagicMock(data=None)
        return m

    sb.rpc.side_effect = _rpc
    return sb


@pytest.fixture
def client():
    return TestClient(app)


def _setup_overrides(supabase, places_client=None):
    async def override_user():
        return USER_ID

    async def override_email():
        return USER_EMAIL

    app.dependency_overrides[get_current_user_id] = override_user
    app.dependency_overrides[get_current_user_email] = override_email
    app.dependency_overrides[get_supabase_client] = lambda: supabase
    if places_client is not None:
        app.dependency_overrides[get_google_places_client_optional] = lambda: places_client


def test_import_happy_path_mix_of_new_and_existing(client: TestClient):
    """Happy path: 3 places scraped, 1 already exists, 2 imported."""
    sb = _mock_supabase(existing_place_ids=["existing_place_1"])

    scraped = [
        ScrapedPlace(name="Place A", latitude=1.28, longitude=103.85),
        ScrapedPlace(name="Place B", latitude=1.29, longitude=103.86),
        ScrapedPlace(name="Place C", latitude=1.30, longitude=103.87),
    ]

    def fake_id_search(text, *, latitude=None, longitude=None, radius_m=None):
        if "Place A" in text:
            return "existing_place_1"
        if "Place B" in text:
            return "new_place_2"
        return "new_place_3"

    def fake_get_by_id(place_id, **kw):
        names = {"new_place_2": "Place B", "new_place_3": "Place C"}
        return _make_resolution(place_id, names.get(place_id, "Unknown"))

    mock_client = MagicMock()
    mock_client.search_place_id_by_text.side_effect = fake_id_search
    mock_client.get_place_by_id.side_effect = fake_get_by_id
    _setup_overrides(sb, places_client=mock_client)

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        scraper_instance = MockScraper.return_value
        scraper_instance.extract_places = AsyncMock(return_value=scraped)

        try:
            r = client.post(
                f"/api/v1/trips/{TRIP_ID}/locations/import-google-list",
                json={"google_list_url": "https://maps.app.goo.gl/abc123"},
            )
            assert r.status_code == 200
            data = r.json()
            assert data["imported_count"] == 2
            assert data["existing_count"] == 1
            assert data["failed_count"] == 0
            assert len(data["imported"]) == 2
            assert len(data["existing"]) == 1
        finally:
            app.dependency_overrides.clear()


def test_import_all_duplicates(client: TestClient):
    """All scraped places already exist in the trip."""
    sb = _mock_supabase(existing_place_ids=["p1", "p2"])

    scraped = [
        ScrapedPlace(name="Place A", latitude=1.28, longitude=103.85),
        ScrapedPlace(name="Place B", latitude=1.29, longitude=103.86),
    ]

    def fake_id_search(text, *, latitude=None, longitude=None, radius_m=None):
        if "Place A" in text:
            return "p1"
        return "p2"

    mock_client = MagicMock()
    mock_client.search_place_id_by_text.side_effect = fake_id_search
    _setup_overrides(sb, places_client=mock_client)

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        scraper_instance = MockScraper.return_value
        scraper_instance.extract_places = AsyncMock(return_value=scraped)

        try:
            r = client.post(
                f"/api/v1/trips/{TRIP_ID}/locations/import-google-list",
                json={"google_list_url": "https://maps.app.goo.gl/abc"},
            )
            assert r.status_code == 200
            data = r.json()
            assert data["imported_count"] == 0
            assert data["existing_count"] == 2
            assert data["failed_count"] == 0
        finally:
            app.dependency_overrides.clear()


def test_import_partial_resolve_failures(client: TestClient):
    """Some places fail to resolve — they show up as failed, rest still imported."""
    sb = _mock_supabase()

    scraped = [
        ScrapedPlace(name="Good Place", latitude=1.28, longitude=103.85),
        ScrapedPlace(name="Bad Place", latitude=1.29, longitude=103.86),
    ]

    def fake_id_search(text, *, latitude=None, longitude=None, radius_m=None):
        if "Bad" in text:
            raise RuntimeError("Places search returned no candidates")
        return "good_place"

    mock_client = MagicMock()
    mock_client.search_place_id_by_text.side_effect = fake_id_search
    mock_client.search_place_id_nearby.side_effect = RuntimeError("Nearby search also failed")
    mock_client.get_place_by_id.return_value = _make_resolution("good_place", "Good Place")
    _setup_overrides(sb, places_client=mock_client)

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        scraper_instance = MockScraper.return_value
        scraper_instance.extract_places = AsyncMock(return_value=scraped)

        try:
            r = client.post(
                f"/api/v1/trips/{TRIP_ID}/locations/import-google-list",
                json={"google_list_url": "https://maps.app.goo.gl/abc"},
            )
            assert r.status_code == 200
            data = r.json()
            assert data["imported_count"] == 1
            assert data["failed_count"] == 1
            assert "Places API lookup failed" in data["failed"][0]["detail"]
        finally:
            app.dependency_overrides.clear()


def test_import_scraper_captcha_error(client: TestClient):
    """Scraper raises CAPTCHA error → 400."""
    sb = _mock_supabase()
    _setup_overrides(sb, places_client=MagicMock())

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        scraper_instance = MockScraper.return_value
        scraper_instance.extract_places = AsyncMock(
            side_effect=GoogleListParseError("Google returned a CAPTCHA")
        )

        try:
            r = client.post(
                f"/api/v1/trips/{TRIP_ID}/locations/import-google-list",
                json={"google_list_url": "https://maps.app.goo.gl/abc"},
            )
            assert r.status_code == 400
            # CAPTCHA errors are sanitized to a user-friendly technical-difficulties message.
            detail = r.json()["detail"]
            assert "technical difficulties" in detail or "Failed to parse" in detail
        finally:
            app.dependency_overrides.clear()


def test_import_passes_notes_to_db(client: TestClient):
    """User notes from the Google list are stored in the location note field."""
    _inserted_rows = []
    sb = _mock_supabase()

    # Patch the locations table insert to capture rows
    _orig_table = sb.table.side_effect

    def _table_with_capture(name):
        t = _orig_table(name)
        if name == "locations":

            def _capturing_insert(data):
                _inserted_rows.extend(data)
                m = MagicMock()
                m.execute.return_value = MagicMock(data=data)
                return m

            t.insert.side_effect = _capturing_insert
        return t

    sb.table.side_effect = _table_with_capture

    scraped = [
        ScrapedPlace(name="Café Pierre", latitude=48.86, longitude=2.34, note="Best macarons"),
        ScrapedPlace(name="No Note Place", latitude=48.87, longitude=2.35),
    ]

    def fake_id_search(text, *, latitude=None, longitude=None, radius_m=None):
        if "Pierre" in text:
            return "place_1"
        return "place_2"

    def fake_get_by_id(place_id, **kw):
        names = {"place_1": "Café Pierre Hermé", "place_2": "No Note Place"}
        return _make_resolution(place_id, names.get(place_id, "Unknown"))

    mock_client = MagicMock()
    mock_client.search_place_id_by_text.side_effect = fake_id_search
    mock_client.get_place_by_id.side_effect = fake_get_by_id
    _setup_overrides(sb, places_client=mock_client)

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        scraper_instance = MockScraper.return_value
        scraper_instance.extract_places = AsyncMock(return_value=scraped)

        try:
            r = client.post(
                f"/api/v1/trips/{TRIP_ID}/locations/import-google-list",
                json={"google_list_url": "https://maps.app.goo.gl/abc"},
            )
            assert r.status_code == 200
            assert r.json()["imported_count"] == 2

            # Verify that the rows passed to .insert() contain the note field.
            # The mock creates fresh objects per sb.table() call, so we
            # capture insert args via the side_effect recorder instead.
            inserted_rows = _inserted_rows
            assert inserted_rows[0]["note"] == "Best macarons"
            assert inserted_rows[1]["note"] is None
        finally:
            app.dependency_overrides.clear()


def test_import_deduplicates_within_batch(client: TestClient):
    """If two scraped places resolve to the same place_id, only import once."""
    sb = _mock_supabase()

    scraped = [
        ScrapedPlace(name="Same Place", latitude=1.28, longitude=103.85),
        ScrapedPlace(name="Same Place Again", latitude=1.28, longitude=103.85),
    ]

    mock_client = MagicMock()
    mock_client.search_place_id_by_text.return_value = "same_id"
    mock_client.get_place_by_id.return_value = _make_resolution("same_id", "Same Place")
    _setup_overrides(sb, places_client=mock_client)

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        scraper_instance = MockScraper.return_value
        scraper_instance.extract_places = AsyncMock(return_value=scraped)

        try:
            r = client.post(
                f"/api/v1/trips/{TRIP_ID}/locations/import-google-list",
                json={"google_list_url": "https://maps.app.goo.gl/abc"},
            )
            assert r.status_code == 200
            data = r.json()
            assert data["imported_count"] == 1
            assert data["existing_count"] == 1  # second place deduped
        finally:
            app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# A4: the plain endpoint has the same cost protection as the stream
# ---------------------------------------------------------------------------

PLAIN_URL = f"/api/v1/trips/{TRIP_ID}/locations/import-google-list"
PLAIN_BODY = {"google_list_url": "https://maps.app.goo.gl/abc"}


def test_plain_import_blocked_by_kill_switch(client: TestClient, monkeypatch):
    from backend.app.core.config import get_settings

    monkeypatch.setenv("GOOGLE_LIST_IMPORT_DISABLED", "true")
    get_settings.cache_clear()
    places = MagicMock()
    _setup_overrides(_mock_supabase(), places_client=places)
    try:
        with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
            MockScraper.return_value.extract_places = AsyncMock(return_value=[])
            r = client.post(PLAIN_URL, json=PLAIN_BODY)
            assert r.status_code == 503
            MockScraper.return_value.extract_places.assert_not_called()
        places.search_place_id_by_text.assert_not_called()
    finally:
        app.dependency_overrides.clear()
        get_settings.cache_clear()


def test_plain_import_quota_refusal_saves_resolved_and_flags_exhausted(client: TestClient):
    sb = _mock_supabase()
    outcomes = iter(["ok", "user_cap", "user_cap"])
    original_rpc = sb.rpc.side_effect

    def rpc(name, params=None):
        if name == "reserve_google_usage":
            m = MagicMock()
            m.execute.return_value = MagicMock(data=next(outcomes))
            return m
        return original_rpc(name, params)

    sb.rpc.side_effect = rpc
    scraped = [
        ScrapedPlace(name=f"Place {c}", latitude=1.0 + i, longitude=2.0 + i)
        for i, c in enumerate("ABC")
    ]
    mock_client = MagicMock()
    mock_client.search_place_id_by_text.side_effect = lambda text, **kw: "id_" + text[-1]
    mock_client.get_place_by_id.side_effect = lambda pid, **kw: _make_resolution(
        pid, f"Place {pid[-1]}"
    )
    _setup_overrides(sb, places_client=mock_client)
    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        MockScraper.return_value.extract_places = AsyncMock(return_value=scraped)
        try:
            r = client.post(PLAIN_URL, json=PLAIN_BODY)
            assert r.status_code == 200
            data = r.json()
            assert data["imported_count"] == 1
            assert data["quota_exhausted"] is True
            assert mock_client.get_place_by_id.call_count == 1
        finally:
            app.dependency_overrides.clear()
