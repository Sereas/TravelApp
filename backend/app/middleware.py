"""ASGI middleware for structured request/response logging."""

import time
import uuid

import structlog
from fastapi import HTTPException
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

from backend.app.core import analytics
from backend.app.core.client_ip import xff_chain

logger: structlog.stdlib.BoundLogger = structlog.get_logger("http")

# Route templates to log at DEBUG level (probes generate noise at INFO).
_QUIET_PATHS = {"/health", "/healthz", "/ready"}

_UNMATCHED = "<unmatched>"


def route_template(request: Request) -> str:
    """Return the matched route template (e.g. ``/api/v1/shared/{share_token}``).

    Never falls back to the raw request path: share and invite tokens are path
    parameters and must not reach the logs (audit S3).

    FastAPI >= 0.16x no longer flattens ``include_router`` prefixes into the
    matched route: ``scope["route"].path_format`` is prefix-less. The full
    template lives on the effective route context FastAPI stores in
    ``scope["fastapi"]`` (a private structure, so read defensively and fall
    back to the prefix-less template rather than anything derived from the
    request path).
    """
    fastapi_scope = request.scope.get("fastapi")
    if isinstance(fastapi_scope, dict):
        ctx = fastapi_scope.get("effective_route_context")
        full = getattr(ctx, "path_format", None)
        if isinstance(full, str) and full:
            return full
    route = request.scope.get("route")
    return getattr(route, "path_format", None) or getattr(route, "path", None) or _UNMATCHED


class RequestLoggingMiddleware(BaseHTTPMiddleware):
    """Log every HTTP request with method, route template, status, and duration.

    Raw paths and query strings are never logged (they can carry secrets).
    """

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        request_id = str(uuid.uuid4())
        structlog.contextvars.clear_contextvars()
        structlog.contextvars.bind_contextvars(request_id=request_id)
        # Shared via the ASGI scope so outer exception handlers can read it.
        request.state.request_id = request_id

        start = time.perf_counter()
        method = request.method
        xff = xff_chain(request.headers)

        try:
            response = await call_next(request)
        except Exception:
            duration_ms = round((time.perf_counter() - start) * 1000, 1)
            logger.error(
                "request_error",
                method=method,
                path=route_template(request),
                duration_ms=duration_ms,
                error_category="internal",
                exc_info=True,
            )
            analytics.capture_api_request(
                request, route_template(request), 500, duration_ms, request_id
            )
            raise

        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        status_code = response.status_code
        path = route_template(request)

        if path in _QUIET_PATHS and status_code < 400:
            log = logger.debug
        elif status_code >= 500:
            log = logger.error
        elif status_code >= 400:
            log = logger.warning
        else:
            log = logger.info

        log(
            "request_completed",
            method=method,
            path=path,
            status_code=status_code,
            duration_ms=duration_ms,
            # Calibration for TRUSTED_PROXY_HOPS: per-entry class letters, never the values.
            xff_chain=xff,
        )

        analytics.capture_api_request(request, path, status_code, duration_ms, request_id)

        response.headers["X-Request-ID"] = request_id
        return response


# Swagger UI / ReDoc load scripts from a CDN, so the locked-down CSP is skipped for them
# (they are only served outside production).
_DOCS_PATHS = ("/docs", "/redoc", "/openapi.json")
_API_CSP = "default-src 'none'; frame-ancestors 'none'"


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Inject HTTP security headers on every response (JSON API profile)."""

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        response = await call_next(request)
        headers = response.headers
        headers["X-Content-Type-Options"] = "nosniff"
        headers["X-Frame-Options"] = "DENY"
        headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        # Ignored over plain http (local dev); effective once served over TLS.
        headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
        headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        path = request.url.path
        if not path.startswith(_DOCS_PATHS):
            headers["Content-Security-Policy"] = _API_CSP
        # Authenticated and capability-URL responses must never sit in a shared cache.
        if path.startswith("/api/") and "cache-control" not in headers:
            headers["Cache-Control"] = "no-store"
        return response


# Largest accepted JSON/form body for /api/ (the biggest legitimate payloads are batch
# location imports, well under 1 MiB). Photo uploads enforce their own, larger bound.
MAX_BODY_BYTES = 2 * 1024 * 1024
_TOO_LARGE_DETAIL = "Request body too large"


class BodySizeLimitMiddleware:
    """Refuse oversized request bodies before they are buffered or parsed (pure ASGI).

    A declared ``Content-Length`` over the limit gets an immediate 413. A body without a
    usable length (chunked transfer) is counted as it streams and aborted with 413 as soon
    as it crosses the limit. Upload routes (``.../photo``) are exempt: their route class
    applies the 5 MB file ceiling.
    """

    def __init__(self, app, max_bytes: int = MAX_BODY_BYTES) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["path"].endswith("/photo"):
            await self.app(scope, receive, send)
            return

        declared = dict(scope["headers"]).get(b"content-length")
        if declared and declared.isdigit() and int(declared) > self.max_bytes:
            await self._reject(scope, receive, send)
            return

        received = 0

        async def bounded_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    raise HTTPException(status_code=413, detail=_TOO_LARGE_DETAIL)
            return message

        await self.app(scope, bounded_receive, send)

    @staticmethod
    async def _reject(scope, receive, send) -> None:
        from starlette.responses import JSONResponse

        response = JSONResponse(status_code=413, content={"detail": _TOO_LARGE_DETAIL})
        await response(scope, receive, send)
