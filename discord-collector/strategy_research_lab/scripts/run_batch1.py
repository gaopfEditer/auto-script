#!/usr/bin/env python3
"""第一批研究实验跑批。"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from strategy_research_lab import RESEARCH_DISCLAIMER, RESEARCH_STATUS_DEFAULT
from strategy_research_lab.backtest.audit import append_experiment_log, trial_counter
from strategy_research_lab.backtest.convergence import (
    asset_focus_matches,
    build_convergence_shortlist,
    build_universe_oos_leaderboard,
)
from strategy_research_lab.registry.universes import classify_universe, universe_label
from strategy_research_lab.backtest.engine import ResearchBacktestEngine
from strategy_research_lab.backtest.splits import chronological_splits
from strategy_research_lab.backtest.stats import summarize_trades
from strategy_research_lab.data.loader import load_ohlcv_for_symbol
from strategy_research_lab.indicators.library import enrich_research_df
from strategy_research_lab.registry.asset_class import get_asset_profile, strategy_applies_to
from strategy_research_lab.registry.loader import default_wide_search_ids, load_registry
from strategy_research_lab.strategies.combos import COMBO_HANDLERS, scan_c22
from strategy_research_lab.strategies.signals import SCAN_HANDLERS, scan_s11

_PKG = Path(__file__).resolve().parents[1]


def _invoke_scan(handler, df, strategy_id: str, symbol: str):
    try:
        return handler(df, strategy_id, symbol=symbol)
    except TypeError:
        return handler(df, strategy_id)


_DEFAULT_IDS = default_wide_search_ids()


def _rank_rows(rows: list[dict]) -> list[dict]:
    return sorted(
        rows,
        key=lambda r: (
            r.get("oos", {}).get("expectancy_pct") is not None,
            r.get("oos", {}).get("expectancy_pct") or -999,
        ),
        reverse=True,
    )


def _write_report(
    dest: Path,
    rows: list[dict],
    *,
    registry: dict[str, dict],
    total_trials: int,
) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    by_symbol: dict[str, list[dict]] = {}
    for r in rows:
        sym = str(r.get("symbol") or "_meta")
        by_symbol.setdefault(sym, []).append(r)

    by_symbol_ranked = {sym: _rank_rows(sub) for sym, sub in by_symbol.items() if sym != "_meta"}
    by_universe: dict[str, dict[str, list[dict]]] = {}
    for sym, sub in by_symbol_ranked.items():
        uni = classify_universe(sym)
        by_universe.setdefault(uni, {})[sym] = sub
    convergence = build_convergence_shortlist(rows, registry)
    universe_leaderboard = build_universe_oos_leaderboard(rows)
    payload = {
        "disclaimer": RESEARCH_DISCLAIMER,
        "status_default": RESEARCH_STATUS_DEFAULT,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "workflow": "wide_search_then_converge",
        "total_experiment_trials": total_trials,
        "reporting_policy": "按 universe（crypto_majors/crypto_alts/us_equity_perps）与标的分表；永久禁止混排",
        "universes": {
            uid: {"label": universe_label(uid), "symbols_in_run": list(by_universe.get(uid, {}).keys())}
            for uid in ("crypto_majors", "crypto_alts", "us_equity_perps")
        },
        "by_universe": by_universe,
        "by_symbol": by_symbol_ranked,
        "universe_oos_leaderboard": universe_leaderboard,
        "convergence_candidates_by_symbol": convergence,
        "skipped": [r for r in rows if r.get("skipped_reason")],
    }
    (dest / "summary.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    (dest / "convergence_candidates.json").write_text(
        json.dumps(convergence, ensure_ascii=False, indent=2, default=str), encoding="utf-8"
    )

    lines = [
        "# 策略研究实验室 · 第一批回测摘要",
        "",
        f"> {RESEARCH_DISCLAIMER}",
        "",
        "**工作流**：宽搜 — 默认并行跑完全部注册假设（见 `--strategies`）；收敛短名单见各标的 §收敛候选。",
        f"**本 run 实验次数**：{total_trials}（见 `experiment_log.jsonl`，防过拟合审计）",
        "",
        "**报告口径**：按宇宙分块 → 宇宙内按标的排名；**无**跨 crypto/us 总榜。",
        "",
    ]
    for uid in ("crypto_majors", "crypto_alts", "us_equity_perps"):
        block = by_universe.get(uid) or {}
        if not block:
            continue
        lines.append(f"# 宇宙 `{uid}`（{universe_label(uid)}）")
        lines.append("")
        for sym in sorted(block.keys()):
            prof = get_asset_profile(sym)
            lines.append(f"## 标的 {sym}（tier `{prof.tier}` · universe `{uid}`）")
            lines.append("")
            lines.append("| 排名 | 策略 | 周期 | 风格 | OOS期望% | OOS胜率 | PF | 回撤% | 笔数 |")
            lines.append("|------|------|------|------|----------|---------|-----|-------|------|")
            for i, r in enumerate(block[sym][:40], 1):
                oos = r.get("oos") or {}
                lines.append(
                    f"| {i} | {r.get('strategy_id')} | {r.get('interval')} | {r.get('style', '—')} "
                    f"| {oos.get('expectancy_pct')} | {oos.get('win_rate')} | {oos.get('profit_factor')} "
                    f"| {oos.get('max_drawdown_pct')} | {oos.get('trade_count')} |"
                )
            short = convergence.get(sym) or []
            lines.append("### 收敛候选")
            lines.append("")
            if not short:
                lines.append("_（无 OOS 闸门通过项）_")
            else:
                lines.append("| 策略 | 周期 | 侧重 | 风格族 | OOS期望% | 笔数 | 注解 |")
                lines.append("|------|------|------|--------|----------|------|------|")
                for r in short[:12]:
                    oos = r.get("oos") or {}
                    focus = "✓" if r.get("asset_focus_match") else "—"
                    style_ok = "✓" if r.get("universe_style_match") else "—"
                    lines.append(
                        f"| {r.get('strategy_id')} | {r.get('interval')} | {focus} | {style_ok} "
                        f"| {oos.get('expectancy_pct')} | {oos.get('trade_count')} | {r.get('robustness_label')} |"
                    )
            lines.append("")
        lines.append("---")
        lines.append("")

    lines.extend(["## 失败/缺口", ""])
    for r in rows:
        if r.get("skipped_reason"):
            lines.append(
                f"- **{r.get('strategy_id')}** {r.get('symbol')} {r.get('interval')}: {r['skipped_reason']}"
            )
    (dest / "summary.md").write_text("\n".join(lines), encoding="utf-8")


def main() -> int:
    ap = argparse.ArgumentParser(
        description="策略研究实验室 · 宽搜批跑（策略×资产×周期并行，之后报告内收敛短名单）",
    )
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
            enriched = enrich_research_df(df, interval=interval, symbol=symbol)
            profile = get_asset_profile(symbol)
            frames_cache[(symbol, interval)] = (enriched, meta)
            split = chronological_splits(len(enriched))

            for sid in strategy_ids:
                reg = registry.get(sid, {})
                ok, skip = strategy_applies_to(reg, symbol)
                if not ok:
                    results.append({
                        "strategy_id": sid,
                        "symbol": symbol,
                        "interval": interval,
                        "asset_tier": profile.tier,
                        "skipped_reason": skip,
                    })
                    continue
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
                        df_1h = enrich_research_df(df_1h, interval="1h", symbol=symbol) if not df_1h.empty else None
                        frames_cache[(symbol, "1h")] = (df_1h, m1)
                    if df_4h is None:
                        df_4h, m4 = load_ohlcv_for_symbol(symbol, "4h", days=args.days)
                        df_4h = enrich_research_df(df_4h, interval="4h", symbol=symbol) if not df_4h.empty else None
                        frames_cache[(symbol, "4h")] = (df_4h, m4)
                    if sid == "C22":
                        signals = scan_c22(enriched, df_1h, df_4h, sid)
                    else:
                        signals = scan_s11(enriched, df_1h, df_4h, sid)
                elif sid in COMBO_HANDLERS:
                    signals = _invoke_scan(COMBO_HANDLERS[sid], enriched, sid, symbol)
                else:
                    handler = SCAN_HANDLERS.get(sid)
                    if handler is None:
                        continue
                    signals = _invoke_scan(handler, enriched, sid, symbol)

                trades = engine.run(enriched, signals, symbol=symbol, interval=interval, split=split)
                rec = {
                    "strategy_id": sid,
                    "symbol": symbol,
                    "interval": interval,
                    "universe": classify_universe(symbol),
                    "asset_tier": profile.tier,
                    "asset_focus_match": asset_focus_matches(symbol, reg),
                    "asset_focus": reg.get("asset_focus"),
                    "target_universes": reg.get("target_universes"),
                    "style": reg.get("style"),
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
                    "experiment": "batch1_wide_search",
                    "strategy_id": sid,
                    "symbol": symbol,
                    "interval": interval,
                    "asset_focus_match": rec["asset_focus_match"],
                    "params": {"days": args.days},
                    "metrics": {
                        "train": rec["train"],
                        "validation": rec["validation"],
                        "oos": rec["oos"],
                    },
                })

    _write_report(dest, results, registry=registry, total_trials=trial)
    print(f"Wrote {dest / 'summary.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())