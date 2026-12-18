"""第一批策略信号（确定性、因果）。"""
from __future__ import annotations

from typing import Callable

import numpy as np
import pandas as pd

from strategy_research_lab.backtest.engine import Signal
from strategy_research_lab.registry.asset_class import (
    get_asset_profile,
    rsi_oversold_hit,
    scaled_max_hold,
)
from strategy_research_lab.indicators.library import (
    detect_bearish_rsi_divergence,
    detect_bullish_macd_div,
    detect_bullish_rsi_divergence,
    enrich_research_df,
)  # noqa: F401 — enrich used in S11

Handler = Callable[[pd.DataFrame, str], list[Signal]]

WARMUP = 80


def _atr(row: pd.Series) -> float:
    v = row.get("atr14")
    try:
        return float(v) if v is not None and np.isfinite(float(v)) else 0.0
    except (TypeError, ValueError):
        return 0.0


def _long_sl_tp(
    close: float,
    atr: float,
    side: str,
    *,
    stop_atr_mult: float = 1.5,
    reward_r: float = 2.0,
) -> tuple[float, float]:
    if side == "long":
        stop = close - stop_atr_mult * atr
        risk = close - stop
        tp = close + reward_r * risk
    else:
        stop = close + stop_atr_mult * atr
        risk = stop - close
        tp = close - reward_r * risk
    return stop, tp


def scan_s01(df: pd.DataFrame, strategy_id: str = "S01", *, symbol: str = "BTCUSDT") -> list[Signal]:
    profile = get_asset_profile(symbol)
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        rsi = float(row.get("rsi14") or 50)
        pct = row.get("rsi_pctile_180d")
        pct_f = float(pct) if pct is not None and np.isfinite(float(pct)) else None
        if not rsi_oversold_hit(rsi, pct_f, profile):
            continue
        from strategy_research_lab.strategies.blocks import market_filter_long

        if not market_filter_long(row, rsi, profile=profile):
            continue
        close = float(row["close"])
        bb_lo = float(row.get("bb_lower") or close)
        if close > bb_lo * 1.002:
            continue
        atr = _atr(row)
        if atr <= 0:
            continue
        stop, tp = _long_sl_tp(
            close, atr, "long", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r,
        )
        out.append(Signal(bar_idx=i, side="long", strategy_id=strategy_id,
                          reason=f"RSI={rsi:.1f} bb_outside tier={profile.tier}", stop_price=stop,
                          take_profit_price=tp, max_hold_bars=scaled_max_hold(48, profile)))
    return out


def scan_s02(df: pd.DataFrame, strategy_id: str = "S02") -> list[Signal]:
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        if detect_bullish_rsi_divergence(df, i) and detect_bullish_macd_div(df, i):
            row = df.iloc[i]
            close = float(row["close"])
            atr = _atr(row)
            if atr <= 0:
                continue
            stop, tp = _long_sl_tp(close, atr, "long")
            out.append(Signal(i, "long", strategy_id, "rsi+macd bull div", stop, tp, 72))
        if detect_bearish_rsi_divergence(df, i):
            row = df.iloc[i]
            close = float(row["close"])
            atr = _atr(row)
            if atr <= 0:
                continue
            stop, tp = _long_sl_tp(close, atr, "short")
            out.append(Signal(i, "short", strategy_id, "rsi bear div", stop, tp, 72))
    return out


