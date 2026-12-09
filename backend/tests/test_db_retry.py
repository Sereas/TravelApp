"""One-time retry of read-only Supabase calls after a dropped pooled connection."""

import re
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
import structlog
from postgrest.exceptions import APIError

from backend.app.db import supabase as db
from backend.app.db.supabase import (
    READ_ONLY_RPCS,
    InstrumentedClient,
)

SCHEMA_SQL = Path(__file__).resolve().parents[2] / "supabase" / "schema.sql"


class FakeQuery:
    """Stand-in for a postgrest builder: execute() raises each queued error, then returns."""

    def __init__(self, outcomes):
        self._outcomes = list(outcomes)
        self.calls = 0

    def execute(self):
        self.calls += 1
        outcome = self._outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome


class FakeTable:
    def __init__(self, query):
        self.query = query

    def select(self, *a, **k):
        return self.query

    insert = update = upsert = delete = select


class FakeClient:
    def __init__(self, query):
        self.query = query

    def table(self, name):
        return FakeTable(self.query)

    def rpc(self, name, params=None):
        return self.query


OK = SimpleNamespace(data=[{"id": 1}])


def _table_exec(operation, query):
    builder = getattr(InstrumentedClient(FakeClient(query)).table("trips"), operation)()
    return builder.execute()


def _rpc_exec(name, query):
    return InstrumentedClient(FakeClient(query)).rpc(name, {}).execute()


def _remote_error():
    return httpx.RemoteProtocolError("Server disconnected https://x.supabase.co key=SECRET")


def test_select_retried_once_and_logged_without_message():
    q = FakeQuery([_remote_error(), OK])
    with structlog.testing.capture_logs() as logs:
        assert _table_exec("select", q) is OK
    assert q.calls == 2
    retries = [entry for entry in logs if entry["event"] == "db_retry"]
    assert len(retries) == 1
    assert retries[0]["log_level"] == "warning"
    assert retries[0]["table"] == "trips"
    assert retries[0]["operation"] == "select"
    assert retries[0]["error_type"] == "RemoteProtocolError"
    assert "SECRET" not in str(retries[0])
    assert any(entry["event"] == "db_execute" for entry in logs)


@pytest.mark.parametrize("exc_cls", [httpx.ReadError, httpx.WriteError, httpx.ConnectError])
def test_other_connection_errors_retried_for_select(exc_cls):
    q = FakeQuery([exc_cls("boom"), OK])
    assert _table_exec("select", q) is OK
    assert q.calls == 2


@pytest.mark.parametrize("exc_cls", [httpx.ReadTimeout, httpx.ConnectTimeout, httpx.PoolTimeout])
def test_timeouts_not_retried(exc_cls):
    q = FakeQuery([exc_cls("slow"), OK])
    with pytest.raises(exc_cls):
        _table_exec("select", q)
    assert q.calls == 1


@pytest.mark.parametrize(
    "exc",
    [APIError({"message": "bad", "code": "42", "hint": None, "details": None}), ValueError("x")],
)
def test_other_exceptions_not_retried(exc):
    q = FakeQuery([exc, OK])
    with pytest.raises(type(exc)):
        _table_exec("select", q)
    assert q.calls == 1


@pytest.mark.parametrize("operation", ["insert", "update", "upsert", "delete"])
def test_writes_never_retried(operation):
    q = FakeQuery([_remote_error(), OK])
    with pytest.raises(httpx.RemoteProtocolError):
        _table_exec(operation, q)
    assert q.calls == 1


def test_allowlisted_rpc_retried():
    q = FakeQuery([_remote_error(), OK])
    with structlog.testing.capture_logs() as logs:
        assert _rpc_exec("get_itinerary_tree", q) is OK
    assert q.calls == 2
    retry = next(e for e in logs if e["event"] == "db_retry")
    assert retry["table"] == "get_itinerary_tree"
    assert retry["operation"] == "rpc"


def test_write_rpc_not_retried():
    q = FakeQuery([_remote_error(), OK])
    with pytest.raises(httpx.RemoteProtocolError):
        _rpc_exec("create_trip_with_owner", q)
    assert q.calls == 1


def test_second_failure_propagates_second_exception_without_third_attempt():
    first, second = httpx.ReadError("first"), httpx.ConnectError("second")
    q = FakeQuery([first, second, OK])
    with pytest.raises(httpx.ConnectError) as info:
        _table_exec("select", q)
    assert info.value is second
    assert q.calls == 2


def test_no_retry_log_on_success():
    q = FakeQuery([OK])
    with structlog.testing.capture_logs() as logs:
        _table_exec("select", q)
    assert q.calls == 1
    assert not any(e["event"] == "db_retry" for e in logs)


def _stable_functions_from_schema() -> set[str]:
    """Public functions whose header (CREATE FUNCTION .. up to AS $$) says STABLE/IMMUTABLE."""
    text = SCHEMA_SQL.read_text()
    found = set()
    pattern = re.compile(
        r"^CREATE (?:OR REPLACE )?FUNCTION public\.(\w+)\(.*?^\s+AS\s", re.M | re.S
    )
    for match in pattern.finditer(text):
        if re.search(r"\b(STABLE|IMMUTABLE)\b", match.group(0)):
            found.add(match.group(1))
    return found


def test_read_only_rpcs_match_stable_functions_in_schema():
    assert _stable_functions_from_schema() == set(READ_ONLY_RPCS)


def test_schema_parser_sees_functions():
    assert "get_itinerary_tree" in _stable_functions_from_schema()
    assert len(re.findall(r"^CREATE FUNCTION public\.", SCHEMA_SQL.read_text(), re.M)) > 20
    assert db.READ_ONLY_RPCS == READ_ONLY_RPCS


def _real_postgrest_client(handler):
    from postgrest import SyncPostgrestClient

    base = "http://db.test/rest/v1"
    http = httpx.Client(transport=httpx.MockTransport(handler), base_url=base)
    return SyncPostgrestClient(base, http_client=http)


def _drop_first_request():
    calls = {"n": 0}

    def handler(request):
        calls["n"] += 1
        if calls["n"] == 1:
            raise httpx.RemoteProtocolError("Server disconnected", request=request)
        return httpx.Response(200, json=[{"id": 1}])

    return calls, handler


def test_retry_survives_real_postgrest_filter_chain():
    """Filters return the same builder, so the patched execute is still the one called."""
    calls, handler = _drop_first_request()
    client = InstrumentedClient(SimpleNamespace(table=_real_postgrest_client(handler).from_))
    result = (
        client.table("trips")
        .select("trip_id")
        .eq("trip_id", "t1")
        .order("trip_id")
        .limit(5)
        .execute()
    )
    assert result.data == [{"id": 1}]
    assert calls["n"] == 2


def test_retry_survives_real_postgrest_rpc():
    calls, handler = _drop_first_request()
    real = _real_postgrest_client(handler)
    client = InstrumentedClient(SimpleNamespace(rpc=lambda name, params: real.rpc(name, params)))
    result = client.rpc("get_itinerary_tree", {"p_trip_id": "x"}).execute()
    assert result.data == [{"id": 1}]
    assert calls["n"] == 2
