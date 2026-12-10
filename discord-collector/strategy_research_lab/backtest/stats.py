"""研究回测统计摘要。"""
from __future__ import annotations

from typing import Any

from strategy_research_lab.backtest.engine import TradeRecord


def summarize_trades(trades: list[TradeRecord], *, segment: str | None = None) -> dict[str, Any]:
    rows = [t for t in trades if segment is None or t.segment == segment]
    settled = [t for t in rows if t.exit_price is not None]
    if not settled:
        return {
            "segment": segment or "all",
            "trade_count": 0,
            "win_rate": None,
            "expectancy_pct": None,
            "profit_factor": None,
            "max_drawdown_pct": None,
            "avg_mae_pct": None,
            "avg_mfe_pct": None,
        }
    wins = [t for t in settled if t.net_pnl_pct > 0]
    losses = [t for t in settled if t.net_pnl_pct < 0]
    gross_win = sum(t.net_pnl_pct for t in wins)
    gross_loss = abs(sum(t.net_pnl_pct for t in losses))
    pf = (gross_win / gross_loss) if gross_loss > 1e-9 else None
    equity = 100.0
    peak = equity
    max_dd = 0.0
    for t in sorted(settled, key=lambda x: x.entry_time):
        equity *= 1.0 + t.net_pnl_pct / 100.0
        peak = max(peak, equity)
        dd = (peak - equity) / peak * 100.0 if peak > 0 else 0.0
        max_dd = max(max_dd, dd)
    exp = sum(t.net_pnl_pct for t in settled) / len(settled)
    return {
        "segment": segment or "all",
        "trade_count": len(settled),
        "win_rate": round(len(wins) / len(settled), 4) if settled else None,
        "expectancy_pct": round(exp, 4),
        "profit_factor": round(pf, 4) if pf is not None else None,
        "max_drawdown_pct": round(max_dd, 4),
        "avg_mae_pct": round(sum(t.mae_pct for t in settled) / len(settled), 4),
        "avg_mfe_pct": round(sum(t.mfe_pct for t in settled) / len(settled), 4),
    }