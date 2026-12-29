"""扫描关注清单并在时间窗内汇总新确认背离。"""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime
from typing import Any

import aiohttp
import pandas as pd

from oi_mornitor.breakout_detector import klines_to_df
from oi_mornitor.config import FAPI_BASE_URL
from oi_mornitor.hourly_divergence_push.schedule import (
    BJ,
    confirm_in_window,
    push_allowed_at_hour_end,
    reporting_hour_window,
)
from oi_mornitor.hourly_divergence_push.signals_store import (
    DEFAULT_SIGNALS_PATH,
    mark_pushed_keys,
    reconcile_lifecycle_after_scan,
    upsert_events,
)
from oi_mornitor.hourly_divergence_push.state import DEFAULT_STATE_PATH, load_state, mark_sent, save_state, was_sent
from oi_mornitor.hourly_divergence_push.watchlist import build_scan_jobs
from oi_mornitor.pattern_monitor import fetch_pattern_klines_with_source
from oi_mornitor.strategy.divergence_strategy import (
    Candle,
    DivergenceEvent,
    scan_divergence_candidates,
    scan_divergence_events,
)

logger = logging.getLogger(__name__)

_KLINE_LIMIT = 320
_CONCURRENCY = 6


def _atr14(df: pd.DataFrame) -> float | None:
    if df is None or len(df) < 20:
        return None
    high = df["high"].astype(float)
    low = df["low"].astype(float)
    close = df["close"].astype(float)
    prev_close = close.shift(1)
    tr = pd.concat(
        [
            (high - low).abs(),
            (high - prev_close).abs(),
            (low - prev_close).abs(),
        ],
        axis=1,
    ).max(axis=1)
    val = tr.rolling(14).mean().iloc[-1]
    if pd.isna(val):
        return None
    return float(val)


def _drop_unclosed(df: pd.DataFrame, interval: str, *, now_ms: int) -> pd.DataFrame:
    from oi_mornitor.exchange_sources import _INTERVAL_MS

    if df is None or len(df) <= 1:
        return df
    step = _INTERVAL_MS.get(interval)
    if not step:
        return df
    last_open = int(df.iloc[-1]["open_time"])
    if last_open + step > now_ms:
        return df.iloc[:-1].reset_index(drop=True)
    return df


async def _fetch_closed(
    session: aiohttp.ClientSession,
    *,
    base_url: str,
    symbol: str,
    interval: str,
    now_ms: int,
) -> pd.DataFrame | None:
    try:
        rows, _src = await fetch_pattern_klines_with_source(
            session,
            base_url=base_url,
            symbol=symbol,
            interval=interval,
            limit=_KLINE_LIMIT,
        )
    except Exception as exc:
        logger.warning("K线失败 %s %s: %s", symbol, interval, exc)
        return None
    if not rows:
        return None
    df = klines_to_df(rows)
    return _drop_unclosed(df, interval, now_ms=now_ms)


