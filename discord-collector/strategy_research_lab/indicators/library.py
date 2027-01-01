"""研究用指标库：在 pattern_detector 基础上扩展 CCI/Stoch/%R/分位/极端持续/背离辅助。"""
from __future__ import annotations

import numpy as np
import pandas as pd

from oi_mornitor.pattern_detector import enrich_indicators
from strategy_research_lab.indicators.daily_vwap import attach_daily_vwap
from strategy_research_lab.indicators.thresholds import lookback_bars_for_days, percentile_rank


def _wilder_rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = (-delta).clip(lower=0)
    avg_gain = gain.ewm(alpha=1 / period, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1 / period, adjust=False).mean()
    rs = avg_gain / avg_loss.replace(0, np.nan)
    return 100 - (100 / (1 + rs))


def _cci(high: pd.Series, low: pd.Series, close: pd.Series, period: int = 20) -> pd.Series:
    tp = (high + low + close) / 3.0
    sma = tp.rolling(period, min_periods=period).mean()
    mad = tp.rolling(period, min_periods=period).apply(lambda x: np.abs(x - x.mean()).mean(), raw=True)
    return (tp - sma) / (0.015 * mad.replace(0, np.nan))


def _stochastic(high: pd.Series, low: pd.Series, close: pd.Series, k: int = 14, d: int = 3):
    lo = low.rolling(k, min_periods=k).min()
    hi = high.rolling(k, min_periods=k).max()
    stoch_k = 100 * (close - lo) / (hi - lo).replace(0, np.nan)
    stoch_d = stoch_k.rolling(d, min_periods=d).mean()
    return stoch_k, stoch_d


def _williams_r(high: pd.Series, low: pd.Series, close: pd.Series, period: int = 14) -> pd.Series:
    hi = high.rolling(period, min_periods=period).max()
    lo = low.rolling(period, min_periods=period).min()
    return -100 * (hi - close) / (hi - lo).replace(0, np.nan)


def _ema_deviation_pct(close: pd.Series, span: int = 21) -> pd.Series:
    ema = close.ewm(span=span, adjust=False).mean()
    return (close - ema) / ema.replace(0, np.nan) * 100.0


def _consecutive_true(mask: pd.Series) -> pd.Series:
    """当前 bar 结束时，该条件已连续为 True 的根数（含当前）。"""
    out = np.zeros(len(mask), dtype=int)
    run = 0
    arr = mask.fillna(False).to_numpy()
    for i, v in enumerate(arr):
        if v:
            run += 1
        else:
            run = 0
        out[i] = run
    return pd.Series(out, index=mask.index)


