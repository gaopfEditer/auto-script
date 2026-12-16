import test from "node:test";
import assert from "node:assert/strict";
import {
  adjustHistoricalStockPrice,
  cumulativeSplitDivisorAfterEntry,
} from "./stock-split-adjust.js";
import { priceMovePnlPct } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";

test("SNDK 8:1 split adjusts pre-split entry vs post-split mark", () => {
  const entryMs = Date.parse("2026-11-03T02:44:00.000Z");
  assert.equal(cumulativeSplitDivisorAfterEntry("SNDK", entryMs), 8);
  assert.equal(adjustHistoricalStockPrice("SNDK", 1095, entryMs), 136.875);
  const row = {
    symbol: "SNDK",
    side: "多",
    entry_px: 1095,
    mark_price: 86.23,
    open_time: "2026-11-03T02:44:00.000Z",
    status: "open",
  };
  const pnl = priceMovePnlPct(row);
  assert.ok(pnl != null && pnl > -45 && pnl < -30, `expected ~-37%, got ${pnl}`);
});