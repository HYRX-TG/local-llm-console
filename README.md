# Local LLM Console · 本地模型性能控制台

> 通用版本地大模型推理控制台：界面参照 [Basalt](https://github.com/jesdga95/basalt) 的内置控制台，**不绑定引擎**，可接 Basalt / Strata / Ollama / 任意 OpenAI 兼容服务。

![console](https://img.shields.io/badge/engine-Basalt%20%7C%20Strata%20%7C%20Ollama%20%7C%20OpenAI-FF7A3D) ![license](https://img.shields.io/badge/license-MIT-A3B84B)

## 它长什么样

- **顶部**：引擎标识 / 模型 pill / 视图切换（控制台 · 请求 · 聊天）/ 端点
- **控制台**（主视图）
  - **解码**：大号 tok/s 数字 + 60s 历史曲线
  - **预填充**：tok/s + 「上次提示词 N tok，用时 x s · xx% 已缓存」
  - **专家**：VRAM 命中率 + 经 PCIe / CPU / SSD 三档图例 + **576 格六边形专家地图** + SSD 溢出警告
  - **底部面板**：`请求` / `统计` / `槽位` / `硬件` / `日志 N 警告`（警告数实时更新）
- **请求**：左侧过滤器（按 id / 路径 / 模型）+ 「全部 · 活动 · 错误」计数 + 请求列表；点一条看详情。右侧无选中时是聊天输入（发条消息试试）
- **聊天**：流式对话，带「思考」开关与上下文计数
- **底栏**：最新日志滚动 ticker

## 启动方式

**Windows 一键（推荐）**：双击 `start.bat` → 自动起服务并开浏览器 `http://127.0.0.1:8788/`；停止双击 `stop.bat`。

**命令行**（任意系统，只要 Python ≥ 3.9，**只用标准库**，无需 pip install）：

```bash
python server.py            # 默认 8788 端口
python server.py --port 9000
# 浏览器打开 http://127.0.0.1:8788/
```

启动成功标志（控制台会打印）：

```
Local LLM Console:  http://127.0.0.1:8788/
Press Ctrl+C to stop.
```

> 已实测（2026-12-17）：`server.py` 起在 8788，`GET /` 返回 200，`GET /proxy?url=http://127.0.0.1:8080/status` 能拿到引擎 JSON。
> 通过 JS 页面的轮询/SSE（`/metrics` `/slots` `/api/logs/stream`）也能实时刷新——需要引擎（Basalt 8080 或 8084）同时在跑。
> 崩溃排查：若端口被占，`netstat -ano | findstr 8788` 找 PID 杀掉，或换 `--port`。

页面默认连 `http://127.0.0.1:8080`。切换引擎在右上角输入框改地址（回车生效）。

> 为什么需要 `server.py`？Basalt 与 Strata 的 HTTP API **不返回 CORS 头**，浏览器里的页面直接 fetch 它们的 `127.0.0.1:8080` 会被同源策略拦截。`server.py` 提供同源 `/proxy?url=...` 转发（仅允许 127.0.0.1 / localhost 目标），并原样透传 SSE 流。

## 支持的引擎与指标完整度

| 引擎 | 数据源 | 指标完整度 |
|------|--------|-----------|
| **Basalt** | `/metrics` + `/slots` + `/api/logs/stream` + `/api/monitor` | ⭐⭐⭐⭐⭐ 全量（hex map / 日志 / 请求详情 / 硬件） |
| **Strata** | `/metrics` | ⭐⭐⭐ 基础指标（解码/命中/请求列表） |
| **Ollama** | `/api/ps` `/api/tags` | ⭐⭐ 仅模型信息 |
| 任意 OpenAI 兼容 | `/v1/models` | ⭐ 仅模型列表 |

未被引擎提供的字段一律显示 `-`，不编造数据。

## 文件结构

```
local-llm-console/
├── index.html      # 页面骨架
├── style.css       # 深色主题（配色取自 Basalt: --basalt-950 / --ember 等）
├── app.js          # 轮询 / SSE / 图表 / hex map / 各面板 / 聊天
├── server.py       # 静态服务 + CORS 代理（仅标准库，SSE 友好，用 read1）
├── start.bat       # Windows 一键启动（起 server.py 8788）
├── stop.bat        # Windows 一键停止（按端口 8788 杀进程）
├── fonts/          # Geist / Geist Mono（OFL 许可，来自 Basalt）
├── web/mark.svg
└── README.md
```

## 快捷键 / hash

- `#stats` `#slots` `#hw` `#logs` 直接打开对应子面板
- `#requests` `#chat` 直接打开对应视图

## 安全设计

- 代理仅放行 `127.0.0.1` / `localhost` / `::1` 目标，其余 403
- 监听地址固定 `127.0.0.1`，不对外网暴露

## License

MIT（字体 Geist 遵循 SIL OFL，见 `fonts/OFL.txt`）
