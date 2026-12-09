"""api_request analytics event emitted by RequestLoggingMiddleware."""

import uuid

import pytest
from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient

from backend.app.core import analytics
from backend.app.dependencies import get_current_user_id
from backend.app.middleware import RequestLoggingMiddleware

TRIP = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"


def _app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(RequestLoggingMiddleware)

    @app.get("/api/v1/trips/{trip_id}/ping")
    def ping(trip_id: str):
        return {"ok": True}

    @app.get("/api/v1/me")
    async def me(user_id=Depends(get_current_user_id)):
        return {"id": str(user_id)}

    @app.get("/api/v1/locations/google/autocomplete")
    def autocomplete():
        return {}

    @app.get("/api/v1/shared/{share_token}")
    def shared(share_token: str):
        return {}

    @app.get("/api/v1/bad")
    def bad():
        raise HTTPException(status_code=400, detail="no")

    @app.get("/api/v1/boom")
    def boom():
        raise RuntimeError("kaboom")

    @app.get("/health")
    def health():
        return {}

    @app.get("/ready")
    def ready():
        return {}

    return app


@pytest.fixture
def client():
    return TestClient(_app(), raise_server_exceptions=False)


def _only(fake):
    api = [e for e in fake.events if e["event"] == "api_request"]
    assert len(api) == 1, fake.events
    return api[0]


class TestProperties:
    def test_basic_unauthenticated_event(self, client, fake_posthog, monkeypatch):
        monkeypatch.setenv("RENDER_GIT_COMMIT", "abc123")
        r = client.get(f"/api/v1/trips/{TRIP}/ping?secret=1")
        ev = _only(fake_posthog)
        p = ev["properties"]
        assert p["method"] == "GET"
        assert p["route"] == "/api/v1/trips/{trip_id}/ping"
        assert p["status"] == 200
        assert p["status_class"] == "2xx"
        assert isinstance(p["duration_ms"], float)
        assert p["request_id"] == r.headers["X-Request-ID"]
        assert p["authenticated"] is False
        assert p["trip_id"] == TRIP
        assert p["$geoip_disable"] is True
        assert p["release"] == "abc123"
        assert "$session_id" not in p

    def test_non_uuid_trip_id_omitted(self, client, fake_posthog):
        client.get("/api/v1/trips/not-a-uuid/ping")
        assert "trip_id" not in _only(fake_posthog)["properties"]

    def test_anonymous_request_gets_random_id_without_profile(self, client, fake_posthog):
        client.get(f"/api/v1/trips/{TRIP}/ping")
        ev = _only(fake_posthog)
        uuid.UUID(ev["distinct_id"])
        assert ev["properties"]["$process_person_profile"] is False

    def test_never_sends_raw_path_query_ip_or_headers(self, client, fake_posthog):
        client.get(
            "/api/v1/shared/SECRETSHARETOKEN1234567890?code=OAUTHCODE",
            headers={
                "X-Forwarded-For": "8.8.8.8, 1.1.1.1",
                "Authorization": "Bearer sometoken",
                "Cookie": "sb=cookie",
            },
        )
        ev = _only(fake_posthog)
        dump = repr(ev)
        for leaked in (
            "SECRETSHARETOKEN",
            "OAUTHCODE",
            "8.8.8.8",
            "1.1.1.1",
            "sometoken",
            "cookie",
        ):
            assert leaked not in dump
        assert ev["properties"]["route"] == "/api/v1/shared/{share_token}"
        assert "xff_chain" not in ev["properties"]

    def test_client_error_status_class(self, client, fake_posthog):
        client.get("/api/v1/bad")
        p = _only(fake_posthog)["properties"]
        assert (p["status"], p["status_class"]) == (400, "4xx")


class TestIdentity:
    def test_authenticated_uses_user_id_from_request_state(self, client, fake_posthog, valid_jwt):
        """Proves scope['state'] set in the dependency is visible to the middleware."""
        r = client.get("/api/v1/me", headers={"Authorization": f"Bearer {valid_jwt}"})
        assert r.status_code == 200
        ev = _only(fake_posthog)
        assert ev["distinct_id"] == r.json()["id"]
        assert ev["properties"]["authenticated"] is True
        assert "$process_person_profile" not in ev["properties"]

    def test_authenticated_ignores_distinct_id_header(self, client, fake_posthog, valid_jwt):
        r = client.get(
            "/api/v1/me",
            headers={"Authorization": f"Bearer {valid_jwt}", "X-PostHog-Distinct-Id": "spoofed"},
        )
        assert _only(fake_posthog)["distinct_id"] == r.json()["id"]

    def test_unauthenticated_never_uses_client_distinct_id(self, client, fake_posthog):
        """Spoofable header must not land events on someone else's profile."""
        client.get(f"/api/v1/trips/{TRIP}/ping", headers={"X-PostHog-Distinct-Id": "victim-123"})
        ev = _only(fake_posthog)
        assert ev["distinct_id"] != "victim-123"
        uuid.UUID(ev["distinct_id"])
        assert ev["properties"]["$process_person_profile"] is False
        assert ev["properties"]["client_distinct_id"] == "victim-123"

    @pytest.mark.parametrize("bad", ["has space", "a" * 65, "a/b", "x@y.com", "ok\n"])
    def test_invalid_distinct_header_not_carried(self, client, fake_posthog, bad):
        client.get(f"/api/v1/trips/{TRIP}/ping", headers={"X-PostHog-Distinct-Id": bad})
        ev = _only(fake_posthog)
        assert "client_distinct_id" not in ev["properties"]
        assert ev["properties"]["$process_person_profile"] is False

    def test_session_header_validated(self, client, fake_posthog):
        client.get(f"/api/v1/trips/{TRIP}/ping", headers={"X-PostHog-Session-Id": "0190-abc-DEF"})
        assert _only(fake_posthog)["properties"]["$session_id"] == "0190-abc-DEF"

    def test_invalid_session_header_dropped(self, client, fake_posthog):
        client.get(f"/api/v1/trips/{TRIP}/ping", headers={"X-PostHog-Session-Id": "bad value!"})
        assert "$session_id" not in _only(fake_posthog)["properties"]


