# 现有指标与形态能力盘点

> 盘点日期：2026-12-07。研究实验室 **复用** 下列能力；缺失部分在 `strategy_research_lab/indicators/` 内补齐，**不**改造直播下单路径。

## K 线与数据源

| 能力 | 位置 | 研究实验室用法 |
|------|------|----------------|
| Binance / Bybit 区间 K 线 | `oi_mornitor/exchange_sources.py` | `strategy_research_lab/data/loader.py` 异步拉取或读本地库 |
| 本地 Parquet K 线库 | `oi_mornitor/backtest_kline_store.py` | `run_batch1` 优先 `BacktestKlineStore.read_range` |
| Node 卡片现价 / K 线 | `src/card-price-fetch.js` | **不用**（实验室走 Python 直连或本地库，与卡片管线隔离） |
| 量价 CSV 规范 | `oi_mornitor/volume_price/io.py` | 可选 CSV 输入；列 `ts,symbol,tf,ohlcv[,oi]` |

周期：仓库已广泛用于 **15m / 1h / 4h**（及 5m、30m）；第一批实验默认 15m、1h、4h。

## 指标（已有）

| 指标/特征 | 实现位置 | 备注 |
|-----------|----------|------|
| Bollinger、MACD、Vol SMA、Vegas EMA | `oi_mornitor/pattern_detector.enrich_indicators` | 实验室 `indicators/library.enrich_research_df` 在此基础上扩展 |
| ATR、RVOL、RSI（逐 bar）、EMA、PriceZ、滚动分位 | `oi_mornitor/strategy/short_term_v2/metrics.py` | 向量化 ATR/RVOL 缓存；RSI 为窗口均值版 |
| 15m 综合 EMA/ATR/BB/MACD | `oi_mornitor/strategy/tight_sl_15m.enrich_tight_sl_df` | 因果 rolling/ewm |
| Sequoia 基础列、量能过滤 | `oi_mornitor/strategy_sequoia/indicators.py` | SMA、prior high/low |
| TD Sequential | `oi_mornitor/td_sequential.py` | 实验室未默认接入，可后续挂接 |

## 指标（研究库新增 / 补齐）

在 `strategy_research_lab/indicators/library.py`：

- **CCI、Stochastic（%K/%D）、Williams %R**（标准公式，全序列因果计算）
- **EMA 偏离**（close 相对 EMA 的 % 与 Z 分数）
- **180 日滚动分位**（按周期折算 bar 数：`percentile_lookback_bars`）
- **极端持续**：RSI/CCI/%R 处于固定阈值或 P5/P95 以下的连续 bar 数
- **斜率/拐点**：MACD 柱、RSI 一阶差分符号变化
- **背离**：价格 pivot 与 RSI/MACD 柱 pivot 的简易因果背离检测（lag 确认，无未来 pivot）

## 形态与结构（已有，第一批部分复用逻辑）

| 形态/场景 | 位置 | 对应实验 |
|-----------|------|----------|
| 射击之星 / 倒锤子 / 量能 | `oi_mornitor/strategy/candle_signals.py` | 与 S04 量能衰竭对照思路 |
| 结构：二次探底、M 顶、扫荡 | `oi_mornitor/strategy/structure_signals.py` | S07 突破回落可参考前高定义 |
| 假突破诱多/空 S06/S07 | `oi_mornitor/strategy/short_term_v2/strategies/s06_*.py` | S08 假跌破研究版简化为 OHLCV |
| 5m 放量影线 | `oi_mornitor/strategy/st_5m_vol_wick/signals.py` | 未纳入第一批默认跑批 |
| 扫荡持续性 | `oi_mornitor/strategy/sweep_momentum.py` | 未纳入第一批 |

## 回测与统计（已有）

| 能力 | 位置 | 与研究实验室关系 |
|------|------|------------------|
| 结构形态大规模回测任务 | `oi_mornitor/structure_backtest.py` | **不调用**（绑形态扫描与 emit 链路） |
| V2 短线引擎 | `oi_mornitor/backtest_engine_v2/` | **不调用**（绑 STV1/V2 生产参数） |
| Sequoia / Volume-Price 回测 | `strategy_sequoia/backtest.py`、`volume_price/backtest.py` | 可参考结算；实验室自研轻量引擎 |
| 扩展统计 PF/回撤/期望 R | `oi_mornitor/backtest_metrics.py` | 实验室 `backtest/stats.py` 对齐口径 |
| 费率/滑点默认 | `oi_mornitor/backtest_trade_config.py` | **复用** `OI_BT_FEE_PCT` / `OI_BT_SLIPPAGE_PCT` |
| post_card 卡片回放 | `post_card/backtest.py` | 卡片专用，与指标策略实验正交 |

## 衍生品 / 资金流数据

| 数据 | 状态 | 说明 |
|------|------|------|
| OI（K 线对齐） | 部分 | `volume_price` 支持 CSV 列 `oi`；纯 Binance OHLCV **无 OI** |
| CVD | **缺失** | 仓库无统一 CVD 历史序列；**S09 仅登记假设，默认不产出交易** |
| Funding | **缺失建模** | `strategy-refactor.md` 已注明 `fundingModeled=false`；回测不计费率除非后续接历史 funding |
| 美股现货 | **未混合** | 第一批仅 `BTCUSDT`/`ETHUSDT` 合约代理（现货 K 线作价格代理，与 OI 文档一致） |

## 策略注册与研究策略（已有文档）

- 三类 PA 研究策略：`oi_mornitor/pa/research_strategies.py`（二次匹配结构，**非**独立发单）
- Playbook：`oi_mornitor/docs/signals-and-decision-logic.md` §10

研究实验室使用 **独立** `registry/strategies.yaml`，`status: 研究假设`，与 PA `backtestStatus: planned_p1` 并列、不互相覆盖。

## 缺口小结（第一批）

1. **S09**（OI 暴增 + 价格停滞 + CVD 背离）：缺 CVD 与可靠 OI 历史 → 跑批输出 `data_gap` 记录。
2. **S11**（4H 趋势 + 1H 回调 + 15M 反转）：需多周期对齐框架 → 实验室 `strategies/s11_mtf.py` 实现最小版（无 OI）。
3. **PBO / CSCV / Deflated Sharpe**：未实现完整版；`backtest/audit.py` 记录试验次数供人工警惕过拟合。