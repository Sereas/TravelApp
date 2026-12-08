"""Tests for PATCH update route endpoint."""

from uuid import uuid4

from fastapi.testclient import TestClient

from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_id
from backend.app.main import app


def _setup_with_route(mock_supabase_trips_and_days, mock_user_id):
    """Setup a trip with a day, option, and route for update tests."""
    days_store, trips_store, MockSupabase = mock_supabase_trips_and_days
    trip_id = str(uuid4())
    mock_sb = MockSupabase({trip_id: str(mock_user_id)}, mock_user_id)
    trips_store.append(
        {
            "trip_id": trip_id,
            "user_id": str(mock_user_id),
            "trip_name": "Trip",
            "start_date": None,
            "end_date": None,
        }
    )
    day_id = str(uuid4())
    days_store.append(
        {
            "day_id": day_id,
            "trip_id": trip_id,
            "date": "2025-06-01",
            "sort_order": 0,
            "created_at": "2025-01-01T12:00:00Z",
        }
    )
    option_id = str(uuid4())
    mock_sb._options_store.append(
        {
            "option_id": option_id,
            "day_id": day_id,
            "option_index": 1,
            "starting_city": None,
            "ending_city": None,
            "created_by": None,
            "created_at": "2025-01-01T12:00:00Z",
        }
    )
    loc1 = str(uuid4())
    loc2 = str(uuid4())
    loc3 = str(uuid4())
    for lid in (loc1, loc2, loc3):
        mock_sb._locations_store.append(
            {
                "location_id": lid,
                "trip_id": trip_id,
                "name": f"Loc-{lid[:4]}",
                "address": None,
                "google_link": None,
                "note": None,
                "city": "Paris",
                "working_hours": None,
                "requires_booking": None,
                "category": None,
            }
        )

    route_id = str(uuid4())

    # Pre-populate the routes RPC store with a route (used by itinerary tree)
    mock_sb._routes_rpc_store.append(
        {
            "route_id": route_id,
            "option_id": option_id,
            "label": None,
            "transport_mode": "walk",
            "duration_seconds": 600,
            "distance_meters": 1000,
            "sort_order": 0,
            "stop_option_location_ids": [loc1, loc2],
            "segments": [],
        }
    )

    return trip_id, day_id, option_id, route_id, loc1, loc2, loc3, mock_sb


def test_update_route_changes_stops(
    client: TestClient,
    mock_user_id,
    mock_supabase_trips_and_days,
):
    """PATCH with new option_location_ids returns pending status."""
    trip_id, day_id, option_id, route_id, loc1, loc2, loc3, mock_sb = _setup_with_route(
        mock_supabase_trips_and_days, mock_user_id
    )

    async def override_user():
        return mock_user_id

    app.dependency_overrides[get_current_user_id] = override_user
    app.dependency_overrides[get_supabase_client] = lambda: mock_sb
    try:
        r = client.patch(
            f"/api/v1/trips/{trip_id}/days/{day_id}/options/{option_id}/routes/{route_id}",
            json={
                "transport_mode": "drive",
                "option_location_ids": [loc1, loc3, loc2],
            },
        )
        assert r.status_code == 200
        data = r.json()
        assert data["route_id"] == route_id
        assert data["transport_mode"] == "drive"
        assert data["option_location_ids"] == [loc1, loc3, loc2]
        assert data["route_status"] == "pending"
    finally:
        app.dependency_overrides.clear()


def test_update_route_transport_only_preserves_stops(
    client: TestClient,
    mock_user_id,
    mock_supabase_trips_and_days,
):
    """PATCH with only transport_mode (no option_location_ids) re-fetches stops from route_stops."""
    trip_id, day_id, option_id, route_id, *_, mock_sb = _setup_with_route(
        mock_supabase_trips_and_days, mock_user_id
    )

    async def override_user():
        return mock_user_id

    app.dependency_overrides[get_current_user_id] = override_user
    app.dependency_overrides[get_supabase_client] = lambda: mock_sb
    try:
        r = client.patch(
            f"/api/v1/trips/{trip_id}/days/{day_id}/options/{option_id}/routes/{route_id}",
            json={"transport_mode": "transit"},
        )
        assert r.status_code == 200
        data = r.json()
        assert data["transport_mode"] == "transit"
        # route_stops mock returns empty, so option_location_ids should be empty list
        assert data["option_location_ids"] == []
        # Status preserved (not reset to pending since stops not changed)
        assert data["route_status"] != "pending"
    finally:
        app.dependency_overrides.clear()


def test_update_route_empty_body_returns_422(
    client: TestClient,
    mock_user_id,
    mock_supabase_trips_and_days,
):
    """PATCH with no fields returns 422."""
    trip_id, day_id, option_id, route_id, *_, mock_sb = _setup_with_route(
        mock_supabase_trips_and_days, mock_user_id
    )

    async def override_user():
        return mock_user_id

    app.dependency_overrides[get_current_user_id] = override_user
    app.dependency_overrides[get_supabase_client] = lambda: mock_sb
    try:
        r = client.patch(
            f"/api/v1/trips/{trip_id}/days/{day_id}/options/{option_id}/routes/{route_id}",
            json={},
        )
        assert r.status_code == 422
    finally:
        app.dependency_overrides.clear()


