# PixOffice 2.0 项目上下文

## 项目概述

PixOffice 2.0 是 AI Agent 团队协作控制中心。将 PixOffice 从「单人只读监控面板」升级为「团队可交互的 Agent 控制中心」，让多用户在共享像素办公室中实时监控、操控和分析 AI Agent 的工作状态。

## 技术栈

- **后端**: Python 3.10+ (aiohttp 异步 HTTP + WebSocket)
- **前端**: Vanilla JS + Chart.js (CDN, 零构建)
- **像素渲染**: box-shadow 像素艺术
- **数据库**: SQLite + aiosqlite (WAL mode)
- **协议**: WebSocket (JSON 消息) + REST API

## 项目结构

```
mpixoffice/                 ← 本目录即为项目代码根目录
├── server/                 # Python 后端
│   ├── app.py              # aiohttp 主服务（create_app + on_startup + error middleware）
│   ├── db.py               # SQLite 数据库操作层 (DatabaseManager)
│   ├── state.py            # 状态管理器 (AgentStateManager)
│   ├── routes.py           # HTTP/WS 路由 + REST API 端点
│   ├── ws_hub.py           # WebSocket 中心 (WebSocketHub: 广播/心跳/昵称/布局版本)
│   ├── watcher.py          # JSONL 事件监听器
│   ├── parser.py           # JSONL 事件解析器
│   ├── types.py            # 类型定义 (Agent, AgentStatus, PermissionRequest)
│   ├── permission.py       # 权限审批处理 (approve/reject)
│   ├── agent_control.py    # Agent 控制操作 (kill/restart)
│   ├── logger.py           # 结构化日志（文件轮转，4个日志文件）
│   └── __init__.py
├── web/                    # 前端
│   ├── index.html          # 主页面
│   └── js/
│       ├── renderer.js         # Canvas 渲染引擎
│       ├── character.js        # 角色渲染（像素 box-shadow）
│       ├── websocket.js        # WebSocket 客户端
│       ├── replay.js           # 会话回放管理器
│       ├── timeline.js         # 甘特图时间线
│       ├── chart-panel.js      # Chart.js 统计图表
│       ├── chat.js             # 聊天组件
│       ├── permission-bubble.js # 权限审批气泡
│       ├── camera.js           # 视口/缩放控制
│       ├── identity.js         # 用户身份/昵称
│       ├── notification.js     # 通知系统
│       ├── palettes.js         # 像素调色板
│       ├── pathfinding.js      # A* 寻路
│       ├── perf-panel.js       # 性能监控面板
│       ├── degradation.js      # 降级策略
│       ├── sound.js            # 音效
│       ├── spawn-effect.js     # 角色出现特效
│       ├── sprite-cache.js     # 像素精灵缓存
│       └── sprite-data.js      # 像素精灵数据
├── tests/                  # 测试
│   ├── test_parser.py
│   ├── test_state.py
│   ├── test_multi_agent.py
│   └── test_error_handling.py
├── migrations/             # SQL 迁移
│   └── 001_init.sql
├── layouts/                # 布局配置
│   └── default.json
├── docs/                   # 文档
├── data/                   # 运行时数据（SQLite, gitignore）
├── logs/                   # 服务端日志（gitignore）
├── start.py                # 一键启动入口
├── config.yaml             # 运行配置
└── requirements.txt        # Python 依赖
```

## 关键架构

### 启动流程

- `start.py` 加载 `config.yaml`，调用 `server/app.py:create_app(config)`
- `app.py` 在 `on_startup` 钩子中按序初始化：`DatabaseManager` → `setup_logging` → `JSONLWatcher` → `AgentStateManager` → `WebSocketHub` → watcher consumer 后台任务
- 组件通过 `app dict` 共享：`app['db_mgr']`, `app['ws_hub']`, `app['state_mgr']`, `app['config']`

### 数据流

```
Claude Code → .jsonl → watcher → parser → state manager → WebSocket hub → browser
                                                         ↕
                                                   SQLite (db.py)
                                                         ↕
                                                   REST API (routes.py)
```

### 前端

- 通过 WebSocket 接收实时状态，使用 IIFE 模块模式
- 像素渲染使用 box-shadow（非 Canvas 绘制），在 `renderer.js` 中管理
- Chart.js 通过 CDN 引入，在 `chart-panel.js` 中封装统计图表

### WebSocket 协议

**服务端 → 客户端**: `init`, `agentUpdate`, `agentRemove`, `layoutSaved`, `layoutConflict`, `userJoin`, `userLeave`, `onlineUsers`, `chatMessage`, `toast`

**客户端 → 服务端**: `sync`, `saveLayout`, `heartbeatAck`, `approvePermission`, `rejectPermission`, `controlAgent`, `sendMessage`, `setNickname`, `chatMessage`, `replayStatus`

### REST API

| 端点 | 说明 |
|------|------|
| `GET /health` | 系统健康检查（运行时间、Agent 数、数据库状态、降级等级） |
| `GET /api/sessions` | 会话列表（可选 `?date=YYYY-MM-DD` 过滤） |
| `GET /api/sessions/{id}` | 单个会话详情（含 Agent 列表） |
| `GET /api/events` | 事件列表（`?session_id=...`） |
| `GET /api/stats` | 工具使用统计（`?session_id=...&agent_id=...`） |

### 配置段（config.yaml）

`server` / `websocket`（心跳） / `database`（SQLite 路径、WAL、保留天数） / `parser`（批量大小、崩溃检测） / `agents`（僵尸/空闲超时） / `performance`（降级阈值） / `logging`（级别、目录、轮转） / `security`（CORS、消息大小限制） / `watch`（JSONL 监控路径） / `timeouts`（Agent 生命周期超时）

## 编码约定

### Python
- 遵循 `.claude/rules/python-coding.md` 规范
- 文件名: snake_case, 类名: PascalCase
- 异步: aiohttp + aiosqlite
- 日志: `logging.getLogger(__name__)`，使用项目统一日志格式

### JavaScript
- 变量/函数: camelCase, 文件: kebab-case
- IIFE 模块模式，通过 `init(opts)` 注入依赖
- 零构建，Chart.js CDN 引入

## 质量门禁

- Python: `ruff check .` + `python -m py_compile`
- JavaScript: `node -c <file>` 语法检查
- 测试: `pytest tests/ -v`（有测试时）