def _candles_from_df(df: pd.DataFrame) -> list[Candle]:
    out: list[Candle] = []
    for row in df.itertuples(index=False):
        out.append(
            Candle(
                time=int(row.open_time // 1000),
                open=float(row.open),
                high=float(row.high),
                low=float(row.low),
                close=float(row.close),
                volume=float(row.volume),
                close_time_ms=int(row.close_time),
            )
        )
    return out


def _events_in_window(
    events: list[DivergenceEvent],
    *,
    start_bj: datetime,
    end_bj: datetime,
    state: dict,
    symbol: str,
    interval: str,
) -> list[DivergenceEvent]:
    out: list[DivergenceEvent] = []
    for ev in events:
        if not confirm_in_window(ev.confirm_close_ms, start_bj, end_bj):
            continue
        key = ev.event_key(symbol, interval)
        if was_sent(key, state):
            continue
        out.append(ev)
    return out


def _candidate_push_key(symbol: str, interval: str, ev: DivergenceEvent) -> str:
    return f"candidate|{ev.event_key(symbol, interval)}"


def _candidates_in_window(
    events: list[DivergenceEvent],
    *,
    start_bj: datetime,
    end_bj: datetime,
    state: dict,
    symbol: str,
    interval: str,
) -> list[DivergenceEvent]:
    out: list[DivergenceEvent] = []
    for ev in events:
        if not confirm_in_window(ev.confirm_close_ms, start_bj, end_bj):
            continue
        key = _candidate_push_key(symbol, interval, ev)
        if was_sent(key, state):
            continue
        out.append(ev)
    return out


async def collect_hourly_events(
    *,
    now_bj: datetime | None = None,
    base_url: str = FAPI_BASE_URL,
    state: dict | None = None,
    signals_path=DEFAULT_SIGNALS_PATH,
    persist_lifecycle: bool = True,
) -> tuple[
    list[tuple[str, str, DivergenceEvent, float | None]],
    list[tuple[str, str, DivergenceEvent, float | None]],
    datetime,
    datetime,
    bool,
]:
    """
    返回 (confirmed_items, candidate_items, window_start, window_end, push_allowed)。
    items 元组: (symbol, interval, event, atr)
    """
    now_bj = now_bj or datetime.now(tz=BJ)
    start_bj, end_bj = reporting_hour_window(now_bj)
    allowed = push_allowed_at_hour_end(end_bj)
    if state is None:
        state = load_state()

    now_ms = int(now_bj.timestamp() * 1000)
    jobs = build_scan_jobs()
    sem = asyncio.Semaphore(_CONCURRENCY)
    collected: list[tuple[str, str, DivergenceEvent, float | None]] = []
    candidate_collected: list[tuple[str, str, DivergenceEvent, float | None]] = []

    async with aiohttp.ClientSession(trust_env=True) as session:

        async def one(sym: str, iv: str) -> None:
            async with sem:
                df = await _fetch_closed(
                    session, base_url=base_url, symbol=sym, interval=iv, now_ms=now_ms
                )
                if df is None or len(df) < 80:
                    return
                candles = _candles_from_df(df)
                atr = _atr14(df)
                events = scan_divergence_events(candles, interval=iv, now_ms=now_ms)
                candidates = scan_divergence_candidates(candles, interval=iv, now_ms=now_ms)
                if persist_lifecycle:
                    reconcile_lifecycle_after_scan(
                        symbol=sym,
                        interval=iv,
                        candles=candles,
                        confirmed=events,
                        path=signals_path,
                        now_ms=now_ms,
                    )
                for ev in _events_in_window(
                    events,
                    start_bj=start_bj,
                    end_bj=end_bj,
                    state=state,
                    symbol=sym,
                    interval=iv,
                ):
                    collected.append((sym, iv, ev, atr))
                for ev in _candidates_in_window(
                    candidates,
                    start_bj=start_bj,
                    end_bj=end_bj,
                    state=state,
                    symbol=sym,
                    interval=iv,
                ):
                    candidate_collected.append((sym, iv, ev, atr))

        await asyncio.gather(*[one(sym, iv) for sym, iv in jobs])

    return collected, candidate_collected, start_bj, end_bj, allowed


def hour_label(start_bj: datetime, end_bj: datetime) -> str:
    fmt = "%m-%d %H:%M"
    return f"{start_bj.strftime(fmt)}～{end_bj.strftime(fmt)}（北京）"


async def run_push_once(
    *,
    dry_run: bool = False,
    state_path=DEFAULT_STATE_PATH,
    signals_path=DEFAULT_SIGNALS_PATH,
    now_bj: datetime | None = None,
    include_candidates_in_push: bool = True,
) -> dict[str, Any]:
    state = load_state(state_path)
    items, candidate_items, start_bj, end_bj, allowed = await collect_hourly_events(
        now_bj=now_bj,
        state=state,
        signals_path=signals_path,
        persist_lifecycle=not dry_run,
    )
    result: dict[str, Any] = {
        "push_allowed": allowed,
        "window_start_bj": start_bj.isoformat(),
        "window_end_bj": end_bj.isoformat(),
        "event_count": len(items),
        "candidate_count": len(candidate_items),
        "pushed": False,
        "skipped": None,
    }
    if items and not dry_run:
        upsert_events(items, path=signals_path, pushed=False)

    if not allowed:
        result["skipped"] = "outside_push_schedule"
        return result
    if not items and not (include_candidates_in_push and candidate_items):
        result["skipped"] = "no_new_signals"
        return result

    from oi_mornitor.hourly_divergence_push.format import format_push_body
    from oi_mornitor.hourly_divergence_push.webhook import (
        load_env_file,
        post_webhook,
        resolve_webhook_secret,
        resolve_webhook_url,
        DEFAULT_ENV,
    )

    load_env_file(DEFAULT_ENV)
    secret = resolve_webhook_secret()
    url = resolve_webhook_url()
    if not secret and not dry_run:
        result["skipped"] = "missing_webhook_secret"
        return result

    push_candidates = candidate_items if include_candidates_in_push else []
    text = format_push_body(hour_label(start_bj, end_bj), items, push_candidates)
    post_webhook(url=url, secret=secret, text=text, dry_run=dry_run)

    keys = [ev.event_key(sym, iv) for sym, iv, ev, _atr in items]
    cand_keys = [_candidate_push_key(sym, iv, ev) for sym, iv, ev, _atr in push_candidates]
    mark_sent(keys + cand_keys, state)
    if not dry_run:
        save_state(state, state_path)
        pushed_at = end_bj.strftime("%Y-%m-%d %H:%M:%S")
        if keys:
            mark_pushed_keys(keys, path=signals_path, pushed_at_bj=pushed_at)
    result["pushed"] = True
    return result