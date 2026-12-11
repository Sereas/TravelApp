"""route_calc_finished analytics event emitted by route_calculation.

Analytics is disabled in tests, so ``capture_event`` is patched and inspected.
Reuses the Supabase mock and factories of the concurrency tests.
"""

from __future__ import annotations

from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest

from backend.app.services import route_calculation as rc
from backend.tests.test_route_calculation_concurrency import (
    ROUTE_ID,
    USER_ID,
    _cache_row_for_segment,
    _make_leg,
    _make_stops_and_ols,
    _SupabaseMock,
)

TRIP_ID = str(uuid4())
EVENT = "route_calc_finished"


@pytest.fixture(autouse=True)
def _guard_allows(monkeypatch):
    monkeypatch.setattr(rc.google_guard, "reserve_google_quota", MagicMock(), raising=False)
    monkeypatch.setattr(rc.google_guard, "ensure_google_allowed", MagicMock())


@pytest.fixture
def capture():
    with patch.object(rc.analytics, "capture_event") as cap:
        yield cap


def _events(capture) -> list[tuple]:
    return [c for c in capture.call_args_list if c.args and c.args[0] == EVENT]


async def _run(sb, google_client, **kw):
    return await rc.get_route_with_fresh_segments(
        sb,
        ROUTE_ID,
        transport_mode=kw.pop("transport_mode", "walk"),
        force_refresh=kw.pop("force_refresh", False),
        google_routes_client=google_client,
        user_id=USER_ID,
        trip_id=TRIP_ID,
        **kw,
    )


@pytest.mark.asyncio
async def test_all_legs_computed_is_ok(capture):
    stop_rows, ol_rows = _make_stops_and_ols()
    google = MagicMock()
    google.compute_leg.return_value = _make_leg()

    await _run(_SupabaseMock(stop_rows, ol_rows), google)

    (call,) = _events(capture)
    assert call.args[1] == USER_ID
    props = call.args[2]
    assert props["trip_id"] == TRIP_ID
    assert props["transport_mode"] == "walk"
    assert props["leg_count"] == 3
    assert props["legs_computed"] == 3
    assert props["legs_cached"] == 0
    assert props["legs_failed"] == 0
    assert props["outcome"] == "ok"
    assert isinstance(props["duration_ms"], (int, float))
    assert props["duration_ms"] >= 0


@pytest.mark.asyncio
async def test_mixed_cached_and_computed_counts(capture):
    stop_rows, ol_rows = _make_stops_and_ols()
    cached = [_cache_row_for_segment(0), _cache_row_for_segment(1)]
    sb = _SupabaseMock(stop_rows, ol_rows, cache_rows_by_key={r["cache_key"]: r for r in cached})
    google = MagicMock()
    google.compute_leg.return_value = _make_leg()

    await _run(sb, google)

    (call,) = _events(capture)
    props = call.args[2]
    assert (props["legs_computed"], props["legs_cached"], props["legs_failed"]) == (1, 2, 0)
    assert props["outcome"] == "ok"


@pytest.mark.asyncio
async def test_pure_cache_read_emits_nothing(capture):
    stop_rows, ol_rows = _make_stops_and_ols()
    cached = [_cache_row_for_segment(i) for i in range(3)]
    sb = _SupabaseMock(stop_rows, ol_rows, cache_rows_by_key={r["cache_key"]: r for r in cached})

    await _run(sb, MagicMock())

    assert _events(capture) == []


@pytest.mark.asyncio
async def test_fewer_than_two_stops_emits_nothing(capture):
    stop_rows, ol_rows = _make_stops_and_ols()
    sb = _SupabaseMock(stop_rows[:1], ol_rows)

    await _run(sb, MagicMock())

    assert _events(capture) == []


@pytest.mark.asyncio
async def test_one_failed_leg_is_partial(capture):
    stop_rows, ol_rows = _make_stops_and_ols()
    calls = {"n": 0}

    def flaky(*a):
        calls["n"] += 1
        if calls["n"] == 2:
            raise ValueError("boom")
        return _make_leg()

    google = MagicMock()
    google.compute_leg.side_effect = flaky

    await _run(_SupabaseMock(stop_rows, ol_rows), google)

    props = _events(capture)[0].args[2]
    assert (props["legs_computed"], props["legs_failed"]) == (2, 1)
    assert props["outcome"] == "partial"


@pytest.mark.asyncio
async def test_every_leg_no_route_is_no_route(capture):
    stop_rows, ol_rows = _make_stops_and_ols()
    google = MagicMock()
    google.compute_leg.side_effect = RuntimeError("no routes found")

    await _run(_SupabaseMock(stop_rows, ol_rows), google)

    props = _events(capture)[0].args[2]
    assert (props["legs_computed"], props["legs_failed"]) == (0, 3)
    assert props["outcome"] == "no_route"


