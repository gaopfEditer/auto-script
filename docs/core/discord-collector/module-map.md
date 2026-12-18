# 模块依赖与修改影响地图

## 消息进入 → 卡片（核心链）

| 步骤 | 模块 | 修改影响 |
|------|------|----------|
| 1. WebSocket 帧 | `cdp-ws-monitor.js`, `discord-gateway-zlib.js` | 全站 Discord 采集中断 |
| 2. 频道配置 | `discord-signal-config.js` + env | 仅影响配置的频道 |
| 3. 解析 | `discord-signal-parsers.js`, `discord-signal-pipeline.js` | 单频道信号形态 |
| 4. 去重/上下文 | `discord-context-cache.js`, dedup 表 | 重复卡、漏卡 |
| 5. 建卡 | `discord-signal-card-service.js` | TG、下单、评估、OI sink 全下游 |
| 6. 持久化 | `store.js` | 所有读库 API + 离线 stub |

## 卡片之后（并行消费）

| 需求 | 模块 | 影响面 |
|------|------|--------|
| 现价提醒 | `card-price-monitor.js` | TG/通知，不改卡结构 |
| 档位 TP/SL 进度 | `card-level-progress.js` | `progress_json`、评估 |
| 自动评估 | `card-backtest-engine.js` | 胜率口径 |
| 人工评估页 | `card-eval-api.js`, `CardEvalView.vue` | `/eval` |
| Bitget/WEEX | `bitget-order-service.js`, `weex-order-service.js` | 实盘 |
| TG 群自动单 | `telegram-auto-trade.js` + `channel_profiles.json` | 仅 placeAnOrder 群 |
| OI 外送 | `CARD_SINK` 相关（见 config） | OI 沙盒/卡片逻辑 |

## 装配单点

**`collector-ui-server.js`**：新增 HTTP 路由必须在此 `register*`；新增后台任务通常在此 `start*`。

## OI（子树，独立进程）

| 区域 | 路径 |
|------|------|
| HTTP | `oi_mornitor/server.py` |
| 扫描 | `oi_mornitor/radar.py`, `pattern_monitor.py` |
| TG 形态卡 | `oi_mornitor/notify_telegram.py` |
| 门禁 | `oi_mornitor/pattern_emit_gate.py` |
| Agent 只读 | `oi_mornitor/agent_decision.py` |

修改 OI **不**应替代 Node 现价；修改 Node 卡片 **不**应直连 OI 取 Binance 价（见仓库规则）。

## Vue 新页检查清单

`uiMode.js` → `vite.config.js` → `router/index.js` → `views/*`（见 development.md §5.2）。

## 速查表

与 development.md §6 一致，见 [development-guide.md](./development-guide.md)。