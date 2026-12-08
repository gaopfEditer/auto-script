"""资产分层：符号 → tier → 阈值口径（每资产各自估计分位，不跨资产混表）。"""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml

from strategy_research_lab.registry.universes import classify_universe, universe_definitions

_TIERS_PATH = Path(__file__).resolve().parent / "asset_tiers.yaml"

MAJOR_SYMBOLS = frozenset({"BTCUSDT", "ETHUSDT", "BTC", "ETH"})


@dataclass(frozen=True)
class AssetProfile:
    tier: str
    label: str
    rsi_oversold_fixed: float
    rsi_oversold_strict_fixed: float
    rsi_oversold_pct_max: float
    rsi_overbought_fixed: float
    rsi_overbought_pct_min: float
    regime_trend_slope_pct: float
    trend_filter_rsi_floor: float
    stop_atr_mult: float
    reward_r: float
    max_hold_bars_scale: float
    prefer_percentile: bool
    operation_styles: tuple[str, ...]
    intervals_recommended: tuple[str, ...]
    data_status: str | None = None


def classify_symbol(symbol: str) -> str:
    """符号 → 资产层 tier（与 universes.yaml 的 asset_tier 对齐）。"""
    s = str(symbol or "").upper().replace("/", "")
    uni = classify_universe(s)
    if uni == "us_equity_spot":
        return "us_equity"
    defn = universe_definitions().get(uni) or {}
    tier = defn.get("asset_tier")
    if tier:
        return str(tier)
    if s in MAJOR_SYMBOLS:
        return "major_crypto"
    if s.endswith("USDT") or s.endswith("USDC"):
        return "high_vol_alt"
    return "us_equity"


@lru_cache(maxsize=1)
def _tier_configs() -> dict[str, dict[str, Any]]:
    raw = yaml.safe_load(_TIERS_PATH.read_text(encoding="utf-8"))
    return dict(raw.get("tiers") or {})


def get_asset_profile(symbol: str) -> AssetProfile:
    tier = classify_symbol(symbol)
    cfg = _tier_configs().get(tier) or _tier_configs()["major_crypto"]
    th = cfg.get("thresholds") or {}
    return AssetProfile(
        tier=tier,
        label=str(cfg.get("label") or tier),
        rsi_oversold_fixed=float(th.get("rsi_oversold_fixed", 30)),
        rsi_oversold_strict_fixed=float(th.get("rsi_oversold_strict_fixed", 20)),
        rsi_oversold_pct_max=float(th.get("rsi_oversold_pct_max", 10)),
        rsi_overbought_fixed=float(th.get("rsi_overbought_fixed", 70)),
        rsi_overbought_pct_min=float(th.get("rsi_overbought_pct_min", 90)),
        regime_trend_slope_pct=float(th.get("regime_trend_slope_pct", 0.05)),
        trend_filter_rsi_floor=float(th.get("trend_filter_rsi_floor", 20)),
        stop_atr_mult=float(th.get("stop_atr_mult", 1.5)),
        reward_r=float(th.get("reward_r", 2.0)),
        max_hold_bars_scale=float(th.get("max_hold_bars_scale", 1.0)),
        prefer_percentile=bool(th.get("prefer_percentile", False)),
        operation_styles=tuple(cfg.get("operation_styles") or ()),
        intervals_recommended=tuple(cfg.get("intervals_recommended") or ()),
        data_status=cfg.get("data_status"),
    )


def strategy_applies_to(strategy: dict[str, Any], symbol: str) -> tuple[bool, str | None]:
    from strategy_research_lab.registry.universes import strategy_applies_to_universe

    sym = symbol.upper()
    ok_uni, uni_reason = strategy_applies_to_universe(strategy, sym)
    if not ok_uni:
        return False, uni_reason
    tier = classify_symbol(sym)
    excluded = {x.upper() for x in (strategy.get("excluded_assets") or [])}
    if sym in excluded:
        return False, "excluded_asset"
    not_tiers = set(strategy.get("not_applicable_tiers") or [])
    if tier in not_tiers:
        return False, f"tier_not_applicable:{tier}"
    tiers = strategy.get("asset_tiers")
    if tiers and tier not in tiers:
        return False, f"tier_mismatch:{tier}"
    applicable = strategy.get("applicable_assets")
    if applicable:
        allow = {x.upper() for x in applicable}
        if sym not in allow:
            return False, "not_in_applicable_assets"
    ds = get_asset_profile(sym).data_status
    if tier == "us_equity" and ds == "not_in_batch1":
        return False, "us_equity_not_in_batch"
    return True, None


def rsi_oversold_hit(
    rsi: float,
    pct_rank: float | None,
    profile: AssetProfile,
    *,
    strict: bool = False,
) -> bool:
    fixed = profile.rsi_oversold_strict_fixed if strict else profile.rsi_oversold_fixed
    pct_ok = pct_rank is not None and pct_rank <= profile.rsi_oversold_pct_max
    fixed_ok = rsi <= fixed
    if profile.prefer_percentile:
        return pct_ok or (fixed_ok and pct_rank is None)
    return fixed_ok or pct_ok


def scaled_max_hold(base_bars: int, profile: AssetProfile) -> int:
    return max(4, int(base_bars * profile.max_hold_bars_scale))