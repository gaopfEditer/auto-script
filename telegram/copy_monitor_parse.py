"""Telegram 实盘监控群（老恶魔 / Peney 等）：开仓/加仓/减仓/平仓解析；跳过持仓快照与广告。"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from datetime import datetime, timezone, timedelta
from typing import Literal

EventKind = Literal["open", "add", "reduce", "skip"]

_SKIP_MARKERS = (
    "当前全部持仓",
    "实盘更新",
    "总浮动收益",
    "✅点击",
    "订阅其它大神",
    "欧易币安绑定",
)

_B = r"[【\[]?"


def _strip(t: str) -> str:
    return (t or "").replace("\r\n", "\n").strip()


def _match_line(text: str, pat: re.Pattern[str]) -> str:
    m = pat.search(text)
    return m.group(1).strip() if m else ""


_RE_COIN = re.compile(rf"{_B}币种[】\]]?[：:]\s*([A-Za-z0-9]+)\s*永续", re.I)
_RE_COIN_DOT = re.compile(
    r"(?:加仓|平仓)\s*[·\.]\s*([A-Za-z0-9]+(?:USDT|USDC|USD1)?)\s*永续",
    re.I,
)
_RE_COIN_DOT_SHORT = re.compile(
    r"加仓\s*[·\.]\s*([A-Za-z0-9]+(?:USDT|USDC|USD1)?)\s*[·\.]",
    re.I,
)
_RE_DIR = re.compile(rf"{_B}方向[】\]]?[：:]\s*.*?(做多|做空)", re.I)
_RE_DIR_DOT = re.compile(r"永续\s*[·\.]\s*(?:平)?(做多|做空|多|空)", re.I)
_RE_OP_TIME = re.compile(
    rf"{_B}操作时间[】\]]?[：:]\s*(\d{{4}}-\d{{2}}-\d{{2}}\s+\d{{1,2}}:\d{{2}}(?::\d{{2}})?)",
    re.I,
)
_RE_BJ_TIME = re.compile(r"(\d{4}/\d{2}/\d{2}\s+\d{1,2}:\d{2}:\d{2})（北京时间）")
_RE_ENTRY = re.compile(rf"{_B}开仓均价[】\]]?[：:]\s*([\d,.]+)\s*USDT?", re.I)
_RE_ADD_PX = re.compile(rf"{_B}加仓价格[】\]]?[：:]\s*([\d,.]+)\s*USDT?", re.I)
_RE_ADD_AVG = re.compile(rf"{_B}本次加仓均价[】\]]?[：:\s]*([\d,.]+)", re.I)
_RE_POS_AVG = re.compile(rf"{_B}加仓后持仓均价[】\]]?[：:\s]*([\d,.]+)", re.I)
_RE_HOLD_AVG = re.compile(rf"{_B}持仓均价[】\]]?[：:\s]*([\d,.]+)", re.I)
_RE_CLOSE_PX = re.compile(
    rf"{_B}平仓(?:均价|价格)[】\]]?[：:]\s*([\d,.]+)\s*USDT?",
    re.I,
)
_RE_CLOSE_AVG = re.compile(rf"{_B}本次平仓均价[】\]]?[：:\s]*([\d,.]+)", re.I)
_RE_PRE_CLOSE = re.compile(rf"{_B}平仓前持仓均价[】\]]?[：:\s]*([\d,.]+)", re.I)
_RE_QTY_ADD = re.compile(rf"{_B}加仓数量[】\]]?[：:]\s*([\d,.]+)", re.I)
_RE_QTY_CLOSE = re.compile(rf"{_B}平仓数量[】\]]?[：:]\s*([\d,.]+)", re.I)
_RE_COIN_COMPACT = re.compile(r"币种[：:]\s*([A-Za-z0-9]+)", re.I)
_RE_DIR_COMPACT = re.compile(r"方向[：:]\s*(做多|做空)", re.I)
_RE_FILL_AVG = re.compile(r"成交均价[：:]\s*([\d,.]+)", re.I)


def _float(raw: str) -> float:
    try:
        return float(str(raw or "").replace(",", "").strip())
    except (TypeError, ValueError):
        return 0.0


def _parse_local_dt(raw: str) -> datetime | None:
    sh = timezone(timedelta(hours=8))
    for fmt in (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y/%m/%d %H:%M:%S",
        "%Y/%m/%d %H:%M",
    ):
        try:
            dt = datetime.strptime(raw.strip(), fmt)
            return dt.replace(tzinfo=sh).astimezone(timezone.utc)
        except ValueError:
            continue
    return None


def parse_op_time(text: str, *, now: datetime | None = None) -> datetime | None:
    raw = _match_line(text, _RE_OP_TIME) or _match_line(text, _RE_BJ_TIME)
    if not raw:
        return None
    return _parse_local_dt(raw)


def _detect_kind(text: str) -> EventKind:
    t = _strip(text)
    if not t or len(t) < 20:
        return "skip"
    if re.search(r"注意[，,]?\s*新开仓|大佬新开仓|新开仓了", t):
        return "open"
    if (
        "大佬加仓" in t
        or "加仓了" in t
        or re.search(r"加仓\s*[·\.]", t)
        or re.search(r"📈\s*加仓", t)
    ):
        return "add"
    if (
        "大佬减仓" in t
        or "减仓了" in t
        or "平仓数量" in t
        or re.search(r"平仓\s*[·\.]", t)
        or re.search(r"📉\s*减仓", t)
    ):
        return "reduce"
    if "开仓均价" in t and (_RE_CLOSE_PX.search(t) or _RE_CLOSE_AVG.search(t)):
        return "reduce"
    for mark in _SKIP_MARKERS:
        if mark in t:
            return "skip"
    return "skip"


def _extract_symbol(body: str) -> str:
    coin = _match_line(body, _RE_COIN).upper()
    if not coin:
        coin = _match_line(body, _RE_COIN_DOT).upper()
    if not coin:
        coin = _match_line(body, _RE_COIN_DOT_SHORT).upper()
    if not coin:
        coin = _match_line(body, _RE_COIN_COMPACT).upper()
    coin = coin.replace("PERP", "")
    if not coin:
        return ""
    if coin.endswith(("USDT", "USDC", "USD1")):
        return coin
    return f"{coin}USDT"


def _extract_direction(body: str) -> str:
    dir_m = _match_line(body, _RE_DIR) or _match_line(body, _RE_DIR_COMPACT)
    if not dir_m:
        dot = _match_line(body, _RE_DIR_DOT)
        if dot in ("多", "做多"):
            dir_m = "做多"
        elif dot in ("空", "做空"):
            dir_m = "做空"
    if not dir_m:
        if "🟥" in body or "平空" in body or "· 空" in body:
            dir_m = "做空"
        elif "🟩" in body or "平多" in body or "· 多" in body:
            dir_m = "做多"
    if "空" in dir_m:
        return "做空"
    if "多" in dir_m:
        return "做多"
    return ""


@dataclass(frozen=True)
class CopyMonitorEvent:
    kind: EventKind
    symbol: str
    direction: str  # 做多 | 做空
    entry_px: float
    exit_px: float
    op_at: datetime | None
    qty: float
    content_id: str
    lead_id: str
    raw_action: str


def lead_id_from_chat(chat_id: int) -> str:
    s = str(int(chat_id))
    if s.startswith("-100"):
        return f"tg_{s[4:]}"
    return f"tg_{s.lstrip('-')}"


def content_id_for(lead_id: str, text: str, *, msg_id: int | None = None) -> str:
    base = f"{lead_id}|{msg_id or ''}|{text[:240]}"
    return hashlib.sha1(base.encode("utf-8", errors="replace")).hexdigest()[:20]


def parse_copy_monitor_text(
    text: str,
    *,
    lead_id: str,
    msg_id: int | None = None,
    now: datetime | None = None,
) -> CopyMonitorEvent | None:
    body = _strip(text)
    kind = _detect_kind(body)
    if kind == "skip":
        return None

    sym = _extract_symbol(body)
    if not sym:
        return None

    direction = _extract_direction(body)
    if not direction:
        return None

    entry_px = _float(_match_line(body, _RE_ENTRY))
    exit_px = _float(_match_line(body, _RE_CLOSE_PX))
    if exit_px <= 0:
        exit_px = _float(_match_line(body, _RE_CLOSE_AVG))

    if kind in ("open", "add"):
        if entry_px <= 0:
            entry_px = _float(_match_line(body, _RE_ADD_PX))
        if entry_px <= 0:
            entry_px = _float(_match_line(body, _RE_ADD_AVG))
        if entry_px <= 0:
            entry_px = _float(_match_line(body, _RE_POS_AVG))
        if entry_px <= 0:
            entry_px = _float(_match_line(body, _RE_HOLD_AVG))
        if entry_px <= 0:
            entry_px = _float(_match_line(body, _RE_FILL_AVG))

    if kind == "reduce" and entry_px <= 0:
        entry_px = _float(_match_line(body, _RE_PRE_CLOSE))
    if kind == "reduce" and exit_px <= 0:
        exit_px = _float(_match_line(body, _RE_FILL_AVG))

    op_at = parse_op_time(body, now=now)

    qty = 0.0
    if kind == "add":
        qty = _float(_match_line(body, _RE_QTY_ADD))
    elif kind == "reduce":
        qty = _float(_match_line(body, _RE_QTY_CLOSE))

    cid = content_id_for(lead_id, body, msg_id=msg_id)
    raw_action = {
        "open": "新开仓",
        "add": "加仓",
        "reduce": "减仓",
    }.get(kind, kind)

    return CopyMonitorEvent(
        kind=kind,
        symbol=sym,
        direction=direction,
        entry_px=entry_px,
        exit_px=exit_px,
        op_at=op_at,
        qty=qty,
        content_id=cid,
        lead_id=lead_id,
        raw_action=raw_action,
    )