"""
从本地回溯库重放消息并 POST 卡片 API（source=telegram_backfill，明确不下单）。

用法:
  cd telegram && python push_backfill_cards_to_api.py --period week
  cd telegram && python push_backfill_cards_to_api.py --period week --dry-run
  cd telegram && python push_backfill_cards_to_api.py --period week --chat-ids -1002355647897
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from backfill_store import BackfillStore, _ms
from trade_backfill_engine import BackfillApiPusher, replay_chat_messages
from trade_card_pusher import _copy_monitor
from trade_signal_detect import looks_like_trade_message, strip_promotional_lines
from ui_feed_pusher import get_profile_meta

ROOT = Path(__file__).resolve().parent
CONFIG_FILE = ROOT / "backfill_groups.json"
PROFILES_FILE = ROOT / "channel_profiles.json"


def _normalize_period(period: str) -> str:
    p = (period or "week").strip().lower()
    aliases = {"month": "month1", "30d": "month1", "m": "month1", "1m": "month1"}
    if p in aliases:
        return aliases[p]
    if p in ("week", "month1", "month2", "month3", "month4", "month6"):
        return p
    return "week"


def _period_days(period: str) -> int:
    key = _normalize_period(period)
    return {
        "week": 7,
        "month1": 30,
        "month2": 60,
        "month3": 90,
        "month4": 120,
        "month6": 180,
    }.get(key, 7)


def _period_bounds(period: str) -> tuple[datetime, datetime]:
    now = datetime.now(timezone.utc)
    start = now - timedelta(days=_period_days(period))
    return start, now


def _load_json(path: Path) -> dict:
    if not path.is_file():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except json.JSONDecodeError:
        return {}


def _merge_profiles(groups: list[dict]) -> list[dict]:
    profiles = _load_json(PROFILES_FILE)
    out: list[dict] = []
    for g in groups:
        if not isinstance(g, dict):
            continue
        cid = str(g.get("chatId") or g.get("chat_id") or "").strip()
        if not cid:
            continue
        prof = profiles.get(cid) if isinstance(profiles.get(cid), dict) else {}
        name = str(g.get("name") or prof.get("name") or cid).strip()
        avatar = str(g.get("avatar") or prof.get("avatar") or "").strip()
        if g.get("enabled") is False:
            continue
        out.append({"chatId": cid, "name": name, "avatar": avatar})
    return out


def _window_message_stats(messages: list[tuple[int, str, str, datetime]]) -> tuple[int, int]:
    msg_n = 0
    trade_n = 0
    for _mid, _sender, text, _at in messages:
        body = strip_promotional_lines((text or "").strip())
        if not body:
            continue
        msg_n += 1
        if looks_like_trade_message(body):
            trade_n += 1
    return msg_n, trade_n


def _parse_chat_ids(raw: str | None) -> set[str]:
    if not raw:
        return set()
    out: set[str] = set()
    for part in str(raw).replace(",", " ").split():
        p = part.strip()
        if p:
            out.add(p)
    return out


async def _push_one(
    chat_id: int,
    meta: dict,
    since: datetime,
    until: datetime,
    *,
    store: BackfillStore,
    dry_run: bool,
) -> dict:
    name = meta.get("name") or str(chat_id)
    chat_key = str(meta.get("chatId") or chat_id)
    start_ms = _ms(since)
    end_ms = _ms(until)
    all_msgs = store.list_messages_in_window(chat_key, start_ms, end_ms)
    msg_count, trade_like = _window_message_stats(all_msgs)
    last_replayed, _prior = store.load_replay_state(chat_key)

    pusher = BackfillApiPusher(prior_digests=set(), dry_run=dry_run)
    cm_profile = get_profile_meta(chat_id, fallback_title=str(name))
    if cm_profile.get("copy_monitor"):
        lead_id = str(cm_profile.get("copy_lead_id") or "").strip()
        if lead_id:
            _copy_monitor._open_keys = {k for k in _copy_monitor._open_keys if k[0] != lead_id}
    await replay_chat_messages(pusher, chat_id, str(name), all_msgs)

    return {
        "chatId": chat_key,
        "name": name,
        "ok": True,
        "messageCount": msg_count,
        "tradeLikeCount": trade_like,
        "cardEmitCount": pusher.stats.card_emit_count,
        "postedOk": pusher.post_ok,
        "postedFail": pusher.post_fail,
        "messagesInWindow": len(all_msgs),
        "priorReplayCursor": last_replayed,
    }


async def main_async() -> int:
    ap = argparse.ArgumentParser(description="回溯消息批量建卡（不下单）")
    ap.add_argument("--period", default="week", help="week|month1|month2|…")
    ap.add_argument("--chat-ids", default="", help="仅指定 chatId，逗号或空格分隔")
    ap.add_argument("--dry-run", action="store_true", help="只重放计数，不写 API")
    args = ap.parse_args()

    cfg = _load_json(CONFIG_FILE)
    groups_raw = cfg.get("groups") if isinstance(cfg.get("groups"), list) else []
    groups = _merge_profiles([g for g in groups_raw if isinstance(g, dict)])
    only = _parse_chat_ids(args.chat_ids)
    if only:
        groups = [g for g in groups if str(g.get("chatId")) in only]
    if not groups:
        print("没有可处理的频道（检查 backfill_groups.json / --chat-ids）", file=sys.stderr)
        return 1

    period = _normalize_period(args.period)
    since, until = _period_bounds(period)
    store = BackfillStore()
    print(
        f"[push] period={period} ({_period_days(period)}d) dry_run={args.dry_run} "
        f"channels={len(groups)}",
        flush=True,
    )

    results: list[dict] = []
    for meta in groups:
        cid_raw = str(meta.get("chatId") or "").strip()
        try:
            chat_id = int(cid_raw)
        except ValueError:
            results.append({**meta, "ok": False, "error": f"invalid chatId {cid_raw}"})
            continue
        print(f"[push] {meta.get('name')} ({cid_raw}) …", flush=True)
        try:
            row = await _push_one(
                chat_id, meta, since, until, store=store, dry_run=args.dry_run
            )
            results.append(row)
            print(
                f"  → msg={row.get('messageCount')} cards={row.get('cardEmitCount')} "
                f"ok={row.get('postedOk')} fail={row.get('postedFail')}",
                flush=True,
            )
        except Exception as e:
            results.append(
                {
                    "chatId": cid_raw,
                    "name": meta.get("name"),
                    "ok": False,
                    "error": str(e),
                }
            )
            print(f"  → ERROR {e}", flush=True)

    summary = {
        "ok": True,
        "period": period,
        "dryRun": args.dry_run,
        "fromMs": _ms(since),
        "toMs": _ms(until),
        "groupCount": len(results),
        "totals": {
            "postedOk": sum(int(r.get("postedOk") or 0) for r in results),
            "postedFail": sum(int(r.get("postedFail") or 0) for r in results),
            "cardEmitCount": sum(int(r.get("cardEmitCount") or 0) for r in results),
        },
        "groups": results,
    }
    out_path = ROOT / ".backfill_cache" / f"push-api-{period}.latest.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[push] 汇总 → {out_path}", flush=True)
    return 0 if summary["totals"]["postedFail"] == 0 else 2


def main() -> None:
    raise SystemExit(asyncio.run(main_async()))


if __name__ == "__main__":
    main()