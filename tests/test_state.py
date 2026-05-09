"""Tests for server.state — Agent state management."""

import asyncio
import json
import os
import tempfile
import time

import pytest

from server.state import AgentStateManager, _path_to_agent_id, _extract_agent_name
from server.types import AgentStatus
from server.parser import EVENT_TOOL_START, EVENT_TOOL_DONE, EVENT_MESSAGE, EVENT_PERMISSION, EVENT_SUBAGENT_START


class FakeHub:
    """Minimal WebSocket hub stub that records broadcasts."""

    def __init__(self):
        self.messages: list[dict] = []

    async def broadcast(self, msg: dict):
        self.messages.append(msg)

    async def send_to(self, ws, msg: dict):
        pass


@pytest.fixture
def hub():
    return FakeHub()


@pytest.fixture
def state_mgr(hub):
    return AgentStateManager(hub, {"timeouts": {"idle_timeout": 2, "session_timeout": 10}}, check_interval=0.05)


def _jsonl_line(obj: dict) -> str:
    return json.dumps(obj, ensure_ascii=False)


# --- Helper functions ---

def test_path_to_agent_id():
    assert _path_to_agent_id("/home/.claude/projects/abc/session-123.jsonl") == "session-123"
    assert _path_to_agent_id("C:\\Users\\test\\session.jsonl") == "session"


def test_extract_agent_name():
    assert _extract_agent_name("/path/to/my-agent-session.jsonl") == "my-agent-session"
    long_name = "a" * 30 + ".jsonl"
    assert len(_extract_agent_name(f"/path/{long_name}")) == 20


# --- Agent lifecycle ---

@pytest.mark.asyncio
async def test_handle_file_created(state_mgr, hub):
    path = "/tmp/test-session-001.jsonl"
    await state_mgr.handle_file_created(path)

    assert "test-session-001" in state_mgr.agents
    agent = state_mgr.agents["test-session-001"]
    assert agent.status == AgentStatus.SPAWNING
    assert agent.name == "test-session-001"

    # Should broadcast agentUpdate
    assert len(hub.messages) == 1
    assert hub.messages[0]["type"] == "agentUpdate"
    assert hub.messages[0]["agent"]["status"] == "spawning"


@pytest.mark.asyncio
async def test_handle_file_created_duplicate(state_mgr, hub):
    path = "/tmp/test-dup.jsonl"
    await state_mgr.handle_file_created(path)
    await state_mgr.handle_file_created(path)  # duplicate
    assert len(state_mgr.agents) == 1
    assert len(hub.messages) == 1  # only one broadcast


@pytest.mark.asyncio
async def test_handle_file_deleted(state_mgr, hub):
    path = "/tmp/test-del.jsonl"
    await state_mgr.handle_file_created(path)
    hub.messages.clear()

    await state_mgr.handle_file_deleted(path)
    assert "test-del" not in state_mgr.agents
    assert path not in state_mgr._file_positions

    # Should broadcast update (Despawning) then remove
    types = [m["type"] for m in hub.messages]
    assert "agentUpdate" in types
    assert "agentRemove" in types


@pytest.mark.asyncio
async def test_handle_file_deleted_nonexistent(state_mgr, hub):
    await state_mgr.handle_file_deleted("/tmp/nonexistent.jsonl")
    assert len(hub.messages) == 0


# --- File modification and event processing ---

@pytest.mark.asyncio
async def test_handle_file_modified_tool_start(state_mgr, hub):
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        # Write an assistant tool_use line
        f.write(_jsonl_line({
            "type": "assistant",
            "timestamp": "2026-05-02T10:00:00Z",
            "message": {
                "role": "assistant",
                "content": [{"type": "tool_use", "name": "Edit", "input": {"file": "a.py"}}],
            },
        }) + "\n")
        f.flush()

    try:
        await state_mgr.handle_file_created(path)
        hub.messages.clear()

        await state_mgr.handle_file_modified(path)
        agent_id = _path_to_agent_id(path)
        agent = state_mgr.agents[agent_id]
        assert agent.status == AgentStatus.TYPING
        assert agent.tool == "Edit"
        assert len(hub.messages) == 1
        assert hub.messages[0]["agent"]["status"] == "typing"
    finally:
        os.unlink(path)