class TestSkips:
    @pytest.mark.parametrize("path", ["/health", "/ready"])
    def test_probes_skipped(self, client, fake_posthog, path):
        client.get(path)
        assert fake_posthog.events == []

    def test_options_skipped(self, client, fake_posthog):
        client.options(f"/api/v1/trips/{TRIP}/ping")
        assert fake_posthog.events == []

    def test_disabled_emits_nothing(self, client):
        assert client.get(f"/api/v1/trips/{TRIP}/ping").status_code == 200


class TestSampling:
    def test_sampled_out_when_random_above_rate(self, client, fake_posthog, monkeypatch):
        monkeypatch.setenv("POSTHOG_API_REQUEST_SAMPLE_RATE", "0.25")
        monkeypatch.setattr(analytics, "_random", lambda: 0.9)
        client.get(f"/api/v1/trips/{TRIP}/ping")
        assert fake_posthog.events == []

    def test_sampled_in_carries_sample_rate(self, client, fake_posthog, monkeypatch):
        monkeypatch.setenv("POSTHOG_API_REQUEST_SAMPLE_RATE", "0.25")
        monkeypatch.setattr(analytics, "_random", lambda: 0.1)
        client.get(f"/api/v1/trips/{TRIP}/ping")
        assert _only(fake_posthog)["properties"]["sample_rate"] == 0.25

    def test_full_rate_has_no_sample_rate(self, client, fake_posthog):
        client.get(f"/api/v1/trips/{TRIP}/ping")
        assert "sample_rate" not in _only(fake_posthog)["properties"]

    def test_errors_never_sampled_out(self, client, fake_posthog, monkeypatch):
        monkeypatch.setenv("POSTHOG_API_REQUEST_SAMPLE_RATE", "0")
        monkeypatch.setattr(analytics, "_random", lambda: 0.99)
        client.get("/api/v1/bad")
        assert _only(fake_posthog)["properties"]["status"] == 400

    @pytest.mark.parametrize("status", [401, 404, 429])
    def test_client_error_statuses_sampled_at_low_rate(self, fake_posthog, monkeypatch, status):
        app = _app()

        @app.get("/api/v1/s")
        def s():
            raise HTTPException(status_code=status, detail="x")

        c = TestClient(app, raise_server_exceptions=False)
        monkeypatch.setenv("POSTHOG_CLIENT_ERROR_SAMPLE_RATE", "0.1")
        monkeypatch.setattr(analytics, "_random", lambda: 0.5)
        c.get("/api/v1/s")
        assert fake_posthog.events == []
        monkeypatch.setattr(analytics, "_random", lambda: 0.05)
        c.get("/api/v1/s")
        p = _only(fake_posthog)["properties"]
        assert p["sample_rate"] == 0.1 and p["status"] == status

    def test_unmatched_route_sampled(self, client, fake_posthog, monkeypatch):
        monkeypatch.setenv("POSTHOG_CLIENT_ERROR_SAMPLE_RATE", "0.1")
        monkeypatch.setattr(analytics, "_random", lambda: 0.5)
        client.get("/nope/whatever")
        assert fake_posthog.events == []

    @pytest.mark.parametrize("status", [400, 403, 409, 422, 500])
    def test_other_errors_always_sent(self, fake_posthog, monkeypatch, status):
        app = _app()

        @app.get("/api/v1/s")
        def s():
            raise HTTPException(status_code=status, detail="x")

        monkeypatch.setenv("POSTHOG_CLIENT_ERROR_SAMPLE_RATE", "0")
        monkeypatch.setattr(analytics, "_random", lambda: 0.99)
        TestClient(app, raise_server_exceptions=False).get("/api/v1/s")
        assert _only(fake_posthog)["properties"]["status"] == status

    def test_autocomplete_uses_its_own_rate(self, client, fake_posthog, monkeypatch):
        monkeypatch.setenv("POSTHOG_AUTOCOMPLETE_SAMPLE_RATE", "0.1")
        monkeypatch.setattr(analytics, "_random", lambda: 0.5)
        client.get("/api/v1/locations/google/autocomplete")
        assert fake_posthog.events == []
        monkeypatch.setattr(analytics, "_random", lambda: 0.05)
        client.get("/api/v1/locations/google/autocomplete")
        assert _only(fake_posthog)["properties"]["sample_rate"] == 0.1


class TestServerErrorsSurviveFlood:
    def test_5xx_api_request_sent_when_general_bucket_empty(
        self, client, fake_posthog, monkeypatch
    ):
        monkeypatch.setattr(analytics, "_bucket", analytics._TokenBucket(0, 0, lambda: 0.0))
        client.get(f"/api/v1/trips/{TRIP}/ping")
        assert fake_posthog.events == []
        client.get("/api/v1/boom")
        assert _only(fake_posthog)["properties"]["status"] == 500


class TestFailureIsolation:
    def test_capture_failure_does_not_break_response(self, client, fake_posthog):
        fake_posthog.raise_on_capture = True
        assert client.get(f"/api/v1/trips/{TRIP}/ping").status_code == 200

    def test_unhandled_exception_emits_500_event(self, client, fake_posthog):
        r = client.get("/api/v1/boom")
        assert r.status_code == 500
        p = _only(fake_posthog)["properties"]
        assert p["status"] == 500
        assert p["status_class"] == "5xx"
        assert p["route"] == "/api/v1/boom"
