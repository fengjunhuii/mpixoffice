import json
import logging
import os

from aiohttp import web, WSMsgType

from .agent_control import handle_control
from .permission import handle_approve, handle_reject
from .ws_hub import WebSocketHub

logger = logging.getLogger(__name__)

# Message type → handler function name mapping
MESSAGE_HANDLERS = {
    "sync": None,  # handled inline
    "saveLayout": None,  # handled inline
    "approvePermission": "handle_approve",
    "rejectPermission": "handle_reject",
    "controlAgent": "handle_control",
    "sendMessage": "handle_send_message",
    "setNickname": "handle_set_nickname",
    "chatMessage": "handle_chat_message",
    "replayStatus": "handle_replay_status",
}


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
            "layoutVersion": ws_hub.get_layout_version(),
            "performanceConfig": app["config"].get("performance", {}),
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

        nickname = ws_hub.remove_client(ws)

        # Broadcast userLeave and onlineUsers to remaining clients
        if nickname:
            await ws_hub.broadcast({
                "type": "userLeave",
                "nickname": nickname,
            })
        await ws_hub.broadcast({
            "type": "onlineUsers",
            "nicknames": ws_hub.get_all_nicknames(),
            "users": ws_hub.get_online_info(),
        })

        return ws

    app.router.add_get("/ws", ws_handler, name="websocket")
    app.router.add_get("/health", health_check)
    app.router.add_get("/api/sessions", api_get_sessions)
    app.router.add_get("/api/sessions/{session_id}", api_get_session_detail)
    app.router.add_get("/api/events", api_get_events)
    app.router.add_get("/api/stats", api_get_stats)


async def health_check(request: web.Request) -> web.Response:
    """Return system health status."""
    import os
    import time
    app = request.app
    start_time = app.get("start_time", time.time())
    uptime = int(time.time() - start_time)

    state_mgr = app.get("state_mgr")
    active_agents = len(state_mgr.agents) if state_mgr else 0
    ws_hub_ref: WebSocketHub = app.get("ws_hub")
    ws_connections = len(ws_hub_ref.clients) if ws_hub_ref else 0

    db_mgr = app.get("db_mgr")
    db_writable = False
    db_size_mb = 0.0
    if db_mgr and db_mgr._db:
        try:
            db_path = db_mgr._db_path
            if os.path.exists(db_path):
                db_size_mb = round(os.path.getsize(db_path) / (1024 * 1024), 2)
            cur = await db_mgr.db.execute("PRAGMA integrity_check")
            row = await cur.fetchone()
            db_writable = row and row[0] == "ok"
        except Exception:
            db_writable = False

    active_sessions = 0
    if db_mgr and db_mgr._db:
        try:
            cur = await db_mgr.db.execute("SELECT COUNT(*) FROM sessions WHERE end_time IS NULL")
            row = await cur.fetchone()
            active_sessions = row[0] if row else 0
        except Exception:
            pass

    perf_config = app.get("config", {}).get("performance", {})
    max_degraded = perf_config.get("max_agents_before_degraded", 20)
    max_icon = perf_config.get("max_agents_before_icon_mode", 50)

    degradation_level = 0
    if active_agents > max_degraded:
        degradation_level = 1
    if active_agents > max_icon:
        degradation_level = 2

    status = "ok"
    if not db_writable:
        status = "error"
    elif degradation_level > 0:
        status = "degraded"

    return web.json_response({
        "status": status,
        "uptime_seconds": uptime,
        "active_agents": active_agents,
        "active_sessions": active_sessions,
        "websocket_connections": ws_connections,
        "db_size_mb": db_size_mb,
        "db_writable": db_writable,
        "parser_alive": True,
        "degradation_level": degradation_level,
    })


async def redirect_to_index(request: web.Request):
    raise web.HTTPFound("/web/index.html")


async def api_get_session_detail(request: web.Request) -> web.Response:
    """Return single session detail with agent list."""
    db_mgr = request.app.get("db_mgr")
    if not db_mgr or not db_mgr._db:
        return web.json_response({"error": "Database not available"}, status=503)

    session_id = request.match_info.get("session_id", "")
    if not session_id:
        return web.json_response({"error": "Missing session_id"}, status=400)

    try:
        detail = await db_mgr.get_session_detail(session_id)
    except Exception as e:
        logger.error("Failed to fetch session detail: %s", e)
        return web.json_response({"error": "Internal error"}, status=500)

    if not detail:
        return web.json_response({"error": "Session not found"}, status=404)

    return web.json_response(detail)


