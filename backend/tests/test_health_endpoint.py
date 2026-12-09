"""Tests for the /health endpoint."""

from fastapi.testclient import TestClient


def test_health_returns_200_and_ok_json(client: TestClient):
    """GET /health -> 200 and {'status': 'ok'} without auth."""
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_health_reports_release_when_render_sets_commit(client: TestClient, monkeypatch):
    """On Render, /health includes the deployed commit so post-deploy checks can wait for it."""
    from backend.app.routers import infra

    monkeypatch.setattr(infra, "_RELEASE", "9bd8810abc")
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "release": "9bd8810abc"}


def test_health_does_not_require_auth_even_when_jwt_required_for_others(
    client: TestClient,
    monkeypatch,
):
    """
    /health should stay unauthenticated even if SUPABASE_JWT_SECRET is set and
    other endpoints enforce Authorization headers.
    """
    monkeypatch.setenv("SUPABASE_JWT_SECRET", "test-secret")
    from backend.app.core.config import get_settings

    get_settings.cache_clear()

    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


# ---------------------------------------------------------------------------
# /ready: dependency readiness (A5 / contract C8)
# ---------------------------------------------------------------------------

import asyncio  # noqa: E402
import time  # noqa: E402
from unittest.mock import MagicMock, patch  # noqa: E402

import pytest  # noqa: E402

from backend.app.routers import infra  # noqa: E402


@pytest.fixture(autouse=True)
def _fresh_ready_cache():
    infra._reset_ready_cache()
    yield
    infra._reset_ready_cache()


def _supabase_ok():
    sb = MagicMock()
    sb.table.return_value.select.return_value.limit.return_value.execute.return_value = MagicMock(
        data=[]
    )
    return sb


def test_ready_returns_200_when_db_answers(client: TestClient):
    sb = _supabase_ok()
    with patch.object(infra, "get_supabase_client", return_value=sb):
        resp = client.get("/ready")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ready"}
    sb.table.assert_called_once_with("trip_members")
    sb.table.return_value.select.assert_called_once_with("id")
    sb.table.return_value.select.return_value.limit.assert_called_once_with(1)


def test_ready_returns_503_on_db_error_without_leaking_details(client: TestClient):
    sb = MagicMock()
    sb.table.side_effect = RuntimeError("password=hunter2 host=db.internal")
    with patch.object(infra, "get_supabase_client", return_value=sb):
        resp = client.get("/ready")
    assert resp.status_code == 503
    assert resp.json() == {"status": "unavailable", "db": "error"}
    assert "hunter2" not in resp.text


def test_ready_returns_503_when_client_cannot_be_created(client: TestClient):
    with patch.object(infra, "get_supabase_client", side_effect=RuntimeError("not configured")):
        resp = client.get("/ready")
    assert resp.status_code == 503
    assert resp.json() == {"status": "unavailable", "db": "error"}


def test_ready_returns_503_on_timeout(client: TestClient, monkeypatch):
    monkeypatch.setattr(infra, "_READY_TIMEOUT_SECONDS", 0.05)
    sb = MagicMock()
    sb.table.return_value.select.return_value.limit.return_value.execute.side_effect = lambda: (
        time.sleep(0.5)
    )
    with patch.object(infra, "get_supabase_client", return_value=sb):
        resp = client.get("/ready")
    assert resp.status_code == 503
    assert resp.json() == {"status": "unavailable", "db": "timeout"}


def test_ready_result_is_cached_briefly(client: TestClient):
    sb = _supabase_ok()
    with patch.object(infra, "get_supabase_client", return_value=sb):
        for _ in range(5):
            assert client.get("/ready").status_code == 200
    assert sb.table.call_count == 1


def test_ready_cache_expires(client: TestClient, monkeypatch):
    sb = _supabase_ok()
    clock = [1000.0]
    monkeypatch.setattr(infra.time, "monotonic", lambda: clock[0])
    with patch.object(infra, "get_supabase_client", return_value=sb):
        client.get("/ready")
        clock[0] += infra._READY_CACHE_SECONDS + 0.1
        client.get("/ready")
    assert sb.table.call_count == 2


def test_ready_is_exempt_from_rate_limit(client: TestClient):
    sb = _supabase_ok()
    with patch.object(infra, "get_supabase_client", return_value=sb):
        codes = {client.get("/ready").status_code for _ in range(120)}
        health = {client.get("/health").status_code for _ in range(120)}
    assert codes == {200}
    assert health == {200}


def test_health_and_ready_handlers_do_not_block_loop():
    assert not asyncio.iscoroutinefunction(infra.health)
    assert asyncio.iscoroutinefunction(infra.ready)  # awaits wait_for(run_in_threadpool)
