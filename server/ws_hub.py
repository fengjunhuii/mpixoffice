import asyncio
import json
import logging
from typing import Set

from aiohttp import web, WSMsgType

logger = logging.getLogger(__name__)


class WebSocketHub:
    def __init__(self):
        self.clients: Set[web.WebSocketResponse] = set()

    def add_client(self, ws: web.WebSocketResponse):
        self.clients.add(ws)
        logger.info("WebSocket client connected. Total: %d", len(self.clients))

    def remove_client(self, ws: web.WebSocketResponse):
        self.clients.discard(ws)
        logger.info("WebSocket client disconnected. Total: %d", len(self.clients))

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

    async def send_to(self, ws: web.WebSocketResponse, message: dict):
        try:
            await ws.send_str(json.dumps(message))
        except Exception:
            self.remove_client(ws)
