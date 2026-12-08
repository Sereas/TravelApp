"""Rate limiting configuration for FastAPI endpoints.

Uses slowapi. Storage defaults to in-memory (single process); set
``RATE_LIMIT_STORAGE_URI`` (e.g. ``redis://...``) so multiple instances share
counters. Authenticated endpoints are keyed by the *verified* user id that the
auth dependency stores on ``request.state``; everything else is keyed by client IP.
"""

from __future__ import annotations

from uuid import UUID

from slowapi import Limiter
from slowapi.middleware import (
    SlowAPIMiddleware,
    _find_route_handler,
    _should_exempt,
    sync_check_limits,
)
from slowapi.util import get_remote_address
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Match

from backend.app.core.config import get_settings


def get_user_rate_limit_key(request: Request) -> str:
    """Bucket key: verified user id when available, else client IP.

    ``request.state.user_id`` is only set by ``get_current_user_id`` after the JWT
    signature, expiry, audience and issuer were verified. Route-level limits run
    after dependencies, so authenticated routes get a per-user bucket. Token
    contents are never decoded here: an unverified ``sub`` would let anyone spend
    another user's quota.
    """
    user_id = getattr(request.state, "user_id", None)
    if isinstance(user_id, UUID):
        return str(user_id)
    return get_remote_address(request)


limiter = Limiter(
    key_func=get_user_rate_limit_key,
    default_limits=["100/minute"],
    storage_uri=get_settings().rate_limit_storage_uri,
)


def _find_handler(app, scope):
    """Resolve the endpoint for ``scope``, seeing through ``include_router``.

    slowapi's own lookup walks ``app.routes`` and needs ``route.endpoint``. Since
    FastAPI 0.16x included routers appear there as opaque ``_IncludedRouter``
    entries, so slowapi found no handler and silently skipped the *default*
    limit for every router-defined route. ``iter_route_contexts`` flattens them.
    """
    try:
        from fastapi.routing import iter_route_contexts
    except ImportError:  # older FastAPI: app.routes is already flat
        return _find_route_handler(app.routes, scope)
    handler = None
    for ctx in iter_route_contexts(app.routes):
        match, _ = ctx.matches(scope)
        if match == Match.FULL and getattr(ctx, "endpoint", None) is not None:
            handler = ctx.endpoint
    return handler


class DefaultLimitSlowAPIMiddleware(SlowAPIMiddleware):
    """SlowAPIMiddleware that still applies default limits to included routers."""

    async def dispatch(self, request: Request, call_next) -> Response:
        app = request.app
        limiter: Limiter = app.state.limiter
        if not limiter.enabled:
            return await call_next(request)

        handler = _find_handler(app, request.scope)
        if _should_exempt(limiter, handler):
            return await call_next(request)

        error_response, should_inject_headers = sync_check_limits(limiter, request, handler, app)
        if error_response is not None:
            return error_response

        response = await call_next(request)
        if should_inject_headers:
            response = limiter._inject_headers(response, request.state.view_rate_limit)
        return response
