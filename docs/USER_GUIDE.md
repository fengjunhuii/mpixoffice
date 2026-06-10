# PixOffice 2.0 — 用户指南

## 项目简介

PixOffice 2.0 是 AI Agent 团队协作控制中心。它监听 Claude Code 产生的 `.jsonl` 会话文件，解析代理活动，通过 WebSocket 将状态更新实时推送到浏览器，以像素角色的形式展示在共享办公室场景中。多用户可以同时查看、操控 Agent，并通过聊天和权限系统协作。

**核心特点**：零 Node.js 依赖、零构建步骤，仅需 Python 3.10+ 即可运行。

---

## 快速开始

### 1. 安装依赖

```bash
pip install -r requirements.txt
```

依赖列表：
- `aiohttp>=3.9` — HTTP/WebSocket 服务器
- `aiosqlite>=0.19` — SQLite 异步操作
- `watchdog>=4.0` — 文件系统监控
- `PyYAML>=6.0` — 配置文件解析

### 2. 启动服务

```bash
python start.py
```

启动后控制台输出：

```
==================================================
  PixOffice 2.0 - Multi-Agent Interactive Control Center
==================================================
[Config] Loaded from /path/to/config.yaml

[Config] Active settings:
  Host: localhost
  Port: 8765
  Watch path: ~/.claude/projects
  Database: data/pixoffice.db

[Server] Starting at http://localhost:8765
[Server] Press Ctrl+C to stop
```

浏览器会自动打开 `http://localhost:8765`。

### 3. 停止服务

按 `Ctrl+C` 正常关闭，释放所有端口。

---

## 配置说明

编辑项目根目录的 `config.yaml`：

```yaml
server:
  host: "localhost"           # 0.0.0.0 可局域网访问
  port: 8765

websocket:
  heartbeat_interval: 15      # 心跳广播间隔（秒）
  heartbeat_timeout: 45       # 连接超时（秒）

database:
  path: "data/pixoffice.db"   # SQLite 数据库路径
  wal_mode: true              # WAL 模式提升并发性能
  max_size_mb: 500            # 数据库最大体积
  retention_days: 30          # 数据保留天数
  cleanup_interval_hours: 24  # 清理间隔

parser:
  batch_size: 100             # 每批解析行数
  crash_detection_seconds: 10 # 解析器崩溃检测超时

agents:
  zombie_timeout_minutes: 10  # 僵尸 Agent 超时
  idle_timeout_minutes: 5     # 空闲超时
  session_idle_close_minutes: 30

performance:
  max_agents_before_degraded: 20   # 降级阈值
  max_agents_before_icon_mode: 50  # 图标模式阈值
  max_event_rate_per_sec: 20
  websocket_max_backlog: 100

logging:
  level: "INFO"               # 日志级别
  dir: "logs"                 # 日志目录
  max_file_mb: 10             # 单文件最大体积
  backup_count: 5             # 轮转备份数

security:
  allowed_origins: []         # 空 = 允许所有来源
  max_message_size_kb: 64     # WebSocket 消息大小限制

watch:
  path: "~/.claude/projects"  # JSONL 文件监控路径

timeouts:
  idle_timeout: 30            # Agent 空闲超时（秒）
  session_timeout: 600        # Agent 会话超时（秒）
```

