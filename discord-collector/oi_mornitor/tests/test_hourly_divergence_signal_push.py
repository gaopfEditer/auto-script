"""整点背离推送：时间窗、去重、无信号不发送。"""
from __future__ import annotations

import unittest
from datetime import datetime
from unittest import mock
from zoneinfo import ZoneInfo

from oi_mornitor.hourly_divergence_push.schedule import (
    confirm_in_window,
    push_allowed_at_hour_end,
    reporting_hour_window,
)
from oi_mornitor.hourly_divergence_push.state import mark_sent, was_sent
from oi_mornitor.hourly_divergence_push.webhook import post_webhook
from oi_mornitor.strategy.divergence_strategy import DivergenceEvent

BJ = ZoneInfo("Asia/Shanghai")


class ScheduleTests(unittest.TestCase):
    def test_push_allowed_hours(self) -> None:
        for h in (6, 12, 23, 0, 1, 2):
            dt = datetime(2026, 1, 1, h, 5, tzinfo=BJ)
            self.assertTrue(push_allowed_at_hour_end(dt), f"h={h}")
        for h in (3, 4, 5):
            dt = datetime(2026, 1, 1, h, 5, tzinfo=BJ)
            self.assertFalse(push_allowed_at_hour_end(dt), f"h={h}")

    def test_reporting_window(self) -> None:
        now = datetime(2026, 6, 1, 10, 7, tzinfo=BJ)
        start, end = reporting_hour_window(now)
        self.assertEqual(start, datetime(2026, 6, 1, 9, 0, tzinfo=BJ))
        self.assertEqual(end, datetime(2026, 6, 1, 10, 0, tzinfo=BJ))

    def test_confirm_in_window_exclusive_start(self) -> None:
        start = datetime(2026, 6, 1, 9, 0, tzinfo=BJ)
        end = datetime(2026, 6, 1, 10, 0, tzinfo=BJ)
        start_ms = int(start.timestamp() * 1000)
        end_ms = int(end.timestamp() * 1000)
        self.assertFalse(confirm_in_window(start_ms, start, end))
        self.assertTrue(confirm_in_window(start_ms + 1, start, end))
        self.assertTrue(confirm_in_window(end_ms, start, end))


class DedupTests(unittest.TestCase):
    def test_state_mark_sent(self) -> None:
        st = {"sent_keys": []}
        key = "BTCUSDT|15m|top|1700000000"
        self.assertFalse(was_sent(key, st))
        mark_sent([key], st)
        self.assertTrue(was_sent(key, st))


class NoSignalNoPostTests(unittest.IsolatedAsyncioTestCase):
    async def test_outside_schedule_no_post(self) -> None:
        from oi_mornitor.hourly_divergence_push import runner

        quiet = datetime(2026, 1, 1, 4, 3, tzinfo=BJ)
        with mock.patch.object(
            runner, "collect_hourly_events", new=mock.AsyncMock(return_value=([], [], quiet, quiet, False))
        ):
            with mock.patch("oi_mornitor.hourly_divergence_push.webhook.post_webhook") as post:
                res = await runner.run_push_once(dry_run=False, now_bj=quiet)
        self.assertEqual(res["skipped"], "outside_push_schedule")
        post.assert_not_called()

    async def test_empty_items_no_post(self) -> None:
        from oi_mornitor.hourly_divergence_push import runner

        now = datetime(2026, 1, 1, 10, 3, tzinfo=BJ)
        start = datetime(2026, 1, 1, 9, 0, tzinfo=BJ)
        end = datetime(2026, 1, 1, 10, 0, tzinfo=BJ)
        with mock.patch.object(
            runner,
            "collect_hourly_events",
            new=mock.AsyncMock(return_value=([], [], start, end, True)),
        ):
            with mock.patch("oi_mornitor.hourly_divergence_push.webhook.post_webhook") as post:
                res = await runner.run_push_once(dry_run=False, now_bj=now)
        self.assertEqual(res["skipped"], "no_new_signals")
        post.assert_not_called()

    async def test_dedup_skips_sent(self) -> None:
        from oi_mornitor.hourly_divergence_push.runner import _events_in_window

        ev = DivergenceEvent(
            side="bottom",
            pivot_open_time_s=1_700_000_000,
            confirm_close_ms=1_700_003_600_000,
            pivot_price=100.0,
            entry_price=101.0,
            indicators=("RSI",),
            environment="震荡",
            is_strong=False,
            is_counter=False,
        )
        start = datetime(2026, 1, 1, 9, 0, tzinfo=BJ)
        end = datetime(2026, 1, 1, 10, 0, tzinfo=BJ)
        st = {"sent_keys": [ev.event_key("BTCUSDT", "1h")]}
        out = _events_in_window([ev], start_bj=start, end_bj=end, state=st, symbol="BTCUSDT", interval="1h")
        self.assertEqual(out, [])


class WebhookDryRunTests(unittest.TestCase):
    def test_dry_run_no_http(self) -> None:
        with mock.patch("urllib.request.urlopen") as op:
            post_webhook(url="http://example", secret="x", text="hi", dry_run=True)
            op.assert_not_called()