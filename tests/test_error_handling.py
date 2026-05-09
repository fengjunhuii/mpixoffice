"""Tests for US-026: Error handling and recovery."""

import json

import pytest
from aiohttp import web

from server.app import error_middleware
from server.routes import load_layout


# --- Layout loading tests ---

def test_load_layout_valid(tmp_path):
    """Valid layout file loads correctly."""
    layout = {"tiles": [{"x": 1, "y": 1, "type": "wall"}], "furniture": [],
              "seats": [], "width": 20, "height": 27}
    p = tmp_path / "default.json"
    p.write_text(json.dumps(layout))
    result = load_layout(str(tmp_path))
    assert result["width"] == 20
    assert "layoutFallback" not in result


def test_load_layout_missing_file(tmp_path):
    """Missing layout file returns default with no fallback flag."""
    result = load_layout(str(tmp_path))
    assert result["width"] == 20
    assert result["tiles"] == []
    assert "layoutFallback" not in result


def test_load_layout_corrupt_json(tmp_path):
    """Corrupt JSON file returns default with fallback flag."""
    p = tmp_path / "default.json"
    p.write_text("{invalid json!!!")
    result = load_layout(str(tmp_path))
    assert result["width"] == 20
    assert result["layoutFallback"] is True


def test_load_layout_missing_fields(tmp_path):
    """Layout missing required fields returns default with fallback."""
    p = tmp_path / "default.json"
    p.write_text(json.dumps({"tiles": []}))  # missing width/height
    result = load_layout(str(tmp_path))
    assert result["layoutFallback"] is True


def test_load_layout_invalid_tiles(tmp_path):
    """Layout with non-array tiles returns default with fallback."""
    p = tmp_path / "default.json"
    p.write_text(json.dumps({"tiles": "bad", "width": 20, "height": 27}))
    result = load_layout(str(tmp_path))
    assert result["layoutFallback"] is True


def test_load_layout_non_dict(tmp_path):
    """Layout that is not a dict returns default with fallback."""
    p = tmp_path / "default.json"
    p.write_text(json.dumps([1, 2, 3]))
    result = load_layout(str(tmp_path))
    assert result["layoutFallback"] is True


# --- Error middleware tests ---

@pytest.mark.asyncio
async def test_error_middleware_catches_unhandled():
    """Error middleware catches unhandled exceptions and returns 500."""
    async def broken_handler(request):
        raise RuntimeError("test explosion")

    app = web.Application(middlewares=[error_middleware])
    app.router.add_get("/break", broken_handler)

    from aiohttp.test_utils import TestClient, TestServer
    async with TestServer(app) as server:
        async with TestClient(server) as client:
            resp = await client.get("/break")
            assert resp.status == 500
            data = await resp.json()
            assert "error" in data


@pytest.mark.asyncio
async def test_error_middleware_passes_http_exceptions():
    """Error middleware lets HTTP exceptions through."""
    async def not_found_handler(request):
        raise web.HTTPNotFound()

    app = web.Application(middlewares=[error_middleware])
    app.router.add_get("/missing", not_found_handler)

    from aiohttp.test_utils import TestClient, TestServer
    async with TestServer(app) as server:
        async with TestClient(server) as client:
            resp = await client.get("/missing")
            assert resp.status == 404


@pytest.mark.asyncio
async def test_error_middleware_passes_normal():
    """Error middleware passes normal responses through."""
    async def ok_handler(request):
        return web.json_response({"ok": True})

    app = web.Application(middlewares=[error_middleware])
    app.router.add_get("/ok", ok_handler)

    from aiohttp.test_utils import TestClient, TestServer
    async with TestServer(app) as server:
        async with TestClient(server) as client:
            resp = await client.get("/ok")
            assert resp.status == 200
            data = await resp.json()
            assert data["ok"] is True