def test_update_route_too_few_stops_returns_422(
    client: TestClient,
    mock_user_id,
    mock_supabase_trips_and_days,
):
    """PATCH with only 1 option_location_id returns 422 (need >= 2)."""
    trip_id, day_id, option_id, route_id, loc1, *_, mock_sb = _setup_with_route(
        mock_supabase_trips_and_days, mock_user_id
    )

    async def override_user():
        return mock_user_id

    app.dependency_overrides[get_current_user_id] = override_user
    app.dependency_overrides[get_supabase_client] = lambda: mock_sb
    try:
        r = client.patch(
            f"/api/v1/trips/{trip_id}/days/{day_id}/options/{option_id}/routes/{route_id}",
            json={"option_location_ids": [loc1]},
        )
        assert r.status_code == 422
    finally:
        app.dependency_overrides.clear()


def test_update_route_nonexistent_route_returns_404(
    client: TestClient,
    mock_user_id,
    mock_supabase_trips_and_days,
):
    """PATCH on non-existent route returns 404."""
    trip_id, day_id, option_id, _route_id, loc1, loc2, _loc3, mock_sb = _setup_with_route(
        mock_supabase_trips_and_days, mock_user_id
    )
    fake_route_id = str(uuid4())

    async def override_user():
        return mock_user_id

    app.dependency_overrides[get_current_user_id] = override_user
    app.dependency_overrides[get_supabase_client] = lambda: mock_sb
    try:
        r = client.patch(
            f"/api/v1/trips/{trip_id}/days/{day_id}/options/{option_id}/routes/{fake_route_id}",
            json={"option_location_ids": [loc1, loc2]},
        )
        assert r.status_code == 404
    finally:
        app.dependency_overrides.clear()


def test_update_route_no_jwt_returns_401(client: TestClient):
    """PATCH without auth returns 401."""
    r = client.patch(
        f"/api/v1/trips/{uuid4()}/days/{uuid4()}/options/{uuid4()}/routes/{uuid4()}",
        json={"transport_mode": "walk"},
    )
    assert r.status_code == 401


# ---------------------------------------------------------------------------
# A3 / quota: the authenticated caller reaches the route service
# ---------------------------------------------------------------------------


def _routes_mock(route_id: str, option_id: str):
    from unittest.mock import MagicMock

    mock = MagicMock()
    mock.rpc.return_value.execute.return_value = MagicMock(data="owner")
    route_row = {
        "route_id": route_id,
        "option_id": option_id,
        "label": None,
        "transport_mode": "walk",
        "duration_seconds": 1,
        "distance_meters": 1,
        "sort_order": 0,
    }

    def table(name):
        chain = MagicMock()
        chain.eq.return_value = chain
        chain.order.return_value = chain
        chain.execute.return_value = MagicMock(data=[route_row] if name == "option_routes" else [])
        t = MagicMock()
        t.select.return_value = chain
        return t

    mock.table = table
    return mock


def test_get_and_recalculate_pass_user_id_to_route_service():
    from unittest.mock import AsyncMock, patch
    from uuid import UUID

    from backend.app.models.schemas import RouteWithSegmentsResponse

    caller = UUID("11111111-2222-3333-4444-555555555555")
    trip_id, day_id, option_id, route_id = (str(uuid4()) for _ in range(4))
    ok = RouteWithSegmentsResponse(
        route_id=route_id, option_id=option_id, transport_mode="walk", sort_order=0
    )

    async def user():
        return caller

    app.dependency_overrides[get_current_user_id] = user
    app.dependency_overrides[get_supabase_client] = lambda: _routes_mock(route_id, option_id)
    try:
        client = TestClient(app)
        base = f"/api/v1/trips/{trip_id}/days/{day_id}/options/{option_id}/routes/{route_id}"
        with patch(
            "backend.app.routers.itinerary_routes.get_route_with_fresh_segments",
            new=AsyncMock(return_value=ok),
        ) as svc:
            assert client.get(base, params={"include_segments": "true"}).status_code == 200
            assert client.post(f"{base}/recalculate", json={}).status_code == 200
        assert svc.await_count == 2
        assert all(c.kwargs["user_id"] == caller for c in svc.await_args_list)
    finally:
        app.dependency_overrides.pop(get_current_user_id, None)
        app.dependency_overrides.pop(get_supabase_client, None)


def test_route_handlers_without_awaits_are_sync_defs():
    import inspect

    from backend.app.routers import itinerary_routes as r

    for fn in (r.list_option_routes, r.create_route, r.update_route, r.delete_route):
        assert not inspect.iscoroutinefunction(fn), fn.__name__
    for fn in (r.get_route, r.recalculate_route_endpoint):
        assert inspect.iscoroutinefunction(fn), fn.__name__