@pytest.mark.asyncio
async def test_handle_file_modified_tool_done(state_mgr, hub):
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        f.write(_jsonl_line({
            "type": "assistant",
            "message": {"role": "assistant", "content": [
                {"type": "tool_use", "name": "Read", "input": {"file_path": "x"}}
            ]},
        }) + "\n")
        f.write(_jsonl_line({
            "type": "user",
            "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "t1", "content": "file data"}
            ]},
        }) + "\n")
        f.flush()

    try:
        await state_mgr.handle_file_created(path)
        hub.messages.clear()
        await state_mgr.handle_file_modified(path)

        agent_id = _path_to_agent_id(path)
        agent = state_mgr.agents[agent_id]
        # Last event is tool_done → Working
        assert agent.status == AgentStatus.WORKING
        assert agent.tool is None
    finally:
        os.unlink(path)


@pytest.mark.asyncio
async def test_handle_file_modified_message(state_mgr, hub):
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        f.write(_jsonl_line({
            "type": "assistant",
            "message": {"role": "assistant", "content": [
                {"type": "text", "text": "I'll fix the bug now."}
            ]},
        }) + "\n")
        f.flush()

    try:
        await state_mgr.handle_file_created(path)
        hub.messages.clear()
        await state_mgr.handle_file_modified(path)

        agent_id = _path_to_agent_id(path)
        agent = state_mgr.agents[agent_id]
        assert agent.status == AgentStatus.WORKING
        assert agent.last_message == "I'll fix the bug now."
    finally:
        os.unlink(path)


@pytest.mark.asyncio
async def test_handle_file_modified_permission(state_mgr, hub):
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        f.write(_jsonl_line({
            "type": "user",
            "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "t1", "is_error": True,
                 "content": "Claude requested permission to use Bash, but you haven't granted it yet."}
            ]},
        }) + "\n")
        f.flush()

    try:
        await state_mgr.handle_file_created(path)
        hub.messages.clear()
        await state_mgr.handle_file_modified(path)

        agent_id = _path_to_agent_id(path)
        agent = state_mgr.agents[agent_id]
        assert agent.status == AgentStatus.WAITING_PERMISSION
    finally:
        os.unlink(path)


@pytest.mark.asyncio
async def test_tool_status_mapping(state_mgr, hub):
    tool_cases = [
        ("Edit", AgentStatus.TYPING),
        ("Write", AgentStatus.TYPING),
        ("Grep", AgentStatus.SEARCHING),
        ("Glob", AgentStatus.SEARCHING),
        ("Read", AgentStatus.READING),
        ("Bash", AgentStatus.RUNNING_COMMAND),
        ("UnknownTool", AgentStatus.WORKING),
    ]
    for tool_name, expected_status in tool_cases:
        with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
            path = f.name
            f.write(_jsonl_line({
                "type": "assistant",
                "message": {"role": "assistant", "content": [
                    {"type": "tool_use", "name": tool_name, "input": {}}
                ]},
            }) + "\n")
            f.flush()

        try:
            await state_mgr.handle_file_created(path)
            hub.messages.clear()
            await state_mgr.handle_file_modified(path)

            agent_id = _path_to_agent_id(path)
            assert state_mgr.agents[agent_id].status == expected_status, \
                f"Tool {tool_name} should map to {expected_status}"
        finally:
            os.unlink(path)
            # Clean up agent for next iteration
            state_mgr.agents.clear()
            state_mgr._file_positions.clear()


# --- Incremental reading ---

@pytest.mark.asyncio
async def test_incremental_read(state_mgr, hub):
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        f.write(_jsonl_line({
            "type": "assistant",
            "message": {"role": "assistant", "content": [
                {"type": "text", "text": "First message"}
            ]},
        }) + "\n")
        f.flush()

    try:
        await state_mgr.handle_file_created(path)
        await state_mgr.handle_file_modified(path)
        agent_id = _path_to_agent_id(path)
        assert state_mgr.agents[agent_id].last_message == "First message"

        # Append new line to file
        with open(path, "a", encoding="utf-8") as f:
            f.write(_jsonl_line({
                "type": "assistant",
                "message": {"role": "assistant", "content": [
                    {"type": "text", "text": "Second message"}
                ]},
            }) + "\n")

        hub.messages.clear()
        await state_mgr.handle_file_modified(path)
        assert state_mgr.agents[agent_id].last_message == "Second message"
    finally:
        os.unlink(path)


# --- File rotation detection ---

@pytest.mark.asyncio
async def test_file_rotation_resets_position(state_mgr, hub):
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        # Write a long line first
        f.write(_jsonl_line({
            "type": "assistant",
            "message": {"role": "assistant", "content": [
                {"type": "text", "text": "A" * 200}
            ]},
        }) + "\n")
        f.flush()

    try:
        await state_mgr.handle_file_created(path)
        await state_mgr.handle_file_modified(path)
        assert state_mgr._file_positions[path] > 0

        # Simulate rotation: overwrite with shorter content
        with open(path, "w", encoding="utf-8") as f:
            f.write(_jsonl_line({
                "type": "assistant",
                "message": {"role": "assistant", "content": [
                    {"type": "text", "text": "Rotated"}
                ]},
            }) + "\n")

        hub.messages.clear()
        await state_mgr.handle_file_modified(path)
        agent_id = _path_to_agent_id(path)
        assert state_mgr.agents[agent_id].last_message == "Rotated"
    finally:
        os.unlink(path)


