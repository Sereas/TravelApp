"""Best-effort cleanup of user-uploaded photo objects in Supabase Storage.

Objects live in the public ``user-photos`` bucket at ``{trip_id}/{location_id}/{uuid}``
(plus legacy ``{trip_id}/{location_id}.{ext}``). Deleting database rows does not delete
them, and the bucket is publicly readable, so removed trips/locations must be cleaned up
here. Storage ``list`` is per folder (no recursion), so a trip cleanup lists the trip
prefix and then each location folder, under a hard cap on list calls.

Nothing here touches the database, nothing here raises, and nothing PII-bearing is logged
(ids and counts only).
"""

from __future__ import annotations

from uuid import UUID

import structlog

from backend.app.core.db_errors import error_log_fields

logger: structlog.stdlib.BoundLogger = structlog.get_logger("storage_cleanup")

USER_PHOTOS_BUCKET = "user-photos"
LEGACY_PHOTO_EXTS = ("jpg", "png", "webp")

LIST_PAGE_SIZE = 1000
# Hard ceiling on storage ``list`` calls for one trip cleanup (1+ for the trip prefix, the
# rest for location folders). A trip with more folders than this is cleaned partially and
# the truncation is logged.
MAX_STORAGE_LIST_CALLS = 200
REMOVE_CHUNK_SIZE = 100


def legacy_photo_paths(trip_id: UUID | str, location_id: UUID | str) -> list[str]:
    return [f"{trip_id}/{location_id}.{ext}" for ext in LEGACY_PHOTO_EXTS]


def cleanup_location_photo_objects(supabase, trip_id: UUID | str, location_id: UUID | str) -> None:
    """Best-effort: remove every user-photo object of a deleted location.

    One storage list (the location's folder) + one storage remove; no DB calls.
    """
    try:
        bucket = supabase.storage.from_(USER_PHOTOS_BUCKET)
        paths = legacy_photo_paths(trip_id, location_id)
        entries = bucket.list(f"{trip_id}/{location_id}") or []
        paths += [f"{trip_id}/{location_id}/{e['name']}" for e in entries if e.get("name")]
        bucket.remove(paths)
    except Exception as exc:
        logger.warning(
            "location_photo_cleanup_failed",
            location_id=str(location_id),
            trip_id=str(trip_id),
            error_category="storage",
            **error_log_fields(exc),
        )


def _is_folder(entry: dict) -> bool:
    """Storage list returns folders as entries without an object id."""
    return entry.get("id") is None


def cleanup_trip_photo_objects(supabase, trip_id: UUID | str) -> None:
    """Best-effort: remove everything under ``{trip_id}/`` in the user-photos bucket.

    Lists the trip prefix (paginated), then each location folder, then removes the
    collected object paths in chunks of ``REMOVE_CHUNK_SIZE`` (one ``remove`` per chunk).
    Total ``list`` calls are capped at ``MAX_STORAGE_LIST_CALLS``.
    """
    trip = str(trip_id)
    list_calls = 0
    truncated = False
    removed = 0
    try:
        bucket = supabase.storage.from_(USER_PHOTOS_BUCKET)
        paths: list[str] = []
        folders: list[str] = []

        # 1) trip prefix: location folders + legacy ``{loc}.{ext}`` files
        offset = 0
        while True:
            if list_calls >= MAX_STORAGE_LIST_CALLS:
                truncated = True
                break
            page = bucket.list(trip, {"limit": LIST_PAGE_SIZE, "offset": offset}) or []
            list_calls += 1
            for entry in page:
                name = entry.get("name")
                if not name:
                    continue
                if _is_folder(entry):
                    folders.append(name)
                else:
                    paths.append(f"{trip}/{name}")
            if len(page) < LIST_PAGE_SIZE:
                break
            offset += LIST_PAGE_SIZE

        # 2) one list per location folder (first page; a location holds a handful of files)
        for folder in folders:
            if list_calls >= MAX_STORAGE_LIST_CALLS:
                truncated = True
                break
            entries = bucket.list(f"{trip}/{folder}", {"limit": LIST_PAGE_SIZE, "offset": 0}) or []
            list_calls += 1
            paths.extend(f"{trip}/{folder}/{e['name']}" for e in entries if e.get("name"))

        # 3) batched removal
        for i in range(0, len(paths), REMOVE_CHUNK_SIZE):
            chunk = paths[i : i + REMOVE_CHUNK_SIZE]
            bucket.remove(chunk)
            removed += len(chunk)
    except Exception as exc:
        logger.warning(
            "trip_photo_cleanup_failed",
            trip_id=trip,
            removed=removed,
            error_category="storage",
            **error_log_fields(exc),
        )
        return

    if truncated:
        logger.warning(
            "trip_photo_cleanup_truncated",
            trip_id=trip,
            removed=removed,
            list_calls=list_calls,
            error_category="storage",
        )
    else:
        logger.info("trip_photo_cleanup_done", trip_id=trip, removed=removed)
