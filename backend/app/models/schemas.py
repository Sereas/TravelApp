"""Request/response schemas for trips and locations APIs (including itinerary)."""

import re
from datetime import date as date_type
from datetime import datetime
from datetime import time as time_type
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator, model_validator

from backend.app.utils.safe_url import safe_attribution_uri
from backend.app.utils.url_validation import URLValidationError, validate_google_maps_url

# Google Places photo resource names follow: places/<place_id>/photos/<photo_id>
_PHOTO_RESOURCE_RE = re.compile(r"^places/[A-Za-z0-9_\-]+/photos/[A-Za-z0-9_\-]+$")


_TRIP_NAME_MAX = 255

# Request bounds (M8). Generous: far above anything the UI produces, but finite so a single
# request cannot ask the database to process an unbounded list.
_MAX_REORDER_IDS = 500  # days / options / option-locations in one reorder or reconcile
MAX_BATCH_OPTION_LOCATIONS = 200  # one batch-add; list import itself is capped separately
_MAX_ROUTE_STOPS = 200
_MAX_PARTY_MEMBERS = 50
_MAX_CLEAR_FIELDS = 20
_MAX_SORT_ORDER = 1_000_000
_MAX_OPTION_INDEX = 1000
_MAX_OFFSET_DAYS = 36_500
_ROUTE_LABEL_MAX = 255
_GOOGLE_PLACE_ID_MAX = 512  # matches AutocompleteSuggestionDTO.place_id
_GOOGLE_SOURCE_TYPE_MAX = 100


class CreateTripBody(BaseModel):
    """Request body for POST create-trip."""

    name: str = Field(
        ..., min_length=1, max_length=_TRIP_NAME_MAX, description="Trip display name (required)"
    )
    start_date: date_type | None = None
    end_date: date_type | None = None


class TripResponse(BaseModel):
    """Response body for trip endpoints."""

    id: str = Field(..., description="Trip UUID")
    name: str = Field(..., description="Trip display name")
    start_date: date_type | None = None
    end_date: date_type | None = None
    role: str | None = None


REQUIRES_BOOKING_VALUES = frozenset({"no", "yes", "yes_done"})
CATEGORY_VALUES = frozenset(
    {
        "Museum",
        "Restaurant",
        "Café",
        "Bar",
        "Walking around",
        "Excursion",
        "Accommodation",
        "Transport",
        "Shopping",
        "Park",
        "Nature",
        "Beach",
        "Viewpoint",
        "Event",
        "Church",
        "City",
        "Hiking",
        "Historic site",
        "Market",
        "Nightlife",
        "Parking",
        "Spa / Wellness",
        "Other",
    }
)

_NULLABLE_TEXT_FIELDS = (
    "address",
    "google_link",
    "note",
    "city",
    "working_hours",
    "google_place_id",
    "google_source_type",
    "useful_link",
)

# Max lengths aligned with DB / audit (city varchar(255); others reasonable limits)
_LOCATION_NAME_MAX = 500
_LOCATION_ADDRESS_MAX = 1000
_LOCATION_GOOGLE_LINK_MAX = 2048
_LOCATION_NOTE_MAX = 2000
_LOCATION_CITY_MAX = 255
_LOCATION_WORKING_HOURS_MAX = 500
_LOCATION_USEFUL_LINK_MAX = 2048


class _LocationFieldsMixin(BaseModel):
    """Shared validators for location write schemas."""

    @model_validator(mode="before")
    @classmethod
    def empty_strings_to_none(cls, data):
        if not isinstance(data, dict):
            return data
        out = dict(data)
        for key in _NULLABLE_TEXT_FIELDS:
            if key in out and out[key] == "":
                out[key] = None
        return out

    @field_validator("requires_booking", check_fields=False)
    @classmethod
    def validate_requires_booking(cls, v):
        if v is not None and v not in REQUIRES_BOOKING_VALUES:
            raise ValueError("must be one of: no, yes, yes_done")
        return v

    @field_validator("category", check_fields=False)
    @classmethod
    def validate_category(cls, v):
        if v is not None and v not in CATEGORY_VALUES:
            raise ValueError(f"must be one of: {sorted(CATEGORY_VALUES)}")
        return v

    @field_validator("google_link", check_fields=False)
    @classmethod
    def validate_google_link_scheme(cls, v: str | None) -> str | None:
        if v is not None:
            v = v.strip()
            if not (v.lower().startswith("https://") or v.lower().startswith("http://")):
                raise ValueError("google_link must be an http/https URL")
        return v

    @field_validator("useful_link", check_fields=False)
    @classmethod
    def validate_useful_link_scheme(cls, v: str | None) -> str | None:
        if v is not None:
            v = v.strip()
            if not (v.lower().startswith("https://") or v.lower().startswith("http://")):
                raise ValueError("useful_link must be an http/https URL")
        return v

    @field_validator("photo_resource_name", check_fields=False)
    @classmethod
    def validate_photo_resource_name(cls, v: str | None) -> str | None:
        if v is not None and not _PHOTO_RESOURCE_RE.match(v):
            raise ValueError("photo_resource_name must match places/<id>/photos/<id>")
        return v


