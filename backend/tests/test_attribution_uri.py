"""attribution_uri comes from Google but is rendered as a link on public pages.

Only absolute http(s) URLs with a host survive; anything else becomes None before it can
reach a client, including rows already stored in place_photos.
"""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from backend.app.models.schemas import LocationSummary, PublicLocationSummary
from backend.app.services.location_projection import (
    build_location_summary,
    enrich_locations_with_photos,
)
from backend.app.services.shared_projection import build_public_location
from backend.app.utils.safe_url import safe_attribution_uri

GOOD = [
    "https://maps.google.com/maps/contrib/123456789",
    "https://www.google.com/maps/contrib/1/photos",
    "http://maps.google.com/maps/contrib/1",
]
BAD = [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox",
    "//evil.example/x",
    "/relative/path",
    "evil.example/path",
    "ftp://example.com/x",
    "https://",
    "https:///nohost",
    "https://user:pw@evil.example/",
    "https://evil.example/\nSet-Cookie: x=1",
    "https://evil.example/ with space",
    "https://evil.example/\x00",
    "https://" + "a" * 3000 + ".example/",
    "",
    "   ",
]


@pytest.mark.parametrize("url", GOOD)
def test_valid_urls_pass_through(url):
    assert safe_attribution_uri(url) == url


@pytest.mark.parametrize("url", BAD)
def test_invalid_urls_become_none(url):
    assert safe_attribution_uri(url) is None


@pytest.mark.parametrize("value", [None, 5, {"a": 1}, ["https://x.example"]])
def test_non_strings_become_none(value):
    assert safe_attribution_uri(value) is None


def test_surrounding_whitespace_is_trimmed():
    assert safe_attribution_uri("  https://maps.google.com/x  ") == "https://maps.google.com/x"


# --- projections ------------------------------------------------------------


def _photos_sb(rows):
    sb = MagicMock()
    sb.table.return_value.select.return_value.in_.return_value.execute.return_value = MagicMock(
        data=rows
    )
    return sb


def test_enrich_locations_drops_bad_stored_uri():
    sb = _photos_sb(
        [
            {
                "google_place_id": "p1",
                "photo_url": "https://cdn/x.jpg",
                "attribution_name": "A",
                "attribution_uri": "javascript:alert(1)",
            },
            {
                "google_place_id": "p2",
                "photo_url": "https://cdn/y.jpg",
                "attribution_name": "B",
                "attribution_uri": "https://maps.google.com/maps/contrib/9",
            },
        ]
    )
    locs = {"a": {"google_place_id": "p1"}, "b": {"google_place_id": "p2"}}
    enrich_locations_with_photos(sb, locs)
    assert locs["a"]["attribution_uri"] is None
    assert locs["a"]["attribution_name"] == "A"
    assert locs["b"]["attribution_uri"] == "https://maps.google.com/maps/contrib/9"


def test_build_location_summary_sanitises_uri():
    row = {"name": "n", "attribution_uri": "javascript:alert(1)"}
    assert build_location_summary(row, "loc-1").attribution_uri is None


def test_build_public_location_sanitises_uri():
    row = {"name": "n", "attribution_uri": "data:text/html,x"}
    assert build_public_location(row, "loc-1").attribution_uri is None
    ok = {"name": "n", "attribution_uri": "https://maps.google.com/maps/contrib/1"}
    assert build_public_location(ok, "loc-1").attribution_uri == ok["attribution_uri"]


@pytest.mark.parametrize("model", [LocationSummary, PublicLocationSummary])
def test_response_models_are_a_backstop(model):
    assert model(id="1", name="n", attribution_uri="javascript:alert(1)").attribution_uri is None
    assert (
        model(id="1", name="n", attribution_uri="https://maps.google.com/x").attribution_uri
        == "https://maps.google.com/x"
    )
