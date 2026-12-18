from strategy_research_lab.experiments.s01_ablation import scan_s01_variant
from strategy_research_lab.indicators.library import enrich_research_df
from strategy_research_lab.tests.test_indicators import _synthetic_bars


def test_s01_nested_monotone_signal_count():
    df = enrich_research_df(_synthetic_bars(500), interval="1h")
    counts = {v: len(scan_s01_variant(df, v, rsi_cap=30.0, symbol="BTCUSDT")) for v in "ABCDE"}
    assert counts["A"] >= counts["B"] >= counts["C"] >= counts["D"] >= counts["E"]


def test_s01_rsi20_stricter_than_30():
    df = enrich_research_df(_synthetic_bars(500), interval="1h")
    a30 = len(scan_s01_variant(df, "A", rsi_cap=30.0, symbol="BTCUSDT"))
    a20 = len(scan_s01_variant(df, "A", rsi_cap=20.0, symbol="BTCUSDT"))
    assert a20 <= a30