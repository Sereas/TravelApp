"""Security audit regression tests (7-8 Dec 2026 audit).

Covers: forced-browsing guard (every route authenticated or explicitly public),
cross-tenant option id in reassign-date, API docs disabled in production, generic
error handlers, API security headers, the Google photo API key never being placed
in a URL, and SSRF hardening of the short-link redirect follower.
"""

from __future__ import annotations

from unittest.mock import MagicMock
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI
from fastapi.routing import iter_route_contexts
from fastapi.testclient import TestClient

from backend.app.clients.google_places import GooglePlacesClient
from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_id
from backend.app.main import _docs_kwargs, app

# --------------------------------------------------------------------------- #
# 1. No unauthenticated routes
# --------------------------------------------------------------------------- #

# Deliberately public endpoints. Anything not listed here MUST depend on
# get_current_user_id. Adding an entry is a security decision: justify it here.
PUBLIC_ROUTES: dict[tuple[str, str], str] = {
    ("GET", "/health"): "liveness probe, static body",
    ("GET", "/ready"): "readiness probe, static body, DB ping cached for 5 s",
    ("GET", "/api/v1/shared/{share_token}"): "public share link; token is the capability",
    ("GET", "/api/v1/invitations/{token}"): "invite preview; token is the capability",
}
# Served only outside production (see test_docs_disabled_in_production).
DOCS_ROUTES = {
    ("GET", "/openapi.json"),
    ("GET", "/docs"),
    ("GET", "/docs/oauth2-redirect"),
    ("GET", "/redoc"),
}


def _dependency_calls(dependant) -> list:
    calls = []
    for dep in dependant.dependencies:
        calls.append(dep.call)
        calls.extend(_dependency_calls(dep))
    return calls


def _enumerate_routes(application: FastAPI):
    for ctx in iter_route_contexts(application.routes):
        methods = {m for m in (getattr(ctx, "methods", None) or set()) if m != "HEAD"}
        dependant = getattr(ctx, "dependant", None)
        path = getattr(ctx, "path_format", None) or ctx.path
        authed = dependant is not None and get_current_user_id in _dependency_calls(dependant)
        for method in methods:
            yield method, path, authed


def test_every_route_requires_auth_or_is_explicitly_public():
    seen = list(_enumerate_routes(app))
    # Guard against a vacuous pass if route enumeration ever breaks.
    assert sum(1 for _, _, authed in seen if authed) >= 50

    unexpected = [
        f"{method} {path}"
        for method, path, authed in seen
        if not authed and (method, path) not in PUBLIC_ROUTES and (method, path) not in DOCS_ROUTES
    ]
    assert not unexpected, (
        "Routes without get_current_user_id that are not in the PUBLIC_ROUTES allowlist: "
        f"{unexpected}"
    )


def test_public_allowlist_has_no_stale_entries():
    present = {(m, p) for m, p, _ in _enumerate_routes(app)}
    assert set(PUBLIC_ROUTES) <= present


def test_public_routes_do_not_take_a_user_dependency():
    """A public route must not silently start depending on auth (allowlist rot)."""
    authed_public = [
        (m, p) for m, p, authed in _enumerate_routes(app) if authed and (m, p) in PUBLIC_ROUTES
    ]
    assert not authed_public


# --------------------------------------------------------------------------- #
# 2. API docs / schema are not served in production
# --------------------------------------------------------------------------- #


def test_docs_kwargs_disable_docs_in_production():
    assert _docs_kwargs("production") == {
        "docs_url": None,
        "redoc_url": None,
        "openapi_url": None,
    }
    assert _docs_kwargs("development") == {}


def test_docs_disabled_in_production():
    prod_app = FastAPI(**_docs_kwargs("production"))
    c = TestClient(prod_app)
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert c.get(path).status_code == 404, path
    assert not any(
        p in {r[1] for r in _enumerate_routes(prod_app)}
        for p in ("/docs", "/redoc", "/openapi.json")
    )


# --------------------------------------------------------------------------- #
# 3. Generic error handling: no internals in responses
# --------------------------------------------------------------------------- #


class _FailingSupabase:
    def __init__(self, exc: Exception):
        self._exc = exc

    def rpc(self, *_a, **_k):
        raise self._exc

    def table(self, *_a, **_k):
        raise self._exc


@pytest.fixture
def raw_client():
    # raise_server_exceptions=False: observe what a real client would receive.
    return TestClient(app, raise_server_exceptions=False)


