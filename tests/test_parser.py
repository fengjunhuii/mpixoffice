"""Tests for server.parser — JSONL line parser."""

import json
import pytest

from server.parser import (
    parse_line,
    ParsedEvent,
    EVENT_TOOL_START,
    EVENT_TOOL_DONE,
    EVENT_MESSAGE,
    EVENT_PERMISSION,
    EVENT_SUBAGENT_START,
)


def _json_line(obj: dict) -> str:
    return json.dumps(obj, ensure_ascii=False)


# ---------- assistant: tool_use ----------

def test_assistant_tool_use():
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": [
                {"type": "tool_use", "id": "t1", "name": "Read", "input": {"file_path": "/tmp/a.py"}}
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    e = events[0]
    assert e.event_type == EVENT_TOOL_START
    assert e.tool_name == "Read"
    assert "/tmp/a.py" in e.tool_input
    assert e.timestamp == "2026-05-02T10:00:00Z"


def test_assistant_tool_use_input_truncation():
    long_input = "x" * 300
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": [
                {"type": "tool_use", "id": "t1", "name": "Edit", "input": {"content": long_input}}
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    assert len(events[0].tool_input) == 203  # 200 + "..."


def test_assistant_tool_use_multiple_blocks():
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": [
                {"type": "text", "text": "I will read the file."},
                {"type": "tool_use", "id": "t1", "name": "Read", "input": {"file_path": "/tmp/a.py"}},
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 2
    assert events[0].event_type == EVENT_MESSAGE
    assert events[1].event_type == EVENT_TOOL_START
    assert events[1].tool_name == "Read"


# ---------- assistant: plain text ----------

def test_assistant_plain_text():
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": [
                {"type": "text", "text": "Hello, I'll help you with that."}
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    e = events[0]
    assert e.event_type == EVENT_MESSAGE
    assert e.text == "Hello, I'll help you with that."
    assert e.tool_name is None


def test_assistant_plain_text_truncation():
    long_text = "A" * 200
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": [
                {"type": "text", "text": long_text}
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    assert len(events[0].text) == 103  # 100 + "..."


def test_assistant_string_content():
    """Old-style assistant message where content is a plain string."""
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": "Simple string response",
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    assert events[0].event_type == EVENT_MESSAGE
    assert events[0].text == "Simple string response"


def test_assistant_text_block_empty_skipped():
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": [
                {"type": "text", "text": ""},
                {"type": "tool_use", "id": "t1", "name": "Bash", "input": {"command": "ls"}},
            ],
        },
    })
    events = parse_line(line)
    # Empty text block should be skipped
    assert len(events) == 1
    assert events[0].event_type == EVENT_TOOL_START


# ---------- user: tool_result ----------

