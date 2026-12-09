"""Infrastructure endpoints: liveness and readiness probes. No auth."""

import asyncio
import os
import time

import structlog
from fastapi import APIRouter
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from backend.app.core.rate_limit import limiter
from backend.app.db.supabase import get_supabase_client

logger: structlog.stdlib.BoundLogger = structlog.get_logger("infra")

router = APIRouter(tags=["infra"], include_in_schema=False)

_READY_TIMEOUT_SECONDS = 2.0
_READY_CACHE_SECONDS = 5.0

# (expires_at_monotonic, http_status, body); shared by all probes for a few seconds
# so that a probe storm cannot turn into a DB storm.
_ready_cache: tuple[float, int, dict[str, str]] | None = None


def _reset_ready_cache() -> None:
    global _ready_cache
    _ready_cache = None


def _db_ping() -> None:
    """One trivial query: explicit column, limit 1."""
    get_supabase_client().table("trip_members").select("id").limit(1).execute()


# Render sets RENDER_GIT_COMMIT on every deploy; the post-deploy check waits for it.
# The repository is public, so the commit id discloses nothing new.
_RELEASE = os.getenv("RENDER_GIT_COMMIT", "")[:40]


@router.get("/health")
@limiter.exempt
def health() -> dict[str, str]:
    """Static liveness probe: the process is up. Does not touch dependencies."""
    body = {"status": "ok"}
    if _RELEASE:
        body["release"] = _RELEASE
    return body


@router.get("/ready")
@limiter.exempt
async def ready() -> JSONResponse:
    """Readiness probe: 200 only when the database answers within the timeout."""
    global _ready_cache
    now = time.monotonic()
    if _ready_cache is not None and now < _ready_cache[0]:
        return JSONResponse(status_code=_ready_cache[1], content=_ready_cache[2])

    try:
        await asyncio.wait_for(run_in_threadpool(_db_ping), timeout=_READY_TIMEOUT_SECONDS)
        status_code, body = 200, {"status": "ready"}
    except TimeoutError:
        logger.warning("readiness_failed", db="timeout", error_category="infra")
        status_code, body = 503, {"status": "unavailable", "db": "timeout"}
    except Exception as exc:
        # Only the exception type is logged; messages can contain connection details.
        logger.warning(
            "readiness_failed", db="error", error_type=type(exc).__name__, error_category="infra"
        )
        status_code, body = 503, {"status": "unavailable", "db": "error"}

    _ready_cache = (time.monotonic() + _READY_CACHE_SECONDS, status_code, body)
    return JSONResponse(status_code=status_code, content=body)