def test_db_unreachable_returns_generic_503(raw_client):
    secret = "db.internal-host.example:5432 password=hunter2"
    app.dependency_overrides[get_supabase_client] = lambda: _FailingSupabase(
        httpx.ConnectError(secret)
    )
    try:
        r = raw_client.get("/api/v1/shared/some-token")
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 503
    assert r.headers["content-type"].startswith("application/json")
    body = r.text
    assert "hunter2" not in body and "internal-host" not in body
    assert r.json() == {"detail": "Service temporarily unavailable"}


def test_db_timeout_returns_generic_503(raw_client):
    app.dependency_overrides[get_supabase_client] = lambda: _FailingSupabase(
        httpx.ReadTimeout("timed out talking to postgrest")
    )
    try:
        r = raw_client.get("/api/v1/shared/some-token")
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 503
    assert "postgrest" not in r.text


def test_unhandled_exception_returns_generic_500_json(raw_client):
    app.dependency_overrides[get_supabase_client] = lambda: _FailingSupabase(
        RuntimeError("relation trip_shares: password=hunter2 column share_token")
    )
    try:
        r = raw_client.get("/api/v1/shared/some-token")
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 500
    assert r.headers["content-type"].startswith("application/json")
    assert "hunter2" not in r.text and "trip_shares" not in r.text
    assert r.json() == {"detail": "Internal server error"}


# --------------------------------------------------------------------------- #
# 4. API security headers
# --------------------------------------------------------------------------- #


class _EmptySupabase:
    """rpc(...).execute() -> data None (unknown share token)."""

    def rpc(self, *_a, **_k):
        return MagicMock(execute=lambda: MagicMock(data=None))


def test_api_responses_are_not_cacheable_and_carry_hardening_headers():
    c = TestClient(app)
    app.dependency_overrides[get_supabase_client] = lambda: _EmptySupabase()
    try:
        r = c.get("/api/v1/shared/unknown-token")
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 404
    assert r.headers["cache-control"] == "no-store"
    assert "max-age=" in r.headers["strict-transport-security"]
    assert r.headers["content-security-policy"] == "default-src 'none'; frame-ancestors 'none'"
    assert r.headers["permissions-policy"]
    assert r.headers["x-content-type-options"] == "nosniff"


def test_health_is_not_marked_no_store_but_keeps_core_headers():
    r = TestClient(app).get("/health")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "strict-transport-security" in r.headers


# --------------------------------------------------------------------------- #
# 5. Google API key must never travel in a URL (httpx errors print the URL)
# --------------------------------------------------------------------------- #


def test_photo_fetch_sends_api_key_in_header_not_url():
    key = "AIzaSyTESTKEYTESTKEYTESTKEYTESTKEY0000"
    gc = GooglePlacesClient(key)
    calls: list[tuple[str, dict]] = []

    def fake_get(url, **kwargs):
        calls.append((url, kwargs))
        resp = MagicMock()
        if "/media" in url:
            resp.json.return_value = {"photoUri": "https://lh3.googleusercontent.com/p/abc"}
        else:
            resp.content = b"jpegbytes"
        return resp

    gc._http = MagicMock()
    gc._http.get.side_effect = fake_get
    out = gc.fetch_photo_bytes("places/ChIJabc/photos/AbC123")
    assert out == b"jpegbytes"
    media_url, media_kwargs = calls[0]
    assert key not in media_url
    assert "key=" not in media_url
    assert media_kwargs["headers"]["X-Goog-Api-Key"] == key
    # The CDN download must not receive the key at all.
    assert key not in str(calls[1])


# --------------------------------------------------------------------------- #
# 6. SSRF: short-link redirect follower only talks to Google short-link hosts
# --------------------------------------------------------------------------- #


def _redirect_client():
    gc = GooglePlacesClient.__new__(GooglePlacesClient)
    gc._http = MagicMock()
    return gc


@pytest.mark.parametrize(
    "url",
    [
        "http://goo.gl@169.254.169.254/latest/meta-data/",  # userinfo trick: host is the IP
        "https://maps.app.goo.gl.evil.example/x",  # suffix trick
        "https://evilgoo.gl/x",  # not a subdomain of goo.gl
        "https://evil.example/?u=maps.app.goo.gl",  # substring in query only
        "http://maps.app.goo.gl/x",  # plain http
        "https://localhost/goo.gl",
    ],
)
def test_redirect_follower_never_fetches_non_google_hosts(url):
    gc = _redirect_client()
    assert gc._follow_redirects_if_needed(url) == url
    gc._http.get.assert_not_called()


