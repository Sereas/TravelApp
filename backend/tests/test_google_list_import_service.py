"""Tests for services/google_list_import.py — RED phase."""

from collections.abc import AsyncIterator
from dataclasses import dataclass
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest

from backend.app.services.google_list_import import (
    EnrichingItem,
    ImportComplete,
    ImportError,
    SavingStarted,
    ScrapingStarted,
    import_google_list_iter,
)

# ---------------------------------------------------------------------------
# Helpers / stubs
# ---------------------------------------------------------------------------


@dataclass
class _FakePlace:
    name: str | None
    latitude: float
    longitude: float
    note: str | None = None


@dataclass
class _FakeResolved:
    name: str
    place_id: str
    formatted_address: str | None
    latitude: float
    longitude: float
    first_photo_resource: str | None
    types: list


def _fake_resolved(name: str, place_id: str) -> _FakeResolved:
    return _FakeResolved(
        name=name,
        place_id=place_id,
        formatted_address=f"{name} Addr",
        latitude=48.0 + len(name),
        longitude=2.0 + len(name),
        first_photo_resource=None,
        types=["restaurant"],
    )


def _make_supabase(trip_id: str, existing_place_ids: list[str] | None = None):
    """Minimal supabase mock for import service tests."""
    existing = existing_place_ids or []
    inserted_rows: list[dict] = []

    class _LocTable:
        def __init__(self):
            self._trip_id = None
            self._is_insert = False
            self._rows: list[dict] = []

        def select(self, *_):
            return self

        def eq(self, key, val):
            if key == "trip_id":
                self._trip_id = str(val)
            return self

        def insert(self, rows):
            if isinstance(rows, list):
                self._rows = rows
            else:
                self._rows = [rows]
            self._is_insert = True
            return self

        def execute(self):
            if self._is_insert:
                out = []
                for r in self._rows:
                    row = dict(r)
                    row["location_id"] = str(uuid4())
                    inserted_rows.append(row)
                    out.append(row)
                return type("R", (), {"data": out})()
            # select google_place_id
            return type("R", (), {"data": [{"google_place_id": p} for p in existing]})()

    class _CacheTable:
        """Mock for place_detail_cache (always miss) and place_photos."""

        def select(self, *_):
            return self

        def eq(self, *_):
            return self

        def in_(self, *_):
            return self

        def upsert(self, *_, **__):
            return self

        def execute(self):
            return type("R", (), {"data": []})()

    class _SB:
        def table(self, name):
            if name == "locations":
                return _LocTable()
            return _CacheTable()

    return _SB(), inserted_rows


def _make_places_client(resolutions: dict[str, _FakeResolved]):
    """Fake google places client; keyed by place name.

    Mocks the split 2-call pattern:
    - search_place_id_by_text → returns place_id (str)
    - get_place_by_id → returns _FakeResolved
    """
    client = MagicMock()

    # name → place_id mapping
    _by_name = {name: r.place_id for name, r in resolutions.items()}
    _by_id = {r.place_id: r for r in resolutions.values()}

    def _id_search(name, **kwargs):
        if name in _by_name:
            return _by_name[name]
        raise ValueError(f"No mock for {name}")

    def _get_by_id(place_id, **kwargs):
        if place_id in _by_id:
            return _by_id[place_id]
        raise ValueError(f"No mock for place_id {place_id}")

    client.search_place_id_by_text.side_effect = _id_search
    client.search_place_id_nearby.side_effect = lambda lat, lng: None
    client.get_place_by_id.side_effect = _get_by_id
    client._is_coordinate_style_place_slug = lambda n: False

    return client


def _ok_reserve(endpoint: str) -> None:
    return None


async def _collect(gen: AsyncIterator) -> list:
    events = []
    async for event in gen:
        events.append(event)
    return events


# ---------------------------------------------------------------------------
# Tests
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_import_yields_scraping_started_first():
    """First event must always be ScrapingStarted."""
    trip_id = str(uuid4())
    user_id = str(uuid4())
    sb, _ = _make_supabase(trip_id)
    pc = _make_places_client({})

    async def _empty_extract(url):
        return []

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        MockScraper.return_value.extract_places = _empty_extract
        gen = import_google_list_iter(
            sb,
            pc,
            reserve=_ok_reserve,
            trip_id=trip_id,
            user_id=user_id,
            user_email=None,
            url="https://maps.google.com/x",
        )
        first = await gen.__anext__()
    assert isinstance(first, ScrapingStarted)


