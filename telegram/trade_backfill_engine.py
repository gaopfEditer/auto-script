"""
Telegram 群组历史回溯：按时间正序重放消息，复用 TradeCardPusher 与 listen.py 相同的
过滤 / 窗口合并 / #prom / pending / 建卡判定（不实际 POST 卡片 API）。
"""

from __future__ import annotations

import os
import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

BACKFILL_PENDING_TTL = timedelta(minutes=int(os.environ.get("TELEGRAM_BACKFILL_PENDING_TTL_MIN", "30") or "30"))

from cards_client import post_card, signal_to_card_payload
from trade_card_pusher import TradeCardPusher
from trade_signal_detect import (
    is_push_bypass_message,
    is_spam_or_recap_message,
    is_question_or_result_update,
    looks_like_trade_message,
    strip_promotional_lines,
)


MAX_BACKFILL_CARDS = int(os.environ.get("TELEGRAM_BACKFILL_MAX_CARDS", "400") or "400")


@dataclass
class BackfillChatStats:
    message_count: int = 0
    trade_like_count: int = 0
    card_emit_count: int = 0
    symbols: Counter[str] = field(default_factory=Counter)
    samples: list[dict] = field(default_factory=list)
    cards: list[dict] = field(default_factory=list)


class BackfillReplayPusher(TradeCardPusher):
    """与主群建卡同逻辑；_post_card 仅计数、不写 API。"""

    def __init__(self, prior_digests: set[str] | None = None) -> None:
        super().__init__(client=None)
        self.stats = BackfillChatStats()
        self._current_msg_id: int = 0
        if prior_digests:
            self._pushed_digest = set(prior_digests)

    def enabled(self) -> bool:
        return True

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
        if len(self._pushed_digest) > 500:
            self._pushed_digest = set(list(self._pushed_digest)[-250:])

        sym = str(payload.get("symbol") or sig.symbol or "").strip().upper()
        pending_sym = "\u5f85\u8865\u5145"
        if sym and sym not in (pending_sym, "?"):
            self.stats.symbols[sym] += 1
        self.stats.card_emit_count += 1

        preview_src = (raw_body or body_text or "").strip()
        s = " ".join(preview_src.split()) if preview_src else ""
        if len(s) > 160:
            s = s[:159] + "…"
        at_iso = ""
        if signal_at is not None:
            at_iso = signal_at.isoformat()
        direction_norm = str(payload.get("direction") or "").strip().lower()
        entry_val = str(payload.get("entry") or sig.entry or "").strip()
        sl_val = str(payload.get("stopLoss") or sig.stop_loss or "").strip()
        targets_raw = payload.get("targets")
        if not isinstance(targets_raw, list):
            targets_raw = []
        targets_list = [str(x).strip() for x in targets_raw if str(x).strip()]
        card_payload = {
            "symbol": payload.get("symbol") or sym,
            "direction": direction_norm or payload.get("direction"),
            "entry": entry_val or None,
            "stopLoss": sl_val or None,
            "targets": targets_list,
            "signalAt": payload.get("signalAt") or at_iso or None,
            "body": body_text[:800] if body_text else None,
            "channelId": str(payload.get("channelId") or chat_id),
            "sourceRef": payload.get("sourceRef"),
        }
        card_row = {
            "digest": digest,
            "msgId": self._current_msg_id or None,
            "phase": phase,
            "symbol": sym or None,
            "direction": sig.direction or None,
            "directionNorm": direction_norm or None,
            "signalAt": at_iso or None,
            "at": at_iso or None,
            "entry": entry_val or None,
            "stopLoss": sl_val or None,
            "targets": targets_list,
            "preview": s or None,
            "cardPayload": card_payload,
        }
        if len(self.stats.cards) < MAX_BACKFILL_CARDS:
            self.stats.cards.append(card_row)
        if len(self.stats.samples) < 8 and s:
            self.stats.samples.append(
                {
                    "phase": phase,
                    "symbol": sym or None,
                    "direction": sig.direction or None,
                    "at": at_iso,
                    "preview": s,
                }
            )
        return {"card": {"id": self.stats.card_emit_count}}