class AddLocationBody(_LocationFieldsMixin):
    """Request body for POST add-location."""

    name: str = Field(
        ...,
        min_length=1,
        max_length=_LOCATION_NAME_MAX,
        description="Location name (required)",
    )
    address: str | None = Field(None, max_length=_LOCATION_ADDRESS_MAX)
    google_link: str | None = Field(None, max_length=_LOCATION_GOOGLE_LINK_MAX)
    note: str | None = Field(None, max_length=_LOCATION_NOTE_MAX)
    city: str | None = Field(None, max_length=_LOCATION_CITY_MAX)
    working_hours: str | None = Field(None, max_length=_LOCATION_WORKING_HOURS_MAX)
    useful_link: str | None = Field(None, max_length=_LOCATION_USEFUL_LINK_MAX)
    requires_booking: str | None = Field(
        None,
        description="One of: no, yes, yes_done",
    )
    category: str | None = None
    google_place_id: str | None = Field(None, max_length=_GOOGLE_PLACE_ID_MAX)
    google_source_type: str | None = Field(None, max_length=_GOOGLE_SOURCE_TYPE_MAX)
    latitude: float | None = Field(None, ge=-90.0, le=90.0)
    longitude: float | None = Field(None, ge=-180.0, le=180.0)
    photo_resource_name: str | None = None

    @model_validator(mode="after")
    def _photo_belongs_to_place(self):
        # place_photos is a global cache keyed by google_place_id (first writer wins):
        # without this a member could cache an arbitrary photo under a famous place id
        # and have it shown to every other user of that place.
        if (
            self.photo_resource_name
            and self.google_place_id
            and not self.photo_resource_name.startswith(f"places/{self.google_place_id}/photos/")
        ):
            raise ValueError("photo_resource_name does not belong to google_place_id")
        return self


class LocationResponse(BaseModel):
    """Response body for add-location (201)."""

    id: str = Field(..., description="Location UUID")
    name: str = Field(..., description="Location name")
    address: str | None = None
    google_link: str | None = None
    google_place_id: str | None = None
    google_source_type: str | None = None
    note: str | None = None
    added_by_user_id: str | None = None
    added_by_email: str | None = None
    city: str | None = None
    working_hours: str | None = None
    useful_link: str | None = None
    requires_booking: str | None = None
    category: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    image_url: str | None = None
    user_image_url: str | None = None
    user_image_crop: dict | None = None
    attribution_name: str | None = None
    attribution_uri: str | None = None
    created_at: str | None = None

    @field_validator("attribution_uri")
    @classmethod
    def _safe_attribution_uri(cls, v: str | None) -> str | None:
        return safe_attribution_uri(v)


class UpdateTripBody(BaseModel):
    """Request body for PATCH update-trip."""

    name: str | None = Field(
        None, min_length=1, max_length=_TRIP_NAME_MAX, description="New trip display name"
    )
    start_date: date_type | None = None
    end_date: date_type | None = None


class ChangeTripDatesBody(BaseModel):
    """Request body for POST /trips/{id}/dates (atomic, compare-and-swap date change).

    ``expected_*`` are what the client currently shows; the server rejects the
    request with 409 TRIP_DATES_CONFLICT when the stored dates differ.
    ``start_date`` / ``end_date`` are the new values (null clears a date).
    """

    expected_start_date: date_type | None = Field(
        ..., description="Start date the client currently shows (null = none)"
    )
    expected_end_date: date_type | None = Field(
        ..., description="End date the client currently shows (null = none)"
    )
    start_date: date_type | None = Field(..., description="New start date (null clears it)")
    end_date: date_type | None = Field(..., description="New end date (null clears it)")
    reconcile: Literal["auto", "shift", "per_day"] = Field(
        "auto",
        description=(
            "auto: delete empty out-of-range days, 409 RECONCILE_REQUIRED if any has stops; "
            "shift: shift dated days by offset_days first; "
            "per_day: delete_day_ids / keep_day_ids must cover the non-empty out-of-range days"
        ),
    )
    offset_days: int | None = Field(
        None, ge=-36500, le=36500, description="Shift only; default = new start - expected start"
    )
    delete_day_ids: list[UUID] = Field(default_factory=list, max_length=_MAX_REORDER_IDS)
    keep_day_ids: list[UUID] = Field(
        default_factory=list,
        max_length=_MAX_REORDER_IDS,
        description="per_day only; the day's date is cleared",
    )
    generate_missing_days: bool = False

    @model_validator(mode="after")
    def _validate_range_and_lists(self):
        if self.start_date and self.end_date and self.start_date > self.end_date:
            raise ValueError("start_date must not be after end_date")
        if set(self.delete_day_ids) & set(self.keep_day_ids):
            raise ValueError("delete_day_ids and keep_day_ids must not overlap")
        return self