def test_redirect_follower_does_not_follow_redirect_to_internal_host():
    gc = _redirect_client()

    def fake_get(url, **_kw):
        resp = MagicMock()
        resp.status_code = 302
        resp.headers = {"location": "http://169.254.169.254/latest/meta-data/"}
        return resp

    gc._http.get.side_effect = fake_get
    result = gc._follow_redirects_if_needed("https://maps.app.goo.gl/abc")
    assert gc._http.get.call_count == 1  # the internal Location was never requested
    assert "169.254.169.254" not in result


def test_redirect_follower_still_follows_google_short_link_chain():
    gc = _redirect_client()
    hops = {
        "https://maps.app.goo.gl/abc": "https://goo.gl/maps/xyz",
        "https://goo.gl/maps/xyz": "https://www.google.com/maps/place/Foo/@1,2,3z",
    }

    def fake_get(url, **_kw):
        resp = MagicMock()
        resp.status_code = 302
        resp.headers = {"location": hops[url]}
        return resp

    gc._http.get.side_effect = fake_get
    assert gc._follow_redirects_if_needed("https://maps.app.goo.gl/abc").startswith(
        "https://www.google.com/maps/place/"
    )


# --------------------------------------------------------------------------- #
# 7. Cross-tenant: reassign-date must bind option_id to the day it is moved from
# --------------------------------------------------------------------------- #


class _Chain:
    """Any query chain; execute() returns the canned rows."""

    def __init__(self, rows):
        self._rows = rows

    def __getattr__(self, _name):
        return lambda *a, **k: self

    def execute(self):
        return MagicMock(data=self._rows)


class _ReassignSupabase:
    def __init__(self, own_option_id: str, day_id: str):
        self.own_option_id = own_option_id
        self.day_id = day_id
        self.rpc_calls: list[tuple[str, dict]] = []

    def rpc(self, name, params=None):
        params = params or {}
        self.rpc_calls.append((name, params))
        if name == "verify_member_access":
            ok = params.get("p_option_id") in (None, self.own_option_id)
            return MagicMock(execute=lambda: MagicMock(data="owner" if ok else None))
        return MagicMock(execute=lambda: MagicMock(data=None))

    def table(self, _name):
        return _Chain([{"day_id": self.day_id, "date": "2026-06-01"}])


def _call_reassign(sb, trip_id, day_id, option_id):
    user = uuid4()

    async def override_user():
        return user

    app.dependency_overrides[get_current_user_id] = override_user
    app.dependency_overrides[get_supabase_client] = lambda: sb
    try:
        return TestClient(app).post(
            f"/api/v1/trips/{trip_id}/days/{day_id}/reassign-date",
            json={"new_date": "2026-06-05", "option_id": option_id},
        )
    finally:
        app.dependency_overrides.clear()


def test_reassign_date_rejects_option_from_another_trip():
    trip_id, day_id = str(uuid4()), str(uuid4())
    foreign_option = str(uuid4())  # belongs to some other tenant's day
    sb = _ReassignSupabase(own_option_id=str(uuid4()), day_id=day_id)
    r = _call_reassign(sb, trip_id, day_id, foreign_option)
    assert r.status_code == 404
    names = [n for n, _ in sb.rpc_calls]
    assert "move_option_to_day" not in names
    verify = next(p for n, p in sb.rpc_calls if n == "verify_member_access")
    assert verify["p_day_id"] == day_id
    assert verify["p_option_id"] == foreign_option


def test_reassign_date_accepts_own_option():
    trip_id, day_id, own_option = str(uuid4()), str(uuid4()), str(uuid4())
    sb = _ReassignSupabase(own_option_id=own_option, day_id=day_id)
    r = _call_reassign(sb, trip_id, day_id, own_option)
    assert r.status_code == 204
    verify = next(p for n, p in sb.rpc_calls if n == "verify_member_access")
    assert verify["p_option_id"] == own_option


def test_reassign_date_rejects_non_uuid_option_id():
    trip_id, day_id = str(uuid4()), str(uuid4())
    sb = _ReassignSupabase(own_option_id=str(uuid4()), day_id=day_id)
    r = _call_reassign(sb, trip_id, day_id, "not-a-uuid")
    assert r.status_code == 422
    assert sb.rpc_calls == []


