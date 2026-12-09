"""Spoof-resistant client IP for rate limiting, plus a privacy-safe X-Forwarded-For shape.

``TRUSTED_PROXY_HOPS`` = number of trusted proxies that each append one entry to
``X-Forwarded-For``. The entry N-th from the RIGHT is the address our outermost trusted
proxy saw; everything to its left is client-supplied and ignored.
"""

from __future__ import annotations

import ipaddress
import time

import structlog
from starlette.datastructures import Headers
from starlette.requests import Request

from backend.app.core.config import get_settings

logger: structlog.stdlib.BoundLogger = structlog.get_logger("client_ip")

# Cloudflare's published edge ranges, fetched 2026-12-09 from
# https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6.
# Used only to classify X-Forwarded-For entries (class C) for calibration and warnings.
_CLOUDFLARE_NETWORKS = tuple(
    ipaddress.ip_network(n)
    for n in (
        "173.245.48.0/20",
        "103.21.244.0/22",
        "103.22.200.0/22",
        "103.31.4.0/22",
        "141.101.64.0/18",
        "108.162.192.0/18",
        "190.93.240.0/20",
        "188.114.96.0/20",
        "197.234.240.0/22",
        "198.41.128.0/17",
        "162.158.0.0/15",
        "104.16.0.0/13",
        "104.24.0.0/14",
        "172.64.0.0/13",
        "131.0.72.0/22",
        "2400:cb00::/32",
        "2606:4700::/32",
        "2803:f800::/32",
        "2405:b500::/32",
        "2405:8100::/32",
        "2a06:98c0::/29",
        "2c0f:f248::/32",
    )
)

INVALID_KEY = "xff-invalid"
_WARN_INTERVAL_SECONDS = 60.0
_last_untrusted_warning: float | None = None


def xff_entries(headers: Headers) -> list[str]:
    """All ``X-Forwarded-For`` entries, left to right, blanks kept as positions.

    The single parser shared by ``client_ip`` and request logging, so indices and counts
    cannot disagree. No header at all gives ``[]``.
    """
    lines = headers.getlist("x-forwarded-for")
    if not lines:
        return []
    return [e.strip() for e in ",".join(lines).split(",")]


def _parse(entry: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    """Parse a bare IP (no port/brackets/scope id); IPv4-mapped IPv6 folds to IPv4."""
    if "%" in entry:
        return None
    try:
        ip = ipaddress.ip_address(entry)
    except ValueError:
        return None
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return ip.ipv4_mapped
    return ip


def _key(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> str:
    """Bucket key: IPv4 as-is, IPv6 collapsed to its /64 (a client owns the whole /64)."""
    if isinstance(ip, ipaddress.IPv6Address):
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return str(ip)


def _classify(entry: str) -> str:
    """G global unicast, C Cloudflare, P private/reserved/not global, X unparseable."""
    ip = _parse(entry)
    if ip is None:
        return "X"
    if any(ip in net for net in _CLOUDFLARE_NETWORKS if net.version == ip.version):
        return "C"
    if ip.is_global and not (ip.is_multicast or ip.is_reserved or ip.is_unspecified):
        return "G"
    return "P"


def xff_chain(headers: Headers) -> str:
    """Shape of the header, one class letter per entry (e.g. ``"G,C"``). Never any values."""
    return ",".join(_classify(e) for e in xff_entries(headers))


def _warn_throttled(event: str, headers: Headers, hops: int) -> None:
    """Warn (at most once per minute, in-process, across events); chain shape only."""
    global _last_untrusted_warning
    now = time.monotonic()
    if (
        _last_untrusted_warning is not None
        and now - _last_untrusted_warning < _WARN_INTERVAL_SECONDS
    ):
        return
    _last_untrusted_warning = now
    logger.warning(event, hops=hops, xff_chain=xff_chain(headers))


def client_ip(request: Request) -> str:
    """Rate-limit key for the caller (unauthenticated traffic).

    With 0 hops (default) the socket peer is used (normalised).

    With hops > 0 the key comes only from ``X-Forwarded-For``: the entry ``hops``-th from
    the right. The peer is never a fallback, because under uvicorn
    ``--forwarded-allow-ips=*`` it is the client-controlled left-most entry. Instead the
    chain fails closed to the shared key ``INVALID_KEY`` (and logs a throttled
    ``client_ip_unexpected_chain`` warning) when it is too short, the selected entry is
    blank/invalid, or an entry to its right (written by our own proxies) is a global
    address or unparseable, i.e. not class C/P. A selected entry that is itself C/P is
    still used (``client_ip_untrusted_selection`` warning). IPv6 is keyed on its /64 and
    IPv4-mapped IPv6 folds to IPv4. Never raises.
    """
    hops = get_settings().trusted_proxy_hops
    if hops <= 0:
        return _peer_key(request)
    headers = request.headers
    entries = xff_entries(headers)
    ip = _parse(entries[-hops]) if len(entries) >= hops else None
    right_ok = all(_classify(e) in ("C", "P") for e in entries[len(entries) - hops + 1 :])
    if ip is None or not right_ok:
        _warn_throttled("client_ip_unexpected_chain", headers, hops)
        return INVALID_KEY
    if _classify(entries[-hops]) != "G":
        _warn_throttled("client_ip_untrusted_selection", headers, hops)
    return _key(ip)


def _peer_key(request: Request) -> str:
    if request.client is None:
        return "unknown"
    host = request.client.host
    ip = _parse(host)
    return _key(ip) if ip is not None else host
