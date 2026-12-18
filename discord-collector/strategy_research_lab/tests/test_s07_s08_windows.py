import numpy as np
import pandas as pd

from strategy_research_lab.indicators.library import enrich_research_df
from strategy_research_lab.strategies.blocks import s07_fail_short_setup, s08_false_break_long_setup
from strategy_research_lab.strategies.signals import scan_s07, scan_s08


def _base_df(n: int = 130) -> pd.DataFrame:
    t = np.arange(n, dtype=np.int64) * 3_600_000 + 1_700_000_000_000
    close = np.full(n, 100.0)
    high = close + 1.0
    low = close - 1.0
    open_ = close - 0.2
    vol = np.full(n, 2000.0)
    return pd.DataFrame({
        "open_time": t,
        "open": open_,
        "high": high,
        "low": low,
        "close": close,
        "volume": vol,
    })


def test_s07_level_excludes_break_bars():
    df = _base_df(130)
    i = 90
    lookback = 20
    # 构筑前高区间 [i-3-lookback : i-3) = [67:87)
    df.loc[67:86, "high"] = 105.0
    df.loc[67:86, "close"] = 104.0
    df.loc[i - 2, "close"] = 106.0
    df.loc[i - 2, "high"] = 106.5
    df.loc[i, "close"] = 103.0
    df.loc[i, "high"] = 104.0
    ok, level = s07_fail_short_setup(df, i, lookback=lookback)
    assert ok
    assert level == 105.0


def test_s08_level_excludes_probe_bar():
    df = _base_df(100)
    i = 60
    lookback = 20
    lvl = 95.0
    df.loc[i - 1 - lookback : i - 2, "low"] = lvl + 0.5
    prow = i - 1
    df.loc[prow, "low"] = lvl - 1.0
    df.loc[prow, "close"] = lvl + 1.0
    df.loc[prow, "volume"] = 5000.0
    df.loc[i, "close"] = lvl + 1.0
    ok, out_lvl = s08_false_break_long_setup(df, i, lookback=lookback)
    assert ok
    assert out_lvl <= lvl + 0.5


def test_scan_s07_s08_nonzero_on_trending_fixture():
    rng = np.random.default_rng(7)
    n = 400
    close = 30000 + np.cumsum(rng.normal(0, 120, n))
    high = close + rng.uniform(50, 200, n)
    low = close - rng.uniform(50, 200, n)
    open_ = close + rng.normal(0, 40, n)
    vol = rng.uniform(800, 4000, n)
    df = pd.DataFrame({
        "open_time": np.arange(n) * 3_600_000 + 1_700_000_000_000,
        "open": open_,
        "high": high,
        "low": low,
        "close": close,
        "volume": vol,
    })
    enriched = enrich_research_df(df, interval="1h")
    s7 = scan_s07(enriched)
    s8 = scan_s08(enriched)
    assert len(s7) > 0, "S07 should emit signals on volatile synthetic series"
    assert len(s8) > 0, "S08 should emit signals on volatile synthetic series"