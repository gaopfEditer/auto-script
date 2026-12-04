# settle-source-pnl.py

按给定时间范围，分别结算三类来源的路径盈亏（每日 + 合计）：

1. **kolvip** — `discord-collector/config/kolvip-autotrade.json` 里的巨鲸 / ju-jing 白名单（华尔街女王、零下二度、kacang-团队、FX-黄金信号、币安杀手、熬鹰）。
2. **Telegram 群** — collect:ui `sourceBucket=telegram` 的群/频道（含 placeAnOrder 与其它 listener，例如 Leo、Nine Call、砸锅卖铁去炒币、[KAI]、熊猫說交易，以及 Ashley、Aura、胖猫社区等）。
3. **跟单信号** — 仅 `python-ai-operate/config/binance_copy_trading_signals.yaml` 里已启用的币安带单员。**不是**自动下单白名单，也不会把 kolvip / Telegram / Discord 混进来。

三类互不重叠。精选 8、币安广场 `binance_square_signals.yaml`、其它 kolvip.vip 频道默认排除，可用 `--include-jingxuan8` / `--include-plaza` / `--include-other-kolvip` 单独列示。

本脚本是对照本机真实数据源手写的，**不是** OpenMausBot 自动生成。需要本机已在跑的 collect:ui（默认 `http://127.0.0.1:3851`）。不要重启 collect:ui。

## 怎么跑

脚本路径：

`discord-collector/scripts/settle-source-pnl.py`

在 Mac 上：

```bash
cd /Users/maotouying/frontend/code/1.operations/auto-script/discord-collector/scripts

# 最近 30 个香港日历日（含今天），三组一起结算
python3 settle-source-pnl.py --days 30

# 指定区间（纯日期：起始 00:00，结束 23:59:59，Asia/Hong_Kong）
python3 settle-source-pnl.py --start 2026-11-04 --end 2026-12-03 --source all

# 只看跟单信号，截止到某一时刻
python3 settle-source-pnl.py --start 2026-11-04 --end 2026-12-03T18:28 --source copy

# 只看 kolvip 或 Telegram
python3 settle-source-pnl.py --days 30 --source kolvip
python3 settle-source-pnl.py --days 30 --source telegram

# 对照旧的「自动下单白名单」口径（不是跟单信号定义）
python3 settle-source-pnl.py --start 2026-11-04 --end 2026-12-03T18:28 --verify-cm43

# 只要已结、不做现价标记
python3 settle-source-pnl.py --days 30 --closed-only
```

报告默认写到未进 git 的目录：

`discord-collector/data/settlement/`

（`.txt` 文本表、`.json` 全量、`-daily.csv` 每日明细）

`python3 settle-source-pnl.py --help` 有全部旗标。

## 结算假设

- 每笔保证金默认 **1U**（`--margin` 可改）。`pnlUsdt = margin × pnlPct / 100`。
- **已完全平仓**：用路径 `progress.pnlPct`（已按该卡杠杆算过，脚本不再乘一次，也不强制 100x）。
- **未平仓 / 部分止盈**：默认按当前现价标记，并计入每日和区间合计。价格来自 collect:ui 只读接口 `POST /api/local/today-autotrade-pnl/mark-open`（与今日盈亏页相同：`fetchFuturesPrice`，先走币安 U 本位 `fapi/v1/ticker/price`，失败再兜底 Bybit / OKX / Bitget 公开价）。**不写库、不重启服务**。报告会写明价格源和标记时间（Asia/Hong_Kong）。
- 已结按平仓日（或 `--bucket signal`）分桶；浮盈浮亏记在标记日（香港日历日）。
- 缺入场价或拉价失败的，不编造数字，只列数量。跟单卡若未写杠杆，mark-open 会使用 collect:ui 的 `CARD_VERIFY_LEVERAGE`（未设置时为 100）；报告会标明这类笔数。
- 默认 **按信号时间** 判断是否落在窗口内。时区是 Asia/Hong_Kong。`--closed-only` 可回到只统计完全平仓。
- collect:ui 按 Asia/Shanghai 切日，与香港同为 UTC+8 且无夏令时，日历日相同。
- **不含手续费和滑点**。`--include-fees` 和 `--live-fills` 目前不会改数字。
- 同源卡片按 `cardId` 跨日去重。这是路径结算 + 现价标记，不是交易所账单，也不是期望值回测。

## 跟「自动下单白名单」的区别

此前 30 日页面把 kolvip + Telegram + Discord 白名单统称为「跟单信号」，那是错的。本脚本里的跟单信号只来自币安跟单配置 YAML。若需要和旧口径对一下，用 `--verify-cm43`，不要把那组数当成跟单信号。
