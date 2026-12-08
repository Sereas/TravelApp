"""S3: request logs must never contain path/query secrets (share + invite tokens)."""

import logging

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app.core.logging import setup_logging
from backend.app.db.supabase import get_supabase_client
from backend.app.main import app
from backend.app.middleware import RequestLoggingMiddleware


class _EmptySupabase:
    """Stub: every query/RPC returns no rows."""

    def table(self, name):
        return self

    def select(self, *a, **k):
        return self

    def eq(self, *a, **k):
        return self

    def rpc(self, *a, **k):
        return self

    def execute(self):
        return type("R", (), {"data": []})()


def _events(caplog) -> list[dict]:
    """Structlog events routed through stdlib (record.msg is the event dict)."""
    return [r.msg for r in caplog.records if isinstance(r.msg, dict)]


def _http_events(caplog) -> list[dict]:
    return [e for e in _events(caplog) if e.get("logger") == "http"]


def _everything_logged(caplog) -> str:
    return " ".join(f"{r.getMessage()} {r.msg!r} {r.name}" for r in caplog.records)


@pytest.fixture
def stub_db():
    app.dependency_overrides[get_supabase_client] = _EmptySupabase
    yield
    app.dependency_overrides.clear()


def test_shared_token_and_query_never_logged(client: TestClient, stub_db, caplog):
    caplog.set_level(logging.DEBUG)
    resp = client.get("/api/v1/shared/SECRET123?x=SECRET456")
    assert resp.status_code == 404

    assert "SECRET" not in _everything_logged(caplog)
    events = _http_events(caplog)
    assert events, "request_completed must still be logged"
    assert events[-1]["path"] == "/api/v1/shared/{share_token}"
    assert "query_string" not in events[-1]


def test_invite_token_never_logged(client: TestClient, stub_db, caplog):
    caplog.set_level(logging.DEBUG)
    client.get("/api/v1/invitations/SECRETINVITE?a=SECRETQ")
    assert "SECRET" not in _everything_logged(caplog)
    assert _http_events(caplog)[-1]["path"] == "/api/v1/invitations/{token}"


def test_unmatched_route_logs_placeholder(client: TestClient, caplog):
    caplog.set_level(logging.DEBUG)
    resp = client.get("/no/such/SECRET999")
    assert resp.status_code == 404
    assert "SECRET" not in _everything_logged(caplog)
    assert _http_events(caplog)[-1]["path"] == "<unmatched>"


def test_unhandled_exception_logs_template(caplog):
    mini = FastAPI()
    mini.add_middleware(RequestLoggingMiddleware)

    @mini.get("/boom/{secret}")
    def boom(secret: str):
        raise RuntimeError("kaboom")

    caplog.set_level(logging.DEBUG)
    resp = TestClient(mini, raise_server_exceptions=False).get("/boom/SECRET777?k=SECRET888")
    assert resp.status_code == 500

    errors = [e for e in _http_events(caplog) if e["event"] == "request_error"]
    assert errors, "request_error must be logged"
    assert errors[-1]["path"] == "/boom/{secret}"
    assert "query_string" not in errors[-1]
    # The traceback frames may mention code, but never the request URL.
    assert "SECRET" not in " ".join(str(e.get("path", "")) for e in errors)


@pytest.mark.parametrize("probe", ["/health", "/ready"])
def test_probes_stay_quiet_on_success(probe, caplog):
    mini = FastAPI()
    mini.add_middleware(RequestLoggingMiddleware)

    @mini.get(probe)
    def ok():
        return {"status": "ok"}

    caplog.set_level(logging.INFO)
    TestClient(mini).get(probe)
    assert _http_events(caplog) == []


def test_setup_logging_disables_uvicorn_access_and_quiets_httpx():
    setup_logging()
    assert logging.getLogger("uvicorn.access").disabled is True
    assert logging.getLogger("httpx").level >= logging.WARNING
    assert logging.getLogger("httpcore").level >= logging.WARNING
