"""FastAPI dependencies: auth and shared services."""

import base64
from functools import lru_cache
from uuid import UUID

import jwt as pyjwt
import structlog
from fastapi import Depends, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import PyJWKClient
from starlette.concurrency import run_in_threadpool

from backend.app.clients.google_places import GooglePlacesClient, GooglePlacesDisabledError
from backend.app.clients.google_routes import GoogleRoutesClient
from backend.app.core.config import get_settings

logger: structlog.stdlib.BoundLogger = structlog.get_logger("auth")

_scheme = HTTPBearer(auto_error=False)


_JWKS_TIMEOUT_SECONDS = 5
_JWT_LEEWAY_SECONDS = 30


@lru_cache
def _get_jwk_client() -> PyJWKClient | None:
    """Create and cache the JWKS client (process lifetime).

    LOW-04: ``cache_keys=True`` caches signing keys but automatically fetches
    new keys when a token presents an unknown ``kid`` (key ID). This handles
    Supabase key rotation without needing a process restart.
    The fetch has a hard timeout so a slow JWKS endpoint cannot pin a worker.
    """
    settings = get_settings()
    if settings.supabase_url:
        jwks_url = f"{settings.supabase_url}/auth/v1/.well-known/jwks.json"
        return PyJWKClient(jwks_url, cache_keys=True, timeout=_JWKS_TIMEOUT_SECONDS)
    return None


def _verify_token(token: str) -> dict:
    """Verify a Supabase JWT according to the configured AUTH_MODE.

    jwks: asymmetric ES256 via the project JWKS. Never falls back to HS256, so a
        leaked/guessable shared secret cannot mint accepted tokens. Requires
        exp/iat/sub/aud/iss, issuer match, and role == "authenticated".
        JWKS network failures propagate (fail closed -> 401).
    hs256: shared secret (local/test). Requires exp/sub/aud; iss only if the
        issuer is configured explicitly.
    """
    settings = get_settings()

    if settings.auth_mode == "jwks":
        jwk_client = _get_jwk_client()
        if jwk_client is None:
            raise pyjwt.InvalidTokenError("JWKS is not configured")
        signing_key = jwk_client.get_signing_key_from_jwt(token)
        payload = pyjwt.decode(
            token,
            signing_key.key,
            algorithms=["ES256"],
            audience="authenticated",
            issuer=settings.supabase_jwt_issuer,
            leeway=_JWT_LEEWAY_SECONDS,
            options={"require": ["exp", "iat", "sub", "aud", "iss"]},
        )
        if payload.get("role") != "authenticated":
            raise pyjwt.InvalidTokenError("Token role is not 'authenticated'")
        return payload

    if not settings.supabase_jwt_secret:
        raise pyjwt.InvalidTokenError("No verification method available")

    explicit_issuer = settings.supabase_jwt_issuer_explicit
    required = ["exp", "sub", "aud"] + (["iss"] if explicit_issuer else [])
    kwargs: dict = {
        "algorithms": ["HS256"],
        "audience": "authenticated",
        "leeway": _JWT_LEEWAY_SECONDS,
        "options": {"require": required},
    }
    if explicit_issuer:
        kwargs["issuer"] = settings.supabase_jwt_issuer

    secret = settings.supabase_jwt_secret
    try:
        return pyjwt.decode(token, secret, **kwargs)
    except pyjwt.InvalidSignatureError:
        # Supabase dashboards show the secret base64-encoded; accept either form.
        return pyjwt.decode(token, base64.b64decode(secret), **kwargs)


async def get_current_user_id(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(_scheme),
) -> UUID:
    """
    Validate Supabase JWT from Authorization: Bearer <token>.
    Set authenticated user id on request state; return 401 if missing or invalid.

    The blocking work (JWKS fetch on a cold cache, signature check) runs in the
    threadpool. The dependency itself stays ``async`` so that binding
    ``user_id`` into structlog contextvars happens in the request's context
    (a sync dependency runs in a copied context and the binding would be lost
    for every later log line of the request).
    """
    user_id, email = await run_in_threadpool(_authenticate, request, credentials)
    request.state.user_id = user_id
    request.state.user_email = email
    structlog.contextvars.bind_contextvars(user_id=str(user_id))
    logger.debug("auth_success", user_id=str(user_id))
    return user_id


def _authenticate(
    request: Request, credentials: HTTPAuthorizationCredentials | None
) -> tuple[UUID, str | None]:
    """Blocking part of authentication. Raises 401 HTTPException on any failure."""
    settings = get_settings()
    if not settings.supabase_jwt_secret and not settings.supabase_url:
        logger.error("auth_failed", reason="no_jwt_verification_configured", error_category="auth")
        raise _auth_error("JWT verification not configured")

    if not credentials:
        logger.warning("auth_failed", reason="missing_authorization_header", error_category="auth")
        raise _auth_error("Missing Authorization header")

    token = credentials.credentials
    try:
        payload = _verify_token(token)
    except Exception:
        logger.warning("auth_failed", reason="invalid_or_expired_token", error_category="auth")
        raise _auth_error("Invalid or expired token") from None

    sub = payload.get("sub")
    if not sub:
        logger.warning("auth_failed", reason="token_missing_subject", error_category="auth")
        raise _auth_error("Token missing subject")

    try:
        user_id = UUID(sub)
    except (ValueError, TypeError):
        logger.warning("auth_failed", reason="invalid_subject", error_category="auth")
        raise _auth_error("Invalid subject in token") from None

    return user_id, payload.get("email")


async def get_current_user_email(request: Request) -> str | None:
    """Return the authenticated user's email from request state (set by get_current_user_id)."""
    return getattr(request.state, "user_email", None)


def get_google_places_client(request: Request) -> GooglePlacesClient:
    """Return the singleton GooglePlacesClient from app state, or raise if not configured."""
    client = getattr(request.app.state, "google_places_client", None)
    if client is None:
        raise GooglePlacesDisabledError("Google Places API not configured")
    return client


def get_google_places_client_optional(request: Request) -> GooglePlacesClient | None:
    """Return the singleton GooglePlacesClient from app state, or None if not configured."""
    return getattr(request.app.state, "google_places_client", None)


def get_google_routes_client(request: Request) -> GoogleRoutesClient | None:
    """Return the singleton GoogleRoutesClient from app state, or None if not configured."""
    return getattr(request.app.state, "google_routes_client", None)


def _auth_error(detail: str):
    from fastapi import HTTPException

    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )
