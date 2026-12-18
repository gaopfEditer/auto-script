"""按研究宇宙编码的策略族偏好（宽搜并行，收敛时同宇宙内排序）。"""
from __future__ import annotations

from typing import Any

UNIVERSE_PREFERRED_STYLES: dict[str, tuple[str, ...]] = {
    "crypto_majors": (
        "mean_reversion",
        "trend_continuation",
        "fake_breakout",
        "mtf_structure",
        "structure_breakout",
        "benchmark",
        "flow_divergence",
    ),
    "crypto_alts": (
        "fake_breakout",
        "volatility_reversal",
        "volatility_breakout",
        "short_hold_reversion",
        "structure_breakout",
        "benchmark",
    ),
    "us_equity_perps": (
        "vwap_session",
        "gap",
        "opening_range",
        "mean_reversion_session",
        "fake_breakout",
    ),
}


def universe_preferred_styles(universe_id: str) -> tuple[str, ...]:
    return UNIVERSE_PREFERRED_STYLES.get(universe_id, ())


def style_matches_universe(universe_id: str, strategy: dict[str, Any]) -> bool:
    styles = universe_preferred_styles(universe_id)
    if not styles:
        return True
    st = str(strategy.get("style") or "")
    return st in styles


def convergence_sort_key(universe_id: str, reg: dict[str, Any], rec: dict[str, Any]) -> tuple:
    oos = rec.get("oos") or {}
    exp = oos.get("expectancy_pct")
    try:
        exp_f = float(exp) if exp is not None else -999.0
    except (TypeError, ValueError):
        exp_f = -999.0
    try:
        trades = int(oos.get("trade_count") or 0)
    except (TypeError, ValueError):
        trades = 0
    sym = str(rec.get("symbol") or "")
    from strategy_research_lab.backtest.convergence import asset_focus_matches

    return (
        style_matches_universe(universe_id, reg),
        asset_focus_matches(sym, reg),
        exp_f,
        trades,
    )