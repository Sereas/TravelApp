"""Public (share-link) projection: builds the shared-trip response from RPC rows.

This is the API-layer allowlist. Each public object is built by picking named keys,
never by splatting a row, so extra keys from the database cannot reach the response.
"""

from __future__ import annotations

from backend.app.models.schemas import (
    PublicItineraryDay,
    PublicItineraryOption,
    PublicItineraryOptionLocation,
    PublicItineraryResponse,
    PublicLocationSummary,
    SharedTripInfo,
    SharedTripResponse,
)
from backend.app.utils.safe_url import safe_attribution_uri

# Keys of a shared-RPC "locations" entry that may reach the public response.
PUBLIC_LOCATION_KEYS: tuple[str, ...] = (
    "name",
    "city",
    "address",
    "google_link",
    "category",
    "note",
    "working_hours",
    "useful_link",
    "latitude",
    "longitude",
    "image_url",
    "user_image_url",
    "user_image_crop",
    "attribution_name",
    "attribution_uri",
)


def build_public_location(row: dict, location_id: str) -> PublicLocationSummary:
    """Build a PublicLocationSummary from a dict, picking only PUBLIC_LOCATION_KEYS."""
    fields = {k: row.get(k) for k in PUBLIC_LOCATION_KEYS if k != "name"}
    fields["attribution_uri"] = safe_attribution_uri(fields.get("attribution_uri"))
    return PublicLocationSummary(id=location_id, **fields, name=row.get("name") or "")


def _location_from_tree_row(r: dict, location_id: str) -> PublicLocationSummary:
    """Map the prefixed ``loc_*`` columns of an itinerary row to a public location."""
    return build_public_location(
        {
            **{k: r.get(f"loc_{k}") for k in PUBLIC_LOCATION_KEYS},
            "image_url": r.get("loc_photo_url"),
        },
        location_id,
    )


def build_public_itinerary(rows: list[dict]) -> PublicItineraryResponse:
    """Group flat itinerary rows into days -> options -> stops (public fields only)."""
    days: dict[str, PublicItineraryDay] = {}
    options: dict[str, PublicItineraryOption] = {}

    for r in rows:
        did = str(r["day_id"])
        day = days.get(did)
        if day is None:
            active = r.get("day_active_option_id")
            day = PublicItineraryDay(
                id=did,
                date=r.get("day_date"),
                sort_order=int(r.get("day_sort_order") or 0),
                created_at=r.get("day_created_at"),
                active_option_id=str(active) if active else None,
            )
            days[did] = day

        oid = r.get("option_id")
        if oid is None:
            continue
        oid_str = str(oid)
        opt = options.get(oid_str)
        if opt is None:
            opt = PublicItineraryOption(
                id=oid_str,
                option_index=int(r.get("option_index") or 1),
                starting_city=r.get("option_starting_city"),
                ending_city=r.get("option_ending_city"),
                created_at=r.get("option_created_at"),
            )
            options[oid_str] = opt
            day.options.append(opt)

        lid = r.get("location_id")
        if lid is None:
            continue
        lid_str = str(lid)
        opt.locations.append(
            PublicItineraryOptionLocation(
                id=str(r["ol_id"]) if r.get("ol_id") else lid_str,
                location_id=lid_str,
                sort_order=int(r.get("ol_sort_order") or 0),
                time_period=str(r.get("time_period") or ""),
                location=_location_from_tree_row(r, lid_str),
            )
        )

    ordered_days = sorted(days.values(), key=lambda d: (d.sort_order, d.id))
    for day in ordered_days:
        day.options = sorted(
            (o for o in day.options if o.locations),  # public view hides empty options
            key=lambda o: o.option_index,
        )
        for opt in day.options:
            opt.locations.sort(key=lambda loc: loc.sort_order)
    return PublicItineraryResponse(days=ordered_days)


def build_shared_trip_response(data: dict) -> SharedTripResponse:
    """Build the public response from the ``get_shared_trip_data`` RPC payload."""
    trip = data["trip"]
    locations = [
        build_public_location(loc, str(loc["id"])) for loc in (data.get("locations") or [])
    ]
    return SharedTripResponse(
        trip=SharedTripInfo(
            name=trip["trip_name"],
            start_date=trip.get("start_date"),
            end_date=trip.get("end_date"),
        ),
        locations=locations,
        itinerary=build_public_itinerary(data.get("itinerary_rows") or []),
    )