class ChangeTripDatesResponse(BaseModel):
    """Response for POST /trips/{id}/dates."""

    status: Literal["applied", "unchanged"]
    trip: TripResponse


class UpdateLocationBody(_LocationFieldsMixin):
    """Request body for PATCH update-location."""

    name: str | None = Field(
        None,
        min_length=1,
        max_length=_LOCATION_NAME_MAX,
        description="New location name",
    )
    address: str | None = Field(None, max_length=_LOCATION_ADDRESS_MAX)
    google_link: str | None = Field(None, max_length=_LOCATION_GOOGLE_LINK_MAX)
    note: str | None = Field(None, max_length=_LOCATION_NOTE_MAX)
    city: str | None = Field(None, max_length=_LOCATION_CITY_MAX)
    working_hours: str | None = Field(None, max_length=_LOCATION_WORKING_HOURS_MAX)
    useful_link: str | None = Field(None, max_length=_LOCATION_USEFUL_LINK_MAX)
    requires_booking: str | None = None
    category: str | None = None
    google_place_id: str | None = Field(None, max_length=_GOOGLE_PLACE_ID_MAX)
    google_source_type: str | None = Field(None, max_length=_GOOGLE_SOURCE_TYPE_MAX)


# -------- Itinerary schemas (trip_days, day_options, option_locations) --------


class CreateDayBody(BaseModel):
    """Request body for POST create-day.

    Backend assigns sort_order; client does not send it.
    """

    date: date_type | None = None


class UpdateDayBody(BaseModel):
    """Request body for PATCH update-day."""

    date: date_type | None = None
    sort_order: int | None = Field(
        None,
        ge=0,
        le=_MAX_SORT_ORDER,
        description="Optional for single-item move; reorder endpoint preferred.",
    )
    active_option_id: UUID | None = Field(
        None,
        description=(
            "UUID of the option to mark as the day's active (user-selected) "
            "option. Pass `null` to clear and fall back to the Main option. "
            "The referenced option MUST belong to this same day; the server "
            "rejects 422 otherwise."
        ),
    )


class DayResponse(BaseModel):
    """Response body for trip day operations."""

    id: str = Field(..., description="Day UUID")
    trip_id: str = Field(..., description="Parent trip UUID")
    date: date_type | None = None
    sort_order: int = Field(..., ge=0)
    created_at: datetime | None = None
    active_option_id: str | None = Field(
        None,
        description=(
            "UUID of the currently-active option for this day, or null. "
            "Persisted across sessions; shared viewers see the owner's value."
        ),
    )


class ReassignDayDateBody(BaseModel):
    """Request body for POST reassign-day-date."""

    new_date: date_type = Field(..., description="The new date to assign to this day")
    option_id: UUID = Field(..., description="The currently selected option to move")


class ReconcileDaysBody(BaseModel):
    """Request body for POST reconcile-days when trip dates change."""

    action: Literal["shift", "clear_dates", "delete"] = Field(
        ..., description="Action to take on affected days"
    )
    offset_days: int | None = Field(
        None,
        ge=-_MAX_OFFSET_DAYS,
        le=_MAX_OFFSET_DAYS,
        description="Number of days to shift (required for 'shift' action)",
    )
    day_ids: list[UUID] | None = Field(
        None,
        max_length=_MAX_REORDER_IDS,
        description="Day IDs to affect (required for 'clear_dates' and 'delete')",
    )

    @model_validator(mode="after")
    def validate_action_params(self):
        if self.action == "shift" and self.offset_days is None:
            raise ValueError("offset_days is required for 'shift' action")
        if self.action in ("clear_dates", "delete") and not self.day_ids:
            raise ValueError("day_ids is required for 'clear_dates' and 'delete' actions")
        return self


class ReorderDaysBody(BaseModel):
    """Request body for PATCH reorder-days."""

    day_ids: list[UUID] = Field(
        ..., min_length=1, max_length=_MAX_REORDER_IDS, description="Ordered list of day UUIDs"
    )


class CreateOptionBody(BaseModel):
    """Request body for POST create-option.

    Backend assigns option_index. Cities and created_by are optional.
    """

    starting_city: str | None = Field(None, max_length=255)
    ending_city: str | None = Field(None, max_length=255)
    created_by: str | None = Field(
        None,
        max_length=255,
        description="Free-text creator label; not derived from JWT.",
    )


class UpdateOptionBody(BaseModel):
    """Request body for PATCH update-option."""

    option_index: int | None = Field(
        None,
        ge=1,
        le=_MAX_OPTION_INDEX,
        description="New index within the day; 1 = main option.",
    )
    starting_city: str | None = Field(None, max_length=255)
    ending_city: str | None = Field(None, max_length=255)
    created_by: str | None = Field(None, max_length=255)


