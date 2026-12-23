"""交易信号过滤单测（闲聊 vs 结构化策略）。"""
from __future__ import annotations

import unittest

from trade_signal_detect import (
    clip_trade_text_to_symbol,
    prune_mismatched_tpsl_lines,
    dedupe_trade_text_lines,
    is_casual_chat_only,
    is_question_or_result_update,
    is_structured_trade_message,
    looks_like_trade_message,
    parse_trade_text,
    refine_trade_text,
    signal_skip_reason,
    strip_embedded_quote,
)

AURA_SIGNAL = """\
币種：ETH/USDT
方向：🚀🚀🚀📈
策略属性：限价
📌进场点：2570—2530
✔️获利目标：2625—2690—2790
❌止损位置：2490"""

AURA_MIXED = """\
【Aura_幣圈策略】
币種：ETH/USDT
方向：🚀🚀🚀📈
策略属性：限价
📌进场点：2570—2530
✔️获利目标：2625—2690—2790
❌止损位置：2490
我好像發現了自己的一個小規律
例如💰 ETH
如果我在9月1日做了多
9月2日平倉盈利200%
稍後發出💰 ETH 做多點位
幣種：ETH/USDT
方向：🚀🚀🚀📈
策略屬性：限價
📌進場點：2570—2530
✔️獲利目標：2625—2690—2790
❌止損位置：2490"""

ASHLEY_CHAT_1 = """\
有時候是，波動大的時候也有TP1，70% 。這塊我沒有固定
有时候是，波動大的时候也有TP1，70% 。這块我沒有固定
但是基本tp1 ,我最少平30%"""

ASHLEY_CHAT_2 = "我一般不會，，因為群裡有兄弟做單，我要看止損情況"

ASHLEY_CHAT_3 = "沒喊，我自己的掛單昨天入場了"

TWITTER_COMPACT = "#uni\n做多"
NINE_CALL_MOVR = "买了点movr，窄止损"
KAI_AXS = "#AXS  多"
ASHLEY_TPSL = "止盈：1.19-1.25-1.35\n止損：1.125"
ASHLEY_MOVE_COMPACT = "MOVE\n做多上車"

ASHLEY_ALGO_LIMIT = (
    "#ALGO 方向空\n"
    "入場價格:0.10685\n"
    "止盈:0.1029-0.09933\n"
    "止損:0.1105"
)


