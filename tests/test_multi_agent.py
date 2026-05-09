"""Tests for US-027: Multiple agents running in parallel."""

import asyncio
import json
import os
import tempfile
import time

import pytest

from server.state import AgentStateManager, _path_to_agent_id
from server.types import AgentStatus
from server.ws_hub import WebSocketHub


class FakeHub:
    """Records broadcasts for assertion."""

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
    return AgentStateManager(hub, {"timeouts": {"idle_timeout": 2, "session_timeout": 600}}, check_interval=0.05)


def _jsonl_line(obj: dict) -> str:
    return json.dumps(obj, ensure_ascii=False)


def _make_agent_file(tmpdir, name, lines):
    """Create a temp JSONL file with given lines, return path."""
    path = os.path.join(tmpdir, name)
    with open(path, "w", encoding="utf-8") as f:
        for line in lines:
            f.write(line + "\n")
    return path


# --- Core: multiple agents simultaneously ---

@pytest.mark.asyncio
async def test_five_agents_created_simultaneously(state_mgr, hub):
    """5 agents can be created and tracked simultaneously."""
    tmpdir = tempfile.mkdtemp()
    paths = []
    for i in range(5):
        path = _make_agent_file(tmpdir, f"agent-{i:03d}.jsonl", [])
        paths.append(path)
        await state_mgr.handle_file_created(path)

    assert len(state_mgr.agents) == 5
    for i in range(5):
        aid = f"agent-{i:03d}"
        assert aid in state_mgr.agents
        assert state_mgr.agents[aid].status == AgentStatus.SPAWNING

    # Cleanup
    import shutil
    shutil.rmtree(tmpdir, ignore_errors=True)


@pytest.mark.asyncio
async def test_independent_state_transitions(state_mgr, hub):
    """Each agent processes events independently — one typing, one reading, one searching."""
    tmpdir = tempfile.mkdtemp()

    # Agent A: Edit tool → Typing
    path_a = _make_agent_file(tmpdir, "agent-a.jsonl", [
        _jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "name": "Edit", "input": {"file": "a.py"}}
        ]}}),
    ])
    # Agent B: Read tool → Reading
    path_b = _make_agent_file(tmpdir, "agent-b.jsonl", [
        _jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "name": "Read", "input": {"file": "b.py"}}
        ]}}),
    ])
    # Agent C: Grep tool → Searching
    path_c = _make_agent_file(tmpdir, "agent-c.jsonl", [
        _jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "name": "Grep", "input": {"pattern": "test"}}
        ]}}),
    ])

    for p in (path_a, path_b, path_c):
        await state_mgr.handle_file_created(p)

    hub.messages.clear()

    for p in (path_a, path_b, path_c):
        await state_mgr.handle_file_modified(p)

    assert state_mgr.agents["agent-a"].status == AgentStatus.TYPING
    assert state_mgr.agents["agent-b"].status == AgentStatus.READING
    assert state_mgr.agents["agent-c"].status == AgentStatus.SEARCHING

    # Each agent broadcast independently
    broadcast_ids = [m["agent"]["id"] for m in hub.messages if m["type"] == "agentUpdate"]
    assert "agent-a" in broadcast_ids
    assert "agent-b" in broadcast_ids
    assert "agent-c" in broadcast_ids

    import shutil
    shutil.rmtree(tmpdir, ignore_errors=True)


@pytest.mark.asyncio
async def test_removal_does_not_affect_others(state_mgr, hub):
    """Removing one agent doesn't affect remaining agents."""
    tmpdir = tempfile.mkdtemp()

    path_a = _make_agent_file(tmpdir, "agent-x.jsonl", [
        _jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "Hello from X"}
        ]}}),
    ])
    path_b = _make_agent_file(tmpdir, "agent-y.jsonl", [
        _jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "name": "Bash", "input": {"command": "ls"}}
        ]}}),
    ])

    await state_mgr.handle_file_created(path_a)
    await state_mgr.handle_file_created(path_b)
    await state_mgr.handle_file_modified(path_a)
    await state_mgr.handle_file_modified(path_b)

    hub.messages.clear()

    # Remove agent-x
    await state_mgr.handle_file_deleted(path_a)

    assert "agent-x" not in state_mgr.agents
    assert "agent-y" in state_mgr.agents
    assert state_mgr.agents["agent-y"].status == AgentStatus.RUNNING_COMMAND

    # Broadcast should have agentUpdate(despanwing) + agentRemove for x
    remove_msgs = [m for m in hub.messages if m["type"] == "agentRemove"]
    assert len(remove_msgs) == 1
    assert remove_msgs[0]["agentId"] == "agent-x"

    import shutil
    shutil.rmtree(tmpdir, ignore_errors=True)


