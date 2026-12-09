"""PostHog product analytics: fire-and-forget, privacy-scrubbed, never fatal.

Design rules:

* Every public function is a no-op when analytics is disabled (no key, or
  ``POSTHOG_DISABLED``) and swallows every exception. Analytics can never fail
  or slow a request: the SDK only enqueues, a background thread sends batches,
  and a full queue drops events.
* Events never carry the raw path, query string, IPs, emails, headers or
  request bodies. Only route templates and validated opaque ids.
* ``scrub_event`` (the SDK ``before_send`` hook) strips URLs' query strings,
  emails, JWTs and long tokens from exception messages.
"""

from __future__ import annotations

import contextlib
import os
import random
import re
import threading
import time
import uuid
from typing import Any

import structlog
from posthog import Posthog

from backend.app.core.config import get_settings

logger: structlog.stdlib.BoundLogger = structlog.get_logger("analytics")

_client: Any = None  # posthog.Posthog (or a test fake); None = disabled

# Client-supplied tracing ids: only ever used to link analytics data.
_ID_RE = re.compile(r"^[A-Za-z0-9-]{1,64}$")
_AUTOCOMPLETE_ROUTE = "/api/v1/locations/google/autocomplete"
_SKIP_ROUTES = {"/health", "/healthz", "/ready"}


_SHUTDOWN_TIMEOUT_S = 5.0
_MAX_SCRUB_CHARS = 2048
# Statuses an anonymous caller can generate at will; sampled like unmatched routes.
_NOISY_STATUSES = {401, 404, 429}
_UNMATCHED_ROUTE = "<unmatched>"


class _TokenBucket:
    """Per-process ceiling on queued events; excess events are dropped."""

    def __init__(self, rate: float, capacity: float, clock=time.monotonic) -> None:
        self._rate = rate
        self._capacity = capacity
        self._clock = clock
        self._tokens = capacity
        self._last = clock()
        self._lock = threading.Lock()

    def allow(self) -> bool:
        with self._lock:
            now = self._clock()
            self._tokens = min(self._capacity, self._tokens + (now - self._last) * self._rate)
            self._last = now
            if self._tokens >= 1:
                self._tokens -= 1
                return True
            return False


_bucket = _TokenBucket(rate=50, capacity=50)
# Separate, smaller allowance for 5xx and exceptions so a 4xx flood cannot starve them.
_priority_bucket = _TokenBucket(rate=10, capacity=10)


def _random() -> float:
    return random.random()


def init_analytics(settings) -> None:
    """Create the PostHog client when configured; otherwise stay disabled."""
    global _client, _bucket, _priority_bucket
    _bucket = _TokenBucket(rate=50, capacity=50)
    _priority_bucket = _TokenBucket(rate=10, capacity=10)
    if settings.posthog_disabled or not settings.posthog_api_key:
        _client = None
        return
    try:
        _client = Posthog(
            settings.posthog_api_key,
            host=settings.posthog_host,
            sync_mode=False,
            max_queue_size=10_000,
            timeout=3,
            max_retries=1,
            enable_exception_autocapture=False,
            before_send=scrub_event,
            disable_geoip=True,
        )
        logger.info("analytics_enabled", host=settings.posthog_host)
    except Exception:
        _client = None
        logger.warning("analytics_init_failed", exc_info=True)


def shutdown_analytics() -> None:
    """Flush queued events (bounded) and stop the consumer thread."""
    global _client
    client, _client = _client, None
    if client is None:
        return

    def _drain() -> None:
        with contextlib.suppress(Exception):
            client.flush(timeout_seconds=5)
        with contextlib.suppress(Exception):
            client.shutdown()

    # shutdown() has no timeout of its own: bound it so a PostHog outage cannot
    # stall the async lifespan (the daemon thread dies with the process).
    worker = threading.Thread(target=_drain, name="posthog-shutdown", daemon=True)
    worker.start()
    worker.join(_SHUTDOWN_TIMEOUT_S)


# --- scrubbing -------------------------------------------------------------

_URL_QUERY_RE = re.compile(r"(https?://[^\s?#\"'<>]+)[?#][^\s\"'<>]*")
_CAPABILITY_PATH_RE = re.compile(r"(/(?:shared|invite|invitations)/)[^/\s?#]+")
_JWT_RE = re.compile(r"eyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){0,2}")
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{32,}")


def scrub_text(text):
    """Remove URL queries/fragments, JWTs, emails and 32+ char tokens from a string."""
    if not isinstance(text, str):
        return text
    text = text[:_MAX_SCRUB_CHARS]
    text = _CAPABILITY_PATH_RE.sub(r"\1:token", text)
    text = _URL_QUERY_RE.sub(r"\1", text)
    text = _JWT_RE.sub("[jwt]", text)
    text = _EMAIL_RE.sub("[email]", text)
    return _TOKEN_RE.sub("[token]", text)


_MAX_EXC_VALUE_CHARS = 200
# Messages from these libraries echo row values, filters and request URLs.
_LIBRARY_MODULES = (
    "postgrest",
    "supabase",
    "supabase_auth",
    "supabase_functions",
    "gotrue",
    "storage3",
    "realtime",
    "httpx",
    "httpcore",
)


def _is_library_exception(item: dict) -> bool:
    module = item.get("module")
    return isinstance(module, str) and module.split(".", 1)[0] in _LIBRARY_MODULES