| 配置项 | 默认值 | 说明 |
|--------|--------|------|
| `server.host` | `localhost` | 服务器监听地址，改为 `0.0.0.0` 可局域网访问 |
| `server.port` | `8765` | 服务器端口，端口被占用时会提示 |
| `websocket.heartbeat_interval` | `15` | WebSocket 心跳广播间隔 |
| `websocket.heartbeat_timeout` | `45` | 无心跳连接超时时间 |
| `database.path` | `data/pixoffice.db` | SQLite 数据库文件路径 |
| `database.wal_mode` | `true` | 启用 WAL 模式提升并发 |
| `database.retention_days` | `30` | 历史数据自动清理天数 |
| `parser.batch_size` | `100` | 解析器每批处理行数 |
| `performance.max_agents_before_degraded` | `20` | Agent 数超过此值进入降级模式 |
| `performance.max_agents_before_icon_mode` | `50` | Agent 数超过此值切换为图标模式 |
| `logging.level` | `INFO` | 日志级别 (DEBUG/INFO/WARNING/ERROR) |
| `watch.path` | `~/.claude/projects` | 监控 Claude Code 会话文件的目录 |
| `timeouts.idle_timeout` | `30` | 代理无活动后变为空闲的等待时间 |
| `timeouts.session_timeout` | `600` | 代理无活动后消失的等待时间 |

---

## 工作原理

```
Claude Code 会话 → .jsonl 文件 → watchdog 监控 → 解析事件 → 状态管理 → WebSocket 广播 → 浏览器渲染
                                                                       ↕
                                                                 SQLite 持久化
                                                                       ↕
                                                                   REST API
```

1. **文件监控**：`watchdog` 递归监控 `watch.path` 目录下的 `.jsonl` 文件变化
2. **事件解析**：解析 JSONL 文件中的 JSON 行，提取代理工具使用、消息、权限请求等事件
3. **状态管理**：`AgentStateManager` 维护代理生命周期（生成→工作→空闲→消失），含僵尸 Agent 检测
4. **实时推送**：通过 `WebSocketHub` 将状态更新推送到所有连接的浏览器客户端，含心跳机制和布局版本管理
5. **前端渲染**：Canvas 2D 绘制办公室场景，包含角色动画、气泡、标签等
6. **数据持久化**：事件和会话信息写入 SQLite，支持历史回放和统计查询
7. **REST API**：提供会话列表、事件时间线、工具使用统计等 HTTP 接口

---

## 界面概览

```
┌──────────────────────────────────────────────────────────────────────┐
│  PixOffice 2.0  [✏编辑]                    [−] 1.0x [+]  已连接 🔇  │
├──────────┬─────────────────────────────────────┬────────────────────┤
│ 工具     │                                     │ 在线用户 / 代理    │
│─────────│                                     │────────────────────│
│ 绘图     │                                     │ ● 用户 Alice       │
│  ▦ 地板  │        Canvas 办公室场景              │ ● 用户 Bob         │
│  ▓ 墙壁  │        (30×16 像素网格)               │────────────────────│
│  ✕ 橡皮擦│                                     │ ● a2aee0a1...      │
│  ➤ 工位  │                                     │   执行命令          │
│─────────│                                     │   最近消息...       │
│ 家具     │                                     │   [终止] [重启]     │
│  桌子    │                                     │                    │
│  椅子    │                                     │ 模型: claude...     │
│  电脑    │                                     │ 状态: 执行命令       │
│  ...     │                                     │ 工具: Bash          │
│─────────│                                     │────────────────────│
│ 布局     │                                     │ 会话日志            │
│  导出JSON│                                     │  10:23 Agent 启动   │
│  导入JSON│                                     │  10:24 Bash: npm... │
│  保存    │                                     │  10:25 权限请求...  │
└──────────┴─────────────────────────────────────┴────────────────────┘
```

### 顶部工具栏

| 元素 | 说明 |
|------|------|
| **PixOffice 2.0** | 项目标题 |
| **编辑/查看** | 切换编辑模式（快捷键 `E`） |
| **− / 1.0x / +** | 缩放控制（1x~10x） |
| **已连接/已断开** | WebSocket 连接状态 |
| **🔇/🔊** | 声音开关（默认关闭） |

### 左侧编辑工具栏（编辑模式下可见）

**绘图工具**：
- **地板** — 绘制自定义颜色地板，点击后出现调色板
- **墙壁** — 绘制墙壁，支持自动拼合
- **橡皮擦** — 擦除墙壁、地板、家具、工位
- **工位** — 放置工位标记，再次点击已有工位可循环切换朝向