def scan_s04(df: pd.DataFrame, strategy_id: str = "S04") -> list[Signal]:
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        if i < 2:
            continue
        rows = [df.iloc[i - 2], df.iloc[i - 1], df.iloc[i]]
        atr = _atr(df.iloc[i])
        if atr <= 0:
            continue
        bodies = [abs(float(r["close"]) - float(r["open"])) for r in rows[:2]]
        if bodies[0] < 1.2 * atr or bodies[1] < 1.2 * atr:
            continue
        same_bull = float(rows[0]["close"]) > float(rows[0]["open"]) and float(rows[1]["close"]) > float(rows[1]["open"])
        same_bear = float(rows[0]["close"]) < float(rows[0]["open"]) and float(rows[1]["close"]) < float(rows[1]["open"])
        vol_ma = float(rows[2].get("vol_sma20") or 0)
        vol = float(rows[2]["volume"])
        if vol_ma <= 0 or vol >= 0.7 * vol_ma:
            continue
        if same_bull:
            close = float(rows[2]["close"])
            stop, tp = _long_sl_tp(close, atr, "short")
            out.append(Signal(i, "short", strategy_id, "bull exhaustion", stop, tp, 36))
        if same_bear:
            close = float(rows[2]["close"])
            stop, tp = _long_sl_tp(close, atr, "long")
            out.append(Signal(i, "long", strategy_id, "bear exhaustion", stop, tp, 36))
    return out


def scan_s05(df: pd.DataFrame, strategy_id: str = "S05") -> list[Signal]:
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        prev, row = df.iloc[i - 1], df.iloc[i]
        atr = _atr(row)
        if atr <= 0:
            continue
        move = float(prev["close"]) - float(prev["open"])
        if move < 1.5 * atr:
            continue
        if float(row["high"]) > float(prev["high"]):
            continue
        if float(row["close"]) >= float(row["open"]):
            continue
        close = float(row["close"])
        stop = float(prev["high"]) + atr
        tp = float(row.get("ema21") or close)
        out.append(Signal(i, "short", strategy_id, "failed continuation up", stop, tp, 24))
    return out


def scan_s06(df: pd.DataFrame, strategy_id: str = "S06") -> list[Signal]:
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        prev, row = df.iloc[i - 1], df.iloc[i]
        atr = _atr(row)
        if atr <= 0:
            continue
        move = float(prev["open"]) - float(prev["close"])
        if move < 1.5 * atr:
            continue
        if float(row["low"]) < float(prev["low"]):
            continue
        if float(row["close"]) <= float(row["open"]):
            continue
        close = float(row["close"])
        stop = float(prev["low"]) - atr
        tp = float(row.get("ema21") or close)
        out.append(Signal(i, "long", strategy_id, "failed continuation down", stop, tp, 24))
    return out


def scan_s07(df: pd.DataFrame, strategy_id: str = "S07") -> list[Signal]:
    from strategy_research_lab.strategies.blocks import s07_fail_short_setup

    lookback = 20 * 24 if "4h" in str(df.attrs.get("research_interval", "1h")) else 20
    out: list[Signal] = []
    for i in range(max(WARMUP, lookback + 6), len(df) - 2):
        ok, level = s07_fail_short_setup(df, i, lookback=lookback)
        if not ok:
            continue
        atr = _atr(df.iloc[i])
        close = float(df.iloc[i]["close"])
        stop = level + 1.0 * atr
        _, tp = _long_sl_tp(close, atr, "short")
        out.append(Signal(i, "short", strategy_id, "breakout fail", stop, tp, 48))
    return out


def scan_s08(df: pd.DataFrame, strategy_id: str = "S08") -> list[Signal]:
    from strategy_research_lab.strategies.blocks import s08_false_break_long_setup

    lookback = 20
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        ok, _lvl = s08_false_break_long_setup(df, i, lookback=lookback)
        if not ok:
            continue
        prow = df.iloc[i - 1]
        row = df.iloc[i]
        atr = _atr(row)
        close = float(row["close"])
        stop = float(prow["low"]) - atr
        tp = close + 2 * (close - stop)
        out.append(Signal(i, "long", strategy_id, "false breakdown", stop, tp, 36))
    return out


def scan_s09(df: pd.DataFrame, strategy_id: str = "S09") -> list[Signal]:
    if "oi" not in df.columns or df["oi"].isna().all():
        return []
    return []


