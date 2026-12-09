"""Unified Google Maps shared list import logic.

Both the non-streaming endpoint (drains iterator to return ImportGoogleListResponse)
and the SSE streaming endpoint (yields each event as a JSON dict) consume this single
async generator.  No business logic lives in the routers.
"""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field

import structlog
from fastapi import HTTPException, status
from starlette.concurrency import run_in_threadpool

from backend.app.clients.google_list_scraper import GoogleListScraper
from backend.app.clients.google_places import GoogleListParseError
from backend.app.core import analytics
from backend.app.core.db_errors import error_log_fields
from backend.app.routers.locations_google import (
    _resolve_city,
    _suggest_category,
)
from backend.app.services.place_detail_cache import (
    lookup_cached_place,
    write_place_to_cache,
)
from backend.app.services.place_photos import ensure_place_photo

logger: structlog.stdlib.BoundLogger = structlog.get_logger("google_list_import_service")


# ---------------------------------------------------------------------------
# Event dataclasses
# ---------------------------------------------------------------------------


@dataclass
class ScrapingStarted:
    """Fired immediately before the Playwright scrape begins."""


@dataclass
class ScrapingDone:
    """Fired after scraping completes; total = number of scraped items."""

    total_items: int


@dataclass
class EnrichingItem:
    """Fired once per scraped place after Places API resolution.

    status: 'imported' | 'existing' | 'failed'
    """

    index: int
    name: str
    status: str = "imported"


@dataclass
class SavingStarted:
    """Fired just before the batch DB insert."""

    count: int


@dataclass
class ImportComplete:
    """Final event: summary of the import run."""

    inserted: list[dict] = field(default_factory=list)  # raw location dicts
    skipped: list[str] = field(default_factory=list)  # names of dupes / failures
    # True when the Google quota ran out mid-import: enrichment stopped early,
    # but everything resolved before that point was still saved.
    quota_exhausted: bool = False


@dataclass
class ImportError:
    """Fired on unrecoverable errors (scrape failure, parse error)."""

    message: str


# Union type for type checkers / documentation
ImportEvent = (
    ScrapingStarted | ScrapingDone | EnrichingItem | SavingStarted | ImportComplete | ImportError
)


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------


def _build_note(existing_note: str | None, used_nearby: bool, original_name: str) -> str | None:
    parts: list[str] = []
    if used_nearby:
        parts.append(f'Nearest place to dropped pin "{original_name}"')
    if existing_note:
        parts.append(existing_note)
    return " · ".join(parts) if parts else None


def _build_row(
    resolved,
    *,
    trip_id: str,
    user_id: str,
    user_email: str | None,
    display_name: str,
    used_nearby: bool,
    place_note: str | None,
) -> dict:
    """Build a DB-ready location dict from a resolved PlaceResolution.

    ``working_hours`` is intentionally left unset here. It is an
    Enterprise-tier field in the Google Places API and was dropped from the
    resolve call to keep every request in the Essentials/Pro SKU tiers. Users
    edit working hours manually after import.
    """
    suggested_category = _suggest_category(resolved.types)
    city = _resolve_city(resolved)
    google_link = f"https://www.google.com/maps/place/?q=place_id:{resolved.place_id}"
    return {
        "trip_id": trip_id,
        "name": resolved.name or display_name,
        "address": resolved.formatted_address,
        "google_link": google_link,
        "google_place_id": resolved.place_id,
        "google_source_type": "google_list_import",
        "added_by_user_id": user_id,
        "added_by_email": user_email,
        "city": city,
        "category": suggested_category,
        "latitude": resolved.latitude,
        "longitude": resolved.longitude,
        "note": _build_note(place_note, used_nearby, display_name),
    }


