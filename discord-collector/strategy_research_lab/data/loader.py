"""K 线加载：本地 BacktestKlineStore 优先，否则 Binance 公开接口。"""
from __future__ import annotations

import asyncio
import time
from pathlib import Path
from typing import Any

import aiohttp
import pandas as pd

from oi_mornitor.backtest_kline_store import BacktestKlineStore
from oi_mornitor.breakout_detector import klines_to_df
from oi_mornitor.config import FAPI_BASE_URL, HTTP_TIMEOUT_SEC
from oi_mornitor.exchange_sources import fetch_binance_klines_range, fetch_bybit_klines_range


def _ms_now() -> int:
    return int(time.time() * 1000)


async def _fetch_remote(symbol: str, interval: str, start_ms: int, end_ms: int) -> tuple[pd.DataFrame, str]:
    timeout = aiohttp.ClientTimeout(total=HTTP_TIMEOUT_SEC)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        rows = await fetch_binance_klines_range(
            session,
            base_url=FAPI_BASE_URL,
            symbol=symbol,
            interval=interval,
            start_ms=start_ms,
            end_ms=end_ms,
        )
        if rows:
            return klines_to_df(rows), "binance_fapi"
        rows = await fetch_bybit_klines_range(
            session,
            symbol=symbol,
            interval=interval,
            start_ms=start_ms,
            end_ms=end_ms,
        )
        if rows:
            return klines_to_df(rows), "bybit_linear"
    return pd.DataFrame(), "none"


def load_fixture_bars(path: Path) -> pd.DataFrame:
    """可复现合成 OHLCV（仅用于受限网络环境演示）。"""
    import numpy as np

    raw = path.read_text(encoding="utf-8").strip().splitlines()
    if not raw:
        return pd.DataFrame()
    # seed,nbars,interval_hint
    seed_s, nbars_s, _ = raw[0].split(",")
    rng = np.random.default_rng(int(seed_s))
    n = int(nbars_s)
    close = 40000 + np.cumsum(rng.normal(0, 80, n))
    high = close + rng.uniform(20, 120, n)
    low = close - rng.uniform(20, 120, n)
    open_ = close + rng.normal(0, 30, n)
    vol = rng.uniform(500, 3000, n)
    step = 3_600_000
    ts = np.arange(n) * step + 1700000000000
    return pd.DataFrame({
        "open_time": ts.astype("int64"),
        "open": open_,
        "high": high,
        "low": low,
        "close": close,
        "volume": vol,
    })


def load_ohlcv_for_symbol(
    symbol: str,
    interval: str,
    *,
    days: int = 365,
    end_ms: int | None = None,
) -> tuple[pd.DataFrame, dict[str, Any]]:
    end_ms = end_ms or _ms_now()
    start_ms = end_ms - int(days * 86400 * 1000)
    meta: dict[str, Any] = {
        "symbol": symbol.upper(),
        "interval": interval,
        "start_ms": start_ms,
        "end_ms": end_ms,
        "source": None,
    }
    store = BacktestKlineStore()
    try:
        rows = store.load_rows(symbol.upper(), interval, start_ms, end_ms)
        local = klines_to_df(rows) if rows else pd.DataFrame()
    except Exception as exc:  # noqa: BLE001 — 本地库可选
        local = None
        meta["local_error"] = str(exc)
    if local is not None and not local.empty:
        meta["source"] = "backtest_kline_store"
        meta["bars"] = len(local)
        return local.reset_index(drop=True), meta

    df, src = asyncio.run(_fetch_remote(symbol.upper(), interval, start_ms, end_ms))
    meta["source"] = src
    meta["bars"] = len(df)
    if df.empty:
        fixture = (
            Path(__file__).resolve().parents[1]
            / "data"
            / "fixtures"
            / f"{symbol.upper()}_{interval}.fixture"
        )
        if fixture.is_file():
            df = load_fixture_bars(fixture)
            meta["source"] = "synthetic_fixture"
            meta["bars"] = len(df)
            meta["fixture"] = str(fixture)
            meta["warning"] = "restricted_network_or_empty_remote — 使用合成样例，结果仅演示管线"
        else:
            meta["warning"] = "no_data — 可放置 data/fixtures/SYMBOL_interval.fixture 或使用本地 K 线库"
    return df.reset_index(drop=True), meta