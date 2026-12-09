"""core/analytics.py: no-op safety, exception scrubber, config validation."""

import httpx
import pytest

from backend.app.core import analytics
from backend.app.core.config import Settings, get_settings


class TestDisabled:
    def test_disabled_by_default_in_tests(self):
        assert (analytics._client is not None) is False

    def test_all_calls_are_noops_when_disabled(self):
        analytics.capture_event("x", "u", {"a": 1})
        analytics.capture_exception(RuntimeError("boom"), "u", {})
        analytics.shutdown_analytics()

    def test_init_without_key_stays_disabled(self, monkeypatch):
        monkeypatch.setenv("POSTHOG_DISABLED", "0")
        monkeypatch.delenv("POSTHOG_API_KEY", raising=False)
        analytics.init_analytics(Settings())
        assert (analytics._client is not None) is False

    def test_init_with_kill_switch_stays_disabled(self, monkeypatch):
        monkeypatch.setenv("POSTHOG_API_KEY", "phc_test")
        monkeypatch.setenv("POSTHOG_DISABLED", "1")
        analytics.init_analytics(Settings())
        assert (analytics._client is not None) is False


class TestInit:
    def test_builds_client_with_safe_options(self, monkeypatch):
        captured = {}

        class _Stub:
            def __init__(self, key, **kwargs):
                captured["key"] = key
                captured.update(kwargs)

            def shutdown(self):
                captured["shutdown"] = True

            def flush(self, *a, **k):
                pass

        monkeypatch.setattr(analytics, "Posthog", _Stub)
        monkeypatch.setattr(analytics, "_client", None)
        monkeypatch.setenv("POSTHOG_API_KEY", "phc_test")
        monkeypatch.setenv("POSTHOG_DISABLED", "0")
        analytics.init_analytics(Settings())
        try:
            assert (analytics._client is not None) is True
            assert captured["key"] == "phc_test"
            assert captured["host"] == "https://eu.i.posthog.com"
            assert captured["sync_mode"] is False
            assert captured["enable_exception_autocapture"] is False
            assert captured["timeout"] == 3
            assert captured["max_retries"] == 1
            assert captured["max_queue_size"] == 10_000
            assert captured["before_send"] is analytics.scrub_event
        finally:
            analytics.shutdown_analytics()
        assert captured["shutdown"] is True
        assert (analytics._client is not None) is False

    def test_client_construction_failure_disables_instead_of_raising(self, monkeypatch):
        def _boom(*a, **k):
            raise RuntimeError("bad")

        monkeypatch.setattr(analytics, "Posthog", _boom)
        monkeypatch.setattr(analytics, "_client", None)
        monkeypatch.setenv("POSTHOG_API_KEY", "phc_test")
        monkeypatch.setenv("POSTHOG_DISABLED", "0")
        analytics.init_analytics(Settings())
        assert (analytics._client is not None) is False


class TestShutdownBounded:
    def test_hanging_client_does_not_block_shutdown(self, monkeypatch):
        import threading
        import time

        release = threading.Event()

        class _Hang:
            def flush(self, *a, **k):
                release.wait(30)

            def shutdown(self):
                release.wait(30)

        monkeypatch.setattr(analytics, "_client", _Hang())
        monkeypatch.setattr(analytics, "_SHUTDOWN_TIMEOUT_S", 0.3)
        start = time.perf_counter()
        analytics.shutdown_analytics()
        elapsed = time.perf_counter() - start
        release.set()
        assert elapsed < 2.0
        assert (analytics._client is not None) is False

    def test_normal_shutdown_calls_flush_and_shutdown(self, monkeypatch, fake_posthog):
        analytics.shutdown_analytics()
        assert fake_posthog.shutdown_called is True