@pytest.mark.asyncio
async def test_import_happy_path_event_sequence():
    """Full happy path: scraping started/done, enriching per place, saving, complete."""
    trip_id = str(uuid4())
    user_id = str(uuid4())
    places = [
        _FakePlace("Louvre", 48.86, 2.33),
        _FakePlace("Eiffel Tower", 48.85, 2.29),
    ]
    resolutions = {
        "Louvre": _fake_resolved("Louvre Museum", "gp_louvre"),
        "Eiffel Tower": _fake_resolved("Eiffel Tower", "gp_eiffel"),
    }
    sb, inserted = _make_supabase(trip_id)
    pc = _make_places_client(resolutions)

    async def _fake_extract(url):
        return places

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        MockScraper.return_value.extract_places = _fake_extract
        events = await _collect(
            import_google_list_iter(
                sb,
                pc,
                reserve=_ok_reserve,
                trip_id=trip_id,
                user_id=user_id,
                user_email="u@test.com",
                url="https://maps.google.com/x",
            )
        )

    types = [type(e).__name__ for e in events]
    assert types[0] == "ScrapingStarted"
    assert types[1] == "ScrapingDone"
    # At least 2 EnrichingItem events
    enriching = [e for e in events if isinstance(e, EnrichingItem)]
    assert len(enriching) == 2
    saving = [e for e in events if isinstance(e, SavingStarted)]
    assert len(saving) == 1
    complete = [e for e in events if isinstance(e, ImportComplete)]
    assert len(complete) == 1
    assert complete[0].inserted  # at least one inserted
    # Both locations persisted to DB
    assert len(inserted) == 2


@pytest.mark.asyncio
async def test_import_deduplicates_existing_place_ids():
    """Places already in the trip must not be re-inserted."""
    trip_id = str(uuid4())
    user_id = str(uuid4())
    existing_gp = "gp_existing"
    places = [_FakePlace("Existing Place", 48.86, 2.33)]
    resolutions = {"Existing Place": _fake_resolved("Existing Place", existing_gp)}
    sb, inserted = _make_supabase(trip_id, existing_place_ids=[existing_gp])
    pc = _make_places_client(resolutions)

    async def _fake_extract(url):
        return places

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        MockScraper.return_value.extract_places = _fake_extract
        events = await _collect(
            import_google_list_iter(
                sb,
                pc,
                reserve=_ok_reserve,
                trip_id=trip_id,
                user_id=user_id,
                user_email=None,
                url="https://maps.google.com/x",
            )
        )

    complete = next(e for e in events if isinstance(e, ImportComplete))
    assert complete.inserted == []
    assert len(complete.skipped) == 1
    assert len(inserted) == 0


@pytest.mark.asyncio
async def test_import_yields_import_error_on_scrape_failure():
    """GoogleListParseError from scraper → ImportError event."""
    from backend.app.clients.google_places import GoogleListParseError

    trip_id = str(uuid4())
    sb, _ = _make_supabase(trip_id)
    pc = _make_places_client({})

    async def _fail_extract(url):
        raise GoogleListParseError("CAPTCHA blocked")

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        MockScraper.return_value.extract_places = _fail_extract
        events = await _collect(
            import_google_list_iter(
                sb,
                pc,
                reserve=_ok_reserve,
                trip_id=trip_id,
                user_id=str(uuid4()),
                user_email=None,
                url="https://maps.google.com/x",
            )
        )

    assert any(isinstance(e, ImportError) for e in events)
    assert not any(isinstance(e, ImportComplete) for e in events)