class TradeSignalFilterTest(unittest.TestCase):
    def test_pure_signal_structured(self) -> None:
        self.assertTrue(is_structured_trade_message(AURA_SIGNAL))
        self.assertFalse(is_casual_chat_only(AURA_SIGNAL))
        self.assertTrue(looks_like_trade_message(AURA_SIGNAL))
        sig = parse_trade_text(AURA_SIGNAL)
        self.assertIsNotNone(sig)
        assert sig is not None
        self.assertEqual(sig.symbol, "ETH")
        self.assertEqual(sig.direction, "多")
        self.assertIsNone(signal_skip_reason(sig, AURA_SIGNAL, sender="Aura"))

    def test_mixed_signal_extracts_structure(self) -> None:
        refined = refine_trade_text(AURA_MIXED)
        self.assertIn("ETH", refined)
        self.assertNotIn("规律", refined)
        self.assertTrue(looks_like_trade_message(AURA_MIXED))
        self.assertFalse(is_casual_chat_only(AURA_MIXED))

    def test_ashley_casual_blocked(self) -> None:
        for msg in (ASHLEY_CHAT_1, ASHLEY_CHAT_2, ASHLEY_CHAT_3):
            with self.subTest(msg=msg[:24]):
                self.assertTrue(is_casual_chat_only(msg))
                self.assertFalse(looks_like_trade_message(msg))

    def test_twitter_compact_hash_symbol_direction(self) -> None:
        self.assertTrue(is_structured_trade_message(TWITTER_COMPACT))
        self.assertFalse(is_casual_chat_only(TWITTER_COMPACT))
        self.assertTrue(looks_like_trade_message(TWITTER_COMPACT))
        refined = refine_trade_text(TWITTER_COMPACT)
        self.assertIn("做多", refined)
        sig = parse_trade_text(TWITTER_COMPACT, sender="test")
        self.assertIsNotNone(sig)
        assert sig is not None
        self.assertEqual(sig.symbol, "UNI")
        self.assertEqual(sig.direction, "多")
        self.assertEqual(sig.entry, "市价")
        self.assertIsNone(signal_skip_reason(sig, TWITTER_COMPACT, sender="test"))

    def test_nine_call_casual_buy_long(self) -> None:
        self.assertTrue(looks_like_trade_message(NINE_CALL_MOVR))
        sig = parse_trade_text(NINE_CALL_MOVR, sender="Nine")
        self.assertIsNotNone(sig)
        assert sig is not None
        self.assertEqual(sig.symbol, "MOVR")
        self.assertEqual(sig.direction, "多")

    def test_kai_hash_direction_only(self) -> None:
        self.assertTrue(looks_like_trade_message(KAI_AXS))
        sig = parse_trade_text(KAI_AXS, sender="KAI")
        assert sig is not None
        self.assertEqual(sig.symbol, "AXS")
        self.assertEqual(sig.direction, "多")

    def test_ashley_entry_price_line_kept_in_refine(self) -> None:
        refined = refine_trade_text(ASHLEY_ALGO_LIMIT)
        self.assertIn("0.10685", refined)
        sig = parse_trade_text(ASHLEY_ALGO_LIMIT, sender="Ashley帶你賺U")
        assert sig is not None
        self.assertEqual(sig.symbol, "ALGO")
        self.assertEqual(sig.direction, "空")
        self.assertEqual(sig.entry, "0.10685")

    def test_ashley_tpsl_supplement(self) -> None:
        self.assertTrue(looks_like_trade_message(ASHLEY_TPSL))
        sig = parse_trade_text(ASHLEY_TPSL, sender="Ashley帶你賺U")
        assert sig is not None
        self.assertTrue(sig.has_tpsl)
        self.assertIsNone(signal_skip_reason(sig, ASHLEY_TPSL, sender="Ashley帶你賺U"))

    def test_ashley_move_compact_two_lines(self) -> None:
        refined = refine_trade_text(ASHLEY_MOVE_COMPACT)
        self.assertIn("MOVE", refined)
        self.assertIn("做多", refined)
        self.assertTrue(looks_like_trade_message(ASHLEY_MOVE_COMPACT))
        sig = parse_trade_text(ASHLEY_MOVE_COMPACT, sender="Ashley帶你賺U")
        assert sig is not None
        self.assertEqual(sig.symbol, "MOVE")
        self.assertEqual(sig.direction, "多")
        self.assertIsNone(
            signal_skip_reason(sig, ASHLEY_MOVE_COMPACT, sender="Ashley帶你賺U")
        )

    def test_strip_embedded_quote_reply(self) -> None:
        parent = "#APR 轻仓市价多 0.05551\n止盈：0.6102\n止損：0.661"
        reply = parent + "\n止盈：0.0584-0.062\n止损：0.05317"
        out = strip_embedded_quote(reply, parent)
        self.assertIn("0.0584", out)
        self.assertNotIn("0.6102", out)

    def test_dedupe_trade_text_lines(self) -> None:
        raw = "止盈：0.0584\n止损：0.05317\n止盈：0.0584\n止损：0.05317"
        out = dedupe_trade_text_lines(raw)
        self.assertEqual(out.count("0.0584"), 1)

    def test_nuclear_kaia_invalid_sl_not_used(self) -> None:
        raw = (
            "#KAIA 轻仓市价多 进场：0.02682 Tp2止盈已觸發 可留底倉繼續持有 "
            "止盈：0.0589-0.0548-0.0488 止損：0.0642"
        )
        sig = parse_trade_text(raw)
        assert sig is not None
        self.assertEqual(sig.symbol, "KAIA")
        self.assertIn("0.0488", sig.take_profit)
        self.assertNotIn("0.0642", sig.stop_loss)

    def test_symbol_scoped_sndk_not_other_coin_sl(self) -> None:
        raw = (
            "#SNDK 85.3-85.6轻仓市价多 止盈：87.6-90.6 止损：83.5 "
            "止盈：0.02774—0.02867—0.03043 止損：0.02589"
        )
        sig = parse_trade_text(raw)
        assert sig is not None
        self.assertEqual(sig.symbol, "SNDK")
        self.assertIn("87.6", sig.take_profit)
        self.assertEqual(sig.stop_loss, "83.5")

    def test_question_and_tp_result_not_cards(self) -> None:
        bad = [
            "復聯5明日上綫\n💰 DIS 迪士尼有沒有想法做多",
            "#ICNT  TP1觸發止盈平倉！✅\n收益率：+205.04",
            "#AT 千趴拿下，做TP3，可留小倉格局",
        ]
        for raw in bad:
            self.assertIsNone(parse_trade_text(raw, sender="Ashley"))
            self.assertFalse(looks_like_trade_message(raw))
        ok = "#PONS 輕倉市價空"
        self.assertIsNotNone(parse_trade_text(ok, sender="Ashley"))
        mixed = "#KAIA 轻仓市价多 进场：0.02682 Tp2止盈已觸發 可留底倉繼續持有 止盈：0.0589-0.0548-0.0488 止損：0.0642"
        self.assertIsNotNone(parse_trade_text(mixed))

    def test_prune_drops_foreign_scale_tpsl_same_block(self) -> None:
        raw = (
            "#JUP\n0.1816 轻仓市价多\n止盈：0.1866-0.1939\n止损：0.1748\n"
            "止盈：0.1094-0.1158-0.1268\n止損：0.1008"
        )
        pruned = prune_mismatched_tpsl_lines(raw, "0.1816")
        self.assertIn("0.1866", pruned)
        self.assertNotIn("0.1094", pruned)

    def test_clip_trade_text_drops_section_after_separator(self) -> None:
        raw = (
            "#JUP\n0.1816 轻仓市价多\n止盈：0.1866-0.1939\n止损：0.1748\n"
            "---\n止盈：0.01178—0.01223—0.01352\n止损：0.0106"
        )
        clipped = clip_trade_text_to_symbol(raw, "JUP")
        self.assertIn("0.1866", clipped)
        self.assertNotIn("0.01178", clipped)

    def test_clip_trade_text_drops_quoted_other_symbol(self) -> None:
        raw = (
            "#SNDK\n87.9-87.6轻仓市价多\n止盈：90-93\n止损：85.6\n"
            "#NEAR 市價多 進場：2.2633\n止盈：2.3417—2.4202—2.568\n止損：2.1848"
        )
        clipped = clip_trade_text_to_symbol(raw, "SNDK")
        self.assertIn("#SNDK", clipped)
        self.assertNotIn("NEAR", clipped)
        self.assertNotIn("2.3417", clipped)

    def test_weex_commentary_not_new_signal(self) -> None:
        raw = "weex沒到止損   已經6倍     可惜了"
        self.assertTrue(is_question_or_result_update(raw))
        self.assertFalse(looks_like_trade_message(raw))

    def test_single_letter_hash_o_market_short(self) -> None:
        raw = "#O 市價空 進場：0.2169"
        self.assertTrue(looks_like_trade_message(raw))
        sig = parse_trade_text(raw)
        self.assertIsNotNone(sig)
        assert sig is not None
        self.assertEqual(sig.symbol, "O")
        self.assertEqual(sig.direction, "空")

    def test_chinese_hash_lobster_market_short(self) -> None:
        raw = "#龍蝦 市價空 0.015073"
        self.assertTrue(looks_like_trade_message(raw))
        sig = parse_trade_text(raw)
        self.assertIsNotNone(sig)
        assert sig is not None
        self.assertEqual(sig.symbol, "龍蝦")
        self.assertEqual(sig.direction, "空")


if __name__ == "__main__":
    unittest.main()