class TestRateCeiling:
    def test_drops_events_beyond_ceiling(self, fake_posthog, monkeypatch):
        now = [1000.0]
        monkeypatch.setattr(analytics, "_bucket", analytics._TokenBucket(50, 50, lambda: now[0]))
        for _ in range(80):
            analytics.capture_event("e", "u", {})
        assert len(fake_posthog.events) == 50
        now[0] += 1.0  # refill
        analytics.capture_event("e", "u", {})
        assert len(fake_posthog.events) == 51

    def test_exceptions_share_the_ceiling(self, fake_posthog, monkeypatch):
        monkeypatch.setattr(
            analytics, "_priority_bucket", analytics._TokenBucket(1, 1, lambda: 0.0)
        )
        analytics.capture_exception(RuntimeError("a"), "u", {})
        analytics.capture_exception(RuntimeError("b"), "u", {})
        assert len(fake_posthog.exceptions) == 1


class TestServerErrorReserve:
    def test_noise_flood_cannot_starve_exceptions_or_5xx(self, fake_posthog, monkeypatch):
        monkeypatch.setattr(analytics, "_bucket", analytics._TokenBucket(1, 1, lambda: 0.0))
        monkeypatch.setattr(
            analytics, "_priority_bucket", analytics._TokenBucket(10, 10, lambda: 0.0)
        )
        for _ in range(100):
            analytics.capture_event("flood", "u", {})
        analytics.capture_exception(RuntimeError("a"), "u", {})
        analytics.capture_event("api_request", "u", {"status": 503}, priority=True)
        assert len(fake_posthog.exceptions) == 1
        assert [e["event"] for e in fake_posthog.events].count("api_request") == 1

    def test_priority_has_its_own_limit(self, fake_posthog, monkeypatch):
        monkeypatch.setattr(
            analytics, "_priority_bucket", analytics._TokenBucket(10, 10, lambda: 0.0)
        )
        monkeypatch.setattr(analytics, "_bucket", analytics._TokenBucket(0, 0, lambda: 0.0))
        for _ in range(50):
            analytics.capture_event("e", "u", {}, priority=True)
        assert len(fake_posthog.events) == 10


class TestFlushSignature:
    def test_flush_accepts_timeout_seconds_in_installed_sdk(self):
        import inspect

        from posthog import Posthog

        assert "timeout_seconds" in inspect.signature(Posthog.flush).parameters

    def test_shutdown_passes_timeout_seconds(self, monkeypatch):
        calls = {}

        class _C:
            def flush(self, timeout_seconds=None):
                calls["t"] = timeout_seconds

            def shutdown(self):
                pass

        monkeypatch.setattr(analytics, "_client", _C())
        analytics.shutdown_analytics()
        assert calls["t"] == 5


class TestCaptureSafety:
    def test_capture_event_forwards_distinct_id_and_properties(self, fake_posthog):
        analytics.capture_event("thing", "user-1", {"a": 1})
        assert fake_posthog.events == [
            {"event": "thing", "distinct_id": "user-1", "properties": {"a": 1}}
        ]

    def test_capture_event_never_raises(self, fake_posthog):
        fake_posthog.raise_on_capture = True
        analytics.capture_event("thing", "user-1", {})

    def test_capture_exception_never_raises(self, fake_posthog):
        fake_posthog.raise_on_capture = True
        analytics.capture_exception(RuntimeError("x"), "u", {})

    def test_capture_exception_forwards(self, fake_posthog):
        exc = RuntimeError("x")
        analytics.capture_exception(exc, "u", {"route": "/r"})
        assert fake_posthog.exceptions[0]["exception"] is exc
        assert fake_posthog.exceptions[0]["distinct_id"] == "u"
        assert fake_posthog.exceptions[0]["properties"]["route"] == "/r"


