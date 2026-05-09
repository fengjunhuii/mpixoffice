# Contributing to Pixel Office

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

- **Python**: Follow PEP 8
- **JavaScript**: 2-space indentation, semicolons
- Keep the zero-dependency philosophy — no Node.js, no npm, no build steps

## Architecture

```
server/        → Python backend (aiohttp + watchdog)
web/           → Frontend (vanilla HTML + Canvas 2D + JS)
layouts/       → Office layout JSON files
docs/          → Documentation and screenshots
tests/         → pytest unit tests
```

### Key Principles

- **No Node.js** — Backend is pure Python, frontend is vanilla HTML/CSS/JS
- **No build step** — Everything runs directly in the browser
- **Minimal dependencies** — Only aiohttp, watchdog, and PyYAML

## Questions?

Feel free to open an issue for any questions or suggestions.
