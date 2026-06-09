# PixOffice 2.0 项目上下文

## 项目概述

PixOffice 2.0 是 AI Agent 团队协作控制中心。将 PixOffice 从「单人只读监控面板」升级为「团队可交互的 Agent 控制中心」，让多用户在共享像素办公室中实时监控、操控和分析 AI Agent 的工作状态。

## 技术栈

- **后端**: Python 3.10+ (aiohttp 异步 HTTP + WebSocket)
- **前端**: Vanilla JS + Chart.js (CDN, 零构建)
- **像素渲染**: box-shadow 像素艺术
- **数据库**: SQLite + aiosqlite
- **协议**: WebSocket (JSON 消息)

## 项目结构

```
mpixoffice/                 ← 本目录即为项目代码根目录
├── server/                 # Python 后端
│   ├── app.py              # aiohttp 主服务（create_app + on_startup）
│   ├── db.py               # SQLite 数据库操作层 (DatabaseManager)
│   ├── state.py            # 状态管理器 (AgentStateManager)
│   ├── routes.py           # WebSocket 消息路由
│   ├── ws_hub.py           # WebSocket 房间管理 (WsHub)
│   ├── watcher.py          # JSONL 事件监听器
│   ├── parser.py           # JSONL 事件解析器
│   ├── types.py            # 类型定义
│   ├── permission.py       # 权限审批处理
│   ├── agent_control.py    # Agent 控制操作
│   ├── logger.py           # 结构化日志（文件轮转）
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

- `start.py` 加载 `config.yaml`，调用 `server/app.py:create_app(config)`
- `app.py` 在 `on_startup` 钩子中初始化：db_mgr → watcher → state_mgr → 心跳任务
- 组件通过 `app dict` 共享：`app['db_mgr']`, `app['ws_hub']`, `app['config']`
- 前端通过 WebSocket 接收实时状态，使用 IIFE 模块模式
- 像素渲染使用 box-shadow（非 Canvas 绘制），在 `renderer.js` 中管理

## 编码约定

### Python
- 遵循 `.claude/rules/python-coding.md` 规范
- 文件名: snake_case, 类名: PascalCase
- 异步: aiohttp + aiosqlite

### JavaScript
- 变量/函数: camelCase, 文件: kebab-case
- IIFE 模块模式，通过 `init(opts)` 注入依赖
- 零构建，Chart.js CDN 引入

## 质量门禁

- Python: `ruff check .` + `python -m py_compile`
- JavaScript: `node -c <file>` 语法检查
- 测试: `pytest tests/ -v`（有测试时）
