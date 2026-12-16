import test from "node:test";
import assert from "node:assert/strict";
import { resolveCopyClosePositionAvgFromCard } from "./binance-copy-position-avg.js";
import { mapOperateCopyTradeCard } from "./taskos-live-feed.js";

test("resolveCopyClosePositionAvgFromCard ignores exit-matching values", () => {
  const card = {
    signal: { position_avg_entry_px: 0.53 },
  };
  assert.equal(resolveCopyClosePositionAvgFromCard(card, 0.53), null);
  assert.equal(resolveCopyClosePositionAvgFromCard(card, 0.52), 0.53);
});

test("mapOperateCopyTradeCard maps Sky-like close with upstream position avg", () => {
  const item = mapOperateCopyTradeCard({
    tweet_id: "d10062f62198399962ac",
    source_mode: "binance_copy_trading",
    author: "Sky株式会社",
    list_id: "binance:copy:4532994172262753536",
    created_at: "2025-12-16T07:31:00+08:00",
    signal: {
      coins: ["SUIUSDT"],
      direction: "short",
      raw_action: "平空",
      entry: "0.53",
      copy_settlement: { role: "close" },
      position_avg_entry_px: 1.0285349,
    },
  });
  assert.ok(item);
  assert.equal(item.meta.event, "copy_close");
  assert.equal(item.meta.avgCost, 1.0285349);
  assert.equal(item.meta.avgEntryPx, undefined);
  assert.equal(item.card.close_px, 0.53);
  assert.ok(Math.abs(Number(item.card.yield_pct) - 48.47) < 0.1);
  assert.match(item.card.text, /均价 1\.0285349/);
});