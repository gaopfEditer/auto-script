"""S01 RSI 超卖反转 · 增量实验 A–E。"""
from __future__ import annotations

from typing import Literal

import numpy as np
import pandas as pd

from strategy_research_lab.backtest.engine import Signal
from strategy_research_lab.strategies.signals import WARMUP, _atr, _long_sl_tp

Variant = Literal["A", "B", "C", "D", "E"]


def scan_s01_variant(df: pd.DataFrame, variant: Variant, strategy_id: str = "S01") -> list[Signal]:
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        rsi = float(row.get("rsi14") or 50)
        if rsi > 30:
            continue
        if variant == "A":
            pass
        elif variant == "B":
            close = float(row["close"])
            bb_lo = float(row.get("bb_lower") or close)
            if close > bb_lo * 1.002:
                continue
        elif variant == "C":
            if i < 2:
                continue
            h0 = float(row.get("macd_hist") or 0)
            h1 = float(df.iloc[i - 1].get("macd_hist") or 0)
            if not (h0 < 0 and h0 > h1):
                continue
        elif variant == "D":
            pct = row.get("volume_pctile_180d")
            if pct is None or float(pct) < 80:
                continue
        elif variant == "E":
            if not (float(row["close"]) > float(row["open"]) and float(row.get("ema21_slope") or 0) > 0):
                if i < 1 or float(df.iloc[i - 1]["close"]) >= float(df.iloc[i - 1]["open"]):
                    continue
        else:
            continue
        if bool(row.get("regime_trend_down")) and rsi > 20 and variant in ("A", "B"):
            continue
        atr = _atr(row)
        if atr <= 0:
            continue
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long")
        out.append(
            Signal(
                bar_idx=i,
                side="long",
                strategy_id=f"{strategy_id}-{variant}",
                reason=f"variant {variant} rsi={rsi:.1f}",
                stop_price=stop,
                take_profit_price=tp,
                max_hold_bars=48,
            )
        )
    return out