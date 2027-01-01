# 第一批样例报告说明（Cloud Agent 环境）

本目录下的 `batch1-*` 为跑批脚本自动写出。在 **Binance/Bybit 地理限制** 环境下，数据回退为 `data/fixtures/*.fixture` **可复现合成 K 线**。

- 合成数据 **不能** 用于宣称策略有效，仅验证：指标 → 信号 → 回测 → 审计 → 报告 管线可运行。
- 在有本地 `BacktestKlineStore` 或可访问交易所 API 的机器上重跑同一命令可得 **真实行情** 结果。

```bash
cd discord-collector
PYTHONPATH=. python3 -m strategy_research_lab.scripts.run_batch1 \
  --symbols BTCUSDT,ETHUSDT --intervals 15m,1h,4h --days 365
```

注册表与策略状态仍为 **研究假设**。