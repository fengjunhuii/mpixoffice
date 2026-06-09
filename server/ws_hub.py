import asyncio
import json
import logging
import time
from typing import Optional, Set

from aiohttp import web, WSMsgType

logger = logging.getLogger(__name__)

HEARTBEAT_INTERVAL = 15
HEARTBEAT_TIMEOUT = 45


class WebSocketHub:
    def __init__(self):
        self.clients: Set[web.WebSocketResponse] = set()
        self._nicknames: dict[web.WebSocketResponse, str] = {}
        self._last_heartbeat: dict[web.WebSocketResponse, float] = {}
        self._agent_owners: dict[str, str] = {}
        self._replay_status: dict[str, bool] = {}
        self._user_palettes: dict[str, int] = {}  # US-028: nickname → paletteId
        self._heartbeat_task: Optional[asyncio.Task] = None
        self._cleanup_task: Optional[asyncio.Task] = None
        # US-033: layout versioning for conflict detection
        self._layout_version: int = 1
        self._layout_modified_by: str = ""
        # US-033: track last agent kill info for conflict messages
        self._last_agent_kill: dict[str, str] = {}  # agent_id → killer nickname

    def start_heartbeat(self):
        self._heartbeat_task = asyncio.ensure_future(self._heartbeat_loop())
        self._cleanup_task = asyncio.ensure_future(self._cleanup_loop())

    def stop_heartbeat(self):
        for task in (self._heartbeat_task, self._cleanup_task):
            if task and not task.done():
                task.cancel()
        self._heartbeat_task = None
        self._cleanup_task = None

    def add_client(self, ws: web.WebSocketResponse, nickname: str = ""):
        self.clients.add(ws)
        self._last_heartbeat[ws] = time.time()
        if nickname:
            self._nicknames[ws] = nickname
        logger.info("WebSocket client connected. Total: %d", len(self.clients))

    def remove_client(self, ws: web.WebSocketResponse):
        nickname = self._nicknames.get(ws, "")
        self.clients.discard(ws)
        self._nicknames.pop(ws, None)
        self._last_heartbeat.pop(ws, None)
        if nickname:
            self._replay_status.pop(nickname, None)
            self._user_palettes.pop(nickname, None)
        logger.info("WebSocket client disconnected. Total: %d", len(self.clients))
        return nickname

    def set_nickname(self, ws: web.WebSocketResponse, nickname: str, palette_id: int = 0):
        self._nicknames[ws] = nickname
        if nickname:
            self._user_palettes[nickname] = palette_id

    def get_nickname(self, ws: web.WebSocketResponse) -> str:
        return self._nicknames.get(ws, "")

    def get_all_nicknames(self) -> list[str]:
        """Return list of all connected client nicknames (non-empty only)."""
        return [nick for nick in self._nicknames.values() if nick]

    def get_user_palette(self, nickname: str) -> int:
        """US-028: Get palette ID for a user."""
        return self._user_palettes.get(nickname, 0)

    def update_heartbeat(self, ws: web.WebSocketResponse):
        self._last_heartbeat[ws] = time.time()

    def set_agent_owner(self, agent_id: str, nickname: str):
        if agent_id not in self._agent_owners:
            self._agent_owners[agent_id] = nickname

    def get_agent_owner(self, agent_id: str) -> str:
        return self._agent_owners.get(agent_id, "")

    def remove_agent_owner(self, agent_id: str):
        self._agent_owners.pop(agent_id, None)

    def set_replay_status(self, nickname: str, is_replaying: bool):
        if nickname:
            self._replay_status[nickname] = is_replaying

    def get_layout_version(self) -> int:
        """US-033: Get current server layout version."""
        return self._layout_version

    def increment_layout_version(self, modified_by: str = "") -> int:
        """US-033: Increment layout version and return new version."""
        self._layout_version += 1
        self._layout_modified_by = modified_by
        return self._layout_version

    def get_layout_modified_by(self) -> str:
        """US-033: Get nickname of last layout modifier."""
        return self._layout_modified_by

    def record_agent_kill(self, agent_id: str, killer_nickname: str):
        """US-033: Record who killed an agent for conflict messages."""
        self._last_agent_kill[agent_id] = killer_nickname

    def get_agent_killer(self, agent_id: str) -> str:
        """US-033: Get nickname of who killed an agent."""
        return self._last_agent_kill.get(agent_id, "其他人")

    def get_online_info(self) -> list[dict]:
        """Return list of online users with replay status and palette."""
        result = []
        for nick in self._nicknames.values():
            if nick:
                result.append({
                    "nickname": nick,
                    "isReplaying": self._replay_status.get(nick, False),
                    "paletteId": self._user_palettes.get(nick, 0),
                })
        return result

    async def broadcast(self, message: dict):
        if not self.clients:
            return
        data = json.dumps(message)
        disconnected = set()
        for ws in self.clients:
            try:
                await ws.send_str(data)
            except Exception:
                disconnected.add(ws)
        for ws in disconnected:
            self.clients.discard(ws)
            self._nicknames.pop(ws, None)
            self._last_heartbeat.pop(ws, None)

    async def send_to(self, ws: web.WebSocketResponse, message: dict):
        try:
            await ws.send_str(json.dumps(message))
        except Exception:
            self.remove_client(ws)

    async def send_to_owner(self, owner_nickname: str, message: dict):
        """Send a message only to clients with the matching nickname."""
        data = json.dumps(message)
        for ws, nick in list(self._nicknames.items()):
            if nick == owner_nickname and ws in self.clients:
                try:
                    await ws.send_str(data)
                except Exception:
                    self.remove_client(ws)

    async def _heartbeat_loop(self):
        """Send heartbeat to all clients every 15 seconds."""
        while True:
            await asyncio.sleep(HEARTBEAT_INTERVAL)
            if not self.clients:
                continue
            from datetime import datetime
            await self.broadcast({
                "type": "heartbeat",
                "timestamp": datetime.now().isoformat(),
            })

    async def _cleanup_loop(self):
        """Remove connections with no heartbeat for 45+ seconds."""
        while True:
            await asyncio.sleep(HEARTBEAT_INTERVAL)
            now = time.time()
            stale = [
                ws for ws, ts in list(self._last_heartbeat.items())
                if now - ts >= HEARTBEAT_TIMEOUT
            ]
            for ws in stale:
                nickname = self.remove_client(ws)
                if nickname:
                    await self.broadcast({
                        "type": "userLeave",
                        "nickname": nickname,
                    })
            if stale:
                await self.broadcast({
                    "type": "onlineUsers",
                    "nicknames": self.get_all_nicknames(),
                    "users": self.get_online_info(),
                })