class OptionResponse(BaseModel):
    """Response body for day option operations."""

    id: str = Field(..., description="Option UUID")
    day_id: str = Field(..., description="Parent day UUID")
    option_index: int = Field(..., ge=1)
    starting_city: str | None = None
    ending_city: str | None = None
    created_by: str | None = None
    created_at: datetime | None = None


class ReorderOptionsBody(BaseModel):
    """Request body for PATCH reorder options."""

    option_ids: list[UUID] = Field(
        ...,
        min_length=1,
        max_length=_MAX_REORDER_IDS,
        description="Ordered list of option UUIDs",
    )


class AddOptionLocationBody(BaseModel):
    """Request body for POST add option-location (single)."""

    location_id: UUID = Field(..., description="Location UUID to attach to this option")
    sort_order: int = Field(..., ge=0, le=_MAX_SORT_ORDER, description="Order within the option")
    time_period: str = Field(
        ...,
        description="One of: morning, afternoon, evening, night.",
    )

    @field_validator("time_period")
    @classmethod
    def validate_time_period(cls, v: str) -> str:
        allowed = {"morning", "afternoon", "evening", "night"}
        if v not in allowed:
            raise ValueError(f"time_period must be one of: {sorted(allowed)}")
        return v


class UpdateOptionLocationBody(BaseModel):
    """Request body for PATCH update option-location link."""

    sort_order: int | None = Field(None, ge=0, le=_MAX_SORT_ORDER)
    time_period: str | None = None

    @field_validator("time_period")
    @classmethod
    def validate_time_period_optional(cls, v: str | None) -> str | None:
        if v is None:
            return v
        allowed = {"morning", "afternoon", "evening", "night"}
        if v not in allowed:
            raise ValueError(f"time_period must be one of: {sorted(allowed)}")
        return v


class ReorderOptionLocationsBody(BaseModel):
    """Request body for PATCH reorder option-locations."""

    ol_ids: list[UUID] = Field(
        ...,
        min_length=1,
        max_length=_MAX_REORDER_IDS,
        description="Ordered list of option_locations.id values",
    )
    time_periods: dict[UUID, str] | None = Field(
        None,
        description=(
            "Optional map {ol_id: time_period}. Applied together with the new order in one "
            "atomic write. Every key must be one of ol_ids; omitted = order only."
        ),
    )

    @model_validator(mode="after")
    def _validate_time_periods(self):
        if not self.time_periods:
            return self
        allowed = {"morning", "afternoon", "evening", "night"}
        if len(self.time_periods) > _MAX_REORDER_IDS:
            raise ValueError(f"time_periods may have at most {_MAX_REORDER_IDS} entries")
        ids = set(self.ol_ids)
        for key, period in self.time_periods.items():
            if key not in ids:
                raise ValueError("time_periods keys must be present in ol_ids")
            if period not in allowed:
                raise ValueError(f"time_period must be one of: {sorted(allowed)}")
        return self


class BookingSummary(BaseModel):
    """Minimal booking info embedded in itinerary tree LocationSummary."""

    id: str | None = Field(None, description="Booking UUID")
    status: str | None = Field(None, description="pending | confirmed | cancelled")
    booking_time: str | None = None
    party_size: int | None = None
    confirmation_code: str | None = None
    booked_by_name: str | None = None
    booking_date_start: str | None = None
    booking_date_end: str | None = None
    price_amount: float | None = None
    price_currency: str | None = None


class LocationSummary(BaseModel):
    """Minimal embedded location info used in itinerary views."""

    id: str = Field(..., description="Location UUID")
    name: str = Field(..., description="Location name")
    city: str | None = None
    address: str | None = None
    google_link: str | None = None
    category: str | None = None
    note: str | None = None
    working_hours: str | None = None
    useful_link: str | None = None
    requires_booking: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    image_url: str | None = None
    user_image_url: str | None = None
    attribution_name: str | None = None
    attribution_uri: str | None = None
    booking: BookingSummary | None = None

    @field_validator("attribution_uri")
    @classmethod
    def _safe_attribution_uri(cls, v: str | None) -> str | None:
        return safe_attribution_uri(v)


class OptionLocationResponse(BaseModel):
    """Response body for option-locations operations."""

    id: str = Field(..., description="Option-location row UUID (surrogate key)")
    option_id: str = Field(..., description="Option UUID")
    location_id: str = Field(..., description="Location UUID")
    sort_order: int = Field(..., ge=0)
    time_period: str = Field(..., description="morning | afternoon | evening | night")
    location: LocationSummary | None = None


class ItineraryOptionLocation(BaseModel):
    """Itinerary tree node: location entry inside an option."""

    id: str = Field(..., description="Option-location row UUID (surrogate key)")
    location_id: str
    sort_order: int
    time_period: str
    location: LocationSummary


