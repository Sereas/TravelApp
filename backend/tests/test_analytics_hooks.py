"""Analytics hooks: exception handlers, Google cost guard, list import summary."""

from types import SimpleNamespace
from unittest.mock import MagicMock

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from backend.app.core.google_guard import (
    bump_google_quota_sync,
    ensure_google_allowed,
    reserve_google_quota,
)
from backend.app.main import app


def _by_name(fake, name):
    return [e for e in fake.events if e["event"] == name]


class TestExceptionHandlers:
    @pytest.fixture(autouse=True)
    def _routes(self):
        @app.get("/__analytics_boom")
        def boom():
            raise RuntimeError("secret bob@example.com")

        @app.get("/__analytics_upstream")
        def upstream():
            raise httpx.ConnectError("down")

        yield
        app.router.routes = [
            r for r in app.router.routes if not getattr(r, "path", "").startswith("/__analytics")
        ]

    def test_unhandled_exception_captured_with_context(self, fake_posthog):
        c = TestClient(app, raise_server_exceptions=False)
        r = c.get("/__analytics_boom")
        assert r.status_code == 500
        assert len(fake_posthog.exceptions) == 1
        got = fake_posthog.exceptions[0]
        assert isinstance(got["exception"], RuntimeError)
        assert got["properties"]["method"] == "GET"
        assert got["properties"]["route"] == "/__analytics_boom"
        assert got["properties"]["request_id"]
        assert got["distinct_id"]

    def test_unhandled_exception_response_unchanged_when_capture_fails(self, fake_posthog):
        fake_posthog.raise_on_capture = True
        c = TestClient(app, raise_server_exceptions=False)
        r = c.get("/__analytics_boom")
        assert r.status_code == 500
        assert r.json() == {"detail": "Internal server error"}

    def test_upstream_unavailable_event_not_exception(self, fake_posthog):
        c = TestClient(app, raise_server_exceptions=False)
        r = c.get("/__analytics_upstream")
        assert r.status_code == 503
        evs = _by_name(fake_posthog, "upstream_unavailable")
        assert len(evs) == 1
        assert evs[0]["properties"]["error_type"] == "ConnectError"
        assert evs[0]["properties"]["route"] == "/__analytics_upstream"
        assert fake_posthog.exceptions == []
        assert "down" not in repr(evs[0])


def _settings(**kw):
    base = dict(
        google_apis_disabled=False,
        google_autocomplete_disabled=False,
        google_list_import_disabled=False,
        google_routes_disabled=False,
    )
    base.update(kw)
    return SimpleNamespace(**base)


class TestKillSwitchEvents:
    @pytest.mark.parametrize(
        "kw,endpoint",
        [
            ({"google_apis_disabled": True}, "preview"),
            ({"google_autocomplete_disabled": True}, "autocomplete"),
            ({"google_routes_disabled": True}, "routes"),
            ({"google_list_import_disabled": True}, "list_import"),
        ],
    )
    def test_emits_kill_switch_refusal(self, fake_posthog, kw, endpoint):
        with pytest.raises(HTTPException) as ei:
            ensure_google_allowed(_settings(**kw), endpoint, user_id="user-1")
        assert ei.value.status_code == 503
        (ev,) = _by_name(fake_posthog, "google_quota_refused")
        assert ev["distinct_id"] == "user-1"
        assert ev["properties"] == {"endpoint": endpoint, "reason": "kill_switch", "cap": None}

    def test_without_user_id_uses_anonymous_id(self, fake_posthog):
        with pytest.raises(HTTPException):
            ensure_google_allowed(_settings(google_apis_disabled=True), "preview")
        (ev,) = _by_name(fake_posthog, "google_quota_refused")
        assert ev["properties"]["$process_person_profile"] is False

    def test_allowed_emits_nothing(self, fake_posthog):
        ensure_google_allowed(_settings(), "preview")
        assert fake_posthog.events == []

    def test_analytics_failure_does_not_change_503(self, fake_posthog):
        fake_posthog.raise_on_capture = True
        with pytest.raises(HTTPException) as ei:
            ensure_google_allowed(_settings(google_apis_disabled=True), "preview")
        assert ei.value.status_code == 503


def _sb(data):
    sb = MagicMock()
    sb.rpc.return_value.execute.return_value = MagicMock(data=data)
    return sb


class TestQuotaEvents:
    def test_bump_refusal_emits_user_cap(self, fake_posthog):
        with pytest.raises(HTTPException) as ei:
            bump_google_quota_sync(_sb(False), "u1", "resolve", 200)
        assert ei.value.status_code == 429
        (ev,) = _by_name(fake_posthog, "google_quota_refused")
        assert ev["distinct_id"] == "u1"
        assert ev["properties"] == {"endpoint": "resolve", "reason": "user_cap", "cap": 200}

    def test_bump_ok_emits_nothing(self, fake_posthog):
        bump_google_quota_sync(_sb(True), "u1", "resolve", 200)
        assert fake_posthog.events == []

    def test_reserve_user_cap(self, fake_posthog):
        with pytest.raises(HTTPException):
            reserve_google_quota(_sb("user_cap"), "u1", "autocomplete")
        (ev,) = _by_name(fake_posthog, "google_quota_refused")
        assert ev["properties"]["reason"] == "user_cap"
        assert ev["properties"]["endpoint"] == "autocomplete"
        assert isinstance(ev["properties"]["cap"], int)

    def test_reserve_global_cap(self, fake_posthog):
        with pytest.raises(HTTPException):
            reserve_google_quota(_sb("global_cap"), "u1", "autocomplete")
        (ev,) = _by_name(fake_posthog, "google_quota_refused")
        assert ev["properties"]["reason"] == "global_cap"
        assert isinstance(ev["properties"]["cap"], int)

    def test_reserve_ok_emits_nothing(self, fake_posthog):
        reserve_google_quota(_sb("ok"), "u1", "autocomplete")
        assert fake_posthog.events == []

    def test_reserve_refusal_survives_analytics_failure(self, fake_posthog):
        fake_posthog.raise_on_capture = True
        with pytest.raises(HTTPException) as ei:
            reserve_google_quota(_sb("global_cap"), "u1", "autocomplete")
        assert ei.value.status_code == 429
