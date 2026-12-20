# 信号频道月度评估（跟单 · Telegram）

按月对比各信号源近 **30 天** 本地 eval / 带单镜像，产出可存档的 JSON + Markdown，便于跟单前参考与每月 30 号复盘。

## 产出位置

`discord-collector/data/signal-channel-reviews/`

| 文件 | 含义 |
| --- | --- |
| `latest.json` / `latest.md` | 最近一次跑批 |
| `snapshots/YYYY-MM.json` | 当月快照（环比上月同文件） |
| `reports/YYYY-MM.md` | 当月人类可读报告 |

## 前端 Tab

collect:ui → **Show / 博主胜率**（`/show/rank`）切 **频道画像**：与榜单共用 **时间窗口 + 来源** 勾选；评分由各频道当前窗口 **本地 history** 计算。顶栏 `/profiles` 会跳到该页。月度 JSON 跑批仍见下方 CLI。

## 跑批

```bash
cd auto-script/discord-collector
node scripts/run-signal-channel-monthly-review.mjs
# 或
pnpm run signal-channel:monthly-review
```

可选：`--period 2025-12` 只改报告标题与文件名，指标仍来自当前本地 `rank-30` / 博主镜像。

**前置：** `telegram-sig` / `binance-copy-sig` 已同步（collect:ui 或常规 sync）；频道列表来自 `binance_copy_trading_signals.yaml` + `telegram/channel_profiles.json`（跳过 `notSet`）。

## 指标口径

- 胜率、盈利因子、最大回撤、单笔期望：仅 **已结算** history 行；R 优先用行内 `r`，否则 `pnl_pct`。
- 平均持仓：`open_time` → `close_time`（上海墙钟标签与 ISO 同 copy-lead-profile 解析）。
- **不含** 实盘杠杆均值（镜像无统一杠杆字段时不编造）；报告内会提示滑点/手续费/延迟须单独验证。
- 综合评分 0–100、风险等级、系统结论：见 `src/signal-channel-monthly-review.js` 内规则（可版本化调整）。

## AI 叙述层（可选）

若要把 Markdown 扩写成投研口吻段落，使用固定提示词：

`docs/prompts/signal-channel-monthly-review.prompt.md`

把 `latest.json` 或 `reports/YYYY-MM.md` 贴入用户消息即可；**数值以 JSON 为准**，模型只许解释不许改数。

## 定时（每月 30 号）

OpenMausBot 自动化或本机 cron 调用上述脚本即可。跑完后将 `monthOverMonthSummary` 与 ★ favorite 频道评分变化摘要发到交易员对话（见项目内自动化「信号频道月度评估」）。