class RouteSegmentSummary(BaseModel):
    """Per-segment metrics in itinerary tree (one per leg between consecutive stops)."""

    segment_order: int = Field(..., ge=0, description="0-based: leg stop[i] to stop[i+1]")
    duration_seconds: int | None = None
    distance_meters: int | None = None
    encoded_polyline: str | None = None


class ItineraryRoute(BaseModel):
    """Itinerary tree node: route within an option."""

    route_id: str
    label: str | None = None
    transport_mode: str = "walk"
    duration_seconds: int | None = None
    distance_meters: int | None = None
    sort_order: int = 0
    option_location_ids: list[str] = Field(default_factory=list)
    route_status: str = Field(
        "pending",
        description="pending | ok | error; enables UI to show loading/error state",
    )
    segments: list[RouteSegmentSummary] = Field(
        default_factory=list,
        description="Per-leg metrics in order; segment_order i = leg from stop i to stop i+1",
    )


class ItineraryOption(BaseModel):
    """Itinerary tree node: option containing locations."""

    id: str
    option_index: int
    starting_city: str | None = None
    ending_city: str | None = None
    created_by: str | None = None
    created_at: datetime | None = None
    locations: list[ItineraryOptionLocation] = Field(default_factory=list)
    routes: list[ItineraryRoute] = Field(default_factory=list)


class ItineraryDay(BaseModel):
    """Itinerary tree node: day containing options."""

    id: str
    date: date_type | None = None
    sort_order: int
    created_at: datetime | None = None
    active_option_id: str | None = None
    options: list[ItineraryOption] = Field(default_factory=list)


class ItineraryResponse(BaseModel):
    """Full itinerary for a trip: list of days with nested options and locations."""

    days: list[ItineraryDay] = Field(default_factory=list)


class LocationPreviewResponse(BaseModel):
    """Response body shared by ``/locations/google/preview`` (URL paste) and
    ``/locations/google/resolve`` (typeahead pick).

    Both endpoints call Place Details (New) Pro and populate this same
    shape so the frontend ``AddLocationForm`` prefill path is identical
    regardless of entry point.

    Fields are limited to what the *Place Details Pro* SKU returns
    (``displayName`` + Essentials tier) plus the photo resource name, which
    is passed back to the client so that ``POST /locations`` can trigger a
    one-off photo fetch on save without a second Place Details call.
    Enterprise-tier data (phone, website, opening hours) is deliberately
    excluded — see ADR on Google Places cost reduction.
    """

    name: str
    address: str | None = None
    city: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    google_place_id: str
    suggested_category: str | None = None
    photo_resource_name: str | None = None


# -------- Google Places autocomplete (typeahead) schemas --------
#
# Cost contract (Places API New, 2026):
#   * /autocomplete invokes Autocomplete (New). FREE when the session ends
#     with a /resolve call carrying the same ``session_token`` (Session Usage
#     SKU). $2.83 / 1000 if the session is abandoned (first 10k/mo free).
#   * /resolve invokes Place Details (New) Pro. $17 / 1000 (first 5k/mo
#     free). Same SKU and field mask as /preview.
# The ``sessionToken`` query param forwarded to the Place Details GET is
# what retroactively makes all preceding autocomplete requests in the
# session FREE.


class LocationBias(BaseModel):
    """Optional geographic bias for autocomplete (circle).

    Narrows Google's ranking toward a region without restricting results.
    Not wired into the frontend in v1; the backend accepts it so future
    callers (trip starting-city biasing) can opt in without schema change.
    """

    lat: float = Field(..., ge=-90.0, le=90.0)
    lng: float = Field(..., ge=-180.0, le=180.0)
    radius_m: float = Field(..., gt=0.0, le=50000.0)


# Session tokens are client-generated UUIDs. Enforce a reasonably tight
# character set so nothing exotic (XSS, path-traversal sentinels) ever
# reaches the Google API.
_SESSION_TOKEN_PATTERN = r"^[A-Za-z0-9_\-]+$"
_PLACE_ID_PATTERN = r"^[A-Za-z0-9_\-]+$"
# BCP-47-lite: letters only for the primary tag (``en``, ``fra``) with
# optional subtags separated by dashes. Locks down ``language`` / ``region``
# so nothing exotic (CRLF, control chars) can hitch a ride into Google's
# JSON payload.
_LANGUAGE_REGION_PATTERN = r"^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$"


class AutocompleteRequest(BaseModel):
    """Request body for POST /locations/google/autocomplete."""

    input: str = Field(
        ...,
        min_length=1,
        max_length=100,
        pattern=r"^[^\x00-\x08\x0b\x0c\x0e-\x1f]*$",
    )
    session_token: str = Field(
        ...,
        min_length=16,
        max_length=128,
        pattern=_SESSION_TOKEN_PATTERN,
    )
    language: str | None = Field(None, max_length=10, pattern=_LANGUAGE_REGION_PATTERN)
    region: str | None = Field(None, max_length=10, pattern=_LANGUAGE_REGION_PATTERN)
    location_bias: LocationBias | None = None