**家具**（8种）：桌子、椅子、电脑、书架、植物、台灯、白板、饮水机

**布局操作**：
- **导出 JSON** — 将当前布局下载为 JSON 文件
- **导入 JSON** — 从 JSON 文件导入布局
- **保存到服务器** — 通过 WebSocket 保存布局到服务器（带版本号，支持冲突检测）

### 右侧面板

**在线用户**：
- 显示所有已连接用户的昵称和颜色标识
- 其他用户操作（加入/离开）会实时更新

**代理列表**：
- 显示当前活跃的代理，点击可查看详情

| 字段 | 说明 |
|------|------|
| 代理 ID | 从会话文件名派生 |
| 状态点 | 彩色圆点表示当前状态 |
| 状态文本 | 当前代理状态描述 |
| 消息预览 | 最近一条消息 |
| 终止/重启 | Agent 控制按钮（2.0 新增） |

**会话日志**：
- 实时显示当前会话的事件时间线
- 包含工具调用、消息、权限请求等事件

### 聊天面板

- 底部聊天栏，所有在线用户共享
- 显示发送者昵称和时间戳
- 支持实时消息广播

### 权限审批气泡

- Agent 等待授权时显示黄色脉冲气泡
- 点击气泡可查看权限详情
- 支持「批准」和「拒绝」操作
- 多用户同时操作时显示冲突提示（已被 XX 处理）

### 统计图表面板

- 基于 Chart.js 的工具使用统计
- 可按会话和 Agent 筛选
- 展示工具调用频率和分布

### 会话回放

- 从 REST API 加载历史会话
- 甘特图时间线展示事件时序
- 支持播放/暂停/快进/拖动
- 显示事件详情（工具调用、消息等）

---

## 键盘快捷键

| 快捷键 | 功能 |
|--------|------|
| `E` | 切换编辑/查看模式 |
| `R` | 旋转家具（编辑模式） |
| `Delete` | 删除鼠标下的家具（编辑模式） |
| `Ctrl+Z` | 撤销 |
| `Ctrl+Shift+Z` | 重做 |
| `Ctrl++` | 放大 |
| `Ctrl+-` | 缩小 |
| `Ctrl+滚轮` | 以鼠标为中心缩放 |
| `中键拖拽` | 平移画布 |

---

## 鼠标操作

### 查看模式

| 操作 | 功能 |
|------|------|
| `Ctrl+滚轮` | 以鼠标位置为中心缩放（1x~10x） |
| `中键拖拽` | 平移画布 |

### 编辑模式

| 操作 | 功能 |
|------|------|
| `左键点击` | 放置墙壁/地板/家具/工位 |
| `左键拖拽` | 连续绘制墙壁/地板 |
| `左键点击家具` | 拖拽移动家具 |
| `左键点击工位` | 循环切换朝向（上→右→下→左） |

---

## 多用户协作

### 用户身份

- 首次连接时系统自动分配昵称和颜色
- 用户可在身份面板中修改昵称
- 昵称和颜色通过调色板选择，同步到所有在线用户

### 在线状态

- 服务器广播 `userJoin` / `userLeave` 事件
- 所有客户端实时显示在线用户列表
- WebSocket 心跳机制确保连接状态准确

### 布局冲突检测

- 布局保存带有版本号
- 如果版本落后于服务器版本，服务器返回 `layoutConflict` 消息
- 提示用户当前布局已被其他用户修改

---

## Agent 控制

### 终止 Agent

- 点击代理面板中的「终止」按钮可终止指定 Agent
- 如果 Agent 已被其他用户终止，显示提示「Agent 已被 XX 终止」
- 终止操作会从状态管理器中移除该 Agent

### 重启 Agent

- 点击「重启」按钮可重启已终止的 Agent

### 发送指令

- 可通过代理面板向指定 Agent 发送文本指令
- 消息长度限制 2000 字符
- 指令记录到数据库事件表

---

## 代理状态说明

