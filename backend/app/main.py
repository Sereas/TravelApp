"""FastAPI application: auth and trips (MVP Slice 2)."""

import os
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

import anyio.to_thread
import httpx
import structlog
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from slowapi.errors import RateLimitExceeded

from backend.app.clients.google_places import GooglePlacesClient, GooglePlacesDisabledError
from backend.app.clients.google_routes import GoogleRoutesClient, GoogleRoutesDisabledError
from backend.app.core import analytics
from backend.app.core.config import get_settings
from backend.app.core.logging import setup_logging
from backend.app.core.rate_limit import DefaultLimitSlowAPIMiddleware, limiter
from backend.app.middleware import (
    BodySizeLimitMiddleware,
    RequestLoggingMiddleware,
    SecurityHeadersMiddleware,
    route_template,
)
from backend.app.routers import (
    infra,
    itinerary_days,
    itinerary_option_locations,
    itinerary_options,
    itinerary_routes,
    itinerary_tree,
    location_bookings,
    locations_google,
    shared_trips,
    trip_locations,
    trip_members,
    trips,
)

setup_logging()

_logger = structlog.get_logger("lifespan")

_cors_origins = get_settings().cors_origins


@asynccontextmanager
async def _lifespan(application: FastAPI) -> AsyncGenerator[None]:
    """Create singleton Google API clients at startup, close on shutdown."""
    settings = get_settings()
    # A5: sync Supabase calls run in anyio's worker threads; the default limit (40)
    # is configurable so long-trip fan-out does not queue behind it.
    anyio.to_thread.current_default_thread_limiter().total_tokens = settings.threadpool_size
    _logger.info(
        "app_startup",
        auth_mode=settings.auth_mode,
        app_env=settings.app_env,
        threadpool_size=settings.threadpool_size,
        log_level=os.getenv("LOG_LEVEL", "INFO").upper(),
        log_format=os.getenv("LOG_FORMAT", "json").lower(),
        supabase_url_set=bool(settings.supabase_url),
        google_places_configured=bool(settings.google_places_api_key),
        google_routes_configured=bool(settings.google_routes_api_key),
        jwt_secret_set=bool(settings.supabase_jwt_secret),
        cors_origin_count=len(_cors_origins),
    )

    analytics.init_analytics(settings)

    # Google Places client
    places_client: GooglePlacesClient | None = None
    try:
        api_key = settings.google_places_api_key or ""
        places_client = GooglePlacesClient(api_key)
        _logger.info("google_places_client_ready")
    except GooglePlacesDisabledError:
        _logger.info("google_places_client_disabled")

    # Google Routes client
    routes_client: GoogleRoutesClient | None = None
    try:
        api_key = settings.google_routes_api_key or ""
        routes_client = GoogleRoutesClient(api_key)
        _logger.info("google_routes_client_ready")
    except GoogleRoutesDisabledError:
        _logger.info("google_routes_client_disabled")

    application.state.google_places_client = places_client
    application.state.google_routes_client = routes_client

    yield

    if places_client is not None:
        places_client.close()
        _logger.info("google_places_client_closed")
    if routes_client is not None:
        routes_client.close()
        _logger.info("google_routes_client_closed")
    analytics.shutdown_analytics()


def _docs_kwargs(app_env: str) -> dict[str, None]:
    """Docs and the OpenAPI schema map every endpoint: not served in production."""
    if app_env == "production":
        return {"docs_url": None, "redoc_url": None, "openapi_url": None}
    return {}


app = FastAPI(
    title="Travel App API",
    description="MVP Core Trip Planning",
    lifespan=_lifespan,
    **_docs_kwargs(get_settings().app_env),
)

# Rate limiting (slowapi)
app.state.limiter = limiter


@app.exception_handler(RateLimitExceeded)
async def _rate_limit_exceeded_handler(request, exc: RateLimitExceeded):
    # exc.detail is human-readable (e.g. "3 per 1 minute").
    # RFC 7231 requires Retry-After to be an integer (seconds) or HTTP-date.
    retry_after = "60"
    return JSONResponse(
        status_code=429,
        content={"detail": f"Rate limit exceeded: {exc.detail}"},
        headers={"Retry-After": retry_after},
    )


@app.exception_handler(GooglePlacesDisabledError)
async def _google_places_disabled_handler(request, exc):
    _logger.warning(
        "google_places_disabled_request",
        path=route_template(request),
        error_category="external_api",
    )
    return JSONResponse(
        status_code=503,
        content={"detail": "Google integration is not configured"},
    )


@app.exception_handler(httpx.TransportError)
async def _upstream_unavailable_handler(request, exc: httpx.TransportError):
    """Database / storage / Google unreachable or timed out: generic 503, no internals.

    Registered for a specific class so the response still passes through the CORS and
    security-header middleware (a bare ``Exception`` handler runs outside them).
    """
    _logger.error(
        "upstream_unavailable",
        path=route_template(request),
        error_type=type(exc).__name__,
        error_category="infra",
    )
    distinct_id, _ = analytics.request_identity(request)
    analytics.capture_event(
        "upstream_unavailable",
        distinct_id,
        {"error_type": type(exc).__name__, "route": route_template(request)},
    )
    return JSONResponse(status_code=503, content={"detail": "Service temporarily unavailable"})


@app.exception_handler(Exception)
async def _unhandled_exception_handler(request, exc: Exception):
    """Last resort: never return stack traces or driver/DB error text to the client."""
    distinct_id, _ = analytics.request_identity(request)
    analytics.capture_exception(
        exc,
        distinct_id,
        {
            "route": route_template(request),
            "method": request.method,
            "request_id": getattr(request.state, "request_id", None),
        },
    )
    return JSONResponse(status_code=500, content={"detail": "Internal server error"})


# Middleware stack: Starlette applies add_middleware in LIFO order.
# SecurityHeadersMiddleware must be outermost (registered first) so it
# wraps CORS preflight responses that CORSMiddleware short-circuits.
# SlowAPIMiddleware sits between logging and CORS so 429s are logged
# and security headers are applied to rate-limited responses.
app.add_middleware(BodySizeLimitMiddleware)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(RequestLoggingMiddleware)
app.add_middleware(DefaultLimitSlowAPIMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[
        "X-Itinerary-Ownership-Ms",
        "X-Itinerary-Rpc-Ms",
        "X-Itinerary-Build-Ms",
        "X-Itinerary-Rows",
        "X-Locations-Ownership-Ms",
        "X-Locations-Query-Ms",
        "X-Locations-Photo-Ms",
        "X-Locations-Rows",
        "Retry-After",
    ],
)

app.include_router(infra.router)
app.include_router(trips.router, prefix="/api/v1")
app.include_router(trip_locations.router, prefix="/api/v1")
app.include_router(locations_google.router, prefix="/api/v1")
app.include_router(itinerary_days.router, prefix="/api/v1")
app.include_router(itinerary_options.router, prefix="/api/v1")
app.include_router(itinerary_option_locations.router, prefix="/api/v1")
app.include_router(itinerary_routes.router, prefix="/api/v1")
app.include_router(itinerary_tree.router, prefix="/api/v1")
app.include_router(shared_trips.router, prefix="/api/v1")
app.include_router(location_bookings.router, prefix="/api/v1")
app.include_router(trip_members.trip_router, prefix="/api/v1")
app.include_router(trip_members.invite_router, prefix="/api/v1")