class AutocompleteSuggestionDTO(BaseModel):
    """One suggestion row rendered in the typeahead dropdown."""

    place_id: str = Field(..., min_length=1, max_length=512)
    main_text: str = Field(..., min_length=1, max_length=512)
    secondary_text: str | None = Field(None, max_length=512)
    types: list[str] = Field(default_factory=list)


class AutocompleteResponse(BaseModel):
    """Response body for POST /locations/google/autocomplete."""

    suggestions: list[AutocompleteSuggestionDTO]


class ResolvePlaceRequest(BaseModel):
    """Request body for POST /locations/google/resolve.

    ``session_token`` is optional so internal callers that don't run a
    typeahead session (e.g. batch tooling) can reuse this endpoint. When
    present, it is forwarded as the ``?sessionToken=`` query parameter on
    the Place Details (New) call so Google bills the preceding autocomplete
    requests as FREE Session Usage instead of per-request.
    """

    place_id: str = Field(
        ...,
        min_length=1,
        max_length=256,
        pattern=_PLACE_ID_PATTERN,
    )
    session_token: str | None = Field(
        None,
        min_length=16,
        max_length=128,
        pattern=_SESSION_TOKEN_PATTERN,
    )


# -------- Route schemas (option_routes, route_stops) --------

TRANSPORT_MODE_VALUES = frozenset({"walk", "drive", "transit"})


class CreateRouteBody(BaseModel):
    """Request body for POST create-route."""

    transport_mode: str = Field(..., description="One of: walk, drive, transit")
    label: str | None = Field(None, max_length=_ROUTE_LABEL_MAX)
    option_location_ids: list[UUID] = Field(
        ...,
        min_length=2,
        max_length=_MAX_ROUTE_STOPS,
        description="Ordered stop option_location UUIDs",
    )

    @field_validator("transport_mode")
    @classmethod
    def validate_transport_mode(cls, v: str) -> str:
        if v not in TRANSPORT_MODE_VALUES:
            raise ValueError("must be one of: walk, drive, transit")
        return v


class UpdateRouteBody(BaseModel):
    """Request body for PATCH update-route. All fields optional."""

    transport_mode: str | None = None
    label: str | None = Field(None, max_length=_ROUTE_LABEL_MAX)
    option_location_ids: list[UUID] | None = Field(
        None,
        min_length=2,
        max_length=_MAX_ROUTE_STOPS,
        description="Ordered stop option_location UUIDs",
    )

    @field_validator("transport_mode")
    @classmethod
    def validate_transport_mode(cls, v: str | None) -> str | None:
        if v is not None and v not in TRANSPORT_MODE_VALUES:
            msg = f"transport_mode must be one of {sorted(TRANSPORT_MODE_VALUES)}"
            raise ValueError(msg)
        return v


class RouteResponse(BaseModel):
    """Response body for route operations."""

    route_id: str = Field(..., description="Route UUID")
    option_id: str = Field(..., description="Parent option UUID")
    label: str | None = None
    transport_mode: str = Field(..., description="walk | drive | transit")
    duration_seconds: int | None = None
    distance_meters: int | None = None
    sort_order: int = Field(..., ge=0)
    option_location_ids: list[str] = Field(default_factory=list)
    route_status: str = Field(
        "pending",
        description=(
            "pending = metrics not yet calculated; ok = all segments success; "
            "error = one or more segments failed"
        ),
    )


# -------- Route segment schemas (recalculate, get with segments) --------


class RecalculateRouteBody(BaseModel):
    """Optional body for POST recalculate/refresh route."""

    transport_mode: str | None = Field(
        None, description="walk | drive | transit; default: route's mode"
    )
    force_refresh: bool = Field(
        False, description="If true, recompute all segments (ignore cache/cooldown)"
    )

    @field_validator("transport_mode")
    @classmethod
    def validate_transport_mode(cls, v: str | None) -> str | None:
        if v is not None and v not in TRANSPORT_MODE_VALUES:
            raise ValueError("must be one of: walk, drive, transit")
        return v


class RouteSegmentResponse(BaseModel):
    """One segment (leg): from_location -> to_location; retry metadata when not success."""

    segment_order: int = Field(..., ge=0)
    from_location_id: str = Field(..., description="Location UUID (origin of this leg)")
    to_location_id: str = Field(..., description="Location UUID (destination of this leg)")
    distance_meters: int | None = None
    duration_seconds: int | None = None
    encoded_polyline: str | None = Field(None, description="Google encoded polyline for MapLibre")
    status: str = Field(
        "success",
        description="success | retryable_error | config_error | input_error | no_route",
    )
    error_type: str | None = Field(
        None, description="e.g. forbidden_or_unauthorized, server_or_rate_limit"
    )
    error_message: str | None = None
    provider_http_status: int | None = Field(None, description="e.g. 403, 500")
    next_retry_at: str | None = Field(None, description="ISO8601; next eligible retry on view")
    estimate_basis: Literal["departure_now"] | None = Field(
        None,
        description=(
            "Transit only: the duration was calculated for leaving at calculation time, "
            "not for a chosen travel day"
        ),
    )
    calculated_at: datetime | None = Field(
        None, description="When the cached estimate was computed (segment_cache.calculated_at)"
    )


