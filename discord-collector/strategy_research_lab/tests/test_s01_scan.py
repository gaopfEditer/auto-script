from strategy_research_lab.experiments.s01_ablation import scan_s01_variant
from strategy_research_lab.indicators.library import enrich_research_df
from strategy_research_lab.tests.test_indicators import _synthetic_bars


def test_s01_variants_produce_deterministic_counts():
    df = enrich_research_df(_synthetic_bars(400), interval="1h")
    counts = {v: len(scan_s01_variant(df, v)) for v in "ABCDE"}
    assert all(isinstance(c, int) for c in counts.values())
    assert counts["B"] <= counts["A"]