from strategy_research_lab.backtest.convergence import (
    build_convergence_shortlist,
    is_convergence_candidate,
)
from strategy_research_lab.registry.loader import load_registry


def _rec(oos_exp=0.1, oos_n=10, val_exp=0.05, train_n=20):
    return {
        "symbol": "BTCUSDT",
        "strategy_id": "S07",
        "interval": "1h",
        "train": {"trade_count": train_n, "expectancy_pct": 0.2},
        "validation": {"trade_count": 8, "expectancy_pct": val_exp},
        "oos": {"trade_count": oos_n, "expectancy_pct": oos_exp, "max_drawdown_pct": 10},
    }


def test_convergence_rejects_low_oos_expectancy():
    reg = {s["strategy_id"]: s for s in load_registry()}
    ok, _ = is_convergence_candidate(_rec(oos_exp=-0.5), reg["S07"])
    assert not ok


def test_shortlist_per_symbol_only():
    reg = {s["strategy_id"]: s for s in load_registry()}
    rows = [_rec(), {**_rec(), "symbol": "ETHUSDT", "strategy_id": "S08"}]
    short = build_convergence_shortlist(rows, reg)
    assert "BTCUSDT" in short
    assert "ETHUSDT" in short
    assert all(s["symbol"] == "BTCUSDT" for s in short["BTCUSDT"])