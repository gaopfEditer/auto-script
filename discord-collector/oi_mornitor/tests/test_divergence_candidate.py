"""背离候选：仅已收盘 K 线、失效与确认时间线。"""
from __future__ import annotations

import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from oi_mornitor.hourly_divergence_push.format import (
    format_candidate_line,
    format_event_line,
    format_push_body,
)
from oi_mornitor.hourly_divergence_push.signals_store import (
    load_signals,
    reconcile_lifecycle_after_scan,
)
from oi_mornitor.strategy.divergence_strategy import (
    Candle,
    DivergenceEvent,
    PIVOT_RIGHT,
    candidate_pivot_broken,
    scan_divergence_candidates,
)

BJ = ZoneInfo("Asia/Shanghai")
H_MS = 3_600_000


def _bar(open_s: int, high: float, low: float | None = None, close: float | None = None) -> Candle:
    low = low if low is not None else high * 0.99
    close = close if close is not None else high * 0.995
    open_ms = open_s * 1000
    return Candle(
        time=open_s,
        open=close,
        high=high,
        low=low,
        close=close,
        volume=1_000.0,
        close_time_ms=open_ms + H_MS - 1,
    )


def _ramp_series(n: int, base_s: int, *, peak_idx: tuple[int, float], peak_idx2: tuple[int, float]) -> list[Candle]:
    """两段抬高高点；中段缓慢抬升 close 使 RSI(后峰) < RSI(前峰)。"""
    out: list[Candle] = []
    for i in range(n):
        open_s = base_s + i * 3600
        h = 100.0 + i * 0.02
        if i == peak_idx[0]:
            h = peak_idx[1]
        if i == peak_idx2[0]:
            h = peak_idx2[1]
        drift = 100.0 + i * 0.15
        if i >= peak_idx[0]:
            drift += 0.5
        if i >= peak_idx2[0]:
            drift += 1.0
        out.append(_bar(open_s, h, low=drift - 2, close=drift - 0.5))
    return out


class CandidatePivotBrokenTests(unittest.TestCase):
    def test_higher_high_invalidates_top_candidate(self) -> None:
        highs = [100.0] * 12
        highs[5] = 110.0
        highs[7] = 115.0
        candles = [_bar(1_000 + i * 3600, highs[i]) for i in range(12)]
        self.assertFalse(candidate_pivot_broken(candles, pivot_i=5, side="top", through=6))
        self.assertTrue(candidate_pivot_broken(candles, pivot_i=5, side="top", through=7))


class Btc1hTimelineDocTests(unittest.TestCase):
    """BTC 1h 顶背离：拐点 09:00 开盘 → 候选约 09:59 → 确认约 12:59。"""

    def test_hour_offsets(self) -> None:
        pivot_open = datetime(2026, 12, 29, 9, 0, tzinfo=BJ)
        pivot_open_s = int(pivot_open.timestamp())
        pivot_close_ms = pivot_open_s * 1000 + H_MS - 1
        confirm_bar_open_s = pivot_open_s + PIVOT_RIGHT * 3600
        confirm_close_ms = confirm_bar_open_s * 1000 + H_MS - 1
        cand_bj = datetime.fromtimestamp(pivot_close_ms / 1000, tz=BJ)
        conf_bj = datetime.fromtimestamp(confirm_close_ms / 1000, tz=BJ)
        self.assertEqual(cand_bj.hour, 9)
        self.assertEqual(cand_bj.minute, 59)
        self.assertEqual(conf_bj.hour, 12)
        self.assertEqual(conf_bj.minute, 59)


class ScanCandidateVsConfirmedTests(unittest.TestCase):
    def test_candidate_emits_with_only_closed_bars(self) -> None:
        base_s = int(datetime(2026, 1, 1, 0, 0, tzinfo=BJ).timestamp())
        candles = _ramp_series(90, base_s, peak_idx=(40, 150.0), peak_idx2=(55, 160.0))
        pivot_i = 55
        early_ms = candles[pivot_i].close_time_ms
        early = scan_divergence_candidates(candles[: pivot_i + 1], interval="1h", now_ms=early_ms)
        self.assertTrue(early, "仅用到 pivot 收盘为止的 K 线也应能产出候选")
        for ev in early:
            self.assertLessEqual(ev.confirm_close_ms, early_ms or 0)


