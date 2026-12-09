"""Spoof-resistant client IP for rate limiting (TRUSTED_PROXY_HOPS)."""

from __future__ import annotations

import logging

import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from starlette.datastructures import Headers

from backend.app.core.client_ip import xff_chain
from backend.app.core.config import Settings, get_settings
from backend.app.core.rate_limit import client_ip, get_user_rate_limit_key

PEER = "10.9.9.9"
INVALID = "xff-invalid"


def _scope_request(xff: list[str] | None = None, peer: str | None = PEER) -> Request:
    headers = [(b"x-forwarded-for", v.encode()) for v in (xff or [])]
    scope = {
        "type": "http",
        "headers": headers,
        "client": (peer, 1234) if peer else None,
    }
    return Request(scope)


@pytest.fixture
def hops(monkeypatch):
    def _set(n: int) -> None:
        monkeypatch.setenv("TRUSTED_PROXY_HOPS", str(n))
        get_settings.cache_clear()

    return _set


# --- hops == 0 ------------------------------------------------------------


def test_hops_zero_uses_peer_and_ignores_xff(hops):
    hops(0)
    assert client_ip(_scope_request(["1.1.1.1, 2.2.2.2"])) == PEER


def test_default_is_zero(monkeypatch):
    monkeypatch.delenv("TRUSTED_PROXY_HOPS", raising=False)
    get_settings.cache_clear()
    assert client_ip(_scope_request(["1.1.1.1"])) == PEER


# --- hops > 0 -------------------------------------------------------------


def test_hops_one_picks_rightmost_even_with_fake_prefix(hops):
    hops(1)
    assert client_ip(_scope_request(["6.6.6.6, 7.7.7.7, 203.0.113.5"])) == "203.0.113.5"


def test_hops_two_picks_second_from_right(hops):
    hops(2)
    assert client_ip(_scope_request(["6.6.6.6, 203.0.113.5, 10.1.1.1"])) == "203.0.113.5"


def test_multiple_xff_header_lines_are_joined(hops):
    hops(2)
    assert client_ip(_scope_request(["6.6.6.6, 203.0.113.5", "10.1.1.1"])) == "203.0.113.5"


def test_whitespace_is_stripped(hops):
    hops(1)
    assert client_ip(_scope_request(["  6.6.6.6 ,   203.0.113.5  "])) == "203.0.113.5"


@pytest.mark.parametrize(
    "xff",
    [
        [],  # absent
        [""],  # empty
        ["203.0.113.5"],  # too few entries for hops=2
        ["not-an-ip, also-bad"],
        ["<script>, 1.1.1.1"],  # garbage in the selected slot
        ["999.1.1.1, 1.1.1.1"],
        ["1.1.1.1,,"],  # empty selected slot
    ],
)
def test_missing_short_or_invalid_fails_closed(hops, xff):
    hops(2)
    assert client_ip(_scope_request(xff)) == INVALID


def test_ipv6_is_keyed_on_its_slash_64(hops):
    hops(1)
    assert client_ip(_scope_request(["1.1.1.1, 2001:db8:1:2::1"])) == "2001:db8:1:2::/64"


def test_ipv6_rotation_inside_one_slash_64_is_one_key(hops):
    hops(1)
    keys = {client_ip(_scope_request([f"2001:db8:1:2:{i:x}::{i:x}"])) for i in range(1, 200)}
    assert keys == {"2001:db8:1:2::/64"}


def test_different_slash_64_gives_different_keys(hops):
    hops(1)
    assert client_ip(_scope_request(["2001:db8:1:2::1"])) != client_ip(
        _scope_request(["2001:db8:1:3::1"])
    )


def test_ipv4_mapped_ipv6_folds_to_ipv4_key(hops):
    hops(1)
    assert client_ip(_scope_request(["::ffff:203.0.113.5"])) == client_ip(
        _scope_request(["203.0.113.5"])
    )
    assert client_ip(_scope_request(["::ffff:203.0.113.5"])) == "203.0.113.5"


def test_scope_id_is_rejected(hops):
    hops(1)
    assert client_ip(_scope_request(["fe80::1%eth0"])) == INVALID


def test_hops_zero_peer_is_normalised(hops):
    hops(0)
    assert client_ip(_scope_request(None, peer="2001:db8:1:2::9")) == "2001:db8:1:2::/64"
    assert client_ip(_scope_request(None, peer="testclient")) == "testclient"


def test_blank_entries_keep_their_position(hops):
    hops(2)
    # ["1.1.1.1", "", "203.0.113.5"]: 2nd from right is the blank -> fail closed
    assert client_ip(_scope_request(["1.1.1.1,, 203.0.113.5"])) == INVALID
    hops(1)
    assert client_ip(_scope_request(["1.1.1.1,, 203.0.113.5"])) == "203.0.113.5"


def test_ipv6_with_brackets_and_port_is_rejected_not_guessed(hops):
    hops(1)
    assert client_ip(_scope_request(["[2001:db8::1]:443"])) == INVALID