class SharedTripInfo(BaseModel):
    """Trip info returned in public shared view (no user_id)."""

    name: str
    start_date: date_type | None = None
    end_date: date_type | None = None


class ShareTripResponse(BaseModel):
    """Response when creating or fetching a share link."""

    share_token: str
    share_url: str
    created_at: datetime
    expires_at: datetime | None = None


class PublicLocationSummary(BaseModel):
    """Public (share-link) location: explicit allowlist, no booking or private fields.

    Deliberately has NO booking / requires_booking / google_place_id / created_by /
    added_by_* fields, so a SQL mistake cannot leak them through the API layer.
    """

    id: str
    name: str
    city: str | None = None
    address: str | None = None
    google_link: str | None = None
    category: str | None = None
    note: str | None = None
    working_hours: str | None = None
    useful_link: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    image_url: str | None = None
    user_image_url: str | None = None
    user_image_crop: dict | None = None
    attribution_name: str | None = None
    attribution_uri: str | None = None

    @field_validator("attribution_uri")
    @classmethod
    def _safe_attribution_uri(cls, v: str | None) -> str | None:
        return safe_attribution_uri(v)


class PublicItineraryOptionLocation(BaseModel):
    """Public itinerary node: a stop inside an option."""

    id: str
    location_id: str
    sort_order: int
    time_period: str
    location: PublicLocationSummary


class PublicItineraryOption(BaseModel):
    """Public itinerary node: option (no created_by). ItineraryRoute carries no private data."""

    id: str
    option_index: int
    starting_city: str | None = None
    ending_city: str | None = None
    created_at: datetime | None = None
    locations: list[PublicItineraryOptionLocation] = Field(default_factory=list)
    routes: list[ItineraryRoute] = Field(default_factory=list)


class PublicItineraryDay(BaseModel):
    """Public itinerary node: day."""

    id: str
    date: date_type | None = None
    sort_order: int
    created_at: datetime | None = None
    active_option_id: str | None = None
    options: list[PublicItineraryOption] = Field(default_factory=list)


class PublicItineraryResponse(BaseModel):
    """Public itinerary tree."""

    days: list[PublicItineraryDay] = Field(default_factory=list)


class SharedTripResponse(BaseModel):
    """Full public shared trip view: trip info + locations + itinerary (allowlisted)."""

    trip: SharedTripInfo
    locations: list[PublicLocationSummary]
    itinerary: PublicItineraryResponse


class RouteWithSegmentsResponse(BaseModel):
    """Route plus per-segment data and geometry (for recalculate and get-with-segments)."""

    route_id: str = Field(..., description="Route UUID")
    option_id: str = Field(..., description="Parent option UUID")
    label: str | None = None
    transport_mode: str = Field(..., description="walk | drive | transit")
    duration_seconds: int | None = None
    distance_meters: int | None = None
    sort_order: int = Field(..., ge=0)
    option_location_ids: list[str] = Field(default_factory=list)
    segments: list[RouteSegmentResponse] = Field(default_factory=list)
    route_status: str = Field(
        "ok",
        description=(
            "ok = all segments success; error = one or more segments failed (partial or total)"
        ),
    )


# -------- Google Maps shared list import schemas --------


class ImportGoogleListBody(BaseModel):
    """Request body for importing locations from a Google Maps shared list."""

    google_list_url: str = Field(..., min_length=1, description="Google Maps shared list URL")

    @field_validator("google_list_url")
    @classmethod
    def validate_url_safety(cls, v: str) -> str:
        try:
            return validate_google_maps_url(v)
        except URLValidationError as exc:
            raise ValueError(str(exc)) from exc


class ImportedLocationSummary(BaseModel):
    """Summary of one location in the import result."""

    name: str
    status: str  # "imported", "existing", "failed"
    detail: str | None = None


class ImportGoogleListResponse(BaseModel):
    """Response for bulk import from Google Maps list."""

    imported_count: int
    existing_count: int
    failed_count: int
    imported: list[ImportedLocationSummary]
    existing: list[ImportedLocationSummary]
    failed: list[ImportedLocationSummary]
    # True when the Google quota ran out mid-import (C6): already-resolved
    # places were still saved.
    quota_exhausted: bool = False


# ---------------------------------------------------------------------------
# Trip membership
# ---------------------------------------------------------------------------


class TripMemberResponse(BaseModel):
    """A member of a trip."""

    id: str
    user_id: str
    email: str | None = None
    role: str
    joined_at: str


