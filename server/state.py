"""Agent state management — tracks lifecycle and broadcasts changes via WebSocket."""

import asyncio
import logging
import os
import time
from datetime import datetime
from typing import Optional

from .db import DatabaseManager
from .parser import (
    parse_line,
    ParsedEvent,
    last_parsed_position,
    EVENT_TOOL_START,
    EVENT_TOOL_DONE,
    EVENT_MESSAGE,
    EVENT_PERMISSION,
    EVENT_SUBAGENT_START,
    EVENT_SUBAGENT_END,
)
from .types import Agent, AgentStatus, PermissionRequest
from .ws_hub import WebSocketHub

logger = logging.getLogger(__name__)

# Storage truncation limits
MAX_TOOL_INPUT_STORAGE = 500
MAX_TEXT_STORAGE = 200
MAX_BUFFER_SIZE = 500
BUFFER_FLUSH_INTERVAL = 30  # seconds

# Tool name → AgentStatus mapping
TOOL_STATUS_MAP = {
    "Edit": AgentStatus.TYPING,
    "Write": AgentStatus.TYPING,
    "create": AgentStatus.TYPING,
    "insert": AgentStatus.TYPING,
    "Grep": AgentStatus.SEARCHING,
    "Glob": AgentStatus.SEARCHING,
    "GlobTool": AgentStatus.SEARCHING,
    "Search": AgentStatus.SEARCHING,
    "WebSearch": AgentStatus.SEARCHING,
    "Read": AgentStatus.READING,
    "Bash": AgentStatus.RUNNING_COMMAND,
    "Task": AgentStatus.RUNNING_COMMAND,
}

DEFAULT_CHECK_INTERVAL = 5  # seconds between idle/timeout checks


