"""Chart confirm gate: 通过 / 警告 / 硬否决 for 5m 放量影线 (primary) and morph secondaries.

Deterministic trigger stays outside this module (st_5m_vol_wick / candle morph).
This layer only labels confirm status and immutable invalidation levels.

Research / annotation only by default:
  OI_CHART_CONFIRM_ATTACH=0  → do not write onto live alerts
  Never flips live order / Telegram / bubble auto-trade.
  Does not change OI_AGENT_DECISION_ENABLED defaults.

射击之星 may be production-default-on elsewhere; this module does not treat it
as a validated edge — labels remain hypothesis / research readback.
"""
from __future__ import annotations

from typing import Any, Literal

import pandas as pd

from oi_mornitor.env_parse import env_bool
from oi_mornitor.pattern_pause import (
    align_htf_index,
    passes_direction_or_htf_reversal,
)

DecisionLabel = Literal["通过", "警告", "硬否决"]

DECISION_PASS: DecisionLabel = "通过"
DECISION_WARN: DecisionLabel = "警告"
DECISION_HARD_VETO: DecisionLabel = "硬否决"

CHART_CONFIRM_VERSION = "chart-confirm-gate-v1"
CLASSIC_PIN_KINDS = frozenset({"shooting_star", "inverted_hammer"})
LOOSE_PIN_KINDS = frozenset({"upper_wick", "lower_wick"})

# Half-bar tolerance for OI timestamp alignment (5m → 150s).
_OI_ALIGN_FRAC = 0.5


def chart_confirm_attach_enabled() -> bool:
    """When true, research path may annotate alerts; still never blocks orders."""
    return env_bool("OI_CHART_CONFIRM_ATTACH", False)


def is_classic_pin(pattern_kind: str | None) -> bool:
    return str(pattern_kind or "").strip() in CLASSIC_PIN_KINDS


def is_loose_pin(pattern_kind: str | None) -> bool:
    return str(pattern_kind or "").strip() in LOOSE_PIN_KINDS


def invalidation_levels(
    *,
    side: str,
    entry: float,
    wick_extreme: float | None,
    prior_high: float | None = None,
    prior_low: float | None = None,
    source: str = "vol_wick",
) -> dict[str, Any]:
    """Immutable invalidation contract (not LLM-editable).

    - vol_wick / pin: close beyond signal wick extreme
    - morph card secondary: defense = prior-20 extreme (BB mid is reference only)
    """
    s = str(side or "").lower()
    is_short = s in ("short", "bear", "空", "sell")
    wick = float(wick_extreme) if wick_extreme is not None and wick_extreme > 0 else None
    if source == "morph":
        # Morph defense = prior 20-bar extreme; wick extreme still used if present.
        if is_short:
            stop = float(prior_high) if prior_high and prior_high > 0 else wick
        else:
            stop = float(prior_low) if prior_low and prior_low > 0 else wick
    else:
        stop = wick
    return {
        "side": "short" if is_short else "long",
        "entryRef": float(entry) if entry and entry > 0 else None,
        "wickExtreme": wick,
        "stopRef": float(stop) if stop and stop > 0 else None,
        "priorHigh": float(prior_high) if prior_high and prior_high > 0 else None,
        "priorLow": float(prior_low) if prior_low and prior_low > 0 else None,
        "bbMidIsReferenceOnly": True,
        "rule": (
            "close_breaks_wick_high_or_adverse_bos"
            if is_short
            else "close_breaks_wick_low_or_adverse_bos"
        ),
        "immutable": True,
    }


