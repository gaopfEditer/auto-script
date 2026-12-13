import test from "node:test";
import assert from "node:assert/strict";
import {
  isOperateCopyTradeSignal,
  operateCopyCardToArchiveInput,
} from "./binance-copy-cards-archive-sync.js";

test("isOperateCopyTradeSignal accepts long + coins", () => {
  assert.equal(isOperateCopyTradeSignal({ direction: "long", coins: ["BTC"] }), true);
  assert.equal(isOperateCopyTradeSignal({ direction: "flat", coins: ["BTC"] }), false);
});

test("operateCopyCardToArchiveInput maps messageId and channel", () => {
  const input = operateCopyCardToArchiveInput({
    source_mode: "binance_copy_trading",
    list_id: "binance:copy:5230099962881911809",
    tweet_id: "eba77a262cf30d49",
    author: "IMPERIAL TRADE",
    text: "开多 BTC 入场：65000",
    created_at: "2026-12-10T12:00:00+08:00",
    signal: {
      direction: "long",
      coins: ["BTC"],
      symbol_pair: "BTCUSDT",
      raw_action: "开多",
      entry: "65000",
    },
  });
  assert.ok(input);
  assert.equal(input.messageId, "binance-eba77a262cf30d49");
  assert.equal(input.sourceType, "python-ai-operate:binance");
  assert.equal(input.channelId, "copy_lead_5230099962881911809");
  assert.equal(input.symbol, "BTCUSDT");
  assert.equal(input.injectChannelMessage, false);
});