class FormatPushTests(unittest.TestCase):
    def test_confirmed_only_unchanged_shape(self) -> None:
        ev = DivergenceEvent(
            side="top",
            pivot_open_time_s=1_700_000_000,
            confirm_close_ms=1_700_003_600_000,
            pivot_price=1.0,
            entry_price=1.0,
            indicators=("RSI",),
            environment="震荡",
            is_strong=False,
            is_counter=False,
        )
        body = format_push_body("窗口", [("BTCUSDT", "1h", ev, None)])
        self.assertIn("本小时新确认背离", body)
        self.assertIn("真-已确认", body)
        self.assertIn("真-顶背离", body)
        self.assertIn("拐点开盘（北京）", body)
        self.assertIn("确认时间（北京）", body)
        self.assertNotIn("尚未确认", body)

    def test_confirmed_line_has_pivot_and_confirm(self) -> None:
        pivot_s = int(datetime(2026, 12, 29, 9, 0, tzinfo=BJ).timestamp())
        ev = DivergenceEvent(
            side="top",
            pivot_open_time_s=pivot_s,
            confirm_close_ms=pivot_s * 1000 + 12 * H_MS + H_MS - 1,
            pivot_price=1.0,
            entry_price=1.0,
            indicators=("RSI",),
            environment="震荡",
            is_strong=False,
            is_counter=False,
        )
        line = format_event_line("BTCUSDT", "1h", ev)
        self.assertIn("真-已确认", line)
        self.assertIn("真-顶背离", line)
        self.assertIn("2026-12-29 09:00", line)
        self.assertIn("确认时间（北京）", line)

    def test_candidate_line_marked(self) -> None:
        ev = DivergenceEvent(
            side="top",
            pivot_open_time_s=1_700_000_000,
            confirm_close_ms=1_700_000_000 * 1000 + H_MS,
            pivot_price=1.0,
            entry_price=1.0,
            indicators=("RSI",),
            environment="震荡",
            is_strong=False,
            is_counter=False,
        )
        line = format_candidate_line("BTCUSDT", "1h", ev)
        self.assertIn("伪-候选", line)
        self.assertIn("伪-顶背离", line)
        self.assertIn("拐点开盘（北京）", line)
        self.assertIn("候选出现（北京）", line)
        self.assertIn("尚未确认", line)


class ReconcileLifecycleTests(unittest.TestCase):
    def test_promote_candidate_to_confirmed(self) -> None:
        base_s = int(datetime(2026, 1, 1, 0, 0, tzinfo=BJ).timestamp())
        candles = _ramp_series(90, base_s, peak_idx=(40, 150.0), peak_idx2=(55, 160.0))
        pivot_s = candles[55].time
        confirm_ms = candles[58].close_time_ms or 0
        ev = DivergenceEvent(
            side="top",
            pivot_open_time_s=pivot_s,
            confirm_close_ms=confirm_ms,
            pivot_price=160.0,
            entry_price=150.0,
            indicators=("RSI", "OBV"),
            environment="震荡",
            is_strong=False,
            is_counter=False,
        )
        key = ev.event_key("BTCUSDT", "1h")

        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "signals.json"
            path.write_text(
                f'{{"version":2,"records":{{"{key}":{{'
                f'"key":"{key}","symbol":"BTCUSDT","interval":"1h","side":"top",'
                f'"lifecycle":"candidate","pivot_open_time_s":{pivot_s},'
                f'"candidate_time_bj":"2026-01-01 10:00:00","created_at_ms":1}}}}}}',
                encoding="utf-8",
            )
            reconcile_lifecycle_after_scan(
                symbol="BTCUSDT",
                interval="1h",
                candles=candles[:59],
                confirmed=[ev],
                path=path,
                now_ms=confirm_ms,
            )
            rec = load_signals(path)["records"][key]
            self.assertEqual(rec["lifecycle"], "confirmed")
            self.assertEqual(rec["candidate_time_bj"], "2026-01-01 10:00:00")
            self.assertIsNotNone(rec.get("confirm_time_bj"))
            self.assertIsNotNone(rec.get("pivot_time_bj"))