import numpy as np
import pandas as pd

from strategy_research_lab.indicators.library import enrich_research_df


def _synthetic_bars(n: int = 300) -> pd.DataFrame:
    rng = np.random.default_rng(42)
    close = 100 + np.cumsum(rng.normal(0, 0.3, n))
    high = close + rng.uniform(0.1, 0.5, n)
    low = close - rng.uniform(0.1, 0.5, n)
    open_ = close + rng.normal(0, 0.1, n)
    vol = rng.uniform(100, 500, n)
    ts = np.arange(n) * 3_600_000
    return pd.DataFrame({
        "open_time": ts,
        "open": open_,
        "high": high,
        "low": low,
        "close": close,
        "volume": vol,
    })


def test_enrich_adds_expected_columns():
    df = enrich_research_df(_synthetic_bars(), interval="1h")
    for col in ("rsi14", "cci20", "stoch_k", "williams_r14", "ema_dev_pct21", "rsi_pctile_180d"):
        assert col in df.columns
    assert df["rsi14"].iloc[-1] == df["rsi14"].iloc[-1]  # finite
    assert np.isfinite(df["rsi14"].iloc[-1]) or df["rsi14"].iloc[-1] is np.nan