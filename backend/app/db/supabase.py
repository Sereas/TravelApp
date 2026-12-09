"""Supabase client for server-side operations.

Uses SUPABASE_SERVICE_ROLE_KEY exclusively. Anon key fallback was removed
(CRIT-03): the backend must never run with the anon key.

Includes lightweight instrumentation: every .execute() call is logged at DEBUG
level with table/rpc name, operation type, and duration.
"""

import time
from functools import lru_cache

import httpx
import structlog
from supabase.lib.client_options import SyncClientOptions

from backend.app.core.config import get_settings
from supabase import Client, create_client

logger: structlog.stdlib.BoundLogger = structlog.get_logger("db")


# Connection-level failures where a pooled keep-alive socket was dropped by the
# server. Timeouts are deliberately excluded: a slow DB must fail fast.
_RETRYABLE_ERRORS = (
    httpx.RemoteProtocolError,
    httpx.ReadError,
    httpx.WriteError,
    httpx.ConnectError,
)

# RPCs that cannot change data (declared STABLE in supabase/schema.sql); a test
# keeps this in sync with the schema snapshot. Every other RPC is a write.
READ_ONLY_RPCS: frozenset[str] = frozenset(
    {
        "get_invite_preview",
        "get_itinerary_routes",
        "get_itinerary_tree",
        "get_option_routes",
        "get_shared_trip_data",
        "list_user_trips",
        "verify_member_access",
        "verify_resource_chain",
    }
)


def _instrument_execute(original_execute, name: str, operation: str, *, retry_safe: bool):
    """Build an execute() with timing logs; retry_safe adds one retry on a dropped connection."""

    def instrumented_execute():
        start = time.perf_counter()
        try:
            result = original_execute()
        except _RETRYABLE_ERRORS as exc:
            if not retry_safe:
                raise
            # Exception class only: messages can contain URLs/keys.
            logger.warning(
                "db_retry", table=name, operation=operation, error_type=type(exc).__name__
            )
            start = time.perf_counter()
            result = original_execute()
        duration_ms = round((time.perf_counter() - start) * 1000, 1)
        data = result.data
        rows = len(data) if isinstance(data, list) else (1 if data else 0)
        logger.debug(
            "db_execute",
            table=name,
            operation=operation,
            duration_ms=duration_ms,
            rows=rows,
        )
        return result

    return instrumented_execute


class _InstrumentedRequestBuilder:
    """Wraps SyncRequestBuilder to inject instrumentation into query chains."""

    def __init__(self, builder, table_name: str):
        self._builder = builder
        self._table_name = table_name

    def select(self, *args, **kwargs):
        result = self._builder.select(*args, **kwargs)
        return self._wrap(result, "select")

    def insert(self, *args, **kwargs):
        result = self._builder.insert(*args, **kwargs)
        return self._wrap(result, "insert")

    def update(self, *args, **kwargs):
        result = self._builder.update(*args, **kwargs)
        return self._wrap(result, "update")

    def upsert(self, *args, **kwargs):
        result = self._builder.upsert(*args, **kwargs)
        return self._wrap(result, "upsert")

    def delete(self, *args, **kwargs):
        result = self._builder.delete(*args, **kwargs)
        return self._wrap(result, "delete")

    def _wrap(self, query_builder, operation: str):
        """Patch the execute method on the returned query builder."""
        query_builder.execute = _instrument_execute(
            query_builder.execute,
            self._table_name,
            operation,
            retry_safe=operation == "select",
        )
        return query_builder


class _InstrumentedRpcBuilder:
    """Wraps RPC builder to log execute() calls."""

    def __init__(self, builder, rpc_name: str):
        self._builder = builder
        self._rpc_name = rpc_name
        self._instrumented_execute = _instrument_execute(
            builder.execute, rpc_name, "rpc", retry_safe=rpc_name in READ_ONLY_RPCS
        )

    def execute(self):
        return self._instrumented_execute()

    def __getattr__(self, name):
        return getattr(self._builder, name)


class InstrumentedClient:
    """Wraps Supabase Client to add DEBUG-level logging on every execute()."""

    def __init__(self, client: Client):
        self._client = client

    def table(self, name: str):
        builder = self._client.table(name)
        return _InstrumentedRequestBuilder(builder, name)

    def rpc(self, fn_name: str, params: dict | None = None):
        builder = self._client.rpc(fn_name, params or {})
        return _InstrumentedRpcBuilder(builder, fn_name)

    @property
    def storage(self):
        return self._client.storage

    @property
    def auth(self):
        return self._client.auth

    def __getattr__(self, name):
        return getattr(self._client, name)


@lru_cache
def get_supabase_client():
    """Create and cache instrumented Supabase client (process lifetime).

    LOW-03: Cached for the process lifetime. Rotating SUPABASE_SERVICE_ROLE_KEY
    requires a process restart (container redeploy) for the new key to take effect.
    """
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_key:
        raise RuntimeError("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set")
    # A5: never rely on library defaults (postgrest 120s) - a stuck DB must fail fast.
    options = SyncClientOptions(
        postgrest_client_timeout=settings.db_timeout_seconds,
        storage_client_timeout=settings.db_storage_timeout_seconds,
    )
    raw_client = create_client(settings.supabase_url, settings.supabase_key, options=options)
    return InstrumentedClient(raw_client)
