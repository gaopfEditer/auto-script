"""Bridge: stash scan klines on alerts + message badges."""

from __future__ import annotations

from typing import Any

import pandas as pd

from oi_mornitor.agent_decision import attach_agent_decision, strip_pa_klines_from_alert
from oi_mornitor.pa.candles import df_to_candles
from oi_mornitor.pa.params import PA_LOOKBACK


def stash_pa_klines_on_alert(alert: dict[str, Any], df: pd.DataFrame | None) -> None:
    if df is None or df.empty:
        return
    alert["pa_klines"] = df_to_candles(df, max_bars=PA_LOOKBACK)


def attach_agent_decision_on_alert(
    alert: dict[str, Any],
    *,
    klines: list | None = None,
    futures: dict[str, Any] | None = None,
) -> dict[str, Any] | None:
    return attach_agent_decision(alert, klines=klines, futures=futures)


def format_agent_decision_badge(decision: dict[str, Any] | None) -> str:
    if not decision:
        return ""
    pg = decision.get("primaryGroup")
    if not pg:
        return "决策·—"
    veto = decision.get("shadowVeto") or {}
    status = str(veto.get("status") or "").lower()
    if status == "veto" or (veto.get("active") and status != "warning"):
        v = "·影否决"
    elif status == "warning":
        v = "·影警告"
    else:
        v = ""
    return f"决策·{pg}{v}"


def append_agent_decision_to_message(body: str, decision: dict[str, Any] | None) -> str:
    badge = format_agent_decision_badge(decision)
    if not badge:
        return body
    return f"{body.rstrip()}\n🏷 {badge}"


def attach_chart_confirm_research(
    alert: dict[str, Any],
    *,
    df_signal=None,
    bar_idx: int | None = None,
    df_htf=None,
    mtf: dict[str, Any] | None = None,
    oi_by_time_sec: dict[int, float] | None = None,
    force: bool = False,
) -> dict[str, Any] | None:
    """Optional research annotation (OI_CHART_CONFIRM_ATTACH). Never blocks live orders."""
    from oi_mornitor.chart_confirm_gate import (
        attach_chart_confirm_on_event,
        chart_confirm_attach_enabled,
        evaluate_chart_confirm,
    )

    if not force and not chart_confirm_attach_enabled():
        return None
    if df_signal is None or bar_idx is None:
        return None
    event = {
        "symbol": alert.get("symbol"),
        "interval": alert.get("interval") or "5m",
        "side": alert.get("side"),
        "patternKind": alert.get("kind") or alert.get("patternKind"),
        "pattern": alert.get("type_label") or alert.get("typeLabel"),
        "entryRef": alert.get("price") or alert.get("entry"),
        "wickExtreme": alert.get("wickExtreme"),
        "barOpenTime": alert.get("kline_open_time") or alert.get("signalTs"),
        "oi_anomaly": alert.get("oi_anomaly"),
    }
    bar_ms = 300_000 if str(event["interval"]).endswith("5m") else 900_000
    dec = evaluate_chart_confirm(
        event,
        df_signal=df_signal,
        bar_idx=int(bar_idx),
        df_htf=df_htf,
        mtf=mtf,
        oi_by_time_sec=oi_by_time_sec,
        bar_duration_ms=bar_ms,
        candles_for_pa=alert.get("pa_klines"),
        source="vol_wick" if "vol_wick" in str(alert.get("strategy") or "") else "morph",
    )
    attach_chart_confirm_on_event(alert, dec, force=force)
    return dec
