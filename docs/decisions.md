# 架构与产品决策（摘录）

记录已体现在代码中的重大选择，便于 Agent 不重复争论。详细 OI 决策见 `oi_mornitor/docs/signals-and-decision-logic.md`。

| 日期 | 决策 | 依据 |
|------|------|------|
| — | 不用 Discord Bot Token，用 CDP 附加已登录 Chrome | `development.md` §1 |
| — | 卡片单表 `discord_signal_cards`，不建第二套归档表 | `development.md` §8 |
| — | 实盘下单仅 Node：`shouldPushToTradePlatform`；OI Agent 只读 | `signals-and-decision-logic.md` §1 |
| — | Telegram 群下单只认 `placeAnOrder`，不认 `send` | `trade-platform-toggles.js` 文件头 |
| — | `telegram/listen.py` 由 `collect:ui` supervisor 守护（非仅 UI 页） | `telegram-supervisor.mjs` 注释 |
| 2026-12 | 小程序 / 核动力频道等与 TG 展示相关改动在 discord-collector 内 | commit `528b093` |

**新增决策**：在本文件追加一行，并链接 PR/commit。