"""copy_monitor 实盘监控群解析用例。"""

from __future__ import annotations

import unittest

from copy_monitor_parse import parse_copy_monitor_text


LEAD = "tg_4301813730"

SAMPLE_OPEN = """
注意，大佬新开仓了
【币种】：ETH永续
【方向】：🟥做空
【开仓均价】：3,450.12 USDT
【操作时间】：2025-11-20 14:32:05
""".strip()

SAMPLE_ADD = """
大佬加仓了
【币种】：ETH永续
【方向】：🟥做空
【加仓价格】：3,420.50 USDT
【加仓数量】：1.25
【开仓均价】：3,435.00 USDT
【操作时间】：2025-11-21 09:15:00
""".strip()

SAMPLE_REDUCE = """
大佬减仓了
【币种】：ETH永续
【方向】：🟥做空
【平仓均价】：3,380.00 USDT
【平仓数量】：0.80
【开仓均价】：3,435.00 USDT
【操作时间】：2025-11-22 18:00:01
""".strip()

SKIP_SNAPSHOT = """
实盘更新 · 当前全部持仓
总浮动收益 +12.3%
""".strip()

SAMPLE_LAOEMO_REDUCE = """
【老恶魔实盘】 📉 大佬减仓了 【币种】：ETHUSDT 永续 【方向】：做空 🟥
【操作时间】：2026-12-03 20:10 【平仓数量】：3000 ETH
【开仓均价】：1714.50 USDT 【平仓价格】：1487.00 USDT
""".strip()

SAMPLE_PENEY_ADD = """
【Penny Nan Ventures Ltd 币安实盘】
📈 加仓 · EVAAUSDT 永续 · 做多
【加仓量】 65.4 EVAA
【本次加仓均价】 3.0322 USDT
2026/11/16 16:29:18（北京时间）
""".strip()

SAMPLE_PENEY_CLOSE = """
🔴 平仓 · EVAAUSDT 永续 · 平多
【平仓量】 690.7 EVAA · 已全部平仓
【本次平仓均价】 3.61150392 USDT
【平仓前持仓均价】 3.19075427 USDT
2026/11/16 18:27:51（北京时间）
""".strip()


class TestCopyMonitorParse(unittest.TestCase):
    def test_open(self) -> None:
        ev = parse_copy_monitor_text(SAMPLE_OPEN, lead_id=LEAD, msg_id=1)
        self.assertIsNotNone(ev)
        assert ev is not None
        self.assertEqual(ev.kind, "open")
        self.assertEqual(ev.symbol, "ETHUSDT")
        self.assertEqual(ev.direction, "做空")
        self.assertAlmostEqual(ev.entry_px, 3450.12)

    def test_add(self) -> None:
        ev = parse_copy_monitor_text(SAMPLE_ADD, lead_id=LEAD, msg_id=2)
        self.assertIsNotNone(ev)
        assert ev is not None
        self.assertEqual(ev.kind, "add")
        self.assertAlmostEqual(ev.entry_px, 3435.0)
        self.assertAlmostEqual(ev.qty, 1.25)

    def test_reduce(self) -> None:
        ev = parse_copy_monitor_text(SAMPLE_REDUCE, lead_id=LEAD, msg_id=3)
        self.assertIsNotNone(ev)
        assert ev is not None
        self.assertEqual(ev.kind, "reduce")
        self.assertAlmostEqual(ev.exit_px, 3380.0)
        self.assertAlmostEqual(ev.qty, 0.8)

    def test_skip_snapshot(self) -> None:
        self.assertIsNone(parse_copy_monitor_text(SKIP_SNAPSHOT, lead_id=LEAD, msg_id=4))

    def test_laoemo_reduce(self) -> None:
        ev = parse_copy_monitor_text(SAMPLE_LAOEMO_REDUCE, lead_id=LEAD, msg_id=10)
        self.assertIsNotNone(ev)
        assert ev is not None
        self.assertEqual(ev.kind, "reduce")
        self.assertAlmostEqual(ev.exit_px, 1487.0)

    def test_peney_add(self) -> None:
        ev = parse_copy_monitor_text(SAMPLE_PENEY_ADD, lead_id="tg_4387143955", msg_id=11)
        self.assertIsNotNone(ev)
        assert ev is not None
        self.assertEqual(ev.kind, "add")
        self.assertEqual(ev.symbol, "EVAAUSDT")

    def test_peney_close(self) -> None:
        ev = parse_copy_monitor_text(SAMPLE_PENEY_CLOSE, lead_id="tg_4387143955", msg_id=12)
        self.assertIsNotNone(ev)
        assert ev is not None
        self.assertEqual(ev.kind, "reduce")
        self.assertAlmostEqual(ev.entry_px, 3.19075427, places=4)


if __name__ == "__main__":
    unittest.main()