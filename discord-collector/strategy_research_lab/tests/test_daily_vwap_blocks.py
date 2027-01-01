import numpy as np
import pandas as pd

from oi_mornitor.pa.vwap_sessions import compute_vwap, detect_vwap_reclaim
from strategy_research_lab.indicators.daily_vwap import daily_vwap_series, vwap_reclaim_above_at
from strategy_research_lab.indicators.library import enrich_research_df
from oi_mornitor.strategy_sequoia.strategies import detect_ma_volume
from strategy_research_lab.strategies.blocks import (
    ma_volume_cross_at,
    row_candles,
    vwap_reclaim_bull_at,
    vwap_stretch_below_at,
)


def _bars(n: int = 200, *, step_ms: int = 3_600_000) -> pd.DataFrame:
    rng = np.random.default_rng(42)
    close = 100 + np.cumsum(rng.normal(0, 0.5, n))
    high = close + rng.uniform(0.1, 0.8, n)
    low = close - rng.uniform(0.1, 0.8, n)
    opn = close + rng.normal(0, 0.2, n)
    vol = rng.uniform(1000, 5000, n)
    ts = np.arange(n) * step_ms + 1_700_000_000_000
    return pd.DataFrame({
        "open_time": ts.astype(np.int64),
        "open": opn,
        "high": high,
        "low": low,
        "close": close,
        "volume": vol,
    })


def test_daily_vwap_matches_compute_vwap_at_sample_indices():
    df = enrich_research_df(_bars(400), interval="1h")
    series = daily_vwap_series(df)
    for idx in (50, 120, 200, 350):
        candles = row_candles(df, idx)
        ref = compute_vwap(candles)["current"]
        got = series.iloc[idx]
        assert ref is not None
        assert abs(float(got) - float(ref)) < 1e-6


def test_reclaim_equivalent_to_detect_vwap_reclaim():
    df = enrich_research_df(_bars(500), interval="15m")
    for idx in range(3, len(df)):
        candles = row_candles(df, idx)
        vwap = compute_vwap(candles)
        pts = (vwap.get("points") or [])[-2:]
        legacy = detect_vwap_reclaim(candles, pts) == "reclaim_above"
        fast = vwap_reclaim_above_at(df, idx)
        if legacy:
            assert fast
        assert vwap_reclaim_bull_at(df, idx) == fast


def test_ma_volume_cross_uses_single_scan():
    df = enrich_research_df(_bars(300), interval="1h")
    hits_once = {int(h["bar_index"]) for h in detect_ma_volume(df)}
    for idx in range(80, len(df) - 2):
        assert ma_volume_cross_at(df, idx) == (idx in hits_once)


def test_vwap_stretch_uses_column_not_quadratic():
    df = enrich_research_df(_bars(100), interval="1h")
    row = df.iloc[50]
    v = float(df.iloc[50]["daily_vwap"])
    close = float(row["close"])
    assert vwap_stretch_below_at(row, df, 50, pct=0.0) is (close < v)
    assert vwap_stretch_below_at(row, df, 50, pct=50.0) is (close < v * 0.5)