# --- Auto-create on modify without prior create ---

@pytest.mark.asyncio
async def test_modify_without_create_auto_creates(state_mgr, hub):
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        f.write(_jsonl_line({
            "type": "assistant",
            "message": {"role": "assistant", "content": [
                {"type": "text", "text": "Auto-created"}
            ]},
        }) + "\n")
        f.flush()

    try:
        # No handle_file_created call — modify should auto-create
        await state_mgr.handle_file_modified(path)
        agent_id = _path_to_agent_id(path)
        assert agent_id in state_mgr.agents
        assert state_mgr.agents[agent_id].last_message == "Auto-created"
    finally:
        os.unlink(path)


# --- Idle detection ---

@pytest.mark.asyncio
async def test_idle_detection(state_mgr, hub):
    state_mgr.idle_timeout = 0.1  # 100ms for test speed
    state_mgr.session_timeout = 9999  # disable timeout for this test

    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        f.write(_jsonl_line({
            "type": "assistant",
            "message": {"role": "assistant", "content": [
                {"type": "tool_use", "name": "Edit", "input": {}}
            ]},
        }) + "\n")
        f.flush()

    try:
        await state_mgr.handle_file_created(path)
        await state_mgr.handle_file_modified(path)
        agent_id = _path_to_agent_id(path)
        assert state_mgr.agents[agent_id].status == AgentStatus.TYPING

        state_mgr.start_background_tasks()
        await asyncio.sleep(0.5)
        state_mgr.stop_background_tasks()

        assert state_mgr.agents[agent_id].status == AgentStatus.IDLE
    finally:
        os.unlink(path)


# --- Session timeout ---

@pytest.mark.asyncio
async def test_session_timeout(state_mgr, hub):
    state_mgr.session_timeout = 0.1  # 100ms for test speed
    state_mgr.idle_timeout = 9999  # disable idle for this test

    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        f.write(_jsonl_line({
            "type": "assistant",
            "message": {"role": "assistant", "content": [
                {"type": "text", "text": "hello"}
            ]},
        }) + "\n")
        f.flush()

    try:
        await state_mgr.handle_file_created(path)
        agent_id = _path_to_agent_id(path)

        state_mgr.start_background_tasks()
        await asyncio.sleep(0.5)
        state_mgr.stop_background_tasks()

        assert state_mgr.agents[agent_id].status == AgentStatus.DESPAWNING
    finally:
        os.unlink(path)


# --- Broadcast format ---

@pytest.mark.asyncio
async def test_broadcast_update_format(state_mgr, hub):
    path = "/tmp/fmt-test.jsonl"
    await state_mgr.handle_file_created(path)

    msg = hub.messages[0]
    assert msg["type"] == "agentUpdate"
    agent_data = msg["agent"]
    assert "id" in agent_data
    assert "name" in agent_data
    assert "status" in agent_data
    assert "model" in agent_data
    assert "tool" in agent_data
    assert "lastMessage" in agent_data
    assert "position" in agent_data
    assert "facing" in agent_data
    assert "paletteId" in agent_data


@pytest.mark.asyncio
async def test_broadcast_remove_format(state_mgr, hub):
    path = "/tmp/rm-test.jsonl"
    await state_mgr.handle_file_created(path)
    hub.messages.clear()
    await state_mgr.handle_file_deleted(path)

    remove_msgs = [m for m in hub.messages if m["type"] == "agentRemove"]
    assert len(remove_msgs) == 1
    assert "agentId" in remove_msgs[0]


# --- Sub-agent detection ---