async def _find_place_id(places_client, place, *, display_name: str, has_coords: bool):
    """Find a Google place_id using FREE search (IDs Only) with fallback.

    Returns ``(place_id, used_nearby)`` or ``(None, False)``.
    Does NOT call Place Details — the caller checks the cache first.
    """
    from backend.app.clients.google_places import GooglePlacesClient

    is_coord_slug = GooglePlacesClient._is_coordinate_style_place_slug
    name_is_coords = place.name and is_coord_slug(place.name)
    search_name = None if name_is_coords else (place.name or None)

    place_id = None
    used_nearby = False

    try:
        if search_name:
            place_id = await asyncio.to_thread(
                places_client.search_place_id_by_text,
                search_name,
                latitude=place.latitude if has_coords else None,
                longitude=place.longitude if has_coords else None,
                radius_m=500.0 if has_coords else None,
            )
        elif has_coords:
            place_id = await asyncio.to_thread(
                places_client.search_place_id_nearby,
                place.latitude,
                place.longitude,
            )
            used_nearby = True
    except Exception:
        # Text search failed — retry without location bias
        if search_name and has_coords:
            with contextlib.suppress(Exception):
                place_id = await asyncio.to_thread(
                    places_client.search_place_id_by_text,
                    search_name,
                )
        # Still nothing — fall back to nearby coords
        if place_id is None and has_coords and search_name:
            with contextlib.suppress(Exception):
                place_id = await asyncio.to_thread(
                    places_client.search_place_id_nearby,
                    place.latitude,
                    place.longitude,
                )
                used_nearby = True

    return place_id, used_nearby


# ---------------------------------------------------------------------------
# Core iterator
# ---------------------------------------------------------------------------


