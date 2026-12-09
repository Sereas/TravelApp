"""Application configuration from environment.

Backend uses SUPABASE_SERVICE_ROLE_KEY for the Supabase client (server-side only).
Use anon key only for client-side apps; see docs/design/backend-and-supabase.md.
"""

import os
from functools import lru_cache
from urllib.parse import urlsplit

from dotenv import load_dotenv

load_dotenv()


def _bool_env(name: str) -> bool:
    """Parse a boolean env var. Accepts 1/true/yes (case-insensitive)."""
    return os.getenv(name, "").strip().lower() in ("1", "true", "yes")


def _int_env(name: str, default: int) -> int:
    """Parse an integer env var, falling back to `default` if unset/invalid."""
    raw = os.getenv(name)
    if raw is None or raw == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _parse_trusted_proxy_hops(raw: str | None) -> int:
    """Parse ``TRUSTED_PROXY_HOPS``: integer 0..5 (unset/blank = 0); else refuse to start."""
    value = (raw or "").strip()
    if not value:
        return 0
    try:
        hops = int(value)
    except ValueError:
        hops = -1
    if not 0 <= hops <= 5:
        raise ValueError(f"TRUSTED_PROXY_HOPS must be an integer between 0 and 5, got: {raw!r}")
    return hops


def _parse_sample_rate(name: str, default: float) -> float:
    """Parse a 0..1 sample rate env var (unset/blank = default); else refuse to start."""
    raw = os.getenv(name)
    value = (raw or "").strip()
    if not value:
        return default
    try:
        rate = float(value)
    except ValueError:
        rate = -1.0
    # NaN fails both comparisons, inf fails the upper bound.
    if not 0.0 <= rate <= 1.0:
        raise ValueError(f"{name} must be a number between 0 and 1, got: {raw!r}")
    return rate


_DEV_CORS_ORIGINS = (
    "http://localhost:3000",
    "http://localhost:3001",
    "https://shtabtravel.vercel.app",
)


def _origin_of(url: str) -> str:
    """``scheme://host[:port]`` of a URL (what a browser sends in the Origin header)."""
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


def _resolve_cors_origins(raw: str, app_env: str, frontend_base_url: str) -> list[str]:
    """Resolve the CORS allow-list.

    - Blank / whitespace-only entries are dropped (``""`` is never an origin).
    - Nothing usable configured: development keeps the localhost + Vercel defaults;
      production allows only the origin of ``FRONTEND_BASE_URL`` (no localhost).
    - ``*`` is refused: the app always enables credentials, and browsers reject (and
      Starlette would otherwise echo any origin for) a wildcard combined with credentials.
    """
    origins = [o.strip() for o in raw.split(",") if o.strip()]
    if "*" in origins:
        raise ValueError(
            "CORS_ALLOWED_ORIGINS must not contain '*': credentials are enabled, so a wildcard "
            "origin is refused. List the exact frontend origins instead."
        )
    if origins:
        return origins
    if app_env == "production":
        return [_origin_of(frontend_base_url)]
    return list(_DEV_CORS_ORIGINS)