class TestScrubText:
    @pytest.mark.parametrize(
        "raw,gone",
        [
            ("GET https://x.supabase.co/rest/v1/t?select=a&email=eq.bob@x.io failed", "select=a"),
            ("bad user alice@example.com here", "alice@example.com"),
            ("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig_nature-1 used", "eyJhbGci"),
            ("key a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6 leaked", "a1b2c3d4e5f6a1b2c3d4e5f6a1b2"),
            ("url https://h/p?x=1#frag", "x=1"),
        ],
    )
    def test_sensitive_parts_removed(self, raw, gone):
        assert gone not in analytics.scrub_text(raw)

    def test_keeps_url_without_query_and_plain_text(self):
        out = analytics.scrub_text("GET https://x.supabase.co/rest/v1/trips?id=eq.1 -> 500")
        assert "https://x.supabase.co/rest/v1/trips" in out
        assert "-> 500" in out

    @pytest.mark.parametrize("seg", ["shared", "invite", "invitations"])
    def test_capability_path_segments_redacted(self, seg):
        out = analytics.scrub_text(f"GET /api/v1/{seg}/abc123short/more")
        assert "abc123short" not in out
        assert f"/{seg}/:token" in out

    def test_long_strings_are_capped_before_scrubbing(self):
        out = analytics.scrub_text("x " * 5000)
        assert len(out) <= 2048

    def test_non_string_is_returned_unchanged(self):
        assert analytics.scrub_text(None) is None


class TestScrubEvent:
    def _exc_event(self, value):
        return {
            "event": "$exception",
            "distinct_id": "u",
            "properties": {
                "$exception_list": [
                    {"type": "ValueError", "value": value, "stacktrace": {"frames": [{"f": 1}]}}
                ]
            },
        }

    def test_exception_value_scrubbed_type_and_frames_kept(self):
        ev = analytics.scrub_event(self._exc_event("bad bob@x.io https://h/p?s=1"))
        item = ev["properties"]["$exception_list"][0]
        assert "bob@x.io" not in item["value"]
        assert "s=1" not in item["value"]
        assert item["type"] == "ValueError"
        assert item["stacktrace"] == {"frames": [{"f": 1}]}

    @pytest.mark.parametrize(
        "module,typ",
        [
            ("postgrest.exceptions", "APIError"),
            ("supabase_auth.errors", "AuthApiError"),
            ("httpx", "ConnectError"),
            ("httpcore", "ReadTimeout"),
            ("storage3.exceptions", "StorageApiError"),
        ],
    )
    def test_library_exception_value_dropped_entirely(self, module, typ):
        ev = self._exc_event("Key (name)=(Paris 2027) already exists")
        item = ev["properties"]["$exception_list"][0]
        item.update(module=module, type=typ)
        out = analytics.scrub_event(ev)["properties"]["$exception_list"][0]
        assert out["value"] == typ
        assert "Paris" not in repr(out)
        assert out["stacktrace"] == {"frames": [{"f": 1}]}

    def test_top_level_message_fields_dropped_for_library_exceptions(self):
        ev = self._exc_event("Key (name)=(Paris 2027) already exists")
        ev["properties"]["$exception_list"][0].update(
            module="postgrest.exceptions", type="APIError"
        )
        ev["properties"]["$exception_message"] = "Key (name)=(Paris 2027) already exists"
        ev["properties"]["$exception_values"] = ["Key (name)=(Paris 2027) already exists"]
        out = analytics.scrub_event(ev)["properties"]
        assert out["$exception_message"] == "APIError"
        assert out["$exception_values"] == ["APIError"]
        assert "Paris" not in repr(out)

    def test_top_level_message_fields_scrubbed_and_truncated_for_others(self):
        ev = self._exc_event("x")
        ev["properties"]["$exception_message"] = "mail bob@x.io " + "w" * 500
        ev["properties"]["$exception_values"] = ["bob@x.io " + "w " * 300]
        out = analytics.scrub_event(ev)["properties"]
        assert "bob@x.io" not in repr(out)
        assert len(out["$exception_message"]) <= 200
        assert all(len(v) <= 200 for v in out["$exception_values"])

    def test_other_exception_value_truncated_to_200(self):
        ev = self._exc_event("word " * 200)
        out = analytics.scrub_event(ev)["properties"]["$exception_list"][0]["value"]
        assert len(out) <= 200

    def test_non_exception_events_untouched(self):
        ev = {"event": "api_request", "properties": {"route": "/r"}}
        assert analytics.scrub_event(ev) == {"event": "api_request", "properties": {"route": "/r"}}

    def test_exception_event_without_list_is_fine(self):
        assert analytics.scrub_event({"event": "$exception", "properties": {}})

    def test_real_sdk_event_shape_is_scrubbed(self):
        """Run the real SDK's capture_exception and feed its message through scrub_event."""
        from posthog import Posthog

        seen = []

        def hook(msg):
            seen.append(analytics.scrub_event(msg))
            return None  # drop: nothing is sent

        client = Posthog("phc_x", send=False, sync_mode=True, before_send=hook)
        try:
            raise ValueError("fail for carol@example.com at https://a/b?token=zzz")
        except ValueError as exc:
            client.capture_exception(exc, distinct_id="u")
        assert seen, "before_send hook was not invoked"
        dump = repr(seen[0]["properties"]["$exception_list"][0]["value"])
        assert "carol@example.com" not in dump
        assert "token=zzz" not in dump
        assert seen[0]["properties"]["$exception_list"][0]["type"] == "ValueError"


