# API 与实时通道索引

**装配点**：`src/collector-ui-server.js`（`register*` + 少量 `app.get/post`）。

## 开放建卡（外部集成）

| 方法 | 路径 | 文档 |
|------|------|------|
| POST | `/api/v1/cards` | [cards-api.md](../../../discord-collector/docs/cards-api.md) |
| GET | `/api/v1/cards` | 同上 |
| GET | `/api/v1/cards/eval/*` | 同上 |

鉴权：`CARDS_API_KEY`（`requireOpenApiKey`）。

## Discord 信号（内部）

`registerDiscordSignalRoutes` — `discord-signal-api.js`（Show、频道、消息批等）。

## 卡片归档 / 评估 / 校验

| 注册函数 | 文件 |
|----------|------|
| `registerCardArchiveRoutes` | `card-archive-api.js` |
| `registerCardEvalRoutes` | `card-eval-api.js` |
| `registerCardValidateRoutes` | `card-validate-api.js` |

## Telegram 相关（Node 侧）

| 注册函数 | 文件 |
|----------|------|
| `registerTelegramPromRoutes` | `telegram-prom-api.js` |
| `registerTelegramLiveRoutes` | `telegram-live-api.js` |
| `registerTelegramGroupEvalRoutes` | `telegram-group-eval-api.js` |
| `registerTelegramBackfillRoutes` | `telegram-backfill-api.js` |

## 交易

`registerBitgetRoutes`, `registerWeexRoutes`, `registerCopyAutotradeRoutes`, `registerTodayAutotradePnlRoutes` 等。

## 代理子服务

| 前缀/代理 | 目标 |
|-----------|------|
| OI | `:8765`（形态 radar iframe） |
| content_board | `content-board-proxy.js` |
| news | `news-mornitor-proxy.js` → `:8770` |
| youtube-fetch | `youtube-fetch-proxy.js` |

## WebSocket

路径与事件种类：[`websocket-push-architecture.md`](../../../discord-collector/docs/websocket-push-architecture.md)。

## OI 自有 API

见 `oi_mornitor/server.py` 路由表；权威列表以文件内 `app.router.add_*` 为准。  
Agent/门禁：`/api/pattern-alert-stats`, `/api/agent-decision/screen`, `/api/telegram-backfill/*` 等。

## Debug（本机）

`/api/debug/telegram`, `/api/debug/oi-telegram-push`, trade toggles 等 — **勿作为生产契约**。