#!/usr/bin/env python3
"""
按「频道 + 时间段」拉取 Telegram 历史消息，写入现有回填消息库
  telegram/.backfill_cache/messages_db/<id>.sqlite  （表 messages，按 msg_id 去重）
并更新 telegram/.backfill_cache/coverage.json 的覆盖区间。

只拉消息、只入库：不重放建卡、不写 cards 表、不推送、不下单。
默认使用独立的回填会话 telegram_client_backfill（与 listen.py 的 telegram_client 不冲突），
不会抢监听的会话锁。

用法（在 telegram/ 目录下）：
  # 一个频道，指定起止（不带时区按 Asia/Shanghai 解析；只写日期时，开始=当天 00:00，结束=当天 23:59:59）
  venv/bin/python fetch_channel_range.py --chat-ids -1001720924085 --start 2026-12-08 --end 2026-12-15

  # 多个频道，结束时间省略 = 现在；也可用 --days 7 表示「最近 7 天到现在」
  venv/bin/python fetch_channel_range.py --chat-ids -1001720924085,-1001503727738 --days 7

  # channel_profiles.json 里 placeAnOrder 白名单的全部频道，最近一周
  venv/bin/python fetch_channel_range.py --place-an-order --days 7

  # 只看本地现状（不连 Telegram）：每个频道库内条数、最早/最晚、窗口内条数、覆盖区间
  venv/bin/python fetch_channel_range.py --place-an-order --days 7 --status

  # 同时把实时库 discord-collector/data/telegram-live.sqlite 中该时段的消息合并进回填库（不连 Telegram）
  venv/bin/python fetch_channel_range.py --chat-ids -1002666021235 --days 7 --merge-live

参数：
  --chat-ids     逗号分隔的 chatId（保留 -100 前缀）
  --place-an-order  使用 channel_profiles.json 的 placeAnOrder 列表
  --start/--end  ISO 时间或 YYYY-MM-DD[ HH:MM[:SS]]；--end 可为 now
  --days N       未给 --start 时，start = end - N 天
  --refetch      忽略 coverage 覆盖区间，整段重拉（仍按 msg_id 去重，不会重复）
  --limit        每个缺口最多新写入条数（默认 20000）
  --session      Telethon 会话名（默认 telegram_client_backfill）
  --no-live      不合并实时库（默认会合并，若实时库存在）
  --status       只读本地库并输出统计
输出：JSON 汇总（stdout），进度日志在 stderr。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from backfill_store import BackfillStore, FetchStats, _ms  # noqa: E402

TZ = ZoneInfo("Asia/Shanghai")
LIVE_DB = ROOT.parent / "discord-collector" / "data" / "telegram-live.sqlite"
PROFILES = ROOT / "channel_profiles.json"
DEFAULT_SESSION = "telegram_client_backfill"


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def fmt(ms):
    if ms is None:
        return None
    return datetime.fromtimestamp(int(ms) / 1000, TZ).strftime("%Y-%m-%d %H:%M:%S")


def parse_time(raw: str, *, is_end: bool) -> datetime:
    s = str(raw).strip()
    if s.lower() == "now":
        return datetime.now(timezone.utc)
    date_only = len(s) == 10
    dt = datetime.fromisoformat(s.replace("Z", "+00:00").replace("/", "-"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=TZ)
    if date_only and is_end:
        dt = dt + timedelta(days=1) - timedelta(milliseconds=1)
    return dt.astimezone(timezone.utc)


def norm_chat(cid: str) -> str:
    s = str(cid).strip()
    if s.lstrip("-").isdigit() and not s.startswith("-100"):
        s = "-100" + s.lstrip("-")
    return s


def place_an_order_ids() -> list[str]:
    data = json.loads(PROFILES.read_text(encoding="utf-8"))
    return [norm_chat(x) for x in data.get("placeAnOrder") or []]


def channel_names() -> dict[str, str]:
    out: dict[str, str] = {}
    try:
        data = json.loads(PROFILES.read_text(encoding="utf-8"))
        for c in data.get("channels") or []:
            if isinstance(c, dict) and c.get("chatId"):
                out[norm_chat(c["chatId"])] = str(c.get("name") or "")
    except Exception:
        pass
    try:
        bg = json.loads((ROOT / "backfill_groups.json").read_text(encoding="utf-8"))
        for g in bg.get("groups") or []:
            if g.get("chatId") and g.get("name"):
                out.setdefault(norm_chat(g["chatId"]), str(g["name"]))
    except Exception:
        pass
    return out


def db_stats(store: BackfillStore, chat: str, start_ms: int, end_ms: int) -> dict:
    path = store._db_path(chat)
    if not path.is_file():
        return {"exists": False}
    conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=30)
    try:
        tot, mn, mx = conn.execute("SELECT COUNT(*), MIN(ts_ms), MAX(ts_ms) FROM messages").fetchone()
        w, wmn, wmx = conn.execute(
            "SELECT COUNT(*), MIN(ts_ms), MAX(ts_ms) FROM messages WHERE ts_ms >= ? AND ts_ms <= ?",
            (start_ms, end_ms),
        ).fetchone()
    finally:
        conn.close()
    cov = store.coverage_for(chat)
    gaps = store.gaps_for_window(chat, start_ms, end_ms)
    return {
        "exists": True,
        "total": tot,
        "earliest": fmt(mn),
        "latest": fmt(mx),
        "inWindow": w,
        "inWindowEarliest": fmt(wmn),
        "inWindowLatest": fmt(wmx),
        "coverage": [[fmt(a), fmt(b)] for a, b in (cov.get("ranges") or [])],
        "windowGaps": [[fmt(a), fmt(b)] for a, b in gaps],
    }


def merge_live(store: BackfillStore, chat: str, start_ms: int, end_ms: int) -> dict:
    if not LIVE_DB.is_file():
        return {"liveDb": False}
    conn = sqlite3.connect(f"file:{LIVE_DB}?mode=ro", uri=True, timeout=30)
    try:
        rows = conn.execute(
            "SELECT message_id, at_iso, sender, text FROM telegram_live_messages WHERE chat_id = ?",
            (chat,),
        ).fetchall()
    finally:
        conn.close()
    seen = added = 0
    for mid, at_iso, sender, text in rows:
        try:
            dt = datetime.fromisoformat(str(at_iso).replace("Z", "+00:00"))
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=timezone.utc)
        except ValueError:
            continue
        ts = _ms(dt)
        if ts < start_ms or ts > end_ms:
            continue
        text = (text or "").strip()
        if not text or not mid:
            continue
        seen += 1
        if store.upsert_message(chat, int(mid), ts, str(sender or ""), text):
            added += 1
    return {"liveInWindow": seen, "liveAdded": added}


async def fetch_range(client, chat: str, store: BackfillStore, g_start_ms: int, g_end_ms: int, limit: int, stats: FetchStats) -> bool:
    """拉取 [g_start_ms, g_end_ms] 的文本消息入库。返回是否完整拉完（未被 limit 截断）。"""
    from message_format import sender_display

    gap_start = datetime.fromtimestamp(g_start_ms / 1000, tz=timezone.utc)
    # offset_date 取严格更晚的消息为起点，向更早方向遍历；+1s 避免边界漏掉
    offset_dt = datetime.fromtimestamp(g_end_ms / 1000, tz=timezone.utc) + timedelta(seconds=1)
    fetched = 0
    stats.telethon_calls += 1
    async for message in client.iter_messages(int(chat), offset_date=offset_dt):
        if not message or not getattr(message, "date", None):
            continue
        mdt = message.date
        if mdt.tzinfo is None:
            mdt = mdt.replace(tzinfo=timezone.utc)
        if mdt < gap_start:
            break
        ts = _ms(mdt)
        if ts < g_start_ms or ts > g_end_ms:
            continue
        text = (message.message or "").strip()
        if not text:
            continue
        mid = int(message.id)
        if store.has_message(chat, mid):
            stats.skipped_existing += 1
            continue
        sender = await sender_display(client, message)
        if store.upsert_message(chat, mid, ts, sender, text):
            stats.fetched_new += 1
            fetched += 1
        else:
            stats.skipped_existing += 1
        if fetched >= limit:
            return False
    return True


async def run(args, chats: list[str], start: datetime, end: datetime) -> dict:
    store = BackfillStore()
    names = channel_names()
    start_ms, end_ms = _ms(start), _ms(end)
    report = {
        "start": fmt(start_ms),
        "end": fmt(end_ms),
        "tz": "Asia/Shanghai",
        "session": None,
        "channels": [],
    }
    before = {c: db_stats(store, c, start_ms, end_ms) for c in chats}

    client = None
    if not args.status and not args.live_only:
        os.environ["TELEGRAM_SESSION_NAME"] = args.session
        from session import create_and_start_client

        report["session"] = args.session
        client, _ = await create_and_start_client()

    try:
        for chat in chats:
            row = {"chatId": chat, "name": names.get(chat, ""), "before": before[chat]}
            if not args.status:
                if not args.no_live or args.live_only:
                    row["live"] = merge_live(store, chat, start_ms, end_ms)
                if client is not None:
                    stats = FetchStats()
                    gaps = [(start_ms, end_ms)] if args.refetch else store.gaps_for_window(chat, start_ms, end_ms)
                    stats.gaps = len(gaps)
                    complete = True
                    err = None
                    for gs, ge in gaps:
                        from telethon.errors import FloodWaitError

                        for attempt in range(3):
                            try:
                                ok = await fetch_range(client, chat, store, gs, ge, args.limit, stats)
                                complete = complete and ok
                                break
                            except FloodWaitError as e:
                                log(f"[fetch] {chat} FloodWait {e.seconds}s")
                                if e.seconds > 300 or attempt == 2:
                                    err = f"FloodWait {e.seconds}s"
                                    break
                                await asyncio.sleep(e.seconds + 1)
                            except Exception as e:  # noqa: BLE001
                                err = f"{type(e).__name__}: {e}"
                                break
                        if err:
                            complete = False
                            break
                    if complete:
                        store.add_coverage_range(chat, start_ms, end_ms)
                    row["fetch"] = {
                        "gaps": stats.gaps,
                        "added": stats.fetched_new,
                        "skippedExisting": stats.skipped_existing,
                        "complete": complete,
                        "error": err,
                    }
                    log(f"[fetch] {names.get(chat, chat)} {chat}: +{stats.fetched_new} new, complete={complete} err={err}")
                row["after"] = db_stats(store, chat, start_ms, end_ms)
            report["channels"].append(row)
    finally:
        if client is not None:
            await client.disconnect()
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="按频道+时间段拉取 Telegram 消息写入回填消息库（不建卡）")
    ap.add_argument("--chat-ids", default="", help="逗号分隔 chatId")
    ap.add_argument("--place-an-order", action="store_true", help="使用 channel_profiles.json 的 placeAnOrder")
    ap.add_argument("--start", default="", help="开始时间（Asia/Shanghai）")
    ap.add_argument("--end", default="now", help="结束时间（Asia/Shanghai），默认 now")
    ap.add_argument("--days", type=float, default=0, help="未给 --start 时，start = end - days")
    ap.add_argument("--refetch", action="store_true", help="忽略 coverage，整段重拉（去重入库）")
    ap.add_argument("--limit", type=int, default=20000)
    ap.add_argument("--session", default=DEFAULT_SESSION)
    ap.add_argument("--no-live", action="store_true", help="不合并实时库")
    ap.add_argument("--merge-live", dest="live_only", action="store_true", help="只合并实时库，不连 Telegram")
    ap.add_argument("--status", action="store_true", help="只读本地统计")
    args = ap.parse_args()

    chats = [norm_chat(x) for x in args.chat_ids.split(",") if x.strip()]
    if args.place_an_order:
        for c in place_an_order_ids():
            if c not in chats:
                chats.append(c)
    if not chats:
        ap.error("请用 --chat-ids 或 --place-an-order 指定频道")
    end = parse_time(args.end or "now", is_end=True)
    if args.start:
        start = parse_time(args.start, is_end=False)
    elif args.days > 0:
        start = end - timedelta(days=args.days)
    else:
        ap.error("请给 --start 或 --days")
    if start > end:
        ap.error("start 晚于 end")
    rep = asyncio.run(run(args, chats, start, end))
    print(json.dumps(rep, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