@pytest.mark.asyncio
async def test_independent_file_positions(state_mgr, hub):
    """Each agent's file is tracked with independent seek positions."""
    tmpdir = tempfile.mkdtemp()

    # Create two files with initial content
    path_a = _make_agent_file(tmpdir, "file-a.jsonl", [
        _jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "First A"}
        ]}}),
    ])
    path_b = _make_agent_file(tmpdir, "file-b.jsonl", [
        _jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "First B"}
        ]}}),
    ])

    await state_mgr.handle_file_created(path_a)
    await state_mgr.handle_file_created(path_b)
    await state_mgr.handle_file_modified(path_a)
    await state_mgr.handle_file_modified(path_b)

    assert state_mgr.agents["file-a"].last_message == "First A"
    assert state_mgr.agents["file-b"].last_message == "First B"

    # Append to file-a only
    with open(path_a, "a", encoding="utf-8") as f:
        f.write(_jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "text", "text": "Second A"}
        ]}}) + "\n")

    hub.messages.clear()
    await state_mgr.handle_file_modified(path_a)

    # file-a should have new message, file-b unchanged
    assert state_mgr.agents["file-a"].last_message == "Second A"
    assert state_mgr.agents["file-b"].last_message == "First B"

    # Positions should be different (file-a is longer)
    assert state_mgr._file_positions[path_a] != state_mgr._file_positions[path_b]

    import shutil
    shutil.rmtree(tmpdir, ignore_errors=True)


@pytest.mark.asyncio
async def test_agents_with_different_models(state_mgr, hub):
    """Multiple agents can have different models extracted from their events."""
    tmpdir = tempfile.mkdtemp()

    path_opus = _make_agent_file(tmpdir, "opus-agent.jsonl", [
        _jsonl_line({"type": "assistant", "message": {"role": "assistant", "model": "claude-opus-4-7", "content": [
            {"type": "text", "text": "I am Opus"}
        ]}}),
    ])
    path_sonnet = _make_agent_file(tmpdir, "sonnet-agent.jsonl", [
        _jsonl_line({"type": "assistant", "message": {"role": "assistant", "model": "claude-sonnet-4-6", "content": [
            {"type": "text", "text": "I am Sonnet"}
        ]}}),
    ])

    await state_mgr.handle_file_created(path_opus)
    await state_mgr.handle_file_created(path_sonnet)
    await state_mgr.handle_file_modified(path_opus)
    await state_mgr.handle_file_modified(path_sonnet)

    assert state_mgr.agents["opus-agent"].model == "claude-opus-4-7"
    assert state_mgr.agents["sonnet-agent"].model == "claude-sonnet-4-6"

    import shutil
    shutil.rmtree(tmpdir, ignore_errors=True)


@pytest.mark.asyncio
async def test_concurrent_broadcasts_ordered(state_mgr, hub):
    """Broadcasts from multiple agent updates are all recorded."""
    tmpdir = tempfile.mkdtemp()

    paths = []
    for i in range(5):
        path = _make_agent_file(tmpdir, f"concurrent-{i}.jsonl", [
            _jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "tool_use", "name": "Edit", "input": {"file": f"file{i}.py"}}
            ]}}),
        ])
        paths.append(path)

    hub.messages.clear()

    for p in paths:
        await state_mgr.handle_file_created(p)
    for p in paths:
        await state_mgr.handle_file_modified(p)

    # Each agent should have broadcast: 1 create (spawning) + 1 modify (typing) = 2 per agent
    agent_broadcasts = {}
    for m in hub.messages:
        if m["type"] == "agentUpdate":
            aid = m["agent"]["id"]
            agent_broadcasts.setdefault(aid, []).append(m)

    for i in range(5):
        aid = f"concurrent-{i}"
        assert aid in agent_broadcasts, f"Missing broadcasts for {aid}"
        statuses = [m["agent"]["status"] for m in agent_broadcasts[aid]]
        assert "spawning" in statuses
        assert "typing" in statuses

    import shutil
    shutil.rmtree(tmpdir, ignore_errors=True)


@pytest.mark.asyncio
async def test_idle_detection_affects_only_idle_agents(state_mgr, hub):
    """Idle background check only marks truly idle agents, not active ones."""
    state_mgr.idle_timeout = 0.1  # 100ms
    state_mgr.session_timeout = 9999

    tmpdir = tempfile.mkdtemp()

    # Idle agent: created but no events for a while
    path_idle = _make_agent_file(tmpdir, "idle-agent.jsonl", [])
    # Active agent: created with recent event
    path_active = _make_agent_file(tmpdir, "active-agent.jsonl", [
        _jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "name": "Edit", "input": {}}
        ]}}),
    ])

    await state_mgr.handle_file_created(path_idle)
    await state_mgr.handle_file_created(path_active)
    await state_mgr.handle_file_modified(path_active)

    # Both start as spawning/typing
    assert state_mgr.agents["idle-agent"].status == AgentStatus.SPAWNING
    assert state_mgr.agents["active-agent"].status == AgentStatus.TYPING

    # Set active agent's last_activity to now
    state_mgr.agents["active-agent"].last_activity = time.time()

    state_mgr.start_background_tasks()
    await asyncio.sleep(0.5)
    state_mgr.stop_background_tasks()

    # Spawning agent stays spawning (not affected by idle check)
    assert state_mgr.agents["idle-agent"].status == AgentStatus.SPAWNING
    # Active agent went idle (typing → idle after timeout)
    assert state_mgr.agents["active-agent"].status == AgentStatus.IDLE

    import shutil
    shutil.rmtree(tmpdir, ignore_errors=True)