def _clean_message(value):
    value = scrub_text(value)
    return value[:_MAX_EXC_VALUE_CHARS] if isinstance(value, str) else value


def scrub_event(event: dict) -> dict:
    """SDK ``before_send`` hook for exceptions; keeps type and stack frames.

    Library exceptions (postgrest/supabase/httpx) lose their value entirely
    (replaced by the type name); others are regex-scrubbed and cut to 200 chars.
    """
    if event.get("event") != "$exception":
        return event
    props = event.get("properties")
    if not isinstance(props, dict):
        return event
    items = [i for i in props.get("$exception_list") or [] if isinstance(i, dict)]
    library_types = [str(i.get("type") or "Exception") for i in items if _is_library_exception(i)]
    for item in items:
        if "value" not in item:
            continue
        if _is_library_exception(item):
            item["value"] = str(item.get("type") or "Exception")
        else:
            item["value"] = _clean_message(item["value"])
    # Other message-bearing fields (not set by SDK 8.15.2, but reserved/accepted).
    if "$exception_message" in props:
        props["$exception_message"] = (
            ", ".join(library_types)
            if library_types
            else _clean_message(props["$exception_message"])
        )
    values = props.get("$exception_values")
    if isinstance(values, list):
        props["$exception_values"] = (
            list(library_types) if library_types else [_clean_message(v) for v in values]
        )
    return event


# --- capture ---------------------------------------------------------------


def capture_event(
    event: str,
    distinct_id: str | None,
    properties: dict | None = None,
    *,
    priority: bool = False,
) -> None:
    """Queue one event. ``distinct_id=None`` sends it anonymously (no person profile).

    ``priority`` events (server errors) draw from their own reserved bucket.
    """
    client = _client
    if client is None or not (_priority_bucket if priority else _bucket).allow():
        return
    try:
        props = dict(properties or {})
        if not distinct_id:
            distinct_id = str(uuid.uuid4())
            props["$process_person_profile"] = False
        client.capture(event, distinct_id=distinct_id, properties=props)
    except Exception:
        pass


def capture_exception(
    exc: BaseException, distinct_id: str | None = None, properties: dict | None = None
) -> None:
    """Queue an exception (message scrubbed by ``scrub_event``)."""
    client = _client
    if client is None or not _priority_bucket.allow():
        return
    try:
        props = dict(properties or {})
        if not distinct_id:
            distinct_id = str(uuid.uuid4())
            props["$process_person_profile"] = False
        client.capture_exception(exc, distinct_id=distinct_id, properties=props)
    except Exception:
        pass


def _valid_id(value: str | None) -> str | None:
    return value if value and _ID_RE.fullmatch(value) else None


def _user_id(request) -> str | None:
    user_id = getattr(request.state, "user_id", None)
    return str(user_id) if user_id else None


def request_identity(request) -> tuple[str | None, dict]:
    """Return ``(distinct_id, extra_props)`` for a request.

    Authenticated: the JWT subject (set on ``request.state`` by the auth
    dependency). Unauthenticated: ``None`` (the capture helpers then use a random
    id without a person profile). The client-supplied ``X-PostHog-Distinct-Id`` is
    spoofable, so it is only ever carried as the ``client_distinct_id`` property.
    """
    try:
        user_id = _user_id(request)
        if user_id:
            return user_id, {}
        client_id = _valid_id(request.headers.get("x-posthog-distinct-id"))
        return None, ({"client_distinct_id": client_id} if client_id else {})
    except Exception:
        return None, {}


def _sample_rate(settings, route: str, status_code: int) -> float:
    if route == _UNMATCHED_ROUTE or status_code in _NOISY_STATUSES:
        return settings.posthog_client_error_sample_rate
    if route == _AUTOCOMPLETE_ROUTE:
        return settings.posthog_autocomplete_sample_rate
    return settings.posthog_api_request_sample_rate


def capture_api_request(
    request, route: str, status_code: int, duration_ms: float, request_id: str
) -> None:
    """Emit one ``api_request`` event. Errors (>= 400) are never sampled out."""
    if _client is None:
        return
    try:
        if request.method == "OPTIONS" or route in _SKIP_ROUTES:
            return
        props: dict[str, Any] = {}
        # 5xx and the other 4xx are never sampled out; 401/404/429 and unmatched
        # routes (anonymous-floodable) are sampled even though they are errors.
        if status_code < 400 or status_code in _NOISY_STATUSES or route == _UNMATCHED_ROUTE:
            rate = _sample_rate(get_settings(), route, status_code)
            if rate < 1.0:
                if _random() >= rate:
                    return
                props["sample_rate"] = rate

        distinct_id, extra = request_identity(request)
        props.update(extra)
        authenticated = _user_id(request) is not None
        props.update(
            method=request.method,
            route=route,
            status=status_code,
            status_class=f"{status_code // 100}xx",
            duration_ms=duration_ms,
            request_id=request_id,
            authenticated=authenticated,
            **{"$geoip_disable": True},
            release=os.getenv("RENDER_GIT_COMMIT") or None,
        )
        trip_id = request.path_params.get("trip_id")
        if isinstance(trip_id, str):
            with contextlib.suppress(ValueError):
                props["trip_id"] = str(uuid.UUID(trip_id))
        session_id = _valid_id(request.headers.get("x-posthog-session-id"))
        if session_id:
            props["$session_id"] = session_id
        capture_event("api_request", distinct_id, props, priority=status_code >= 500)
    except Exception:
        pass
