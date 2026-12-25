"""轻量研究回测：信号 → 下一根开盘入场 → 止损/止盈/超时出场。"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

import pandas as pd

from oi_mornitor.backtest_trade_config import OI_BT_FEE_PCT, OI_BT_SLIPPAGE_PCT
from strategy_research_lab.backtest.splits import TimeSplit, segment_for_index

Side = Literal["long", "short"]


@dataclass
class Signal:
    bar_idx: int
    side: Side
    strategy_id: str
    reason: str = ""
    stop_price: float | None = None
    take_profit_price: float | None = None
    max_hold_bars: int = 48


@dataclass
class TradeRecord:
    strategy_id: str
    symbol: str
    interval: str
    side: Side
    signal_bar: int
    entry_bar: int
    exit_bar: int | None
    entry_time: int
    exit_time: int | None
    entry_price: float
    exit_price: float | None
    gross_pnl_pct: float = 0.0
    net_pnl_pct: float = 0.0
    mfe_pct: float = 0.0
    mae_pct: float = 0.0
    exit_reason: str = ""
    segment: str = "train"
    meta: dict[str, Any] = field(default_factory=dict)


@dataclass
class ResearchBacktestEngine:
    fee_pct_per_side: float = OI_BT_FEE_PCT
    slip_pct_per_side: float = OI_BT_SLIPPAGE_PCT
    warmup: int = 60

    def run(
        self,
        df: pd.DataFrame,
        signals: list[Signal],
        *,
        symbol: str,
        interval: str,
        split: TimeSplit,
    ) -> list[TradeRecord]:
        if df is None or df.empty:
            return []
        open_ = df["open"].astype(float).to_numpy()
        high = df["high"].astype(float).to_numpy()
        low = df["low"].astype(float).to_numpy()
        close = df["close"].astype(float).to_numpy()
        ts = df["open_time"].astype("int64").to_numpy()
        if ts.size and ts[0] < 1_000_000_000_000:
            ts = ts * 1000

        sorted_sigs = sorted(signals, key=lambda s: s.bar_idx)
        trades: list[TradeRecord] = []
        open_pos: TradeRecord | None = None
        sig_i = 0
        round_trip_cost = 2 * (self.fee_pct_per_side + self.slip_pct_per_side)

        for i in range(self.warmup, len(df) - 1):
            # 管理持仓
            if open_pos is not None and open_pos.exit_bar is None:
                tr = open_pos
                eb = tr.entry_bar
                mfe = tr.mfe_pct
                mae = tr.mae_pct
                if tr.side == "long":
                    mfe = max(mfe, (float(np_max(high, eb, i)) - tr.entry_price) / tr.entry_price * 100)
                    mae = min(mae, (float(np_min(low, eb, i)) - tr.entry_price) / tr.entry_price * 100)
                else:
                    mfe = max(mfe, (tr.entry_price - float(np_min(low, eb, i))) / tr.entry_price * 100)
                    mae = min(mae, (tr.entry_price - float(np_max(high, eb, i))) / tr.entry_price * 100)
                tr.mfe_pct = mfe
                tr.mae_pct = mae
                exit_px, reason = self._check_exit(
                    tr, i, open_, high, low, close,
                )
                if exit_px is not None:
                    tr.exit_bar = i
                    tr.exit_time = int(ts[i])
                    tr.exit_price = exit_px
                    tr.exit_reason = reason
                    gross = pnl_pct(tr.side, tr.entry_price, exit_px)
                    tr.gross_pnl_pct = gross
                    tr.net_pnl_pct = gross - round_trip_cost
                    trades.append(tr)
                    open_pos = None

            while sig_i < len(sorted_sigs) and sorted_sigs[sig_i].bar_idx < i:
                sig_i += 1
            if open_pos is not None:
                continue
            if sig_i >= len(sorted_sigs) or sorted_sigs[sig_i].bar_idx != i:
                continue
            sig = sorted_sigs[sig_i]
            sig_i += 1
            entry_bar = i + 1
            if entry_bar >= len(df):
                continue
            entry_px = float(open_[entry_bar]) * (1 + self.slip_pct_per_side / 100.0 * (1 if sig.side == "long" else -1))
            tr = TradeRecord(
                strategy_id=sig.strategy_id,
                symbol=symbol,
                interval=interval,
                side=sig.side,
                signal_bar=i,
                entry_bar=entry_bar,
                exit_bar=None,
                entry_time=int(ts[entry_bar]),
                exit_time=None,
                entry_price=entry_px,
                exit_price=None,
                segment=segment_for_index(i, split),
                meta={"reason": sig.reason, "max_hold_bars": sig.max_hold_bars},
            )
            if sig.stop_price is not None:
                tr.meta["stop_price"] = sig.stop_price
            if sig.take_profit_price is not None:
                tr.meta["take_profit_price"] = sig.take_profit_price
            open_pos = tr

        if open_pos is not None and open_pos.exit_bar is None:
            i = len(df) - 1
            exit_px = float(close[i])
            open_pos.exit_bar = i
            open_pos.exit_time = int(ts[i])
            open_pos.exit_price = exit_px
            open_pos.exit_reason = "data_end"
            gross = pnl_pct(open_pos.side, open_pos.entry_price, exit_px)
            open_pos.gross_pnl_pct = gross
            open_pos.net_pnl_pct = gross - round_trip_cost
            trades.append(open_pos)
        return trades

    def _check_exit(
        self,
        tr: TradeRecord,
        i: int,
        open_: Any,
        high: Any,
        low: Any,
        close: Any,
    ) -> tuple[float | None, str]:
        stop = tr.meta.get("stop_price")
        tp = tr.meta.get("take_profit_price")
        max_hold = int(tr.meta.get("max_hold_bars") or 48)
        bars_held = i - tr.entry_bar
        h, l, c = float(high[i]), float(low[i]), float(close[i])
        if tr.side == "long":
            if stop is not None and l <= float(stop):
                return float(stop), "stop_loss"
            if tp is not None and h >= float(tp):
                return float(tp), "take_profit"
        else:
            if stop is not None and h >= float(stop):
                return float(stop), "stop_loss"
            if tp is not None and l <= float(tp):
                return float(tp), "take_profit"
        if bars_held >= max_hold:
            return c, "max_hold"
        return None, ""


def pnl_pct(side: Side, entry: float, exit_: float) -> float:
    if entry <= 0:
        return 0.0
    if side == "long":
        return (exit_ - entry) / entry * 100.0
    return (entry - exit_) / entry * 100.0


def np_max(high, start: int, end: int) -> float:
    import numpy as np

    return float(np.max(high[start : end + 1]))


def np_min(low, start: int, end: int) -> float:
    import numpy as np

    return float(np.min(low[start : end + 1]))