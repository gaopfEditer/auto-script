"""UTC 日重置 VWAP（与 oi_mornitor/pa/vwap_sessions.compute_vwap 同口径，向量化）。"""
from __future__ import annotations

import numpy as np
import pandas as pd


def open_time_to_utc_day(open_time: np.ndarray | pd.Series) -> np.ndarray:
    ot = np.asarray(open_time, dtype=np.int64)
    sec = np.where(ot > 1_000_000_000_000, ot // 1000, ot)
    return sec // 86400


def daily_vwap_series(df: pd.DataFrame) -> pd.Series:
    """按 UTC 自然日累计 tp×vol / vol；新日清零（同 compute_vwap）。"""
    high = df["high"].astype(float)
    low = df["low"].astype(float)
    close = df["close"].astype(float)
    vol = df["volume"].astype(float).fillna(0.0)
    tp = (high + low + close) / 3.0
    day = open_time_to_utc_day(df["open_time"])
    day_s = pd.Series(day, index=df.index)
    cum_tp = (tp * vol).groupby(day_s, sort=False).cumsum()
    cum_vol = vol.groupby(day_s, sort=False).cumsum()
    vwap = cum_tp / cum_vol.replace(0, np.nan)
    return vwap.round(8)


def attach_daily_vwap(df: pd.DataFrame, *, col: str = "daily_vwap") -> pd.DataFrame:
    if df is None or df.empty:
        return df
    if col not in df.columns:
        df[col] = daily_vwap_series(df)
    return df


def vwap_reclaim_above_at(df: pd.DataFrame, idx: int, *, col: str = "daily_vwap") -> bool:
    """等价 detect_vwap_reclaim(...)==reclaim_above（仅用 idx-1 与 idx）。"""
    if idx < 1 or col not in df.columns:
        return False
    prev_v = df.iloc[idx - 1][col]
    cur_v = df.iloc[idx][col]
    if pd.isna(prev_v) or pd.isna(cur_v):
        return False
    prev_close = float(df.iloc[idx - 1]["close"])
    cur_close = float(df.iloc[idx]["close"])
    return prev_close < float(prev_v) and cur_close > float(cur_v)