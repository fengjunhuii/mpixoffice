"""Agent state management — tracks lifecycle and broadcasts changes via WebSocket."""

import asyncio
import logging
import os
import time
from typing import Optional

from .parser import (
    parse_line,
    ParsedEvent,
    EVENT_TOOL_START,
    EVENT_TOOL_DONE,
    EVENT_MESSAGE,
    EVENT_PERMISSION,
    EVENT_SUBAGENT_START,
    EVENT_SUBAGENT_END,
)
from .types import Agent, AgentStatus
from .ws_hub import WebSocketHub

logger = logging.getLogger(__name__)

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

    def __init__(self, ws_hub: WebSocketHub, config: dict, check_interval: float = DEFAULT_CHECK_INTERVAL):
        self.ws_hub = ws_hub
        self.config = config
        self.agents: dict[str, Agent] = {}
        self._check_interval = check_interval

        # Per-file seek positions for incremental reading
        self._file_positions: dict[str, int] = {}

        # Track pending sub-agent spawns: agent_id → description
        self._pending_subagents: dict[str, str] = {}

        # Map session_id → agent_id for sub-agent linking
        self._session_map: dict[str, str] = {}

        # Timeout config
        timeouts = config.get("timeouts", {})
        self.idle_timeout = timeouts.get("idle_timeout", 30)
        self.session_timeout = timeouts.get("session_timeout", 600)

        # Background tasks
        self._idle_task: Optional[asyncio.Task] = None
        self._timeout_task: Optional[asyncio.Task] = None

    def start_background_tasks(self):
        self._idle_task = asyncio.ensure_future(self._check_idle_loop())
        self._timeout_task = asyncio.ensure_future(self._check_timeout_loop())

    def stop_background_tasks(self):
        for task in (self._idle_task, self._timeout_task):
            if task and not task.done():
                task.cancel()
        self._idle_task = None
        self._timeout_task = None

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
        if parent_id:
            logger.info("Sub-agent created: %s (parent: %s) from %s", agent_id, parent_id, file_path)
        else:
            logger.info("Agent created: %s (Spawning) from %s", agent_id, file_path)
        await self._broadcast_update(agent_id)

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
        logger.info("Agent despawned: %s", agent_id)
        await self._broadcast_remove(agent_id)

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
        elif event.event_type == EVENT_SUBAGENT_START:
            desc = event.tool_input or "Sub-agent task"
            self._pending_subagents[agent.id] = desc
            logger.info("Agent %s spawning sub-agent: %s", agent.id, desc)
        elif event.event_type == EVENT_SUBAGENT_END:
            self._pending_subagents.pop(agent.id, None)

        await self._broadcast_update(agent.id)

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
            positions[file_path] = f.tell()

    except OSError as e:
        logger.warning("Error reading %s: %s", file_path, e)

    return events