class TestConfig:
    def test_defaults(self, monkeypatch):
        for k in (
            "POSTHOG_API_KEY",
            "POSTHOG_HOST",
            "POSTHOG_API_REQUEST_SAMPLE_RATE",
            "POSTHOG_AUTOCOMPLETE_SAMPLE_RATE",
            "POSTHOG_CLIENT_ERROR_SAMPLE_RATE",
        ):
            monkeypatch.delenv(k, raising=False)
        s = Settings()
        assert s.posthog_api_key == ""
        assert s.posthog_host == "https://eu.i.posthog.com"
        assert s.posthog_disabled is True  # conftest sets POSTHOG_DISABLED=1
        assert s.posthog_api_request_sample_rate == 1.0
        assert s.posthog_autocomplete_sample_rate == 0.1
        assert s.posthog_client_error_sample_rate == 0.1

    def test_values_parsed(self, monkeypatch):
        monkeypatch.setenv("POSTHOG_API_KEY", "phc_k")
        monkeypatch.setenv("POSTHOG_HOST", "https://h.example")
        monkeypatch.setenv("POSTHOG_DISABLED", "0")
        monkeypatch.setenv("POSTHOG_API_REQUEST_SAMPLE_RATE", "0.25")
        monkeypatch.setenv("POSTHOG_AUTOCOMPLETE_SAMPLE_RATE", "0")
        s = Settings()
        assert (s.posthog_api_key, s.posthog_host, s.posthog_disabled) == (
            "phc_k",
            "https://h.example",
            False,
        )
        assert s.posthog_api_request_sample_rate == 0.25
        assert s.posthog_autocomplete_sample_rate == 0.0

    @pytest.mark.parametrize("bad", ["abc", "-0.1", "1.5", "nan", "inf"])
    @pytest.mark.parametrize(
        "var",
        [
            "POSTHOG_API_REQUEST_SAMPLE_RATE",
            "POSTHOG_AUTOCOMPLETE_SAMPLE_RATE",
            "POSTHOG_CLIENT_ERROR_SAMPLE_RATE",
        ],
    )
    def test_invalid_rate_refuses_to_start(self, monkeypatch, var, bad):
        monkeypatch.setenv(var, bad)
        with pytest.raises(ValueError, match=var):
            Settings()

    def test_blank_rate_uses_default(self, monkeypatch):
        monkeypatch.setenv("POSTHOG_API_REQUEST_SAMPLE_RATE", "  ")
        assert Settings().posthog_api_request_sample_rate == 1.0

    def test_get_settings_exposes_fields(self):
        get_settings.cache_clear()
        assert hasattr(get_settings(), "posthog_autocomplete_sample_rate")


def test_transport_error_is_importable_for_hooks():
    assert issubclass(httpx.ConnectError, httpx.TransportError)