def scan_s11(
    df_15m: pd.DataFrame,
    df_1h: pd.DataFrame | None,
    df_4h: pd.DataFrame | None,
    strategy_id: str = "S11",
) -> list[Signal]:
    if df_1h is None or df_4h is None or df_15m.empty:
        return []
    out: list[Signal] = []
    h4 = enrich_research_df(df_4h, interval="4h")
    h1 = enrich_research_df(df_1h, interval="1h")
    m15 = enrich_research_df(df_15m, interval="15m")
    if len(h4) < 30 or len(h1) < 30:
        return []
    ts_15 = m15["open_time"].astype("int64")
    if ts_15.iloc[0] < 1_000_000_000_000:
        ts_15 = ts_15 * 1000
    ts_1h = h1["open_time"].astype("int64")
    if ts_1h.iloc[0] < 1_000_000_000_000:
        ts_1h = ts_1h * 1000
    ts_4h = h4["open_time"].astype("int64")
    if ts_4h.iloc[0] < 1_000_000_000_000:
        ts_4h = ts_4h * 1000
    ptr_1h = 0
    ptr_4h = 0
    for i in range(WARMUP, len(m15) - 2):
        t = int(ts_15.iloc[i])
        while ptr_4h + 1 < len(ts_4h) and int(ts_4h.iloc[ptr_4h + 1]) <= t:
            ptr_4h += 1
        while ptr_1h + 1 < len(ts_1h) and int(ts_1h.iloc[ptr_1h + 1]) <= t:
            ptr_1h += 1
        if not bool(h4.iloc[ptr_4h].get("regime_trend_up")):
            continue
        rsi_1h = float(h1.iloc[ptr_1h].get("rsi14") or 50)
        if not (35 <= rsi_1h <= 45):
            continue
        row = m15.iloc[i]
        if float(row["close"]) <= float(row["open"]):
            continue
        atr = _atr(row)
        if atr <= 0:
            continue
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long")
        out.append(Signal(i, "long", strategy_id, "mtf pullback reversal", stop, tp, 32))
    return out


def scan_p0_rsi(df: pd.DataFrame, strategy_id: str = "P0-RSI", *, symbol: str = "BTCUSDT") -> list[Signal]:
    profile = get_asset_profile(symbol)
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        rsi = float(row.get("rsi14") or 50)
        pct = row.get("rsi_pctile_180d")
        pct_f = float(pct) if pct is not None and np.isfinite(float(pct)) else None
        atr = _atr(row)
        if atr <= 0:
            continue
        if rsi_oversold_hit(rsi, pct_f, profile, strict=True):
            c = float(row["close"])
            stop, tp = _long_sl_tp(
                c, atr, "long", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r,
            )
            hold = scaled_max_hold(36, profile)
            out.append(Signal(i, "long", strategy_id, f"rsi os tier={profile.tier}", stop, tp, hold))
        ob = rsi >= profile.rsi_overbought_fixed or (
            pct_f is not None and pct_f >= profile.rsi_overbought_pct_min
        )
        if ob and bool(row.get("regime_range")):
            c = float(row["close"])
            stop, tp = _long_sl_tp(
                c, atr, "short", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r,
            )
            out.append(Signal(i, "short", strategy_id, "rsi ob range", stop, tp, scaled_max_hold(36, profile)))
    return out


def scan_p0_cci(df: pd.DataFrame, strategy_id: str = "P0-CCI") -> list[Signal]:
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        cci = float(row.get("cci20") or 0)
        atr = _atr(row)
        if atr <= 0:
            continue
        if cci <= -200:
            c = float(row["close"])
            stop, tp = _long_sl_tp(c, atr, "long")
            out.append(Signal(i, "long", strategy_id, "cci extreme low", stop, tp, 36))
        if cci >= 200 and bool(row.get("regime_range")):
            c = float(row["close"])
            stop, tp = _long_sl_tp(c, atr, "short")
            out.append(Signal(i, "short", strategy_id, "cci extreme high", stop, tp, 36))
    return out


