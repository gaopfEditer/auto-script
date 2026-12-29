"""背离战法：与图表 `divergenceStrategyMarkers.ts` 同口径（摆动点 + 多指标常规背离）。"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, Sequence

from oi_mornitor.exchange_sources import _INTERVAL_MS as INTERVAL_MS

PIVOT_LEFT = 4
PIVOT_RIGHT = 3
MIN_GAP = 5
MAX_GAP = 60

IndName = Literal["RSI", "OBV", "MACD", "MACD 面积", "量价"]
IND_ORDER: tuple[IndName, ...] = ("RSI", "OBV", "MACD", "MACD 面积", "量价")

Side = Literal["top", "bottom"]
Env = Literal["上涨环境", "下跌环境", "震荡"]


@dataclass(frozen=True)
class Candle:
    time: int  # 开盘时间（秒）
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0
    close_time_ms: int | None = None  # 币安 closeTime（毫秒），可选


@dataclass(frozen=True)
class DivergenceEvent:
    side: Side
    pivot_open_time_s: int
    confirm_close_ms: int
    pivot_price: float
    entry_price: float
    indicators: tuple[str, ...]
    environment: Env
    is_strong: bool
    is_counter: bool

    def event_key(self, symbol: str, interval: str) -> str:
        sym = symbol.strip().upper()
        iv = interval.strip().lower()
        return f"{sym}|{iv}|{self.side}|{self.pivot_open_time_s}"

    @property
    def direction_zh(self) -> str:
        return "顶背离" if self.side == "top" else "底背离"

    @property
    def tags_zh(self) -> list[str]:
        tags: list[str] = []
        if self.is_strong:
            tags.append("强")
        if self.is_counter:
            tags.append("逆")
        return tags


def closed_through_index(
    candles: Sequence[Candle],
    *,
    interval: str,
    now_ms: int | None = None,
) -> int:
    """最近一根已收盘 K 的下标（末棒未走完则退一格）。"""
    if not candles:
        return -1
    step = INTERVAL_MS.get(interval.strip().lower(), 0)
    idx = len(candles) - 1
    if step > 0 and now_ms is not None:
        open_ms = int(candles[idx].time) * 1000
        if open_ms + step > now_ms and idx > 0:
            idx -= 1
    return idx


def _ema_series(values: list[float], span: int) -> list[float]:
    out = [0.0] * len(values)
    if not values:
        return out
    k = 2 / (span + 1)
    prev = values[0]
    out[0] = prev
    for i in range(1, len(values)):
        prev = values[i] * k + prev * (1 - k)
        out[i] = prev
    return out


def _rsi_series(closes: list[float], period: int = 14) -> list[float | None]:
    out: list[float | None] = [None] * len(closes)
    if len(closes) <= period:
        return out
    gain = 0.0
    loss = 0.0
    for i in range(1, period + 1):
        d = closes[i] - closes[i - 1]
        if d >= 0:
            gain += d
        else:
            loss -= d
    avg_gain = gain / period
    avg_loss = loss / period
    out[period] = 100.0 if avg_loss == 0 else 100.0 - 100.0 / (1.0 + avg_gain / avg_loss)
    for i in range(period + 1, len(closes)):
        d = closes[i] - closes[i - 1]
        g = d if d > 0 else 0.0
        l = -d if d < 0 else 0.0
        avg_gain = (avg_gain * (period - 1) + g) / period
        avg_loss = (avg_loss * (period - 1) + l) / period
        out[i] = 100.0 if avg_loss == 0 else 100.0 - 100.0 / (1.0 + avg_gain / avg_loss)
    return out


def _obv_series(closes: list[float], volumes: list[float]) -> list[float]:
    out = [0.0] * len(closes)
    for i in range(1, len(closes)):
        v = volumes[i] or 0.0
        if closes[i] > closes[i - 1]:
            out[i] = out[i - 1] + v
        elif closes[i] < closes[i - 1]:
            out[i] = out[i - 1] - v
        else:
            out[i] = out[i - 1]
    return out


def _macd_dif_hist(closes: list[float]) -> tuple[list[float], list[float]]:
    e12 = _ema_series(closes, 12)
    e26 = _ema_series(closes, 26)
    dif = [e12[i] - e26[i] for i in range(len(closes))]
    dea = _ema_series(dif, 9)
    hist = [dif[i] - dea[i] for i in range(len(closes))]
    return dif, hist


def _macd_area_at(hist: list[float], i: int) -> float:
    if i < 0 or i >= len(hist):
        return 0.0
    sign = 1 if hist[i] >= 0 else -1
    total = 0.0
    for j in range(i, -1, -1):
        s = 1 if hist[j] >= 0 else -1
        if hist[j] != 0 and s != sign:
            break
        total += hist[j]
    return total


def _pivot_bar_close_ms(candles: Sequence[Candle], pivot_i: int, interval: str) -> int:
    c = candles[pivot_i]
    if c.close_time_ms is not None:
        return int(c.close_time_ms)
    step = INTERVAL_MS.get(interval.strip().lower(), 0)
    return int(c.time) * 1000 + step


def _left_pivot_highs(highs: list[float], through: int) -> list[int]:
    """左侧 PIVOT_LEFT 已满足的摆动高点；不要求右侧确认。"""
    out: list[int] = []
    last = min(through, len(highs) - 1)
    for i in range(PIVOT_LEFT, last + 1):
        ok = True
        for j in range(i - PIVOT_LEFT, i):
            if highs[j] >= highs[i]:
                ok = False
                break
        if ok:
            out.append(i)
    return out


def _left_pivot_lows(lows: list[float], through: int) -> list[int]:
    out: list[int] = []
    last = min(through, len(lows) - 1)
    for i in range(PIVOT_LEFT, last + 1):
        ok = True
        for j in range(i - PIVOT_LEFT, i):
            if lows[j] <= lows[i]:
                ok = False
                break
        if ok:
            out.append(i)
    return out


def candidate_pivot_broken(
    candles: Sequence[Candle],
    *,
    pivot_i: int,
    side: Side,
    through: int,
) -> bool:
    """右侧已收盘 K 线是否打破候选拐点（未确认前即失效）。"""
    if through <= pivot_i:
        return False
    highs = [c.high for c in candles]
    lows = [c.low for c in candles]
    for j in range(pivot_i + 1, through + 1):
        if side == "top" and highs[j] > highs[pivot_i]:
            return True
        if side == "bottom" and lows[j] < lows[pivot_i]:
            return True
    return False


def _pivot_highs(highs: list[float], through: int) -> list[int]:
    out: list[int] = []
    last = min(through, len(highs) - 1)
    for i in range(PIVOT_LEFT, last + 1):
        if i + PIVOT_RIGHT > last:
            break
        ok = True
        for j in range(i - PIVOT_LEFT, i):
            if highs[j] >= highs[i]:
                ok = False
                break
        if not ok:
            continue
        for j in range(i + 1, i + PIVOT_RIGHT + 1):
            if highs[j] > highs[i]:
                ok = False
                break
        if ok:
            out.append(i)
    return out


def _pivot_lows(lows: list[float], through: int) -> list[int]:
    out: list[int] = []
    last = min(through, len(lows) - 1)
    for i in range(PIVOT_LEFT, last + 1):
        if i + PIVOT_RIGHT > last:
            break
        ok = True
        for j in range(i - PIVOT_LEFT, i):
            if lows[j] <= lows[i]:
                ok = False
                break
        if not ok:
            continue
        for j in range(i + 1, i + PIVOT_RIGHT + 1):
            if lows[j] < lows[i]:
                ok = False
                break
        if ok:
            out.append(i)
    return out


def _prev_pivot(pivots: list[int], idx: int) -> int | None:
    try:
        at = pivots.index(idx)
    except ValueError:
        return None
    if at <= 0:
        return None
    for k in range(at - 1, -1, -1):
        gap = idx - pivots[k]
        if gap < MIN_GAP:
            continue
        if gap > MAX_GAP:
            return None
        return pivots[k]
    return None


def _environment_at(ema_fast: list[float], ema_slow: list[float], i: int) -> Env:
    back = max(0, i - 5)
    fast = ema_fast[i]
    slow = ema_slow[i]
    rising = ema_fast[i] > ema_fast[back]
    falling = ema_fast[i] < ema_fast[back]
    if fast > slow and rising:
        return "上涨环境"
    if fast < slow and falling:
        return "下跌环境"
    return "震荡"


def _confirm_close_ms(candles: Sequence[Candle], pivot_i: int, interval: str) -> int:
    ci = pivot_i + PIVOT_RIGHT
    if ci >= len(candles):
        step = INTERVAL_MS.get(interval.strip().lower(), 0)
        open_ms = int(candles[pivot_i].time) * 1000
        return open_ms + step * (PIVOT_RIGHT + 1)
    c = candles[ci]
    if c.close_time_ms is not None:
        return int(c.close_time_ms)
    step = INTERVAL_MS.get(interval.strip().lower(), 0)
    return int(c.time) * 1000 + step


def scan_divergence_events(
    candles: Sequence[Candle],
    *,
    interval: str,
    now_ms: int | None = None,
) -> list[DivergenceEvent]:
    """
    扫描已确认背离触发。摆动点右侧 PIVOT_RIGHT 根收盘后才视为确认；
    确认时刻 = 第 pivot_i + PIVOT_RIGHT 根 K 的收盘时间。
    """
    through = closed_through_index(candles, interval=interval, now_ms=now_ms)
    if through < PIVOT_LEFT + PIVOT_RIGHT + MIN_GAP:
        return []

    highs = [c.high for c in candles]
    lows = [c.low for c in candles]
    closes = [c.close for c in candles]
    volumes = [c.volume or 0.0 for c in candles]
    rsi = _rsi_series(closes, 14)
    obv = _obv_series(closes, volumes)
    dif, hist = _macd_dif_hist(closes)
    area = [_macd_area_at(hist, i) for i in range(len(candles))]
    ema_fast = _ema_series(closes, 34)
    ema_slow = _ema_series(closes, 89)
    vol_ok = any(v > 0 for v in volumes)

    def indicators_at(i: int) -> dict[IndName, float | None]:
        return {
            "RSI": rsi[i],
            "OBV": obv[i],
            "MACD": dif[i],
            "MACD 面积": area[i],
            "量价": volumes[i] if vol_ok else None,
        }

    events: list[DivergenceEvent] = []

    def maybe_emit(i: int, side: Side, regular: list[IndName]) -> None:
        if not regular:
            return
        if through < i + PIVOT_RIGHT:
            return
        env = _environment_at(ema_fast, ema_slow, i)
        n = len(regular)
        is_strong = n >= 3
        is_counter = (side == "bottom" and env == "下跌环境") or (side == "top" and env == "上涨环境")
        ci = i + PIVOT_RIGHT
        entry = candles[ci].close if ci < len(candles) else candles[through].close
        pivot_price = candles[i].high if side == "top" else candles[i].low
        events.append(
            DivergenceEvent(
                side=side,
                pivot_open_time_s=int(candles[i].time),
                confirm_close_ms=_confirm_close_ms(candles, i, interval),
                pivot_price=float(pivot_price),
                entry_price=float(entry),
                indicators=tuple(regular),
                environment=env,
                is_strong=is_strong,
                is_counter=is_counter,
            )
        )

    for i in _pivot_highs(highs, through):
        p = _prev_pivot(_pivot_highs(highs, through), i)
        if p is None:
            continue
        now_ind = indicators_at(i)
        prev_ind = indicators_at(p)
        regular: list[IndName] = []
        if highs[i] > highs[p]:
            for name in IND_ORDER:
                a, b = now_ind[name], prev_ind[name]
                if a is None or b is None:
                    continue
                if a < b:
                    regular.append(name)
        maybe_emit(i, "top", regular)

    lows_p = _pivot_lows(lows, through)
    for i in lows_p:
        p = _prev_pivot(lows_p, i)
        if p is None:
            continue
        now_ind = indicators_at(i)
        prev_ind = indicators_at(p)
        regular = []
        if lows[i] < lows[p]:
            for name in IND_ORDER:
                a, b = now_ind[name], prev_ind[name]
                if a is None or b is None:
                    continue
                if a > b:
                    regular.append(name)
        maybe_emit(i, "bottom", regular)

    return events


def scan_divergence_candidates(
    candles: Sequence[Candle],
    *,
    interval: str,
    now_ms: int | None = None,
) -> list[DivergenceEvent]:
    """
    候选背离：拐点 K 线收盘且左侧 4 根满足时即可判定指标背离；
    尚未经历右侧 3 根收盘确认，且后续可能被更高的 high / 更低的 low 否定。
    confirm_close_ms 此处为拐点 K 线收盘时刻（非最终确认时刻）。
    """
    through = closed_through_index(candles, interval=interval, now_ms=now_ms)
    if through < PIVOT_LEFT + MIN_GAP:
        return []

    highs = [c.high for c in candles]
    lows = [c.low for c in candles]
    closes = [c.close for c in candles]
    volumes = [c.volume or 0.0 for c in candles]
    rsi = _rsi_series(closes, 14)
    obv = _obv_series(closes, volumes)
    dif, hist = _macd_dif_hist(closes)
    area = [_macd_area_at(hist, i) for i in range(len(candles))]
    ema_fast = _ema_series(closes, 34)
    ema_slow = _ema_series(closes, 89)
    vol_ok = any(v > 0 for v in volumes)

    def indicators_at(i: int) -> dict[IndName, float | None]:
        return {
            "RSI": rsi[i],
            "OBV": obv[i],
            "MACD": dif[i],
            "MACD 面积": area[i],
            "量价": volumes[i] if vol_ok else None,
        }

    events: list[DivergenceEvent] = []

    def maybe_emit_candidate(i: int, side: Side, regular: list[IndName]) -> None:
        if not regular:
            return
        if candidate_pivot_broken(candles, pivot_i=i, side=side, through=through):
            return
        if through >= i + PIVOT_RIGHT:
            return
        env = _environment_at(ema_fast, ema_slow, i)
        n = len(regular)
        is_strong = n >= 3
        is_counter = (side == "bottom" and env == "下跌环境") or (side == "top" and env == "上涨环境")
        entry = candles[through].close
        pivot_price = candles[i].high if side == "top" else candles[i].low
        events.append(
            DivergenceEvent(
                side=side,
                pivot_open_time_s=int(candles[i].time),
                confirm_close_ms=_pivot_bar_close_ms(candles, i, interval),
                pivot_price=float(pivot_price),
                entry_price=float(entry),
                indicators=tuple(regular),
                environment=env,
                is_strong=is_strong,
                is_counter=is_counter,
            )
        )

    left_highs = _left_pivot_highs(highs, through)
    for i in left_highs:
        p = _prev_pivot(left_highs, i)
        if p is None:
            continue
        now_ind = indicators_at(i)
        prev_ind = indicators_at(p)
        regular: list[IndName] = []
        if highs[i] > highs[p]:
            for name in IND_ORDER:
                a, b = now_ind[name], prev_ind[name]
                if a is None or b is None:
                    continue
                if a < b:
                    regular.append(name)
        maybe_emit_candidate(i, "top", regular)

    left_lows = _left_pivot_lows(lows, through)
    for i in left_lows:
        p = _prev_pivot(left_lows, i)
        if p is None:
            continue
        now_ind = indicators_at(i)
        prev_ind = indicators_at(p)
        regular = []
        if lows[i] < lows[p]:
            for name in IND_ORDER:
                a, b = now_ind[name], prev_ind[name]
                if a is None or b is None:
                    continue
                if a > b:
                    regular.append(name)
        maybe_emit_candidate(i, "bottom", regular)

    return events


def candles_from_kline_rows(rows: list[list]) -> list[Candle]:
    out: list[Candle] = []
    for row in rows:
        if len(row) < 6:
            continue
        out.append(
            Candle(
                time=int(row[0]) // 1000,
                open=float(row[1]),
                high=float(row[2]),
                low=float(row[3]),
                close=float(row[4]),
                volume=float(row[5]),
                close_time_ms=int(row[6]) if len(row) > 6 else None,
            )
        )
    return out