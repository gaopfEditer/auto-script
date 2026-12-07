#!/usr/bin/env python3
"""Historical readback for chart-confirm-gate on 5m 放量影线 (primary).

Research only: does not restart services, does not place orders, does not flip
OI_AGENT_DECISION_ENABLED / live push defaults.

Reports raw triggers vs 通过/警告/硬否决 and 1R settle among 通过.
Fees/slippage are NOT modeled. Does NOT claim expectancy or validated edge.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import aiohttp
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]  # discord-collector
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from oi_mornitor.backtest_kline_store import BacktestKlineStore
from oi_mornitor.chart_confirm_gate import (
    DECISION_HARD_VETO,
    DECISION_PASS,
    DECISION_WARN,
    evaluate_chart_confirm,
    settle_1r,
)
from oi_mornitor.derivatives_metrics import build_mtf_context
from oi_mornitor.pa.candles import df_to_candles
from oi_mornitor.strategy.st_5m_vol_wick.signals import (
    scan_closed_bars,
)
from oi_mornitor.volume_price.vp_mtf_signals import (
    detect_inverted_hammer,
    detect_shooting_star,
)
from oi_mornitor.volume_price.vp_mtf_signals import VOL_PIN_MA_MULT, _vol_feats


def _ms_to_iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


def _df_from_store(store: BacktestKlineStore, symbol: str, interval: str) -> pd.DataFrame:
    df = store._read_df(symbol, interval)
    if df is None or df.empty:
        return pd.DataFrame()
    return df.sort_values("open_time").reset_index(drop=True)


def _rows_for_mtf(df: pd.DataFrame, end_open_ms: int, limit: int = 200) -> list[list[Any]]:
    if df.empty:
        return []
    chunk = df[df["open_time"] <= int(end_open_ms)].tail(limit)
    out: list[list[Any]] = []
    for _, r in chunk.iterrows():
        out.append(
            [
                int(r["open_time"]),
                float(r["open"]),
                float(r["high"]),
                float(r["low"]),
                float(r["close"]),
                float(r["volume"]),
                int(r.get("close_time") or (int(r["open_time"]) + 1)),
                float(r.get("quote_volume") or 0),
            ]
        )
    return out


async def _fetch_oi_pages(
    session: aiohttp.ClientSession,
    *,
    symbol: str,
    interval: str,
    end_ms: int,
    start_ms: int,
    primary_base: str | None,
    proxy: str | None = None,
) -> dict[int, float]:
    """Paginate openInterestHist backward (direct fapi; uses local proxy when set)."""
    from oi_mornitor.config import FAPI_BASE_URL

    base = (primary_base or FAPI_BASE_URL).rstrip("/")
    oi: dict[int, float] = {}
    cursor = int(end_ms)
    for _ in range(40):
        params = {
            "symbol": symbol.upper(),
            "period": interval,
            "limit": 500,
            "endTime": cursor,
        }
        url = f"{base}/futures/data/openInterestHist"
        try:
            async with session.get(url, params=params, proxy=proxy) as resp:
                if resp.status != 200:
                    break
                data = await resp.json()
        except Exception:
            break
        if not isinstance(data, list) or not data:
            break
        oldest = None
        for row in data:
            if not isinstance(row, dict):
                continue
            try:
                ts = int(row.get("timestamp") or 0)
                val = float(row.get("sumOpenInterest") or 0)
            except (TypeError, ValueError):
                continue
            if ts <= 0 or val <= 0:
                continue
            t_sec = ts // 1000 if ts > 10_000_000_000 else ts
            oi[t_sec] = val
            oldest = t_sec if oldest is None else min(oldest, t_sec)
        if oldest is None:
            break
        oldest_ms = oldest * 1000
        if oldest_ms <= start_ms:
            break
        nxt = oldest_ms - 1
        if nxt >= cursor:
            break
        cursor = nxt
        await asyncio.sleep(0.2)
    return oi


def _summarize(rows: list[dict[str, Any]], *, label: str) -> dict[str, Any]:
    dec_c = Counter(r["decision"] for r in rows)
    passed = [r for r in rows if r["decision"] == DECISION_PASS]
    settles = [r.get("settle") or {} for r in passed]
    wins = sum(1 for s in settles if s.get("status") == "win")
    losses = sum(1 for s in settles if s.get("status") == "loss")
    opens = sum(1 for s in settles if s.get("status") == "open")
    excluded = sum(1 for s in settles if s.get("status") == "excluded")
    closed = wins + losses
    wr = (wins / closed) if closed else None
    r_vals = [float(s["rMultiple"]) for s in settles if s.get("rMultiple") is not None and s.get("status") in ("win", "loss")]
    avg_r = sum(r_vals) / len(r_vals) if r_vals else None

    # raw baseline: settle every trigger ignoring gate
    raw_settles = [r.get("rawSettle") or {} for r in rows]
    raw_wins = sum(1 for s in raw_settles if s.get("status") == "win")
    raw_losses = sum(1 for s in raw_settles if s.get("status") == "loss")
    raw_closed = raw_wins + raw_losses
    raw_wr = (raw_wins / raw_closed) if raw_closed else None

    hard_reasons = Counter()
    for r in rows:
        if r["decision"] == DECISION_HARD_VETO:
            for hr in r.get("hardReasons") or []:
                hard_reasons[str(hr).split(":")[0]] += 1

    return {
        "label": label,
        "rawTriggers": len(rows),
        "pass": dec_c[DECISION_PASS],
        "warn": dec_c[DECISION_WARN],
        "hardVeto": dec_c[DECISION_HARD_VETO],
        "passWins": wins,
        "passLosses": losses,
        "passOpen": opens,
        "passExcluded": excluded,
        "passClosed": closed,
        "passWinRate": None if wr is None else round(wr, 4),
        "passAvgR_onClosed": None if avg_r is None else round(avg_r, 4),
        "rawBaselineWinRate": None if raw_wr is None else round(raw_wr, 4),
        "rawBaselineWins": raw_wins,
        "rawBaselineLosses": raw_losses,
        "hardReasonTop": hard_reasons.most_common(8),
        "feesSlippageModeled": False,
        "validatedEdgeClaim": False,
    }


def _eval_events(
    *,
    symbol: str,
    interval: str,
    df5: pd.DataFrame,
    df4h: pd.DataFrame,
    df1d: pd.DataFrame,
    oi: dict[int, float],
    events: list[dict[str, Any]],
    source: str,
    horizon: int,
    bar_ms: int,
) -> list[dict[str, Any]]:
    # index by open_time
    by_t = {int(t): i for i, t in enumerate(df5["open_time"].astype("int64").tolist())}
    out: list[dict[str, Any]] = []
    for ev in events:
        ts = int(ev.get("barOpenTime") or ev.get("signalTs") or 0)
        if ts < 10_000_000_000:
            ts_ms = ts * 1000
        else:
            ts_ms = ts
        idx = by_t.get(ts_ms)
        if idx is None:
            continue
        mtf = build_mtf_context(
            {
                "4h": _rows_for_mtf(df4h, ts_ms),
                "1d": _rows_for_mtf(df1d, ts_ms) if not df1d.empty else [],
            }
        )
        # Same-source PA: candles up to and including signal bar only.
        pa_df = df5.iloc[max(0, idx - 119) : idx + 1]
        candles = df_to_candles(pa_df)
        dec = evaluate_chart_confirm(
            {**ev, "symbol": symbol, "interval": interval, "barOpenTime": ts_ms},
            df_signal=df5,
            bar_idx=idx,
            df_htf=df4h if not df4h.empty else None,
            mtf=mtf,
            oi_by_time_sec=oi,
            bar_duration_ms=bar_ms,
            candles_for_pa=candles,
            source=source,
        )
        entry = float(dec["invalidation"].get("entryRef") or ev.get("entryRef") or 0)
        stop = float(dec["invalidation"].get("stopRef") or 0)
        settle = settle_1r(
            side=str(ev.get("side")),
            entry=entry,
            stop_ref=stop,
            df=df5,
            start_idx=idx,
            horizon_bars=horizon,
        )
        raw_settle = settle_1r(
            side=str(ev.get("side")),
            entry=entry,
            stop_ref=stop,
            df=df5,
            start_idx=idx,
            horizon_bars=horizon,
        )
        out.append(
            {
                "symbol": symbol,
                "interval": interval,
                "barOpenTime": ts_ms,
                "side": ev.get("side"),
                "patternKind": ev.get("patternKind"),
                "decision": dec["decision"],
                "hardReasons": dec.get("hardReasons") or [],
                "reasons": dec.get("reasons") or [],
                "classicPin": dec.get("classicPin"),
                "loosePin": dec.get("loosePin"),
                "settle": settle,
                "rawSettle": raw_settle,
            }
        )
    return out


def _scan_15m_classic_morph(df15: pd.DataFrame, *, symbol: str) -> list[dict[str, Any]]:
    """Secondary: 15m classic 射击之星/倒锤子 + vol≥1.5×MA20 (not mixed into 5m headline)."""
    if df15 is None or len(df15) < 25:
        return []
    featured = _vol_feats(df15)
    events: list[dict[str, Any]] = []
    for i in range(20, len(featured)):
        row = featured.iloc[i]
        vol = float(row.get("volume") or 0)
        vol_ma = float(row.get("vol_ma") or 0)
        if vol_ma <= 0 or vol < VOL_PIN_MA_MULT * vol_ma:
            continue
        kind = None
        side = None
        if detect_shooting_star(row, at_lower=False):
            kind, side = "shooting_star", "short"
        elif detect_inverted_hammer(row):
            kind, side = "inverted_hammer", "long"
        else:
            continue
        # classic only for secondary morph report
        events.append(
            {
                "symbol": symbol,
                "interval": "15m",
                "side": side,
                "patternKind": kind,
                "pattern": "射击之星" if kind == "shooting_star" else "倒锤子",
                "entryRef": float(row["close"]),
                "wickExtreme": float(row["high"]) if side == "short" else float(row["low"]),
                "barOpenTime": int(row["open_time"]),
                "signalTs": int(row["open_time"]),
                "triggered": True,
            }
        )
    return events


async def _amain(args: argparse.Namespace) -> int:
    store = BacktestKlineStore()
    symbols = [s.strip().upper() for s in args.symbols.split(",") if s.strip()]
    horizon = int(args.horizon)
    days = int(args.days)

    all_primary: list[dict[str, Any]] = []
    all_secondary: list[dict[str, Any]] = []
    coverage: dict[str, Any] = {}

    from oi_mornitor.config import proxy_url

    proxy = proxy_url()
    timeout = aiohttp.ClientTimeout(total=60)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        for symbol in symbols:
            df5 = _df_from_store(store, symbol, "5m")
            df15 = _df_from_store(store, symbol, "15m")
            df4h = _df_from_store(store, symbol, "4h")
            df1d = _df_from_store(store, symbol, "1d")
            if df5.empty:
                coverage[symbol] = {"error": "no_5m_parquet"}
                continue
            end_ms = int(df5["open_time"].iloc[-1])
            start_ms = end_ms - days * 24 * 3600 * 1000
            df5w = df5[(df5["open_time"] >= start_ms) & (df5["open_time"] <= end_ms)].reset_index(drop=True)
            # Keep warmup before window for indicators / PA
            warm_start = start_ms - 400 * 300_000
            df5_full = df5[df5["open_time"] >= warm_start].reset_index(drop=True)

            oi = await _fetch_oi_pages(
                session,
                symbol=symbol,
                interval="5m",
                end_ms=end_ms,
                start_ms=start_ms,
                primary_base=args.fapi_base,
                proxy=proxy,
            )
            oi15 = await _fetch_oi_pages(
                session,
                symbol=symbol,
                interval="15m",
                end_ms=end_ms,
                start_ms=start_ms,
                primary_base=args.fapi_base,
                proxy=proxy,
            )

            # Scan triggers on full warmup frame, keep those in window
            scanned = scan_closed_bars(df5_full, symbol=symbol, interval="5m", triggered_only=True)
            events = [
                e
                for e in scanned
                if start_ms <= int(e["barOpenTime"] if e["barOpenTime"] > 10_000_000_000 else e["barOpenTime"] * 1000) <= end_ms
            ]
            # normalize bar times to ms in events (signals already ms from open_time)
            primary_rows = _eval_events(
                symbol=symbol,
                interval="5m",
                df5=df5_full,
                df4h=df4h,
                df1d=df1d,
                oi=oi,
                events=events,
                source="vol_wick",
                horizon=horizon,
                bar_ms=300_000,
            )
            all_primary.extend(primary_rows)

            # Secondary 15m morph (classic only)
            if not df15.empty:
                warm15 = df15[df15["open_time"] >= warm_start].reset_index(drop=True)
                sec_events = [
                    e
                    for e in _scan_15m_classic_morph(warm15, symbol=symbol)
                    if start_ms <= int(e["barOpenTime"]) <= end_ms
                ]
                # Map onto 15m df for settle; reuse helper with df15 as "df5" slot
                sec_rows = _eval_events(
                    symbol=symbol,
                    interval="15m",
                    df5=warm15,
                    df4h=df4h,
                    df1d=df1d,
                    oi=oi15,
                    events=sec_events,
                    source="morph",
                    horizon=max(16, horizon // 3),
                    bar_ms=900_000,
                )
                all_secondary.extend(sec_rows)

            oi_times = sorted(oi.keys()) if oi else []
            coverage[symbol] = {
                "klineEnd": _ms_to_iso(end_ms),
                "klineStartWindow": _ms_to_iso(start_ms),
                "barsInWindow": int(len(df5w)),
                "oiPoints": len(oi),
                "oiRange": (
                    [_ms_to_iso(oi_times[0] * 1000), _ms_to_iso(oi_times[-1] * 1000)]
                    if oi_times
                    else None
                ),
                "rawTriggersInWindow": len(events),
            }

    # Classic-only / loose-only splits for primary
    classic_rows = [r for r in all_primary if r.get("classicPin")]
    loose_rows = [r for r in all_primary if r.get("loosePin")]

    report = {
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC"),
        "version": "chart-confirm-gate-v1",
        "scope": {
            "primary": "5m 放量影线 (BTC/ETH default)",
            "secondary": "15m classic 射击之星/倒锤子 + vol≥1.5×MA20 (separate; not mixed into headline)",
            "horizonBars5m": horizon,
            "days": days,
            "feesSlippageModeled": False,
            "validatedEdgeClaim": False,
            "liveOrdersBlockedByThisGate": False,
            "note": (
                "Readback only. 射击之星 production-default-on elsewhere is not a validated edge. "
                "OI missing/misaligned → 硬否决 (fail-closed); Binance OI hist ≈30d limits sample."
            ),
        },
        "coverage": coverage,
        "primary_5m_vol_wick": _summarize(all_primary, label="5m_vol_wick_all"),
        "primary_classic_pin_subset": _summarize(classic_rows, label="5m_vol_wick_classic_pin"),
        "primary_loose_pin_subset": _summarize(loose_rows, label="5m_vol_wick_loose_pin"),
        "secondary_15m_morph_classic": _summarize(all_secondary, label="15m_morph_classic"),
    }

    out_dir = Path(__file__).resolve().parents[1] / "data"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"chart_confirm_hist_{int(time.time())}.json"
    out_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"\n# wrote {out_path}", file=sys.stderr)
    return 0


def main() -> None:
    p = argparse.ArgumentParser(description="Chart confirm gate historical readback")
    p.add_argument("--symbols", default="BTCUSDT,ETHUSDT")
    p.add_argument("--days", type=int, default=14)
    p.add_argument("--horizon", type=int, default=48, help="5m bars forward for 1R settle")
    p.add_argument("--fapi-base", default=None, help="optional Binance fapi base")
    args = p.parse_args()
    raise SystemExit(asyncio.run(_amain(args)))


if __name__ == "__main__":
    main()
