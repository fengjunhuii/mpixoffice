import json
import logging
import os

from aiohttp import web, WSMsgType

from .ws_hub import WebSocketHub

logger = logging.getLogger(__name__)


def setup_routes(app: web.Application, ws_hub: WebSocketHub):
    app.router.add_get("/", redirect_to_index)
    app.router.add_static("/web/", app["web_dir"], name="static")

    async def ws_handler(request: web.Request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        ws_hub.add_client(ws)

        # Send init message with layout and agents
        layout_data = load_layout(app["layouts_dir"])
        agents_data = get_agents_list(app)
        await ws_hub.send_to(ws, {
            "type": "init",
            "layout": layout_data,
            "agents": agents_data,
        })

        async for msg in ws:
            if msg.type == WSMsgType.TEXT:
                try:
                    data = json.loads(msg.data)
                    await handle_client_message(ws, data, ws_hub, app)
                except json.JSONDecodeError:
                    pass
            elif msg.type in (WSMsgType.ERROR, WSMsgType.CLOSE):
                break

        ws_hub.remove_client(ws)
        return ws

    app.router.add_get("/ws", ws_handler, name="websocket")


async def redirect_to_index(request: web.Request):
    raise web.HTTPFound("/web/index.html")


async def handle_client_message(ws, data: dict, ws_hub: WebSocketHub, app: web.Application):
    msg_type = data.get("type")
    if msg_type == "sync":
        layout_data = load_layout(app["layouts_dir"])
        agents_data = get_agents_list(app)
        await ws_hub.send_to(ws, {
            "type": "init",
            "layout": layout_data,
            "agents": agents_data,
        })
    elif msg_type == "saveLayout":
        layout = data.get("layout")
        if layout:
            layouts_dir = app["layouts_dir"]
            os.makedirs(layouts_dir, exist_ok=True)
            from datetime import datetime
            ts = datetime.now().strftime("%Y%m%d_%H%M%S")
            path = os.path.join(layouts_dir, f"saved_{ts}.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump(layout, f, indent=2, ensure_ascii=False)
            logger.info("Layout saved to %s", path)
            await ws_hub.send_to(ws, {"type": "layoutSaved", "path": path})


def load_layout(layouts_dir: str) -> dict:
    default_layout = {"tiles": [], "furniture": [], "seats": [], "width": 20, "height": 27}
    default_path = os.path.join(layouts_dir, "default.json")
    if os.path.exists(default_path):
        try:
            with open(default_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            # Validate required fields
            if not isinstance(data, dict) or "width" not in data or "height" not in data:
                raise ValueError("Missing required layout fields")
            if not isinstance(data.get("tiles"), list):
                raise ValueError("Invalid tiles field")
            return data
        except (json.JSONDecodeError, ValueError, OSError) as e:
            logger.warning("Failed to load layout: %s — using default", e)
            result = dict(default_layout)
            result["layoutFallback"] = True
            return result
    return default_layout


def get_agents_list(app: web.Application) -> list:
    # Read from state manager (populated by watcher) instead of empty app["agents"]
    state_mgr = app.get("state_mgr")
    if state_mgr:
        agents = state_mgr.agents
    else:
        agents = app.get("agents", {})
    return [
        {
            "id": a.id,
            "name": a.name,
            "status": a.status.value,
            "model": a.model,
            "tool": a.tool,
            "lastMessage": a.last_message,
            "position": list(a.position),
            "facing": a.facing,
            "paletteId": a.palette_id,
            **({"parentId": a.parent_id} if a.parent_id else {}),
        }
        for a in agents.values()
    ]
