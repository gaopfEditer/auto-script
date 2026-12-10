# K 线宇宙与本地 BacktestKlineStore

## 三台宇宙（永久分表）

| Universe ID | 含义 | 典型符号 |
|-------------|------|----------|
| `crypto_majors` | BTC/ETH 主流 | `BTCUSDT`, `ETHUSDT` |
| `crypto_alts` | 高波动 / 热点 / 新上 | `SOLUSDT`, `1000PEPEUSDT`, `TONUSDT`… |
| `us_equity_perps` | 美股相关永续 | `QQQUSDT`, `SPYUSDT`, `AAPLUSDT`, `NVDAUSDT`… |

配置：`registry/universes.yaml`。`run_batch1` 输出 `by_universe` / `universe_oos_leaderboard`，**无跨宇宙总榜**。

## gpf 宿主（Mac）数据现状（运维备注）

- **主流加密**：本地 `BacktestKlineStore` 约 **520d+**（15m/1h/4h）。
- **美股相关 perp**：曾约 **180–210d**，滞后约 **22d**（截止约 2026-11-15）；正在 backfill **~82 标的 × 15m/1h/4h** toward **~540d**（含 equity set、热点主流、短历史新上如 `TONUSDT` / `1000PEPE` / `1000BONK`；`GOOGUSDT` 按美股 perp 宇宙登记）。

实验室 `data/loader.py`：**优先** `oi_mornitor.backtest_kline_store.BacktestKlineStore`；云 Agent 无库时可能落到 fixture，**不得**据此做有效性结论。

## 分开批跑示例

```bash
cd discord-collector

# 仅加密主流
PYTHONPATH=. python3 -m strategy_research_lab.scripts.run_batch1 \
  --symbols BTCUSDT,ETHUSDT --intervals 15m,1h,4h --days 540 \
  --out strategy_research_lab/reports/majors-$(date +%Y%m%d)

# 仅山寨 / 热点（与 majors 不同目录）
PYTHONPATH=. python3 -m strategy_research_lab.scripts.run_batch1 \
  --symbols SOLUSDT,DOGEUSDT,1000PEPEUSDT --intervals 15m,1h,4h --days 365 \
  --out strategy_research_lab/reports/alts-$(date +%Y%m%d)

# 仅美股 perp（依赖 gpf 回填完成后深度一致）
PYTHONPATH=. python3 -m strategy_research_lab.scripts.run_batch1 \
  --symbols QQQUSDT,SPYUSDT,AAPLUSDT,NVDAUSDT --intervals 15m,1h,4h --days 365 \
  --out strategy_research_lab/reports/us-perps-$(date +%Y%m%d)
```

## 约束

- 不接 Bitget/WEEX 实盘、不改 `OI_AGENT_DECISION_ENABLED`。
- 加密与美股结果在报告与收敛排序中**永远分开**；收敛见 `registry/strategy_family.py` 的宇宙内风格偏好。