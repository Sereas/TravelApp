"""A5 guard: an ``async def`` route handler must actually await something.

The Supabase client is synchronous. A handler that is ``async def`` but never
awaits runs its blocking calls on the event loop and stalls every request.
Such handlers must be plain ``def`` (FastAPI runs them in the threadpool).
"""

import ast
from pathlib import Path

import pytest

ROUTERS = sorted((Path(__file__).resolve().parents[1] / "app" / "routers").glob("*.py"))
_HTTP_METHODS = {"get", "post", "put", "patch", "delete", "head", "options", "api_route"}


def _is_route_decorator(dec: ast.expr) -> bool:
    target = dec.func if isinstance(dec, ast.Call) else dec
    return isinstance(target, ast.Attribute) and target.attr in _HTTP_METHODS


def _awaits_in_own_body(fn: ast.AsyncFunctionDef) -> bool:
    """True if fn's own body (not nested defs) has await / async for / async with."""
    stack: list[ast.AST] = list(fn.body)
    while stack:
        node = stack.pop()
        if isinstance(node, ast.Await | ast.AsyncFor | ast.AsyncWith):
            return True
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.Lambda):
            continue
        stack.extend(ast.iter_child_nodes(node))
    return False


def _is_async_generator(fn: ast.AsyncFunctionDef) -> bool:
    return any(isinstance(n, ast.Yield) for n in ast.walk(fn))


def find_offenders(source: str) -> list[str]:
    tree = ast.parse(source)
    return [
        node.name
        for node in ast.walk(tree)
        if isinstance(node, ast.AsyncFunctionDef)
        and any(_is_route_decorator(d) for d in node.decorator_list)
        and not _awaits_in_own_body(node)
        and not _is_async_generator(node)
    ]


def test_detector_flags_pure_sync_async_handler():
    src = "@router.get('/x')\nasync def h():\n    return 1\n"
    assert find_offenders(src) == ["h"]


def test_detector_ignores_awaiting_and_plain_handlers():
    src = (
        "@router.get('/a')\nasync def a():\n    await x()\n"
        "@router.post('/b')\ndef b():\n    return 1\n"
        "@router.get('/c')\n@limiter.limit('1/m')\nasync def c(request):\n"
        "    async with y():\n        pass\n"
        "async def helper():\n    return 1\n"
    )
    assert find_offenders(src) == []


def test_detector_ignores_await_inside_nested_function_only():
    src = (
        "@router.get('/n')\nasync def n():\n"
        "    async def inner():\n        await z()\n    return 1\n"
    )
    assert find_offenders(src) == ["n"]


@pytest.mark.parametrize("path", ROUTERS, ids=lambda p: p.name)
def test_router_has_no_pure_sync_async_handlers(path: Path):
    offenders = find_offenders(path.read_text())
    assert not offenders, (
        f"{path.name}: async handlers without await block the event loop; "
        f"make them plain `def`: {offenders}"
    )
