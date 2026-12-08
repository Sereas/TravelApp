"""Tests for JWT verification in auth dependency."""

import base64
from datetime import UTC, datetime
from unittest.mock import MagicMock, patch

import jwt
import structlog
from fastapi.testclient import TestClient

from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import _get_jwk_client
from backend.app.main import app
from backend.tests.conftest import TEST_USER_ID


class _StubSupabase:
    """Minimal stub so endpoints don't crash after auth passes."""

    def table(self, name: str):
        return self

    def select(self, *args):
        return self

    def eq(self, *args):
        return self

    def order(self, *args, **kwargs):
        return self

    def rpc(self, *args, **kwargs):
        return self

    def execute(self):
        return type("R", (), {"data": []})()


def _clear_caches():
    from backend.app.core.config import get_settings

    get_settings.cache_clear()
    _get_jwk_client.cache_clear()


def test_jwt_with_plain_string_secret(client: TestClient, monkeypatch):
    """JWT signed with plain HS256 string secret is accepted."""
    secret = "test-plain-secret"
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    monkeypatch.setenv("SUPABASE_URL", "")
    _clear_caches()

    now = datetime.now(UTC)
    token = jwt.encode(
        {
            "sub": TEST_USER_ID,
            "aud": "authenticated",
            "exp": datetime(now.year + 1, 1, 1, tzinfo=UTC),
        },
        secret,
        algorithm="HS256",
    )

    app.dependency_overrides[get_supabase_client] = _StubSupabase
    try:
        resp = client.get(
            "/api/v1/trips",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code != 401
    finally:
        app.dependency_overrides.clear()
        _clear_caches()


def test_jwt_with_base64_encoded_secret(client: TestClient, monkeypatch):
    """JWT signed with base64-decoded secret is accepted when config has base64 string."""
    raw_secret = b"this-is-a-64-byte-raw-secret-for-testing-supabase-jwt-handling!!"
    b64_secret = base64.b64encode(raw_secret).decode()
    monkeypatch.setenv("SUPABASE_JWT_SECRET", b64_secret)
    monkeypatch.setenv("SUPABASE_URL", "")
    _clear_caches()

    now = datetime.now(UTC)
    token = jwt.encode(
        {
            "sub": TEST_USER_ID,
            "aud": "authenticated",
            "exp": datetime(now.year + 1, 1, 1, tzinfo=UTC),
        },
        raw_secret,
        algorithm="HS256",
    )

    app.dependency_overrides[get_supabase_client] = _StubSupabase
    try:
        resp = client.get(
            "/api/v1/trips",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code != 401
    finally:
        app.dependency_overrides.clear()
        _clear_caches()


def test_jwt_expired_token_returns_401(client: TestClient, monkeypatch):
    """Expired JWT returns 401."""
    secret = "test-secret"
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    monkeypatch.setenv("SUPABASE_URL", "")
    _clear_caches()

    token = jwt.encode(
        {"sub": TEST_USER_ID, "exp": datetime(2020, 1, 1, tzinfo=UTC)},
        secret,
        algorithm="HS256",
    )

    try:
        resp = client.get(
            "/api/v1/trips",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code == 401
        assert "Invalid or expired token" in resp.json()["detail"]
    finally:
        _clear_caches()


def test_jwt_wrong_secret_returns_401(client: TestClient, monkeypatch):
    """JWT signed with wrong secret returns 401."""
    monkeypatch.setenv("SUPABASE_JWT_SECRET", "correct-secret")
    monkeypatch.setenv("SUPABASE_URL", "")
    _clear_caches()

    now = datetime.now(UTC)
    token = jwt.encode(
        {"sub": TEST_USER_ID, "exp": datetime(now.year + 1, 1, 1, tzinfo=UTC)},
        "wrong-secret",
        algorithm="HS256",
    )

    try:
        resp = client.get(
            "/api/v1/trips",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code == 401
    finally:
        _clear_caches()


def test_jwt_missing_sub_returns_401(client: TestClient, monkeypatch):
    """JWT without sub claim returns 401."""
    secret = "test-secret"
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    monkeypatch.setenv("SUPABASE_URL", "")
    _clear_caches()

    now = datetime.now(UTC)
    token = jwt.encode(
        {"exp": datetime(now.year + 1, 1, 1, tzinfo=UTC), "aud": "authenticated"},
        secret,
        algorithm="HS256",
    )

    try:
        resp = client.get(
            "/api/v1/trips",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code == 401
    finally:
        _clear_caches()


def test_jwt_malformed_token_returns_401(client: TestClient, monkeypatch):
    """Completely invalid token string returns 401."""
    monkeypatch.setenv("SUPABASE_JWT_SECRET", "test-secret")
    monkeypatch.setenv("SUPABASE_URL", "")
    _clear_caches()

    try:
        resp = client.get(
            "/api/v1/trips",
            headers={"Authorization": "Bearer not-a-real-jwt-token"},
        )
        assert resp.status_code == 401
    finally:
        _clear_caches()


def test_successful_auth_binds_user_id_to_structlog_context(client: TestClient, monkeypatch):
    """After successful auth, user_id is bound to structlog contextvars."""
    secret = "test-plain-secret"
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    monkeypatch.setenv("SUPABASE_URL", "")
    _clear_caches()

    now = datetime.now(UTC)
    token = jwt.encode(
        {
            "sub": TEST_USER_ID,
            "aud": "authenticated",
            "exp": datetime(now.year + 1, 1, 1, tzinfo=UTC),
        },
        secret,
        algorithm="HS256",
    )

    captured_user_id = {}

    class _CapturingSupabase(_StubSupabase):
        def execute(self):
            ctx = structlog.contextvars.get_contextvars()
            captured_user_id.update(ctx)
            return type("R", (), {"data": []})()

    app.dependency_overrides[get_supabase_client] = _CapturingSupabase
    try:
        resp = client.get(
            "/api/v1/trips",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code != 401
        assert captured_user_id.get("user_id") == TEST_USER_ID
    finally:
        app.dependency_overrides.clear()
        _clear_caches()


# ---------------------------------------------------------------------------
# CRIT-01: Audience enforcement in the HS256 path
# ---------------------------------------------------------------------------


def test_hs256_without_audience_returns_401(client: TestClient, monkeypatch):
    """[RED] Token with NO aud claim must be rejected with 401.

    Currently fails because _verify_token uses options={"verify_aud": False}
    on both HS256 decode attempts, so tokens without aud are accepted.
    """
    secret = "test-aud-secret"
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    monkeypatch.setenv("SUPABASE_URL", "")
    _clear_caches()

    now = datetime.now(UTC)
    # Deliberately omit "aud" so the token carries no audience claim.
    token = jwt.encode(
        {"sub": TEST_USER_ID, "exp": datetime(now.year + 1, 1, 1, tzinfo=UTC)},
        secret,
        algorithm="HS256",
    )

    app.dependency_overrides[get_supabase_client] = _StubSupabase
    try:
        resp = client.get(
            "/api/v1/trips",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code == 401, (
            "Expected 401 for token without aud claim, "
            f"got {resp.status_code}. "
            "Fix: remove options={'verify_aud': False} from HS256 decode path."
        )
    finally:
        app.dependency_overrides.clear()
        _clear_caches()


def test_hs256_with_wrong_audience_returns_401(client: TestClient, monkeypatch):
    """[RED] Token with aud='wrong-audience' must be rejected with 401.

    Currently fails because verify_aud is disabled for both HS256 attempts.
    """
    secret = "test-aud-secret"
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    monkeypatch.setenv("SUPABASE_URL", "")
    _clear_caches()

    now = datetime.now(UTC)
    token = jwt.encode(
        {
            "sub": TEST_USER_ID,
            "aud": "wrong-audience",
            "exp": datetime(now.year + 1, 1, 1, tzinfo=UTC),
        },
        secret,
        algorithm="HS256",
    )

    app.dependency_overrides[get_supabase_client] = _StubSupabase
    try:
        resp = client.get(
            "/api/v1/trips",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code == 401, (
            "Expected 401 for token with wrong audience, "
            f"got {resp.status_code}. "
            "Fix: enforce aud='authenticated' in HS256 decode path."
        )
    finally:
        app.dependency_overrides.clear()
        _clear_caches()


def test_hs256_with_correct_audience_succeeds(client: TestClient, monkeypatch):
    """[GREEN baseline] Token with aud='authenticated' must be accepted.

    This test must pass both before AND after the CRIT-01 fix — it confirms
    that tightening audience validation does not break valid tokens.
    """
    secret = "test-aud-secret"
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    monkeypatch.setenv("SUPABASE_URL", "")
    _clear_caches()

    now = datetime.now(UTC)
    token = jwt.encode(
        {
            "sub": TEST_USER_ID,
            "aud": "authenticated",
            "exp": datetime(now.year + 1, 1, 1, tzinfo=UTC),
        },
        secret,
        algorithm="HS256",
    )

    app.dependency_overrides[get_supabase_client] = _StubSupabase
    try:
        resp = client.get(
            "/api/v1/trips",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert resp.status_code != 401, (
            f"Expected success for token with aud='authenticated', got {resp.status_code}."
        )
    finally:
        app.dependency_overrides.clear()
        _clear_caches()


# ---------------------------------------------------------------------------
# CRIT-02: JWKS error handling — network errors must NOT fall through to HS256
# ---------------------------------------------------------------------------


def test_jwks_connection_error_does_not_fallback_to_hs256(client: TestClient, monkeypatch):
    """PyJWKClientConnectionError from JWKS must result in 401, not HS256 fallback.

    PyJWT wraps network errors in PyJWKClientConnectionError (a subclass of
    PyJWTError).  The fix must re-raise this specific exception before the
    general PyJWTError catch, so the HS256 path is never reached.
    """
    from jwt.exceptions import PyJWKClientConnectionError

    secret = "test-secret"
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    _clear_caches()

    now = datetime.now(UTC)
    token = jwt.encode(
        {
            "sub": TEST_USER_ID,
            "aud": "authenticated",
            "exp": datetime(now.year + 1, 1, 1, tzinfo=UTC),
        },
        secret,
        algorithm="HS256",
    )

    mock_jwk_client = MagicMock()
    mock_jwk_client.get_signing_key_from_jwt.side_effect = PyJWKClientConnectionError(
        'Fail to fetch data from the url, err: "Connection refused"'
    )

    app.dependency_overrides[get_supabase_client] = _StubSupabase
    try:
        with patch("backend.app.dependencies._get_jwk_client", return_value=mock_jwk_client):
            resp = client.get(
                "/api/v1/trips",
                headers={"Authorization": f"Bearer {token}"},
            )
        assert resp.status_code == 401, (
            "Expected 401 when JWKS raises PyJWKClientConnectionError, "
            f"got {resp.status_code}. "
            "Fix: re-raise PyJWKClientConnectionError before the PyJWTError catch."
        )
    finally:
        app.dependency_overrides.clear()
        _clear_caches()


def test_jwks_timeout_wrapped_error_does_not_fallback_to_hs256(client: TestClient, monkeypatch):
    """PyJWKClientConnectionError wrapping a timeout must also result in 401.

    PyJWT catches TimeoutError internally and wraps it in
    PyJWKClientConnectionError.  This test confirms the wrapper is also
    handled correctly.
    """
    from jwt.exceptions import PyJWKClientConnectionError

    secret = "test-secret"
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", secret)
    _clear_caches()

    now = datetime.now(UTC)
    token = jwt.encode(
        {
            "sub": TEST_USER_ID,
            "aud": "authenticated",
            "exp": datetime(now.year + 1, 1, 1, tzinfo=UTC),
        },
        secret,
        algorithm="HS256",
    )

    mock_jwk_client = MagicMock()
    mock_jwk_client.get_signing_key_from_jwt.side_effect = PyJWKClientConnectionError(
        'Fail to fetch data from the url, err: "timed out"'
    )

    app.dependency_overrides[get_supabase_client] = _StubSupabase
    try:
        with patch("backend.app.dependencies._get_jwk_client", return_value=mock_jwk_client):
            resp = client.get(
                "/api/v1/trips",
                headers={"Authorization": f"Bearer {token}"},
            )
        assert resp.status_code == 401, (
            "Expected 401 when JWKS raises TimeoutError, "
            f"got {resp.status_code}. "
            "Fix: catch only jwt exceptions in the JWKS block, not bare Exception."
        )
    finally:
        app.dependency_overrides.clear()
        _clear_caches()


# ---------------------------------------------------------------------------
# CRIT-03: Settings must not silently fall back to anon key
# ---------------------------------------------------------------------------


def test_missing_service_role_key_raises_error(monkeypatch):
    """[RED] Settings() must raise when SUPABASE_URL is set but SERVICE_ROLE_KEY is absent.

    Currently fails because Settings.__init__ silently assigns
    supabase_key = service_key or anon_key with no error or warning.
    Fix: raise ValueError (or similar) when supabase_url is non-empty and
    SUPABASE_SERVICE_ROLE_KEY resolves to an empty string.
    """
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "")
    monkeypatch.setenv("SUPABASE_ANON_KEY", "anon-key-value")

    from backend.app.core.config import Settings, get_settings

    get_settings.cache_clear()
    try:
        import pytest

        with pytest.raises((ValueError, RuntimeError)):
            Settings()
    finally:
        get_settings.cache_clear()


# ---------------------------------------------------------------------------
# H4: explicit AUTH_MODE, strict claims, no HS256 fallback in jwks mode
# ---------------------------------------------------------------------------

_SUPABASE_URL = "https://example.supabase.co"
_ISSUER = f"{_SUPABASE_URL}/auth/v1"
_HS_SECRET = "hs-secret-that-must-not-work-in-jwks-mode"


def _ec_keypair():
    from cryptography.hazmat.primitives.asymmetric import ec

    private = ec.generate_private_key(ec.SECP256R1())
    return private, private.public_key()


def _jwks_env(monkeypatch, **extra):
    monkeypatch.setenv("SUPABASE_URL", _SUPABASE_URL)
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "service-key")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", _HS_SECRET)
    monkeypatch.delenv("AUTH_MODE", raising=False)
    monkeypatch.delenv("APP_ENV", raising=False)
    for k, v in extra.items():
        monkeypatch.setenv(k, v)
    _clear_caches()


def _es_token(private, **overrides):
    now = int(datetime.now(UTC).timestamp())
    claims = {
        "sub": TEST_USER_ID,
        "aud": "authenticated",
        "iss": _ISSUER,
        "role": "authenticated",
        "iat": now,
        "exp": now + 3600,
    }
    claims.update(overrides)
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, private, algorithm="ES256")


def _fake_jwk_client(public_key):
    from types import SimpleNamespace

    client = MagicMock()
    client.get_signing_key_from_jwt.return_value = SimpleNamespace(key=public_key)
    return client


def _verify_with(public_key, token):
    from backend.app.dependencies import _verify_token

    with patch(
        "backend.app.dependencies._get_jwk_client", return_value=_fake_jwk_client(public_key)
    ):
        return _verify_token(token)


def test_auth_mode_defaults(monkeypatch):
    from backend.app.core.config import Settings

    monkeypatch.delenv("AUTH_MODE", raising=False)
    monkeypatch.setenv("SUPABASE_URL", "")
    assert Settings().auth_mode == "hs256"
    monkeypatch.setenv("SUPABASE_URL", _SUPABASE_URL)
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "k")
    s = Settings()
    assert s.auth_mode == "jwks"
    assert s.supabase_jwt_issuer == _ISSUER


def test_production_with_hs256_refuses_to_start(monkeypatch):
    import pytest

    from backend.app.core.config import Settings

    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("SUPABASE_URL", "")
    monkeypatch.delenv("AUTH_MODE", raising=False)
    with pytest.raises(ValueError, match="hs256"):
        Settings()

    monkeypatch.setenv("SUPABASE_URL", _SUPABASE_URL)
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "k")
    monkeypatch.setenv("AUTH_MODE", "hs256")
    with pytest.raises(ValueError, match="hs256"):
        Settings()

    monkeypatch.setenv("AUTH_MODE", "jwks")
    assert Settings().auth_mode == "jwks"


def test_invalid_auth_mode_rejected(monkeypatch):
    import pytest

    from backend.app.core.config import Settings

    monkeypatch.setenv("AUTH_MODE", "none")
    with pytest.raises(ValueError, match="AUTH_MODE"):
        Settings()


def test_jwks_mode_accepts_valid_es256_token(monkeypatch):
    _jwks_env(monkeypatch)
    private, public = _ec_keypair()
    payload = _verify_with(public, _es_token(private))
    assert payload["sub"] == TEST_USER_ID


def test_jwks_mode_rejects_hs256_token_even_with_secret(monkeypatch):
    import pytest
    from jwt.exceptions import PyJWKClientError

    from backend.app.dependencies import _verify_token

    _jwks_env(monkeypatch)
    now = int(datetime.now(UTC).timestamp())
    token = jwt.encode(
        {"sub": TEST_USER_ID, "aud": "authenticated", "iss": _ISSUER, "iat": now, "exp": now + 99},
        _HS_SECRET,
        algorithm="HS256",
    )
    mock_client = MagicMock()
    mock_client.get_signing_key_from_jwt.side_effect = PyJWKClientError("no matching key")
    with (
        patch("backend.app.dependencies._get_jwk_client", return_value=mock_client),
        pytest.raises(jwt.PyJWTError),
    ):
        _verify_token(token)


def test_jwks_mode_expired_token_is_not_retried_with_hs256(monkeypatch):
    import pytest

    _jwks_env(monkeypatch)
    private, public = _ec_keypair()
    now = int(datetime.now(UTC).timestamp())
    with pytest.raises(jwt.ExpiredSignatureError):
        _verify_with(public, _es_token(private, exp=now - 3600, iat=now - 7200))


def test_jwks_mode_requires_exp(monkeypatch):
    import pytest

    _jwks_env(monkeypatch)
    private, public = _ec_keypair()
    with pytest.raises(jwt.MissingRequiredClaimError):
        _verify_with(public, _es_token(private, exp=None))


def test_jwks_mode_rejects_wrong_issuer(monkeypatch):
    import pytest

    _jwks_env(monkeypatch)
    private, public = _ec_keypair()
    with pytest.raises(jwt.InvalidIssuerError):
        _verify_with(public, _es_token(private, iss="https://evil.example/auth/v1"))


def test_jwks_mode_requires_authenticated_role(monkeypatch):
    import pytest

    _jwks_env(monkeypatch)
    private, public = _ec_keypair()
    with pytest.raises(jwt.InvalidTokenError):
        _verify_with(public, _es_token(private, role="anon"))
    with pytest.raises(jwt.InvalidTokenError):
        _verify_with(public, _es_token(private, role=None))


def test_jwks_mode_issuer_override(monkeypatch):
    _jwks_env(monkeypatch, SUPABASE_JWT_ISSUER="https://custom.example/auth/v1")
    private, public = _ec_keypair()
    payload = _verify_with(public, _es_token(private, iss="https://custom.example/auth/v1"))
    assert payload["iss"] == "https://custom.example/auth/v1"


def test_jwks_mode_tolerates_small_clock_skew(monkeypatch):
    _jwks_env(monkeypatch)
    private, public = _ec_keypair()
    now = int(datetime.now(UTC).timestamp())
    # expired 10 seconds ago: inside the 30s leeway
    assert _verify_with(public, _es_token(private, exp=now - 10))["sub"] == TEST_USER_ID


def test_hs256_mode_requires_exp(monkeypatch):
    import pytest

    from backend.app.dependencies import _verify_token

    monkeypatch.setenv("SUPABASE_URL", "")
    monkeypatch.setenv("SUPABASE_JWT_SECRET", "s")
    monkeypatch.delenv("AUTH_MODE", raising=False)
    _clear_caches()
    token = jwt.encode({"sub": TEST_USER_ID, "aud": "authenticated"}, "s", algorithm="HS256")
    with pytest.raises(jwt.MissingRequiredClaimError):
        _verify_token(token)


def test_jwks_client_is_created_with_timeout(monkeypatch):
    _jwks_env(monkeypatch)
    with patch("backend.app.dependencies.PyJWKClient") as ctor:
        _get_jwk_client.cache_clear()
        _get_jwk_client()
    assert ctor.call_args.kwargs["timeout"] == 5
    _clear_caches()


def test_token_verification_runs_in_threadpool(client: TestClient, monkeypatch):
    """Blocking JWKS/signature work must not run on the event loop (A5)."""
    from starlette.concurrency import run_in_threadpool as real

    monkeypatch.setenv("SUPABASE_JWT_SECRET", "s")
    monkeypatch.setenv("SUPABASE_URL", "")
    _clear_caches()
    calls = []

    async def spy(fn, *args, **kwargs):
        calls.append(fn.__name__)
        return await real(fn, *args, **kwargs)

    now = datetime.now(UTC)
    token = jwt.encode(
        {
            "sub": TEST_USER_ID,
            "aud": "authenticated",
            "exp": datetime(now.year + 1, 1, 1, tzinfo=UTC),
        },
        "s",
        algorithm="HS256",
    )
    app.dependency_overrides[get_supabase_client] = _StubSupabase
    try:
        with patch("backend.app.dependencies.run_in_threadpool", spy):
            resp = client.get("/api/v1/trips", headers={"Authorization": f"Bearer {token}"})
        assert resp.status_code != 401
        assert "_authenticate" in calls
    finally:
        app.dependency_overrides.clear()
        _clear_caches()