TELEGRAM_BACKFILL_SOURCE = "telegram_backfill"


class BackfillApiPusher(BackfillReplayPusher):
    """回溯重放并写入 collect:ui 卡片库（source=telegram_backfill，不下单）。"""

    def __init__(
        self,
        prior_digests: set[str] | None = None,
        *,
        dry_run: bool = False,
    ) -> None:
        super().__init__(prior_digests=prior_digests)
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
        if len(self._pushed_digest) > 500:
            self._pushed_digest = set(list(self._pushed_digest)[-250:])

        payload["source"] = TELEGRAM_BACKFILL_SOURCE
        payload["tradePlatforms"] = {"bitget": False, "weex": False}
        note = str(payload.get("note") or "").strip()
        suffix = "回溯建卡·不下单"
        payload["note"] = f"{note} · {suffix}" if note else suffix

        sym = str(payload.get("symbol") or sig.symbol or "").strip().upper()
        pending_sym = "\u5f85\u8865\u5145"
        if sym and sym not in (pending_sym, "?"):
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
            sym_hint = str(payload.get("symbol") or "")
            print(
                f"[backfill-api] post_fail channel={chat_id} symbol={sym_hint} "
                f"ref={payload.get('sourceRef')}: {e}",
                flush=True,
            )
            return False


async def replay_chat_messages(
    pusher: BackfillReplayPusher,
    chat_id: int,
    title: str,
    messages: list[tuple[int, str, str, datetime]],
) -> BackfillChatStats:
    """
    messages: (msg_id, sender, text, at) 按时间从旧到新。
    """
    # 同一币种最近一次开仓时间，用来判断「#RIVER 📉」这类只有币种+方向箭头的跟进
    last_open_at: dict[str, datetime] = {}
    bare_dir = re.compile(r"^\s*[#$]([A-Za-z0-9]{1,15})\s*[📉📈🔽🔼⬆⬇]+\s*$")
    for msg_id, sender, text, at in messages:
        pusher._current_msg_id = int(msg_id)
        bm = bare_dir.match(text or "")
        if bm:
            sym = bm.group(1).upper()
            prev = last_open_at.get(sym)
            at_cmp = at if at.tzinfo is not None else at.replace(tzinfo=timezone.utc)
            if prev is not None:
                if prev.tzinfo is None:
                    prev = prev.replace(tzinfo=timezone.utc)
                # 开仓后 48 小时内、同一币种只有箭头的消息是持仓跟进，不是新开仓
                if timedelta(0) <= at_cmp - prev <= timedelta(hours=48):
                    continue
        # 回放按历史消息时间推进：同一币种+方向的「等待止盈止损」pending 超过合并窗口后清掉，
        # 否则同一币种后续几天的新开仓会被当成「已有开仓 pending」丢掉（实时监听里 pending 随真实时间推移）。
        msg_at = at if at.tzinfo is not None else at.replace(tzinfo=timezone.utc)
        for k, pf in list(pusher._pending.items()):
            sig_at = getattr(pf, "signal_at", None)
            if sig_at is None:
                continue
            if sig_at.tzinfo is None:
                sig_at = sig_at.replace(tzinfo=timezone.utc)
            if msg_at - sig_at > BACKFILL_PENDING_TTL:
                pusher._pending.pop(k, None)
        # 推广行被剥离前先按原文判断止盈回顾/计划类消息（如「#KAI的會員群 昨日止盈展示」）
        if is_question_or_result_update(text or ""):
            continue
        body = strip_promotional_lines((text or "").strip())
        if not body:
            continue
        pusher.stats.message_count += 1
        if is_spam_or_recap_message(body):
            continue
        if looks_like_trade_message(body):
            pusher.stats.trade_like_count += 1
        before = len(pusher.stats.cards)
        await pusher.on_group_message(
            chat_id,
            msg_id=msg_id,
            sender=sender,
            text=text,
            title=title,
            at=at,
        )
        for c in pusher.stats.cards[before:]:
            csym = str(c.get("symbol") or "").strip().upper()
            if csym and c.get("direction"):
                last_open_at[csym] = msg_at
    return pusher.stats