def scan_p0_stoch(df: pd.DataFrame, strategy_id: str = "P0-STOCH") -> list[Signal]:
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        k = float(row.get("stoch_k") or 50)
        atr = _atr(row)
        if atr <= 0:
            continue
        if k <= 10:
            c = float(row["close"])
            stop, tp = _long_sl_tp(c, atr, "long")
            out.append(Signal(i, "long", strategy_id, "stoch os", stop, tp, 36))
        if k >= 90 and bool(row.get("regime_range")):
            c = float(row["close"])
            stop, tp = _long_sl_tp(c, atr, "short")
            out.append(Signal(i, "short", strategy_id, "stoch ob", stop, tp, 36))
    return out


def scan_p0_macd_hist(df: pd.DataFrame, strategy_id: str = "P0-MACD-HIST") -> list[Signal]:
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        if i < 2:
            continue
        h0 = float(df.iloc[i].get("macd_hist") or 0)
        h1 = float(df.iloc[i - 1].get("macd_hist") or 0)
        h2 = float(df.iloc[i - 2].get("macd_hist") or 0)
        atr = _atr(df.iloc[i])
        if atr <= 0:
            continue
        if h0 < 0 and h0 > h1 > h2:
            c = float(df.iloc[i]["close"])
            stop, tp = _long_sl_tp(c, atr, "long")
            out.append(Signal(i, "long", strategy_id, "macd hist decay up", stop, tp, 36))
        if h0 > 0 and h0 < h1 < h2 and bool(df.iloc[i].get("regime_range")):
            c = float(df.iloc[i]["close"])
            stop, tp = _long_sl_tp(c, atr, "short")
            out.append(Signal(i, "short", strategy_id, "macd hist decay down", stop, tp, 36))
    return out


def scan_p0_ema_dev(df: pd.DataFrame, strategy_id: str = "P0-EMA-DEV") -> list[Signal]:
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        dev = float(row.get("ema_dev_pct21") or 0)
        atr = _atr(row)
        if atr <= 0:
            continue
        if dev <= -2.5:
            c = float(row["close"])
            stop, tp = _long_sl_tp(c, atr, "long")
            out.append(Signal(i, "long", strategy_id, "ema stretch down", stop, tp, 36))
        if dev >= 2.5 and bool(row.get("regime_range")):
            c = float(row["close"])
            stop, tp = _long_sl_tp(c, atr, "short")
            out.append(Signal(i, "short", strategy_id, "ema stretch up", stop, tp, 36))
    return out


def scan_s13(df: pd.DataFrame, strategy_id: str = "S13", *, symbol: str = "QQQUSDT") -> list[Signal]:
    """us_equity_perps：VWAP 拉伸 + reclaim（oi_mornitor/pa/vwap_sessions）。"""
    from strategy_research_lab.strategies.blocks import vwap_reclaim_bull_at, vwap_stretch_below_at

    profile = get_asset_profile(symbol)
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        if not vwap_stretch_below_at(row, df, i, pct=0.45):
            continue
        if not vwap_reclaim_bull_at(df, i):
            continue
        atr = _atr(row)
        if atr <= 0:
            continue
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r)
        out.append(Signal(i, "long", strategy_id, "us vwap reclaim", stop, tp, scaled_max_hold(32, profile)))
    return out


def scan_s14(df: pd.DataFrame, strategy_id: str = "S14", *, symbol: str = "SOLUSDT") -> list[Signal]:
    """crypto_alts：小级别假跌破（STV2 s06_small_fake_break 简化）。"""
    from strategy_research_lab.strategies.blocks import s08_false_break_long_setup

    profile = get_asset_profile(symbol)
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        ok, lvl = s08_false_break_long_setup(df, i, lookback=12)
        if not ok:
            continue
        row = df.iloc[i]
        vol = float(row.get("volume") or 0)
        vma = float(row.get("vol_sma20") or vol or 1)
        if vol < 1.05 * vma:
            continue
        atr = _atr(row)
        if atr <= 0:
            continue
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r)
        out.append(Signal(i, "long", strategy_id, f"small 2b lvl={lvl:.2f}", stop, tp, scaled_max_hold(28, profile)))
    return out


