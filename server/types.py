from dataclasses import dataclass, field
from enum import Enum
from typing import Optional, Tuple


class AgentStatus(Enum):
    SPAWNING = "spawning"
    WORKING = "working"
    TYPING = "typing"
    SEARCHING = "searching"
    READING = "reading"
    RUNNING_COMMAND = "running_command"
    WAITING_PERMISSION = "waiting_permission"
    IDLE = "idle"
    DESPAWNING = "despawning"


@dataclass
class Agent:
    id: str
    name: str
    session: str
    model: str = ""
    provider: str = ""
    status: AgentStatus = AgentStatus.SPAWNING
    tool: Optional[str] = None
    last_message: str = ""
    last_activity: float = 0.0
    position: Tuple[int, int] = (0, 0)
    facing: str = "down"
    palette_id: int = 0
    parent_id: Optional[str] = None
    owner: str = ""
    is_zombie: bool = False


@dataclass
class PermissionRequest:
    request_id: str
    agent_id: str
    tool_name: str
    tool_input: str
    timestamp: str
    status: str  # pending / approved / rejected / expired / superseded


@dataclass
class LayoutTile:
    x: int
    y: int
    type: str  # floor / wall
    pattern: int = 0
    color: str = "#888888"


@dataclass
class Furniture:
    id: str
    type: str  # desk/chair/pc/bookshelf/plant/lamp/whiteboard/cooler
    x: int
    y: int
    rotation: int = 0  # 0/90/180/270
    color: str = "#aa8855"


@dataclass
class Seat:
    x: int
    y: int
    facing: str = "down"
    assigned_agent: Optional[str] = None


@dataclass
class LayoutData:
    tiles: list = field(default_factory=list)
    furniture: list = field(default_factory=list)
    seats: list = field(default_factory=list)
    width: int = 20
    height: int = 27
