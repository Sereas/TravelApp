"""Helpers for classifying PostgREST / Postgres errors raised by RPCs and writes.

Handlers use these to turn *known* database guard violations into generic 4xx responses.
The raw error text (table names, key values, constraint names) is never copied into the
response; anything not recognised here keeps propagating to the generic 500 handler.
"""

from __future__ import annotations

from fastapi import HTTPException, status

# SQLSTATE check_violation: raised by the cross-trip trigger (CROSS_TRIP_REFERENCE) and by
# CHECK constraints. In every case the request referenced data the caller may not combine.
_CHECK_VIOLATION_SQLSTATE = "23514"
_OPTION_NOT_IN_DAY = "OPTION_NOT_IN_DAY"
_CROSS_TRIP_REFERENCE = "CROSS_TRIP_REFERENCE"


def rpc_error_text(exc: BaseException) -> str:
    """Flatten a Supabase/PostgREST error into one searchable string (never returned to clients)."""
    parts = [
        str(getattr(exc, "message", "") or ""),
        str(getattr(exc, "details", "") or ""),
        str(exc),
    ]
    return " ".join(p for p in parts if p)


def db_error_code(exc: BaseException) -> str | None:
    """SQLSTATE / PostgREST code of an ``APIError``; None for other exceptions."""
    code = getattr(exc, "code", None)
    return str(code) if code else None


def guard_violation_http_error(
    exc: BaseException,
    *,
    status_code: int = status.HTTP_400_BAD_REQUEST,
    detail: str = "Referenced resource does not belong to this trip",
) -> HTTPException | None:
    """Map a DB guard violation to a generic HTTPException, or None if ``exc`` is not one.

    - ``OPTION_NOT_IN_DAY``: the option is not part of the given day -> 404.
    - ``CROSS_TRIP_REFERENCE`` / SQLSTATE 23514: cross-trip or invalid reference ->
      ``status_code`` (400 by default; routes use their existing 422).
    """
    text = rpc_error_text(exc)
    if _OPTION_NOT_IN_DAY in text:
        return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Option not found")
    if _CROSS_TRIP_REFERENCE in text or db_error_code(exc) == _CHECK_VIOLATION_SQLSTATE:
        return HTTPException(status_code=status_code, detail=detail)
    return None


def error_log_fields(exc: BaseException) -> dict[str, str]:
    """Log-safe description of an exception: its class name and SQLSTATE/HTTP code only.

    Use instead of ``error=str(exc)`` / ``logger.exception`` wherever the message may quote
    row data (emails), user input or upstream URLs.
    """
    fields = {"error_type": type(exc).__name__}
    code = db_error_code(exc)
    if code:
        fields["error_code"] = code
    return fields