def test_no_client_returns_unknown_when_hops_zero(hops):
    hops(0)
    assert client_ip(_scope_request(None, peer=None)) == "unknown"


def test_spoofed_leftmost_entry_does_not_change_key(hops):
    """Core property: rotating the client-controlled left-most entry keeps one bucket."""
    hops(1)
    keys = {
        get_user_rate_limit_key(_scope_request([f"{i}.{i}.{i}.{i}, 203.0.113.5"]))
        for i in range(1, 50)
    }
    assert keys == {"203.0.113.5"}


def test_get_user_rate_limit_key_uses_client_ip_when_unauthenticated(hops):
    hops(1)
    req = _scope_request(["9.9.9.9, 203.0.113.5"])
    req.state.user_id = None
    assert get_user_rate_limit_key(req) == "203.0.113.5"


# --- Settings validation ---------------------------------------------------


@pytest.mark.parametrize("value", ["-1", "6", "abc", "1.5", "99"])
def test_invalid_trusted_proxy_hops_refuses_to_start(monkeypatch, value):
    monkeypatch.setenv("TRUSTED_PROXY_HOPS", value)
    with pytest.raises(ValueError, match="TRUSTED_PROXY_HOPS"):
        Settings()


@pytest.mark.parametrize("value,expected", [("0", 0), ("1", 1), ("5", 5), (" 2 ", 2), ("", 0)])
def test_valid_trusted_proxy_hops(monkeypatch, value, expected):
    monkeypatch.setenv("TRUSTED_PROXY_HOPS", value)
    assert Settings().trusted_proxy_hops == expected


def test_trusted_proxy_hops_default_zero(monkeypatch):
    monkeypatch.delenv("TRUSTED_PROXY_HOPS", raising=False)
    assert Settings().trusted_proxy_hops == 0


# --- Limiter key_func integration -----------------------------------------


def test_limiter_with_client_ip_shares_bucket_across_spoofed_prefixes(hops):
    hops(1)
    test_limiter = Limiter(key_func=client_ip)
    app = FastAPI()
    app.state.limiter = test_limiter
    from slowapi.middleware import SlowAPIMiddleware

    app.add_middleware(SlowAPIMiddleware)
    app.add_exception_handler(
        RateLimitExceeded, lambda r, e: JSONResponse({"detail": "limited"}, status_code=429)
    )

    @app.get("/ping")
    @test_limiter.limit("2/minute")
    async def ping(request: Request):
        return {"ok": True}

    c = TestClient(app, raise_server_exceptions=False)
    codes = [
        c.get("/ping", headers={"X-Forwarded-For": f"{i}.0.0.1, 203.0.113.5"}).status_code
        for i in range(3)
    ]
    assert codes == [200, 200, 429]
    other = c.get("/ping", headers={"X-Forwarded-For": "1.0.0.1, 203.0.113.77"})
    assert other.status_code == 200


# --- The two explicit-key routes use client_ip -----------------------------


class _EmptySupabase:
    def table(self, name):
        return self

    def select(self, *a, **k):
        return self

    def eq(self, *a, **k):
        return self

    def rpc(self, *a, **k):
        return self

    def execute(self):
        return type("R", (), {"data": []})()


@pytest.fixture
def live_limiter():
    from backend.app.core.rate_limit import limiter
    from backend.app.db.supabase import get_supabase_client
    from backend.app.main import app

    app.dependency_overrides[get_supabase_client] = _EmptySupabase
    limiter.enabled = True  # conftest disables it for every test
    limiter.reset()
    yield app
    limiter.reset()
    app.dependency_overrides.clear()


@pytest.mark.parametrize(
    "path,limit",
    [("/api/v1/shared/tok", 60), ("/api/v1/invitations/tok", 30)],
)
def test_explicit_key_routes_ignore_spoofed_xff_prefix(hops, live_limiter, path, limit):
    hops(1)
    c = TestClient(live_limiter, raise_server_exceptions=False)
    statuses = [
        c.get(path, headers={"X-Forwarded-For": f"10.{i // 250}.{i % 250}.1, 203.0.113.5"})
        for i in range(limit + 1)
    ]
    assert statuses[-2].status_code != 429
    assert statuses[-1].status_code == 429
    # A different real client (right-most entry) is unaffected.
    fresh = c.get(path, headers={"X-Forwarded-For": "1.1.1.1, 203.0.113.99"})
    assert fresh.status_code != 429


# --- xff_chain classification and untrusted-selection warning --------------


def _headers(*lines: str) -> Headers:
    return Headers(raw=[(b"x-forwarded-for", v.encode()) for v in lines])


