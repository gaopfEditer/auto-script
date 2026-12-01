import assert from "node:assert/strict";
import { test } from "node:test";
import {
  resolveCopyTradeSymbol,
  shortCoinLabel,
} from "./binance-copy-trade-symbol.js";
import { cardToHistoryRow } from "./binance-copy-sig-sync.js";

test("resolveCopyTradeSymbol prefers copy_round_legs.symbol", () => {
  const card = {
    author: "Eth孙满仓",
    tweet_id: "leg-1",
    signal: {
      direction: "long",
      copy_settlement: { status: "open", side: "long" },
      copy_round_legs: { symbol: "HYPEUSDT", open_entry_px: 12.3 },
    },
  };
  const { symbol, coin } = resolveCopyTradeSymbol(card);
  assert.equal(symbol, "HYPEUSDT");
  assert.equal(coin, "HYPE");
  const row = cardToHistoryRow(card);
  assert.equal(row.coin, "HYPE");
  assert.equal(row.symbol, "HYPEUSDT");
});

test("resolveCopyTradeSymbol parses headline from text when fields empty", () => {
  const card = {
    text: "【开仓】ETH 做多 · 入场 3500",
    signal: {
      direction: "long",
      copy_settlement: { status: "open", side: "long" },
    },
  };
  const { coin } = resolveCopyTradeSymbol(card);
  assert.equal(coin, "ETH");
});

test("shortCoinLabel strips USDT suffix", () => {
  assert.equal(shortCoinLabel({ coin: "BTCUSDT" }), "BTC");
  assert.equal(shortCoinLabel({ symbol: "KAVAUSDT" }), "KAVA");
  assert.equal(shortCoinLabel({}), "–");
});