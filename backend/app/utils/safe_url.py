"""Sanitising helpers for third-party URLs that are rendered as links to end users."""

from __future__ import annotations

from urllib.parse import urlsplit

_MAX_ATTRIBUTION_URI_LENGTH = 2048


def safe_attribution_uri(value: object) -> str | None:
    """Return ``value`` only if it is an absolute http(s) URL with a host, else None.

    Google supplies the photo author's profile URL (``authorAttributions.uri``); the frontend
    renders it as a link on public pages, so a ``javascript:`` / ``data:`` value, an
    embedded-credentials URL or anything with control characters/whitespace is dropped.
    """
    if not isinstance(value, str):
        return None
    url = value.strip()
    if not url or len(url) > _MAX_ATTRIBUTION_URI_LENGTH:
        return None
    if any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in url):
        return None
    try:
        parts = urlsplit(url)
    except ValueError:
        return None
    if parts.scheme.lower() not in ("http", "https"):
        return None
    if not parts.hostname or "@" in parts.netloc:
        return None
    return url
