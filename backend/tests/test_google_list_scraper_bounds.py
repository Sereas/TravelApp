"""A4: the Playwright scraper is bounded (concurrency, time, items) and egress-restricted."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from backend.app.clients import google_list_scraper as gls
from backend.app.clients.google_list_scraper import GoogleListScraper, ScrapedPlace
from backend.app.clients.google_places import GoogleListParseError

URL = "https://maps.app.goo.gl/abc123"


def _route(url: str, resource_type: str = "document") -> MagicMock:
    route = MagicMock()
    route.request = SimpleNamespace(url=url, resource_type=resource_type)
    route.abort = AsyncMock()
    route.continue_ = AsyncMock()
    return route


# --- egress allowlist -------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "url",
    [
        "https://www.google.com/maps/placelists/list/abc?hl=en",
        "https://consent.google.com/m?continue=x",
        "https://accounts.google.com/x",
        "https://maps.app.goo.gl/abc123",
        "https://www.gstatic.com/_/js/k=maps.js",
        "https://maps.googleapis.com/maps/api/js",
        "https://lh3.ggpht.com/p/x",
        "https://lh5.googleusercontent.com/p/x",
        "https://google.com/maps",
    ],
)
async def test_google_hosts_continue(url):
    route = _route(url, "script")
    await gls._restrict_egress(route)
    route.continue_.assert_awaited_once()
    route.abort.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example.com/steal",
        "http://169.254.169.254/latest/meta-data/",
        "http://localhost:8000/api/v1/trips",
        "https://google.com.evil.example/maps",
        "https://notgoogle.com/maps",
        "https://evilgstatic.com/x",
        "http://10.0.0.5/",
    ],
)
async def test_non_google_hosts_are_aborted(url):
    route = _route(url, "xhr")
    await gls._restrict_egress(route)
    route.abort.assert_awaited_once()
    route.continue_.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize("rtype", ["image", "font", "media"])
async def test_heavy_resource_types_aborted_even_on_google_hosts(rtype):
    route = _route("https://www.gstatic.com/x.png", rtype)
    await gls._restrict_egress(route)
    route.abort.assert_awaited_once()


@pytest.mark.asyncio
async def test_getlist_endpoint_is_allowed():
    route = _route("https://www.google.com/maps/preview/entitylist/getlist?hl=en&pb=x", "fetch")
    await gls._restrict_egress(route)
    route.continue_.assert_awaited_once()


# --- item cap ---------------------------------------------------------------


def test_cap_places_truncates():
    places = [ScrapedPlace(name=str(i), latitude=1.0, longitude=1.0) for i in range(10)]
    assert len(gls._cap_places(places, 3)) == 3
    assert gls._cap_places(places, 50) == places


# --- timeout + concurrency --------------------------------------------------


def _settings(**kw):
    base = dict(scraper_max_concurrency=1, scraper_timeout_seconds=5, list_import_max_items=100)
    base.update(kw)
    return SimpleNamespace(**base)


@pytest.fixture(autouse=True)
def _reset_semaphore():
    gls._scraper_semaphore = None
    yield
    gls._scraper_semaphore = None


@pytest.mark.asyncio
async def test_overall_timeout_raises_parse_error(monkeypatch):
    monkeypatch.setattr(gls, "get_settings", lambda: _settings(scraper_timeout_seconds=0.05))

    async def slow(self, url):
        await asyncio.sleep(5)

    monkeypatch.setattr(GoogleListScraper, "_extract_places_inner", slow)
    with pytest.raises(GoogleListParseError) as exc:
        await GoogleListScraper().extract_places(URL)
    assert "Failed to scrape" in str(exc.value)  # maps to the generic user-facing message


@pytest.mark.asyncio
async def test_concurrency_is_bounded_to_setting(monkeypatch):
    monkeypatch.setattr(gls, "get_settings", lambda: _settings(scraper_max_concurrency=2))
    running = 0
    peak = 0

    async def work(self, url):
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0.02)
        running -= 1
        return []

    monkeypatch.setattr(GoogleListScraper, "_extract_places_inner", work)
    await asyncio.gather(*(GoogleListScraper().extract_places(URL) for _ in range(6)))
    assert peak == 2


@pytest.mark.asyncio
async def test_semaphore_released_after_failure(monkeypatch):
    monkeypatch.setattr(gls, "get_settings", lambda: _settings())

    async def boom(self, url):
        raise GoogleListParseError("nope")

    monkeypatch.setattr(GoogleListScraper, "_extract_places_inner", boom)
    for _ in range(3):  # would hang on the 2nd iteration if the permit leaked
        with pytest.raises(GoogleListParseError):
            await asyncio.wait_for(GoogleListScraper().extract_places(URL), 2)


@pytest.mark.asyncio
async def test_waiting_for_a_busy_scraper_gives_up_with_parse_error(monkeypatch):
    monkeypatch.setattr(gls, "get_settings", lambda: _settings(scraper_timeout_seconds=0.1))
    release = asyncio.Event()

    async def hold(self, url):
        await release.wait()
        return []

    monkeypatch.setattr(GoogleListScraper, "_extract_places_inner", hold)
    first = asyncio.create_task(GoogleListScraper().extract_places(URL))
    await asyncio.sleep(0)
    # Second caller can't get the only permit within the timeout.
    with pytest.raises(GoogleListParseError):
        await GoogleListScraper().extract_places(URL)
    release.set()
    # first one itself times out (0.1s) or finishes; either way no hang
    with pytest.raises(GoogleListParseError):
        await first
