# oi_mornitor 策略模块盘点 → S13+ / C23+ 假设

> 仅研究注册与 OHLCV 可跑子集；**不**改生产发单 / Agent 决策桥。

## 模块清单（按宇宙建议）

| 模块路径 | 能力摘要 | 建议宇宙 | 实验室 ID |
|----------|----------|----------|-----------|
| `strategy/sweep_momentum.py` | 扫荡 + 量能比 | crypto_alts | S15, C16, C24 |
| `strategy/short_term_v2/strategies/s06_small_fake_break.py` | 小假突破 | crypto_alts | S14 |
| `strategy/short_term_v2/strategies/s07_large_fake_break.py` | 大假突破 | crypto_majors | 对照 S07/S08 |
| `strategy/tight_sl_15m.py` | 15m EMA/ATR 紧止损 enrichment | crypto_majors | S16 |
| `strategy/pullback_engine.py` | 趋势回调状态机 | crypto_majors | C23 |
| `strategy/range_reversion.py` | 区间反转 | crypto_alts | （待 S18） |
| `strategy/st_5m_vol_wick/signals.py` | 5m 放量影线 | crypto_alts | （待 C28） |
| `strategy/st_5m_pop/session_amp.py` | 会话振幅 POP | us_equity_perps | （待 S18） |
| `strategy_sequoia/*` | 均线金叉 / Turtle | crypto_majors · us_equity_perps | C17, C18, C26 |
| `pa/vwap_sessions.py` | VWAP 拉伸 / reclaim | us_equity_perps | S13, C25 |
| `pa/swings.py` | 结构 CHoCH / BOS | crypto_majors | C20, C27 |
| `volume_price/*` | OI 附着量价（需 OI 列） | crypto_majors | （待 S18+，无 OI 不伪造） |
| `range_extreme_volume.py` | 区间极端放量 | crypto_alts | S17 |
| `strategy/structure_signals.py` | M 顶 / 二次底 | crypto_majors | 可并 C27 |
| `td_sequential.py` | TD 序列 | crypto_majors | 未接入 |
| `chart_confirm_gate.py` | 图表确认闸门 | — | **不**并入实验室回测引擎 |

## 已注册假设（本 PR）

| ID | 宇宙 | 风格族 |
|----|------|--------|
| S13 | us_equity_perps | vwap_session |
| S14–S17 | crypto_alts / majors | fake_breakout / vol / trend |
| C23–C27 | 按 `strategy_defaults.py` `target_universes` | 见注册表 |

## 后续候选（未实现扫描器）

- **S18** `st_5m_pop` 会话突破 → `us_equity_perps`（需 5m 深度）
- **S19** `range_reversion` → `crypto_alts`
- **C28** vol wick + S08 → `crypto_alts`
- **C29** volume_price VP-MTF（**仅** CSV 含 OI 时启用）
- **C30** `strategy_sequoia` + `pullback_engine` 双层 → `crypto_majors`

宽搜默认 `default_wide_search_ids()` 含全部已注册 ID；收敛在同宇宙内按 OOS + `strategy_family.py` 排序。