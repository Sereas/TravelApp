"""Shared cost-guard helpers for every Google-billing endpoint.

Two concerns, one module:

* Kill switches (synchronous) — check env-driven feature flags before any
  Google call is made. Returns ``None`` when allowed; raises
  :class:`fastapi.HTTPException` (503) when disabled.
* Daily quota — :func:`reserve_google_quota` (synchronous) RESERVES units
  BEFORE the billable call via the ``reserve_google_usage`` RPC, which checks
  the per-user cap and the project-wide cap together and consumes nothing when
  it refuses (HTTP 429). Callers in async code run it in the threadpool. The
  legacy :func:`bump_google_quota` (increment-then-check, per-user only) is
  kept for compatibility and should not be used for new code.

Endpoints:

* ``autocomplete`` — POST /api/v1/locations/google/autocomplete
* ``resolve``      — POST /api/v1/locations/google/resolve
* ``preview``      — POST /api/v1/locations/google/preview (URL paste)
* ``list_import``  — POST /api/v1/trips/{id}/locations/import-google-list[-stream]
* ``routes``       — Google Routes API calls (route segment calculation)
* ``place_photo``  — Google Places photo downloads

The typeahead UX pairs ``autocomplete`` + ``resolve``; the
``GOOGLE_AUTOCOMPLETE_DISABLED`` flag blocks both together so operators can
disable the feature end-to-end with one env var. ``GOOGLE_APIS_DISABLED``
is the master switch that blocks everything.
"""

from __future__ import annotations

from typing import Literal
from uuid import UUID

import structlog
from fastapi import HTTPException, status

from backend.app.core import analytics
from backend.app.core.config import get_settings

logger: structlog.stdlib.BoundLogger = structlog.get_logger("google_guard")

# Type alias for the small set of billable endpoints.
GoogleEndpoint = Literal[
    "autocomplete", "resolve", "preview", "list_import", "routes", "place_photo"
]


def _emit_refused(
    endpoint: str, reason: str, cap: int | None, user_id: UUID | str | None = None
) -> None:
    """Analytics only: never raises, never changes the refusal."""
    analytics.capture_event(
        "google_quota_refused",
        str(user_id) if user_id else None,
        {"endpoint": endpoint, "reason": reason, "cap": cap},
    )


def ensure_google_allowed(settings, endpoint: str, user_id: UUID | str | None = None) -> None:
    """Raise HTTPException(503) if a Google endpoint is disabled via config.

    Kill-switch matrix:

    ======================================  =============  =======  =========  =======  ============
    Setting                                  autocomplete   resolve  preview    list_import
    ======================================  =============  =======  =========  =======  ============
    ``google_apis_disabled`` (master)        blocked        blocked  blocked    blocked
    ``google_autocomplete_disabled``         blocked        blocked  allowed    allowed
    ``google_list_import_disabled``          allowed        allowed  allowed    blocked
    ======================================  =============  =======  =========  =======  ============

    ``routes`` and ``place_photo`` obey the master switch; ``routes`` also has
    its own ``google_routes_disabled`` flag. (Photo fetches made inside a list
    import are covered by the list-import flag because the import is blocked
    before it starts.)

    Called at the top of every Google-billing handler before the Places
    client is touched.
    """
    if getattr(settings, "google_apis_disabled", False):
        logger.info(
            "google_kill_switch_hit",
            endpoint=endpoint,
            flag="google_apis_disabled",
        )
        _emit_refused(endpoint, "kill_switch", None, user_id)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google integrations are temporarily disabled",
        )

    if endpoint in ("autocomplete", "resolve") and getattr(
        settings, "google_autocomplete_disabled", False
    ):
        logger.info(
            "google_kill_switch_hit",
            endpoint=endpoint,
            flag="google_autocomplete_disabled",
        )
        _emit_refused(endpoint, "kill_switch", None, user_id)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google autocomplete is temporarily disabled",
        )

    if endpoint == "routes" and getattr(settings, "google_routes_disabled", False):
        logger.info(
            "google_kill_switch_hit",
            endpoint=endpoint,
            flag="google_routes_disabled",
        )
        _emit_refused(endpoint, "kill_switch", None, user_id)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google routes are temporarily disabled",
        )

    if endpoint == "list_import" and getattr(settings, "google_list_import_disabled", False):
        logger.info(
            "google_kill_switch_hit",
            endpoint=endpoint,
            flag="google_list_import_disabled",
        )
        _emit_refused(endpoint, "kill_switch", None, user_id)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google list import is temporarily disabled",
        )