# --------------------------------------------------------------------------- #
# 8. Request-model bounds
# --------------------------------------------------------------------------- #


def test_trip_name_has_a_maximum_length():
    from pydantic import ValidationError

    from backend.app.models.schemas import CreateTripBody, UpdateTripBody

    with pytest.raises(ValidationError):
        CreateTripBody(name="x" * 5000)
    with pytest.raises(ValidationError):
        UpdateTripBody(name="x" * 5000)
    assert CreateTripBody(name="Paris").name == "Paris"


# --------------------------------------------------------------------------- #
# 9. JSON request bodies are size-bounded (uploads keep their own 5 MB bound)
# --------------------------------------------------------------------------- #


def _authed(user=None):
    user = user or uuid4()

    async def override_user():
        return user

    app.dependency_overrides[get_current_user_id] = override_user


def test_oversized_json_body_rejected_with_413_by_content_length():
    _authed()
    app.dependency_overrides[get_supabase_client] = lambda: _EmptySupabase()
    try:
        big = {"name": "x" * (3 * 1024 * 1024)}
        r = TestClient(app).post("/api/v1/trips", json=big)
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 413
    assert r.json() == {"detail": "Request body too large"}


def test_oversized_chunked_json_body_rejected_with_413():
    _authed()
    app.dependency_overrides[get_supabase_client] = lambda: _EmptySupabase()

    def chunks():
        yield b'{"name": "'
        for _ in range(40):
            yield b"x" * 100_000
        yield b'"}'

    try:
        r = TestClient(app).post(
            "/api/v1/trips", content=chunks(), headers={"content-type": "application/json"}
        )
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 413


def test_normal_json_body_still_accepted():
    _authed()
    sb = MagicMock()
    sb.rpc.return_value.execute.return_value = MagicMock(data=str(uuid4()))
    app.dependency_overrides[get_supabase_client] = lambda: sb
    try:
        r = TestClient(app).post("/api/v1/trips", json={"name": "Paris"})
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 201


# --------------------------------------------------------------------------- #
# 10. Photo downloads obey the master Google kill switch
# --------------------------------------------------------------------------- #


def test_place_photo_download_blocked_by_master_kill_switch(monkeypatch):
    from backend.app.core.config import get_settings
    from backend.app.services.place_photos import ensure_place_photo

    monkeypatch.setenv("GOOGLE_APIS_DISABLED", "1")
    get_settings.cache_clear()
    sb = MagicMock()
    sb.table.return_value.select.return_value.eq.return_value.execute.return_value = MagicMock(
        data=[]
    )
    places = MagicMock()
    reserve = MagicMock()
    try:
        out = ensure_place_photo(
            sb, places, "ChIJabc", "places/ChIJabc/photos/AbC123", reserve=reserve
        )
    finally:
        get_settings.cache_clear()
    assert out is None
    places.fetch_photo_bytes.assert_not_called()
    reserve.assert_not_called()


# --------------------------------------------------------------------------- #
# 11. Photo upload (CPU-heavy decode) has its own, tighter rate limit
# --------------------------------------------------------------------------- #


def test_photo_upload_has_a_dedicated_rate_limit():
    from backend.app.core.rate_limit import limiter
    from backend.app.routers.trip_locations import upload_location_photo

    key = f"{upload_location_photo.__module__}.{upload_location_photo.__name__}"
    limits = limiter._route_limits.get(key)
    assert limits, "upload_location_photo must be decorated with @limiter.limit"
    assert any("10 per 1 minute" in str(lim.limit) for lim in limits)


# --------------------------------------------------------------------------- #
# 12. place_photos is a global cache keyed by place id: the photo must belong to it
# --------------------------------------------------------------------------- #


def test_photo_resource_must_belong_to_the_given_place_id():
    from pydantic import ValidationError

    from backend.app.models.schemas import AddLocationBody

    ok = AddLocationBody(
        name="Louvre",
        google_place_id="ChIJabc123",
        photo_resource_name="places/ChIJabc123/photos/AbC_1",
    )
    assert ok.photo_resource_name.endswith("AbC_1")
    with pytest.raises(ValidationError):
        AddLocationBody(
            name="Louvre",
            google_place_id="ChIJabc123",
            photo_resource_name="places/ChIJOTHER/photos/AbC_1",
        )