class AgentStateManager:
    """Manages agent lifecycle state machine and broadcasts state changes."""

    def __init__(self, ws_hub: WebSocketHub, config: dict, db: Optional[DatabaseManager] = None, check_interval: float = DEFAULT_CHECK_INTERVAL):
        self.ws_hub = ws_hub
        self.config = config
        self.db = db
        self.agents: dict[str, Agent] = {}
        self._check_interval = check_interval

        # Per-file seek positions for incremental reading
        self._file_positions: dict[str, int] = {}

        # Track pending sub-agent spawns: agent_id → description
        self._pending_subagents: dict[str, str] = {}

        # Map session_id → agent_id for sub-agent linking
        self._session_map: dict[str, str] = {}

        # Event write buffer for retry on DB failure
        self._event_buffer: list[dict] = []

        # Pending permission requests: request_id → PermissionRequest
        self.pending_permissions: dict[str, PermissionRequest] = {}

        # Session tracking
        self._current_session_id: Optional[str] = None
        self._session_close_task: Optional[asyncio.Task] = None
        self._session_idle_task: Optional[asyncio.Task] = None

        # Timeout config
        timeouts = config.get("timeouts", {})
        agents_config = config.get("agents", {})
        self.idle_timeout = timeouts.get("idle_timeout", 30)
        self.session_timeout = timeouts.get("session_timeout", 600)
        self.zombie_timeout_minutes = agents_config.get("zombie_timeout_minutes", 10)
        self.agent_idle_timeout_minutes = agents_config.get("idle_timeout_minutes", 5)
        self.session_idle_close_minutes = agents_config.get("session_idle_close_minutes", 30)

        # Background tasks
        self._idle_task: Optional[asyncio.Task] = None
        self._timeout_task: Optional[asyncio.Task] = None
        self._buffer_task: Optional[asyncio.Task] = None
        self._permission_task: Optional[asyncio.Task] = None
        self._zombie_task: Optional[asyncio.Task] = None

    def start_background_tasks(self):
        self._idle_task = asyncio.ensure_future(self._check_idle_loop())
        self._timeout_task = asyncio.ensure_future(self._check_timeout_loop())
        self._buffer_task = asyncio.ensure_future(self._flush_buffer_loop())
        self._session_idle_task = asyncio.ensure_future(self._check_session_idle_loop())
        self._permission_task = asyncio.ensure_future(self._check_permission_expiry_loop())
        self._zombie_task = asyncio.ensure_future(self._check_zombie_loop())

    def stop_background_tasks(self):
        for task in (self._idle_task, self._timeout_task, self._buffer_task, self._session_idle_task, self._permission_task, self._zombie_task):
            if task and not task.done():
                task.cancel()
        self._idle_task = None
        self._timeout_task = None
        self._buffer_task = None
        self._session_idle_task = None
        self._permission_task = None
        self._zombie_task = None

    # --- Agent lifecycle ---

    async def handle_file_created(self, file_path: str):
        """New JSONL file detected — create agent in Spawning state."""
        agent_id = _path_to_agent_id(file_path)
        if agent_id in self.agents:
            logger.warning("Agent %s already exists, skipping creation", agent_id)
            return

        # Check if this could be a sub-agent of an existing agent
        parent_id = self._find_parent_agent(agent_id)

        agent = Agent(
            id=agent_id,
            name=_extract_agent_name(file_path),
            session=agent_id,
            status=AgentStatus.SPAWNING,
            last_activity=time.time(),
            parent_id=parent_id,
        )
        self.agents[agent_id] = agent
        self._file_positions[file_path] = 0
        # Assign owner: first connected user with a nickname
        owner_nicks = self.ws_hub.get_all_nicknames()
        if owner_nicks:
            agent.owner = owner_nicks[0]
            self.ws_hub.set_agent_owner(agent_id, agent.owner)
            agent.palette_id = self.ws_hub.get_user_palette(agent.owner)
        if parent_id:
            logger.info("Sub-agent created: %s (parent: %s) from %s", agent_id, parent_id, file_path)
        else:
            logger.info("Agent created: %s (Spawning) from %s", agent_id, file_path)
        await self._ensure_session()
        await self._broadcast_update(agent_id)
        await self._update_agent_count()

    async def handle_file_modified(self, file_path: str):
        """JSONL file modified — read new lines, parse and process."""
        agent_id = _path_to_agent_id(file_path)
        if agent_id not in self.agents:
            await self.handle_file_created(file_path)

        agent = self.agents.get(agent_id)
        if not agent:
            return

        for event in _read_new_events(file_path, self._file_positions):
            await self._process_event(agent, event)

    async def handle_file_deleted(self, file_path: str):
        """JSONL file deleted — despawn agent."""
        agent_id = _path_to_agent_id(file_path)
        agent = self.agents.get(agent_id)
        if not agent:
            return

        agent.status = AgentStatus.DESPAWNING
        await self._broadcast_update(agent_id)

        self.agents.pop(agent_id, None)
        self._file_positions.pop(file_path, None)
        self.ws_hub.remove_agent_owner(agent_id)
        logger.info("Agent despawned: %s", agent_id)
        await self._broadcast_remove(agent_id)
        await self.ws_hub.broadcast({
            "type": "toast",
            "message": f"Agent {agent.name} 已断连",
            "toastType": "warning",
        })
        await self._update_agent_count()
        await self._schedule_session_close_if_empty()

    def _find_parent_agent(self, new_agent_id: str) -> Optional[str]:
        """Find a parent agent that has a pending sub-agent spawn.

        Uses the pending subagents dict — if an existing agent recently used
        the Agent tool, the new agent is likely its child.
        """
        if not self._pending_subagents:
            return None
        # Return the first agent with a pending sub-agent
        for parent_id in self._pending_subagents:
            if parent_id in self.agents:
                return parent_id
        return None

    # --- Event processing ---

    async def _process_event(self, agent: Agent, event: ParsedEvent):
        now = time.time()
        agent.last_activity = now

        # Extract model from any assistant event
        if event.model and not agent.model:
            agent.model = event.model

        # Track session_id
        if event.session_id:
            self._session_map[event.session_id] = agent.id

        if event.event_type == EVENT_TOOL_START:
            agent.status = TOOL_STATUS_MAP.get(event.tool_name, AgentStatus.WORKING)
            agent.tool = event.tool_name
        elif event.event_type == EVENT_TOOL_DONE:
            # If the Agent tool just finished, clear pending sub-agent
            if agent.tool == "Agent":
                self._pending_subagents.pop(agent.id, None)
            agent.status = AgentStatus.WORKING
            agent.tool = None
        elif event.event_type == EVENT_MESSAGE:
            agent.status = AgentStatus.WORKING
            if event.text:
                agent.last_message = event.text
        elif event.event_type == EVENT_PERMISSION:
            agent.status = AgentStatus.WAITING_PERMISSION
            # Mark any existing pending permission for same agent as superseded
            for perm in self.pending_permissions.values():
                if perm.agent_id == agent.id and perm.status == "pending":
                    perm.status = "superseded"
                    logger.info("Permission %s superseded for agent %s", perm.request_id, agent.id)
            # Create new permission request
            request_id = f"perm-{agent.id}-{int(now * 1000)}"
            timestamp = event.timestamp or datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
            perm = PermissionRequest(
                request_id=request_id,
                agent_id=agent.id,
                tool_name=agent.tool or "",
                tool_input=event.tool_input or "",
                timestamp=timestamp,
                status="pending",
            )
            self.pending_permissions[request_id] = perm
        elif event.event_type == EVENT_SUBAGENT_START:
            desc = event.tool_input or "Sub-agent task"
            self._pending_subagents[agent.id] = desc
            logger.info("Agent %s spawning sub-agent: %s", agent.id, desc)
        elif event.event_type == EVENT_SUBAGENT_END:
            self._pending_subagents.pop(agent.id, None)

        await self._persist_event(agent, event)
        await self._ensure_session()
        # Broadcast permission request if this was a permission event
        if event.event_type == EVENT_PERMISSION:
            await self.ws_hub.broadcast({
                "type": "permissionRequest",
                "requestId": perm.request_id,
                "agentId": agent.id,
                "toolName": perm.tool_name,
                "toolInput": perm.tool_input,
                "timestamp": perm.timestamp,
            })
        await self._broadcast_update(agent.id)

    # --- Event persistence ---

    async def _persist_event(self, agent: Agent, event: ParsedEvent):
        """Try to persist an event to SQLite; buffer on failure."""
        if not self.db:
            return

        tool_input = event.tool_input
        if tool_input and len(tool_input) > MAX_TOOL_INPUT_STORAGE:
            tool_input = tool_input[:MAX_TOOL_INPUT_STORAGE] + "..."

        text = event.text
        if text and len(text) > MAX_TEXT_STORAGE:
            text = text[:MAX_TEXT_STORAGE] + "..."

        session_id = self._current_session_id or event.session_id or agent.session

        try:
            await self.db.insert_event(
                session_id=session_id,
                agent_id=agent.id,
                event_type=event.event_type,
                tool_name=event.tool_name,
                tool_input=tool_input,
                text=text,
                model=event.model,
                timestamp=event.timestamp,
            )
        except Exception as e:
            logger.error("Failed to persist event for agent %s: %s", agent.id, e)
            self._event_buffer.append({
                "session_id": session_id,
                "agent_id": agent.id,
                "event_type": event.event_type,
                "tool_name": event.tool_name,
                "tool_input": tool_input,
                "text": text,
                "model": event.model,
                "timestamp": event.timestamp,
            })
            if len(self._event_buffer) > MAX_BUFFER_SIZE:
                dropped = len(self._event_buffer) - MAX_BUFFER_SIZE
                self._event_buffer = self._event_buffer[-MAX_BUFFER_SIZE:]
                logger.warning("Event buffer overflow: dropped %d oldest events", dropped)
                await self.ws_hub.broadcast({
                    "type": "dbWriteError",
                    "message": "数据库写入缓冲区溢出，部分历史事件丢失",
                })

    async def _flush_buffer_loop(self):
        """Periodically retry buffered event writes."""
        while True:
            await asyncio.sleep(BUFFER_FLUSH_INTERVAL)
            if not self._event_buffer or not self.db:
                continue
            remaining = list(self._event_buffer)
            self._event_buffer.clear()
            for evt in remaining:
                try:
                    await self.db.insert_event(**evt)
                except Exception as e:
                    logger.error("Buffer flush failed for event: %s", e)
                    self._event_buffer.append(evt)
                    if len(self._event_buffer) > MAX_BUFFER_SIZE:
                        dropped = len(self._event_buffer) - MAX_BUFFER_SIZE
                        self._event_buffer = self._event_buffer[-MAX_BUFFER_SIZE:]
                        logger.warning("Event buffer overflow during flush: dropped %d", dropped)
                        await self.ws_hub.broadcast({
                            "type": "dbWriteError",
                            "message": "数据库写入缓冲区溢出，部分历史事件丢失",
                        })

    # --- Session lifecycle ---

    async def _ensure_session(self) -> None:
        """Create a new session if none is active."""
        if self._current_session_id or not self.db:
            return
        session_id = f"sess-{datetime.now().strftime('%Y%m%d_%H%M%S')}"
        await self.db.create_session(session_id)
        self._current_session_id = session_id

    async def _update_agent_count(self) -> None:
        """Update agent_count in the sessions table."""
        if not self.db or not self._current_session_id:
            return
        await self.db.update_session_agent_count(self._current_session_id, len(self.agents))

    async def _schedule_session_close_if_empty(self) -> None:
        """Schedule session close after idle minutes if no agents remain."""
        if self.agents or not self._current_session_id:
            return
        if self._session_close_task and not self._session_close_task.done():
            self._session_close_task.cancel()
        self._session_close_task = asyncio.ensure_future(self._close_session_after_idle())

    async def _close_session_after_idle(self) -> None:
        """Wait session_idle_close_minutes then close the current session."""
        await asyncio.sleep(self.session_idle_close_minutes * 60)
        if self.agents or not self._current_session_id or not self.db:
            return
        await self.db.close_session(self._current_session_id)
        logger.info("Session %s closed after %d min idle", self._current_session_id, self.session_idle_close_minutes)
        self._current_session_id = None

    async def _check_session_idle_loop(self) -> None:
        """Background task: check for idle sessions every 5 minutes."""
        while True:
            await asyncio.sleep(300)
            if not self.db:
                continue
            try:
                active = await self.db.get_active_sessions()
                for session in active:
                    if session["session_id"] == self._current_session_id:
                        continue
                    await self.db.close_session(session["session_id"])
                    logger.info("Closed stale session: %s", session["session_id"])
            except Exception as e:
                logger.error("Session idle check failed: %s", e)

    async def close_active_session(self) -> None:
        """Close the current active session (called on shutdown)."""
        if self._current_session_id and self.db:
            await self.db.close_session(self._current_session_id)
            logger.info("Closed active session on shutdown: %s", self._current_session_id)
            self._current_session_id = None
        if self._session_close_task and not self._session_close_task.done():
            self._session_close_task.cancel()

    # --- Background checks ---

    async def _check_idle_loop(self):
        while True:
            await asyncio.sleep(self._check_interval)
            now = time.time()
            for agent in list(self.agents.values()):
                if agent.status in (AgentStatus.SPAWNING, AgentStatus.IDLE, AgentStatus.DESPAWNING):
                    continue
                if now - agent.last_activity >= self.idle_timeout:
                    agent.status = AgentStatus.IDLE
                    agent.tool = None
                    logger.info("Agent %s went Idle", agent.id)
                    await self._broadcast_update(agent.id)

    async def _check_timeout_loop(self):
        while True:
            await asyncio.sleep(self._check_interval)
            now = time.time()
            for agent in list(self.agents.values()):
                if agent.status == AgentStatus.DESPAWNING:
                    continue
                if now - agent.last_activity >= self.session_timeout:
                    agent.status = AgentStatus.DESPAWNING
                    logger.info("Agent %s timed out (Despawning)", agent.id)
                    await self._broadcast_update(agent.id)

    async def _check_permission_expiry_loop(self):
        """Background task: expire pending permissions older than 60 seconds."""
        while True:
            await asyncio.sleep(10)
            now = time.time()
            for perm in list(self.pending_permissions.values()):
                if perm.status != "pending":
                    continue
                try:
                    perm_ts = datetime.fromisoformat(perm.timestamp).timestamp()
                except (ValueError, TypeError):
                    continue
                if now - perm_ts >= 60:
                    perm.status = "expired"
                    logger.info("Permission %s expired for agent %s", perm.request_id, perm.agent_id)
                    await self.ws_hub.broadcast({
                        "type": "permissionExpired",
                        "requestId": perm.request_id,
                        "agentId": perm.agent_id,
                    })

    # --- Zombie / external kill detection ---

    async def _check_zombie_loop(self):
        """Background task: scan for zombie agents every 60 seconds."""
        while True:
            await asyncio.sleep(60)
            now = time.time()
            for agent in list(self.agents.values()):
                if agent.status == AgentStatus.DESPAWNING:
                    continue
                if agent.is_zombie:
                    continue
                if now - agent.last_activity >= self.zombie_timeout_minutes * 60:
                    agent.is_zombie = True
                    logger.warning("Agent %s is now zombie (no activity for %d min)", agent.id, self.zombie_timeout_minutes)
                    await self.ws_hub.broadcast({
                        "type": "agentZombie",
                        "agentId": agent.id,
                    })
                    await self._broadcast_update(agent.id)

    async def check_external_kills(self) -> None:
        """Check if JSONL files for active agents still exist; despawn if not."""
        to_despawn = []
        for file_path in list(self._file_positions.keys()):
            agent_id = _path_to_agent_id(file_path)
            if agent_id not in self.agents:
                continue
            if not os.path.exists(file_path):
                to_despawn.append(file_path)
        for file_path in to_despawn:
            logger.warning("Agent JSONL file deleted externally: %s", file_path)
            await self.handle_file_deleted(file_path)

    # --- Broadcasting ---

    async def _broadcast_update(self, agent_id: str):
        agent = self.agents.get(agent_id)
        if not agent:
            return
        await self.ws_hub.broadcast({
            "type": "agentUpdate",
            "agent": _agent_to_dict(agent),
        })

    async def _broadcast_remove(self, agent_id: str):
        await self.ws_hub.broadcast({
            "type": "agentRemove",
            "agentId": agent_id,
        })


