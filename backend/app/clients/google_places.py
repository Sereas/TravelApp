"""Google Places API client.

Integration is optional and controlled by the GOOGLE_PLACES_API_KEY env var.
When the key is missing, callers should treat the client as disabled and avoid
calling Google to preserve quotas.
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

import httpx
import structlog

logger: structlog.stdlib.BoundLogger = structlog.get_logger("google_places")

# Google place IDs are alphanumeric strings (may contain underscores/hyphens).
# Validating this prevents path traversal when interpolating into API URLs.
_PLACE_ID_RE = re.compile(r"^[A-Za-z0-9_\-]+$")

# Client-generated autocomplete session tokens must match this pattern. Same
# character set as place_ids; Pydantic already enforces at the router
# boundary, but the client re-validates before concatenating into a URL.
_SESSION_TOKEN_RE = re.compile(r"^[A-Za-z0-9_\-]{16,128}$")

# Validate photo resource names (e.g. "places/ChIJ.../photos/Aaw_FcI...")
_PHOTO_RESOURCE_RE = re.compile(r"^places/[A-Za-z0-9_\-]+/photos/[A-Za-z0-9_\-]+$")

# Allowed hosts for Google photo URIs (SSRF protection)
_ALLOWED_PHOTO_HOSTS = frozenset(
    {
        "lh3.googleusercontent.com",
        "streetviewpixels-pa.googleapis.com",
        "maps.googleapis.com",
    }
)


_SHORT_LINK_HOSTS = frozenset({"goo.gl", "maps.app.goo.gl", "app.goo.gl"})


def _is_short_link_url(url: str) -> bool:
    """True for https URLs whose parsed hostname is exactly a Google short-link host."""
    try:
        parsed = urlparse(url)
        return parsed.scheme == "https" and (parsed.hostname or "").lower() in _SHORT_LINK_HOSTS
    except ValueError:
        return False


def _is_redirect_target_allowed(url: str) -> bool:
    """A redirect hop may only lead to another short link or to google.com itself (https)."""
    try:
        parsed = urlparse(url)
        host = (parsed.hostname or "").lower()
    except ValueError:
        return False
    if parsed.scheme != "https":
        return False
    return host in _SHORT_LINK_HOSTS or host == "google.com" or host.endswith(".google.com")


class GooglePlacesDisabledError(RuntimeError):
    """Raised when Google Places integration is not configured."""


class GoogleListParseError(RuntimeError):
    """Raised when parsing a Google Maps shared list fails."""


@dataclass
class PlaceResolution:
    """Normalized subset of Place Details.

    Field selection is cost-driven: we keep the place inside the *Place Details
    Pro* SKU (needed for ``displayName``) and deliberately exclude
    Enterprise-tier fields (``websiteUri``, ``nationalPhoneNumber``,
    ``regularOpeningHours``). ``first_photo_resource`` rides along for free
    inside the Pro call — it is the ``photos[0].name`` identifier used later
    by ``fetch_photo_bytes`` to lazily download the actual image bytes.
    """

    place_id: str
    name: str
    formatted_address: str | None
    latitude: float | None
    longitude: float | None
    types: list[str]
    first_photo_resource: str | None


@dataclass
class AutocompleteSuggestion:
    """One prediction returned by Autocomplete (New).

    Populated from ``suggestions[].placePrediction.structuredFormat`` which
    splits a Google display name into ``mainText`` (place name, usually
    bolded in the UI) and ``secondaryText`` (disambiguating address line).
    ``types`` (Google's place-type tags) lets the frontend render a
    category-coloured icon without a second API call.

    The Autocomplete (New) SKU is per-request, not per-field: the field mask
    only controls response payload size. This dataclass intentionally omits
    every Pro- and Enterprise-tier Place Details field so nothing in the
    autocomplete response path can accidentally trigger a higher SKU.
    """

    place_id: str
    main_text: str
    secondary_text: str | None
    types: list[str]


class GooglePlacesClient:
    """Thin wrapper around the **new** Places API (v1)."""

    _SEARCH_URL = "https://places.googleapis.com/v1/places:searchText"
    _NEARBY_URL = "https://places.googleapis.com/v1/places:searchNearby"
    _AUTOCOMPLETE_URL = "https://places.googleapis.com/v1/places:autocomplete"
    _MEDIA_URL = "https://places.googleapis.com/v1"
    # Text Search rejects overlong / invalid queries; stay under common API limits.
    _TEXT_QUERY_MAX_BYTES = 256

    def __init__(self, api_key: str) -> None:
        if not api_key:
            raise GooglePlacesDisabledError("GOOGLE_PLACES_API_KEY is not configured")
        self._api_key = api_key
        self._http = httpx.Client(timeout=10.0)

    def close(self) -> None:
        self._http.close()

    def fetch_photo_bytes(
        self,
        photo_resource_name: str,
        max_width_px: int = 600,
        max_height_px: int = 400,
    ) -> bytes:
        """Download photo bytes for a Places photo resource.

        Uses skipHttpRedirect=true to get the photoUri in JSON, then downloads
        the actual image bytes from that URI.
        """
        if not _PHOTO_RESOURCE_RE.match(photo_resource_name or ""):
            raise ValueError("Invalid photo resource name")
        # The key goes in a header, never in the URL: httpx error messages (and therefore
        # logs) print the full request URL.
        url = (
            f"{self._MEDIA_URL}/{photo_resource_name}/media"
            f"?maxWidthPx={max_width_px}&maxHeightPx={max_height_px}&skipHttpRedirect=true"
        )
        resp = self._http.get(url, headers={"X-Goog-Api-Key": self._api_key})
        resp.raise_for_status()
        photo_uri = resp.json().get("photoUri")
        if not photo_uri:
            raise RuntimeError(f"No photoUri in response for {photo_resource_name}")
        parsed = urlparse(photo_uri)
        if parsed.scheme != "https" or parsed.hostname not in _ALLOWED_PHOTO_HOSTS:
            raise RuntimeError(f"Unexpected photoUri host: {parsed.hostname!r}")
        img_resp = self._http.get(photo_uri)
        img_resp.raise_for_status()
        return img_resp.content

    def get_place_by_id(
        self,
        place_id: str,
        *,
        session_token: str | None = None,
    ) -> PlaceResolution:
        """Look up a place directly by its Google place_id.

        Field mask is pinned to *Place Details Pro* tier. ``displayName`` is the
        only Pro-tier field (it forces this SKU); the others are Essentials and
        ride along for free. Enterprise-tier fields (``websiteUri``,
        ``nationalPhoneNumber``, ``regularOpeningHours``) are intentionally
        excluded — they would bump every call to the Enterprise SKU.

        ``session_token`` (optional) is forwarded as the ``?sessionToken=``
        query parameter. When the caller also passed the same token to
        ``autocomplete()`` earlier, Google bills all of those Autocomplete
        (New) calls at the FREE Session Usage SKU. Without a session token,
        each autocomplete request is billed at $2.83 / 1000 (first 10k/mo
        free). This is the ONLY mechanism that collapses the autocomplete
        charges into the free tier — it must be forwarded unchanged.
        """
        if not _PLACE_ID_RE.match(place_id):
            raise ValueError(f"Invalid place_id format: {place_id!r}")
        field_mask = "id,displayName,formattedAddress,location,types,photos"
        headers = {
            "X-Goog-Api-Key": self._api_key,
            "X-Goog-FieldMask": field_mask,
        }
        url = f"https://places.googleapis.com/v1/places/{place_id}"
        if session_token:
            # Defence-in-depth: Pydantic already validates token shape at
            # the router boundary, but this is the only place that builds
            # a Google URL so we re-check before string-concat.
            if not _SESSION_TOKEN_RE.match(session_token):
                raise ValueError(f"Invalid session_token format (length={len(session_token)})")
            url = f"{url}?sessionToken={session_token}"
        start = time.perf_counter()
        resp = self._http.get(url, headers=headers)
        resp.raise_for_status()
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        data = resp.json()
        logger.info(
            "places_get_by_id_done",
            duration_ms=duration_ms,
            place_id=place_id,
            had_session_token=bool(session_token),
        )
        return self._place_to_resolution(data)

    def autocomplete(
        self,
        input_text: str,
        *,
        session_token: str | None = None,
        language: str | None = None,
        region: str | None = None,
        location_bias: tuple[float, float, float] | None = None,
    ) -> list[AutocompleteSuggestion]:
        """Places API (New) Autocomplete — typeahead suggestions.

        SKU: Autocomplete (New). When ``session_token`` is passed here AND
        forwarded to a subsequent :meth:`get_place_by_id` call in the same
        UX flow, Google bills every autocomplete request in the session at
        the FREE Session Usage SKU. If the user abandons the search (no
        matching Place Details call), billing falls back to $2.83 / 1000
        per request (first 10k/mo free).

        The field mask contains only Autocomplete-response tokens
        (``suggestions.placePrediction.{placeId, structuredFormat, types}``)
        and NEVER any Place Details field — the AST regression test in
        ``test_locations_google_preview.py::test_field_masks_contain_no_enterprise_fields``
        will fail the build if an Enterprise token ever slips in.

        ``location_bias``: optional ``(lat, lng, radius_m)`` tuple that
        narrows ranking without restricting results.
        """
        if not input_text or not input_text.strip():
            raise ValueError("input_text must not be empty")
        if session_token is not None and not _SESSION_TOKEN_RE.match(session_token):
            # Defence-in-depth: Pydantic already validates at the router
            # boundary. Do not log the raw token in the error message.
            raise ValueError(f"Invalid session_token format (length={len(session_token)})")

        field_mask = (
            "suggestions.placePrediction.placeId,"
            "suggestions.placePrediction.structuredFormat,"
            "suggestions.placePrediction.types"
        )
        headers = {
            "X-Goog-Api-Key": self._api_key,
            "X-Goog-FieldMask": field_mask,
        }
        payload: dict[str, Any] = {"input": input_text}
        if session_token:
            payload["sessionToken"] = session_token
        if language:
            payload["languageCode"] = language
        if region:
            payload["regionCode"] = region
        if location_bias:
            lat, lng, radius = location_bias
            payload["locationBias"] = {
                "circle": {
                    "center": {"latitude": lat, "longitude": lng},
                    "radius": radius,
                }
            }

        start = time.perf_counter()
        resp = self._http.post(self._AUTOCOMPLETE_URL, json=payload, headers=headers)
        resp.raise_for_status()
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        data = resp.json()

        suggestions: list[AutocompleteSuggestion] = []
        for item in data.get("suggestions") or []:
            pred = item.get("placePrediction")
            if not pred:
                continue
            place_id = str(pred.get("placeId") or "").strip()
            if not place_id or not _PLACE_ID_RE.match(place_id):
                continue
            structured = pred.get("structuredFormat") or {}
            main_text = str(((structured.get("mainText") or {}).get("text")) or "").strip()
            secondary_raw = (structured.get("secondaryText") or {}).get("text")
            secondary_text = str(secondary_raw).strip() if secondary_raw else None
            types_raw = pred.get("types") or []
            types = [str(t) for t in types_raw if isinstance(t, str)]
            if not main_text:
                # A prediction without a name is not renderable; skip.
                continue
            suggestions.append(
                AutocompleteSuggestion(
                    place_id=place_id,
                    main_text=main_text,
                    secondary_text=secondary_text,
                    types=types,
                )
            )

        logger.debug(
            "places_autocomplete",
            duration_ms=duration_ms,
            results=len(suggestions),
            had_session_token=bool(session_token),
        )
        return suggestions

    @staticmethod
    def _extract_place_id_from_url(url: str) -> str | None:
        """Extract a place_id from URLs like …/maps/place/?q=place_id:ChIJ..."""
        parsed = urlparse(url)
        qs = parse_qs(parsed.query)
        for val in qs.get("q", []):
            if val.startswith("place_id:"):
                pid = val[len("place_id:") :]
                if pid and _PLACE_ID_RE.match(pid):
                    return pid
        return None

    def _try_place_id_lookup(self, place_id: str, start: float) -> PlaceResolution:
        """Attempt a direct place_id lookup; log and re-raise on failure."""
        try:
            result = self.get_place_by_id(place_id)
            duration_ms = round((time.perf_counter() - start) * 1000, 1)
            logger.info(
                "places_resolve_ok",
                duration_ms=duration_ms,
                place_id=result.place_id,
                resolved_name=result.name,
                method="place_id_lookup",
            )
            return result
        except Exception:
            duration_ms = round((time.perf_counter() - start) * 1000, 1)
            logger.warning(
                "places_resolve_failed",
                duration_ms=duration_ms,
                error_category="external_api",
                method="place_id_lookup",
                exc_info=True,
            )
            raise

    def resolve_from_link(self, google_link: str) -> PlaceResolution:
        """Resolve a Google Maps URL using name + location bias via Places API (new).

        Flow:
        0. If the URL contains a place_id, look it up directly (no search needed).
        1. Follow short maps.app.goo.gl redirects to get the long Maps URL.
        2. Parse a human-readable name and precise lat/lng from the URL.
        3. Call places:searchText with that name and a circular locationBias.
        4. If we have a name but no coordinates, search by name alone.
        5. If the /place/ slug is DMS coordinates (not a venue name), ignore it and
           use places:searchNearby at the parsed lat/lng when available.
        6. Fallback: call places:searchText with a truncated URL as textQuery.
        """
        start = time.perf_counter()
        logger.info(
            "places_resolve_start",
            link_host=urlparse(google_link).netloc,
        )

        # Fast path: URL contains an explicit place_id
        pid = self._extract_place_id_from_url(google_link)
        if pid:
            return self._try_place_id_lookup(pid, start)

        long_url = self._follow_redirects_if_needed(google_link)

        # Check again after redirect expansion
        pid = self._extract_place_id_from_url(long_url)
        if pid:
            return self._try_place_id_lookup(pid, start)

        name, lat, lng = self._extract_name_and_location_from_url(long_url)
        if name and self._is_coordinate_style_place_slug(name):
            name = None
        logger.info(
            "places_resolve_branch",
            has_name=name is not None,
            has_coords=(lat is not None and lng is not None),
        )
        try:
            if name and lat is not None and lng is not None:
                result = self._search_place_by_text(
                    name, latitude=lat, longitude=lng, radius_m=500.0
                )
            elif name:
                result = self._search_place_by_text(name)
            elif lat is not None and lng is not None:
                result = self._search_place_nearby(lat, lng)
            else:
                result = self._search_place_by_text(self._truncate_text_query(long_url))
        except Exception:
            duration_ms = round((time.perf_counter() - start) * 1000, 1)
            logger.warning(
                "places_resolve_failed",
                duration_ms=duration_ms,
                error_category="external_api",
                exc_info=True,
            )
            raise
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        logger.info(
            "places_resolve_ok",
            duration_ms=duration_ms,
            place_id=result.place_id,
            resolved_name=result.name,
        )
        return result

    def _follow_redirects_if_needed(self, url: str) -> str:
        # SSRF guard: only ever request real Google short-link hosts over https. The host
        # is taken from the parsed hostname (not a substring of netloc, which
        # "http://goo.gl@169.254.169.254/" or "maps.app.goo.gl.evil.example" would satisfy)
        # and every redirect hop is validated again before it is requested.
        if not _is_short_link_url(url):
            return url
        # Follow redirects manually and stop as soon as we land on a Google Maps
        # URL.  Using follow_redirects=True would blindly chase all hops including
        # Google's bot-detection redirect to /sorry/index (HTTP 429), which leaves
        # us with a CAPTCHA URL we cannot parse or search against.
        current_url = url
        ua = (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
        )
        for hop in range(5):
            logger.info(
                "places_redirect_hop_start",
                hop=hop,
                host=urlparse(current_url).netloc,
            )
            hop_start = time.perf_counter()
            resp = self._http.get(
                current_url,
                follow_redirects=False,
                headers={"User-Agent": ua},
            )
            hop_ms = round((time.perf_counter() - hop_start) * 1000, 1)
            logger.info(
                "places_redirect_hop_done",
                hop=hop,
                duration_ms=hop_ms,
                status=resp.status_code,
            )
            location = resp.headers.get("location") or ""
            if not location or resp.status_code not in (301, 302, 303, 307, 308):
                break
            if not _is_redirect_target_allowed(location):
                logger.warning(
                    "places_redirect_blocked",
                    host=urlparse(location).hostname,
                    error_category="ssrf",
                )
                break
            current_url = location
            if "google.com/maps" in current_url:
                return current_url
        return current_url

    def _extract_name_and_location_from_url(
        self, url: str
    ) -> tuple[str | None, float | None, float | None]:
        """Extract place display name and high-precision lat/lng from a Google Maps URL."""
        parsed = urlparse(url)
        decoded_path = unquote(parsed.path)
        name: str | None = None
        lat: float | None = None
        lng: float | None = None

        # Name: segment after /place/ before the next slash, decode '+' as space.
        path_parts = [p for p in decoded_path.split("/") if p]
        for i, part in enumerate(path_parts):
            if part == "place" and i + 1 < len(path_parts):
                raw_name = path_parts[i + 1]
                name = raw_name.replace("+", " ")
                break

        # Lat/lng: from !3dLAT!4dLNG pattern inside the URL (place pin).
        decoded_full = unquote(url)
        m = re.search(r"!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)", decoded_full)
        if m:
            try:
                lat = float(m.group(1))
                lng = float(m.group(2))
            except ValueError:
                lat = lng = None

        # Viewport center: /...@lat,lng,17z/ when pin coords are absent.
        if lat is None or lng is None:
            m_at = re.search(r"@(-?\d+\.\d+),(-?\d+\.\d+)", decoded_full)
            if m_at:
                try:
                    lat = float(m_at.group(1))
                    lng = float(m_at.group(2))
                except ValueError:
                    lat = lng = None

        return name, lat, lng

    @staticmethod
    def _is_coordinate_style_place_slug(name: str) -> bool:
        """True if Maps /place/... segment is a coordinate label, not a venue name.

        Dropped pins often use DMS in the path (e.g. ``45°49'40.9\"N+6°12'01.0\"E``).
        Passing that string to Text Search triggers INVALID_ARGUMENT (400).
        """
        n = name.strip()
        if not n:
            return False
        return ("°" in n or "\u00b0" in n) or bool(
            re.search(r"[NSEW]", n, re.I) and re.search(r"\d\s*['\u2032]\s*\d", n)
        )

    @staticmethod
    def _truncate_text_query(text: str, max_bytes: int = 256) -> str:
        """Trim UTF-8 safely so ``textQuery`` stays within API size limits."""
        if not text:
            return text
        encoded = text.encode("utf-8")
        if len(encoded) <= max_bytes:
            return text
        trunc = encoded[:max_bytes]
        while trunc and (trunc[-1] & 0xC0) == 0x80:
            trunc = trunc[:-1]
        return trunc.decode("utf-8", errors="ignore")

    def _place_to_resolution(self, place: dict) -> PlaceResolution:
        location = place.get("location") or {}
        display_name = place.get("displayName") or {}
        photos = place.get("photos") or []
        first_photo = photos[0].get("name") if photos else None
        if first_photo and not _PHOTO_RESOURCE_RE.match(first_photo):
            logger.warning("unexpected_photo_resource_format", value=first_photo)
            first_photo = None
        return PlaceResolution(
            place_id=str(place.get("id") or ""),
            name=str(display_name.get("text") or ""),
            formatted_address=place.get("formattedAddress"),
            latitude=location.get("latitude"),
            longitude=location.get("longitude"),
            types=[str(t) for t in (place.get("types") or [])],
            first_photo_resource=first_photo,
        )

    # ------------------------------------------------------------------
    # ID-only search methods (FREE SKU) — return just the place_id
    # ------------------------------------------------------------------

    def search_place_id_nearby(self, latitude: float, longitude: float) -> str:
        """Nearby Search (IDs Only) — FREE, unlimited.

        Returns just the ``place_id`` string without calling Place Details.
        Callers can check a cache before deciding to call :meth:`get_place_by_id`.
        """
        field_mask = "places.id"
        headers = {
            "X-Goog-Api-Key": self._api_key,
            "X-Goog-FieldMask": field_mask,
        }
        for radius in (120.0, 500.0):
            payload: dict[str, Any] = {
                "locationRestriction": {
                    "circle": {
                        "center": {"latitude": latitude, "longitude": longitude},
                        "radius": radius,
                    }
                },
                "maxResultCount": 20,
                "rankPreference": "DISTANCE",
            }
            logger.info("places_nearby_search_start", radius=radius)
            start = time.perf_counter()
            resp = self._http.post(self._NEARBY_URL, json=payload, headers=headers)
            resp.raise_for_status()
            duration_ms = round((time.perf_counter() - start) * 1000, 1)
            data = resp.json()
            places = data.get("places") or []
            logger.info(
                "places_nearby_search_done",
                duration_ms=duration_ms,
                radius=radius,
                results=len(places),
                status=resp.status_code,
            )
            if places:
                place_id = str(places[0].get("id") or "")
                if not place_id:
                    raise RuntimeError("Places nearby search returned a result without a place_id")
                return place_id
        raise RuntimeError("Places nearby search returned no candidates near coordinates")

    def search_place_id_by_text(
        self,
        text_query: str,
        *,
        latitude: float | None = None,
        longitude: float | None = None,
        radius_m: float | None = None,
    ) -> str:
        """Text Search (IDs Only) — FREE, unlimited.

        Returns just the ``place_id`` string without calling Place Details.
        Callers can check a cache before deciding to call :meth:`get_place_by_id`.
        """
        field_mask = "places.id"
        headers = {
            "X-Goog-Api-Key": self._api_key,
            "X-Goog-FieldMask": field_mask,
        }
        payload: dict[str, Any] = {
            "textQuery": self._truncate_text_query(
                text_query, max_bytes=self._TEXT_QUERY_MAX_BYTES
            ),
            "pageSize": 1,
        }
        has_bias = latitude is not None and longitude is not None and radius_m is not None
        if has_bias:
            payload["locationBias"] = {
                "circle": {
                    "center": {
                        "latitude": latitude,
                        "longitude": longitude,
                    },
                    "radius": radius_m,
                }
            }
        logger.info("places_text_search_start", has_bias=has_bias)
        start = time.perf_counter()
        resp = self._http.post(self._SEARCH_URL, json=payload, headers=headers)
        resp.raise_for_status()
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        data = resp.json()
        places = data.get("places") or []
        logger.info(
            "places_text_search_done",
            duration_ms=duration_ms,
            results=len(places),
            status=resp.status_code,
        )
        if not places:
            raise RuntimeError("Places search returned no candidates")
        place_id = str(places[0].get("id") or "")
        if not place_id:
            raise RuntimeError("Places search returned a result without a place_id")
        return place_id

    # ------------------------------------------------------------------
    # Bundled search methods (FREE search + paid Details in one call)
    # ------------------------------------------------------------------

    def _search_place_nearby(self, latitude: float, longitude: float) -> PlaceResolution:
        """Nearby Search → Place Details Pro. Net ~$17/1k."""
        place_id = self.search_place_id_nearby(latitude, longitude)
        return self.get_place_by_id(place_id)

    def _search_place_by_text(
        self,
        text_query: str,
        *,
        latitude: float | None = None,
        longitude: float | None = None,
        radius_m: float | None = None,
    ) -> PlaceResolution:
        """Text Search → Place Details Pro. Net ~$17/1k."""
        place_id = self.search_place_id_by_text(
            text_query, latitude=latitude, longitude=longitude, radius_m=radius_m
        )
        return self.get_place_by_id(place_id)

    # ------------------------------------------------------------------
    # Link resolution — ID-only variant for cache intercept
    # ------------------------------------------------------------------

    def resolve_place_id_from_link(self, google_link: str) -> str:
        """Resolve a Google Maps URL to a ``place_id`` (FREE, no Place Details call).

        Same logic as :meth:`resolve_from_link` — redirects, URL parsing,
        free text/nearby search — but returns just the ``place_id`` string
        so the caller can check a cache before the paid Details call.
        """
        start = time.perf_counter()
        logger.info(
            "places_resolve_id_start",
            link_host=urlparse(google_link).netloc,
        )

        # Fast path: URL contains an explicit place_id
        pid = self._extract_place_id_from_url(google_link)
        if pid:
            if not _PLACE_ID_RE.match(pid):
                raise ValueError(f"Invalid place_id format: {pid!r}")
            logger.info("places_resolve_id_ok", place_id=pid, method="url_extract")
            return pid

        long_url = self._follow_redirects_if_needed(google_link)

        pid = self._extract_place_id_from_url(long_url)
        if pid:
            if not _PLACE_ID_RE.match(pid):
                raise ValueError(f"Invalid place_id format: {pid!r}")
            logger.info("places_resolve_id_ok", place_id=pid, method="url_extract_after_redirect")
            return pid

        name, lat, lng = self._extract_name_and_location_from_url(long_url)
        if name and self._is_coordinate_style_place_slug(name):
            name = None
        logger.info(
            "places_resolve_branch",
            has_name=name is not None,
            has_coords=(lat is not None and lng is not None),
        )
        try:
            if name and lat is not None and lng is not None:
                pid = self.search_place_id_by_text(
                    name, latitude=lat, longitude=lng, radius_m=500.0
                )
            elif name:
                pid = self.search_place_id_by_text(name)
            elif lat is not None and lng is not None:
                pid = self.search_place_id_nearby(lat, lng)
            else:
                pid = self.search_place_id_by_text(self._truncate_text_query(long_url))
        except Exception:
            duration_ms = round((time.perf_counter() - start) * 1000, 1)
            logger.warning(
                "places_resolve_id_failed",
                duration_ms=duration_ms,
                error_category="external_api",
                exc_info=True,
            )
            raise
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        logger.info(
            "places_resolve_id_ok",
            duration_ms=duration_ms,
            place_id=pid,
        )
        return pid
