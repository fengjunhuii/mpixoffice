"""JSONL line parser — extracts agent messages and tool calls from Claude Code session files."""

import json
import logging
from dataclasses import dataclass
from typing import Optional

logger = logging.getLogger(__name__)

# Parsed event types
EVENT_TOOL_START = "agentToolStart"
EVENT_TOOL_DONE = "agentToolDone"
EVENT_MESSAGE = "agentMessage"
EVENT_PERMISSION = "agentPermission"
EVENT_SUBAGENT_START = "agentSubagentStart"
EVENT_SUBAGENT_END = "agentSubagentEnd"

MAX_TOOL_INPUT_LEN = 200
MAX_TEXT_LEN = 100

# Module-level dict tracking file path → byte offset of last successful parse
last_parsed_position: dict[str, int] = {}

PERMISSION_KEYWORDS = (
    "requested permission",
    "haven't granted it yet",
    "permission to use",
)


@dataclass
class ParsedEvent:
    event_type: str
    tool_name: Optional[str]
    tool_input: Optional[str]
    text: Optional[str]
    timestamp: Optional[str]
    session_id: Optional[str] = None
    model: Optional[str] = None


def _truncate(s: str, max_len: int) -> str:
    if len(s) <= max_len:
        return s
    return s[:max_len] + "..."


def _extract_timestamp(record: dict) -> Optional[str]:
    return record.get("timestamp")


def _extract_session_id(record: dict) -> Optional[str]:
    return record.get("session_id")


def _extract_model(record: dict) -> Optional[str]:
    message = record.get("message", {})
    return message.get("model")


def parse_line(line: str) -> list[ParsedEvent]:
    """Parse a single JSONL line into zero or more ParsedEvents.

    Returns an empty list for unrecognised or malformed lines.
    """
    line = line.strip()
    if not line:
        return []

    try:
        record = json.loads(line)
    except json.JSONDecodeError:
        logger.warning("Skipping malformed JSON line: %.80s", line)
        return []

    record_type = record.get("type")
    if record_type == "assistant":
        return _parse_assistant(record)
    elif record_type == "user":
        return _parse_user(record)

    return []


def _parse_assistant(record: dict) -> list[ParsedEvent]:
    ts = _extract_timestamp(record)
    sid = _extract_session_id(record)
    model = _extract_model(record)
    message = record.get("message", {})
    content = message.get("content", [])

    if isinstance(content, str):
        return [ParsedEvent(
            event_type=EVENT_MESSAGE,
            tool_name=None,
            tool_input=None,
            text=_truncate(content, MAX_TEXT_LEN),
            timestamp=ts,
            session_id=sid,
            model=model,
        )]

    if not isinstance(content, list):
        return []

    events: list[ParsedEvent] = []
    for block in content:
        if not isinstance(block, dict):
            continue
        block_type = block.get("type")

        if block_type == "tool_use":
            name = block.get("name", "")
            raw_input = json.dumps(block.get("input", {}), ensure_ascii=False)
            events.append(ParsedEvent(
                event_type=EVENT_TOOL_START,
                tool_name=name,
                tool_input=_truncate(raw_input, MAX_TOOL_INPUT_LEN),
                text=None,
                timestamp=ts,
                session_id=sid,
                model=model,
            ))
            # Sub-agent detection: Agent tool spawns a child
            if name == "Agent":
                desc = block.get("input", {}).get("description", "") or block.get("input", {}).get("prompt", "")
                events.append(ParsedEvent(
                    event_type=EVENT_SUBAGENT_START,
                    tool_name=name,
                    tool_input=_truncate(desc, MAX_TEXT_LEN),
                    text=None,
                    timestamp=ts,
                    session_id=sid,
                    model=model,
                ))
        elif block_type == "text":
            text = block.get("text", "")
            if text:
                events.append(ParsedEvent(
                    event_type=EVENT_MESSAGE,
                    tool_name=None,
                    tool_input=None,
                    text=_truncate(text, MAX_TEXT_LEN),
                    timestamp=ts,
                    session_id=sid,
                    model=model,
                ))

    return events


def _parse_user(record: dict) -> list[ParsedEvent]:
    ts = _extract_timestamp(record)
    sid = _extract_session_id(record)
    message = record.get("message", {})
    content = message.get("content")

    if isinstance(content, str):
        return []

    if not isinstance(content, list):
        return []

    events: list[ParsedEvent] = []
    for block in content:
        if not isinstance(block, dict):
            continue
        block_type = block.get("type")

        if block_type == "tool_result":
            result_text = ""
            raw_content = block.get("content", "")
            if isinstance(raw_content, str):
                result_text = raw_content
            elif isinstance(raw_content, list):
                parts = []
                for part in raw_content:
                    if isinstance(part, dict) and part.get("type") == "text":
                        parts.append(part.get("text", ""))
                    elif isinstance(part, str):
                        parts.append(part)
                result_text = "\n".join(parts)

            is_error = block.get("is_error", False)
            is_permission = is_error and any(
                kw in result_text for kw in PERMISSION_KEYWORDS
            )

            if is_permission:
                events.append(ParsedEvent(
                    event_type=EVENT_PERMISSION,
                    tool_name=None,
                    tool_input=None,
                    text=_truncate(result_text, MAX_TEXT_LEN),
                    timestamp=ts,
                    session_id=sid,
                ))
            else:
                events.append(ParsedEvent(
                    event_type=EVENT_TOOL_DONE,
                    tool_name=None,
                    tool_input=None,
                    text=_truncate(result_text, MAX_TEXT_LEN),
                    timestamp=ts,
                    session_id=sid,
                ))

    return events
