"""Agent control operations — kill and restart."""

import logging

from aiohttp import web

from .types import AgentStatus
from .ws_hub import WebSocketHub

logger = logging.getLogger(__name__)


async def handle_control(
    ws: web.WebSocketResponse,
    data: dict,
    ws_hub: WebSocketHub,
    app: web.Application,
):
    """Handle controlAgent messages (kill / restart)."""
    agent_id = data.get("agentId", "")
    action = data.get("action", "")

    state_mgr = app.get("state_mgr")
    if not state_mgr:
        await ws_hub.send_to(ws, {"type": "toast", "message": "系统未就绪"})
        return

    agent = state_mgr.agents.get(agent_id)
    if not agent:
        # US-033: agent already killed by another user
        killer = ws_hub.get_agent_killer(agent_id)
        await ws_hub.send_to(
            ws, {"type": "toast", "message": f"Agent 已被 {killer} 终止"}
        )
        return

    nickname = ws_hub.get_nickname(ws)

    if action == "kill":
        agent_name = agent.name
        await _kill_agent(agent_id, state_mgr)
        ws_hub.record_agent_kill(agent_id, nickname or "其他人")
        await ws_hub.send_to(
            ws, {"type": "toast", "message": f"Agent {agent_name} 已终止"}
        )
    elif action == "restart":
        agent_name = agent.name
        await _kill_agent(agent_id, state_mgr)
        ws_hub.record_agent_kill(agent_id, nickname or "其他人")
        logger.info(
            "Restart requested for agent %s (external process management required)",
            agent_id,
        )
        await ws_hub.send_to(
            ws, {"type": "toast", "message": f"Agent {agent_name} 重启请求已发送"}
        )
    else:
        await ws_hub.send_to(
            ws, {"type": "toast", "message": f"未知操作: {action}"}
        )


async def _kill_agent(agent_id: str, state_mgr):
    """Kill an agent: set DESPAWNING, broadcast update, remove, broadcast remove."""
    agent = state_mgr.agents.get(agent_id)
    if not agent:
        return

    agent.status = AgentStatus.DESPAWNING
    await state_mgr._broadcast_update(agent_id)

    # Clean up pending permissions for this agent
    for perm_id in list(state_mgr.pending_permissions.keys()):
        perm = state_mgr.pending_permissions.get(perm_id)
        if perm and perm.agent_id == agent_id:
            state_mgr.pending_permissions.pop(perm_id, None)

    state_mgr.agents.pop(agent_id, None)

    await state_mgr._broadcast_remove(agent_id)
    await state_mgr._update_agent_count()
    await state_mgr._schedule_session_close_if_empty()

    logger.info("Agent %s killed", agent_id)
