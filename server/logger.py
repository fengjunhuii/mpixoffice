"""Structured logging setup with file rotation for PixOffice 2.0."""

import logging
import os
from logging.handlers import RotatingFileHandler

LOG_FORMAT = "[{asctime}] [{levelname}] [{name}] {message}"
LOG_DATE_FORMAT = "%Y-%m-%dT%H:%M:%S"

# Third-party loggers that are too noisy at DEBUG level.
# Set to WARNING so their internal chatter doesn't flood the console or files.
_SUPPRESSED_LOGGERS = ("aiosqlite", "asyncio", "watchdog", "aiokafka")


def setup_logging(config: dict) -> None:
    """Configure structured logging with file rotation.

    Creates 4 log files under the configured log directory:
    - server.log: all loggers under 'server' at configured level
    - parser.log: 'server.parser' logger at DEBUG level
    - db.log: 'server.db' logger at DEBUG level
    - error.log: all ERROR and CRITICAL from any logger

    Args:
        config: Full config dict, reads from 'logging' section.
    """
    log_cfg = config.get("logging", {})
    level_name = log_cfg.get("level", "INFO").upper()
    log_dir = log_cfg.get("dir", "logs")
    project_root = config.get("project_root", ".")
    log_dir = os.path.join(project_root, log_dir) if not os.path.isabs(log_dir) else log_dir
    max_bytes = log_cfg.get("max_file_mb", 10) * 1024 * 1024
    backup_count = log_cfg.get("backup_count", 5)

    os.makedirs(log_dir, exist_ok=True)

    formatter = logging.Formatter(LOG_FORMAT, datefmt=LOG_DATE_FORMAT, style="{")
    effective_level = getattr(logging, level_name, logging.INFO)

    # --- Suppress noisy third-party loggers ---
    for name in _SUPPRESSED_LOGGERS:
        logging.getLogger(name).setLevel(logging.WARNING)

    # --- server.log — all server.* loggers at configured level ---
    server_handler = RotatingFileHandler(
        os.path.join(log_dir, "server.log"),
        maxBytes=max_bytes,
        backupCount=backup_count,
        encoding="utf-8",
    )
    server_handler.setFormatter(formatter)
    server_handler.setLevel(effective_level)

    server_logger = logging.getLogger("server")
    server_logger.setLevel(effective_level)
    server_logger.addHandler(server_handler)
    # Prevent propagation to root logger to avoid duplicate console output
    server_logger.propagate = False

    # --- Console handler attached to server logger, not root ---
    console_handler = logging.StreamHandler()
    console_handler.setFormatter(formatter)
    console_handler.setLevel(effective_level)
    server_logger.addHandler(console_handler)

    # --- parser.log — server.parser at DEBUG ---
    parser_handler = RotatingFileHandler(
        os.path.join(log_dir, "parser.log"),
        maxBytes=max_bytes,
        backupCount=backup_count,
        encoding="utf-8",
    )
    parser_handler.setFormatter(formatter)
    parser_handler.setLevel(logging.DEBUG)

    parser_logger = logging.getLogger("server.parser")
    parser_logger.setLevel(logging.DEBUG)
    parser_logger.addHandler(parser_handler)

    # --- db.log — server.db at DEBUG ---
    db_handler = RotatingFileHandler(
        os.path.join(log_dir, "db.log"),
        maxBytes=max_bytes,
        backupCount=backup_count,
        encoding="utf-8",
    )
    db_handler.setFormatter(formatter)
    db_handler.setLevel(logging.DEBUG)

    db_logger = logging.getLogger("server.db")
    db_logger.setLevel(logging.DEBUG)
    db_logger.addHandler(db_handler)

    # --- error.log — ERROR and CRITICAL from any logger ---
    error_handler = RotatingFileHandler(
        os.path.join(log_dir, "error.log"),
        maxBytes=max_bytes,
        backupCount=backup_count,
        encoding="utf-8",
    )
    error_handler.setFormatter(formatter)
    error_handler.setLevel(logging.ERROR)

    root_logger = logging.getLogger()
    root_logger.addHandler(error_handler)
    # Keep root at WARNING so third-party libs don't spam the console.
    # Only server.* loggers (which have their own handlers) output at INFO/DEBUG.
    root_logger.setLevel(logging.WARNING)