@pytest.mark.parametrize(
    "lines,expected",
    [
        ((), ""),
        (("8.8.8.8",), "G"),
        (("8.8.8.8, 104.16.0.1",), "G,C"),  # Cloudflare v4
        (("2606:4700::1",), "C"),  # Cloudflare v6
        (("100.64.0.1",), "P"),  # CGNAT
        (("10.0.0.1, 127.0.0.1, 169.254.1.1, fe80::1, ::1",), "P,P,P,P,P"),
        (("203.0.113.5",), "P"),  # documentation range, not global
        (("224.0.0.1, 0.0.0.0, 240.0.0.1",), "P,P,P"),
        (("2001:4860:4860::8888",), "G"),
        (("::ffff:8.8.8.8",), "G"),
        (("1.1.1.1,, junk, fe80::1%eth0, 8.8.8.8:80",), "G,X,X,X,X"),
        (("8.8.8.8", "104.16.0.1"), "G,C"),  # multiple header lines
        ((" ",), "X"),
    ],
)
def test_xff_chain_shape(lines, expected):
    assert xff_chain(_headers(*lines)) == expected


def test_xff_chain_never_contains_address_text():
    chain = xff_chain(_headers("8.8.8.8, 10.1.2.3, secret-junk"))
    assert set(chain) <= set("GCPX,")


@pytest.fixture
def warn_log(monkeypatch, caplog):
    from backend.app.core import client_ip as mod
    from backend.app.core.logging import setup_logging

    setup_logging()
    monkeypatch.setattr(mod, "_last_untrusted_warning", None)
    caplog.set_level(logging.DEBUG)
    return caplog


def _untrusted(caplog) -> list[dict]:
    return [
        r.msg
        for r in caplog.records
        if isinstance(r.msg, dict) and r.msg.get("event") == "client_ip_untrusted_selection"
    ]


def test_untrusted_selection_warns_once_per_window_and_still_uses_entry(hops, warn_log):
    hops(1)
    for i in range(5):
        # Cloudflare IP selected: class C
        assert client_ip(_scope_request([f"8.8.8.{i}, 104.16.0.1"])) == "104.16.0.1"
    events = _untrusted(warn_log)
    assert len(events) == 1
    assert events[0]["xff_chain"] == "G,C"
    assert events[0]["hops"] == 1
    assert all("104.16.0.1" not in str(r.msg) for r in warn_log.records)


def test_untrusted_selection_warns_again_after_window(hops, warn_log, monkeypatch):
    from backend.app.core import client_ip as mod

    hops(1)
    client_ip(_scope_request(["10.0.0.1"]))
    monkeypatch.setattr(mod, "_last_untrusted_warning", mod._last_untrusted_warning - 61)
    client_ip(_scope_request(["10.0.0.1"]))
    assert len(_untrusted(warn_log)) == 2


def test_global_selection_does_not_warn(hops, warn_log):
    hops(1)
    assert client_ip(_scope_request(["8.8.4.4"])) == "8.8.4.4"
    assert _untrusted(warn_log) == []


def test_hops_zero_never_warns(hops, warn_log):
    hops(0)
    client_ip(_scope_request(["10.0.0.1"]))
    assert _untrusted(warn_log) == []


# --- fail closed + right-side chain shape (hops > 0) -------------------------


@pytest.mark.parametrize(
    "xff",
    [["8.8.8.8, 8.8.4.4"], ["8.8.8.8, junk"], ["junk, 8.8.8.8, 8.8.4.4"], ["8.8.8.8,, 104.16.0.1"]],
)
def test_hops_two_unexpected_chain_is_invalid(hops, xff):
    # "G,G": missing proxy hop; "G,X"/"X,G,G"/blank: right side is not proxy-written
    hops(2)
    assert client_ip(_scope_request(xff)) == INVALID


def test_hops_two_expected_chain_picks_the_g(hops):
    hops(2)
    assert client_ip(_scope_request(["8.8.8.8, 104.16.0.1"])) == "8.8.8.8"


def test_hops_two_spoofed_garbage_on_left_is_ignored(hops):
    hops(2)
    assert client_ip(_scope_request(["junk, 8.8.8.8, 104.16.0.1"])) == "8.8.8.8"
    assert client_ip(_scope_request(["junk, 8.8.8.8, 10.1.1.1"])) == "8.8.8.8"


def test_hops_one_has_no_right_side_constraint(hops):
    hops(1)
    assert client_ip(_scope_request(["junk, 8.8.8.8"])) == "8.8.8.8"


def test_fail_closed_ignores_spoofable_peer(hops):
    hops(1)
    # peer rewritten by uvicorn to a client-chosen value must not become the key
    assert client_ip(_scope_request(None, peer="6.6.6.6")) == INVALID


def _unexpected(caplog) -> list[dict]:
    return [
        r.msg
        for r in caplog.records
        if isinstance(r.msg, dict) and r.msg.get("event") == "client_ip_unexpected_chain"
    ]


def test_unexpected_chain_warns_once_without_addresses(hops, warn_log):
    hops(2)
    for i in range(5):
        assert client_ip(_scope_request([f"8.8.8.{i}, 8.8.4.4"])) == INVALID
    events = _unexpected(warn_log)
    assert len(events) == 1
    assert events[0]["hops"] == 2
    assert events[0]["xff_chain"] == "G,G"
    assert "8.8" not in str(warn_log.records)


def test_too_short_chain_warns(hops, warn_log):
    hops(2)
    assert client_ip(_scope_request(None)) == INVALID
    assert _unexpected(warn_log)[0]["xff_chain"] == ""
