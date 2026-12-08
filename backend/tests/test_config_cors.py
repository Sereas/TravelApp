"""M13: CORS origin resolution (production defaults, blank entries, wildcard + credentials)."""

from __future__ import annotations

import pytest

from backend.app.core.config import Settings

DEV_DEFAULTS = [
    "http://localhost:3000",
    "http://localhost:3001",
    "https://shtabtravel.vercel.app",
]


@pytest.fixture
def env(monkeypatch):
    for name in ("CORS_ALLOWED_ORIGINS", "FRONTEND_BASE_URL", "APP_ENV", "AUTH_MODE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("SUPABASE_URL", "")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "")

    def _set(**kv):
        for k, v in kv.items():
            monkeypatch.setenv(k, v)

    def _production(**kv):
        _set(
            APP_ENV="production",
            SUPABASE_URL="https://proj.supabase.co",
            SUPABASE_SERVICE_ROLE_KEY="service-key",
            AUTH_MODE="jwks",
            **kv,
        )

    _set.production = _production
    return _set


def test_development_defaults_unchanged(env):
    assert Settings().cors_origins == DEV_DEFAULTS


def test_explicit_list_is_parsed_and_stripped(env):
    env(CORS_ALLOWED_ORIGINS=" https://a.example , https://b.example ")
    assert Settings().cors_origins == ["https://a.example", "https://b.example"]


def test_blank_entries_are_dropped(env):
    env(CORS_ALLOWED_ORIGINS="https://a.example,, ,https://b.example,")
    assert Settings().cors_origins == ["https://a.example", "https://b.example"]


def test_empty_env_var_falls_back_to_defaults_not_empty_string_origin(env):
    env(CORS_ALLOWED_ORIGINS="")
    assert Settings().cors_origins == DEV_DEFAULTS
    env(CORS_ALLOWED_ORIGINS=" , ")
    assert "" not in Settings().cors_origins


def test_production_unset_uses_only_frontend_origin(env):
    env.production(FRONTEND_BASE_URL="https://app.example.com/some/path")
    origins = Settings().cors_origins
    assert origins == ["https://app.example.com"]
    assert not any("localhost" in o for o in origins)


def test_production_unset_with_default_frontend_url(env):
    env.production()
    assert Settings().cors_origins == ["https://shtabtravel.vercel.app"]


def test_production_blank_value_behaves_like_unset(env):
    env.production(CORS_ALLOWED_ORIGINS=" , ")
    assert Settings().cors_origins == ["https://shtabtravel.vercel.app"]


def test_production_explicit_list_is_honoured(env):
    env.production(CORS_ALLOWED_ORIGINS="https://one.example,https://two.example")
    assert Settings().cors_origins == ["https://one.example", "https://two.example"]


def test_frontend_origin_keeps_non_default_port(env):
    env.production(FRONTEND_BASE_URL="https://app.example.com:8443/x")
    assert Settings().cors_origins == ["https://app.example.com:8443"]


@pytest.mark.parametrize("raw", ["*", "https://a.example,*", " * "])
def test_wildcard_is_refused_because_credentials_are_enabled(env, raw):
    env(CORS_ALLOWED_ORIGINS=raw)
    with pytest.raises(ValueError, match=r"CORS_ALLOWED_ORIGINS.*\*.*credentials"):
        Settings()


def test_wildcard_refused_in_production_too(env):
    env.production(CORS_ALLOWED_ORIGINS="*")
    with pytest.raises(ValueError, match="credentials"):
        Settings()
