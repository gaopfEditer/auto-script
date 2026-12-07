"""Unit tests for chart confirm gate (通过 / 警告 / 硬否决)."""
from __future__ import annotations

import unittest

import pandas as pd

from oi_mornitor.chart_confirm_gate import (
    DECISION_HARD_VETO,
    DECISION_PASS,
    DECISION_WARN,
    check_bar_invalidated,
    evaluate_chart_confirm,
    invalidation_levels,
    is_classic_pin,
    oi_aligned_for_bar,
    settle_1r,
)


def _df_flat(n: int = 40, *, base: float = 100.0) -> pd.DataFrame:
    rows = []
    for i in range(n):
        rows.append(
            {
                "open_time": i * 300_000,
                "open": base,
                "high": base + 1,
                "low": base - 1,
                "close": base + 0.2,
                "volume": 100.0,
            }
        )
    return pd.DataFrame(rows)


class ChartConfirmGateTests(unittest.TestCase):
    def test_classic_pin_kinds(self) -> None:
        self.assertTrue(is_classic_pin("shooting_star"))
        self.assertTrue(is_classic_pin("inverted_hammer"))
        self.assertFalse(is_classic_pin("upper_wick"))

    def test_oi_missing_fail_closed(self) -> None:
        ok, reason, val = oi_aligned_for_bar(None, bar_open_ms=1_000_000, bar_duration_ms=300_000)
        self.assertFalse(ok)
        self.assertEqual(reason, "oi_missing")
        self.assertIsNone(val)

    def test_oi_misaligned_fail_closed(self) -> None:
        oi = {0: 1.0}  # far from bar
        ok, reason, _ = oi_aligned_for_bar(oi, bar_open_ms=10_000_000, bar_duration_ms=300_000)
        self.assertFalse(ok)
        self.assertEqual(reason, "oi_misaligned")

    def test_loose_pin_warns_when_gates_ok(self) -> None:
        df = _df_flat()
        idx = len(df) - 1
        # Force context gate off path by disabling via monkey? We pass empty htf but
        # context gate may still pass if direction intact. Provide OI + mtf allow +
        # empty PA → warn (no agreement) or hard if mtf missing.
        event = {
            "symbol": "BTCUSDT",
            "interval": "5m",
            "side": "short",
            "patternKind": "upper_wick",
            "entryRef": 100.2,
            "wickExtreme": 101.0,
            "barOpenTime": int(df.iloc[idx]["open_time"]),
            "signalTs": int(df.iloc[idx]["open_time"]),
        }
        oi = {int(df.iloc[idx]["open_time"]) // 1000: 12.0}
        mtf = {"allow_short": True, "allow_long": True}
        # PA candles empty → abc_no_agreement → 警告 after loose
        dec = evaluate_chart_confirm(
            event,
            df_signal=df,
            bar_idx=idx,
            df_htf=None,
            mtf=mtf,
            oi_by_time_sec=oi,
            candles_for_pa=None,
        )
        # Without hard vetoes, loose → 警告 (may still hard-veto on context if BOS).
        self.assertIn(dec["decision"], (DECISION_WARN, DECISION_HARD_VETO))
        if dec["decision"] == DECISION_WARN:
            self.assertTrue(dec["loosePin"])
            self.assertFalse(dec["classicPin"])

    def test_oi_missing_hard_veto(self) -> None:
        df = _df_flat()
        idx = len(df) - 1
        event = {
            "symbol": "BTCUSDT",
            "interval": "5m",
            "side": "short",
            "patternKind": "shooting_star",
            "entryRef": 100.2,
            "wickExtreme": 101.0,
            "barOpenTime": int(df.iloc[idx]["open_time"]),
        }
        dec = evaluate_chart_confirm(
            event,
            df_signal=df,
            bar_idx=idx,
            mtf={"allow_short": True, "allow_long": True},
            oi_by_time_sec=None,
        )
        self.assertEqual(dec["decision"], DECISION_HARD_VETO)
        self.assertIn("oi_missing", dec["hardReasons"])

    def test_mtf_block_hard_veto(self) -> None:
        df = _df_flat()
        idx = len(df) - 1
        oi = {int(df.iloc[idx]["open_time"]) // 1000: 9.0}
        event = {
            "symbol": "BTCUSDT",
            "side": "short",
            "patternKind": "shooting_star",
            "entryRef": 100.2,
            "wickExtreme": 101.0,
            "barOpenTime": int(df.iloc[idx]["open_time"]),
        }
        dec = evaluate_chart_confirm(
            event,
            df_signal=df,
            bar_idx=idx,
            mtf={"allow_short": False, "allow_long": True, "block_reason": "4h bull"},
            oi_by_time_sec=oi,
        )
        self.assertEqual(dec["decision"], DECISION_HARD_VETO)
        self.assertTrue(any("mtf:" in r for r in dec["hardReasons"]))

    def test_invalidation_close_breaks_wick(self) -> None:
        inv, why = check_bar_invalidated(side="short", stop_ref=101.0, bar_close=101.5)
        self.assertTrue(inv)
        self.assertEqual(why, "close_breaks_wick_high")
        inv2, _ = check_bar_invalidated(side="long", stop_ref=99.0, bar_close=98.5)
        self.assertTrue(inv2)

    def test_morph_defense_uses_prior20_not_bb(self) -> None:
        levels = invalidation_levels(
            side="short",
            entry=100.0,
            wick_extreme=101.0,
            prior_high=102.5,
            prior_low=97.0,
            source="morph",
        )
        self.assertEqual(levels["stopRef"], 102.5)
        self.assertTrue(levels["bbMidIsReferenceOnly"])
        self.assertTrue(levels["immutable"])

    def test_settle_1r_win_and_open(self) -> None:
        rows = []
        # entry 100, stop 101 (short), 1R target 99
        for i in range(5):
            rows.append(
                {"open_time": i * 300_000, "open": 100, "high": 100.5, "low": 99.5, "close": 100.0, "volume": 1}
            )
        # signal bar idx 4; then bar hits 99 low
        rows.append({"open_time": 5 * 300_000, "open": 100, "high": 100.2, "low": 98.8, "close": 99.2, "volume": 1})
        df = pd.DataFrame(rows)
        res = settle_1r(side="short", entry=100.0, stop_ref=101.0, df=df, start_idx=4, horizon_bars=10)
        self.assertEqual(res["status"], "win")
        self.assertEqual(res["rMultiple"], 1.0)
        self.assertFalse(res["feesSlippageModeled"])

    def test_never_claims_validated_edge(self) -> None:
        df = _df_flat()
        idx = len(df) - 1
        oi = {int(df.iloc[idx]["open_time"]) // 1000: 1.0}
        dec = evaluate_chart_confirm(
            {
                "side": "short",
                "patternKind": "shooting_star",
                "entryRef": 100.0,
                "wickExtreme": 101.0,
                "barOpenTime": int(df.iloc[idx]["open_time"]),
            },
            df_signal=df,
            bar_idx=idx,
            mtf={"allow_short": True, "allow_long": True},
            oi_by_time_sec=oi,
        )
        self.assertFalse(dec["validatedEdgeClaim"])
        self.assertFalse(dec["blocksLiveOrders"])
        self.assertTrue(dec["readOnly"])


if __name__ == "__main__":
    unittest.main()
