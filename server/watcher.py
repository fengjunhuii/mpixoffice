"""JSONL file watcher — monitors ~/.claude/projects/**/*.jsonl for Claude Code sessions."""

import asyncio
import logging
import os
from pathlib import Path

from watchdog.events import FileSystemEventHandler, FileCreatedEvent, FileModifiedEvent, FileDeletedEvent
from watchdog.observers import Observer

logger = logging.getLogger(__name__)

# Event types pushed to the async queue
EVENT_CREATED = "created"
EVENT_MODIFIED = "modified"
EVENT_DELETED = "deleted"


class JSONLWatchEvent:
    __slots__ = ("event_type", "file_path")

    def __init__(self, event_type: str, file_path: str):
        self.event_type = event_type
        self.file_path = file_path


class JSONLFileHandler(FileSystemEventHandler):
    """watchdog handler that only reacts to .jsonl files."""

    def __init__(self, loop: asyncio.AbstractEventLoop, queue: asyncio.Queue):
        super().__init__()
        self._loop = loop
        self._queue = queue

    def _push(self, event_type: str, src_path: str):
        if not src_path.endswith(".jsonl"):
            return
        # watchdog runs in a thread — use thread-safe put
        event = JSONLWatchEvent(event_type, src_path)
        self._loop.call_soon_threadsafe(self._queue.put_nowait, event)
        logger.debug("Watch event: %s %s", event_type, src_path)

    def on_created(self, event):
        if not event.is_directory:
            self._push(EVENT_CREATED, event.src_path)

    def on_modified(self, event):
        if not event.is_directory:
            self._push(EVENT_MODIFIED, event.src_path)

    def on_deleted(self, event):
        if not event.is_directory:
            self._push(EVENT_DELETED, event.src_path)


class JSONLWatcher:
    """Manages the watchdog observer for a single watch path."""

    def __init__(self):
        self._observer: Observer | None = None
        self._event_queue: asyncio.Queue[JSONLWatchEvent] = asyncio.Queue()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._started = False

    @property
    def event_queue(self) -> asyncio.Queue[JSONLWatchEvent]:
        return self._event_queue

    def start(self, watch_path: str):
        """Start watching *watch_path* recursively for .jsonl changes."""
        expanded = os.path.expanduser(watch_path)
        path = Path(expanded)

        if not path.exists():
            logger.info("Watch path %s does not exist — will wait for it to appear", watch_path)
            # Don't start observer on non-existent path; poll instead
            self._schedule_poll(watch_path, path)
            return

        self._loop = asyncio.get_running_loop()
        handler = JSONLFileHandler(self._loop, self._event_queue)
        self._observer = Observer()
        self._observer.schedule(handler, str(path), recursive=True)
        self._observer.daemon = True
        self._observer.start()
        self._started = True
        logger.info("Watching %s for .jsonl files", path)

    def stop(self):
        if self._observer is not None:
            self._observer.stop()
            self._observer.join(timeout=3)
            self._observer = None
        self._started = False
        logger.info("File watcher stopped")

    # ---- fallback polling for non-existent path ----

    def _schedule_poll(self, watch_path: str, path: Path):
        """Periodically check if the watch path has appeared."""
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return

        async def _poll():
            while not self._started:
                if path.exists():
                    logger.info("Watch path appeared: %s", path)
                    self.start(watch_path)
                    return
                await asyncio.sleep(5)

        loop.create_task(_poll())