class Settings:
    """Application settings loaded from environment variables."""

    def __init__(self) -> None:
        service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "")
        self.supabase_url: str = os.getenv("SUPABASE_URL", "")

        # CRIT-03: Backend MUST use service_role key. If Supabase URL is
        # configured (i.e., not a purely local/test setup), the service role
        # key is required — silently falling back to anon key would create
        # inconsistent RLS behaviour with SECURITY DEFINER RPCs.
        if self.supabase_url and not service_key:
            raise ValueError(
                "SUPABASE_SERVICE_ROLE_KEY is required when SUPABASE_URL is set. "
                "The backend must not run with the anon key."
            )

        self.supabase_key: str = service_key
        self.supabase_jwt_secret: str = os.getenv("SUPABASE_JWT_SECRET", "")
        # Optional Google Places API key; when absent, Google integration is disabled.
        self.google_places_api_key: str | None = os.getenv("GOOGLE_PLACES_API_KEY") or None
        # Optional Google Routes API key (Routes API only; not shared with Places).
        self.google_routes_api_key: str | None = os.getenv("GOOGLE_ROUTES_API_KEY") or None

        # Cost-guard kill switches. All default False.
        # - google_apis_disabled: master switch; blocks every Google endpoint.
        # - google_autocomplete_disabled: blocks /autocomplete AND /resolve
        #   (they are two halves of the same typeahead UX). Does NOT block
        #   /preview (URL-paste path) or list import.
        # - google_list_import_disabled: blocks the Google Maps list-import
        #   SSE endpoint only.
        self.google_apis_disabled: bool = _bool_env("GOOGLE_APIS_DISABLED")
        self.google_autocomplete_disabled: bool = _bool_env("GOOGLE_AUTOCOMPLETE_DISABLED")
        self.google_list_import_disabled: bool = _bool_env("GOOGLE_LIST_IMPORT_DISABLED")
        # - google_routes_disabled: blocks Routes API calls only (A4).
        self.google_routes_disabled: bool = _bool_env("GOOGLE_ROUTES_DISABLED")

        # Per-user daily quotas (enforced via bump_google_usage RPC).
        # Defaults sized to absorb a normal user's daily usage with headroom.
        self.google_daily_cap_autocomplete: int = _int_env("GOOGLE_DAILY_CAP_AUTOCOMPLETE", 2000)
        self.google_daily_cap_resolve: int = _int_env("GOOGLE_DAILY_CAP_RESOLVE", 200)
        self.google_daily_cap_preview: int = _int_env("GOOGLE_DAILY_CAP_PREVIEW", 200)
        self.google_daily_cap_list_import: int = _int_env("GOOGLE_DAILY_CAP_LIST_IMPORT", 500)
        # Per-user caps for the billable calls added by the A4 audit fix.
        self.google_daily_cap_routes: int = _int_env("GOOGLE_DAILY_CAP_ROUTES", 300)
        self.google_daily_cap_place_photo: int = _int_env("GOOGLE_DAILY_CAP_PLACE_PHOTO", 500)

        # Project-wide (all users together) daily ceilings, enforced by the
        # reserve_google_usage RPC. Cap semantics: a cap <= 0 blocks the
        # endpoint entirely (same as the per-user caps). Conservative
        # defaults; the owner is expected to tune them to the billing budget.
        self.google_global_daily_cap_autocomplete: int = _int_env(
            "GOOGLE_GLOBAL_DAILY_CAP_AUTOCOMPLETE", 10000
        )
        self.google_global_daily_cap_resolve: int = _int_env(
            "GOOGLE_GLOBAL_DAILY_CAP_RESOLVE", 1000
        )
        self.google_global_daily_cap_preview: int = _int_env(
            "GOOGLE_GLOBAL_DAILY_CAP_PREVIEW", 1000
        )
        self.google_global_daily_cap_list_import: int = _int_env(
            "GOOGLE_GLOBAL_DAILY_CAP_LIST_IMPORT", 2500
        )
        self.google_global_daily_cap_routes: int = _int_env("GOOGLE_GLOBAL_DAILY_CAP_ROUTES", 2000)
        self.google_global_daily_cap_place_photo: int = _int_env(
            "GOOGLE_GLOBAL_DAILY_CAP_PLACE_PHOTO", 3000
        )

        # Playwright list scraper bounds (A4).
        self.scraper_max_concurrency: int = max(1, _int_env("SCRAPER_MAX_CONCURRENCY", 1))
        self.scraper_timeout_seconds: int = max(5, _int_env("SCRAPER_TIMEOUT_SECONDS", 90))
        # Max places taken from one imported list (bounds Place Details spend).
        self.list_import_max_items: int = max(1, _int_env("LIST_IMPORT_MAX_ITEMS", 100))

        # LOW-01: Validate FRONTEND_BASE_URL scheme at startup
        self.frontend_base_url: str = os.getenv(
            "FRONTEND_BASE_URL", "https://shtabtravel.vercel.app"
        )
        if not self.frontend_base_url.startswith(("https://", "http://")):
            raise ValueError(
                f"FRONTEND_BASE_URL must start with https:// or http://, "
                f"got: {self.frontend_base_url}"
            )

        # H4: explicit auth mode. "jwks" (asymmetric, production) never falls
        # back to a shared HS256 secret; "hs256" is for local dev and tests.
        self.app_env: str = os.getenv("APP_ENV", "development").strip().lower()
        _mode = os.getenv("AUTH_MODE", "").strip().lower()
        if _mode and _mode not in ("jwks", "hs256"):
            raise ValueError(f"AUTH_MODE must be 'jwks' or 'hs256', got: {_mode}")
        self.auth_mode: str = _mode or ("jwks" if self.supabase_url else "hs256")
        if self.auth_mode == "jwks" and not self.supabase_url:
            raise ValueError("AUTH_MODE=jwks requires SUPABASE_URL to be set")
        if self.app_env == "production" and self.auth_mode == "hs256":
            raise ValueError(
                "Refusing to start: APP_ENV=production with hs256 auth mode. "
                "Set SUPABASE_URL and AUTH_MODE=jwks."
            )
        # MED-07 / M13: CORS origins centralized in Settings. Needs app_env and
        # frontend_base_url, so it is resolved after both are known.
        self.cors_origins: list[str] = _resolve_cors_origins(
            os.getenv("CORS_ALLOWED_ORIGINS", ""), self.app_env, self.frontend_base_url
        )

        _issuer = os.getenv("SUPABASE_JWT_ISSUER", "").strip()
        self.supabase_jwt_issuer_explicit: bool = bool(_issuer)
        self.supabase_jwt_issuer: str = _issuer or f"{self.supabase_url.rstrip('/')}/auth/v1"

        # H4: rate-limit storage (default in-memory; use redis:// for multi-instance).
        self.rate_limit_storage_uri: str = os.getenv("RATE_LIMIT_STORAGE_URI", "") or "memory://"

        # Number of trusted reverse proxies that append to X-Forwarded-For (0 = use socket peer).
        self.trusted_proxy_hops: int = _parse_trusted_proxy_hops(os.getenv("TRUSTED_PROXY_HOPS"))

        # PostHog product analytics (disabled when the key is empty or the kill switch is on).
        self.posthog_api_key: str = os.getenv("POSTHOG_API_KEY", "").strip()
        self.posthog_host: str = os.getenv("POSTHOG_HOST", "").strip() or "https://eu.i.posthog.com"
        self.posthog_disabled: bool = _bool_env("POSTHOG_DISABLED")
        self.posthog_api_request_sample_rate: float = _parse_sample_rate(
            "POSTHOG_API_REQUEST_SAMPLE_RATE", 1.0
        )
        self.posthog_autocomplete_sample_rate: float = _parse_sample_rate(
            "POSTHOG_AUTOCOMPLETE_SAMPLE_RATE", 0.1
        )
        # 401/404/429 and unmatched routes: cheap for anonymous callers to flood.
        self.posthog_client_error_sample_rate: float = _parse_sample_rate(
            "POSTHOG_CLIENT_ERROR_SAMPLE_RATE", 0.1
        )

        # A5: DB client timeouts (seconds) and worker threadpool size.
        self.db_timeout_seconds: int = _int_env("DB_TIMEOUT_SECONDS", 10)
        self.db_storage_timeout_seconds: int = _int_env("DB_STORAGE_TIMEOUT_SECONDS", 30)
        self.threadpool_size: int = _int_env("THREADPOOL_SIZE", 40)


@lru_cache
def get_settings() -> Settings:
    """Load settings from environment (cached)."""
    return Settings()
