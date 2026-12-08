# 实验跑法与统计审计

## 宽搜 → 收敛（可多策略并行）

1. **宽搜**：`run_batch1` 默认对注册表内 **全部** 假设做笛卡尔积（策略 × `--symbols` × `--intervals`），不因事先猜测砍掉只剩两三个。每次 combo 写入 `experiment_log.jsonl`，`total_experiment_trials` 记入 `summary.json`。
2. **按资产分块报告**：`by_symbol` 全量排名；**禁止**跨 BTC/ETH/山寨/美股混表下结论。
3. **收敛短名单**：`convergence_candidates_by_symbol` / `convergence_candidates.json` — OOS 期望>0、最小样本、回撤闸门；优先 `asset_focus_match` 的假设。**默认仍标研究假设**；仅当 Train/Val/OOS 期望均为正时注解为「三段稳健候选」，**不**自动改注册表为已验证。
4. **收敛标准**（不单看胜率）：三段稳定性、扣费后 OOS 净期望、PF/回撤、交易频率、资产侧重是否匹配；宽搜阶段保留全部结果供复查。

## 时间切分（强制时间顺序）

默认按比例切分（可调）：

| 段 | 默认占比 | 用途 |
|----|----------|------|
| Train | 50% | 参数/阈值只在 Train 上报表（本批多为固定假设，仍统计） |
| Validation | 25% | 稳定性观察，不用于宣称「已验证」 |
| Out-of-sample (OOS) | 25% | **主筛选**：净期望、PF、回撤 |

切分实现：`backtest/splits.chronological_splits`（按 `open_time` 排序，无 shuffle）。

## 入场与成本

- **入场**：信号在 bar `i` 收盘确认 → 入场价 = bar `i+1` 的 `open`（无则跳过）。
- **手续费 + 滑点**：默认读取 `oi_mornitor.backtest_trade_config`（双边 taker+滑点近似）。
- **资金费率**：第一批 **未建模**（`fundingModeled: false`）。

## 出场（策略级默认）

各实验在 `registry/strategies.yaml` 定义；通用默认：

- 止损：结构位或 `1.5 × ATR14`
- 止盈：`2 × risk` 或观察窗口 `max_hold_bars` 到时市价平
- 统计 **MFE / MAE**（持仓内最高/最低相对入场）

## 重叠与去重

- 同标的、同方向、重叠持仓：默认 **不重开仓**（`backtest/engine.py` `position_guard`）。
- 信号去重：同策略、同 bar、同方向只保留一条。

## 实验审计

`experiment_log.jsonl` 每条记录：

- `experiment_id`、`strategy_id`、`variant`、`params`、`train/val/oos` 指标
- `trial_index`（参数网格序号）
- `timestamp`

**禁止**仅因 Val 胜率提高就将策略标为已验证；注册表 `status` 保持 `研究假设`，除非人工审核后改 YAML（本仓库默认不改）。

## 筛选指标（排序优先级）

1. OOS 净期望（扣费后 `expectancy_pct`）
2. Profit Factor、最大回撤
3. 胜率 × 盈亏比（不单按胜率）
4. MFE/MAE、交易频率
5. 参数敏感性（S01 ablation 变体对比）

## 资产分层与操作风格

三类资产 **分开统计、分开阈值**，禁止混表下结论（`run_batch1` → `summary.json` 的 `by_symbol`）：

| 层级 | 代号 | 本批跑批 | 阈值与风格 |
|------|------|----------|------------|
| 高流动性大市值加密 | `major_crypto` | BTC/ETH | 固定 RSI + 180 日分位并用；ATR 止损；均值回归/趋势中继/假突破均可 |
| 高波动山寨 | `high_vol_alt` | 默认不跑，口径预留 | **优先分位数**；更短 `max_hold`、更紧止损；禁止默认 RSI≤30 套用 |
| 美股/ETF | `us_equity` | **不跑** | 缺口/VWAP/会话；成本与隔夜风险独立建模；与加密 **禁止** 混合统计 |

实现：`registry/asset_tiers.yaml`、`registry/asset_class.py`；指标 `enrich_research_df(..., symbol=)` 在同一标的序列上估计分位（不跨资产）。

每条假设的 `asset_tiers` / `applicable_assets` / `style` 由 `strategy_defaults.py` 合并进注册表；`strategy_applies_to()` 在跑批前过滤不适配标的。

## 第一批实验 ID

见 `registry/strategies.yaml`：`S01`–`S11`、`P0-*`、`C13`–`C22`。`S09` 在缺数据时仅输出 `skipped_reason`。