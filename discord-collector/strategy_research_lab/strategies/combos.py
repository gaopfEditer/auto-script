"""仓库策略资产组合出的新研究假设（C13+）。"""
from __future__ import annotations

import numpy as np
import pandas as pd

from strategy_research_lab.backtest.engine import Signal
from strategy_research_lab.strategies.blocks import (
    atr_expanding,
    bullish_fvg_unfilled_at,
    choch_bullish_at,
    inverted_hammer_bb_at,
    ma_volume_cross_at,
    market_filter_long,
    shooting_star_bb_at,
    s07_fail_short_setup,
    s08_false_break_long_setup,
    sweep_pinbar_at,
    turtle_breakout_at,
    vwap_reclaim_bull_at,
    vwap_stretch_below_at,
)
from strategy_research_lab.registry.asset_class import get_asset_profile, rsi_oversold_hit
from strategy_research_lab.strategies.signals import WARMUP, _atr, _long_sl_tp, scan_s11


def _short_from_s07(df: pd.DataFrame, i: int, level: float, strategy_id: str, reason: str) -> Signal:
    atr = _atr(df.iloc[i])
    close = float(df.iloc[i]["close"])
    stop = level + 1.0 * atr
    _, tp = _long_sl_tp(close, atr, "short")
    return Signal(i, "short", strategy_id, reason, stop, tp, 48)


def _long_from_s08(df: pd.DataFrame, i: int, strategy_id: str, reason: str) -> Signal:
    prow = df.iloc[i - 1]
    row = df.iloc[i]
    atr = _atr(row)
    close = float(row["close"])
    stop = float(prow["low"]) - atr
    tp = close + 2 * (close - stop)
    return Signal(i, "long", strategy_id, reason, stop, tp, 36)


def scan_c13(df: pd.DataFrame, strategy_id: str = "C13") -> list[Signal]:
    """S07 失败回落 + ATR 扩张 + 非强上行（波动突破失败）。"""
    lookback = 20
    out: list[Signal] = []
    for i in range(max(WARMUP, lookback + 6), len(df) - 2):
        ok, level = s07_fail_short_setup(df, i, lookback)
        if not ok or not atr_expanding(df, i):
            continue
        if bool(df.iloc[i].get("regime_trend_up")):
            continue
        out.append(_short_from_s07(df, i, level, strategy_id, "s07+atr_expand"))
    return out


def scan_c14(df: pd.DataFrame, strategy_id: str = "C14", *, symbol: str = "BTCUSDT") -> list[Signal]:
    """S08 假跌破 + RSI 超卖（按资产层固定/分位，不跨资产共用）。"""
    profile = get_asset_profile(symbol)
    lookback = 20
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        ok, _ = s08_false_break_long_setup(df, i, lookback)
        if not ok:
            continue
        row = df.iloc[i]
        rsi = float(row.get("rsi14") or 50)
        pct = row.get("rsi_pctile_180d")
        pct_f = float(pct) if pct is not None and np.isfinite(float(pct)) else None
        if not rsi_oversold_hit(rsi, pct_f, profile):
            continue
        out.append(_long_from_s08(df, i, strategy_id, f"s08+rsi_os tier={profile.tier}"))
    return out


def scan_c15(df: pd.DataFrame, strategy_id: str = "C15") -> list[Signal]:
    """S07 + 震荡市分层（range）。"""
    lookback = 20
    out: list[Signal] = []
    for i in range(max(WARMUP, lookback + 6), len(df) - 2):
        if not bool(df.iloc[i].get("regime_range")):
            continue
        ok, level = s07_fail_short_setup(df, i, lookback)
        if not ok:
            continue
        vol_pct = df.iloc[i].get("volume_pctile_180d")
        if vol_pct is None or float(vol_pct) < 60:
            continue
        out.append(_short_from_s07(df, i, level, strategy_id, "s07+range+vol"))
    return out


