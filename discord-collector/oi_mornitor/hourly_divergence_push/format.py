"""背离推送中文成稿。"""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

from oi_mornitor.hourly_divergence_push.schedule import BJ
from oi_mornitor.strategy.divergence_strategy import DivergenceEvent
from oi_mornitor.strategy.short_term_v1.decision import stop_too_wide
from oi_mornitor.strategy.short_term_v1.tiers import TIER_A_CORE

BJ_FMT = "%Y-%m-%d %H:%M"


def _fmt_bj_ms(ms: int) -> str:
    dt = datetime.fromtimestamp(ms / 1000.0, tz=BJ)
    return dt.strftime(BJ_FMT)


def _display_symbol(symbol: str) -> str:
    s = symbol.strip().upper()
    if s.endswith("USDT"):
        return s[:-4]
    return s


def _tier_for_symbol(symbol: str) -> str:
    base = _display_symbol(symbol)
    if base in TIER_A_CORE:
        return "A"
    return "B"


def _direction_zh_labeled(ev: DivergenceEvent, *, lifecycle: str) -> str:
    base = ev.direction_zh
    if lifecycle == "candidate":
        return f"伪-{base}"
    if lifecycle == "confirmed":
        return f"真-{base}"
    return base


def _stop_note(symbol: str, ev: DivergenceEvent, atr: float | None) -> str | None:
    if ev.side == "top":
        stop = ev.pivot_price * 1.002
    else:
        stop = ev.pivot_price * 0.998
    wide, _ = stop_too_wide(
        entry=ev.entry_price,
        stop=stop,
        atr_15m=atr,
        tier=_tier_for_symbol(symbol),
        per_tier=True,
    )
    if wide:
        return "止损偏宽（结构止损超出档位 ATR 上限）"
    return None


def format_candidate_line(
    symbol: str, interval: str, ev: DivergenceEvent, *, atr: float | None = None
) -> str:
    sym = _display_symbol(symbol)
    ind_txt = "·".join(ev.indicators)
    plus = f" +{len(ev.indicators)}" if len(ev.indicators) >= 2 else ""
    tags = ev.tags_zh
    tag_part = f" 标签：{'、'.join(tags)}" if tags else ""
    env_part = f"环境：{ev.environment}"
    pivot_open = datetime.fromtimestamp(ev.pivot_open_time_s, tz=BJ).strftime(BJ_FMT)
    cand = _fmt_bj_ms(ev.confirm_close_ms)
    dir_zh = _direction_zh_labeled(ev, lifecycle="candidate")
    return (
        f"· 伪-候选 {sym} {interval} {dir_zh}（{ind_txt}{plus}）"
        f" | {env_part}{tag_part} | 拐点开盘（北京）{pivot_open} | 候选出现（北京）{cand}"
        f" | 确认时间：尚未确认（未经右侧3根确认，可能失效）"
    )


def format_event_line(symbol: str, interval: str, ev: DivergenceEvent, *, atr: float | None = None) -> str:
    sym = _display_symbol(symbol)
    ind_txt = "·".join(ev.indicators)
    plus = f" +{len(ev.indicators)}" if len(ev.indicators) >= 2 else ""
    tags = ev.tags_zh
    tag_part = f" 标签：{'、'.join(tags)}" if tags else ""
    env_part = f"环境：{ev.environment}"
    stop = _stop_note(symbol, ev, atr)
    stop_part = f" 备注：{stop}" if stop else ""
    pivot_open = datetime.fromtimestamp(ev.pivot_open_time_s, tz=BJ).strftime(BJ_FMT)
    confirm = _fmt_bj_ms(ev.confirm_close_ms)
    dir_zh = _direction_zh_labeled(ev, lifecycle="confirmed")
    return (
        f"· 真-已确认 {sym} {interval} {dir_zh}（{ind_txt}{plus}）"
        f" | {env_part}{tag_part} | 拐点开盘（北京）{pivot_open} | 确认时间（北京）{confirm}{stop_part}"
    )


def format_push_body(
    hour_label: str,
    items: list[tuple[str, str, DivergenceEvent, float | None]],
    candidate_items: list[tuple[str, str, DivergenceEvent, float | None]] | None = None,
) -> str:
    candidate_items = candidate_items or []
    title = f"【整点背离信号】{hour_label}"
    if items:
        lines = [f"{title} 本小时新确认背离", ""]
        for symbol, interval, ev, atr in sorted(
            items,
            key=lambda x: (x[0], x[1], x[2].confirm_close_ms),
        ):
            lines.append(format_event_line(symbol, interval, ev, atr=atr))
    elif candidate_items:
        lines = [title, ""]
    else:
        lines = [f"{title} 本小时新确认背离", ""]

    if candidate_items:
        if items:
            lines.extend(["", "— 以下为本小时新增候选（未确认）—", ""])
        else:
            lines.extend(["本小时新增背离候选（未确认，可能失效）", ""])
        for symbol, interval, ev, atr in sorted(
            candidate_items,
            key=lambda x: (x[0], x[1], x[2].confirm_close_ms),
        ):
            lines.append(format_candidate_line(symbol, interval, ev, atr=atr))

    lines.extend(["", "（仅背离观察，不含下单指令）"])
    return "\n".join(lines)