def test_user_tool_result():
    line = _json_line({
        "type": "user",
        "timestamp": "2026-05-02T10:00:01Z",
        "message": {
            "role": "user",
            "content": [
                {"type": "tool_result", "tool_use_id": "t1", "content": "file contents here"}
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    e = events[0]
    assert e.event_type == EVENT_TOOL_DONE
    assert e.text == "file contents here"


def test_user_tool_result_array_content():
    line = _json_line({
        "type": "user",
        "timestamp": "2026-05-02T10:00:01Z",
        "message": {
            "role": "user",
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": "t1",
                    "content": [
                        {"type": "text", "text": "line 1"},
                        {"type": "text", "text": "line 2"},
                    ],
                }
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    assert events[0].event_type == EVENT_TOOL_DONE
    assert "line 1" in events[0].text
    assert "line 2" in events[0].text


# ---------- user: permission denied ----------

def test_user_permission_denied():
    line = _json_line({
        "type": "user",
        "timestamp": "2026-05-02T10:00:01Z",
        "message": {
            "role": "user",
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": "t1",
                    "is_error": True,
                    "content": "Claude requested permissions to use Bash, but you haven't granted it yet.",
                }
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    e = events[0]
    assert e.event_type == EVENT_PERMISSION
    assert "permission" in e.text.lower() or "granted" in e.text.lower()


def test_user_permission_denied_variant():
    line = _json_line({
        "type": "user",
        "timestamp": "2026-05-02T10:00:01Z",
        "message": {
            "role": "user",
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": "t1",
                    "is_error": True,
                    "content": "Claude requested permission to use Edit, but you haven't granted it yet.",
                }
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    assert events[0].event_type == EVENT_PERMISSION


# ---------- user: error but not permission ----------

def test_user_error_not_permission():
    line = _json_line({
        "type": "user",
        "timestamp": "2026-05-02T10:00:01Z",
        "message": {
            "role": "user",
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": "t1",
                    "is_error": True,
                    "content": "ENOENT: no such file or directory",
                }
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    assert events[0].event_type == EVENT_TOOL_DONE


# ---------- user: plain text (no tool_result) ----------

def test_user_plain_text_no_events():
    line = _json_line({
        "type": "user",
        "timestamp": "2026-05-02T10:00:01Z",
        "message": {
            "role": "user",
            "content": "Please help me fix this bug.",
        },
    })
    events = parse_line(line)
    assert events == []


# ---------- unknown type ----------

def test_unknown_type():
    line = _json_line({
        "type": "summary",
        "timestamp": "2026-05-02T10:00:00Z",
        "summary": "compacted",
    })
    events = parse_line(line)
    assert events == []


# ---------- malformed ----------

def test_malformed_json():
    events = parse_line("not json at all {{{")
    assert events == []


def test_empty_line():
    events = parse_line("")
    assert events == []


def test_whitespace_line():
    events = parse_line("   ")
    assert events == []


# ---------- edge cases ----------

def test_no_timestamp():
    line = _json_line({
        "type": "assistant",
        "message": {
            "role": "assistant",
            "content": [{"type": "text", "text": "hello"}],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    assert events[0].timestamp is None


def test_thinking_block_ignored():
    """Thinking blocks should not produce events."""
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": [
                {"type": "thinking", "thinking": "Let me think..."},
                {"type": "text", "text": "Here's my answer."},
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    assert events[0].event_type == EVENT_MESSAGE
    assert events[0].text == "Here's my answer."


# ---------- sub-agent detection ----------

def test_agent_tool_use_emits_subagent_start():
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "session_id": "parent-session-001",
        "message": {
            "role": "assistant",
            "model": "claude-sonnet-4-6",
            "content": [
                {"type": "tool_use", "id": "t1", "name": "Agent", "input": {
                    "description": "Fix the bug in parser.py",
                    "prompt": "Please fix the parser bug",
                }},
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 2
    # First event is TOOL_START
    assert events[0].event_type == EVENT_TOOL_START
    assert events[0].tool_name == "Agent"
    # Second event is SUBAGENT_START
    assert events[1].event_type == EVENT_SUBAGENT_START
    assert "Fix the bug" in events[1].tool_input


def test_agent_tool_use_with_prompt_only():
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": [
                {"type": "tool_use", "id": "t2", "name": "Agent", "input": {
                    "prompt": "Search for the function definition",
                }},
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 2
    assert events[1].event_type == EVENT_SUBAGENT_START
    assert "Search for" in events[1].tool_input


def test_non_agent_tool_no_subagent_event():
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": [
                {"type": "tool_use", "id": "t1", "name": "Edit", "input": {"file": "a.py"}},
            ],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    assert events[0].event_type == EVENT_TOOL_START


# ---------- session_id and model extraction ----------

def test_session_id_extraction():
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "session_id": "sess-abc123",
        "message": {
            "role": "assistant",
            "content": [{"type": "text", "text": "hello"}],
        },
    })
    events = parse_line(line)
    assert len(events) == 1
    assert events[0].session_id == "sess-abc123"


def test_session_id_none_when_absent():
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "content": [{"type": "text", "text": "hello"}],
        },
    })
    events = parse_line(line)
    assert events[0].session_id is None


def test_model_extraction():
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "message": {
            "role": "assistant",
            "model": "claude-sonnet-4-6",
            "content": [{"type": "text", "text": "hello"}],
        },
    })
    events = parse_line(line)
    assert events[0].model == "claude-sonnet-4-6"


def test_model_extraction_from_tool_use():
    line = _json_line({
        "type": "assistant",
        "timestamp": "2026-05-02T10:00:00Z",
        "session_id": "sess-1",
        "message": {
            "role": "assistant",
            "model": "claude-opus-4-7",
            "content": [
                {"type": "tool_use", "id": "t1", "name": "Read", "input": {"file_path": "/a.py"}},
            ],
        },
    })
    events = parse_line(line)
    assert events[0].model == "claude-opus-4-7"
    assert events[0].session_id == "sess-1"
