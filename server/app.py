import asyncio
import logging
import os
import traceback

from aiohttp import web

from .routes import setup_routes
from .state import AgentStateManager
from .watcher import JSONLWatcher, EVENT_CREATED, EVENT_DELETED, EVENT_MODIFIED
from .ws_hub import WebSocketHub

logger = logging.getLogger(__name__)


@web.middleware
async def error_middleware(request: web.Request, handler):
    """Global error middleware — catches unhandled exceptions, returns JSON error."""
    try:
        return await handler(request)
    except web.HTTPException:
        raise
    except Exception as e:
        logger.error("Unhandled error on %s %s: %s\n%s", request.method, request.path, e, traceback.format_exc())
        return web.json_response({"error": "Internal server error"}, status=500)


async def _watcher_consumer(app: web.Application):
    """Background task that reads watcher events and routes to state manager."""
    watcher: JSONLWatcher = app["watcher"]
    state_mgr: AgentStateManager = app["state_mgr"]
    queue = watcher.event_queue
    while True:
        try:
            event = await queue.get()
            if event.event_type == EVENT_CREATED:
                logger.info("New JSONL session detected: %s", event.file_path)
                await state_mgr.handle_file_created(event.file_path)
            elif event.event_type == EVENT_MODIFIED:
                await state_mgr.handle_file_modified(event.file_path)
            elif event.event_type == EVENT_DELETED:
                logger.info("JSONL session removed: %s", event.file_path)
                await state_mgr.handle_file_deleted(event.file_path)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.error("Error in watcher consumer: %s", e, exc_info=True)


async def _start_watcher(app: web.Application):
    """on_startup hook — start the JSONL file watcher and state manager."""
    watcher = JSONLWatcher()
    app["watcher"] = watcher
    state_mgr = AgentStateManager(app["ws_hub"], app["config"])
    app["state_mgr"] = state_mgr
    watch_path = app["config"].get("watch", {}).get("path", "~/.claude/projects")
    watcher.start(watch_path)
    state_mgr.start_background_tasks()
    app["_watcher_task"] = asyncio.ensure_future(_watcher_consumer(app))


async def _stop_watcher(app: web.Application):
    """on_cleanup hook — stop the watcher and state manager."""
    task: asyncio.Task = app.get("_watcher_task")
    if task and not task.done():
        task.cancel()
    state_mgr: AgentStateManager = app.get("state_mgr")
    if state_mgr:
        state_mgr.stop_background_tasks()
    watcher: JSONLWatcher = app.get("watcher")
    if watcher:
        watcher.stop()


def create_app(config: dict) -> web.Application:
    app = web.Application(middlewares=[error_middleware])

    # Resolve paths relative to project root
    project_root = config.get("project_root", os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    web_dir = os.path.join(project_root, "web")
    layouts_dir = os.path.join(project_root, "layouts")

    # Store shared state
    ws_hub = WebSocketHub()
    app["ws_hub"] = ws_hub
    app["web_dir"] = web_dir
    app["layouts_dir"] = layouts_dir
    app["agents"] = {}
    app["config"] = config

    # Setup routes
    setup_routes(app, ws_hub)

    # Watcher lifecycle
    app.on_startup.append(_start_watcher)
    app.on_cleanup.append(_stop_watcher)

    logger.info("Application created. Web dir: %s, Layouts dir: %s", web_dir, layouts_dir)
    return app