@pytest.mark.asyncio
async def test_all_agents_in_init_message(hub):
    """Init message includes all currently active agents."""
    from server.routes import get_agents_list
    from aiohttp import web

    # Simulate app with state_mgr
    app = web.Application()
    from server.state import AgentStateManager as ASM
    state_mgr = ASM(hub, {})
    app["state_mgr"] = state_mgr

    # Create multiple agents
    tmpdir = tempfile.mkdtemp()
    for i in range(5):
        path = os.path.join(tmpdir, f"s{i}.jsonl")
        with open(path, "w") as f:
            f.write("")
        await state_mgr.handle_file_created(path)

    agents_list = get_agents_list(app)
    assert len(agents_list) == 5

    agent_ids = {a["id"] for a in agents_list}
    for i in range(5):
        assert f"s{i}" in agent_ids

    import shutil
    shutil.rmtree(tmpdir, ignore_errors=True)


@pytest.mark.asyncio
async def test_agent_add_and_remove_sequence(state_mgr, hub):
    """Agents can be added and removed dynamically without issues."""
    tmpdir = tempfile.mkdtemp()

    # Add 3 agents
    paths = []
    for i in range(3):
        path = _make_agent_file(tmpdir, f"seq-{i}.jsonl", [
            _jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
                {"type": "text", "text": f"Agent {i}"}
            ]}}),
        ])
        paths.append(path)
        await state_mgr.handle_file_created(path)
        await state_mgr.handle_file_modified(path)

    assert len(state_mgr.agents) == 3

    # Remove middle agent
    await state_mgr.handle_file_deleted(paths[1])
    assert len(state_mgr.agents) == 2
    assert "seq-0" in state_mgr.agents
    assert "seq-1" not in state_mgr.agents
    assert "seq-2" in state_mgr.agents

    # Add a new agent
    path_new = _make_agent_file(tmpdir, "seq-new.jsonl", [
        _jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "name": "Bash", "input": {"cmd": "test"}}
        ]}}),
    ])
    await state_mgr.handle_file_created(path_new)
    await state_mgr.handle_file_modified(path_new)
    assert len(state_mgr.agents) == 3
    assert state_mgr.agents["seq-new"].status == AgentStatus.RUNNING_COMMAND

    import shutil
    shutil.rmtree(tmpdir, ignore_errors=True)


@pytest.mark.asyncio
async def test_multiple_agents_no_interference(state_mgr, hub):
    """Agent state changes are isolated — changing one doesn't affect others."""
    tmpdir = tempfile.mkdtemp()

    # Create 3 agents
    paths = {}
    for name in ("alpha", "beta", "gamma"):
        path = _make_agent_file(tmpdir, f"{name}.jsonl", [])
        paths[name] = path
        await state_mgr.handle_file_created(path)

    hub.messages.clear()

    # Alpha: Edit → Typing
    with open(paths["alpha"], "a", encoding="utf-8") as f:
        f.write(_jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "name": "Edit", "input": {}}
        ]}}) + "\n")
    await state_mgr.handle_file_modified(paths["alpha"])

    # Beta: Bash → RunningCommand
    with open(paths["beta"], "a", encoding="utf-8") as f:
        f.write(_jsonl_line({"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "name": "Bash", "input": {}}
        ]}}) + "\n")
    await state_mgr.handle_file_modified(paths["beta"])

    # Gamma: stays Spawning (no events)

    assert state_mgr.agents["alpha"].status == AgentStatus.TYPING
    assert state_mgr.agents["alpha"].tool == "Edit"
    assert state_mgr.agents["beta"].status == AgentStatus.RUNNING_COMMAND
    assert state_mgr.agents["beta"].tool == "Bash"
    assert state_mgr.agents["gamma"].status == AgentStatus.SPAWNING
    assert state_mgr.agents["gamma"].tool is None

    # Now Beta's tool finishes
    with open(paths["beta"], "a", encoding="utf-8") as f:
        f.write(_jsonl_line({"type": "user", "message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "t1", "content": "done"}
        ]}}) + "\n")
    await state_mgr.handle_file_modified(paths["beta"])

    # Beta goes to Working, alpha still typing
    assert state_mgr.agents["alpha"].status == AgentStatus.TYPING
    assert state_mgr.agents["beta"].status == AgentStatus.WORKING
    assert state_mgr.agents["gamma"].status == AgentStatus.SPAWNING

    import shutil
    shutil.rmtree(tmpdir, ignore_errors=True)
