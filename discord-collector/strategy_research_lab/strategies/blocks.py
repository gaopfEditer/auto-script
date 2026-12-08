"""从仓库既有模块提炼的可组合条件块（只读复用，不改生产路径）。"""
from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd

from oi_mornitor.pa.swings import detect_structure
from oi_mornitor.strategy.sweep_momentum import evaluate_sweep_momentum
from oi_mornitor.strategy_sequoia.strategies import detect_ma_volume, detect_turtle_trade

from strategy_research_lab.indicators.daily_vwap import attach_daily_vwap, vwap_reclaim_above_at

_ATTR_MA_VOLUME_BARS = "_lab_ma_volume_bar_indices"


def ms_to_sec(open_time: int) -> int:
    return int(open_time // 1000) if open_time > 1_000_000_000_000 else int(open_time)


def row_candles(df: pd.DataFrame, end_idx: int) -> list[dict[str, Any]]:
    """闭合 K 线序列（含 end_idx），open_time 为秒（PA/VWAP 口径）。"""
    out: list[dict[str, Any]] = []
    for j in range(0, end_idx + 1):
        r = df.iloc[j]
        out.append({
            "open_time": ms_to_sec(int(r["open_time"])),
            "open": float(r["open"]),
            "high": float(r["high"]),
            "low": float(r["low"]),
            "close": float(r["close"]),
            "volume": float(r.get("volume") or 0),
        })
    return out


def market_filter_long(
    row: pd.Series,
    rsi: float,
    *,
    rsi_trend_floor: float = 20.0,
    profile: object | None = None,
) -> bool:
    """S01 等共用：强下跌趋势中不做温和超卖抄底（阈值按资产层）。"""
    floor = rsi_trend_floor
    if profile is not None:
        floor = float(getattr(profile, "trend_filter_rsi_floor", floor))
    if bool(row.get("regime_trend_down")) and rsi > floor:
        return False
    return True


def atr_expanding(df: pd.DataFrame, idx: int, lookback: int = 5) -> bool:
    if idx < lookback + 1 or "atr14" not in df.columns:
        return False
    cur = float(df.iloc[idx]["atr14"])
    past = float(df.iloc[idx - lookback]["atr14"])
    return cur > 0 and past > 0 and cur > past * 1.05


def sweep_pinbar_at(df: pd.DataFrame, idx: int, side: str) -> bool:
    if idx < 16:
        return False
    sl = df.iloc[: idx + 1]
    ev = evaluate_sweep_momentum(
        sl["open"].astype(float).tolist(),
        sl["high"].astype(float).tolist(),
        sl["low"].astype(float).tolist(),
        sl["close"].astype(float).tolist(),
        sl["volume"].astype(float).tolist(),
        None,
    )
    if not ev:
        return False
    if side == "long":
        return bool(ev.get("is_bullish_sweep")) and float(ev.get("vol_ratio") or 0) >= 1.5
    return bool(ev.get("is_bearish_sweep")) and float(ev.get("vol_ratio") or 0) >= 1.5


def _ensure_daily_vwap(df: pd.DataFrame) -> None:
    attach_daily_vwap(df)


def vwap_reclaim_bull_at(df: pd.DataFrame, idx: int) -> bool:
    _ensure_daily_vwap(df)
    return vwap_reclaim_above_at(df, idx)


def vwap_stretch_below_at(row: pd.Series, df: pd.DataFrame, idx: int, pct: float = 0.8) -> bool:
    _ensure_daily_vwap(df)
    v = df.iloc[idx].get("daily_vwap")
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return False
    close = float(row["close"])
    return close < float(v) * (1 - pct / 100.0)


def _ma_volume_bar_indices(df: pd.DataFrame) -> frozenset[int]:
    cached = df.attrs.get(_ATTR_MA_VOLUME_BARS)
    if cached is not None:
        return cached
    hits = detect_ma_volume(df)
    bars = frozenset(int(h["bar_index"]) for h in hits)
    df.attrs[_ATTR_MA_VOLUME_BARS] = bars
    return bars


def choch_bullish_at(df: pd.DataFrame, idx: int) -> bool:
    if idx < 30:
        return False
    candles = row_candles(df, idx)
    st = detect_structure(candles, lookback=2)
    events = st.get("events") or []
    if not events:
        return False
    last = events[-1]
    return last.get("type") == "choch_bullish" and int(last.get("index", -1)) == idx


def bullish_fvg_unfilled_at(df: pd.DataFrame, idx: int) -> bool:
    """简易看涨 FVG：low[i] > high[i-2]，当前收盘仍高于缺口下沿。"""
    if idx < 3:
        return False
    hi2 = float(df.iloc[idx - 2]["high"])
    lo = float(df.iloc[idx]["low"])
    if lo <= hi2:
        return False
    return float(df.iloc[idx]["close"]) > hi2


def shooting_star_bb_at(row: pd.Series) -> bool:
    body = abs(float(row["close"]) - float(row["open"]))
    upper = float(row["high"]) - max(float(row["open"]), float(row["close"]))
    if upper <= 0:
        return False
    bb_u = float(row.get("bb_upper") or 0)
    if bb_u <= 0 or float(row["high"]) <= bb_u:
        return False
    if float(row["close"]) >= bb_u:
        return False
    return body == 0 or upper / body >= 1.5


def inverted_hammer_bb_at(row: pd.Series) -> bool:
    body = abs(float(row["close"]) - float(row["open"]))
    lower = min(float(row["open"]), float(row["close"])) - float(row["low"])
    upper = float(row["high"]) - max(float(row["open"]), float(row["close"]))
    bb_l = float(row.get("bb_lower") or 0)
    if lower < 1.5 * body or upper > lower / 3:
        return False
    if bb_l <= 0 or float(row["close"]) > float(row.get("bb_basis") or row["close"]):
        return False
    return True


def ma_volume_cross_at(df: pd.DataFrame, idx: int) -> bool:
    return idx in _ma_volume_bar_indices(df)


def turtle_breakout_at(df: pd.DataFrame, idx: int) -> bool:
    hits = detect_turtle_trade(df.iloc[: idx + 1].copy())
    return bool(hits) and int(hits[-1]["bar_index"]) == idx


def s07_fail_short_setup(df: pd.DataFrame, idx: int, lookback: int = 20) -> tuple[bool, float]:
    """修正版 S07：level 不含突破窗。返回 (触发, level)。"""
    if idx < lookback + 6:
        return False, 0.0
    high = df["high"].astype(float)
    level = float(high.iloc[idx - 3 - lookback : idx - 3].max())
    broke = False
    for j in range(idx - 3, idx):
        if float(df.iloc[j]["close"]) > level:
            broke = True
            break
    if not broke:
        return False, level
    if float(df.iloc[idx]["close"]) >= level:
        return False, level
    return True, level


def s08_false_break_long_setup(df: pd.DataFrame, idx: int, lookback: int = 20) -> tuple[bool, float]:
    if idx < lookback + 2:
        return False, 0.0
    low = df["low"].astype(float)
    lvl = float(low.iloc[idx - 1 - lookback : idx - 1].min())
    prow = df.iloc[idx - 1]
    if float(prow["low"]) >= lvl or float(prow["close"]) < lvl:
        return False, lvl
    vol_ma = float(prow.get("vol_sma20") or 0)
    if vol_ma > 0 and float(prow["volume"]) < 1.2 * vol_ma:
        return False, lvl
    if float(df.iloc[idx]["close"]) <= lvl:
        return False, lvl
    return True, lvl