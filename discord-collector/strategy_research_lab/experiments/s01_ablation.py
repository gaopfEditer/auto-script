"""S01 RSI 超卖反转 · 真正嵌套增量 A–E（+ RSI≤20 对照轨）。"""
from __future__ import annotations

from typing import Literal

import pandas as pd

from strategy_research_lab.backtest.engine import Signal
from strategy_research_lab.strategies.blocks import market_filter_long
from strategy_research_lab.strategies.signals import WARMUP, _atr, _long_sl_tp

Variant = Literal["A", "B", "C", "D", "E"]


def _rsi_ok(row: pd.Series, rsi_cap: float) -> bool:
    return float(row.get("rsi14") or 50) <= rsi_cap


def _bb_lower_ok(row: pd.Series) -> bool:
    close = float(row["close"])
    bb_lo = float(row.get("bb_lower") or close)
    return close <= bb_lo * 1.002


def _macd_hist_shrinking(row: pd.Series, df: pd.DataFrame, i: int) -> bool:
    if i < 1:
        return False
    h0 = float(row.get("macd_hist") or 0)
    h1 = float(df.iloc[i - 1].get("macd_hist") or 0)
    return h0 < 0 and h0 > h1


def _volume_anomaly_ok(row: pd.Series) -> bool:
    pct = row.get("volume_pctile_180d")
    return pct is not None and float(pct) >= 80


def _stop_structure_ok(row: pd.Series, df: pd.DataFrame, i: int) -> bool:
    bullish = float(row["close"]) > float(row["open"])
    prev_bull = i >= 1 and float(df.iloc[i - 1]["close"]) > float(df.iloc[i - 1]["open"])
    slope = float(row.get("ema21_slope") or 0)
    return (bullish or prev_bull) and slope > 0


def scan_s01_variant(
    df: pd.DataFrame,
    variant: Variant,
    strategy_id: str = "S01",
    *,
    rsi_cap: float = 30.0,
) -> list[Signal]:
    """嵌套：B 在 A 上追加条件，直至 E。共用 market_filter_long。"""
    out: list[Signal] = []
    need = {"A": 0, "B": 1, "C": 2, "D": 3, "E": 4}[variant]

    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        rsi = float(row.get("rsi14") or 50)
        if not _rsi_ok(row, rsi_cap):
            continue
        if not market_filter_long(row, rsi):
            continue

        layers = [
            True,
            _bb_lower_ok(row),
            _macd_hist_shrinking(row, df, i),
            _volume_anomaly_ok(row),
            _stop_structure_ok(row, df, i),
        ]
        if not all(layers[: need + 1]):
            continue

        atr = _atr(row)
        if atr <= 0:
            continue
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long")
        suffix = f"{variant}" if rsi_cap >= 29 else f"{variant}-rsi{int(rsi_cap)}"
        out.append(
            Signal(
                bar_idx=i,
                side="long",
                strategy_id=f"{strategy_id}-{suffix}",
                reason=f"nested {suffix} rsi={rsi:.1f}",
                stop_price=stop,
                take_profit_price=tp,
                max_hold_bars=48,
            )
        )
    return out