async def api_get_events(request: web.Request) -> web.Response:
    """Return events for a session, ordered by timestamp ASC."""
    db_mgr = request.app.get("db_mgr")
    if not db_mgr or not db_mgr._db:
        return web.json_response({"error": "Database not available"}, status=503)

    session_id = request.query.get("session_id")
    if not session_id:
        return web.json_response({"error": "Missing session_id parameter"}, status=400)

    try:
        events = await db_mgr.get_events_by_session(session_id)
    except Exception as e:
        logger.error("Failed to fetch events: %s", e)
        return web.json_response({"error": "Internal error"}, status=500)

    return web.json_response(events)


async def api_get_stats(request: web.Request) -> web.Response:
    """Return tool usage stats for a session, with optional agent_id filter."""
    db_mgr = request.app.get("db_mgr")
    if not db_mgr or not db_mgr._db:
        return web.json_response({"error": "Database not available"}, status=503)

    session_id = request.query.get("session_id")
    if not session_id:
        return web.json_response({"error": "Missing session_id parameter"}, status=400)

    agent_id = request.query.get("agent_id")

    try:
        stats = await db_mgr.get_session_stats(session_id, agent_id=agent_id)
    except Exception as e:
        logger.error("Failed to fetch stats: %s", e)
        return web.json_response({"error": "Internal error"}, status=500)

    if not stats:
        return web.json_response({"error": "Session not found"}, status=404)

    return web.json_response(stats)


async def api_get_sessions(request: web.Request) -> web.Response:
    """Return sessions filtered by date, or all sessions if no date param."""
    db_mgr = request.app.get("db_mgr")
    if not db_mgr or not db_mgr._db:
        return web.json_response([], status=200)

    date_str = request.query.get("date")
    try:
        if date_str:
            sessions = await db_mgr.get_sessions_by_date(date_str)
        else:
            sessions = await db_mgr.get_sessions_all()
    except Exception as e:
        logger.error("Failed to fetch sessions: %s", e)
        return web.json_response([], status=200)

    return web.json_response(sessions)


async def handle_client_message(ws, data: dict, ws_hub: WebSocketHub, app: web.Application):
    msg_type = data.get("type")
    if msg_type == "sync":
        layout_data = load_layout(app["layouts_dir"])
        agents_data = get_agents_list(app)
        await ws_hub.send_to(ws, {
            "type": "init",
            "layout": layout_data,
            "agents": agents_data,
            "layoutVersion": ws_hub.get_layout_version(),
            "performanceConfig": app["config"].get("performance", {}),
        })
    elif msg_type == "heartbeatAck":
        ws_hub.update_heartbeat(ws)
    elif msg_type == "saveLayout":
        await _handle_save_layout(ws, data, ws_hub, app)
    elif msg_type in MESSAGE_HANDLERS:
        handler_name = MESSAGE_HANDLERS[msg_type]
        handler = _STUB_HANDLERS.get(handler_name)
        if handler:
            await handler(ws, data, ws_hub, app)
        else:
            logger.warning("No handler registered for message type: %s", msg_type)
    else:
        logger.warning("Unknown message type: %s", msg_type)