class InviteLinkResponse(BaseModel):
    """An invite link (returned on creation or listing)."""

    id: str
    invite_url: str
    expires_at: str
    created_at: str


class InvitePreviewResponse(BaseModel):
    """Public-facing preview of an invitation (minimal data)."""

    trip_name: str
    expires_at: str
    status: str  # active, expired, revoked


class InviteAcceptResponse(BaseModel):
    """Result of accepting an invitation."""

    trip_id: str
    role: str


# ---------------------------------------------------------------------------
# Location bookings
# ---------------------------------------------------------------------------

BOOKING_STATUS_VALUES = frozenset({"pending", "confirmed", "cancelled"})
_CLEARABLE_BOOKING_FIELDS = frozenset(
    {
        "booking_time",
        "party_size",
        "party_members",
        "booked_by_member_id",
        "booked_by_name",
        "confirmation_code",
        "booking_url",
        "notes",
        "price_amount",
        "price_currency",
        "booking_date_start",
        "booking_date_end",
    }
)
_CURRENCY_PATTERN = r"^[A-Z]{3}$"


class PartyMember(BaseModel):
    """One member of the booking party."""

    member_id: UUID | None = Field(
        None, description="trip_members.id UUID, or null for non-app guests"
    )
    name: str = Field(..., min_length=1, max_length=255)


class UpsertBookingBody(BaseModel):
    """Request body for PUT upsert booking. All fields optional on update.

    To explicitly clear a nullable field back to NULL, include its name in
    ``clear_fields``.  For example ``{"clear_fields": ["price_amount", "price_currency"]}``
    removes the price.  Fields listed in ``clear_fields`` are NULLed even if
    the corresponding value parameter is omitted.
    """

    status: str | None = Field(None, description="pending | confirmed | cancelled")
    booking_time: time_type | None = None
    party_size: int | None = Field(None, gt=0, le=10_000)
    party_members: list[PartyMember] | None = Field(None, max_length=_MAX_PARTY_MEMBERS)
    booked_by_member_id: UUID | None = Field(
        None, description="trip_members.id of the person who booked"
    )
    booked_by_name: str | None = Field(None, max_length=255)
    confirmation_code: str | None = Field(None, max_length=100)
    booking_url: str | None = Field(None, max_length=2048)
    notes: str | None = Field(None, max_length=2000)
    price_amount: float | None = Field(None, ge=0)
    price_currency: str | None = Field(None, min_length=3, max_length=3, pattern=_CURRENCY_PATTERN)
    booking_date_start: date_type | None = None
    booking_date_end: date_type | None = None
    clear_fields: list[str] | None = Field(
        None,
        max_length=_MAX_CLEAR_FIELDS,
        description=(
            "Field names to explicitly set to NULL. "
            "Valid names: booking_time, party_size, party_members, "
            "booked_by_member_id, booked_by_name, confirmation_code, "
            "booking_url, notes, price_amount, price_currency, "
            "booking_date_start, booking_date_end"
        ),
    )

    @field_validator("status")
    @classmethod
    def validate_status(cls, v: str | None) -> str | None:
        if v is not None and v not in BOOKING_STATUS_VALUES:
            raise ValueError("status must be one of: pending, confirmed, cancelled")
        return v

    @field_validator("booking_url")
    @classmethod
    def validate_booking_url(cls, v: str | None) -> str | None:
        if v is not None:
            v = v.strip()
            if v and not (v.lower().startswith("https://") or v.lower().startswith("http://")):
                raise ValueError("booking_url must be an http/https URL")
        return v

    @field_validator("clear_fields")
    @classmethod
    def validate_clear_fields(cls, v: list[str] | None) -> list[str] | None:
        if v is not None:
            invalid = set(v) - _CLEARABLE_BOOKING_FIELDS
            if invalid:
                raise ValueError(f"Invalid clear_fields: {sorted(invalid)}")
        return v

    @model_validator(mode="after")
    def validate_date_range(self) -> "UpsertBookingBody":
        # Only validate when BOTH dates are in the same payload.
        # Partial updates (only end or only start) are valid — the DB
        # CHECK constraints enforce the full-state invariants.
        if (
            self.booking_date_start is not None
            and self.booking_date_end is not None
            and self.booking_date_end < self.booking_date_start
        ):
            raise ValueError("booking_date_end must be >= booking_date_start")
        return self


class BookingResponse(BaseModel):
    """Response body for booking endpoints."""

    id: str = Field(..., description="Booking UUID")
    location_id: str
    trip_id: str
    status: str = Field(..., description="pending | confirmed | cancelled")
    booking_time: str | None = None
    party_size: int | None = None
    party_members: list[PartyMember] | None = None
    booked_by_member_id: str | None = None
    booked_by_name: str | None = None
    confirmation_code: str | None = None
    booking_url: str | None = None
    notes: str | None = None
    price_amount: float | None = None
    price_currency: str | None = None
    booking_date_start: str | None = None
    booking_date_end: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
