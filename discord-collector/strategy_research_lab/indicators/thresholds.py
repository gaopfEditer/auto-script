"""固定阈值与历史分位阈值（默认 180 日窗口，按周期折算 bar）。"""
from __future__ import annotations

import math
from typing import Sequence

RSI_FIXED_OVERSOLD = (10, 15, 20, 25, 30)
RSI_FIXED_OVERBOUGHT = (70, 75, 80, 85, 90)

PERCENTILE_LEVELS = (5, 10, 90, 95)

# 日历 180 天 → 各周期 bar 数（15m 全量较大，可用 cap）
BARS_PER_DAY = {
    "15m": 96,
    "30m": 48,
    "1h": 24,
    "4h": 6,
    "1d": 1,
}


def lookback_bars_for_days(interval: str, days: int = 180, *, cap: int | None = 5000) -> int:
    mult = BARS_PER_DAY.get(interval.lower(), 24)
    n = int(days * mult)
    if cap is not None:
        return min(n, cap)
    return n


def percentile_rank(window: Sequence[float], value: float) -> float | None:
    vals = [float(v) for v in window if v is not None and not math.isnan(float(v))]
    if len(vals) < 5:
        return None
    below = sum(1 for v in vals if v <= value)
    return below / len(vals) * 100.0


def rsi_oversold_hit(rsi: float, *, use_fixed: int = 30, pct_rank: float | None = None) -> bool:
    if rsi <= use_fixed:
        return True
    if pct_rank is not None and pct_rank <= 10:
        return True
    return False


def rsi_overbought_hit(rsi: float, *, use_fixed: int = 70, pct_rank: float | None = None) -> bool:
    if rsi >= use_fixed:
        return True
    if pct_rank is not None and pct_rank >= 90:
        return True
    return False