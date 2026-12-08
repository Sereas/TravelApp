"""Python reference model of the day RPCs, layered over the frozen in-memory mock.

``generate_trip_days`` and ``create_day_with_main_option`` are single PL/pgSQL
functions (migration 20261208130000), so the endpoint tests that exercise their
*semantics* (idempotent fill, dateless-day cleanup, sort order, 404/400 mapping)
need something that answers those RPC names. This shim does, using the same
stores as ``mock_supabase_trips_and_days``. It documents the behaviour the SQL
must have; it does not prove the SQL.
"""

from datetime import date, timedelta
from uuid import uuid4


class FakeRpcError(Exception):
    def __init__(self, message: str):
        self.message = message
        self.details = None
        super().__init__(message)


class _Call:
    def __init__(self, fn):
        self._fn = fn

    def execute(self):
        return type("R", (), {"data": self._fn()})()


class DayRpcShim:
    def __init__(self, inner):
        self._inner = inner

    def __getattr__(self, item):
        return getattr(self._inner, item)

    def table(self, name):
        return self._inner.table(name)

    def rpc(self, name, params=None):
        params = params or {}
        if name == "generate_trip_days":
            return _Call(lambda: self._generate(params))
        if name == "create_day_with_main_option":
            return _Call(lambda: self._create_day(params))
        return self._inner.rpc(name, params)

    # -- helpers ---------------------------------------------------------
    def _require_member(self, params) -> None:
        role = self._inner.rpc(
            "verify_member_access",
            {
                "p_trip_id": params["p_trip_id"],
                "p_user_id": params["p_user_id"],
                "p_min_role": "editor",
            },
        ).execute()
        if not role.data:
            raise FakeRpcError("ACCESS_DENIED")

    def _day_dicts(self, trip_id: str) -> list[dict]:
        days = [d for d in self._inner._days_store if str(d["trip_id"]) == trip_id]
        days.sort(key=lambda d: d["sort_order"])
        return [
            {
                "day_id": d["day_id"],
                "trip_id": d["trip_id"],
                "date": d.get("date"),
                "sort_order": d["sort_order"],
                "created_at": d.get("created_at"),
                "active_option_id": d.get("active_option_id"),
            }
            for d in days
        ]

    def _add_day(self, trip_id: str, iso: str | None, sort_order: int) -> dict:
        day = {
            "day_id": str(uuid4()),
            "trip_id": trip_id,
            "date": iso,
            "sort_order": sort_order,
            "created_at": "2026-01-01T12:00:00+00:00",
            "active_option_id": None,
        }
        self._inner._days_store.append(day)
        self._inner._options_store.append(
            {
                "option_id": str(uuid4()),
                "day_id": day["day_id"],
                "option_index": 1,
                "starting_city": None,
                "ending_city": None,
                "created_by": None,
                "created_at": "2026-01-01T12:00:00+00:00",
            }
        )
        return day

    def _create_day(self, params) -> dict:
        self._require_member(params)
        trip_id = params["p_trip_id"]
        orders = [d["sort_order"] for d in self._inner._days_store if str(d["trip_id"]) == trip_id]
        day = self._add_day(trip_id, params.get("p_date"), (max(orders) + 1) if orders else 0)
        return next(d for d in self._day_dicts(trip_id) if d["day_id"] == day["day_id"])

    def _generate(self, params) -> list[dict]:
        self._require_member(params)
        trip_id = params["p_trip_id"]
        trip = next((t for t in self._inner._trips_store if str(t["trip_id"]) == trip_id), None)
        if trip is None:
            raise FakeRpcError("TRIP_NOT_FOUND")
        if not trip.get("start_date") or not trip.get("end_date"):
            raise FakeRpcError("DATES_REQUIRED")
        start, end = date.fromisoformat(trip["start_date"]), date.fromisoformat(trip["end_date"])
        if start > end:
            raise FakeRpcError("INVALID_RANGE")
        self._inner.rpc("delete_empty_dateless_days", {"p_trip_id": trip_id}).execute()
        existing = {d["date"] for d in self._inner._days_store if str(d["trip_id"]) == trip_id}
        orders = [d["sort_order"] for d in self._inner._days_store if str(d["trip_id"]) == trip_id]
        next_order = (max(orders) + 1) if orders else 0
        current = start
        while current <= end:
            if current.isoformat() not in existing:
                self._add_day(trip_id, current.isoformat(), next_order)
                next_order += 1
            current += timedelta(days=1)
        self._inner.rpc("reorder_days_by_date", {"p_trip_id": trip_id}).execute()
        return self._day_dicts(trip_id)
