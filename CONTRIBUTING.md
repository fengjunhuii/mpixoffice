# Contributing to PixOffice 2.0

Thank you for your interest in contributing! This guide will help you get started.

## Development Setup

### Prerequisites

- Python 3.10+
- Git

### Setup

```bash
git clone https://github.com/fengjunhuii/mpixoffice.git
cd mpixoffice
pip install -r requirements.txt
```

### Run

```bash
python start.py
```

The browser opens at `http://localhost:8765`.

### Run Tests

```bash
python -m pytest tests/ -v
```

All tests should pass before submitting a PR.

## How to Contribute

### Bug Reports

1. Check if the issue already exists
2. Open a new issue with:
   - Steps to reproduce
   - Expected behavior
   - Actual behavior
   - Python version and OS

### Pull Requests

1. Fork the repository
2. Create a feature branch from `dev`:
   ```bash
   git checkout -b feature/your-feature dev
   ```
3. Make your changes
4. Ensure all tests pass:
   ```bash
   python -m pytest tests/ -v
   ```
5. Commit with conventional format:
   ```
   type(scope): description
   ```
   Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`
6. Push and create a PR targeting the `dev` branch

### Code Style

- **Python**: Follow PEP 8; use `ruff check .` for linting
- **JavaScript**: 2-space indentation, semicolons; validate with `node -c <file>`
- Keep the zero-dependency philosophy — no Node.js, no npm, no build steps
- Chart.js is loaded via CDN, not bundled

## Architecture

```
server/        → Python backend (aiohttp + aiosqlite + watchdog)
  app.py       → Application factory, middleware, on_startup hooks
  routes.py    → HTTP/WebSocket routes + REST API endpoints
  ws_hub.py    → WebSocket hub (broadcast, heartbeat, nicknames, layout versioning)
  state.py     → Agent state management (lifecycle, idle/zombie detection)
  db.py        → SQLite persistence layer with migration framework
  parser.py    → JSONL event parser
  watcher.py   → File system watcher (watchdog)
  types.py     → Data type definitions
  permission.py → Permission approval/rejection
  agent_control.py → Agent kill/restart operations
  logger.py    → Structured logging with file rotation
web/           → Frontend (vanilla HTML + Canvas 2D + JS)
  index.html   → Single-page application
  js/          → IIFE modules, zero build step
layouts/       → Office layout JSON files
migrations/    → SQL migration scripts
docs/          → Documentation and screenshots
tests/         → pytest unit tests
data/          → Runtime SQLite database (gitignored)
logs/          → Server logs (gitignored)
```

### Data Flow

```
Claude Code → .jsonl → watcher → parser → state manager → WebSocket hub → browser
                                                         ↕
                                                   SQLite (db.py)
                                                         ↕
                                                   REST API (routes.py)
```

### Component Initialization Order

`app.py` `on_startup` hook initializes in order:
1. `DatabaseManager` — SQLite connection + migrations
2. `setup_logging()` — Structured log handlers
3. `JSONLWatcher` — File system monitoring
4. `AgentStateManager` — Agent lifecycle management
5. `WebSocketHub` — Starts heartbeat + cleanup tasks
6. Watcher consumer background task

Components share state through the `app` dict: `app['db_mgr']`, `app['ws_hub']`, `app['state_mgr']`, `app['config']`.

### Key Principles

- **No Node.js** — Backend is pure Python, frontend is vanilla HTML/CSS/JS
- **No build step** — Everything runs directly in the browser
- **Minimal dependencies** — Only aiohttp, aiosqlite, watchdog, and PyYAML
- **Structured logging** — Use `logging.getLogger(__name__)` and the project log format
- **Async-first** — All I/O operations use `async/await` with aiohttp and aiosqlite

## Questions?

Feel free to open an issue for any questions or suggestions.
