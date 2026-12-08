#!/usr/bin/env python3
"""第一批研究实验跑批。"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from strategy_research_lab import RESEARCH_DISCLAIMER, RESEARCH_STATUS_DEFAULT
from strategy_research_lab.backtest.audit import append_experiment_log, trial_counter
from strategy_research_lab.backtest.engine import ResearchBacktestEngine
from strategy_research_lab.backtest.splits import chronological_splits
from strategy_research_lab.backtest.stats import summarize_trades
from strategy_research_lab.data.loader import load_ohlcv_for_symbol
from strategy_research_lab.indicators.library import enrich_research_df
from strategy_research_lab.registry.loader import load_registry
from strategy_research_lab.strategies.combos import COMBO_HANDLERS, scan_c22
from strategy_research_lab.strategies.signals import SCAN_HANDLERS, scan_s11

_PKG = Path(__file__).resolve().parents[1]
_DEFAULT_IDS = [
    "S01", "S02", "S04", "S05", "S06", "S07", "S08", "S09", "S11",
    "P0-RSI", "P0-CCI", "P0-STOCH", "P0-MACD-HIST", "P0-EMA-DEV",
    "C13", "C14", "C15", "C16", "C17", "C18", "C19", "C20", "C21", "C22",
]


def _write_report(dest: Path, rows: list[dict]) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    ranked = sorted(
        rows,
        key=lambda r: (
            r.get("oos", {}).get("expectancy_pct") is not None,
            r.get("oos", {}).get("expectancy_pct") or -999,
        ),
        reverse=True,
    )
    payload = {
        "disclaimer": RESEARCH_DISCLAIMER,
        "status_default": RESEARCH_STATUS_DEFAULT,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "results": ranked,
    }
    (dest / "summary.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    lines = [
        "# 策略研究实验室 · 第一批回测摘要",
        "",
        f"> {RESEARCH_DISCLAIMER}",
        "",
        "| 排名 | 策略 | 标的 | 周期 | OOS期望% | OOS胜率 | PF | 回撤% | 笔数 | 数据源 |",
        "|------|------|------|------|----------|---------|-----|-------|------|--------|",
    ]
    for i, r in enumerate(ranked[:30], 1):
        oos = r.get("oos") or {}
        lines.append(
            f"| {i} | {r.get('strategy_id')} | {r.get('symbol')} | {r.get('interval')} "
            f"| {oos.get('expectancy_pct')} | {oos.get('win_rate')} | {oos.get('profit_factor')} "
            f"| {oos.get('max_drawdown_pct')} | {oos.get('trade_count')} | {r.get('data_source')} |"
        )
    lines.extend(["", "## 失败/缺口", ""])
    for r in ranked:
        if r.get("skipped_reason"):
            lines.append(f"- **{r['strategy_id']}** {r.get('symbol')} {r.get('interval')}: {r['skipped_reason']}")
    (dest / "summary.md").write_text("\n".join(lines), encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(description="策略研究实验室 · 第一批实验")
    ap.add_argument("--symbols", default="BTCUSDT,ETHUSDT")
    ap.add_argument("--intervals", default="15m,1h,4h")
    ap.add_argument("--days", type=int, default=365)
    ap.add_argument("--strategies", default=",".join(_DEFAULT_IDS))
    ap.add_argument("--out", type=Path, default=None)
    args = ap.parse_args()

    stamp = datetime.now().astimezone().strftime("%Y%m%d-%H%M%S")
    dest = args.out or (_PKG / "reports" / f"batch1-{stamp}")
    log_path = dest / "experiment_log.jsonl"

    registry = {s["strategy_id"]: s for s in load_registry()}
    engine = ResearchBacktestEngine()
    results: list[dict] = []
    trial = trial_counter(log_path)

    symbols = [s.strip().upper() for s in args.symbols.split(",") if s.strip()]
    intervals = [x.strip() for x in args.intervals.split(",") if x.strip()]
    strategy_ids = [x.strip() for x in args.strategies.split(",") if x.strip()]

    frames_cache: dict[tuple[str, str], tuple] = {}

    for symbol in symbols:
        for interval in intervals:
            df, meta = load_ohlcv_for_symbol(symbol, interval, days=args.days)
            if df.empty or len(df) < 120:
                for sid in strategy_ids:
                    results.append({
                        "strategy_id": sid,
                        "symbol": symbol,
                        "interval": interval,
                        "skipped_reason": meta.get("warning") or "insufficient_bars",
                        "data_source": meta.get("source"),
                    })
                continue
            enriched = enrich_research_df(df, interval=interval)
            frames_cache[(symbol, interval)] = (enriched, meta)
            split = chronological_splits(len(enriched))

            for sid in strategy_ids:
                reg = registry.get(sid, {})
                if reg.get("skip_without_data") and sid == "S09":
                    results.append({
                        "strategy_id": sid,
                        "symbol": symbol,
                        "interval": interval,
                        "skipped_reason": "missing oi/cvd — 不伪造",
                        "status": RESEARCH_STATUS_DEFAULT,
                    })
                    continue

                if sid in ("S11", "C22"):
                    if interval != "15m":
                        continue
                    df_1h, _ = frames_cache.get((symbol, "1h")) or (None, None)
                    df_4h, _ = frames_cache.get((symbol, "4h")) or (None, None)
                    if df_1h is None:
                        df_1h, m1 = load_ohlcv_for_symbol(symbol, "1h", days=args.days)
                        df_1h = enrich_research_df(df_1h, interval="1h") if not df_1h.empty else None
                        frames_cache[(symbol, "1h")] = (df_1h, m1)
                    if df_4h is None:
                        df_4h, m4 = load_ohlcv_for_symbol(symbol, "4h", days=args.days)
                        df_4h = enrich_research_df(df_4h, interval="4h") if not df_4h.empty else None
                        frames_cache[(symbol, "4h")] = (df_4h, m4)
                    if sid == "C22":
                        signals = scan_c22(enriched, df_1h, df_4h, sid)
                    else:
                        signals = scan_s11(enriched, df_1h, df_4h, sid)
                elif sid in COMBO_HANDLERS:
                    signals = COMBO_HANDLERS[sid](enriched, sid)
                else:
                    handler = SCAN_HANDLERS.get(sid)
                    if handler is None:
                        continue
                    signals = handler(enriched, sid)

                trades = engine.run(enriched, signals, symbol=symbol, interval=interval, split=split)
                rec = {
                    "strategy_id": sid,
                    "symbol": symbol,
                    "interval": interval,
                    "status": RESEARCH_STATUS_DEFAULT,
                    "data_source": meta.get("source"),
                    "bars": len(enriched),
                    "signal_count": len(signals),
                    "train": summarize_trades(trades, segment="train"),
                    "validation": summarize_trades(trades, segment="validation"),
                    "oos": summarize_trades(trades, segment="oos"),
                    "all": summarize_trades(trades),
                    "registry_hypothesis": reg.get("entry"),
                }
                results.append(rec)
                trial += 1
                append_experiment_log(log_path, {
                    "trial_index": trial,
                    "experiment": "batch1",
                    "strategy_id": sid,
                    "symbol": symbol,
                    "interval": interval,
                    "params": {"days": args.days},
                    "metrics": {"oos": rec["oos"], "all": rec["all"]},
                })

    _write_report(dest, results)
    print(f"Wrote {dest / 'summary.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())