def enrich_research_df(
    df: pd.DataFrame,
    *,
    interval: str = "1h",
    percentile_days: int = 180,
    symbol: str | None = None,
) -> pd.DataFrame:
    """因果指标 enrichment；分位数与 regime 按 symbol 所属资产层口径（不跨资产共用阈值）。"""
    if df is None or df.empty:
        return df
    from strategy_research_lab.registry.asset_class import get_asset_profile

    profile = get_asset_profile(symbol or "BTCUSDT")
    out = enrich_indicators(df)
    close = out["close"].astype(float)
    high = out["high"].astype(float)
    low = out["low"].astype(float)
    volume = out["volume"].astype(float)

    out["rsi14"] = _wilder_rsi(close, 14)
    out["cci20"] = _cci(high, low, close, 20)
    out["stoch_k"], out["stoch_d"] = _stochastic(high, low, close)
    out["williams_r14"] = _williams_r(high, low, close, 14)

    prev_close = close.shift(1)
    tr = pd.concat([(high - low).abs(), (high - prev_close).abs(), (low - prev_close).abs()], axis=1).max(axis=1)
    if "atr14" not in out.columns:
        out["atr14"] = tr.rolling(14, min_periods=3).mean()

    out["ema21"] = close.ewm(span=21, adjust=False).mean()
    out["ema_dev_pct21"] = _ema_deviation_pct(close, 21)
    out["bb_width_pct"] = (out["bb_upper"] - out["bb_lower"]) / out["bb_basis"].replace(0, np.nan) * 100.0

    out["rsi_slope"] = out["rsi14"].diff()
    out["macd_hist_slope"] = out["macd_hist"].diff()

    lb = lookback_bars_for_days(interval, percentile_days)
    out["rsi_pctile_180d"] = out["rsi14"].rolling(lb, min_periods=max(20, lb // 10)).apply(
        lambda w: percentile_rank(w[:-1], w.iloc[-1]) if len(w) > 5 else np.nan,
        raw=False,
    )
    # rolling.apply 上式含当前值在窗口内 — 改为逐行因果
    rsi_pct = []
    rsi_arr = out["rsi14"].to_numpy()
    for i in range(len(out)):
        start = max(0, i - lb + 1)
        window = rsi_arr[start : i + 1]
        if len(window) < 6 or np.isnan(window[-1]):
            rsi_pct.append(np.nan)
        else:
            rsi_pct.append(percentile_rank(window[:-1], float(window[-1])))
    out["rsi_pctile_180d"] = rsi_pct

    vol_pct = []
    vol_arr = volume.to_numpy()
    for i in range(len(out)):
        start = max(0, i - lb + 1)
        window = vol_arr[start : i + 1]
        if len(window) < 6:
            vol_pct.append(np.nan)
        else:
            vol_pct.append(percentile_rank(window[:-1], float(window[-1])))
    out["volume_pctile_180d"] = vol_pct

    out["rsi_extreme_os"] = out["rsi14"] <= 30
    out["rsi_extreme_ob"] = out["rsi14"] >= 70
    out["rsi_os_streak"] = _consecutive_true(out["rsi_extreme_os"])
    out["rsi_ob_streak"] = _consecutive_true(out["rsi_extreme_ob"])

    # 简易趋势：EMA21 斜率 + 价格相对 EMA
    slope_thr = float(profile.regime_trend_slope_pct)
    out["ema21_slope"] = out["ema21"].pct_change(5) * 100.0
    out["regime_trend_up"] = (close > out["ema21"]) & (out["ema21_slope"] > slope_thr)
    out["regime_trend_down"] = (close < out["ema21"]) & (out["ema21_slope"] < -slope_thr)
    out["regime_range"] = ~(out["regime_trend_up"] | out["regime_trend_down"])

    attach_daily_vwap(out)

    out.attrs["research_interval"] = interval
    out.attrs["percentile_lookback_bars"] = lb
    out.attrs["asset_tier"] = profile.tier
    out.attrs["symbol"] = symbol
    return out


def causal_pivot_low(low: np.ndarray, idx: int, left: int = 2, right: int = 2) -> bool:
    """在 idx 处判断是否为 pivot low：仅当 idx+right <= 当前可用最后一根时确认。"""
    if idx < left or idx + right >= len(low):
        return False
    window = low[idx - left : idx + right + 1]
    return float(low[idx]) == float(np.min(window))


def causal_pivot_high(high: np.ndarray, idx: int, left: int = 2, right: int = 2) -> bool:
    if idx < left or idx + right >= len(high):
        return False
    window = high[idx - left : idx + right + 1]
    return float(high[idx]) == float(np.max(window))


def detect_bullish_rsi_divergence(
    df: pd.DataFrame,
    idx: int,
    *,
    lookback: int = 40,
) -> bool:
    """价格更低低点 + RSI 更高低点（pivot 均因果确认）。"""
    if idx < lookback + 5 or "rsi14" not in df.columns:
        return False
    low = df["low"].astype(float).to_numpy()
    rsi = df["rsi14"].astype(float).to_numpy()
    pivots: list[int] = []
    for k in range(idx - lookback, idx - 2):
        if causal_pivot_low(low, k, 2, 2):
            pivots.append(k)
    if len(pivots) < 2:
        return False
    p1, p2 = pivots[-2], pivots[-1]
    return float(low[p2]) < float(low[p1]) and float(rsi[p2]) > float(rsi[p1])


def detect_bearish_rsi_divergence(df: pd.DataFrame, idx: int, *, lookback: int = 40) -> bool:
    if idx < lookback + 5 or "rsi14" not in df.columns:
        return False
    high = df["high"].astype(float).to_numpy()
    rsi = df["rsi14"].astype(float).to_numpy()
    pivots: list[int] = []
    for k in range(idx - lookback, idx - 2):
        if causal_pivot_high(high, k, 2, 2):
            pivots.append(k)
    if len(pivots) < 2:
        return False
    p1, p2 = pivots[-2], pivots[-1]
    return float(high[p2]) > float(high[p1]) and float(rsi[p2]) < float(rsi[p1])


def detect_bullish_macd_div(df: pd.DataFrame, idx: int, *, lookback: int = 40) -> bool:
    if idx < lookback + 5 or "macd_hist" not in df.columns:
        return False
    low = df["low"].astype(float).to_numpy()
    hist = df["macd_hist"].astype(float).to_numpy()
    pivots: list[int] = []
    for k in range(idx - lookback, idx - 2):
        if causal_pivot_low(low, k, 2, 2):
            pivots.append(k)
    if len(pivots) < 2:
        return False
    p1, p2 = pivots[-2], pivots[-1]
    return float(low[p2]) < float(low[p1]) and float(hist[p2]) > float(hist[p1])