代理在办公室中以像素角色呈现，不同状态对应不同的视觉效果：

| 状态 | 颜色 | 说明 |
|------|------|------|
| 生成中 | 绿色脉冲 | 代理刚创建，播放生成特效 |
| 工作中 | 绿色 | 代理正在工作 |
| 编写中 | 蓝色 | 代理正在编写代码（气泡显示工具名） |
| 搜索中 | 橙色 | 代理正在搜索 |
| 阅读中 | 紫色 | 代理正在阅读文件 |
| 执行命令 | 深橙色 | 代理正在执行终端命令 |
| 等待授权 | 红色脉冲 | 代理等待用户授权（黄色脉冲气泡） |
| 空闲 | 灰色 | 代理无活动超时，在办公室内随机走动 |
| 消失中 | 红色快速脉冲 | 代理会话超时，播放消失特效 |

### 气泡颜色

- **蓝色气泡** — 显示当前使用的工具名称（如 `Bash`、`Read`）
- **黄色脉冲气泡** — 等待用户授权（可点击审批/拒绝）
- **紫色虚线** — 子代理与父代理之间的连线，附带任务名称

---

## 权限审批系统

1. Agent 执行需要授权的操作时，状态变为「等待授权」
2. 前端显示权限审批气泡（黄色脉冲）
3. 任意在线用户可点击气泡查看详情并「批准」或「拒绝」
4. 多用户同时操作时，先到先得，后到的用户收到「该请求已被 XX 处理」提示
5. 审批后 Agent 状态恢复为「工作中」

---

## 布局系统

### 默认布局

`layouts/default.json` 定义了办公室的初始布局（30×16 网格，3列×2行共 6 个房间）。

布局 JSON 结构：

```json
{
  "version": 1,
  "width": 30,
  "height": 16,
  "tiles": [
    {"x": 0, "y": 0, "type": "wall", "pattern": 0, "color": "#5a5a8e"}
  ],
  "furniture": [
    {"id": "desk-0", "type": "desk", "x": 2, "y": 3, "rotation": 0, "color": "#aa8855"}
  ],
  "seats": [
    {"x": 2, "y": 5, "facing": "down", "assigned_agent": null}
  ]
}
```

| 字段 | 说明 |
|------|------|
| `tiles` | 墙壁和地板的位置数组 |
| `furniture` | 家具的位置和类型（8 种） |
| `seats` | 工位标记，代理创建时自动分配到空工位 |

### 布局操作流程

1. **编辑布局**：点击「编辑」按钮进入编辑模式
2. **修改内容**：使用绘图工具和家具工具修改办公室
3. **撤销/重做**：`Ctrl+Z` / `Ctrl+Shift+Z` 支持多步撤销
4. **导出保存**：
   - 「导出 JSON」下载到本地
   - 「保存到服务器」保存到 `layouts/` 目录（带时间戳和版本号）
5. **导入恢复**：「导入 JSON」从文件加载布局
6. **冲突处理**：如果其他用户已保存更新版本，系统提示版本冲突

---

## 工位分配机制

1. 代理创建时，系统自动分配第一个空闲工位
2. 如果有父代理（子代理任务），子代理放置在父代理相邻位置
3. 没有空闲工位时，代理出现在走廊随机位置
4. 代理消失后，工位自动释放
5. 占用中的工位显示更亮的绿色和右上角圆点标记

---

## 会话回放

1. 通过 REST API 从数据库加载历史会话列表
2. 选择会话后加载事件时间线
3. 甘特图展示各 Agent 的事件时序分布
4. 支持播放/暂停/快进控制
5. 点击事件可查看详细信息（工具名称、输入输出等）

---

## 性能与降级

当 Agent 数量超过配置阈值时，系统自动降级：

| 阶段 | Agent 数量 | 行为 |
|------|-----------|------|
| 正常 | < 20 | 完整像素渲染、动画、特效 |
| 降级 | 20 ~ 50 | 简化动画，降低渲染频率 |
| 图标模式 | > 50 | 仅显示图标，无动画 |

