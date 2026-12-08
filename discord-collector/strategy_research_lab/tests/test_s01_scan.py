from strategy_research_lab.experiments.s01_ablation import scan_s01_variant
from strategy_research_lab.indicators.library import enrich_research_df
from strategy_research_lab.tests.test_indicators import _synthetic_bars


def test_s01_variants_nested_counts():
    df = enrich_research_df(_synthetic_bars(400), interval="1h")
    counts = {v: len(scan_s01_variant(df, v, rsi_cap=30.0)) for v in "ABCDE"}
    assert counts["A"] >= counts["B"] >= counts["C"]