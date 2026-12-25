from strategy_research_lab.registry.asset_class import classify_symbol, strategy_applies_to
from strategy_research_lab.registry.loader import load_registry
from strategy_research_lab.registry.strategy_family import style_matches_universe
from strategy_research_lab.registry.universes import classify_universe


def test_universe_classification():
    assert classify_universe("BTCUSDT") == "crypto_majors"
    assert classify_universe("SOLUSDT") == "crypto_alts"
    assert classify_universe("NVDAUSDT") == "us_equity_perps"
    assert classify_universe("1000PEPEUSDT") == "crypto_alts"


def test_tier_aligns_with_universe():
    assert classify_symbol("AAPLUSDT") == "us_equity_perp"
    assert classify_symbol("ETHUSDT") == "major_crypto"


def test_strategy_universe_gates():
    reg = {s["strategy_id"]: s for s in load_registry()}
    ok, _ = strategy_applies_to(reg["S01"], "BTCUSDT")
    assert ok
    ok2, reason = strategy_applies_to(reg["S01"], "NVDAUSDT")
    assert not ok2
    assert "universe" in (reason or "")
    ok3, _ = strategy_applies_to(reg["S13"], "QQQUSDT")
    assert ok3
    ok4, _ = strategy_applies_to(reg["S13"], "BTCUSDT")
    assert not ok4


def test_style_preference_by_universe():
    reg = {s["strategy_id"]: s for s in load_registry()}
    assert style_matches_universe("crypto_majors", reg["S16"])
    assert style_matches_universe("us_equity_perps", reg["S13"])
    assert not style_matches_universe("us_equity_perps", reg["S16"])