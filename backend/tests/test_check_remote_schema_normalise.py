"""normalize_sql() in supabase/check_remote_schema.py must only drop top-level pg_dump noise.

The previous version dropped EVERY line starting with ``SET `` (after trimming), which also
deleted ``SET col = ...`` lines inside UPDATE statements in function bodies and the
``SET search_path`` clause of CREATE FUNCTION headers, silently corrupting supabase/schema.sql.
Self-contained: the module is imported by path, no database or network.
"""

import importlib.util
from pathlib import Path

_PATH = Path(__file__).resolve().parents[2] / "supabase" / "check_remote_schema.py"
_spec = importlib.util.spec_from_file_location("check_remote_schema_under_test", _PATH)
assert _spec is not None and _spec.loader is not None
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)
normalize_sql = _mod.normalize_sql


def test_drops_top_level_session_noise_and_comments():
    dump = (
        "--\n-- PostgreSQL database dump\n--\n\n"
        "\\restrict abc123\n"
        "SET statement_timeout = 0;\n"
        "SET search_path TO '';\n"
        "RESET ALL;\n"
        "SELECT pg_catalog.set_config('search_path', '', false);\n"
        "\\connect postgres\n\n\n"
        "-- Name: t; Type: TABLE; Schema: public; Owner: postgres\n"
        "CREATE TABLE public.t (id int);\n"
        "\\unrestrict abc123\n"
    )
    assert normalize_sql(dump) == "CREATE TABLE public.t (id int);\n"


def test_keeps_set_lines_inside_dollar_quoted_function_body():
    dump = (
        "CREATE FUNCTION public.f() RETURNS void\n"
        "    LANGUAGE plpgsql\n"
        "    AS $$\n"
        "BEGIN\n"
        "  UPDATE trip_days\n"
        "  SET sort_order = 1\n"
        "  WHERE true;\n"
        "    SET LOCAL lock_timeout = '1s';\n"
        "SET x = 1;\n"
        "  -- a comment inside the body stays\n"
        "END;\n"
        "$$;\n"
    )
    out = normalize_sql(dump)
    assert "  SET sort_order = 1\n" in out
    assert "    SET LOCAL lock_timeout = '1s';\n" in out
    assert "\nSET x = 1;\n" in out  # column-0 look-alike INSIDE a body is not session noise
    assert "-- a comment inside the body stays" in out
    assert out == dump


def test_keeps_function_level_search_path_clause():
    dump = (
        "CREATE FUNCTION public.g() RETURNS int\n"
        "    LANGUAGE sql\n"
        "    SET search_path TO 'public', 'pg_temp'\n"
        "    AS $function$ SELECT 1 $function$;\n"
    )
    assert normalize_sql(dump) == dump


def test_tagged_dollar_quotes_and_nesting():
    dump = (
        "CREATE FUNCTION public.h() RETURNS void LANGUAGE plpgsql AS $outer$\n"
        "BEGIN\n"
        "  EXECUTE $inner$\n"
        "SET a = 1;\n"
        "  $inner$;\n"
        "SET b = 2;\n"
        "END;\n"
        "$outer$;\n"
        "SET statement_timeout = 0;\n"
    )
    out = normalize_sql(dump)
    assert "SET a = 1;" in out and "SET b = 2;" in out
    assert "statement_timeout" not in out  # back at top level after $outer$


def test_parameter_markers_and_identifiers_are_not_dollar_quotes():
    dump = (
        "CREATE FUNCTION public.p(a int) RETURNS int LANGUAGE sql AS 'SELECT $1';\n"
        "SET search_path TO '';\n"
        "CREATE TABLE public.x$y (id int);\n"
        "SET lock_timeout = 0;\n"
    )
    out = normalize_sql(dump)
    assert "search_path" not in out and "lock_timeout" not in out
    assert "x$y" in out


def test_multiline_string_literal_is_kept_verbatim():
    dump = "COMMENT ON TABLE public.t IS 'line one\nSET not_noise = 1;\n-- nor this';\nSET a = 1;\n"
    out = normalize_sql(dump)
    assert "SET not_noise = 1;" in out and "-- nor this" in out
    assert "SET a = 1;" not in out


def test_blank_lines_collapse_only_at_top_level():
    dump = (
        "CREATE TABLE a (i int);\n\n\n\n"
        "CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$\nSELECT 1;\n\n\nSELECT 2;\n$$;\n"
    )
    out = normalize_sql(dump)
    assert "a (i int);\n\nCREATE FUNCTION" in out
    assert "SELECT 1;\n\n\nSELECT 2;" in out  # body untouched


def test_idempotent():
    dump = (
        "SET x = 1;\n-- c\nCREATE FUNCTION f() RETURNS int LANGUAGE sql\n"
        "    SET search_path TO 'public'\n    AS $$ UPDATE t\n  SET a = 1 $$;\n"
    )
    once = normalize_sql(dump)
    assert normalize_sql(once) == once
