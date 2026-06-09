"""Permission approval/rejection handling."""

import logging
from datetime import datetime

from aiohttp import web

from .types import AgentStatus
from .ws_hub import WebSocketHub

logger = logging.getLogger(__name__)


async def _restore_agent_working(state_mgr, agent_id: str):
    """Set agent status back to WORKING after permission resolution."""
    agent = state_mgr.agents.get(agent_id)
    if not agent:
        return
    agent.status = AgentStatus.WORKING
    agent.tool = None
    await state_mgr._broadcast_update(agent_id)


async def handle_approve(ws: web.WebSocketResponse, data: dict, ws_hub: WebSocketHub, app: web.Application):
    """Approve a pending permission request."""
    request_id = data.get("requestId", "")
    state_mgr = app.get("state_mgr")
    if not state_mgr:
        await ws_hub.send_to(ws, {"type": "toast", "message": "系统未就绪"})
        return

    perm = state_mgr.pending_permissions.get(request_id)
    if not perm or perm.status != "pending":
        # US-033: include who processed it
        processed_by = getattr(perm, "_processed_by", "") if perm else ""
        msg = f"该请求已被 {processed_by} 处理" if processed_by else "该请求已被处理"
        await ws_hub.send_to(ws, {"type": "toast", "message": msg})
        return

    if perm.agent_id not in state_mgr.agents:
        await ws_hub.send_to(ws, {"type": "toast", "message": "Agent 已消失，审批无效"})
        return

    perm.status = "approved"
    nickname = ws_hub.get_nickname(ws)
    perm._processed_by = nickname or "其他人"
    logger.info("Permission %s approved for agent %s", perm.request_id, perm.agent_id)

    await ws_hub.broadcast({
        "type": "permissionResult",
        "requestId": perm.request_id,
        "agentId": perm.agent_id,
        "status": "approved",
    })

    await _write_permission_event(state_mgr, perm, "permission_approved")
    await _restore_agent_working(state_mgr, perm.agent_id)


async def handle_reject(ws: web.WebSocketResponse, data: dict, ws_hub: WebSocketHub, app: web.Application):
    """Reject a pending permission request."""
    request_id = data.get("requestId", "")
    state_mgr = app.get("state_mgr")
    if not state_mgr:
        await ws_hub.send_to(ws, {"type": "toast", "message": "系统未就绪"})
        return

    perm = state_mgr.pending_permissions.get(request_id)
    if not perm or perm.status != "pending":
        processed_by = getattr(perm, "_processed_by", "") if perm else ""
        msg = f"该请求已被 {processed_by} 处理" if processed_by else "该请求已被处理"
        await ws_hub.send_to(ws, {"type": "toast", "message": msg})
        return

    if perm.agent_id not in state_mgr.agents:
        await ws_hub.send_to(ws, {"type": "toast", "message": "Agent 已消失，审批无效"})
        return

    perm.status = "rejected"
    nickname = ws_hub.get_nickname(ws)
    perm._processed_by = nickname or "其他人"
    logger.info("Permission %s rejected for agent %s", perm.request_id, perm.agent_id)

    await ws_hub.broadcast({
        "type": "permissionResult",
        "requestId": perm.request_id,
        "agentId": perm.agent_id,
        "status": "rejected",
    })

    await _write_permission_event(state_mgr, perm, "permission_rejected")
    await _restore_agent_working(state_mgr, perm.agent_id)


async def _write_permission_event(state_mgr, perm, event_type: str):
    """Write a permission approval/rejection event to the database."""
    if not state_mgr.db:
        return
    agent = state_mgr.agents.get(perm.agent_id)
    session_id = agent.session if agent else ""
    timestamp = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
    try:
        await state_mgr.db.insert_event(
            session_id=session_id,
            agent_id=perm.agent_id,
            event_type=event_type,
            tool_name=perm.tool_name,
            tool_input=perm.tool_input,
            text=f"Permission {perm.status}: {perm.tool_name}",
            timestamp=timestamp,
        )
    except Exception as e:
        logger.error("Failed to write permission event: %s", e)