@pytest.mark.asyncio
async def test_import_single_batch_insert():
    """All new locations must go in ONE batch INSERT, not per-item inserts."""
    trip_id = str(uuid4())
    user_id = str(uuid4())
    places = [_FakePlace(f"Place {i}", float(i), float(i)) for i in range(4)]
    resolutions = {f"Place {i}": _fake_resolved(f"Place {i}", f"gp_{i}") for i in range(4)}
    insert_call_count = 0

    class _CountingLocTable:
        def __init__(self):
            self._rows = []
            self._is_insert = False

        def select(self, *_):
            return self

        def eq(self, *_):
            return self

        def insert(self, rows):
            nonlocal insert_call_count
            insert_call_count += 1
            self._rows = rows if isinstance(rows, list) else [rows]
            self._is_insert = True
            return self

        def execute(self):
            if self._is_insert:
                out = [dict(r, location_id=str(uuid4())) for r in self._rows]
                return type("R", (), {"data": out})()
            return type("R", (), {"data": []})()

    class _SB:
        def table(self, name):
            if name == "locations":
                return _CountingLocTable()
            return MagicMock(
                select=MagicMock(
                    return_value=MagicMock(
                        in_=MagicMock(
                            return_value=MagicMock(
                                execute=MagicMock(return_value=type("R", (), {"data": []})())
                            )
                        )
                    )
                )
            )

    pc = _make_places_client(resolutions)

    async def _fake_extract(url):
        return places

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        MockScraper.return_value.extract_places = _fake_extract
        await _collect(
            import_google_list_iter(
                _SB(),
                pc,
                reserve=_ok_reserve,
                trip_id=trip_id,
                user_id=user_id,
                user_email=None,
                url="https://maps.google.com/x",
            )
        )

    # Only one batch INSERT call (not 4)
    assert insert_call_count == 1


# ---------------------------------------------------------------------------
# A4: reserve-before-spend inside the import
# ---------------------------------------------------------------------------


def _run(sb, pc, places, reserve, trip_id=None):
    async def _fake_extract(url):
        return places

    async def _go():
        with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
            MockScraper.return_value.extract_places = _fake_extract
            return await _collect(
                import_google_list_iter(
                    sb,
                    pc,
                    reserve=reserve,
                    trip_id=trip_id or str(uuid4()),
                    user_id=str(uuid4()),
                    user_email=None,
                    url="https://maps.google.com/x",
                )
            )

    return _go()


@pytest.mark.asyncio
async def test_reserve_called_before_each_place_details_call():
    from unittest.mock import Mock

    places = [_FakePlace(f"P{i}", 1.0 + i, 2.0 + i) for i in range(2)]
    resolutions = {f"P{i}": _fake_resolved(f"P{i}", f"gp_{i}") for i in range(2)}
    sb, _ = _make_supabase("t")
    pc = _make_places_client(resolutions)
    manager = Mock()
    manager.reserve.side_effect = lambda ep: None
    original = pc.get_place_by_id.side_effect

    def tracked(pid, **kw):
        manager.details(pid)
        return original(pid, **kw)

    pc.get_place_by_id.side_effect = tracked
    await _run(sb, pc, places, manager.reserve)
    names = [c[0] for c in manager.mock_calls]
    assert names == ["reserve", "details", "reserve", "details"]
    assert all(c.args == ("list_import",) for c in manager.reserve.call_args_list)


@pytest.mark.asyncio
async def test_no_reserve_for_existing_or_cached_places():
    places = [_FakePlace("Existing", 1.0, 2.0), _FakePlace("Cached", 3.0, 4.0)]
    resolutions = {
        "Existing": _fake_resolved("Existing", "gp_existing"),
        "Cached": _fake_resolved("Cached", "gp_cached"),
    }
    sb, inserted = _make_supabase("t", existing_place_ids=["gp_existing"])
    pc = _make_places_client(resolutions)
    reserve = MagicMock()
    with patch(
        "backend.app.services.google_list_import.lookup_cached_place",
        side_effect=lambda _sb, pid: resolutions["Cached"] if pid == "gp_cached" else None,
    ):
        events = await _run(sb, pc, places, reserve)
    reserve.assert_not_called()
    pc.get_place_by_id.assert_not_called()
    assert len(inserted) == 1
    assert next(e for e in events if isinstance(e, ImportComplete)).quota_exhausted is False


@pytest.mark.asyncio
async def test_quota_exhausted_mid_import_still_saves_resolved_places():
    from fastapi import HTTPException

    places = [_FakePlace(f"P{i}", 1.0 + i, 2.0 + i) for i in range(3)]
    resolutions = {f"P{i}": _fake_resolved(f"P{i}", f"gp_{i}") for i in range(3)}
    sb, inserted = _make_supabase("t")
    pc = _make_places_client(resolutions)
    calls = {"n": 0}

    def reserve(endpoint):
        calls["n"] += 1
        if calls["n"] >= 2:
            raise HTTPException(status_code=429, detail="cap")

    events = await _run(sb, pc, places, reserve)

    complete = [e for e in events if isinstance(e, ImportComplete)]
    assert len(complete) == 1
    assert complete[0].quota_exhausted is True
    assert len(complete[0].inserted) == 1
    assert len(inserted) == 1
    assert any(isinstance(e, SavingStarted) for e in events)
    # Enrichment stopped: only one Place Details call, one enriching event.
    assert pc.get_place_by_id.call_count == 1
    assert len([e for e in events if isinstance(e, EnrichingItem)]) == 1
    assert not any(isinstance(e, ImportError) for e in events)
    assert calls["n"] == 2  # no further reservations after the refusal


