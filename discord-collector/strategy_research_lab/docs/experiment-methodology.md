# 实验跑法与统计审计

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

## 第一批实验 ID

见 `registry/strategies.yaml`：`S01`–`S11`、`P0-*`。`S09` 在缺数据时仅输出 `skipped_reason`。