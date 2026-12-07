"""listen / 回溯：copy_monitor 群消息 → operate 带单卡片。"""

from __future__ import annotations

import hashlib
from datetime import datetime, timezone

from copy_monitor_operate import upsert_copy_monitor_events
from copy_monitor_parse import (
    lead_id_from_chat,
    parse_copy_monitor_text,
)
from signal_pipeline_log import log_pipeline
from ui_feed_pusher import get_profile_meta
from trade_signal_detect import is_spam_or_recap_message, strip_promotional_lines


class CopyMonitorPusher:
    def __init__(self) -> None:
        self._seen_digests: set[str] = set()
        self._open_keys: set[tuple[str, str]] = set()

    def _body_digest(self, text: str) -> str:
        return hashlib.sha256(text.encode("utf-8")).hexdigest()[:20]

    def on_message(
        self,
        chat_id: int,
        *,
        msg_id: int,
        sender: str,
        text: str,
        title: str,
    ) -> dict[str, int] | None:
        body = strip_promotional_lines((text or "").strip())
        if not body:
            return None
        profile = get_profile_meta(chat_id, fallback_title=title or str(chat_id))
        if not profile.get("copy_monitor"):
            return None
        profile_name = str(profile.get("name") or title or chat_id)
        if is_spam_or_recap_message(body):
            return None
        # 监控群整群都是带单流，不用 only_names / main 发言人过滤

        dg = self._body_digest(body)
        if dg in self._seen_digests:
            return None

        lead_id = str(profile.get("copy_lead_id") or lead_id_from_chat(chat_id)).strip()
        ev = parse_copy_monitor_text(body, lead_id=lead_id, msg_id=msg_id)
        if ev is None:
            log_pipeline(
                "skip",
                chat_id=chat_id,
                msg_id=msg_id,
                sender=sender,
                reason="copy_monitor 未识别",
                body=body[:200],
            )
            return None

        stats = upsert_copy_monitor_events(
            [ev],
            lead_name=profile_name,
            position_tracker=self._open_keys,
        )
        self._seen_digests.add(dg)
        log_pipeline(
            "copy_monitor",
            chat_id=chat_id,
            msg_id=msg_id,
            sender=sender,
            kind=ev.kind,
            symbol=ev.symbol,
            synced=stats.get("synced"),
            body=body[:200],
        )
        return stats