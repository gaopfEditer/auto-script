# 整点背离信号推送（Grok Bot）

专用 Bot：**整点背离信号**。每个允许推送的整点，把关注币种在上一小时内**新确认**的背离战法触发发到 webhook；**不下单**、不接入实盘、不改动跟单 live-feed（3852）。

信号口径与 OI 图表「背离战法」层一致（`divergence_strategy.py` / 前端 `divergenceStrategyMarkers.ts`）：

- **已确认**：摆动点左 4、右 3 根收盘后确认（原规则不变）；顶/底背离及「强」「逆」标签同规则。
- **候选**：拐点 K 线收盘且左侧 4 根满足时即可按同指标规则给出背离候选；尚未经右侧 3 根确认，后续更高高点 / 更低低点可使其失效。扫描任务会写入 `signals.json` 的 `lifecycle` 字段；看板分开展示。
- **推送**：已确认段落文案与去重键不变；若本小时有**新**候选，在独立段落标「候选」发送（去重键带 `candidate|` 前缀）。

## 关注清单

| 分组 | 合约 | 周期 |
|------|------|------|
| 主流 | BTCUSDT、ETHUSDT | 15m、1h、4h、1d |
| 宏观 | XAUUSDT、CLUSDT | 15m、1h、4h、1d（代码未单独固定其它周期） |
| 美股代币 | NVDA、AMD、AVGO、MU、SNDK、MRVL、INTC、ANET、QCOM、TXN、PLTR、CRM、NFLX、ORCL、UBER、CRCL 的 `XXXUSDT` | 1h、4h、1d |

不含 GOOGUSDT（无效合约）。

## 推送时间（北京时间）

- **发送**：每日 06:00 至次日 02:00 的每个整点后任务，**包含** 06:00 与 02:00 档。
- **静默**：02:00 之后～06:00 之前不推送（周末同样按此规则；宏观/美股代币该时段仍有交易，但本任务在该窗不推）。

任务建议在整点后 **3～8 分钟** 运行，以便各周期 K 线收盘后再扫。

## 配置密钥（勿提交 git）

默认读 `~/.grokbot/hourly-divergence/config.env`（可用 `HOURLY_DIV_ENV` 覆盖路径）：

```bash
# Bearer 密钥（任选变量名，优先 ROUTINE_WEBHOOK_SECRET_EA00CE7E86FC）
ROUTINE_WEBHOOK_SECRET_EA00CE7E86FC=your_secret_here

# 可选：覆盖 webhook URL（默认已指向「整点背离信号」例程）
# HOURLY_DIV_WEBHOOK_URL=https://api2.cursor.sh/automations/webhook/ea00ce7e-86fc-543f-a0ae-dbef5662da50
```

也可直接导出环境变量，勿写入仓库、日志或 PR。

已推送事件键写入 `~/.grokbot/hourly-divergence/push_state.json`，避免同一摆动点每小时重复发送。

完整信号记录（币种、周期、方向、标签、确认时间、推送状态、截图路径等）写入同目录 `signals.json`；collector UI **本地 → 整点背离** 看板通过 `GET /api/local/hourly-divergence-signals` 读取（仅 loopback）。可用 `HOURLY_DIV_SIGNALS_PATH` 覆盖路径。

## 手动试跑

```bash
cd discord-collector
python3 -m oi_mornitor.scripts.hourly_divergence_signal_push --dry-run -v

# 模拟北京时间（测时间窗）
python3 -m oi_mornitor.scripts.hourly_divergence_signal_push --dry-run --now "2026-06-01T10:05:00+08:00"
```

- `--dry-run`：不 POST、不写 state。
- 本小时无新确认 → 退出 0，JSON 中 `skipped: no_new_signals`。
- 缺密钥且非 dry-run → 退出码 2。

## macOS 调度（独立 LaunchAgent）

与 `hourly_opportunity_scan` / `com.openmausbot.hourly-opportunity-scan` **无关**，请单独安装 plist，例如：

`~/Library/LaunchAgents/com.openmausbot.hourly-divergence-signal.plist`

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.openmausbot.hourly-divergence-signal</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/python3</string>
    <string>/path/to/auto-script/discord-collector/oi_mornitor/scripts/hourly_divergence_signal_push.py</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOURLY_DIV_ENV</key>
    <string>/Users/you/.grokbot/hourly-divergence/config.env</string>
  </dict>
  <key>StartCalendarInterval</key>
  <array>
    <!-- 每分钟检查由下方注释说明：可用多个 StartCalendarInterval 覆盖 6–23、0–2 点 -->
  </array>
  <key>StandardOutPath</key>
  <string>/Users/you/.grokbot/hourly-divergence/stdout.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/you/.grokbot/hourly-divergence/stderr.log</string>
</dict>
</plist>
```

实务上可为 **6–23、0–2** 每个小时的 **第 5 分钟** 各写一条 `StartCalendarInterval`（`Minute=5`），脚本内部仍会跳过 03–05 点与无信号小时。加载：

```bash
launchctl load ~/Library/LaunchAgents/com.openmausbot.hourly-divergence-signal.plist
```

## 与现有任务边界

- **不修改** `hourly_opportunity_scan.py` 及既有 LaunchAgent。
- **不修改** Bitget/WEEX 下单、不重启 `taskos-live-feed-server.js`、不清跟单队列。
- 仅新增 `hourly_divergence_signal_push.py` 与 `divergence_strategy.py` 扫描链路。