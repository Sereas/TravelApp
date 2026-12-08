"""Rate limiting tests.

Each test builds a self-contained minimal FastAPI app so they are fully
isolated from the main application.
"""

import base64
import json
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import UUID

from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address

# ---------------------------------------------------------------------------
# Import under test — will raise ImportError in Red phase
# ---------------------------------------------------------------------------
from backend.app.core.rate_limit import get_user_rate_limit_key

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _custom_429_handler(request: Request, exc: RateLimitExceeded):
    """Matches the production handler in main.py."""
    return JSONResponse(
        status_code=429,
        content={"detail": f"Rate limit exceeded: {exc.detail}"},
        headers={"Retry-After": "60"},
    )


def _build_app(limit_string: str, key_func=get_remote_address) -> tuple[FastAPI, TestClient]:
    """Build a minimal FastAPI app with a rate-limited endpoint."""
    test_limiter = Limiter(key_func=key_func)
    app = FastAPI()
    app.state.limiter = test_limiter

    from slowapi.middleware import SlowAPIMiddleware

    app.add_middleware(SlowAPIMiddleware)
    app.add_exception_handler(RateLimitExceeded, _custom_429_handler)

    @app.get("/ping")
    @test_limiter.limit(limit_string)
    async def ping(request: Request):
        return {"ok": True}

    return app, TestClient(app, raise_server_exceptions=False)


def _make_jwt_with_sub(sub: str) -> str:
    """Produce a minimal (unsigned) JWT whose payload contains `sub`."""
    header = base64.urlsafe_b64encode(b'{"alg":"HS256","typ":"JWT"}').rstrip(b"=").decode()
    payload_bytes = json.dumps({"sub": sub}).encode()
    payload = base64.urlsafe_b64encode(payload_bytes).rstrip(b"=").decode()
    return f"{header}.{payload}.fakesignature"


# ---------------------------------------------------------------------------
# Test 1: 429 is returned after the limit is exceeded
# ---------------------------------------------------------------------------


def test_rate_limit_returns_429_after_limit_exceeded():
    """First two requests succeed; third triggers 429."""
    _, client = _build_app("2/minute")

    r1 = client.get("/ping")
    r2 = client.get("/ping")
    r3 = client.get("/ping")

    assert r1.status_code == 200, "First request should succeed"
    assert r2.status_code == 200, "Second request should succeed"
    assert r3.status_code == 429, "Third request should be rate-limited"


# ---------------------------------------------------------------------------
# Test 2: 429 response includes Retry-After header
# ---------------------------------------------------------------------------


def test_rate_limit_response_includes_retry_after_header():
    """A 429 response must carry a Retry-After header."""
    _, client = _build_app("1/minute")

    client.get("/ping")  # consume the one allowed request
    r = client.get("/ping")

    assert r.status_code == 429
    assert "retry-after" in {h.lower() for h in r.headers}, (
        "429 response must include Retry-After header"
    )
    # RFC 7231: Retry-After must be an integer (seconds) or HTTP-date
    retry_after = r.headers.get("retry-after", r.headers.get("Retry-After", ""))
    assert retry_after.isdigit(), f"Retry-After must be an integer (seconds), got '{retry_after}'"


# ---------------------------------------------------------------------------
# Test 3: Rate limit buckets are per-user, not shared
# ---------------------------------------------------------------------------


def test_rate_limit_per_user_isolation():
    """Each user key has its own bucket; different users don't share quota."""

    # Key function that extracts a user identifier from a custom header so
    # we can control the bucket from the test client without a real JWT.
    def _header_key(request: Request) -> str:
        return request.headers.get("X-Test-User", get_remote_address(request))

    test_limiter = Limiter(key_func=_header_key)
    app = FastAPI()
    app.state.limiter = test_limiter

    from slowapi.middleware import SlowAPIMiddleware

    app.add_middleware(SlowAPIMiddleware)
    app.add_exception_handler(RateLimitExceeded, _custom_429_handler)

    @app.get("/ping")
    @test_limiter.limit("1/minute")
    async def ping(request: Request):
        return {"ok": True}

    client = TestClient(app, raise_server_exceptions=False)

    # Both users get their first request through
    ra1 = client.get("/ping", headers={"X-Test-User": "user-a"})
    rb1 = client.get("/ping", headers={"X-Test-User": "user-b"})
    assert ra1.status_code == 200, "user-a first request should succeed"
    assert rb1.status_code == 200, "user-b first request should succeed"

    # user-a's second request must be blocked; user-b's bucket is still unaffected above
    ra2 = client.get("/ping", headers={"X-Test-User": "user-a"})
    assert ra2.status_code == 429, "user-a second request should be rate-limited"


# ---------------------------------------------------------------------------
# Test 4: key is the VERIFIED user id (request.state.user_id), never a token claim
# ---------------------------------------------------------------------------


def _mock_request(headers: dict, user_id=None, host: str = "127.0.0.1"):
    mock_request = MagicMock(spec=Request)
    mock_request.headers = headers
    mock_request.client = MagicMock()
    mock_request.client.host = host
    mock_request.state = SimpleNamespace(**({"user_id": user_id} if user_id else {}))
    return mock_request