def oi_aligned_for_bar(
    oi_by_time_sec: dict[int, float] | None,
    *,
    bar_open_ms: int,
    bar_duration_ms: int,
) -> tuple[bool, str, float | None]:
    """Fail-closed when OI map missing or no point within half-bar of open."""
    if not oi_by_time_sec:
        return False, "oi_missing", None
    open_sec = int(bar_open_ms // 1000) if bar_open_ms > 10_000_000_000 else int(bar_open_ms)
    half = max(1, int((bar_duration_ms / 1000) * _OI_ALIGN_FRAC))
    # exact then nearest within half bar
    if open_sec in oi_by_time_sec and float(oi_by_time_sec[open_sec]) > 0:
        return True, "oi_exact", float(oi_by_time_sec[open_sec])
    best_t = None
    best_d = None
    for t, v in oi_by_time_sec.items():
        try:
            d = abs(int(t) - open_sec)
            fv = float(v)
        except (TypeError, ValueError):
            continue
        if fv <= 0:
            continue
        if d <= half and (best_d is None or d < best_d):
            best_d = d
            best_t = t
    if best_t is None:
        return False, "oi_misaligned", None
    return True, "oi_near", float(oi_by_time_sec[best_t])


def mtf_allows_side(mtf: dict[str, Any] | None, side: str) -> tuple[bool, str]:
    """Use existing derivatives.mtf allow_long / allow_short tags."""
    if not isinstance(mtf, dict) or not mtf:
        # No mtf payload → cannot confirm HTF agreement → hard veto (fail-closed).
        return False, "mtf_missing"
    s = str(side or "").lower()
    is_short = s in ("short", "bear", "空", "sell")
    key = "allow_short" if is_short else "allow_long"
    if key not in mtf:
        return False, "mtf_allow_key_missing"
    allowed = bool(mtf.get(key))
    if not allowed:
        reason = str(mtf.get("block_reason") or "mtf_not_allow")
        return False, reason
    return True, "mtf_allow"


def context_gate_ok(
    *,
    side: str,
    df_signal: pd.DataFrame,
    bar_idx: int,
    df_htf: pd.DataFrame | None,
    signal_open_ms: int,
) -> tuple[bool, str]:
    """Reuse pattern_pause: adverse close BOS without 4h same-side reverse → fail."""
    htf_idx = align_htf_index(df_htf, int(signal_open_ms))
    return passes_direction_or_htf_reversal(
        side=side,
        df_signal=df_signal,
        bar_idx=bar_idx,
        df_htf=df_htf,
        htf_idx=htf_idx,
    )


def _abc_conflict_and_agreement(
    event: dict[str, Any],
    *,
    candles_for_pa: list[dict[str, Any]] | None,
) -> tuple[bool, bool, bool, dict[str, Any]]:
    """A/B/C are tag sources only. Conflict → hard veto. Agreement alone ≠ allow.

    Returns (conflict, direction_agreement, b_active, tag_blob).
    """
    from oi_mornitor.agent_decision import (
        classify_group_a,
        classify_group_b,
        classify_group_c,
    )
    from oi_mornitor.pa.analysis import compute_pa_snapshot

    alert = {
        "side": event.get("side"),
        "dir": "空" if str(event.get("side")) == "short" else "多",
        "type_label": event.get("pattern") or event.get("type_label") or "",
        "kind": event.get("patternKind") or event.get("kind") or "",
        "interval": event.get("interval") or "5m",
        "oi_anomaly": event.get("oi_anomaly"),
    }
    group_a = classify_group_a(alert)
    # Force A direction from the deterministic event side (same-source).
    side = str(event.get("side") or "").lower()
    if side in ("long", "short"):
        group_a = {**group_a, "direction": side}

    pa: dict[str, Any]
    if candles_for_pa:
        try:
            pa = compute_pa_snapshot(candles_for_pa)
        except Exception as exc:  # noqa: BLE001
            pa = {"empty": True, "error": str(exc)}
    else:
        # Do not invent PA from a divergent snapshot; empty → no agreement.
        pa = {"empty": True, "reason": "pa_candles_unavailable"}

    group_b = classify_group_b(pa, side)
    group_c = classify_group_c(group_a, group_b)
    conflict = bool(group_c.get("directionConflict"))
    agreement = bool(group_c.get("directionAgreement"))
    b_active = bool(group_b.get("active"))
    tags = {
        "groupA": {"direction": group_a.get("direction"), "tags": group_a.get("tags")},
        "groupB": {
            "direction": group_b.get("direction"),
            "active": b_active,
            "tags": (group_b.get("tags") or [])[:12],
        },
        "groupC": {
            "classification": group_c.get("classification"),
            "directionAgreement": agreement,
            "directionConflict": conflict,
        },
        "readOnlyTags": True,
    }
    return conflict, agreement, b_active, tags


def evaluate_chart_confirm(
    event: dict[str, Any],
    *,
    df_signal: pd.DataFrame,
    bar_idx: int,
    df_htf: pd.DataFrame | None = None,
    mtf: dict[str, Any] | None = None,
    oi_by_time_sec: dict[int, float] | None = None,
    bar_duration_ms: int = 300_000,
    candles_for_pa: list[dict[str, Any]] | None = None,
    source: str = "vol_wick",
    prior_high: float | None = None,
    prior_low: float | None = None,
    # Net-buy intentionally unused unless a future predeclared causal pattern is wired.
    use_net_buy: bool = False,
) -> dict[str, Any]:
    """Label one closed-bar trigger. Agent cannot change the trigger geometry."""
    side = str(event.get("side") or "").lower()
    pattern_kind = str(event.get("patternKind") or event.get("kind") or "")
    classic = is_classic_pin(pattern_kind)
    loose = is_loose_pin(pattern_kind) and not classic

    entry = float(event.get("entryRef") or event.get("close") or event.get("price") or 0)
    wick = event.get("wickExtreme")
    if wick is None and bar_idx >= 0 and bar_idx < len(df_signal):
        row = df_signal.iloc[bar_idx]
        wick = float(row["high"]) if side == "short" else float(row["low"])

    bar_open_ms = int(event.get("barOpenTime") or event.get("signalTs") or 0)
    if bar_open_ms < 10_000_000_000:
        bar_open_ms *= 1000

    reasons: list[str] = []
    hard: list[str] = []

    if side not in ("long", "short"):
        hard.append("side_invalid")

    oi_ok, oi_reason, oi_val = oi_aligned_for_bar(
        oi_by_time_sec,
        bar_open_ms=bar_open_ms,
        bar_duration_ms=bar_duration_ms,
    )
    if not oi_ok:
        hard.append(oi_reason)
    else:
        reasons.append(oi_reason)

    mtf_ok, mtf_reason = mtf_allows_side(mtf, side)
    if not mtf_ok:
        hard.append(f"mtf:{mtf_reason}")
    else:
        reasons.append("mtf_allow")

    ctx_ok, ctx_reason = context_gate_ok(
        side=side,
        df_signal=df_signal,
        bar_idx=bar_idx,
        df_htf=df_htf,
        signal_open_ms=bar_open_ms,
    )
    if not ctx_ok:
        hard.append(f"context:{ctx_reason}")
    else:
        reasons.append(f"context:{ctx_reason}")

    conflict, agreement, b_active, abc_tags = _abc_conflict_and_agreement(
        event, candles_for_pa=candles_for_pa
    )
    if conflict:
        hard.append("abc_direction_conflict")
    elif agreement and b_active:
        reasons.append("abc_direction_agreement")
    else:
        reasons.append("abc_no_agreement")

    if use_net_buy:
        # Contract: only with a predeclared causal pattern; none wired → skip path.
        reasons.append("net_buy_skipped_no_predeclared_pattern")

    inv = invalidation_levels(
        side=side,
        entry=entry,
        wick_extreme=float(wick) if wick is not None else None,
        prior_high=prior_high,
        prior_low=prior_low,
        source=source,
    )

    if hard:
        decision: DecisionLabel = DECISION_HARD_VETO
    elif loose:
        decision = DECISION_WARN
        reasons.append("loose_pin_default_warn")
    elif not classic and not loose:
        # Unknown pattern geometry → cannot confirm
        decision = DECISION_HARD_VETO
        hard.append("pattern_kind_unknown")
    elif not (agreement and b_active):
        # HTF/PA structure did not affirmatively agree → warn, not pass
        decision = DECISION_WARN
        reasons.append("htf_or_pa_not_affirmative")
    else:
        decision = DECISION_PASS
        reasons.append("classic_pin_all_gates")

    out = {
        "version": CHART_CONFIRM_VERSION,
        "decision": decision,
        "readOnly": True,
        "blocksLiveOrders": False,
        "symbol": event.get("symbol"),
        "interval": event.get("interval") or "5m",
        "barOpenTime": bar_open_ms,
        "side": side,
        "patternKind": pattern_kind,
        "classicPin": classic,
        "loosePin": loose,
        "source": source,
        "reasons": reasons,
        "hardReasons": hard,
        "oiValue": oi_val,
        "abcTags": abc_tags,
        "invalidation": inv,
        "sameSourceBar": True,
        "validatedEdgeClaim": False,
        "note": (
            "Hypothesis / research label only; 射击之星 production-default-on "
            "elsewhere must not be read as a validated edge."
        ),
    }
    return out


def check_bar_invalidated(
    *,
    side: str,
    stop_ref: float | None,
    bar_close: float,
    df_signal: pd.DataFrame | None = None,
    bar_idx: int | None = None,
) -> tuple[bool, str]:
    """True when the immutable invalidation fires on a later closed bar."""
    s = str(side or "").lower()
    is_short = s in ("short", "bear", "空", "sell")
    if stop_ref is not None and stop_ref > 0:
        if is_short and bar_close > float(stop_ref):
            return True, "close_breaks_wick_high"
        if (not is_short) and bar_close < float(stop_ref):
            return True, "close_breaks_wick_low"
    if df_signal is not None and bar_idx is not None and bar_idx >= 0:
        from oi_mornitor.market_regime import bos_by_close

        adverse_side = "long" if is_short else "short"
        if bos_by_close(df_signal, bar_idx=bar_idx, side=adverse_side):
            return True, "adverse_bos"
    return False, ""


def settle_1r(
    *,
    side: str,
    entry: float,
    stop_ref: float,
    df: pd.DataFrame,
    start_idx: int,
    horizon_bars: int = 48,
) -> dict[str, Any]:
    """Forward settle: win if 1R favorable extreme before invalidation; else loss/open.

    Fees/slippage are NOT modeled.
    """
    if entry <= 0 or stop_ref <= 0 or start_idx < 0 or start_idx >= len(df) - 1:
        return {
            "status": "excluded",
            "reason": "bad_entry_or_stop",
            "rMultiple": None,
            "feesSlippageModeled": False,
        }
    risk = abs(entry - stop_ref)
    if risk <= 0:
        return {
            "status": "excluded",
            "reason": "zero_risk",
            "rMultiple": None,
            "feesSlippageModeled": False,
        }
    is_short = str(side).lower() in ("short", "bear", "空", "sell")
    target = entry - risk if is_short else entry + risk
    end = min(len(df) - 1, start_idx + max(1, horizon_bars))
    for j in range(start_idx + 1, end + 1):
        row = df.iloc[j]
        cl = float(row["close"])
        hi = float(row["high"])
        lo = float(row["low"])
        inv, inv_why = check_bar_invalidated(
            side=side,
            stop_ref=stop_ref,
            bar_close=cl,
            df_signal=df,
            bar_idx=j,
        )
        hit_tp = (lo <= target) if is_short else (hi >= target)
        # Same bar: close-based invalidation wins over TP wick.
        if inv:
            move = (entry - cl) / risk if is_short else (cl - entry) / risk
            return {
                "status": "loss",
                "reason": inv_why + ("+same_bar_tp_wick" if hit_tp else ""),
                "exitIdx": j,
                "exitClose": cl,
                "rMultiple": round(move, 4),
                "feesSlippageModeled": False,
            }
        if hit_tp:
            return {
                "status": "win",
                "reason": "hit_1r_before_invalidation",
                "exitIdx": j,
                "exitClose": target,
                "rMultiple": 1.0,
                "feesSlippageModeled": False,
            }
    last = df.iloc[end]
    cl = float(last["close"])
    move = (entry - cl) / risk if is_short else (cl - entry) / risk
    return {
        "status": "open",
        "reason": "horizon_exhausted_not_invalidated",
        "exitIdx": end,
        "exitClose": cl,
        "rMultiple": round(move, 4),
        "feesSlippageModeled": False,
    }


def attach_chart_confirm_on_event(
    event: dict[str, Any],
    decision: dict[str, Any] | None,
    *,
    force: bool = False,
) -> None:
    """Annotate research field only when attach flag on (or force for scripts)."""
    if decision is None:
        return
    if not force and not chart_confirm_attach_enabled():
        return
    # Never mark as live-blocking.
    payload = dict(decision)
    payload["blocksLiveOrders"] = False
    payload["readOnly"] = True
    event["chartConfirm"] = payload
