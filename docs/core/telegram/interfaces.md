# telegram 对外接口

## → discord-collector（出站）

| 接口 | 实现 | 配置 |
|------|------|------|
| `POST /api/v1/cards` | `cards_client.py` | `CARDS_API_BASE_URL`, `CARDS_API_KEY`（`discord-collector/.env`） |
| 频道头像/名称 | `resolve_channel_profile` | `channel_profiles.json` |

契约：[cards-api.md](../../../discord-collector/docs/cards-api.md)。

## ← discord-collector（入站/读配置）

| 消费方 | 读取 |
|--------|------|
| `telegram-channel-profiles.js` | `placeAnOrder`, `send`, 群展示名 |
| `telegram-auto-trade.js` | `placeAnOrder` 白名单 |
| `telegram-prom-api.js` | prom 建卡相关 |
| `telegram-live-api.js` | 可选 sqlite 路径 `TELEGRAM_LIVE_SQLITE_PATH` |
| `telegram-group-eval-api.js` | 按 channelId 评估卡片 |

路径：默认 `../telegram/channel_profiles.json`（相对 discord-collector）。

## 进程管理

| 接口 | 说明 |
|------|------|
| `startTelegramSupervisor` | `scripts/telegram-supervisor.mjs` |

Env：`TELEGRAM_LISTEN_AUTO_START`, `TELEGRAM_LISTEN_PYTHON`, `TELEGRAM_SUPERVISOR_INTERVAL_MS`（见 `config.js`）。

## 无 HTTP Server

`telegram/` **不监听端口**；全部为客户端脚本。

## Webhook

**本模块无独立 Webhook**；若存在 TG Bot 发消息，走 DC `TELEGRAM_SEND_URL` / Bot API，非 `listen.py`。