# Pixel Office

![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-blue.svg)
![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)
![Zero Node.js](https://img.shields.io/badge/zero-Node.js-brightgreen.svg)

A real-time pixel-art office visualization for monitoring Claude Code agents. Watch your AI agents work in a cozy pixel office — no Node.js, no build steps, just Python.

![Pixel Office Screenshot](docs/screenshot.png)

## Features

- **Real-time monitoring** — Watches Claude Code `.jsonl` session files and visualizes agent activity live
- **Pixel-art office** — Canvas 2D rendered office with animated pixel characters
- **Agent states** — Visual feedback for working, typing, searching, reading, executing, waiting for approval, idle, and despawning
- **Multi-agent support** — Multiple agents with parent-child relationship visualization
- **Layout editor** — Built-in office editor with walls, floors, furniture, and workstations
- **Sound effects** — Synthesized audio cues using Web Audio API (no external files)
- **Zero Node.js** — Pure Python backend + vanilla HTML/CSS/JS frontend

## Quick Start

### Requirements

- Python 3.10+

### Install & Run

```bash
pip install -r requirements.txt
python start.py
```

The browser opens automatically at `http://localhost:8765`.

Press `Ctrl+C` to stop.

## Configuration

Edit `config.yaml`:

```yaml
server:
  host: "localhost"          # 0.0.0.0 for LAN access
  port: 8765

watch:
  path: "~/.claude/projects" # Claude Code session directory

timeouts:
  idle_timeout: 30           # seconds before agent goes idle
  session_timeout: 600       # seconds before agent despawns
```

| Option | Default | Description |
|--------|---------|-------------|
| `server.host` | `localhost` | Listen address. Use `0.0.0.0` for LAN access |
| `server.port` | `8765` | Server port |
| `watch.path` | `~/.claude/projects` | Directory to watch for `.jsonl` session files |
| `timeouts.idle_timeout` | `30` | Seconds before an inactive agent goes idle |
| `timeouts.session_timeout` | `600` | Seconds before an inactive agent despawns |

## How It Works

```
Claude Code sessions → .jsonl files → watchdog → parse events → WebSocket → browser render
```

1. **File watcher** — `watchdog` recursively monitors `.jsonl` files in the configured path
2. **Event parser** — Extracts tool usage, messages, and permission requests from JSONL lines
3. **State manager** — Tracks agent lifecycle (spawn → work → idle → despawn)
4. **WebSocket** — Pushes state updates to all connected browser clients in real time
5. **Canvas renderer** — Draws the office scene with character animations, speech bubbles, and effects

## Agent States

| State | Color | Description |
|-------|-------|-------------|
| Spawning | Green pulse | Agent just created |
| Working | Green | Active and working |
| Writing | Blue | Writing code (bubble shows tool name) |
| Searching | Orange | Searching codebase |
| Reading | Purple | Reading files |
| Executing | Dark orange | Running terminal commands |
| Awaiting approval | Red pulse | Waiting for user authorization |
| Idle | Gray | Timed out, wandering around |
| Despawning | Red fast pulse | Session expired, despawn effect |

## Controls

| Input | Action |
|-------|--------|
| `E` | Toggle edit/view mode |
| `R` | Rotate furniture (edit mode) |
| `Delete` | Delete furniture under cursor |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / Redo |
| `Ctrl+Scroll` | Zoom (1x–10x) |
| `Middle-click drag` | Pan canvas |

## Project Structure

```
mpixoffice/
├── start.py               # Entry point
├── config.yaml            # Configuration
├── requirements.txt       # Dependencies
├── server/
│   ├── __init__.py        # Package init
│   ├── app.py             # Application factory & middleware
│   ├── routes.py          # HTTP/WebSocket routes
│   ├── ws_hub.py          # WebSocket broadcast hub
│   ├── state.py           # Agent state management
│   ├── parser.py          # JSONL event parser
│   ├── watcher.py         # File system watcher
│   └── types.py           # Data type definitions
├── web/
│   ├── index.html         # Main page (HTML + CSS + JS)
│   ├── css/
│   └── js/
│       ├── renderer.js    # Canvas rendering engine
│       ├── camera.js      # Viewport control
│       ├── character.js   # Character animations
│       ├── websocket.js   # WebSocket client
│       ├── pathfinding.js # A* pathfinding
│       ├── sprite-data.js # Sprite definitions
│       ├── sprite-cache.js # Sprite caching
│       ├── palettes.js    # Color palettes
│       ├── spawn-effect.js # Spawn/despawn effects
│       └── sound.js       # Audio synthesis
├── layouts/
│   └── default.json       # Default office layout (30×16 grid)
├── docs/
│   ├── screenshot.png     # Project screenshot
│   └── USER_GUIDE.md      # Detailed user guide (Chinese)
└── tests/                 # 69 unit tests
    ├── test_parser.py
    ├── test_state.py
    ├── test_multi_agent.py
    └── test_error_handling.py
```

## Running Tests

```bash
python -m pytest tests/ -v
```

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend | Python 3.10+, aiohttp, watchdog, PyYAML |
| Frontend | HTML5 Canvas 2D, vanilla JavaScript |
| Communication | WebSocket (aiohttp) |
| Audio | Web Audio API (synthesized) |
| Testing | pytest, pytest-asyncio |

## Documentation

- [User Guide](docs/USER_GUIDE.md) — Detailed guide with configuration, controls, layout system, and WebSocket protocol (Chinese)
- [Contributing](CONTRIBUTING.md) — Development setup and contribution guidelines

## License

[MIT](LICENSE)
