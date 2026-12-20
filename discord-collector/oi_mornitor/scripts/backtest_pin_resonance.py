#!/usr/bin/env python3
"""5m 放量插针 + 连续巨量/15m 共振 — 路径回测（止损=针尖，止盈=固定 R）。

口径对齐 strategy/st_5m_vol_wick 与 volume_price.vp_mtf_signals。
"""
from __future__ import annotations

import argparse
import json
import time
from dataclasses import asdict, dataclass
from typing import Any, Literal

import numpy as np
import pandas as pd
import requests

from oi_mornitor.strategy.st_5m_vol_wick.signals import (
    VOL_MA_PERIOD,
    evaluate_bar_at,
    klines_to_df,
)
from oi_mornitor.volume_price.vp_mtf_signals import (
    VOL_PIN_MEGA_MA_MULT,
    VP_FEATURE_WINDOW,
    _vol_feats,
    child_vol_pin_at,
)

FeeBps = 13  # 8+5 单边合计近似，进出各扣一半


def fetch_binance_spot(symbol: str, interval: str, start_ms: int, end_ms: int) -> pd.DataFrame:
    url = "https://api.binance.com/api/v3/klines"
    rows: list[list[Any]] = []
    cur = start_ms
    limit = 1000
    ms_map = {"5m": 300_000, "15m": 900_000, "1h": 3_600_000}
    step = ms_map[interval]
    while cur < end_ms:
        params = {"symbol": symbol, "interval": interval, "startTime": cur, "endTime": end_ms, "limit": limit}
        r = requests.get(url, params=params, timeout=60)
        r.raise_for_status()
        batch = r.json()
        if not batch:
            break
        rows.extend(batch)
        last = int(batch[-1][0])
        cur = last + step
        time.sleep(0.05)
        if len(batch) < limit:
            break
    return klines_to_df(rows)


def mega_vol(row: pd.Series) -> bool:
    vol = float(row["volume"])
    vol_ma = float(row.get("vol_ma") or 0)
    return vol_ma > 0 and vol >= VOL_PIN_MEGA_MA_MULT * vol_ma


def is_long_pin_event(df: pd.DataFrame, i: int) -> dict[str, Any] | None:
    ev = evaluate_bar_at(df, i, symbol="BTCUSDT", interval="5m")
    if not ev or not ev.get("triggered") or ev.get("side") != "long":
        return None
    row = df.iloc[i]
    return {
        "idx": i,
        "ts": int(row["open_time"]),
        "low": float(row["low"]),
        "high": float(row["high"]),
        "close": float(row["close"]),
        "pattern": ev.get("patternKind"),
        "mega": mega_vol(row),
        "vol_ratio": float(ev.get("volumeRatio") or 0),
    }


@dataclass
class SimTrade:
    rule: str
    side: Literal["long", "short"]
    entry_ts: int
    entry: float
    stop: float
    tp: float
    exit_ts: int
    exit: float
    r_mult: float
    win: bool
    reason: str


def simulate_long_path(
    df: pd.DataFrame,
    signal_idx: int,
    stop_low: float,
    *,
    rr: float = 2.0,
    max_bars: int = 48,
    fee_bps: float = FeeBps,
) -> SimTrade | None:
    if signal_idx + 1 >= len(df):
        return None
    entry_row = df.iloc[signal_idx + 1]
    entry = float(entry_row["open"])
    entry_ts = int(entry_row["open_time"])
    risk = entry - stop_low
    if risk <= 0:
        return None
    tp = entry + rr * risk
    exit_p = entry
    exit_ts = entry_ts
    reason = "timeout"
    for j in range(signal_idx + 1, min(len(df), signal_idx + 1 + max_bars)):
        row = df.iloc[j]
        lo, hi = float(row["low"]), float(row["high"])
        exit_ts = int(row["open_time"])
        if lo <= stop_low:
            exit_p = stop_low
            reason = "stop"
            break
        if hi >= tp:
            exit_p = tp
            reason = "tp"
            break
        exit_p = float(row["close"])
    fee = fee_bps / 10_000
    pnl = (exit_p - entry) / entry - fee
    r_mult = pnl / (risk / entry) if risk > 0 else 0.0
    return SimTrade(
        rule="",
        side="long",
        entry_ts=entry_ts,
        entry=entry,
        stop=stop_low,
        tp=tp,
        exit_ts=exit_ts,
        exit=exit_p,
        r_mult=r_mult,
        win=reason == "tp",
        reason=reason,
    )


def align_15m_idx(df15: pd.DataFrame, ts_5m: int) -> int | None:
    ot = df15["open_time"].values
    pos = int(np.searchsorted(ot, ts_5m, side="right") - 1)
    if pos < 0 or pos >= len(df15):
        return None
    bar_start = int(ot[pos])
    if ts_5m < bar_start or ts_5m >= bar_start + 900_000:
        return None
    return pos


