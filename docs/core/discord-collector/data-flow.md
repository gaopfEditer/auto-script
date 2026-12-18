# 业务数据流（discord-collector）

## 1. Discord 消息主路径

```
Chrome (已登录)
  → cdp-ws-monitor (Gateway)
  → discord-message-ingest
       ├→ discord_messages (MySQL)
       └→ discord-signal-card-service（若频道在信号配置内且过 dedup）
            ├→ discord_signal_cards
            ├→ Telegram（discord-signal-telegram / 卡片推送）
            ├→ Webhook（可选）
            ├→ CARD_SINK → oi_mornitor (/ws/cards, POST /api/cards)
            └→ Bitget/WEEX（频道白名单 + trade-platform-toggles）
```

Mermaid 原图：[`development.md`](../../../discord-collector/docs/development.md) §4。

## 2. 外部建卡路径

| 来源 | 入口 | 存储 |
|------|------|------|
| telegram `listen.py` | `POST /api/v1/cards` | 同上 + 可选 inject Show 消息 |
| 开放 API / 脚本 | `card-archive-api.js` + `CARDS_API_KEY` | 同上 |
| kolvip / 回溯 | `kolvip-*`, `*-backfill-api.js` | 同上或辅助表 |

格式：[`cards-api.md`](../../../discord-collector/docs/cards-api.md)。

## 3. 读路径（Vue）

```
collector-ui-vue  fetch('/api/...') + WebSocket
  → collector-ui-server
  → store.js / 专用 service
```

实时：`broadcast("message" | "meta", …)`，见 [`websocket-push-architecture.md`](../../../discord-collector/docs/websocket-push-architecture.md)。

## 4. OI 路径（独立）

```
radar.scan_once → pattern_monitor → notify_telegram（形态 TG）
                → pattern_alert_stats（胜率库 JSON）
```

**不**经过 `discord_signal_cards`，除非经 CARD_SINK 写入沙盒/卡片逻辑。

## 5. 回答「谁创建/更新卡片？」

| 动作 | 负责 |
|------|------|
| 创建 Discord 信号卡 | `discord-signal-card-service.js` |
| 创建 TG 群卡 | `telegram/listen.py` → API |
| 合并/补 TP（10min 窗） | API `mergeWindowMs` + 服务端合并逻辑 |
| 更新 progress / 评估 | `card-level-progress.js`, `card-eval-*` |
| 更新执行态 | Bitget/WEEX order service |

## 6. 定时/后台节奏（摘要）

| 任务 | 约略节奏 | 模块 |
|------|----------|------|
| 现价扫描 | ~5min | `card-price-monitor` |
| 档位检查 | `CARD_LEVEL_CHECK_MS`（默认 1h） | `card-level-progress` |
| 评估到期结算 | 到期触发 | `card-backtest-engine` |
| TP1 保本 | ~30s | 交易所 service |
| 评估维护 CLI | cron 可选 | `card-eval-pending-settle-cli.js` |

完整 cron：**UNKNOWN**（以本机/运维配置为准）。