async def _handle_save_layout(ws, data: dict, ws_hub: WebSocketHub, app: web.Application):
    layout = data.get("layout")
    if not layout:
        return

    # US-033: version-based conflict detection
    client_version = data.get("version", 0)
    server_version = ws_hub.get_layout_version()
    if client_version > 0 and client_version < server_version:
        await ws_hub.send_to(ws, {
            "type": "layoutConflict",
            "currentVersion": server_version,
            "yourVersion": client_version,
            "modifiedBy": ws_hub.get_layout_modified_by(),
        })
        return

    layouts_dir = app["layouts_dir"]
    os.makedirs(layouts_dir, exist_ok=True)
    from datetime import datetime
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    path = os.path.join(layouts_dir, f"saved_{ts}.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(layout, f, indent=2, ensure_ascii=False)
    logger.info("Layout saved to %s", path)

    # US-033: increment layout version on successful save
    nickname = ws_hub.get_nickname(ws)
    new_version = ws_hub.increment_layout_version(nickname)
    await ws_hub.broadcast({
        "type": "layoutSaved",
        "path": path,
        "version": new_version,
        "modifiedBy": nickname,
    })


# --- Stub handlers for remaining message types ---

async def handle_send_message(ws, data: dict, ws_hub: WebSocketHub, app: web.Application):
    """Handle sendMessage messages — send text command to an agent."""
    agent_id = data.get("agentId", "")
    text = data.get("text", "")

    if not text or len(text) < 1:
        await ws_hub.send_to(ws, {"type": "toast", "message": "消息不能为空"})
        return
    if len(text) > 2000:
        await ws_hub.send_to(ws, {"type": "toast", "message": "消息不能超过 2000 字符"})
        return

    state_mgr = app.get("state_mgr")
    if not state_mgr:
        await ws_hub.send_to(ws, {"type": "toast", "message": "系统未就绪"})
        return

    agent = state_mgr.agents.get(agent_id)
    if not agent:
        await ws_hub.send_to(ws, {"type": "toast", "message": "Agent 不存在，指令无法送达"})
        return

    db_mgr = app.get("db_mgr")
    if db_mgr and state_mgr._current_session_id:
        try:
            await db_mgr.insert_event(
                session_id=state_mgr._current_session_id,
                agent_id=agent_id,
                event_type="message",
                text=text[:200],
                timestamp=_now_iso(),
            )
        except Exception as e:
            logger.error("Failed to write message event to DB: %s", e)

    await ws_hub.send_to(ws, {"type": "toast", "message": "指令已发送"})


async def handle_set_nickname(ws, data: dict, ws_hub: WebSocketHub, app: web.Application):
    """Handle setNickname messages."""
    nickname = data.get("nickname", "")
    palette_id = data.get("paletteId", 0)
    ws_hub.set_nickname(ws, nickname, palette_id)
    logger.info("Client set nickname: %s", nickname)

    # Broadcast userJoin to all OTHER clients
    disconnected = set()
    msg = json.dumps({
        "type": "userJoin",
        "nickname": nickname,
        "paletteId": palette_id,
    })
    for client in ws_hub.clients:
        if client is not ws:
            try:
                await client.send_str(msg)
            except Exception:
                disconnected.add(client)
    for c in disconnected:
        ws_hub.remove_client(c)

    # Send onlineUsers to the sender so it has full picture
    await ws_hub.send_to(ws, {
        "type": "onlineUsers",
        "nicknames": ws_hub.get_all_nicknames(),
        "users": ws_hub.get_online_info(),
    })

    # Broadcast updated onlineUsers to all other clients
    online_msg = json.dumps({
        "type": "onlineUsers",
        "nicknames": ws_hub.get_all_nicknames(),
        "users": ws_hub.get_online_info(),
    })
    for client in ws_hub.clients:
        if client is not ws:
            try:
                await client.send_str(online_msg)
            except Exception:
                disconnected.add(client)


async def handle_chat_message(ws, data: dict, ws_hub: WebSocketHub, app: web.Application):
    """Handle chatMessage messages."""
    nickname = ws_hub.get_nickname(ws)
    text = data.get("text", "")[:200]
    await ws_hub.broadcast({
        "type": "chatMessage",
        "nickname": nickname,
        "text": text,
        "timestamp": _now_iso(),
    })


async def handle_replay_status(ws, data: dict, ws_hub: WebSocketHub, app: web.Application):
    """Handle replayStatus messages — broadcast user replay status change."""
    nickname = ws_hub.get_nickname(ws)
    is_replaying = bool(data.get("isReplaying", False))
    ws_hub.set_replay_status(nickname, is_replaying)
    # Broadcast updated onlineUsers to all clients
    await ws_hub.broadcast({
        "type": "onlineUsers",
        "nicknames": ws_hub.get_all_nicknames(),
        "users": ws_hub.get_online_info(),
    })


def _now_iso() -> str:
    from datetime import datetime
    return datetime.now().strftime("%Y-%m-%dT%H:%M:%S")


# Handler name → function mapping
_STUB_HANDLERS = {
    "handle_approve": handle_approve,
    "handle_reject": handle_reject,
    "handle_control": handle_control,
    "handle_send_message": handle_send_message,
    "handle_set_nickname": handle_set_nickname,
    "handle_chat_message": handle_chat_message,
    "handle_replay_status": handle_replay_status,
}


def load_layout(layouts_dir: str) -> dict:
    default_layout = {"tiles": [], "furniture": [], "seats": [], "width": 20, "height": 27}
    default_path = os.path.join(layouts_dir, "default.json")
    if os.path.exists(default_path):
        try:
            with open(default_path, "r", encoding="utf-8") as f:
                data = json.load(f)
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
            "owner": a.owner,
            **({"parentId": a.parent_id} if a.parent_id else {}),
        }
        for a in agents.values()
    ]