@pytest.mark.asyncio
async def test_subagent_parent_child_linking(state_mgr, hub):
    """Parent uses Agent tool → new file appears → linked as child."""
    # Create parent agent file
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        parent_path = f.name
        f.write(_jsonl_line({
            "type": "assistant",
            "session_id": "parent-sess-001",
            "message": {
                "role": "assistant",
                "model": "claude-sonnet-4-6",
                "content": [
                    {"type": "tool_use", "name": "Agent", "input": {
                        "description": "Fix the bug",
                        "prompt": "Fix the parser bug",
                    }},
                ],
            },
        }) + "\n")
        f.flush()

    # Create child file
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        child_path = f.name
        f.write(_jsonl_line({
            "type": "assistant",
            "session_id": "child-sess-002",
            "message": {
                "role": "assistant",
                "content": [{"type": "text", "text": "I'll fix it"}],
            },
        }) + "\n")
        f.flush()

    try:
        # Create parent and process its events
        await state_mgr.handle_file_created(parent_path)
        await state_mgr.handle_file_modified(parent_path)
        parent_id = _path_to_agent_id(parent_path)

        # Parent should have a pending sub-agent
        assert parent_id in state_mgr._pending_subagents

        # Now create the child
        await state_mgr.handle_file_created(child_path)
        child_id = _path_to_agent_id(child_path)

        # Child should be linked to parent
        child_agent = state_mgr.agents[child_id]
        assert child_agent.parent_id == parent_id

        # Check broadcast includes parentId
        update_msgs = [m for m in hub.messages if m["type"] == "agentUpdate" and m["agent"]["id"] == child_id]
        assert any("parentId" in m["agent"] and m["agent"]["parentId"] == parent_id for m in update_msgs)
    finally:
        os.unlink(parent_path)
        os.unlink(child_path)


@pytest.mark.asyncio
async def test_subagent_pending_cleared_on_tool_done(state_mgr, hub):
    """Agent tool_result clears pending sub-agent state."""
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        # Agent tool_use
        f.write(_jsonl_line({
            "type": "assistant",
            "message": {
                "role": "assistant",
                "content": [
                    {"type": "tool_use", "name": "Agent", "input": {"prompt": "Do work"}},
                ],
            },
        }) + "\n")
        # Agent tool_result
        f.write(_jsonl_line({
            "type": "user",
            "message": {
                "role": "user",
                "content": [
                    {"type": "tool_result", "tool_use_id": "t1", "content": "Task complete"},
                ],
            },
        }) + "\n")
        f.flush()

    try:
        await state_mgr.handle_file_created(path)
        hub.messages.clear()
        await state_mgr.handle_file_modified(path)

        agent_id = _path_to_agent_id(path)
        # Pending sub-agent should be cleared after tool_done
        assert agent_id not in state_mgr._pending_subagents
        assert state_mgr.agents[agent_id].status == AgentStatus.WORKING
    finally:
        os.unlink(path)


@pytest.mark.asyncio
async def test_no_parent_without_pending_subagent(state_mgr, hub):
    """New file without any pending sub-agents has no parent."""
    path = "/tmp/orphan-agent.jsonl"
    await state_mgr.handle_file_created(path)
    agent_id = _path_to_agent_id(path)
    assert state_mgr.agents[agent_id].parent_id is None


# --- Model extraction ---

@pytest.mark.asyncio
async def test_model_extracted_from_events(state_mgr, hub):
    """Model is extracted from assistant events and stored on agent."""
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        f.write(_jsonl_line({
            "type": "assistant",
            "message": {
                "role": "assistant",
                "model": "claude-opus-4-7",
                "content": [{"type": "text", "text": "Hello"}],
            },
        }) + "\n")
        f.flush()

    try:
        await state_mgr.handle_file_created(path)
        hub.messages.clear()
        await state_mgr.handle_file_modified(path)

        agent_id = _path_to_agent_id(path)
        assert state_mgr.agents[agent_id].model == "claude-opus-4-7"
    finally:
        os.unlink(path)


# --- Session ID tracking ---

@pytest.mark.asyncio
async def test_session_id_tracked(state_mgr, hub):
    """Session IDs from events are tracked for sub-agent linking."""
    with tempfile.NamedTemporaryFile(mode="w", suffix=".jsonl", delete=False, encoding="utf-8") as f:
        path = f.name
        f.write(_jsonl_line({
            "type": "assistant",
            "session_id": "sess-xyz-789",
            "message": {
                "role": "assistant",
                "content": [{"type": "text", "text": "Working..."}],
            },
        }) + "\n")
        f.flush()

    try:
        await state_mgr.handle_file_created(path)
        hub.messages.clear()
        await state_mgr.handle_file_modified(path)

        assert "sess-xyz-789" in state_mgr._session_map
        agent_id = _path_to_agent_id(path)
        assert state_mgr._session_map["sess-xyz-789"] == agent_id
    finally:
        os.unlink(path)


# --- Broadcast includes parentId ---

@pytest.mark.asyncio
async def test_broadcast_no_parentid_when_no_parent(state_mgr, hub):
    """Agent without parent should not have parentId in broadcast."""
    path = "/tmp/no-parent.jsonl"
    await state_mgr.handle_file_created(path)
    msg = hub.messages[0]
    assert "parentId" not in msg["agent"]