性能面板（`perf-panel.js`）实时显示：
- 当前 FPS
- 事件处理速率
- 活跃 Agent 数量
- 当前降级等级

---

## 声音系统

- 默认关闭，点击工具栏右侧 🔇 按钮开启
- 开启后：
  - 代理创建 → 两段上升音（440Hz → 660Hz）
  - 权限请求 → 双击提示音（520Hz）
- 使用 Web Audio API 合成，无需外部音频文件

---

## 通知系统

- 桌面风格通知，显示在右上角
- 触发事件：Agent 创建/消失、权限请求、用户加入/离开
- 自动消失，不阻塞操作

---

## 目录结构

```
mpixoffice/
├── start.py              # 启动入口
├── config.yaml            # 配置文件
├── requirements.txt       # Python 依赖
├── server/
│   ├── __init__.py       # 包初始化
│   ├── app.py            # 应用工厂 + 中间件 + 启动钩子
│   ├── routes.py         # HTTP/WS 路由 + REST API 端点
│   ├── ws_hub.py         # WebSocket 中心（广播/心跳/昵称/布局版本）
│   ├── state.py          # 代理状态管理（生命周期/僵尸检测）
│   ├── db.py             # SQLite 持久化层（迁移框架）
│   ├── parser.py         # JSONL 解析器
│   ├── watcher.py        # 文件监控
│   ├── types.py          # 数据类型定义
│   ├── permission.py     # 权限审批处理
│   ├── agent_control.py  # Agent 控制操作
│   └── logger.py         # 结构化日志（文件轮转）
├── web/
│   ├── index.html        # 主页面（HTML+CSS+JS）
│   ├── css/              # 样式表
│   └── js/
│       ├── renderer.js       # Canvas 渲染引擎
│       ├── camera.js         # 视口控制
│       ├── character.js      # 角色动画系统
│       ├── websocket.js      # WebSocket 客户端
│       ├── replay.js         # 会话回放管理器
│       ├── timeline.js       # 甘特图时间线
│       ├── chart-panel.js    # Chart.js 统计图表
│       ├── chat.js           # 聊天组件
│       ├── permission-bubble.js # 权限审批气泡
│       ├── identity.js       # 用户身份/昵称
│       ├── notification.js   # 通知系统
│       ├── perf-panel.js     # 性能监控面板
│       ├── degradation.js    # 降级策略
│       ├── pathfinding.js    # A* 寻路算法
│       ├── sprite-data.js    # 精灵数据
│       ├── sprite-cache.js   # 精灵缓存
│       ├── palettes.js       # 调色板
│       ├── spawn-effect.js   # 生成/消失特效
│       └── sound.js          # 音效管理
├── layouts/
│   └── default.json      # 默认办公室布局
├── migrations/
│   └── 001_init.sql      # 数据库迁移
├── data/                  # 运行时数据（SQLite, gitignore）
├── logs/                  # 服务端日志（gitignore）
├── docs/
│   ├── screenshot.png    # 项目截图
│   └── USER_GUIDE.md     # 本文档
└── tests/                # 单元测试
    ├── test_parser.py
    ├── test_state.py
    ├── test_multi_agent.py
    └── test_error_handling.py
```

---

## 日志系统

服务端产生 4 个日志文件（位于 `logs/` 目录）：

| 文件 | 内容 | 级别 |
|------|------|------|
| `server.log` | 所有 server.* 日志 | 配置级别（默认 INFO） |
| `parser.log` | JSONL 解析器日志 | DEBUG |
| `db.log` | 数据库操作日志 | DEBUG |
| `error.log` | 错误和严重错误 | ERROR+ |

日志文件自动轮转，按 `config.yaml` 中 `logging` 段配置。

---

## WebSocket 协议

### 服务器 → 客户端

