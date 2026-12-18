# discord-collector 架构（进程视角）

## 主进程

**`node scripts/pre-collect-ui.mjs`** → 启动 **`src/collector-ui-server.js`**（Express + WS，默认 `127.0.0.1:3851`）。

在同进程/子进程中装配（依据 `collector-ui-server.js` import 与 `register*`）：

| 组件 | 说明 |
|------|------|
| CDP 监控 | `cdp-ws-monitor.js` → Gateway |
| 消息 ingest | `discord-message-ingest.js` |
| 信号卡片 | `discord-signal-card-service.js` |
| 现价/档位 | `card-price-monitor.js`, `card-level-progress.js` |
| 评估 | `card-eval-api.js` |
| Discord→TG | `discord-telegram-message-push.js` |
| 交易 | `bitget-*`, `weex-*`, `telegram-auto-trade.js` |
| 社区 | `community-api.js` |
| OI 代理 | 转发 `/api` 到 `:8765`（形态页 iframe） |

## 由 collect:ui 守护的子服务

| 服务 | 触发 | 入口 |
|------|------|------|
| OI Monitor | `OI_AUTO_START` | `oi_mornitor/run.py` :8765 |
| news_mornitor | `NEWS_AUTO_START` | `news_mornitor/run.py` :8770 |
| telegram listen | `TELEGRAM_LISTEN_AUTO_START` 等 | `../telegram/listen.py` via `telegram-supervisor.mjs` |

## 备用入口

- `src/index.js` — 采集无 UI（`pnpm start` / `collect`）

## 前端构建

- `pnpm run ui:build` → `collector-ui-vue` + OI 前端 + tg-priority-miniapp → `public/`

## 与仓库架构关系

见 [`docs/ARCHITECTURE.md`](../../ARCHITECTURE.md)。