def test_user_key_uses_verified_user_id_from_request_state():
    uid = UUID("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")
    req = _mock_request({}, user_id=uid)
    assert get_user_rate_limit_key(req) == str(uid)


def test_user_key_ignores_unverified_token_sub():
    """A forged token (bad signature) must not land in the victim's bucket."""
    token = _make_jwt_with_sub("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee")
    req = _mock_request({"authorization": f"Bearer {token}"}, host="10.0.0.9")
    assert get_user_rate_limit_key(req) == "10.0.0.9"


# ---------------------------------------------------------------------------
# Test 5: falls back to IP when nothing verified is available
# ---------------------------------------------------------------------------


def test_user_key_falls_back_to_ip_on_bad_token():
    req = _mock_request({"authorization": "Bearer this-is-not-a-jwt"}, host="10.0.0.1")
    assert get_user_rate_limit_key(req) == "10.0.0.1"


def test_user_key_ignores_non_uuid_state_value():
    """Defensive: only a real UUID set by the auth dependency is trusted."""
    req = _mock_request({}, user_id="attacker-controlled", host="10.0.0.2")
    assert get_user_rate_limit_key(req) == "10.0.0.2"


# ---------------------------------------------------------------------------
# Test 6: end-to-end with the real auth dependency
# ---------------------------------------------------------------------------


def test_real_auth_dependency_buckets_per_verified_user(monkeypatch):
    import jwt as pyjwt
    from slowapi.middleware import SlowAPIMiddleware

    from backend.app.core.config import get_settings
    from backend.app.dependencies import get_current_user_id

    monkeypatch.setenv("SUPABASE_URL", "")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", "rl-secret")
    monkeypatch.delenv("AUTH_MODE", raising=False)
    get_settings.cache_clear()

    test_limiter = Limiter(key_func=get_user_rate_limit_key)
    app = FastAPI()
    app.state.limiter = test_limiter
    app.add_middleware(SlowAPIMiddleware)
    app.add_exception_handler(RateLimitExceeded, _custom_429_handler)

    @app.get("/me")
    @test_limiter.limit("1/minute")
    def me(request: Request, user_id: UUID = Depends(get_current_user_id)):
        return {"ok": True}

    def tok(sub, secret="rl-secret"):
        return pyjwt.encode(
            {"sub": sub, "aud": "authenticated", "exp": 4102444800}, secret, algorithm="HS256"
        )

    user_a = "11111111-1111-1111-1111-111111111111"
    user_b = "22222222-2222-2222-2222-222222222222"
    client = TestClient(app, raise_server_exceptions=False)
    h = lambda t: {"Authorization": f"Bearer {t}"}  # noqa: E731

    assert client.get("/me", headers=h(tok(user_a))).status_code == 200
    # Same IP, other verified user: own bucket
    assert client.get("/me", headers=h(tok(user_b))).status_code == 200
    # Forged tokens for user A (bad signature) are rejected and do not burn A's bucket
    for _ in range(3):
        assert client.get("/me", headers=h(tok(user_a, "wrong"))).status_code == 401
    # A's real second request is the one that gets limited
    assert client.get("/me", headers=h(tok(user_a))).status_code == 429


def test_storage_uri_setting_defaults_to_memory_and_is_configurable(monkeypatch):
    from backend.app.core.config import get_settings

    monkeypatch.delenv("RATE_LIMIT_STORAGE_URI", raising=False)
    get_settings.cache_clear()
    assert get_settings().rate_limit_storage_uri == "memory://"
    monkeypatch.setenv("RATE_LIMIT_STORAGE_URI", "redis://cache:6379")
    get_settings.cache_clear()
    assert get_settings().rate_limit_storage_uri == "redis://cache:6379"


# ---------------------------------------------------------------------------
# Default limits must apply to routes added via include_router
# ---------------------------------------------------------------------------


def test_default_limit_applies_to_included_router_routes_but_not_exempt():
    """Regression: FastAPI >= 0.16x hid included routes from slowapi's route lookup."""
    from fastapi import APIRouter

    from backend.app.core.rate_limit import DefaultLimitSlowAPIMiddleware

    test_limiter = Limiter(key_func=get_remote_address, default_limits=["2/minute"])
    app = FastAPI()
    app.state.limiter = test_limiter
    app.add_middleware(DefaultLimitSlowAPIMiddleware)
    app.add_exception_handler(RateLimitExceeded, _custom_429_handler)

    router = APIRouter(prefix="/items")

    @router.get("/{item_id}")
    async def item(item_id: str):
        return {"ok": True}

    @router.get("/probe/health")
    @test_limiter.exempt
    async def probe():
        return {"ok": True}

    app.include_router(router, prefix="/api/v1")
    client = TestClient(app, raise_server_exceptions=False)

    assert [client.get("/api/v1/items/probe/health").status_code for _ in range(5)] == [200] * 5
    assert [client.get("/api/v1/items/a").status_code for _ in range(3)] == [200, 200, 429]
