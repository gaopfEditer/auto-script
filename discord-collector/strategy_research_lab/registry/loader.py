from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

_REGISTRY = Path(__file__).resolve().parent / "strategies.yaml"


def default_wide_search_ids() -> list[str]:
    from strategy_research_lab.registry.strategy_defaults import all_strategy_ids

    return all_strategy_ids()


def load_registry(path: Path | None = None) -> list[dict[str, Any]]:
    from strategy_research_lab.registry.strategy_defaults import REGISTRY_ENRICHMENT

    p = path or _REGISTRY
    raw = yaml.safe_load(p.read_text(encoding="utf-8"))
    strategies = list(raw.get("strategies") or [])
    for s in strategies:
        s.setdefault("status", "研究假设")
        sid = str(s.get("strategy_id") or "")
        extra = REGISTRY_ENRICHMENT.get(sid)
        if extra:
            for key, val in extra.items():
                s.setdefault(key, val)
    return strategies


def get_strategy(strategy_id: str, registry: list[dict[str, Any]] | None = None) -> dict[str, Any] | None:
    reg = registry or load_registry()
    for s in reg:
        if str(s.get("strategy_id")) == strategy_id:
            return s
    return None