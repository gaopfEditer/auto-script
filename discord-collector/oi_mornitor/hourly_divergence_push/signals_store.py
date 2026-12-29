"""整点背离信号记录（看板维护，与 push_state 去重键并存）。"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any

from oi_mornitor.hourly_divergence_push.schedule import BJ
from oi_mornitor.strategy.divergence_strategy import DivergenceEvent

DEFAULT_SIGNALS_PATH = Path.home() / ".grokbot" / "hourly-divergence" / "signals.json"
BJ_FMT = "%Y-%m-%d %H:%M:%S"


def load_signals(path: Path = DEFAULT_SIGNALS_PATH) -> dict[str, Any]:
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("records"), dict):
                return data
        except Exception:
            pass
    return {"records": {}, "version": 1}


def save_signals(state: dict[str, Any], path: Path = DEFAULT_SIGNALS_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _fmt_bj_ms(ms: int) -> str:
    dt = datetime.fromtimestamp(ms / 1000.0, tz=BJ)
    return dt.strftime(BJ_FMT)


def event_to_record(
    symbol: str,
    interval: str,
    ev: DivergenceEvent,
    *,
    pushed: bool = False,
    pushed_at_bj: str | None = None,
    screenshot_path: str | None = None,
    note: str | None = None,
) -> dict[str, Any]:
    key = ev.event_key(symbol, interval)
    now_ms = int(datetime.now(tz=BJ).timestamp() * 1000)
    return {
        "key": key,
        "symbol": symbol.strip().upper(),
        "interval": interval.strip().lower(),
        "side": ev.side,
        "direction_zh": ev.direction_zh,
        "tags": list(ev.tags_zh),
        "indicators": list(ev.indicators),
        "environment": ev.environment,
        "confirm_close_ms": ev.confirm_close_ms,
        "confirm_time_bj": _fmt_bj_ms(ev.confirm_close_ms),
        "pivot_open_time_s": ev.pivot_open_time_s,
        "entry_price": ev.entry_price,
        "pivot_price": ev.pivot_price,
        "pushed": bool(pushed),
        "pushed_at_bj": pushed_at_bj,
        "screenshot_path": screenshot_path,
        "note": note,
        "updated_at_ms": now_ms,
    }


def upsert_events(
    items: list[tuple[str, str, DivergenceEvent, float | None]],
    *,
    path: Path = DEFAULT_SIGNALS_PATH,
    pushed: bool = False,
    pushed_at_bj: str | None = None,
) -> None:
    """合并扫描到的新事件；已存在记录保留 pushed/screenshot/note 除非本次标记已推送。"""
    if not items:
        return
    state = load_signals(path)
    records: dict[str, Any] = state.setdefault("records", {})
    for sym, iv, ev, _atr in items:
        key = ev.event_key(sym, iv)
        prev = records.get(key) if isinstance(records.get(key), dict) else {}
        rec = event_to_record(
            sym,
            iv,
            ev,
            pushed=pushed or bool(prev.get("pushed")),
            pushed_at_bj=pushed_at_bj if pushed else (prev.get("pushed_at_bj") or None),
            screenshot_path=prev.get("screenshot_path"),
            note=prev.get("note"),
        )
        if prev.get("created_at_ms"):
            rec["created_at_ms"] = prev["created_at_ms"]
        else:
            rec["created_at_ms"] = rec["updated_at_ms"]
        records[key] = rec
    save_signals(state, path)


def mark_pushed_keys(
    keys: list[str],
    *,
    path: Path = DEFAULT_SIGNALS_PATH,
    pushed_at_bj: str | None = None,
) -> None:
    if not keys:
        return
    state = load_signals(path)
    records: dict[str, Any] = state.setdefault("records", {})
    at = pushed_at_bj or datetime.now(tz=BJ).strftime(BJ_FMT)
    now_ms = int(datetime.now(tz=BJ).timestamp() * 1000)
    for key in keys:
        rec = records.get(key)
        if not isinstance(rec, dict):
            continue
        rec["pushed"] = True
        rec["pushed_at_bj"] = at
        rec["updated_at_ms"] = now_ms
    save_signals(state, path)