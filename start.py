#!/usr/bin/env python3
"""Pixel Office Python Standalone - One-click startup entry point."""

import asyncio
import logging
import os
import socket
import sys
import webbrowser

import yaml
from aiohttp import web

from server.app import create_app

CONFIG_DEFAULTS = {
    "server": {
        "host": "localhost",
        "port": 8765,
    },
    "watch": {
        "path": "~/.claude/projects",
    },
    "timeouts": {
        "idle_timeout": 30,
        "session_timeout": 600,
    },
}


def deep_merge(base: dict, override: dict) -> dict:
    result = base.copy()
    for key, value in override.items():
        if key in result and isinstance(result[key], dict) and isinstance(value, dict):
            result[key] = deep_merge(result[key], value)
        else:
            result[key] = value
    return result


def find_missing_keys(file_config: dict, defaults: dict, prefix: str = "") -> list:
    """Find keys present in defaults but missing from file_config."""
    missing = []
    for key, value in defaults.items():
        full_key = f"{prefix}.{key}" if prefix else key
        if key not in file_config:
            missing.append(full_key)
        elif isinstance(value, dict) and isinstance(file_config.get(key), dict):
            missing.extend(find_missing_keys(file_config[key], value, full_key))
    return missing


def load_config(config_path: str) -> dict:
    if os.path.exists(config_path):
        try:
            with open(config_path, "r", encoding="utf-8") as f:
                file_config = yaml.safe_load(f) or {}
            config = deep_merge(CONFIG_DEFAULTS, file_config)
            print(f"[Config] Loaded from {config_path}")
            missing = find_missing_keys(file_config, CONFIG_DEFAULTS)
            if missing:
                print(f"[Config] Using defaults for: {', '.join(missing)}")
            return config
        except Exception as e:
            print(f"[Config] Failed to load {config_path}: {e}")
            print("[Config] Using default values")
    else:
        print(f"[Config] {config_path} not found, using default values")
    return deep_merge(CONFIG_DEFAULTS, {})


def is_port_in_use(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(1)
        try:
            s.connect((host, port))
            return True
        except (ConnectionRefusedError, OSError):
            return False


def print_config(config: dict):
    server = config.get("server", {})
    watch = config.get("watch", {})
    timeouts = config.get("timeouts", {})
    print(f"  Host: {server.get('host', 'localhost')}")
    print(f"  Port: {server.get('port', 8765)}")
    print(f"  Watch path: {watch.get('path', '~/.claude/projects')}")
    print(f"  Idle timeout: {timeouts.get('idle_timeout', 30)}s")
    print(f"  Session timeout: {timeouts.get('session_timeout', 600)}s")


async def open_browser(url: str):
    await asyncio.sleep(0.5)
    print(f"\n[Server] Opening browser: {url}")
    webbrowser.open(url)


def main():
    project_root = os.path.dirname(os.path.abspath(__file__))
    config_path = os.path.join(project_root, "config.yaml")

    print("=" * 50)
    print("  Pixel Office - Python Standalone")
    print("=" * 50)

    config = load_config(config_path)
    config["project_root"] = project_root

    print("\n[Config] Active settings:")
    print_config(config)

    host = config["server"]["host"]
    port = config["server"]["port"]

    if is_port_in_use(host, port):
        print(f"\n[Error] Port {port} is already in use.")
        print(f"  Another instance may be running at http://{host}:{port}")
        print(f"  Change the port in config.yaml or stop the other process.")
        sys.exit(1)

    # Logging is configured in server.logger.setup_logging() after create_app().
    # Do NOT call logging.basicConfig() here — it would add a duplicate console handler.

    app = create_app(config)
    url = f"http://{host}:{port}"

    async def on_startup(app):
        asyncio.ensure_future(open_browser(url))

    app.on_startup.append(on_startup)

    try:
        print(f"\n[Server] Starting at {url}")
        print(f"[Server] Press Ctrl+C to stop\n")
        web.run_app(app, host=host, port=port, print=None)
    except KeyboardInterrupt:
        print("\n[Server] Shutting down...")
    finally:
        print("[Server] Stopped. Goodbye!")


if __name__ == "__main__":
    main()
