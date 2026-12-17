# Local LLM Console · 本地模型性能控制台

> 一个单文件前端 + 零依赖 Python 代理，给**任意本地大模型推理服务**做实时性能看板。
> 灵感来自 Basalt 内置面板，但**不绑定任何引擎**。

---

## 为什么做这个

本地跑模型的引擎（Basalt / Strata / Ollama / vLLM / LM Studio / Ninja…）各自有内置面板，但：

- 面板只服务自家引擎，换引擎就看不到数据
- 大多数引擎**不返回 CORS 头**，浏览器里的页面读不到它们的 `/metrics`
- 想横向对比不同引擎，没有统一视图

这个项目解决这三点：**一套界面适配所有引擎，靠本地代理绕开 CORS**。

---

## 特性

| 特性 | 说明 |
|------|------|
| **自动引擎识别** | 依次探测 Basalt / Strata / Ollama / OpenAI 兼容接口，自动选适配器 |
| **零依赖** | 纯 Python 标准库 + 原生 JS，不需要 npm / pip install |
| **绕开 CORS** | 同源代理 `/proxy?url=...`，只允许 `127.0.0.1`/`localhost` 目标 |
| **实时指标** | decode tok/s、prefill tok/s、TTFT、专家缓存命中率、草稿接受率 |
| **缓存分层可视化** | VRAM / PCIe / CPU / SSD 四段占比条 + 专家槽位六边形图 |
| **请求历史表** | 最近 12 条请求的 prompt/生成/TTFT/decode/命中/草稿 |
| **可切端点** | 输入框或预设下拉，随时切换 8080/11434/8000/1234/8096 |

---

## 快速开始

```bash
python server.py            # 默认 8788 端口
# 或
python server.py --port 9000
```

浏览器打开 <http://127.0.0.1:8788/>

页面顶部会自动连接 `http://127.0.0.1:8080`（Basalt 默认端口）。要连别的引擎：

- 点预设下拉（Ollama / vLLM / LM Studio / Ninfer）
- 或直接改输入框里的地址，回车

---

## 支持的引擎与指标完整度

| 引擎 | 探测端点 | 指标完整度 |
|------|---------|-----------|
| **Basalt** | `/metrics` + `/slots` | ⭐⭐⭐⭐⭐ 全量（含缓存分层、草稿接受） |
| **Strata** | `/metrics` | ⭐⭐⭐⭐ 大部分 |
| **Ollama** | `/api/ps` + `/api/tags` | ⭐⭐ 仅模型信息（无逐请求计时） |
| **vLLM** | `/v1/models`（标准 OpenAI） | ⭐⭐ 需 vLLM 的 `/metrics` 才有全量 |
| **LM Studio** | `/v1/models` | ⭐⭐ 同上 |
| 任意 OpenAI 兼容 | `/v1/models` | ⭐ 仅模型列表 |

> Ollama / vLLM 的逐请求 decode 速度需要在客户端计时，面板会如实显示"—"而不是编造数据。

---

## 安全设计

代理只接受白名单主机：

```python
ALLOWED_HOSTS = {"127.0.0.1", "localhost", "::1"}
```

非本地目标返回 403。绑定地址固定 `127.0.0.1`，不对外暴露。

---

## 文件结构

```
local-llm-console/
├── index.html    # 单文件前端（原生 JS，无构建）
├── server.py     # 静态服务 + CORS 代理（标准库）
└── README.md
```

---

## 接入到工作流

把引擎的 OpenAI 兼容端点填到任意客户端：

```
http://127.0.0.1:8080/v1/chat/completions
```

面板顶部"模型"字段就是客户端要填的 model id。以 WorkBuddy 为例，写入 `models.json`：

```json
{
  "id": "Qwen4-35B-A3B",
  "name": "Qwen4-35B-A3B 256K（本地 Basalt）",
  "vendor": "Basalt",
  "url": "http://127.0.0.1:8080/v1/chat/completions",
  "apiKey": "local",
  "supportsToolCall": true,
  "supportsReasoning": true,
  "contextWindow": 262144,
  "maxInputTokens": 250000,
  "maxOutputTokens": 32768
}
```

---

## 已知限制

- 只能读**已暴露 HTTP 端点**的引擎；纯 CLI 引擎（llama.cpp main）需先起 server 模式
- 前端 2 秒轮询，非 WebSocket 推送（足够看趋势，不适合微秒级分析）
- 指标字段随引擎版本变化，适配器可能需要小幅更新

---

## License

MIT
