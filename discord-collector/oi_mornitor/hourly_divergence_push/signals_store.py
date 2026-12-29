"""整点背离信号记录（看板维护，与 push_state 去重键并存）。"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any, Literal

from oi_mornitor.hourly_divergence_push.schedule import BJ
from oi_mornitor.strategy.divergence_strategy import (
    DivergenceEvent,
    candidate_pivot_broken,
    scan_divergence_candidates,
    scan_divergence_events,
)

DEFAULT_SIGNALS_PATH = Path.home() / ".grokbot" / "hourly-divergence" / "signals.json"
BJ_FMT = "%Y-%m-%d %H:%M:%S"

Lifecycle = Literal["candidate", "confirmed", "invalidated"]


def load_signals(path: Path = DEFAULT_SIGNALS_PATH) -> dict[str, Any]:
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("records"), dict):
                return data
        except Exception:
            pass
    return {"records": {}, "version": 2}


def save_signals(state: dict[str, Any], path: Path = DEFAULT_SIGNALS_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _fmt_bj_ms(ms: int) -> str:
    dt = datetime.fromtimestamp(ms / 1000.0, tz=BJ)
    return dt.strftime(BJ_FMT)


def _pivot_time_bj_from_event(ev: DivergenceEvent) -> str:
    dt = datetime.fromtimestamp(ev.pivot_open_time_s, tz=BJ)
    return dt.strftime(BJ_FMT)


def _lifecycle_of(rec: dict[str, Any] | None) -> Lifecycle:
    if not rec:
        return "confirmed"
    st = rec.get("lifecycle")
    if st in ("candidate", "confirmed", "invalidated"):
        return st
    return "confirmed"


def event_to_record(
    symbol: str,
    interval: str,
    ev: DivergenceEvent,
    *,
    lifecycle: Lifecycle = "confirmed",
    pushed: bool = False,
    pushed_at_bj: str | None = None,
    screenshot_path: str | None = None,
    note: str | None = None,
    candidate_time_bj: str | None = None,
    candidate_close_ms: int | None = None,
    confirm_time_bj: str | None = None,
    confirm_close_ms: int | None = None,
    invalidated_time_bj: str | None = None,
    invalidated_close_ms: int | None = None,
) -> dict[str, Any]:
    key = ev.event_key(symbol, interval)
    now_ms = int(datetime.now(tz=BJ).timestamp() * 1000)
    pivot_time_bj = _pivot_time_bj_from_event(ev)
    confirm_ms = confirm_close_ms if confirm_close_ms is not None else ev.confirm_close_ms
    confirm_bj = confirm_time_bj or _fmt_bj_ms(confirm_ms)
    rec: dict[str, Any] = {
        "key": key,
        "symbol": symbol.strip().upper(),
        "interval": interval.strip().lower(),
        "side": ev.side,
        "direction_zh": ev.direction_zh,
        "tags": list(ev.tags_zh),
        "indicators": list(ev.indicators),
        "environment": ev.environment,
        "lifecycle": lifecycle,
        "pivot_open_time_s": ev.pivot_open_time_s,
        "pivot_time_bj": pivot_time_bj,
        "confirm_close_ms": confirm_ms if lifecycle != "candidate" else None,
        "confirm_time_bj": confirm_bj if lifecycle != "candidate" else None,
        "pivot_price": ev.pivot_price,
        "entry_price": ev.entry_price,
        "pushed": bool(pushed),
        "pushed_at_bj": pushed_at_bj,
        "screenshot_path": screenshot_path,
        "note": note,
        "updated_at_ms": now_ms,
    }
    if lifecycle == "candidate":
        cand_ms = candidate_close_ms if candidate_close_ms is not None else ev.confirm_close_ms
        rec["candidate_close_ms"] = cand_ms
        rec["candidate_time_bj"] = candidate_time_bj or _fmt_bj_ms(cand_ms)
    if lifecycle == "invalidated":
        if invalidated_close_ms is not None:
            rec["invalidated_close_ms"] = invalidated_close_ms
        if invalidated_time_bj:
            rec["invalidated_time_bj"] = invalidated_time_bj
    return rec


def upsert_events(
    items: list[tuple[str, str, DivergenceEvent, float | None]],
    *,
    path: Path = DEFAULT_SIGNALS_PATH,
    pushed: bool = False,
    pushed_at_bj: str | None = None,
) -> None:
    """合并扫描到的新确认事件；已存在记录保留 pushed/screenshot/note 除非本次标记已推送。"""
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
            lifecycle="confirmed",
            pushed=pushed or bool(prev.get("pushed")),
            pushed_at_bj=pushed_at_bj if pushed else (prev.get("pushed_at_bj") or None),
            screenshot_path=prev.get("screenshot_path"),
            note=prev.get("note"),
            confirm_close_ms=ev.confirm_close_ms,
            confirm_time_bj=_fmt_bj_ms(ev.confirm_close_ms),
        )
        if prev.get("candidate_time_bj"):
            rec["candidate_time_bj"] = prev.get("candidate_time_bj")
        if prev.get("candidate_close_ms"):
            rec["candidate_close_ms"] = prev.get("candidate_close_ms")
        if prev.get("created_at_ms"):
            rec["created_at_ms"] = prev["created_at_ms"]
        else:
            rec["created_at_ms"] = rec["updated_at_ms"]
        records[key] = rec
    state["version"] = 2
    save_signals(state, path)


def reconcile_lifecycle_after_scan(
    *,
    symbol: str,
    interval: str,
    candles: list,
    confirmed: list[DivergenceEvent],
    path: Path = DEFAULT_SIGNALS_PATH,
    now_ms: int | None = None,
) -> None:
    """
    根据当前 K 线刷新该 symbol/interval 的候选 / 确认 / 失效状态。
  """
    from oi_mornitor.strategy.divergence_strategy import PIVOT_RIGHT, closed_through_index

    if not candles:
        return

    through = closed_through_index(candles, interval=interval, now_ms=now_ms)
    state = load_signals(path)
    records: dict[str, Any] = state.setdefault("records", {})
    confirmed_map = {ev.event_key(symbol, interval): ev for ev in confirmed}
    active_candidates = {
        ev.event_key(symbol, interval): ev
        for ev in scan_divergence_candidates(candles, interval=interval, now_ms=now_ms)
    }
    prefix = f"{symbol.strip().upper()}|{interval.strip().lower()}|"
    now_ms_val = int(datetime.now(tz=BJ).timestamp() * 1000)

    for key, rec in list(records.items()):
        if not isinstance(rec, dict) or not str(key).startswith(prefix):
            continue
        pivot_s = rec.get("pivot_open_time_s")
        side = rec.get("side")
        if pivot_s is None or side not in ("top", "bottom"):
            continue
        try:
            pivot_i = next(i for i, c in enumerate(candles) if int(c.time) == int(pivot_s))
        except StopIteration:
            continue

        if key in confirmed_map:
            ev = confirmed_map[key]
            next_rec = event_to_record(
                symbol,
                interval,
                ev,
                lifecycle="confirmed",
                pushed=bool(rec.get("pushed")),
                pushed_at_bj=rec.get("pushed_at_bj"),
                screenshot_path=rec.get("screenshot_path"),
                note=rec.get("note"),
                confirm_close_ms=ev.confirm_close_ms,
                confirm_time_bj=_fmt_bj_ms(ev.confirm_close_ms),
            )
            if rec.get("candidate_time_bj"):
                next_rec["candidate_time_bj"] = rec["candidate_time_bj"]
            if rec.get("candidate_close_ms"):
                next_rec["candidate_close_ms"] = rec["candidate_close_ms"]
            next_rec["created_at_ms"] = rec.get("created_at_ms") or now_ms_val
            records[key] = next_rec
            continue

        life = _lifecycle_of(rec)
        if life == "confirmed":
            continue
        if life == "invalidated":
            continue

        broken = candidate_pivot_broken(
            candles, pivot_i=pivot_i, side=side, through=through
        )
        past_window = through >= pivot_i + PIVOT_RIGHT
        if broken or (past_window and key not in confirmed_map):
            inv_ms = now_ms_val
            if through >= 0 and through < len(candles):
                ct = candles[through].close_time_ms
                if ct is not None:
                    inv_ms = int(ct)
            rec = {**rec}
            rec["lifecycle"] = "invalidated"
            rec["invalidated_close_ms"] = inv_ms
            rec["invalidated_time_bj"] = _fmt_bj_ms(inv_ms)
            rec["updated_at_ms"] = now_ms_val
            records[key] = rec
            continue

        if key in active_candidates:
            ev = active_candidates[key]
            rec = {**rec}
            rec["lifecycle"] = "candidate"
            rec["indicators"] = list(ev.indicators)
            rec["tags"] = list(ev.tags_zh)
            rec["environment"] = ev.environment
            rec["entry_price"] = ev.entry_price
            cand_ms = ev.confirm_close_ms
            rec["candidate_close_ms"] = cand_ms
            rec["candidate_time_bj"] = _fmt_bj_ms(cand_ms)
            rec["updated_at_ms"] = now_ms_val
            records[key] = rec

    for key, ev in active_candidates.items():
        if key in records:
            continue
        rec = event_to_record(
            symbol,
            interval,
            ev,
            lifecycle="candidate",
            candidate_close_ms=ev.confirm_close_ms,
            candidate_time_bj=_fmt_bj_ms(ev.confirm_close_ms),
        )
        rec["created_at_ms"] = now_ms_val
        records[key] = rec

    state["version"] = 2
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