#!/usr/bin/env python3
"""S01 增量实验 A–E。"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from strategy_research_lab.backtest.engine import ResearchBacktestEngine
from strategy_research_lab.backtest.splits import chronological_splits
from strategy_research_lab.backtest.stats import summarize_trades
from strategy_research_lab.data.loader import load_ohlcv_for_symbol
from strategy_research_lab.experiments.s01_ablation import scan_s01_variant
from strategy_research_lab.indicators.library import enrich_research_df

_PKG = Path(__file__).resolve().parents[1]
VARIANTS = ("A", "B", "C", "D", "E")
DESCRIPTIONS = {
    "A": "RSI≤cap（仅市场状态过滤）",
    "B": "A + 布林下轨",
    "C": "B + MACD 柱缩短",
    "D": "C + 成交量分位≥P80",
    "E": "D + 止跌结构（阳/斜率）",
}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", default="BTCUSDT")
    ap.add_argument("--interval", default="1h")
    ap.add_argument("--days", type=int, default=365)
    ap.add_argument("--out", type=Path, default=None)
    args = ap.parse_args()

    df, meta = load_ohlcv_for_symbol(args.symbol, args.interval, days=args.days)
    if df.empty:
        print("no data", meta)
        return 1
    enriched = enrich_research_df(df, interval=args.interval)
    split = chronological_splits(len(enriched))
    engine = ResearchBacktestEngine()

    rows = []
    for rsi_cap in (30.0, 20.0):
        for v in VARIANTS:
            signals = scan_s01_variant(enriched, v, rsi_cap=rsi_cap)
            trades = engine.run(enriched, signals, symbol=args.symbol, interval=args.interval, split=split)
            label = v if rsi_cap >= 29 else f"{v}-rsi20"
            rows.append({
                "variant": label,
                "rsi_cap": rsi_cap,
                "signal_count": len(signals),
                "description": DESCRIPTIONS[v],
                "nested": True,
                "train": summarize_trades(trades, segment="train"),
                "validation": summarize_trades(trades, segment="validation"),
                "oos": summarize_trades(trades, segment="oos"),
                "all": summarize_trades(trades),
            })

    stamp = datetime.now().astimezone().strftime("%Y%m%d-%H%M%S")
    dest = args.out or (_PKG / "reports" / f"s01-ablation-{stamp}")
    dest.mkdir(parents=True, exist_ok=True)
    (dest / "ablation.json").write_text(json.dumps({
        "symbol": args.symbol,
        "interval": args.interval,
        "data_source": meta.get("source"),
        "variants": rows,
        "note": "不允许仅因过滤后胜率提高就认定改善；请同时看 OOS 期望与交易次数。",
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Wrote {dest / 'ablation.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())