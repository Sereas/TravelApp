"""Public shared trip access + owner share management endpoints."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, HTTPException, Request, status
from slowapi.util import get_remote_address

from backend.app.core.config import get_settings
from backend.app.core.rate_limit import limiter
from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_id
from backend.app.models.schemas import (
    SharedTripResponse,
    ShareTripResponse,
)
from backend.app.routers.itinerary_tree import _attach_routes_to_itinerary
from backend.app.routers.trip_ownership import _ensure_resource_chain
from backend.app.services.shared_projection import build_shared_trip_response

logger: structlog.stdlib.BoundLogger = structlog.get_logger("shared_trips")

router = APIRouter(tags=["sharing"])

_FRONTEND_BASE = get_settings().frontend_base_url
_SHARE_TOKEN_EXPIRY_DAYS = 180
_ACTIVE_SHARES_LOOKUP_LIMIT = 10


def _share_is_expired(row: dict) -> bool:
    """True when the share's ``expires_at`` is in the past. NULL = never expires.

    An unparseable value fails closed (treated as expired).
    """
    raw = row.get("expires_at")
    if raw is None:
        return False
    try:
        expires = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return True
    if expires.tzinfo is None:
        expires = expires.replace(tzinfo=UTC)
    return expires <= datetime.now(UTC)


def _find_current_share(supabase, trip_id: UUID) -> tuple[dict | None, bool]:
    """One round-trip: the newest active, unexpired share of the trip.

    Returns ``(share_row_or_None, had_expired_active_rows)``. The public RPC already refuses
    expired tokens, so owner endpoints must not present them as the current link either.
    """
    result = (
        supabase.table("trip_shares")
        .select("share_token, created_at, expires_at")
        .eq("trip_id", str(trip_id))
        .eq("is_active", True)
        .order("created_at", desc=True)
        .limit(_ACTIVE_SHARES_LOOKUP_LIMIT)
        .execute()
    )
    rows = result.data or []
    for row in rows:
        if not _share_is_expired(row):
            return row, False
    return None, bool(rows)


# ---------------------------------------------------------------------------
# Public endpoint (no auth)
# ---------------------------------------------------------------------------


@router.get(
    "/shared/{share_token}",
    response_model=SharedTripResponse,
    response_model_exclude_none=True,
)
@limiter.limit("60/minute", key_func=get_remote_address)
def get_shared_trip(
    request: Request,
    share_token: str,
    supabase=Depends(get_supabase_client),
) -> SharedTripResponse:
    """Public read-only trip view via share token. No authentication required.

    Round-trip budget: 2 RT (shared data RPC + routes RPC when the trip has options).
    Response is a public allowlist: no booking data (see shared_projection.py).
    """
    result = supabase.rpc("get_shared_trip_data", {"p_share_token": share_token}).execute()
    data = result.data
    if not data:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shared trip not found")

    response = build_shared_trip_response(data)
    # Routes carry no private data; the helper only needs days[].options[].id/.routes.
    _attach_routes_to_itinerary(supabase, response.itinerary)  # type: ignore[arg-type]
    return response


# ---------------------------------------------------------------------------
# Owner endpoints (auth required)
# ---------------------------------------------------------------------------


@router.post("/trips/{trip_id}/share", response_model=ShareTripResponse)
def create_trip_share(
    trip_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    supabase=Depends(get_supabase_client),
) -> ShareTripResponse:
    """Create or return existing share link for a trip. Owner only. Idempotent."""
    _ensure_resource_chain(supabase, trip_id, user_id, required_role="owner")

    current, had_expired = _find_current_share(supabase, trip_id)
    if current is not None:
        return ShareTripResponse(
            share_token=current["share_token"],
            share_url=f"{_FRONTEND_BASE}/shared/{current['share_token']}",
            created_at=current["created_at"],
            expires_at=current.get("expires_at"),
        )

    if had_expired:
        # Retire only the expired link(s) (a concurrently created valid one is left alone).
        supabase.table("trip_shares").update({"is_active": False}).eq("trip_id", str(trip_id)).eq(
            "is_active", True
        ).lte("expires_at", datetime.now(UTC).isoformat()).execute()

    expires_at = (datetime.now(UTC) + timedelta(days=_SHARE_TOKEN_EXPIRY_DAYS)).isoformat()
    insert_result = (
        supabase.table("trip_shares")
        .insert(
            {
                "trip_id": str(trip_id),
                "created_by": str(user_id),
                "expires_at": expires_at,
            }
        )
        .execute()
    )
    row = insert_result.data[0]
    return ShareTripResponse(
        share_token=row["share_token"],
        share_url=f"{_FRONTEND_BASE}/shared/{row['share_token']}",
        created_at=row["created_at"],
        expires_at=row.get("expires_at"),
    )


@router.get("/trips/{trip_id}/share", response_model=ShareTripResponse)
def get_trip_share(
    trip_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    supabase=Depends(get_supabase_client),
) -> ShareTripResponse:
    """Get current active share for a trip. Owner only."""
    _ensure_resource_chain(supabase, trip_id, user_id, required_role="owner")

    row, _ = _find_current_share(supabase, trip_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="No active share for this trip"
        )

    return ShareTripResponse(
        share_token=row["share_token"],
        share_url=f"{_FRONTEND_BASE}/shared/{row['share_token']}",
        created_at=row["created_at"],
        expires_at=row.get("expires_at"),
    )


@router.delete("/trips/{trip_id}/share", status_code=status.HTTP_204_NO_CONTENT)
def revoke_trip_share(
    trip_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    supabase=Depends(get_supabase_client),
) -> None:
    """Revoke all active shares for a trip. Owner only."""
    _ensure_resource_chain(supabase, trip_id, user_id, required_role="owner")

    supabase.table("trip_shares").update({"is_active": False}).eq("trip_id", str(trip_id)).eq(
        "is_active", True
    ).execute()
