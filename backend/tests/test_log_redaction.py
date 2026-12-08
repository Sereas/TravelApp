"""L2: logs for failed DB / upstream calls carry the exception type and code, never its text.

PostgREST error text can quote row data (unique-violation DETAIL contains emails) and
upstream Google/Playwright errors echo user input and URLs.
"""

from __future__ import annotations

import json
from unittest.mock import MagicMock
from uuid import uuid4

from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from backend.app.core.db_errors import error_log_fields
from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_email, get_current_user_id
from backend.app.main import app
from backend.app.routers import trip_members

EMAIL = "victim.person@example.com"
SECRET = "s3cr3t-token-value"


class _CapLogger:
    """Stand-in for a structlog logger: records (event, kwargs) per call."""

    def __init__(self):
        self.events: list[dict] = []

    def _rec(self, event, **kw):
        self.events.append({"event": event, **kw})

    info = warning = error = _rec

    def exception(self, event, **kw):  # logger.exception always attaches the traceback
        self.events.append({"event": event, "exc_info": True, **kw})


def _no_leak(events: list[dict]):
    blob = json.dumps(events, default=str)
    assert EMAIL not in blob
    assert SECRET not in blob
    assert not any(e.get("exc_info") for e in events), "traceback would carry the message"


def test_error_log_fields_contains_type_and_code_only():
    err = APIError({"message": f"dup {EMAIL}", "code": "23505", "details": EMAIL, "hint": None})
    fields = error_log_fields(err)
    assert fields == {"error_type": "APIError", "error_code": "23505"}
    assert error_log_fields(RuntimeError(EMAIL)) == {"error_type": "RuntimeError"}


def test_accept_invitation_failure_logs_no_db_text(monkeypatch):
    err = APIError(
        {
            "message": "unexpected failure",
            "code": "23505",
            "details": f"Key (email)=({EMAIL}) already exists.",
            "hint": None,
        }
    )
    sb = MagicMock()
    sb.rpc.return_value.execute.side_effect = err
    user = uuid4()

    async def override_user():
        return user

    async def override_email():
        return EMAIL

    app.dependency_overrides[get_current_user_id] = override_user
    app.dependency_overrides[get_current_user_email] = override_email
    app.dependency_overrides[get_supabase_client] = lambda: sb
    try:
        cap = _CapLogger()
        monkeypatch.setattr(trip_members, "logger", cap)
        logs = cap.events
        r = TestClient(app, raise_server_exceptions=False).post("/api/v1/invitations/tok/accept")
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 500
    assert EMAIL not in r.text
    failed = [e for e in logs if e["event"] == "accept_invitation_error"]
    assert failed and failed[0]["error_code"] == "23505"
    assert failed[0]["error_type"] == "APIError"
    _no_leak(logs)


def test_no_raw_exception_text_in_log_calls():
    """Static guard: no `error=str(exc)` / `error=str(e)` / `error=raw` log kwargs remain in
    the modules that handle DB errors, user input or scraped URLs."""
    import re
    from pathlib import Path

    root = Path(__file__).resolve().parents[1] / "app"
    files = [
        "routers/trip_members.py",
        "routers/trip_locations.py",
        "routers/locations_google.py",
        "clients/google_list_scraper.py",
        "services/google_list_import.py",
    ]
    pattern = re.compile(r"error=(str\((exc|e|r)\)|raw|err_msg)\b")
    offenders = [
        f"{rel}:{i}"
        for rel in files
        for i, line in enumerate((root / rel).read_text().splitlines(), 1)
        if pattern.search(line)
    ]
    assert not offenders, offenders
