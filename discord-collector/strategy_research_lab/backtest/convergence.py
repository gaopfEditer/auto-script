"""宽搜后的收敛筛选：多策略并行跑完再出短名单（默认仍为研究假设）。"""
from __future__ import annotations

from typing import Any

from strategy_research_lab import RESEARCH_STATUS_DEFAULT
from strategy_research_lab.registry.asset_class import classify_symbol

# 收敛闸门（保守；不满足仍保留在全量结果中）
MIN_OOS_TRADES = 5
MIN_VAL_TRADES = 3
MIN_TRAIN_TRADES = 5
MIN_OOS_EXPECTANCY = 0.0
MAX_OOS_DRAWDOWN = 35.0


def asset_focus_matches(symbol: str, reg: dict[str, Any]) -> bool:
    focus = reg.get("asset_focus") or {}
    tier = classify_symbol(symbol)
    primary = focus.get("primary_tier")
    if primary and str(primary) != tier:
        return False
    not_assets = {x.upper() for x in (focus.get("not_recommended_assets") or [])}
    if symbol.upper() in not_assets:
        return False
    avoid_tiers = set(focus.get("not_recommended_primary_for_tiers") or [])
    if tier in avoid_tiers:
        return False
    return True


def _exp(seg: dict[str, Any] | None) -> float | None:
    if not seg:
        return None
    v = seg.get("expectancy_pct")
    try:
        return float(v) if v is not None else None
    except (TypeError, ValueError):
        return None


def _trades(seg: dict[str, Any] | None) -> int:
    if not seg:
        return 0
    try:
        return int(seg.get("trade_count") or 0)
    except (TypeError, ValueError):
        return 0


def classify_robustness(rec: dict[str, Any]) -> str:
    """`three_segment_robust` 仅报告注解，不自动改注册表 status。"""
    train, val, oos = rec.get("train"), rec.get("validation"), rec.get("oos")
    if _trades(train) < MIN_TRAIN_TRADES or _trades(val) < MIN_VAL_TRADES or _trades(oos) < MIN_OOS_TRADES:
        return RESEARCH_STATUS_DEFAULT
    te, ve, oe = _exp(train), _exp(val), _exp(oos)
    if te is None or ve is None or oe is None:
        return RESEARCH_STATUS_DEFAULT
    if te > 0 and ve > 0 and oe > 0:
        return "三段稳健候选"
    return RESEARCH_STATUS_DEFAULT


def is_convergence_candidate(rec: dict[str, Any], reg: dict[str, Any] | None) -> tuple[bool, list[str]]:
    reasons: list[str] = []
    if rec.get("skipped_reason"):
        return False, ["skipped"]
    oos = rec.get("oos") or {}
    val = rec.get("validation") or {}
    nt = _trades(oos)
    if nt < MIN_OOS_TRADES:
        return False, [f"oos_trades<{MIN_OOS_TRADES}"]
    oe = _exp(oos)
    if oe is None or oe < MIN_OOS_EXPECTANCY:
        return False, ["oos_expectancy<=0"]
    dd = oos.get("max_drawdown_pct")
    try:
        if dd is not None and float(dd) > MAX_OOS_DRAWDOWN:
            return False, ["oos_drawdown_high"]
    except (TypeError, ValueError):
        pass
    ve = _exp(val)
    if ve is not None and ve < -0.5:
        return False, ["validation_expectancy_poor"]
    if reg and not asset_focus_matches(str(rec.get("symbol") or ""), reg):
        reasons.append("asset_focus_mismatch")
    reasons.append("passes_oos_gates")
    return True, reasons


def build_convergence_shortlist(
    rows: list[dict[str, Any]],
    registry: dict[str, dict[str, Any]],
    *,
    per_symbol_limit: int = 12,
) -> dict[str, list[dict[str, Any]]]:
    """按标的输出收敛短名单；排序：OOS 期望、样本数、资产侧重匹配。"""
    by_sym: dict[str, list[dict[str, Any]]] = {}
    for rec in rows:
        sym = str(rec.get("symbol") or "")
        if not sym or rec.get("skipped_reason"):
            continue
        sid = str(rec.get("strategy_id") or "")
        reg = registry.get(sid, {})
        ok, gates = is_convergence_candidate(rec, reg)
        if not ok:
            continue
        oos = rec.get("oos") or {}
        item = {
            **rec,
            "convergence_gates": gates,
            "asset_focus_match": asset_focus_matches(sym, reg),
            "robustness_label": classify_robustness(rec),
            "report_status": RESEARCH_STATUS_DEFAULT,
        }
        if item["robustness_label"] == "三段稳健候选":
            item["report_status"] = "三段稳健候选（仍须人工审核，非已验证）"
        by_sym.setdefault(sym, []).append(item)

    out: dict[str, list[dict[str, Any]]] = {}
    for sym, items in by_sym.items():
        items.sort(
            key=lambda r: (
                bool(r.get("asset_focus_match")),
                _exp(r.get("oos")) or -999,
                _trades(r.get("oos")),
            ),
            reverse=True,
        )
        out[sym] = items[:per_symbol_limit]
    return out