def bump_google_quota_sync(
    supabase,
    user_id: UUID | str,
    endpoint: str,
    daily_cap: int,
) -> None:
    """Synchronous quota check — suitable for ``asyncio.to_thread``.

    The ``bump_google_usage`` RPC performs an atomic upsert + increment and
    returns ``TRUE`` if the new count is within ``p_daily_cap``, ``FALSE``
    when the cap has been exceeded. We map ``FALSE`` to HTTP 429 so the
    client can retry tomorrow (or the operator can raise the cap).

    RPC network errors are NOT swallowed — the caller must decide whether to
    fail-closed (block the Google call) or fail-open (allow). Production code
    should let the error propagate so any DB outage is visible.
    """
    result = supabase.rpc(
        "bump_google_usage",
        {
            "p_user_id": str(user_id),
            "p_endpoint": endpoint,
            "p_daily_cap": int(daily_cap),
        },
    ).execute()
    under_cap = getattr(result, "data", None)
    # The RPC always returns a boolean. Anything other than explicit True is
    # treated as over-cap so a missing / malformed row fails safe.
    if under_cap is not True:
        logger.warning(
            "google_quota_exceeded",
            endpoint=endpoint,
            user_id=str(user_id),
            daily_cap=daily_cap,
        )
        _emit_refused(endpoint, "user_cap", int(daily_cap), user_id)
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"Daily Google API quota cap reached for {endpoint} "
                f"(limit {daily_cap}/day). Try again after midnight UTC."
            ),
        )


async def bump_google_quota(
    supabase,
    user_id: UUID | str,
    endpoint: str,
    daily_cap: int,
) -> None:
    """Async wrapper around :func:`bump_google_quota_sync`.

    All existing callers ``await`` this function. The autocomplete endpoint
    uses the sync variant directly via ``asyncio.to_thread`` for parallel
    execution with the Places API call.
    """
    bump_google_quota_sync(supabase, user_id, endpoint, daily_cap)


PER_USER_CAP_ATTR = "google_daily_cap_{endpoint}"
GLOBAL_CAP_ATTR = "google_global_daily_cap_{endpoint}"


def reserve_google_quota(
    supabase,
    user_id: UUID | str,
    endpoint: str,
    amount: int = 1,
) -> None:
    """Reserve ``amount`` billable calls BEFORE making them (synchronous).

    Calls the ``reserve_google_usage`` RPC, which atomically checks both the
    per-user daily cap and the project-wide daily cap and increments the
    counters only when both allow it, so a refused reservation consumes
    nothing. Raises HTTP 429 with a distinct detail for each cap. In async
    code call it as ``await run_in_threadpool(reserve_google_quota, ...)``.

    Fails closed: RPC errors propagate, and any answer other than ``"ok"``
    is treated as a refusal. Caps <= 0 block the endpoint entirely.
    """
    settings = get_settings()
    user_cap = int(getattr(settings, PER_USER_CAP_ATTR.format(endpoint=endpoint), 0))
    global_cap = int(getattr(settings, GLOBAL_CAP_ATTR.format(endpoint=endpoint), 0))
    result = supabase.rpc(
        "reserve_google_usage",
        {
            "p_user_id": str(user_id),
            "p_endpoint": endpoint,
            "p_user_cap": user_cap,
            "p_global_cap": global_cap,
            "p_amount": int(amount),
        },
    ).execute()
    outcome = getattr(result, "data", None)
    if outcome == "ok":
        return
    if outcome == "global_cap":
        logger.warning(
            "google_global_quota_exceeded",
            endpoint=endpoint,
            user_id=str(user_id),
            global_cap=global_cap,
        )
        _emit_refused(endpoint, "global_cap", global_cap, user_id)
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"Project-wide daily Google API quota reached for {endpoint}. "
                "Try again after midnight UTC."
            ),
        )
    logger.warning(
        "google_quota_exceeded",
        endpoint=endpoint,
        user_id=str(user_id),
        daily_cap=user_cap,
        outcome=outcome,
    )
    _emit_refused(endpoint, "user_cap", user_cap, user_id)
    raise HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail=(
            f"Daily Google API quota cap reached for {endpoint} "
            f"(limit {user_cap}/day). Try again after midnight UTC."
        ),
    )