| 消息类型 | 触发时机 | 字段 |
|---------|---------|------|
| `init` | 连接时 / 同步请求 | `layout`, `agents`, `layoutVersion`, `performanceConfig` |
| `agentUpdate` | 代理状态变化 | `agent`（id, name, status, tool, model, position, facing, paletteId, parentId, owner） |
| `agentRemove` | 代理消失 | `agentId` |
| `layoutSaved` | 布局保存完成 | `path`, `version`, `modifiedBy` |
| `layoutConflict` | 布局版本冲突 | `currentVersion`, `yourVersion`, `modifiedBy` |
| `userJoin` | 用户加入 | `nickname`, `paletteId` |
| `userLeave` | 用户离开 | `nickname` |
| `onlineUsers` | 在线用户列表变化 | `nicknames`, `users` |
| `chatMessage` | 聊天消息 | `nickname`, `text`, `timestamp` |
| `toast` | 提示消息 | `message` |

### 客户端 → 服务器

| 消息类型 | 说明 | 关键字段 |
|---------|------|---------|
| `sync` | 请求完整状态 | — |
| `heartbeatAck` | 心跳确认 | — |
| `saveLayout` | 保存布局 | `layout`, `version` |
| `setNickname` | 设置昵称 | `nickname`, `paletteId` |
| `chatMessage` | 发送聊天 | `text` |
| `approvePermission` | 批准权限 | `requestId` |
| `rejectPermission` | 拒绝权限 | `requestId` |
| `controlAgent` | 控制 Agent | `agentId`, `action`（kill/restart） |
| `sendMessage` | 向 Agent 发送指令 | `agentId`, `text` |
| `replayStatus` | 回放状态变更 | `isReplaying` |

---

## REST API

### 健康检查

```
GET /health
```

返回系统状态，包括运行时间、活跃 Agent 数、WebSocket 连接数、数据库状态和降级等级。

```json
{
  "status": "ok",
  "uptime_seconds": 3600,
  "active_agents": 3,
  "active_sessions": 2,
  "websocket_connections": 5,
  "db_size_mb": 1.2,
  "db_writable": true,
  "parser_alive": true,
  "degradation_level": 0
}
```

### 会话列表

```
GET /api/sessions
GET /api/sessions?date=2026-06-10
```

### 会话详情

```
GET /api/sessions/{session_id}
```

返回单个会话详情，包含 Agent 列表。

### 事件列表

```
GET /api/events?session_id=xxx
```

返回指定会话的所有事件，按时间升序排列。

### 工具使用统计

```
GET /api/stats?session_id=xxx
GET /api/stats?session_id=xxx&agent_id=yyy
```

返回指定会话的工具使用统计，可按 Agent 筛选。

---

## 常见问题

### 端口被占用

```
[Error] Port 8765 is already in use.
```

解决方案：
- 关闭占用端口的进程
- 或修改 `config.yaml` 中的 `server.port`

### 浏览器未自动打开

手动访问 `http://localhost:8765`

### 代理不显示

检查 `config.yaml` 中 `watch.path` 是否指向正确的 Claude Code 项目目录（默认 `~/.claude/projects`）。确保 Claude Code 正在运行并产生 `.jsonl` 会话文件。

### 数据库文件过大

数据库会按 `database.retention_days` 配置自动清理。如需手动清理，可停止服务后删除 `data/pixoffice.db`，下次启动会自动重建。

### 运行测试

```bash
python -m pytest tests/ -v
```

---

## 技术栈

| 层级 | 技术 |
|------|------|
| 后端 | Python 3.10+, aiohttp, aiosqlite, watchdog, PyYAML |
| 前端 | HTML5 Canvas 2D, 原生 JavaScript (无框架), Chart.js (CDN) |
| 数据库 | SQLite + aiosqlite (WAL mode) |
| 通信 | WebSocket (aiohttp) + REST API |
| 音效 | Web Audio API (合成音效，无外部文件) |
| 日志 | Python logging + RotatingFileHandler |
| 测试 | pytest, pytest-asyncio |
