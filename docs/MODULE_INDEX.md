# 模块索引

## P0 — discord-collector

| 路径 | 职责 |
|------|------|
| `src/collector-ui-server.js` | HTTP :3851、WebSocket、`register*` 装配 |
| `src/cdp-ws-monitor.js` | Discord Gateway CDP |
| `src/discord-message-ingest.js` | 消息落库 |
| `src/discord-signal-card-service.js` | 信号 → 卡片 |
| `src/store.js` | MySQL 迁移与查询 |
| `collector-ui-vue/` | Vue3 管理端 |
| `oi_mornitor/` | Python OI / 形态 / TG 形态卡片（:8765） |
| `news_mornitor/` | 平台热点（:8770，由 collect:ui 守护） |
| `content_board/` | 内容板（代理） |
| `docs/` | **既有详细开发文档（优先复用）** |

→ 详解 [`core/discord-collector/module-map.md`](./core/discord-collector/module-map.md)

## P1 — telegram

| 路径 | 职责 |
|------|------|
| `listen.py` | Telethon 实时监听、主群建卡 |
| `cards_client.py` | `POST /api/v1/cards` |
| `trade_signal_detect.py` | 规则解析多空/TP/SL/#prom |
| `poll_groups.py` / `list_groups.py` | 轮询 / 调试 |

→ 详解 [`core/telegram/overview.md`](./core/telegram/overview.md)

## P2 — 其它

见 [`inventory/other-modules.md`](./inventory/other-modules.md)。

## 跨模块依赖（摘要）

```mermaid
flowchart LR
  TG[telegram/listen.py] -->|HTTP CARDS_API| DC[discord-collector :3851]
  DC -->|telegram-supervisor| TG
  DC -->|Discord 卡片| TG2[Telegram 推送]
  DC -->|CARD_SINK| OI[oi_mornitor :8765]
```

**无共享 Python/Node 包**：`telegram/` 与 `discord-collector/` 为兄弟目录；集成靠 **HTTP API + env + channel_profiles.json**。