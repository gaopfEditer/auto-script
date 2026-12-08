"""标的 → 研究宇宙（crypto_majors / crypto_alts / us_equity_perps）。"""
from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml

_PATH = Path(__file__).resolve().parent / "universes.yaml"

OVERRIDE_US: dict[str, str] = {}  # 可按符号强制宇宙，如 {"GOOGUSDT": "us_equity_perps"}

# 无永续后缀的美股现货符号 — 仅 tier=us_equity 框架，不参与三宇宙混排批跑
BARE_US_EQUITY_SPOT = frozenset({
    "SPY", "QQQ", "AAPL", "NVDA", "TSLA", "MSFT", "AMZN", "META", "GOOG",
})


@lru_cache(maxsize=1)
def _cfg() -> dict[str, Any]:
    return yaml.safe_load(_PATH.read_text(encoding="utf-8"))


def universe_definitions() -> dict[str, dict[str, Any]]:
    return dict(_cfg().get("universes") or {})


def _sym_set(defn: dict[str, Any]) -> set[str]:
    return {str(x).upper() for x in (defn.get("symbols") or [])}


def classify_universe(symbol: str) -> str:
    s = str(symbol or "").upper().replace("/", "")
    if s in OVERRIDE_US:
        return OVERRIDE_US[s]
    defs = universe_definitions()
    for uid in ("crypto_majors", "us_equity_perps", "crypto_alts"):
        defn = defs.get(uid) or {}
        if s in _sym_set(defn):
            return uid
    for uid, defn in defs.items():
        for pat in defn.get("symbol_patterns") or []:
            if re.match(str(pat), s):
                return uid
    if s in BARE_US_EQUITY_SPOT:
        return "us_equity_spot"
    if s in ("BTCUSDT", "ETHUSDT"):
        return "crypto_majors"
    if s.endswith("USDT") or s.endswith("USDC"):
        # 默认美股单名常见后缀仍可能误判 — 显式列表优先
        return "crypto_alts"
    return "us_equity_perps"


def symbols_for_universe(universe_id: str) -> list[str]:
    defn = universe_definitions().get(universe_id) or {}
    return [str(x).upper() for x in (defn.get("symbols") or [])]


def universe_label(universe_id: str) -> str:
    defn = universe_definitions().get(universe_id) or {}
    return str(defn.get("label") or universe_id)


def strategy_matches_universe(strategy: dict[str, Any], universe_id: str) -> bool:
    targets = strategy.get("target_universes")
    if not targets:
        focus = (strategy.get("asset_focus") or {}).get("primary_tier")
        mapping = {
            "major_crypto": "crypto_majors",
            "high_vol_alt": "crypto_alts",
            "us_equity": "us_equity_perps",
            "us_equity_perp": "us_equity_perps",
        }
        if focus:
            return mapping.get(str(focus), "crypto_majors") == universe_id
        return universe_id == "crypto_majors"
    return universe_id in targets


def strategy_applies_to_universe(strategy: dict[str, Any], symbol: str) -> tuple[bool, str | None]:
    uni = classify_universe(symbol)
    if not strategy_matches_universe(strategy, uni):
        return False, f"universe_mismatch:{uni}"
    avoid = set(strategy.get("avoid_universes") or [])
    if uni in avoid:
        return False, f"avoid_universe:{uni}"
    return True, None