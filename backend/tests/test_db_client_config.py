"""A5: explicit timeouts on the Supabase client and threadpool sizing."""

from unittest.mock import patch

import anyio.to_thread
from fastapi.testclient import TestClient

from backend.app.core.config import get_settings
from backend.app.db import supabase as db


def test_client_is_created_with_explicit_timeouts(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "svc")
    monkeypatch.setenv("DB_TIMEOUT_SECONDS", "7")
    monkeypatch.setenv("DB_STORAGE_TIMEOUT_SECONDS", "25")
    get_settings.cache_clear()
    db.get_supabase_client.cache_clear()
    try:
        with patch.object(db, "create_client") as create:
            db.get_supabase_client()
        options = create.call_args.kwargs["options"]
        assert options.postgrest_client_timeout == 7
        assert options.storage_client_timeout == 25
    finally:
        db.get_supabase_client.cache_clear()


def test_timeout_defaults(monkeypatch):
    monkeypatch.delenv("DB_TIMEOUT_SECONDS", raising=False)
    monkeypatch.delenv("DB_STORAGE_TIMEOUT_SECONDS", raising=False)
    monkeypatch.delenv("THREADPOOL_SIZE", raising=False)
    get_settings.cache_clear()
    s = get_settings()
    assert (s.db_timeout_seconds, s.db_storage_timeout_seconds, s.threadpool_size) == (10, 30, 40)


def test_lifespan_raises_threadpool_limit(monkeypatch):
    from backend.app.main import app

    monkeypatch.setenv("THREADPOOL_SIZE", "55")
    get_settings.cache_clear()

    async def _tokens() -> float:
        return anyio.to_thread.current_default_thread_limiter().total_tokens

    with TestClient(app) as client:
        assert client.portal.call(_tokens) == 55