def scan_c16(df: pd.DataFrame, strategy_id: str = "C16") -> list[Signal]:
    """Sweep 看涨 pinbar + 量能（sweep_momentum 口径，无 OI）。"""
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        if not sweep_pinbar_at(df, i, "long"):
            continue
        row = df.iloc[i]
        atr = _atr(row)
        if atr <= 0:
            continue
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long")
        out.append(Signal(i, "long", strategy_id, "sweep_bull+vol", stop, tp, 36))
    return out


def scan_c17(df: pd.DataFrame, strategy_id: str = "C17") -> list[Signal]:
    """Sequoia ma_volume 金叉 + 趋势上行过滤。"""
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        if not bool(df.iloc[i].get("regime_trend_up")):
            continue
        if not ma_volume_cross_at(df, i):
            continue
        row = df.iloc[i]
        atr = _atr(row)
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long")
        out.append(Signal(i, "long", strategy_id, "ma_volume+trend", stop, tp, 48))
    return out


def scan_c18(df: pd.DataFrame, strategy_id: str = "C18") -> list[Signal]:
    """Sequoia turtle 突破 + 收盘在 EMA21 上方（加密版趋势过滤）。"""
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        if not turtle_breakout_at(df, i):
            continue
        row = df.iloc[i]
        ema21 = float(row.get("ema21") or 0)
        if ema21 <= 0 or float(row["close"]) < ema21:
            continue
        atr = _atr(row)
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long")
        out.append(Signal(i, "long", strategy_id, "turtle+ema21", stop, tp, 72))
    return out


def scan_c19(df: pd.DataFrame, strategy_id: str = "C19") -> list[Signal]:
    """布林上轨射击之星 + sweep 看跌 pinbar。"""
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        if not shooting_star_bb_at(row):
            continue
        if not sweep_pinbar_at(df, i, "short"):
            continue
        if not bool(row.get("regime_range")) and not bool(row.get("regime_trend_up")):
            pass
        atr = _atr(row)
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "short")
        out.append(Signal(i, "short", strategy_id, "shooting_star+sweep", stop, tp, 36))
    return out


def scan_c20(df: pd.DataFrame, strategy_id: str = "C20") -> list[Signal]:
    """看涨 FVG + CHoCH（pa/swings）。"""
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        if not bullish_fvg_unfilled_at(df, i):
            continue
        if not choch_bullish_at(df, i):
            continue
        row = df.iloc[i]
        atr = _atr(row)
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long")
        out.append(Signal(i, "long", strategy_id, "fvg+choch", stop, tp, 48))
    return out


def scan_c21(df: pd.DataFrame, strategy_id: str = "C21") -> list[Signal]:
    """VWAP 下方拉伸 + 日内 reclaim（vwap_sessions）。"""
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        if not vwap_stretch_below_at(row, df, i, pct=0.5):
            continue
        if not vwap_reclaim_bull_at(df, i):
            continue
        atr = _atr(row)
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long")
        out.append(Signal(i, "long", strategy_id, "vwap_stretch+reclaim", stop, tp, 32))
    return out


def scan_c22(
    df_15m: pd.DataFrame,
    df_1h: pd.DataFrame | None,
    df_4h: pd.DataFrame | None,
    strategy_id: str = "C22",
) -> list[Signal]:
    """S11 MTF 回调反转 + 15m 倒锤子/布林下轨（candle + MTF）。"""
    base = scan_s11(df_15m, df_1h, df_4h, "S11")
    out: list[Signal] = []
    for sig in base:
        i = sig.bar_idx
        row = df_15m.iloc[i]
        if not (inverted_hammer_bb_at(row) or float(row["close"]) <= float(row.get("bb_lower") or row["close"]) * 1.002):
            continue
        sig.strategy_id = strategy_id
        sig.reason = "mtf_pullback+candle_reversal"
        out.append(sig)
    return out


