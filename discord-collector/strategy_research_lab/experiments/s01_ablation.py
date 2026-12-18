"""S01 RSI 超卖反转 · 真正嵌套增量 A–E（+ RSI≤20 对照轨）。"""
from __future__ import annotations

from typing import Literal

import pandas as pd

from strategy_research_lab.backtest.engine import Signal
from strategy_research_lab.registry.asset_class import get_asset_profile, rsi_oversold_hit, scaled_max_hold
from strategy_research_lab.strategies.blocks import market_filter_long
from strategy_research_lab.strategies.signals import WARMUP, _atr, _long_sl_tp

Variant = Literal["A", "B", "C", "D", "E"]


def _rsi_ok(row: pd.Series, rsi_cap: float, profile) -> bool:
    rsi = float(row.get("rsi14") or 50)
    pct = row.get("rsi_pctile_180d")
    try:
        pct_f = float(pct) if pct is not None and float(pct) == float(pct) else None
    except (TypeError, ValueError):
        pct_f = None
    if rsi_cap <= profile.rsi_oversold_strict_fixed + 0.5:
        return rsi_oversold_hit(rsi, pct_f, profile, strict=True)
    return rsi <= rsi_cap and rsi_oversold_hit(rsi, pct_f, profile)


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
    rsi_cap: float | None = None,
    symbol: str = "BTCUSDT",
) -> list[Signal]:
    """嵌套：B 在 A 上追加条件，直至 E。共用 market_filter_long（按资产层）。"""
    profile = get_asset_profile(symbol)
    cap = float(rsi_cap if rsi_cap is not None else profile.rsi_oversold_fixed)
    vol_pct_min = 80.0 if profile.tier == "major_crypto" else 90.0
    out: list[Signal] = []
    need = {"A": 0, "B": 1, "C": 2, "D": 3, "E": 4}[variant]

    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        rsi = float(row.get("rsi14") or 50)
        if not _rsi_ok(row, cap, profile):
            continue
        if not market_filter_long(row, rsi, profile=profile):
            continue

        layers = [
            True,
            _bb_lower_ok(row),
            _macd_hist_shrinking(row, df, i),
            (row.get("volume_pctile_180d") is not None and float(row["volume_pctile_180d"]) >= vol_pct_min),
            _stop_structure_ok(row, df, i),
        ]
        if not all(layers[: need + 1]):
            continue

        atr = _atr(row)
        if atr <= 0:
            continue
        close = float(row["close"])
        stop, tp = _long_sl_tp(
            close, atr, "long", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r,
        )
        suffix = f"{variant}" if cap >= profile.rsi_oversold_strict_fixed + 1 else f"{variant}-rsi{int(cap)}"
        out.append(
            Signal(
                bar_idx=i,
                side="long",
                strategy_id=f"{strategy_id}-{suffix}",
                reason=f"nested {suffix} rsi={rsi:.1f}",
                stop_price=stop,
                take_profit_price=tp,
                max_hold_bars=scaled_max_hold(48, profile),
            )
        )
    return out