# 业务规则摘要

细节以代码与专题文档为准；**勿静默改口径**。

## 信号卡片评估（Node）

来源：`development.md` §4、§7

- 锚点时间：`signal_at`（缺省 `created_at`）
- 未入场不计胜率
- 任意 TP = 赢；先 SL = 输；N 档 TP 各平 1/N
- 主力 BTC/ETH 等：**自动交易排除**（`isAutoTradeExcludedMajorSymbol`）

## 频道与下单白名单

| 来源 | Discord 雪花频道 | Telegram 群 |
|------|------------------|-------------|
| 自动下单 | `BITGET_AUTO_TRADE_CHANNEL_IDS` + Debug toggles | **`channel_profiles.json` → `placeAnOrder`  only** |
| 转发/CDP | — | `send` 列表（**不能**单独授权下单） |

依据：`trade-platform-toggles.js`, `telegram-auto-trade.js`, `telegram/listen.py` 注释。

## Discord 信号频道

- 配置：`discord-signal-config.js` + parser 映射
- 新频道：parser + 可选 `discord-signal-staged-trade.js`

## OI 形态推送（Python）

- TG 卡片经 `pattern_emit_gate`（MTF、共振 tier、暂停形态等）
- **Agent A/B/C、`shadowVeto` 不拦实盘**
- 实盘仅 Node `shouldPushToTradePlatform`

权威：[`signals-and-decision-logic.md`](../../../discord-collector/oi_mornitor/docs/signals-and-decision-logic.md)

## telegram `#prom`

- 标签非币种；10 分钟内合并 TP/SL → `mergeWindowMs: 600000`
- 见 `.cursor/rules/telegram-listen.mdc`

## 禁止随意修改

- 第二套卡片表
- 用 OI 替代 Node 现价
- 档位计价改到 oi_mornitor
- `#prom` 语义

见 `development.md` §8。