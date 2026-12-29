"""整点背离推送关注清单（合约均为 XXXUSDT）。"""
from __future__ import annotations

_DEFAULT_INTERVALS_MAJOR = ("15m", "1h", "4h", "1d")
_DEFAULT_INTERVALS_MACRO = ("15m", "1h", "4h", "1d")
_US_STOCK_INTERVALS = ("1h", "4h", "1d")

US_STOCK_BASES = (
    "NVDA",
    "AMD",
    "AVGO",
    "MU",
    "SNDK",
    "MRVL",
    "INTC",
    "ANET",
    "QCOM",
    "TXN",
    "PLTR",
    "CRM",
    "NFLX",
    "ORCL",
    "UBER",
    "CRCL",
)

# 不含 GOOG（无效合约）
US_STOCK_SYMBOLS = tuple(f"{b}USDT" for b in US_STOCK_BASES)


def build_scan_jobs() -> list[tuple[str, str]]:
    """(symbol, interval) 全量任务列表。"""
    jobs: list[tuple[str, str]] = []
    for sym in ("BTCUSDT", "ETHUSDT"):
        for iv in _DEFAULT_INTERVALS_MAJOR:
            jobs.append((sym, iv))
    for sym in ("XAUUSDT", "CLUSDT"):
        for iv in _DEFAULT_INTERVALS_MACRO:
            jobs.append((sym, iv))
    for sym in US_STOCK_SYMBOLS:
        for iv in _US_STOCK_INTERVALS:
            jobs.append((sym, iv))
    return jobs