# --- Module-level helpers ---

def _path_to_agent_id(file_path: str) -> str:
    return os.path.splitext(os.path.basename(file_path))[0]


def _extract_agent_name(file_path: str) -> str:
    name = os.path.splitext(os.path.basename(file_path))[0]
    return name[:20]


def _agent_to_dict(agent: Agent) -> dict:
    d = {
        "id": agent.id,
        "name": agent.name,
        "status": agent.status.value,
        "model": agent.model,
        "tool": agent.tool,
        "lastMessage": agent.last_message,
        "position": list(agent.position),
        "facing": agent.facing,
        "paletteId": agent.palette_id,
        "owner": agent.owner,
        "isZombie": agent.is_zombie,
    }
    if agent.parent_id:
        d["parentId"] = agent.parent_id
    return d


def _read_new_events(file_path: str, positions: dict[str, int]) -> list[ParsedEvent]:
    """Read new lines from a JSONL file since last read position."""
    events: list[ParsedEvent] = []
    pos = positions.get(file_path, 0)

    try:
        file_size = os.path.getsize(file_path)
        if file_size < pos:
            pos = 0
            positions[file_path] = 0

        with open(file_path, "r", encoding="utf-8", errors="replace") as f:
            f.seek(pos)
            for line in f:
                parsed = parse_line(line)
                events.extend(parsed)
            new_pos = f.tell()
            positions[file_path] = new_pos
            last_parsed_position[file_path] = new_pos

    except OSError as e:
        logger.warning("Error reading %s: %s", file_path, e)

    return events