def scan_c23(df: pd.DataFrame, strategy_id: str = "C23", *, symbol: str = "BTCUSDT") -> list[Signal]:
    """pullback_engine 简化：上升趋势 + RSI 回调贴近 EMA21。"""
    from strategy_research_lab.registry.asset_class import get_asset_profile, rsi_oversold_hit

    profile = get_asset_profile(symbol)
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        if not bool(row.get("regime_trend_up")):
            continue
        rsi = float(row.get("rsi14") or 50)
        pct = row.get("rsi_pctile_180d")
        pct_f = float(pct) if pct is not None else None
        if not rsi_oversold_hit(rsi, pct_f, profile):
            continue
        ema = float(row.get("ema21") or row["close"])
        close = float(row["close"])
        if ema <= 0 or close < ema * 0.992:
            continue
        atr = _atr(row)
        if atr <= 0:
            continue
        stop, tp = _long_sl_tp(close, atr, "long", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r)
        out.append(Signal(i, "long", strategy_id, "pullback ema21", stop, tp, 48))
    return out


def scan_c24(df: pd.DataFrame, strategy_id: str = "C24", *, symbol: str = "SOLUSDT") -> list[Signal]:
    from strategy_research_lab.strategies.blocks import s08_false_break_long_setup, sweep_pinbar_at

    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        ok, _ = s08_false_break_long_setup(df, i, lookback=18)
        if not ok or not sweep_pinbar_at(df, i, "long"):
            continue
        row = df.iloc[i]
        atr = _atr(row)
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long")
        out.append(Signal(i, "long", strategy_id, "s08+sweep", stop, tp, 32))
    return out


def scan_c25(df: pd.DataFrame, strategy_id: str = "C25", *, symbol: str = "QQQUSDT") -> list[Signal]:
    """us_equity_perps：更紧 VWAP 拉伸 + reclaim。"""
    from strategy_research_lab.registry.asset_class import get_asset_profile, scaled_max_hold
    from strategy_research_lab.strategies.blocks import vwap_reclaim_bull_at, vwap_stretch_below_at

    profile = get_asset_profile(symbol)
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        if not vwap_stretch_below_at(row, df, i, pct=0.65):
            continue
        if not vwap_reclaim_bull_at(df, i):
            continue
        if not bool(row.get("regime_range")) and not bool(row.get("regime_trend_up")):
            continue
        atr = _atr(row)
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r)
        out.append(Signal(i, "long", strategy_id, "us vwap tight reclaim", stop, tp, scaled_max_hold(28, profile)))
    return out


def scan_c26(df: pd.DataFrame, strategy_id: str = "C26", *, symbol: str = "NVDAUSDT") -> list[Signal]:
    from strategy_research_lab.registry.asset_class import get_asset_profile, scaled_max_hold
    from strategy_research_lab.strategies.blocks import ma_volume_cross_at

    profile = get_asset_profile(symbol)
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        if not bool(row.get("regime_trend_up")):
            continue
        if not ma_volume_cross_at(df, i):
            continue
        atr = _atr(row)
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r)
        out.append(Signal(i, "long", strategy_id, "us sequoia ma_vol", stop, tp, scaled_max_hold(36, profile)))
    return out


def scan_c27(df: pd.DataFrame, strategy_id: str = "C27") -> list[Signal]:
    from strategy_research_lab.strategies.blocks import s07_fail_short_setup

    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        ok, level = s07_fail_short_setup(df, i)
        if not ok:
            continue
        row = df.iloc[i]
        if not bool(row.get("regime_range")):
            continue
        atr = _atr(row)
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "short")
        out.append(Signal(i, "short", strategy_id, f"s07 fail lvl={level:.2f}", stop, tp, 40))
    return out


COMBO_HANDLERS: dict[str, callable] = {
    "C13": scan_c13,
    "C14": scan_c14,
    "C15": scan_c15,
    "C16": scan_c16,
    "C17": scan_c17,
    "C18": scan_c18,
    "C19": scan_c19,
    "C20": scan_c20,
    "C21": scan_c21,
    "C23": scan_c23,
    "C24": scan_c24,
    "C25": scan_c25,
    "C26": scan_c26,
    "C27": scan_c27,
}