#!/usr/bin/env python3
from __future__ import annotations

import argparse
import difflib
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT_PATH = REPO_ROOT / "supabase" / "schema.sql"


_DOLLAR_TAG_RE = re.compile(r"\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$")

# Top-level lines pg_dump emits for the session / psql, dropped when they start at column 0.
_SESSION_PREFIXES = (
    "SELECT pg_catalog.set_config",
    "\\connect ",
    "\\restrict ",
    "\\unrestrict ",
)


class _LexState:
    """Quoting state carried across lines: inside a dollar-quoted body / string literal?"""

    __slots__ = ("dollar_tag", "in_double", "in_single")

    def __init__(self) -> None:
        self.dollar_tag: str | None = None
        self.in_single = False
        self.in_double = False

    @property
    def quoted(self) -> bool:
        return self.dollar_tag is not None or self.in_single or self.in_double


def _advance(line: str, state: _LexState) -> None:
    """Update ``state`` by scanning one line (dollar quotes, '...' strings, "..." identifiers)."""
    i, n = 0, len(line)
    while i < n:
        ch = line[i]
        if state.dollar_tag is not None:
            if line.startswith(state.dollar_tag, i):
                i += len(state.dollar_tag)
                state.dollar_tag = None
            else:
                i += 1
        elif state.in_single:
            if ch == "'":
                state.in_single = False  # '' escapes toggle out and straight back in
            i += 1
        elif state.in_double:
            if ch == '"':
                state.in_double = False
            i += 1
        elif line.startswith("--", i):
            return  # rest of the line is a comment
        elif ch == "'":
            state.in_single = True
            i += 1
        elif ch == '"':
            state.in_double = True
            i += 1
        elif ch == "$":
            m = _DOLLAR_TAG_RE.match(line, i)
            # not an identifier continuation like abc$$ and not a $1 parameter
            if m and (i == 0 or not (line[i - 1].isalnum() or line[i - 1] == "_")):
                state.dollar_tag = m.group(0)
                i = m.end()
            else:
                i += 1
        else:
            i += 1


def _is_toplevel_noise(raw_line: str) -> bool:
    """True for pg_dump session statements and comments that sit OUTSIDE any quoting."""
    stripped = raw_line.strip()
    if stripped.startswith("--"):
        return True
    # Only complete, column-0 session statements: `SET name = value;` / `RESET name;`.
    # Indented `SET search_path ...` inside a CREATE FUNCTION header is NOT noise.
    if raw_line.startswith(("SET ", "RESET ")) and stripped.endswith(";"):
        return True
    return raw_line.startswith(_SESSION_PREFIXES)


def normalize_sql(text: str) -> str:
    """Normalise a pg_dump so it can be diffed against the snapshot.

    Drops only top-level noise (comments, column-0 ``SET x = y;`` / ``RESET`` session
    statements, psql meta-commands) and collapses repeated blank lines there. Anything
    inside a dollar-quoted function body or a multi-line string literal is kept verbatim,
    as are indented ``SET search_path`` clauses of CREATE FUNCTION headers.
    """
    kept_lines: list[str] = []
    previous_blank = False
    state = _LexState()

    for raw_line in text.splitlines():
        if state.quoted:
            kept_lines.append(raw_line)  # body / literal line: untouched
            previous_blank = False
            _advance(raw_line, state)
            continue

        line = raw_line.rstrip()
        if _is_toplevel_noise(line):
            continue

        if not line.strip():
            if previous_blank:
                continue
            previous_blank = True
            kept_lines.append("")
            continue

        previous_blank = False
        kept_lines.append(line)
        _advance(line, state)

    normalized = "\n".join(kept_lines).strip()
    return normalized + "\n"