def summarize(trades: list[SimTrade]) -> dict[str, Any]:
    if not trades:
        return {"n": 0}
    rs = [t.r_mult for t in trades]
    wins = sum(1 for t in trades if t.win)
    stops = sum(1 for t in trades if t.reason == "stop")
    return {
        "n": len(trades),
        "wins": wins,
        "win_rate": round(wins / len(trades), 4),
        "stop_rate": round(stops / len(trades), 4),
        "sum_r": round(sum(rs), 2),
        "avg_r": round(float(np.mean(rs)), 4),
        "median_r": round(float(np.median(rs)), 4),
    }


def rule_any_vol_pin(df: pd.DataFrame, *, mega_only: bool) -> list[tuple[int, str]]:
    out: list[tuple[int, str]] = []
    for i in range(VOL_MA_PERIOD, len(df) - 2):
        pin = is_long_pin_event(df, i)
        if not pin:
            continue
        if mega_only and not pin["mega"]:
            continue
        out.append((i, "mega_pin_5m" if mega_only else "vol_pin_5m"))
    return out


def rule_two_mega_then_pin(df: pd.DataFrame) -> list[tuple[int, str]]:
    """连续两根 5m 巨量（≥2.5×MA），下一根为做多插针入场。"""
    out: list[tuple[int, str]] = []
    for i in range(VOL_MA_PERIOD + 2, len(df) - 2):
        if not (mega_vol(df.iloc[i - 2]) and mega_vol(df.iloc[i - 1])):
            continue
        pin = is_long_pin_event(df, i)
        if pin:
            out.append((i, "two_mega_then_pin"))
    return out


def rule_two_5m_pin_15m_resonance(df5: pd.DataFrame, df15: pd.DataFrame) -> list[tuple[int, str]]:
    df15f = _vol_feats(df15)
    out: list[tuple[int, str]] = []
    pin_idxs: list[int] = []
    for i in range(VOL_MA_PERIOD, len(df5) - 2):
        if is_long_pin_event(df5, i):
            pin_idxs.append(i)

    for k, i in enumerate(pin_idxs):
        if k == 0:
            continue
        prev_i = pin_idxs[k - 1]
        if i - prev_i > 6:
            continue
        ts = int(df5.iloc[i]["open_time"])
        j15 = align_15m_idx(df15f, ts)
        if j15 is None or j15 < VP_FEATURE_WINDOW:
            continue
        if child_vol_pin_at(df15f.iloc[j15]) != "long":
            continue
        out.append((i, "two_5m_pin_15m_long"))
    return out


def run_backtest(days: int, rr: float) -> dict[str, Any]:
    end_ms = int(time.time() * 1000)
    start_ms = end_ms - days * 86400 * 1000 - 40 * 300_000
    sym = "BTCUSDT"
    print(f"fetch 5m {days}d…", flush=True)
    df5 = fetch_binance_spot(sym, "5m", start_ms, end_ms)
    df5 = _vol_feats(df5)
    print(f"5m bars={len(df5)}", flush=True)
    print("fetch 15m…", flush=True)
    df15 = fetch_binance_spot(sym, "15m", start_ms - 20 * 900_000, end_ms)
    df15 = _vol_feats(df15)

    rules = {
        "vol_pin_5m": rule_any_vol_pin(df5, mega_only=False),
        "mega_pin_5m": rule_any_vol_pin(df5, mega_only=True),
        "two_mega_then_pin": rule_two_mega_then_pin(df5),
        "two_5m_pin_15m_long": rule_two_5m_pin_15m_resonance(df5, df15),
    }

    report: dict[str, Any] = {
        "symbol": sym,
        "days": days,
        "rr": rr,
        "fee_bps": FeeBps,
        "bars_5m": len(df5),
        "from_ts": int(df5.iloc[VOL_MA_PERIOD]["open_time"]),
        "to_ts": int(df5.iloc[-2]["open_time"]),
        "rules": {},
    }

    for rule_name, signals in rules.items():
        trades: list[SimTrade] = []
        for idx, _ in signals:
            pin = is_long_pin_event(df5, idx)
            if not pin:
                continue
            t = simulate_long_path(df5, idx, pin["low"], rr=rr)
            if t:
                t.rule = rule_name
                trades.append(t)
        report["rules"][rule_name] = {
            "signals": len(signals),
            **summarize(trades),
            "sample": [asdict(t) for t in trades[-3:]],
        }
        print(rule_name, report["rules"][rule_name], flush=True)

    return report


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--days", type=int, default=90)
    p.add_argument("--rr", type=float, default=2.0)
    p.add_argument("--out", type=str, default="")
    args = p.parse_args()
    rep = run_backtest(args.days, args.rr)
    text = json.dumps(rep, ensure_ascii=False, indent=2)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text)
        print("wrote", args.out)
    else:
        print(text)


if __name__ == "__main__":
    main()