@pytest.mark.asyncio
async def test_every_leg_failing_otherwise_is_error(capture):
    stop_rows, ol_rows = _make_stops_and_ols()
    google = MagicMock()
    google.compute_leg.side_effect = ValueError("boom")

    await _run(_SupabaseMock(stop_rows, ol_rows), google)

    props = _events(capture)[0].args[2]
    assert props["legs_failed"] == 3
    assert props["outcome"] == "error"


@pytest.mark.asyncio
async def test_google_not_configured_is_error(capture):
    stop_rows, ol_rows = _make_stops_and_ols()

    await _run(_SupabaseMock(stop_rows, ol_rows), None)

    props = _events(capture)[0].args[2]
    assert props["legs_failed"] == 3
    assert props["outcome"] == "error"


@pytest.mark.asyncio
async def test_quota_refusal_is_reported_and_counts_failed(monkeypatch, capture):
    from fastapi import HTTPException

    def deny(*a, **k):
        raise HTTPException(status_code=429, detail="cap")

    monkeypatch.setattr(rc.google_guard, "reserve_google_quota", deny, raising=False)
    stop_rows, ol_rows = _make_stops_and_ols()
    cached = [_cache_row_for_segment(0)]
    sb = _SupabaseMock(stop_rows, ol_rows, cache_rows_by_key={r["cache_key"]: r for r in cached})
    google = MagicMock()

    await _run(sb, google)

    props = _events(capture)[0].args[2]
    assert props["outcome"] == "quota_refused"
    assert (props["legs_computed"], props["legs_cached"], props["legs_failed"]) == (0, 1, 2)
    google.compute_leg.assert_not_called()


@pytest.mark.asyncio
async def test_no_pii_in_properties(capture):
    stop_rows, ol_rows = _make_stops_and_ols()
    google = MagicMock()
    google.compute_leg.return_value = _make_leg()

    await _run(_SupabaseMock(stop_rows, ol_rows), google)

    props = _events(capture)[0].args[2]
    assert set(props) == {
        "trip_id",
        "transport_mode",
        "leg_count",
        "legs_computed",
        "legs_cached",
        "legs_failed",
        "google_calls",
        "outcome",
        "duration_ms",
    }


@pytest.mark.asyncio
async def test_analytics_failure_never_breaks_the_calculation():
    stop_rows, ol_rows = _make_stops_and_ols()
    google = MagicMock()
    google.compute_leg.return_value = _make_leg()

    with patch.object(rc.analytics, "capture_event", side_effect=RuntimeError("down")):
        result = await _run(_SupabaseMock(stop_rows, ol_rows), google)

    assert result.route_status == "ok"


@pytest.mark.asyncio
async def test_trip_id_is_optional_for_existing_callers(capture):
    stop_rows, ol_rows = _make_stops_and_ols()
    google = MagicMock()
    google.compute_leg.return_value = _make_leg()

    await rc.get_route_with_fresh_segments(
        _SupabaseMock(stop_rows, ol_rows),
        ROUTE_ID,
        transport_mode="walk",
        google_routes_client=google,
        user_id=USER_ID,
    )

    assert _events(capture)[0].args[2]["trip_id"] is None


@pytest.mark.asyncio
async def test_google_calls_counts_billable_calls_not_legs(capture):
    stop_rows, ol_rows = _make_stops_and_ols()
    cached = [_cache_row_for_segment(0)]
    sb = _SupabaseMock(stop_rows, ol_rows, cache_rows_by_key={r["cache_key"]: r for r in cached})
    google = MagicMock()
    google.compute_leg.return_value = _make_leg()

    await _run(sb, google)

    props = _events(capture)[0].args[2]
    assert props["google_calls"] == google.compute_leg.call_count == 2
    assert props["legs_computed"] == 2


@pytest.mark.asyncio
async def test_google_calls_is_zero_when_refused_or_unconfigured(monkeypatch, capture):
    from fastapi import HTTPException

    stop_rows, ol_rows = _make_stops_and_ols()
    await _run(_SupabaseMock(stop_rows, ol_rows), None)
    assert _events(capture)[0].args[2]["google_calls"] == 0

    capture.reset_mock()

    def deny(*a, **k):
        raise HTTPException(status_code=429, detail="cap")

    monkeypatch.setattr(rc.google_guard, "reserve_google_quota", deny, raising=False)
    google = MagicMock()
    await _run(_SupabaseMock(stop_rows, ol_rows), google)
    assert _events(capture)[0].args[2]["google_calls"] == 0
    google.compute_leg.assert_not_called()
