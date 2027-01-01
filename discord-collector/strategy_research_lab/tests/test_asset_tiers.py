from strategy_research_lab.registry.asset_class import (
    classify_symbol,
    get_asset_profile,
    rsi_oversold_hit,
    strategy_applies_to,
)
from strategy_research_lab.registry.loader import load_registry


def test_classify_major_vs_alt_vs_equity():
    assert classify_symbol("BTCUSDT") == "major_crypto"
    assert classify_symbol("SOLUSDT") == "high_vol_alt"
    assert classify_symbol("SPY") == "us_equity"
    assert classify_symbol("QQQUSDT") == "us_equity_perp"


def test_major_vs_alt_rsi_thresholds_differ():
    major = get_asset_profile("BTCUSDT")
    alt = get_asset_profile("SOLUSDT")
    assert major.rsi_oversold_fixed > alt.rsi_oversold_strict_fixed or major.prefer_percentile != alt.prefer_percentile
    assert alt.prefer_percentile is True
    assert alt.max_hold_bars_scale < major.max_hold_bars_scale


def test_rsi_hit_prefers_percentile_for_alt():
    alt = get_asset_profile("DOGEUSDT")
    assert rsi_oversold_hit(28, 4.0, alt) is True
    assert rsi_oversold_hit(28, 50.0, alt) is False


def test_registry_enrichment_and_applicability():
    reg = {s["strategy_id"]: s for s in load_registry()}
    assert reg["S01"]["style"] == "mean_reversion"
    assert reg["C21"]["style"] == "vwap_session"
    ok, _ = strategy_applies_to(reg["S01"], "BTCUSDT")
    assert ok
    ok2, reason = strategy_applies_to(reg["S01"], "SPY")
    assert not ok2
    assert reason is not None