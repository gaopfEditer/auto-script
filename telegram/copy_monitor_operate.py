"""把 copy_monitor 事件写入 python-ai-operate 带单卡片库（source_mode=binance_copy_trading）。"""

from __future__ import annotations

import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any

from copy_monitor_parse import CopyMonitorEvent


def _operate_root() -> Path:
    return Path(__file__).resolve().parents[2] / "python-ai-operate"


def _ensure_operate_path() -> None:
    root = str(_operate_root())
    if root not in sys.path:
        sys.path.insert(0, root)


def _time_label(dt: datetime | None) -> str:
    if dt is None:
        return ""
    sh = timezone(timedelta(hours=8))
    loc = dt.astimezone(sh)
    return loc.strftime("%m-%d, %H:%M:%S")


def _action_type(ev: CopyMonitorEvent, *, role: str) -> str:
    short = ev.direction == "做空"
    if role == "open":
        return "开空" if short else "开多"
    return "平空" if short else "平多"


def event_to_record(
    ev: CopyMonitorEvent,
    *,
    lead_name: str,
    role: str,
    op_at: datetime | None = None,
) -> dict[str, Any]:
    dt = op_at or ev.op_at or datetime.now(timezone.utc)
    iso = dt.astimezone().isoformat(timespec="seconds")
    action = _action_type(ev, role=role)
    body_lines = [
        f"{action} {ev.symbol}",
        f"均价 {ev.entry_px} USDT",
    ]
    if role == "close" and ev.exit_px > 0:
        body_lines.append(f"平仓 {ev.exit_px} USDT")
    body = "\n".join(body_lines)
    tl = _time_label(dt)
    cid = f"{ev.content_id}_{role}" if role == "open" else ev.content_id
    rec: dict[str, Any] = {
        "lead_id": ev.lead_id,
        "kol_name": lead_name,
        "content_id": cid,
        "action_type": action,
        "body": body,
        "raw_body": body,
        "time_label": tl,
        "published_iso": iso,
        "signal": {
            "direction": "short" if ev.direction == "做空" else "long",
            "entry": str(ev.entry_px) if ev.entry_px > 0 else "",
            "exit": str(ev.exit_px) if ev.exit_px > 0 else "",
            "symbol_pair": ev.symbol,
            "coins": [ev.symbol.replace("USDT", "").replace("USDC", "").replace("USD1", "")],
            "raw_action": action,
        },
    }
    if role == "close" and ev.exit_px > 0:
        rec["signal"]["exit"] = str(ev.exit_px)
    return rec


def refresh_copy_settlement_for_lead(lead_id: str) -> dict[str, int]:
    """对单带单员卡片重算开平配对并写回 cards.db（show/rank 依赖 copy_settlement）。"""
    lid = str(lead_id or "").strip()
    if not lid:
        return {"updated": 0}
    _ensure_operate_path()
    from signals.binance_copy_trading.settlement import enrich_copy_cards_with_settlement
    from signals.card_db import db_list_cards, db_upsert_card

    list_id = f"binance:copy:{lid}"
    cards = db_list_cards(
        list_id=list_id,
        limit=5000,
        exact_list_id=True,
        source_mode="binance_copy_trading",
    )
    if len(cards) < 1:
        return {"updated": 0}
    enriched = enrich_copy_cards_with_settlement(cards, pairing_pool=cards)
    updated = 0
    for card in enriched:
        if not isinstance(card, dict):
            continue
        db_upsert_card(card)
        updated += 1
    return {"updated": updated, "pool": len(cards)}


def upsert_copy_monitor_events(
    events: list[CopyMonitorEvent],
    *,
    lead_name: str,
    position_tracker: set[tuple[str, str]] | None = None,
) -> dict[str, int]:
    """position_tracker: 已认为有持仓的 (lead_id, symbol)。"""
    _ensure_operate_path()
    from signals.binance_copy_trading.cards_sync import sync_records_to_cards

    open_keys = position_tracker if position_tracker is not None else set()
    records: list[dict[str, Any]] = []
    for ev in events:
        key = (ev.lead_id, ev.symbol)
        if ev.kind in ("open", "add"):
            if ev.entry_px <= 0:
                continue
            if key not in open_keys:
                records.append(event_to_record(ev, lead_name=lead_name, role="open"))
                open_keys.add(key)
        elif ev.kind == "reduce":
            if ev.entry_px <= 0 or ev.exit_px <= 0:
                continue
            if key not in open_keys:
                open_dt = ev.op_at
                if open_dt is not None:
                    open_dt = open_dt - timedelta(seconds=60)
                records.append(
                    event_to_record(
                        ev, lead_name=lead_name, role="open", op_at=open_dt
                    )
                )
                open_keys.add(key)
            records.append(event_to_record(ev, lead_name=lead_name, role="close"))
            open_keys.discard(key)

    if not records:
        return {"synced": 0, "skipped": 0}
    stats = sync_records_to_cards(records)
    leads = {str(ev.lead_id) for ev in events if str(ev.lead_id or "").strip()}
    settle: dict[str, int] = {}
    for lid in leads:
        st = refresh_copy_settlement_for_lead(lid)
        settle[lid] = int(st.get("updated") or 0)
    return {
        "synced": int(stats.get("synced") or 0),
        "skipped": int(stats.get("skipped") or 0),
        "settlement_updated": settle,
    }