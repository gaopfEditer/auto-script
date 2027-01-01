import numpy as np
import pandas as pd

from strategy_research_lab.backtest.engine import ResearchBacktestEngine, Signal
from strategy_research_lab.backtest.splits import chronological_splits
from strategy_research_lab.indicators.library import enrich_research_df


def test_entry_uses_next_bar_open():
    n = 200
    close = np.linspace(100, 110, n)
    df = pd.DataFrame({
        "open_time": np.arange(n) * 3_600_000,
        "open": close,
        "high": close + 0.5,
        "low": close - 0.5,
        "close": close,
        "volume": np.full(n, 1000.0),
    })
    df = enrich_research_df(df, interval="1h")
    split = chronological_splits(len(df))
    sig_bar = 100
    entry_bar = sig_bar + 1
    signals = [Signal(sig_bar, "long", "TEST", stop_price=90, take_profit_price=200, max_hold_bars=5)]
    engine = ResearchBacktestEngine(warmup=50, fee_pct_per_side=0, slip_pct_per_side=0)
    trades = engine.run(df, signals, symbol="TEST", interval="1h", split=split)
    assert len(trades) == 1
    assert trades[0].entry_bar == entry_bar
    assert trades[0].entry_price == float(df.iloc[entry_bar]["open"])