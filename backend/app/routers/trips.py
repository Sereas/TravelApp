"""Trips API: create, list, get, update, delete trips."""

import re
from datetime import date
from uuid import UUID

import structlog
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status

from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_email, get_current_user_id
from backend.app.models.schemas import (
    ChangeTripDatesBody,
    ChangeTripDatesResponse,
    CreateTripBody,
    TripResponse,
    UpdateTripBody,
)
from backend.app.routers.trip_ownership import _ensure_resource_chain
from backend.app.services.storage_cleanup import cleanup_trip_photo_objects

logger: structlog.stdlib.BoundLogger = structlog.get_logger("trips")

router = APIRouter(prefix="/trips", tags=["trips"])

_UUID_RE = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")


def rpc_error_text(exc: Exception) -> str:
    """Flatten a Supabase/PostgREST error into one searchable string.

    ``APIError`` exposes ``message`` (our RAISE EXCEPTION code) and ``details``
    (RAISE ... USING DETAIL); other exceptions only have ``str(exc)``.
    """
    parts = [
        str(getattr(exc, "message", "") or ""),
        str(getattr(exc, "details", "") or ""),
        str(exc),
    ]
    return " ".join(p for p in parts if p)


def _extract_uuids(exc: Exception) -> list[str]:
    """UUIDs carried in the DETAIL of an error (details first, then the full text)."""
    details = str(getattr(exc, "details", "") or "")
    found = _UUID_RE.findall(details) or _UUID_RE.findall(str(exc))
    return list(dict.fromkeys(u.lower() for u in found))


def _change_dates_http_error(exc: Exception) -> HTTPException | None:
    """Map a change_trip_dates RPC error to an HTTPException (None = not ours)."""
    text = rpc_error_text(exc)
    if "ACCESS_DENIED" in text or "TRIP_NOT_FOUND" in text:
        return HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Resource not found or not owned"
        )
    if "INVALID_RANGE" in text or "INVALID_MODE" in text:
        return HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Invalid date range or reconcile mode",
        )
    if "TRIP_DATES_CONFLICT" in text:
        return HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail={"code": "TRIP_DATES_CONFLICT"}
        )
    if "RECONCILE_REQUIRED" in text:
        return HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={"code": "RECONCILE_REQUIRED", "non_empty_day_ids": _extract_uuids(exc)},
        )
    if "RECONCILE_STALE" in text:
        return HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail={"code": "RECONCILE_STALE"}
        )
    return None


def _iso(d: date | None) -> str | None:
    return d.isoformat() if d else None


def _call_change_trip_dates(supabase, params: dict[str, object]) -> ChangeTripDatesResponse:
    """Run the change_trip_dates RPC (owner check + CAS + reconcile + update, one transaction)."""
    try:
        result = supabase.rpc("change_trip_dates", params).execute()
    except Exception as exc:
        http_exc = _change_dates_http_error(exc)
        if http_exc is None:
            raise
        raise http_exc from exc
    data = result.data
    if not isinstance(data, dict) or not isinstance(data.get("trip"), dict):
        raise RuntimeError("change_trip_dates returned an unexpected payload")
    return ChangeTripDatesResponse(
        status=data["status"],
        trip=_trip_row_to_response(data["trip"], role="owner"),
    )


@router.post("", response_model=TripResponse, status_code=status.HTTP_201_CREATED)
def create_trip(
    body: CreateTripBody,
    user_id: UUID = Depends(get_current_user_id),
    user_email: str | None = Depends(get_current_user_email),
    supabase=Depends(get_supabase_client),
):
    """
    Create a trip owned by the authenticated user.
    Atomically creates trip + owner membership row via RPC.
    """
    result = supabase.rpc(
        "create_trip_with_owner",
        {
            "p_trip_name": body.name,
            "p_start_date": body.start_date.isoformat() if body.start_date else None,
            "p_end_date": body.end_date.isoformat() if body.end_date else None,
            "p_user_id": str(user_id),
            "p_user_email": user_email,
        },
    ).execute()
    if not result.data:
        raise RuntimeError("create_trip_with_owner did not return trip_id")
    trip_id = result.data
    logger.info("trip_created", trip_id=str(trip_id), user_id=str(user_id))
    return TripResponse(
        id=str(trip_id),
        name=body.name,
        start_date=body.start_date,
        end_date=body.end_date,
        role="owner",
    )


def _trip_row_to_response(trip: dict, role: str | None = None) -> TripResponse:
    start = trip.get("start_date")
    end = trip.get("end_date")
    if isinstance(start, str):
        start = date.fromisoformat(start) if start else None
    if isinstance(end, str):
        end = date.fromisoformat(end) if end else None
    return TripResponse(
        id=str(trip["trip_id"]),
        name=trip.get("trip_name", ""),
        start_date=start,
        end_date=end,
        role=role or trip.get("role"),
    )


@router.get("", response_model=list[TripResponse])
def list_trips(
    user_id: UUID = Depends(get_current_user_id),
    supabase=Depends(get_supabase_client),
):
    """
    List all trips the user is a member of (owned + shared).
    Returns 200 with array of trips including the user's role.
    """
    result = supabase.rpc(
        "list_user_trips",
        {"p_user_id": str(user_id)},
    ).execute()
    items = result.data if result.data else []
    logger.info("trips_listed", user_id=str(user_id), count=len(items))
    return [_trip_row_to_response(t) for t in items]


