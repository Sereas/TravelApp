"""Location booking CRUD: one booking per location per trip."""

from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, HTTPException, status

from backend.app.db.supabase import get_supabase_client
from backend.app.dependencies import get_current_user_id
from backend.app.models.schemas import BookingResponse, UpsertBookingBody
from backend.app.routers.trip_ownership import _ensure_resource_chain

logger: structlog.stdlib.BoundLogger = structlog.get_logger("location_bookings")

router = APIRouter(prefix="/trips", tags=["location-bookings"])

_BOOKING_SELECT = (
    "id, location_id, trip_id, status, booking_time, party_size, "
    "party_members, booked_by_member_id, booked_by_name, "
    "confirmation_code, booking_url, notes, "
    "price_amount, price_currency, "
    "booking_date_start, booking_date_end, "
    "created_at, updated_at"
)


def _booking_to_response(row: dict) -> BookingResponse:
    """Build BookingResponse from a location_bookings row dict."""
    return BookingResponse(
        id=str(row["id"]),
        location_id=str(row["location_id"]),
        trip_id=str(row["trip_id"]),
        status=row["status"],
        booking_time=row.get("booking_time"),
        party_size=row.get("party_size"),
        party_members=row.get("party_members"),
        booked_by_member_id=(
            str(row["booked_by_member_id"]) if row.get("booked_by_member_id") else None
        ),
        booked_by_name=row.get("booked_by_name"),
        confirmation_code=row.get("confirmation_code"),
        booking_url=row.get("booking_url"),
        notes=row.get("notes"),
        price_amount=(float(row["price_amount"]) if row.get("price_amount") is not None else None),
        price_currency=row.get("price_currency"),
        booking_date_start=row.get("booking_date_start"),
        booking_date_end=row.get("booking_date_end"),
        created_at=row.get("created_at"),
        updated_at=row.get("updated_at"),
    )


@router.get(
    "/{trip_id}/locations/{location_id}/booking",
    response_model=BookingResponse,
)
async def get_booking(
    trip_id: UUID,
    location_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    supabase=Depends(get_supabase_client),
):
    """
    Get the booking for a location. Returns 404 if no booking exists.

    Round-trip budget: 2 RT
      RT 1 -- ownership (verify_member_access)
      RT 2 -- SELECT booking
    """
    _ensure_resource_chain(supabase, trip_id, user_id)

    result = (
        supabase.table("location_bookings")
        .select(_BOOKING_SELECT)
        .eq("location_id", str(location_id))
        .eq("trip_id", str(trip_id))
        .limit(1)
        .execute()
    )
    if not result.data:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No booking found for this location",
        )
    return _booking_to_response(result.data[0])


@router.put(
    "/{trip_id}/locations/{location_id}/booking",
    response_model=BookingResponse,
)
async def upsert_booking(
    trip_id: UUID,
    location_id: UUID,
    body: UpsertBookingBody,
    user_id: UUID = Depends(get_current_user_id),
    supabase=Depends(get_supabase_client),
):
    """
    Create or update the booking for a location.
    Atomically upserts the booking and syncs location.requires_booking.

    Round-trip budget: 2 RT
      RT 1 -- ownership (verify_member_access)
      RT 2 -- upsert_location_booking RPC (transactional)
    """
    _ensure_resource_chain(supabase, trip_id, user_id)

    clear_fields = body.clear_fields or []

    rpc_params: dict = {
        "p_location_id": str(location_id),
        "p_trip_id": str(trip_id),
    }
    if body.status is not None:
        rpc_params["p_status"] = body.status
    if body.booking_time is not None:
        rpc_params["p_booking_time"] = body.booking_time.isoformat()
    if body.party_size is not None:
        rpc_params["p_party_size"] = body.party_size
    if body.party_members is not None:
        rpc_params["p_party_members"] = [m.model_dump() for m in body.party_members]
    if body.booked_by_member_id is not None:
        rpc_params["p_booked_by_member_id"] = body.booked_by_member_id
    if body.booked_by_name is not None:
        rpc_params["p_booked_by_name"] = body.booked_by_name
    if body.confirmation_code is not None:
        rpc_params["p_confirmation_code"] = body.confirmation_code
    if body.booking_url is not None:
        rpc_params["p_booking_url"] = body.booking_url
    if body.notes is not None:
        rpc_params["p_notes"] = body.notes
    if body.price_amount is not None:
        rpc_params["p_price_amount"] = body.price_amount
    if body.price_currency is not None:
        rpc_params["p_price_currency"] = body.price_currency
    if body.booking_date_start is not None:
        rpc_params["p_booking_date_start"] = body.booking_date_start.isoformat()
    if body.booking_date_end is not None:
        rpc_params["p_booking_date_end"] = body.booking_date_end.isoformat()
    if clear_fields:
        rpc_params["p_clear_fields"] = clear_fields

    try:
        result = supabase.rpc("upsert_location_booking", rpc_params).execute()
    except Exception as exc:
        if "LOCATION_NOT_IN_TRIP" in str(exc):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Location not found in this trip",
            ) from exc
        raise

    if not result.data:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to upsert booking",
        )
    logger.info(
        "booking_upserted",
        location_id=str(location_id),
        trip_id=str(trip_id),
        status=body.status,
    )
    return _booking_to_response(result.data)


@router.delete(
    "/{trip_id}/locations/{location_id}/booking",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_booking(
    trip_id: UUID,
    location_id: UUID,
    user_id: UUID = Depends(get_current_user_id),
    supabase=Depends(get_supabase_client),
):
    """
    Delete the booking for a location. Resets requires_booking to 'yes'.

    Round-trip budget: 2 RT
      RT 1 -- ownership (verify_member_access)
      RT 2 -- delete_location_booking RPC (transactional)
    """
    _ensure_resource_chain(supabase, trip_id, user_id)

    try:
        supabase.rpc(
            "delete_location_booking",
            {"p_location_id": str(location_id), "p_trip_id": str(trip_id)},
        ).execute()
    except Exception as exc:
        if "BOOKING_NOT_FOUND" in str(exc):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="No booking found for this location",
            ) from exc
        raise

    logger.info(
        "booking_deleted",
        location_id=str(location_id),
        trip_id=str(trip_id),
    )
