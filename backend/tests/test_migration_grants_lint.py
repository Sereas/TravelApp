"""Static lint (no DB): migrations from the 2026-12-08 lockdown onward.

Every `CREATE [OR REPLACE] FUNCTION public.<name>` must, in the same file:
  * REVOKE ... FROM PUBLIC (and anon, authenticated) for that function,
  * GRANT EXECUTE ... TO service_role for that function,
  * not be SECURITY DEFINER,
  * set search_path.
Rationale: Postgres grants EXECUTE to PUBLIC by default, and the anon key is public.
"""

import re
from pathlib import Path

import pytest

MIGRATIONS_DIR = Path(__file__).resolve().parents[2] / "supabase" / "migrations"
FIRST_LOCKED_DOWN = 20261208100000

_CREATE_RE = re.compile(
    r"CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?(?P<name>\w+)\s*\(",
    re.IGNORECASE,
)
_DOLLAR_RE = re.compile(r"(\$[A-Za-z_]*\$)(.*?)\1", re.DOTALL)


def _strip_comments(sql: str) -> str:
    sql = re.sub(r"/\*.*?\*/", "", sql, flags=re.DOTALL)
    return re.sub(r"--[^\n]*", "", sql)


def _migration_files() -> list[Path]:
    return sorted(
        p
        for p in MIGRATIONS_DIR.glob("*.sql")
        if p.name[:14].isdigit() and int(p.name[:14]) >= FIRST_LOCKED_DOWN
    )


def lint_sql(sql: str) -> list[str]:
    """Return a list of violation strings for one migration's SQL text."""
    code = _strip_comments(sql)
    no_bodies = _DOLLAR_RE.sub("$$", code)  # statements outside function bodies
    problems: list[str] = []

    for m in _CREATE_RE.finditer(code):
        name = m.group("name")
        # header = from CREATE up to the start of the dollar-quoted body
        rest = code[m.start() :]
        body_start = re.search(r"\$[A-Za-z_]*\$", rest)
        header = rest[: body_start.start()] if body_start else rest

        if re.search(r"SECURITY\s+DEFINER", header, re.IGNORECASE):
            problems.append(f"{name}: SECURITY DEFINER")
        has_path = re.search(r"\bSET\s+search_path\b", header, re.IGNORECASE) or re.search(
            rf"ALTER\s+FUNCTION\s+(?:public\.)?{name}\b[^;]*\bSET\s+search_path\b",
            no_bodies,
            re.IGNORECASE,
        )
        if not has_path:
            problems.append(f"{name}: missing SET search_path")

        revoke = re.search(
            rf"REVOKE\s+ALL\s+ON\s+FUNCTION\s+(?:public\.)?{name}\s*\([^;]*?\)\s*"
            r"FROM\s+(?P<roles>[^;]+);",
            no_bodies,
            re.IGNORECASE,
        )
        if not revoke:
            problems.append(f"{name}: no REVOKE ... FROM PUBLIC")
        else:
            roles = {r.strip().lower() for r in revoke.group("roles").split(",")}
            for needed in ("public", "anon", "authenticated"):
                if needed not in roles:
                    problems.append(f"{name}: REVOKE does not cover {needed}")

        grant = re.search(
            rf"GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+(?:public\.)?{name}\s*\([^;]*?\)\s*"
            r"TO\s+(?P<roles>[^;]+);",
            no_bodies,
            re.IGNORECASE,
        )
        if not grant:
            problems.append(f"{name}: no GRANT EXECUTE ... TO service_role")
        elif "service_role" not in grant.group("roles").lower():
            problems.append(f"{name}: GRANT does not target service_role")
        elif re.search(r"\b(public|anon|authenticated)\b", grant.group("roles"), re.IGNORECASE):
            problems.append(f"{name}: GRANT targets a non-service role")
    return problems


@pytest.mark.parametrize("path", _migration_files(), ids=lambda p: p.name)
def test_migration_grants(path: Path):
    assert lint_sql(path.read_text()) == []


def test_lockdown_migrations_exist():
    names = {p.name for p in _migration_files()}
    assert "20261208100000_lockdown_function_and_table_grants.sql" in names
    assert "20261208990000_final_acl_sweep.sql" in names


# --- the linter itself ------------------------------------------------------

_GOOD = """
CREATE OR REPLACE FUNCTION public.f(a uuid) RETURNS int
LANGUAGE sql SET search_path = public, pg_temp AS $$ SELECT 1 $$;
REVOKE ALL ON FUNCTION public.f(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.f(uuid) TO service_role;
"""


def test_linter_accepts_good_function():
    assert lint_sql(_GOOD) == []


def test_linter_ignores_comments():
    assert lint_sql("-- CREATE FUNCTION public.zzz(a int)\n/* SECURITY DEFINER */") == []


@pytest.mark.parametrize(
    ("mutation", "expected"),
    [
        (lambda s: s.replace("LANGUAGE sql", "LANGUAGE sql SECURITY DEFINER"), "SECURITY DEFINER"),
        (lambda s: s.replace("SET search_path = public, pg_temp", ""), "search_path"),
        (lambda s: s.replace("FROM PUBLIC, anon, authenticated", "FROM anon"), "does not cover"),
        (lambda s: s.replace("REVOKE ALL", "-- REVOKE ALL"), "no REVOKE"),
        (lambda s: s.replace("TO service_role", "TO authenticated"), "GRANT does not target"),
        (lambda s: s.replace("GRANT EXECUTE", "-- GRANT EXECUTE"), "no GRANT"),
        (lambda s: s.replace("TO service_role", "TO service_role, anon"), "non-service"),
    ],
)
def test_linter_flags_violations(mutation, expected):
    problems = lint_sql(mutation(_GOOD))
    assert any(expected in p for p in problems), problems