@pytest.mark.asyncio
async def test_non_quota_http_error_from_reserve_propagates():
    from fastapi import HTTPException

    sb, _ = _make_supabase("t")
    pc = _make_places_client({"P": _fake_resolved("P", "gp_p")})

    def reserve(endpoint):
        raise HTTPException(status_code=503, detail="down")

    with pytest.raises(HTTPException):
        await _run(sb, pc, [_FakePlace("P", 1.0, 2.0)], reserve)


@pytest.mark.asyncio
async def test_photo_warm_reserves_place_photo_and_skips_fetch_when_refused():
    from fastapi import HTTPException

    resolved = _fake_resolved("P", "gp_p")
    resolved.first_photo_resource = "places/gp_p/photos/abc"
    sb, _inserted = _make_supabase("t")
    pc = _make_places_client({"P": resolved})
    seen: list[str] = []

    def reserve(endpoint):
        seen.append(endpoint)
        if endpoint == "place_photo":
            raise HTTPException(status_code=429, detail="photo cap")

    events = await _run(sb, pc, [_FakePlace("P", 1.0, 2.0)], reserve)
    assert seen == ["list_import", "place_photo"]
    pc.fetch_photo_bytes.assert_not_called()
    complete = next(e for e in events if isinstance(e, ImportComplete))
    assert len(complete.inserted) == 1  # place still saved


@pytest.mark.asyncio
async def test_import_complete_emits_list_import_finished(fake_posthog):
    """Analytics: counts, quota flag and duration; never the URL, names or email."""
    trip_id = str(uuid4())
    user_id = str(uuid4())
    places = [_FakePlace("Louvre", 48.86, 2.33), _FakePlace("Eiffel Tower", 48.85, 2.29)]
    resolutions = {
        "Louvre": _fake_resolved("Louvre Museum", "gp_louvre"),
        "Eiffel Tower": _fake_resolved("Eiffel Tower", "gp_eiffel"),
    }
    sb, _ = _make_supabase(trip_id, existing_place_ids=["gp_louvre"])
    pc = _make_places_client(resolutions)

    async def _fake_extract(url):
        return places

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        MockScraper.return_value.extract_places = _fake_extract
        await _collect(
            import_google_list_iter(
                sb,
                pc,
                reserve=_ok_reserve,
                trip_id=trip_id,
                user_id=user_id,
                user_email="secret@test.com",
                url="https://maps.app.goo.gl/SECRETLIST",
            )
        )

    (ev,) = [e for e in fake_posthog.events if e["event"] == "list_import_finished"]
    assert ev["distinct_id"] == user_id
    p = ev["properties"]
    assert p["scraped_count"] == 2
    assert p["imported_count"] == 1
    assert p["skipped_count"] == 1
    assert p["quota_exhausted"] is False
    assert p["trip_id"] == trip_id
    assert isinstance(p["duration_ms"], float)
    dump = repr(ev)
    assert "SECRETLIST" not in dump and "secret@test.com" not in dump and "Louvre" not in dump


@pytest.mark.asyncio
async def test_import_analytics_failure_does_not_break_import(fake_posthog):
    fake_posthog.raise_on_capture = True
    trip_id = str(uuid4())
    sb, _ = _make_supabase(trip_id)
    pc = _make_places_client({"A": _fake_resolved("A", "gp_a")})

    async def _fake_extract(url):
        return [_FakePlace("A", 1.0, 2.0)]

    with patch("backend.app.services.google_list_import.GoogleListScraper") as MockScraper:
        MockScraper.return_value.extract_places = _fake_extract
        events = await _collect(
            import_google_list_iter(
                sb,
                pc,
                reserve=_ok_reserve,
                trip_id=trip_id,
                user_id=str(uuid4()),
                user_email=None,
                url="https://maps.google.com/x",
            )
        )
    assert any(isinstance(e, ImportComplete) for e in events)