def scan_s15(df: pd.DataFrame, strategy_id: str = "S15", *, symbol: str = "SOLUSDT") -> list[Signal]:
    """crypto_alts：扫荡看涨 + 波动扩张（sweep_momentum）。"""
    from strategy_research_lab.strategies.blocks import atr_expanding, sweep_pinbar_at

    profile = get_asset_profile(symbol)
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        if not sweep_pinbar_at(df, i, "long"):
            continue
        if not atr_expanding(df, i):
            continue
        row = df.iloc[i]
        if bool(row.get("regime_trend_down")):
            continue
        atr = _atr(row)
        close = float(row["close"])
        stop, tp = _long_sl_tp(close, atr, "long", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r)
        out.append(Signal(i, "long", strategy_id, "sweep+atr_expand", stop, tp, scaled_max_hold(24, profile)))
    return out


def scan_s16(df: pd.DataFrame, strategy_id: str = "S16", *, symbol: str = "BTCUSDT") -> list[Signal]:
    """crypto_majors：EMA21 趋势带回踩（tight_sl_15m 思路）。"""
    profile = get_asset_profile(symbol)
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        if not bool(row.get("regime_trend_up")):
            continue
        ema = float(row.get("ema21") or row["close"])
        close = float(row["close"])
        if ema <= 0 or abs(close - ema) / ema > 0.004:
            continue
        rsi = float(row.get("rsi14") or 50)
        if rsi < 36 or rsi > 52:
            continue
        atr = _atr(row)
        if atr <= 0:
            continue
        stop, tp = _long_sl_tp(close, atr, "long", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r)
        out.append(Signal(i, "long", strategy_id, "ema21 pullback", stop, tp, scaled_max_hold(40, profile)))
    return out


def scan_s17(df: pd.DataFrame, strategy_id: str = "S17", *, symbol: str = "DOGEUSDT") -> list[Signal]:
    """crypto_alts：区间极端放量反转（range_extreme_volume 简化）。"""
    profile = get_asset_profile(symbol)
    out: list[Signal] = []
    for i in range(WARMUP, len(df) - 2):
        row = df.iloc[i]
        vp = row.get("volume_pctile_180d")
        if vp is None or float(vp) < 92:
            continue
        if not bool(row.get("regime_range")):
            continue
        bb_u = float(row.get("bb_upper") or 0)
        close = float(row["close"])
        if bb_u <= 0 or close < bb_u:
            continue
        atr = _atr(row)
        if atr <= 0:
            continue
        stop, tp = _long_sl_tp(close, atr, "short", stop_atr_mult=profile.stop_atr_mult, reward_r=profile.reward_r)
        out.append(Signal(i, "short", strategy_id, "range vol spike fade", stop, tp, scaled_max_hold(20, profile)))
    return out


SCAN_HANDLERS: dict[str, Handler] = {
    "S01": scan_s01,
    "S02": scan_s02,
    "S04": scan_s04,
    "S05": scan_s05,
    "S06": scan_s06,
    "S07": scan_s07,
    "S08": scan_s08,
    "S09": scan_s09,
    "S13": scan_s13,
    "S14": scan_s14,
    "S15": scan_s15,
    "S16": scan_s16,
    "S17": scan_s17,
    "P0-RSI": scan_p0_rsi,
    "P0-CCI": scan_p0_cci,
    "P0-STOCH": scan_p0_stoch,
    "P0-MACD-HIST": scan_p0_macd_hist,
    "P0-EMA-DEV": scan_p0_ema_dev,
}


def scan_all_for_strategy(strategy_id: str, df: pd.DataFrame) -> list[Signal]:
    fn = SCAN_HANDLERS.get(strategy_id)
    if fn is None:
        return []
    return fn(df, strategy_id)