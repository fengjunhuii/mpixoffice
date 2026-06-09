-- Migration 001: Initial schema for PixOffice 2.0
-- NOTE: aiosqlite does not support non-constant DEFAULT expressions.
-- All timestamps are inserted explicitly by Python code.

CREATE TABLE IF NOT EXISTS agent_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    tool_name TEXT,
    tool_input TEXT,
    text TEXT,
    model TEXT,
    owner TEXT,
    timestamp TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_session_id ON agent_events (session_id);
CREATE INDEX IF NOT EXISTS idx_agent_timestamp ON agent_events (agent_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_event_type ON agent_events (event_type);

CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT UNIQUE NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT,
    agent_count INTEGER DEFAULT 0,
    total_events INTEGER DEFAULT 0,
    owner TEXT
);

CREATE TABLE IF NOT EXISTS layout_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    version INTEGER NOT NULL,
    data TEXT NOT NULL,
    modified_by TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL,
    description TEXT
);