def _get_db_url() -> str:
    """Build a Postgres connection URL from the Supabase project ref and DB password."""
    import os

    dotenv_path = REPO_ROOT / ".env"
    env_vars: dict[str, str] = {}
    if dotenv_path.exists():
        for line in dotenv_path.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, _, v = line.partition("=")
                env_vars[k.strip()] = v.strip()

    supabase_url = os.environ.get("SUPABASE_URL") or env_vars.get("SUPABASE_URL", "")
    db_password = os.environ.get("SUPABASE_DB_PASSWORD") or env_vars.get("SUPABASE_DB_PASSWORD", "")

    if not supabase_url:
        raise SystemExit("SUPABASE_URL not set in .env or environment.")
    if not db_password:
        raise SystemExit(
            "SUPABASE_DB_PASSWORD not set in .env or environment.\n"
            "Add it to your .env file. Find it in Supabase Dashboard → Settings → Database."
        )

    # Extract project ref from URL: https://<ref>.supabase.co
    ref = supabase_url.split("//")[1].split(".")[0]

    # Region is needed for the pooler host. Allow override via env, default to ap-south-1.
    region = os.environ.get("SUPABASE_DB_REGION") or env_vars.get(
        "SUPABASE_DB_REGION", "ap-south-1"
    )
    from urllib.parse import quote

    return (
        f"postgresql://postgres.{ref}:{quote(db_password, safe='')}"
        f"@aws-1-{region}.pooler.supabase.com:5432/postgres"
    )


def dump_remote_schema() -> str:
    """Dump the public schema using pg_dump (local binary) or supabase CLI."""
    # Try pg_dump directly first (no Docker needed)
    # Prefer Homebrew libpq (usually newer) over system pg_dump
    _homebrew_pg_dump = Path("/opt/homebrew/opt/libpq/bin/pg_dump")
    pg_dump = str(_homebrew_pg_dump) if _homebrew_pg_dump.exists() else shutil.which("pg_dump")
    if pg_dump:
        db_url = _get_db_url()
        with tempfile.NamedTemporaryFile(suffix=".sql", delete=False) as tmp:
            tmp_path = tmp.name
        try:
            result = subprocess.run(
                [pg_dump, db_url, "--schema=public", "--schema-only", f"--file={tmp_path}"],
                capture_output=True,
                text=True,
                check=False,
            )
            if result.returncode != 0:
                details = (result.stderr or result.stdout).strip()
                raise SystemExit(f"pg_dump failed.\n{details}")
            return Path(tmp_path).read_text()
        finally:
            Path(tmp_path).unlink(missing_ok=True)

    # Fall back to supabase CLI (requires Docker)
    if not shutil.which("supabase"):
        raise SystemExit(
            "Neither pg_dump nor supabase CLI found on PATH.\n"
            "Install PostgreSQL client tools or the Supabase CLI."
        )

    with tempfile.NamedTemporaryFile(suffix=".sql") as tmp:
        cmd = [
            "supabase",
            "db",
            "dump",
            "--linked",
            "--schema",
            "public",
            "-f",
            tmp.name,
        ]
        result = subprocess.run(
            cmd,
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        if result.returncode != 0:
            details = (result.stderr or result.stdout).strip()
            raise SystemExit(f"Supabase schema dump failed.\n{details}")
        return Path(tmp.name).read_text()


def write_snapshot() -> None:
    remote_sql = normalize_sql(dump_remote_schema())
    SNAPSHOT_PATH.write_text(remote_sql)
    print(f"Updated schema snapshot: {SNAPSHOT_PATH.relative_to(REPO_ROOT)}")


def check_snapshot() -> None:
    if not SNAPSHOT_PATH.exists():
        raise SystemExit(
            "Missing supabase/schema.sql.\n"
            "Bootstrap it with:\n"
            "  ./.venv/bin/python supabase/check_remote_schema.py --update"
        )

    expected = SNAPSHOT_PATH.read_text()
    actual = normalize_sql(dump_remote_schema())

    if expected == actual:
        print("Supabase schema snapshot matches the linked remote database.")
        return

    diff = "".join(
        difflib.unified_diff(
            expected.splitlines(keepends=True),
            actual.splitlines(keepends=True),
            fromfile="supabase/schema.sql",
            tofile="remote(public)",
        )
    )
    raise SystemExit(
        "Supabase schema drift detected.\n"
        "The linked remote database does not match supabase/schema.sql.\n\n"
        "Refresh the snapshot with:\n"
        "  ./.venv/bin/python supabase/check_remote_schema.py --update\n\n"
        f"{diff}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(
        description=(
            "Verify that the linked remote Supabase public schema matches supabase/schema.sql."
        )
    )
    parser.add_argument(
        "--update",
        action="store_true",
        help="Pull the linked remote public schema and overwrite supabase/schema.sql.",
    )
    args = parser.parse_args()

    if args.update:
        write_snapshot()
        return

    check_snapshot()


if __name__ == "__main__":
    main()