@router.get("/{trip_id}", response_model=TripResponse)
def get_trip(
    trip_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    supabase=Depends(get_supabase_client),
):
    """
    Get a trip by id. Requires valid JWT.
    User must be a member of the trip; else 404.
    """
    role = _ensure_resource_chain(supabase, trip_id, user_id)
    result = (
        supabase.table("trips")
        .select("trip_id, trip_name, start_date, end_date")
        .eq("trip_id", str(trip_id))
        .execute()
    )
    trip = result.data[0]
    logger.info("trip_retrieved", trip_id=str(trip_id), user_id=str(user_id))
    return _trip_row_to_response(trip, role=role)


@router.patch("/{trip_id}", response_model=TripResponse)
def update_trip(
    trip_id: UUID,
    body: UpdateTripBody,
    user_id: UUID = Depends(get_current_user_id),
    supabase=Depends(get_supabase_client),
):
    """
    Update trip name and/or dates. Owner only.
    """
    fields = body.model_fields_set
    if not fields:
        _ensure_resource_chain(supabase, trip_id, user_id, required_role="owner")
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="At least one field must be provided for update",
        )

    if "start_date" in fields or "end_date" in fields:
        # Date changes must never leave orphaned days behind: route them through the
        # same atomic RPC as POST /trips/{id}/dates (owner check is inside the RPC, so
        # this is ONE round-trip). No compare-and-swap here (p_check_expected=false):
        # the PATCH client sends no expected values. Unset side keeps the stored date
        # (p_set_* = false); the name, if any, is written in the same transaction.
        outcome = _call_change_trip_dates(
            supabase,
            {
                "p_trip_id": str(trip_id),
                "p_user_id": str(user_id),
                "p_expected_start": None,
                "p_expected_end": None,
                "p_new_start": _iso(body.start_date) if "start_date" in fields else None,
                "p_new_end": _iso(body.end_date) if "end_date" in fields else None,
                "p_mode": "auto",
                "p_offset_days": None,
                "p_delete_day_ids": [],
                "p_keep_day_ids": [],
                "p_generate_missing": False,
                "p_check_expected": False,
                "p_set_start": "start_date" in fields,
                "p_set_end": "end_date" in fields,
                "p_trip_name": body.name if "name" in fields else None,
            },
        )
        logger.info(
            "trip_updated",
            trip_id=str(trip_id),
            user_id=str(user_id),
            fields=sorted(fields),
            via="change_trip_dates",
        )
        return outcome.trip

    _ensure_resource_chain(supabase, trip_id, user_id, required_role="owner")

    update_data: dict[str, object] = {}
    if "name" in fields:
        update_data["trip_name"] = body.name

    if not update_data:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="At least one field must be provided for update",
        )

    update_result = (
        supabase.table("trips").update(update_data).eq("trip_id", str(trip_id)).execute()
    )
    if not update_result.data or len(update_result.data) == 0:
        raise RuntimeError("Update did not return row")
    updated_trip = update_result.data[0]
    logger.info(
        "trip_updated",
        trip_id=str(trip_id),
        user_id=str(user_id),
        fields=list(update_data.keys()),
    )
    return _trip_row_to_response(updated_trip)


@router.post("/{trip_id}/dates", response_model=ChangeTripDatesResponse)
def change_trip_dates(
    trip_id: UUID,
    body: ChangeTripDatesBody,
    user_id: UUID = Depends(get_current_user_id),
    supabase=Depends(get_supabase_client),
):
    """
    Change the trip dates atomically (owner only). One RPC = one transaction:
    owner check, compare-and-swap on the dates the client saw, reconciliation of
    out-of-range days (judged server-side under lock), trip update, optional day
    generation. Safe to retry: identical stored dates return status "unchanged".

    409 codes (detail.code): TRIP_DATES_CONFLICT (refetch), RECONCILE_REQUIRED
    (detail.non_empty_day_ids), RECONCILE_STALE. 404 not owner / not found, 422 bad range.
    """
    outcome = _call_change_trip_dates(
        supabase,
        {
            "p_trip_id": str(trip_id),
            "p_user_id": str(user_id),
            "p_expected_start": _iso(body.expected_start_date),
            "p_expected_end": _iso(body.expected_end_date),
            "p_new_start": _iso(body.start_date),
            "p_new_end": _iso(body.end_date),
            "p_mode": body.reconcile,
            "p_offset_days": body.offset_days,
            "p_delete_day_ids": [str(i) for i in body.delete_day_ids],
            "p_keep_day_ids": [str(i) for i in body.keep_day_ids],
            "p_generate_missing": body.generate_missing_days,
            "p_check_expected": True,
            "p_set_start": True,
            "p_set_end": True,
            "p_trip_name": None,
        },
    )
    logger.info(
        "trip_dates_changed",
        trip_id=str(trip_id),
        user_id=str(user_id),
        status=outcome.status,
        mode=body.reconcile,
    )
    return outcome


@router.delete("/{trip_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_trip(
    trip_id: UUID,
    background_tasks: BackgroundTasks,
    user_id: UUID = Depends(get_current_user_id),
    supabase=Depends(get_supabase_client),
):
    """
    Delete a trip. Owner only.
    FK cascades handle locations, days, options, routes, segments, members deletion.
    """
    _ensure_resource_chain(supabase, trip_id, user_id, required_role="owner")

    # FK cascades handle locations, days, options, routes, segments deletion
    supabase.table("trips").delete().eq("trip_id", str(trip_id)).execute()
    # Uploaded photos live in a public bucket: remove them after the rows are gone
    # (best-effort, off the request path; a failure never fails the delete).
    background_tasks.add_task(cleanup_trip_photo_objects, supabase, trip_id)
    logger.info("trip_deleted", trip_id=str(trip_id), user_id=str(user_id))
