import asyncio
import logging
import os
import time
import traceback

from aiohttp import web

from .db import DatabaseManager
from .logger import setup_logging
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
    last_external_check = time.time()
    while True:
        try:
            try:
                event = await asyncio.wait_for(queue.get(), timeout=30)
            except asyncio.TimeoutError:
                # Periodic external kill check
                now = time.time()
                if now - last_external_check >= 60:
                    await state_mgr.check_external_kills()
                    last_external_check = now
                continue
            if event.event_type == EVENT_CREATED:
                logger.info("New JSONL session detected: %s", event.file_path)
                await state_mgr.handle_file_created(event.file_path)
            elif event.event_type == EVENT_MODIFIED:
                await state_mgr.handle_file_modified(event.file_path)
            elif event.event_type == EVENT_DELETED:
                logger.info("JSONL session removed: %s", event.file_path)
                await state_mgr.handle_file_deleted(event.file_path)
            # Increment heartbeat counter after successful event processing
            app["_parser_heartbeat"] = app.get("_parser_heartbeat", 0) + 1
            # Periodic external kill check after processing event
            now = time.time()
            if now - last_external_check >= 60:
                await state_mgr.check_external_kills()
                last_external_check = now
        except asyncio.CancelledError:
            raise
        except Exception as e:
            logger.error("Error in watcher consumer: %s", e, exc_info=True)
            # Still increment heartbeat so monitor knows consumer is alive
            app["_parser_heartbeat"] = app.get("_parser_heartbeat", 0) + 1


async def _parser_health_monitor(app: web.Application):
    """Background task that monitors parser health via heartbeat counter.

    If the heartbeat doesn't increment for 10 seconds, the parser is
    considered crashed and the watcher consumer is restarted.
    """
    while True:
        await asyncio.sleep(10)
        last_count = app.get("_parser_heartbeat", 0)
        await asyncio.sleep(10)
        current_count = app.get("_parser_heartbeat", 0)

        if current_count == last_count:
            # No heartbeat increment — parser is stuck or crashed
            logger.critical("Parser heartbeat stalled — restarting watcher consumer")

            ws_hub: WebSocketHub = app.get("ws_hub")
            if ws_hub:
                await ws_hub.broadcast({
                    "type": "parserError",
                    "message": "⚠ 事件解析器已重启，可能丢失少量事件",
                })

            # Cancel and restart the watcher consumer task
            old_task: asyncio.Task = app.get("_watcher_task")
            if old_task and not old_task.done():
                old_task.cancel()
                try:
                    await old_task
                except asyncio.CancelledError:
                    pass

            # Restore file positions from parser's last_parsed_position
            state_mgr: AgentStateManager = app.get("state_mgr")
            if state_mgr:
                from .parser import last_parsed_position
                for path, pos in last_parsed_position.items():
                    state_mgr._file_positions[path] = pos

            app["_parser_heartbeat"] = 0
            app["_watcher_task"] = asyncio.ensure_future(_watcher_consumer(app))
            logger.info("Watcher consumer restarted from last parsed positions")


async def _start_watcher(app: web.Application):
    """on_startup hook — initialize database, start the JSONL file watcher and state manager."""
    project_root = app["config"].get("project_root", "")
    db_config = app["config"].get("database", {})
    db_path = os.path.join(project_root, db_config.get("path", "data/pixoffice.db"))
    migrations_dir = os.path.join(project_root, "migrations")

    db_mgr = DatabaseManager(db_path, migrations_dir, db_config=db_config)
    await db_mgr.initialize()
    app["db_mgr"] = db_mgr

    # Auto-close orphaned sessions from previous runs
    orphaned = await db_mgr.close_orphaned_sessions()
    if orphaned:
        logger.info("Auto-closed %d orphaned sessions", orphaned)

    watcher = JSONLWatcher()
    app["watcher"] = watcher
    state_mgr = AgentStateManager(app["ws_hub"], app["config"], db=db_mgr)
    app["state_mgr"] = state_mgr
    watch_path = app["config"].get("watch", {}).get("path", "~/.claude/projects")
    watcher.start(watch_path)
    state_mgr.start_background_tasks()
    ws_hub: WebSocketHub = app["ws_hub"]
    ws_hub.start_heartbeat()
    app["_parser_heartbeat"] = 0
    app["_watcher_task"] = asyncio.ensure_future(_watcher_consumer(app))
    app["_parser_health_task"] = asyncio.ensure_future(_parser_health_monitor(app))


async def _stop_watcher(app: web.Application):
    """on_cleanup hook — stop the watcher, state manager, and close database."""
    health_task: asyncio.Task = app.get("_parser_health_task")
    if health_task and not health_task.done():
        health_task.cancel()
    task: asyncio.Task = app.get("_watcher_task")
    if task and not task.done():
        task.cancel()
    state_mgr: AgentStateManager = app.get("state_mgr")
    if state_mgr:
        await state_mgr.close_active_session()
        state_mgr.stop_background_tasks()
    ws_hub: WebSocketHub = app.get("ws_hub")
    if ws_hub:
        ws_hub.stop_heartbeat()
    watcher: JSONLWatcher = app.get("watcher")
    if watcher:
        watcher.stop()
    db_mgr: DatabaseManager = app.get("db_mgr")
    if db_mgr:
        await db_mgr.close_all_active_sessions()
        await db_mgr.close()


def create_app(config: dict) -> web.Application:
    # Initialize logging before anything else
    setup_logging(config)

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
    app["start_time"] = time.time()

    # Setup routes
    setup_routes(app, ws_hub)

    # Watcher lifecycle
    app.on_startup.append(_start_watcher)
    app.on_cleanup.append(_stop_watcher)

    logger.info("Application created. Web dir: %s, Layouts dir: %s", web_dir, layouts_dir)
    return app
