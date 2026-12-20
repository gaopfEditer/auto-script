#!/usr/bin/env python3
"""
最近 N 天 Telegram 频道卡片修复同步：归档旧卡 + 按当前 listen 逻辑重放 POST（source=telegram）。

用法:
  cd telegram && python sync_telegram_recent.py --days 3
  cd telegram && python sync_telegram_recent.py --days 3 --dry-run
  cd telegram && python sync_telegram_recent.py --days 3 --chat-ids -1006046756625,-1001908181865
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from backfill_store import BackfillStore, _ms  # noqa: E402
from cards_client import post_card  # noqa: E402
from push_backfill_cards_to_api import (  # noqa: E402
    CONFIG_FILE,
    _load_json,
    _merge_profiles,
    _parse_chat_ids,
    _window_message_stats,
)
from trade_backfill_engine import BackfillReplayPusher, replay_chat_messages  # noqa: E402
from trade_card_pusher import _copy_monitor  # noqa: E402
from trade_signal_detect import is_push_bypass_message  # noqa: E402
from ui_feed_pusher import get_profile_meta  # noqa: E402

try:
    import pymysql

    mysql = pymysql
except ImportError:
    try:
        import mysql.connector as mysql  # type: ignore
    except ImportError:
        mysql = None


def _mysql_config() -> dict:
    env_path = ROOT.parent / "discord-collector" / ".env"
    vals: dict[str, str] = {}
    if env_path.is_file():
        for line in env_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            vals[k.strip()] = v.strip().strip('"').strip("'")
    return {
        "host": vals.get("MYSQL_HOST", "127.0.0.1"),
        "port": int(vals.get("MYSQL_PORT", "3306")),
        "user": vals.get("MYSQL_USER", "root"),
        "password": vals.get("MYSQL_PASSWORD", ""),
        "database": vals.get("MYSQL_DATABASE", "discord_collector"),
    }


class TelegramRepairPusher(BackfillReplayPusher):
    """与线上一致 source=telegram，用于合并/覆盖气泡数据。"""

    def __init__(self, *, dry_run: bool = False) -> None:
        super().__init__(prior_digests=set())
        self.dry_run = dry_run
        self.post_ok = 0
        self.post_fail = 0

    async def _post_card(
        self,
        sig,
        *,
        chat_id: int,
        title: str,
        signal_at: datetime | None,
        phase: str,
        raw_body: str = "",
        merge_window_ms: int | None = None,
    ) -> dict | bool:
        from cards_client import signal_to_card_payload

        payload = signal_to_card_payload(
            sig,
            chat_id=chat_id,
            chat_title=title,
            signal_at=signal_at,
            phase=phase,
            raw_body=raw_body,
            merge_window_ms=merge_window_ms,
        )
        body_text = str(payload.get("body") or "")
        digest = self._digest(
            f"{phase}:{body_text}:{payload.get('symbol')}:{payload.get('sourceRef')}"
        )
        if digest in self._pushed_digest and not is_push_bypass_message(body_text):
            return False
        self._pushed_digest.add(digest)

        note = str(payload.get("note") or "").strip()
        payload["note"] = f"{note} · 三日同步修复" if note else "三日同步修复"
        payload["tradePlatforms"] = payload.get("tradePlatforms") or {
            "bitget": False,
            "weex": False,
        }

        sym = str(payload.get("symbol") or sig.symbol or "").strip().upper()
        if sym and sym not in ("\u5f85\u8865\u5145", "?"):
            self.stats.symbols[sym] += 1
        self.stats.card_emit_count += 1

        if self.dry_run:
            self.post_ok += 1
            return {"card": {"id": f"dry-{self.post_ok}"}}

        try:
            post_card(payload)
            self.post_ok += 1
            return {"card": {"id": self.post_ok}}
        except Exception as e:
            self.post_fail += 1
            print(
                f"[sync] post_fail channel={chat_id} symbol={payload.get('symbol')} "
                f"ref={payload.get('sourceRef')}: {e}",
                flush=True,
            )
            return False


def archive_telegram_cards(
    channel_ids: list[str],
    since: datetime,
    *,
    dry_run: bool,
) -> int:
    """归档窗口内 telegram 卡（按 signal_at 或近期入库 created_at），避免气泡重复。"""
    if not channel_ids:
        return 0
    if mysql is None:
        print("[sync] 跳过归档：未安装 mysql-connector-python", flush=True)
        return 0
    cfg = _mysql_config()
    conn = mysql.connect(**cfg)
    cur = conn.cursor()
    placeholders = ",".join(["%s"] * len(channel_ids))
    since_s = since.strftime("%Y-%m-%d %H:%M:%S")
    sql = f"""
        UPDATE discord_signal_cards
        SET status = 'archived', updated_at = UTC_TIMESTAMP(3)
        WHERE source_type = 'telegram'
          AND status = 'active'
          AND channel_id IN ({placeholders})
          AND (
            signal_at >= %s
            OR created_at >= %s
          )
    """
    params = (*channel_ids, since_s, since_s)
    if dry_run:
        cur.execute(
            f"SELECT COUNT(*) FROM discord_signal_cards WHERE source_type='telegram' "
            f"AND status='active' AND channel_id IN ({placeholders}) "
            f"AND (signal_at >= %s OR created_at >= %s)",
            params,
        )
        n = int(cur.fetchone()[0])
        cur.close()
        conn.close()
        return n
    cur.execute(sql, params)
    n = int(cur.rowcount)
    conn.commit()
    cur.close()
    conn.close()
    return n


async def _sync_one(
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
    all_msgs = store.list_messages_in_window(chat_key, _ms(since), _ms(until))
    msg_count, trade_like = _window_message_stats(all_msgs)

    pusher = TelegramRepairPusher(dry_run=dry_run)
    cm_profile = get_profile_meta(chat_id, fallback_title=str(name))
    if cm_profile.get("copy_monitor"):
        lead_id = str(cm_profile.get("copy_lead_id") or "").strip()
        if lead_id:
            _copy_monitor._open_keys = {
                k for k in _copy_monitor._open_keys if k[0] != lead_id
            }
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
    }


async def main_async() -> int:
    ap = argparse.ArgumentParser(description="Telegram 近 N 日卡片归档并重放同步")
    ap.add_argument("--days", type=int, default=3, help="回溯天数（默认 3）")
    ap.add_argument("--chat-ids", default="", help="仅指定频道")
    ap.add_argument("--dry-run", action="store_true", help="只统计，不写库/API")
    ap.add_argument("--skip-archive", action="store_true", help="不归档旧卡（仅重放）")
    args = ap.parse_args()

    cfg = _load_json(CONFIG_FILE)
    groups_raw = cfg.get("groups") if isinstance(cfg.get("groups"), list) else []
    groups = _merge_profiles([g for g in groups_raw if isinstance(g, dict)])
    only = _parse_chat_ids(args.chat_ids)
    if only:
        groups = [g for g in groups if str(g.get("chatId")) in only]
    if not groups:
        print("没有频道（backfill_groups.json）", file=sys.stderr)
        return 1

    days = max(1, min(int(args.days), 30))
    until = datetime.now(timezone.utc)
    since = until - timedelta(days=days)
    channel_ids = [str(g.get("chatId")) for g in groups if g.get("chatId")]

    print(
        f"[sync] days={days} since={since.isoformat()} channels={len(groups)} "
        f"dry_run={args.dry_run}",
        flush=True,
    )

    archived = 0
    if not args.skip_archive:
        archived = archive_telegram_cards(channel_ids, since, dry_run=args.dry_run)
        print(
            f"[sync] 归档 active 卡: {archived}（signal/created 在窗口内）",
            flush=True,
        )

    store = BackfillStore()
    results: list[dict] = []
    for meta in groups:
        cid_raw = str(meta.get("chatId") or "").strip()
        try:
            chat_id = int(cid_raw)
        except ValueError:
            continue
        print(f"[sync] {meta.get('name')} ({cid_raw}) …", flush=True)
        try:
            row = await _sync_one(
                chat_id, meta, since, until, store=store, dry_run=args.dry_run
            )
            results.append(row)
            print(
                f"  → msg={row['messageCount']} emit={row['cardEmitCount']} "
                f"ok={row['postedOk']} fail={row['postedFail']}",
                flush=True,
            )
        except Exception as e:
            results.append({"chatId": cid_raw, "name": meta.get("name"), "ok": False, "error": str(e)})
            print(f"  → ERROR {e}", flush=True)

    out = {
        "ok": True,
        "days": days,
        "dryRun": args.dry_run,
        "archived": archived,
        "fromMs": _ms(since),
        "toMs": _ms(until),
        "groups": results,
        "totals": {
            "postedOk": sum(int(r.get("postedOk") or 0) for r in results if r.get("ok")),
            "postedFail": sum(int(r.get("postedFail") or 0) for r in results if r.get("ok")),
            "cardEmitCount": sum(int(r.get("cardEmitCount") or 0) for r in results if r.get("ok")),
        },
    }
    out_path = ROOT / ".backfill_cache" / f"sync-recent-{days}d.latest.json"
    out_path.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[sync] 汇总 → {out_path}", flush=True)
    print(
        f"[sync] 合计 post_ok={out['totals']['postedOk']} "
        f"fail={out['totals']['postedFail']}",
        flush=True,
    )
    if not args.dry_run:
        print("[sync] 请强刷 Task OS 气泡；live-feed 会随新卡 WS 更新。", flush=True)
    return 0 if out["totals"]["postedFail"] == 0 else 2


def main() -> None:
    raise SystemExit(asyncio.run(main_async()))


if __name__ == "__main__":
    main()