async def import_google_list_iter(
    supabase,
    places_client,
    *,
    trip_id: str,
    user_id: str,
    user_email: str | None,
    url: str,
    reserve: Callable[[str], None],
) -> AsyncIterator[ImportEvent]:
    """Single source of truth for the Google Maps shared list import flow.

    Yields ImportEvent instances as it progresses.  Callers decide how to
    present them (drain to JSON response or map to SSE data dicts).

    ``reserve(endpoint)`` is a REQUIRED synchronous callable that reserves
    billable quota and raises ``HTTPException(429)`` when refused. It is called
    immediately before each paid Place Details call (``"list_import"``, cache
    misses only; existing and cached places are free) and before each photo
    download (``"place_photo"``). When the ``list_import`` reservation is
    refused, enrichment stops, the places already resolved are still saved and
    the final :class:`ImportComplete` carries ``quota_exhausted=True``.
    """
    started = time.perf_counter()
    yield ScrapingStarted()

    # Phase 1: Scraping
    scraper = GoogleListScraper()
    try:
        scraped_places = await scraper.extract_places(url)
    except GoogleListParseError as exc:
        raw = str(exc)
        _INTERNAL_MARKERS = ("CAPTCHA", "rate-limit", "Playwright", "Failed to scrape")
        if any(m in raw for m in _INTERNAL_MARKERS):
            user_message = (
                "We're having temporary technical difficulties importing this list. "
                "Please try again in a few minutes."
            )
        else:
            user_message = raw
        logger.warning(
            "google_list_parse_error",
            error_category="external_api",
            internal=user_message != raw,
            **error_log_fields(exc),
        )
        yield ImportError(message=user_message)
        return

    total = len(scraped_places)
    logger.info("google_list_scraped", trip_id=trip_id, count=total)
    yield ScrapingDone(total_items=total)

    # Fetch existing place_ids for dedup (single DB query)
    existing_rows = (
        await run_in_threadpool(
            lambda: (
                supabase.table("locations")
                .select("google_place_id")
                .eq("trip_id", trip_id)
                .execute()
            )
        )
    ).data or []
    existing_place_ids: set[str] = {
        r["google_place_id"] for r in existing_rows if r.get("google_place_id")
    }

    rows_to_insert: list[tuple[dict, str | None]] = []
    seen_place_ids: set[str] = set()
    skipped_names: list[str] = []
    quota_exhausted = False

    # Phase 2: Enrichment — free search → cache check → paid details on miss
    for i, place in enumerate(scraped_places, 1):
        display_name = place.name or f"({place.latitude}, {place.longitude})"
        has_coords = place.latitude != 0.0 and place.longitude != 0.0

        # Step 1: FREE search to find place_id
        place_id, used_nearby = await _find_place_id(
            places_client, place, display_name=display_name, has_coords=has_coords
        )

        if place_id is None:
            logger.warning(
                "google_list_enrichment_failed",
                place_name=display_name,
                error_category="external_api",
            )
            skipped_names.append(display_name)
            yield EnrichingItem(index=i, name=display_name, status="failed")
            continue

        if place_id in existing_place_ids or place_id in seen_place_ids:
            skipped_names.append(display_name)
            yield EnrichingItem(index=i, name=display_name, status="existing")
            continue

        # Step 2: cache check before the $17/1k call
        resolved = await asyncio.to_thread(lookup_cached_place, supabase, place_id)

        # Step 3: cache miss → paid Place Details call
        if resolved is None:
            # Reserve BEFORE spending. A refusal stops enrichment; places
            # resolved so far are still saved by phase 3.
            try:
                await run_in_threadpool(reserve, "list_import")
            except HTTPException as quota_exc:
                if quota_exc.status_code != status.HTTP_429_TOO_MANY_REQUESTS:
                    raise
                logger.warning(
                    "list_import_quota_exceeded",
                    trip_id=trip_id,
                    user_id=user_id,
                    resolved_so_far=len(rows_to_insert),
                )
                quota_exhausted = True
                break
            try:
                resolved = await asyncio.to_thread(places_client.get_place_by_id, place_id)
            except Exception:
                logger.warning(
                    "google_list_enrichment_failed",
                    place_name=display_name,
                    place_id=place_id,
                    error_category="external_api",
                    exc_info=True,
                )
                skipped_names.append(display_name)
                yield EnrichingItem(index=i, name=display_name, status="failed")
                continue

            # Write to cache for future lookups
            row_city = _resolve_city(resolved)
            row_category = _suggest_category(resolved.types)
            await asyncio.to_thread(
                write_place_to_cache,
                supabase,
                resolved,
                city=row_city,
                suggested_category=row_category,
            )

        seen_place_ids.add(resolved.place_id)
        row = _build_row(
            resolved,
            trip_id=trip_id,
            user_id=user_id,
            user_email=user_email,
            display_name=display_name,
            used_nearby=used_nearby,
            place_note=place.note,
        )
        rows_to_insert.append((row, resolved.first_photo_resource))
        yield EnrichingItem(
            index=i,
            name=resolved.name or display_name,
            status="imported",
        )

    # Phase 3: Batch insert
    inserted_locs: list[dict] = []
    if rows_to_insert:
        yield SavingStarted(count=len(rows_to_insert))
        db_rows = [row for row, _ in rows_to_insert]
        insert_result = await run_in_threadpool(
            lambda: supabase.table("locations").insert(db_rows).execute()
        )
        if not insert_result.data or len(insert_result.data) != len(db_rows):
            logger.error(
                "google_list_import_batch_failed",
                trip_id=trip_id,
                expected=len(db_rows),
                got=len(insert_result.data) if insert_result.data else 0,
                error_category="db",
            )
            yield ImportError(message="Failed to save locations. Please try again.")
            return

        inserted_locs = insert_result.data

        # Warm photo cache (best-effort, concurrent)
        async def _warm_photo(gp_id: str, resource: str) -> None:
            with contextlib.suppress(Exception):
                await asyncio.to_thread(
                    ensure_place_photo,
                    supabase,
                    places_client,
                    gp_id,
                    resource,
                    reserve=lambda: reserve("place_photo"),
                )

        photo_tasks = [
            _warm_photo(row["google_place_id"], photo_resource)
            for (row, photo_resource), _ in zip(rows_to_insert, inserted_locs, strict=True)
            if row.get("google_place_id") and photo_resource
        ]
        if photo_tasks:
            await asyncio.gather(*photo_tasks, return_exceptions=True)

    logger.info(
        "google_list_imported",
        trip_id=trip_id,
        inserted=len(inserted_locs),
        skipped=len(skipped_names),
    )
    analytics.capture_event(
        "list_import_finished",
        user_id,
        {
            "trip_id": trip_id,
            "scraped_count": total,
            "imported_count": len(inserted_locs),
            "skipped_count": len(skipped_names),
            "quota_exhausted": quota_exhausted,
            "duration_ms": round((time.perf_counter() - started) * 1000, 1),
        },
    )
    yield ImportComplete(
        inserted=inserted_locs, skipped=skipped_names, quota_exhausted=quota_exhausted
    )
