# 策略研究实验室（Strategy Research Lab）

独立于直播下单、Bitget/WEEX、`collect:ui` 自动下单、`OI_AGENT_DECISION_ENABLED` 与 YAML 下单开关的研究与回测专区。所有策略默认状态为 **研究假设**，不是已验证信号。

## 快速开始

在 `discord-collector/` 目录下：

```bash
# 单元测试（含合成 K 线，无需外网）
PYTHONPATH=. oi_mornitor/venv/bin/python -m pytest strategy_research_lab/tests -q

# 宽搜批跑：默认注册表全部假设 × 标的 × 周期（之后报告内给收敛短名单）
PYTHONPATH=. oi_mornitor/venv/bin/python -m strategy_research_lab.scripts.run_batch1 \
  --symbols BTCUSDT,ETHUSDT \
  --intervals 15m,1h,4h \
  --days 365
# 产物：by_universe / by_symbol 分表、convergence_candidates.json、experiment_log.jsonl
# 宇宙与 gpf K 线：docs/kline-universes.md

# S01 RSI 超卖反转 · 增量实验 A–E
PYTHONPATH=. oi_mornitor/venv/bin/python -m strategy_research_lab.scripts.run_s01_ablation \
  --symbol BTCUSDT --interval 1h --days 365
```

产物目录：`strategy_research_lab/reports/<run_id>/`（`summary.json`、`summary.md`、`experiment_log.jsonl`）。

## 目录

| 路径 | 说明 |
|------|------|
| `docs/capability-inventory.md` | 仓库既有能力与缺口盘点 |
| `docs/experiment-methodology.md` | 时间切分、成本、审计口径 |
| `indicators/` | 研究用指标库（原始值、分位、极端持续、背离等） |
| `registry/` | 策略注册表（YAML + 加载器） |
| `backtest/` | 轻量回测引擎与统计（复用 OI 费率默认，不接 V1 形态扫描任务） |
| `registry/universes.yaml` | `crypto_majors` / `crypto_alts` / `us_equity_perps`（永不同表） |
| `strategies/` | S01–S17、**C13–C27**（`blocks.py` + `combos.py`）与 P0 对照 |
| `docs/hypotheses-s13-inventory.md` | oi_mornitor 模块 → S13+/C23+ 假设路线图 |
| `experiments/` | 实验定义与跑批脚本 |
| `scripts/` | CLI 入口 |
| `data/fixtures/` | 可复现合成样例 |

## 硬边界

- 不 import `weex_*`、`telegram-auto-trade`、`pattern_emit_gate` 实盘门控或 `sandbox` 下单路径。
- OI / CVD / Funding：仅有 OHLCV 时标为 **缺失**，不伪造列。
- 指标与回测全部为确定性 Python；禁止未来函数（信号仅使用 `<= signal_bar` 的数据，入场默认下一根开盘价）。

## 文档

- [能力盘点](docs/capability-inventory.md)
- [实验方法论](docs/experiment-methodology.md)