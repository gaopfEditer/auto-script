import assert from "node:assert/strict";
import test from "node:test";
import {
  applyTimePricesToRow,
  klineCloseAtTime,
  klineOpenAtTime,
  reconcileEntryWithMarkPrice,
} from "./kolvip-sig-blogger-time-prices.js";

test("klineOpenAtTime uses minute open", () => {
  const klines = [
    { ts: 1_700_000_000_000, open: 100, close: 101 },
    { ts: 1_700_000_060_000, open: 101, close: 103 },
  ];
  assert.equal(klineOpenAtTime(klines, 1_700_000_030_000), 100);
  assert.equal(klineOpenAtTime(klines, 1_700_000_090_000), 101);
});

test("klineCloseAtTime uses minute close", () => {
  const klines = [{ ts: 1_700_000_060_000, open: 101, close: 103 }];
  assert.equal(klineCloseAtTime(klines, 1_700_000_090_000), 103);
});

test("reconcileEntryWithMarkPrice fixes 100x CKB entry vs live mark", () => {
  const fixed = reconcileEntryWithMarkPrice("CKB", 0.145, 0.001352);
  assert.ok(fixed != null && fixed > 0.001 && fixed < 0.002);
});

test("applyTimePricesToRow fixes mis-scaled open leg when marking at live", () => {
  const row = applyTimePricesToRow(
  {
      coin: "CKB",
      side: "long",
      status: "open",
      entry_px: 0.145,
      open_time: "2026-12-07T10:50:00+08:00",
    },
    { closePx: 0.001352 },
  );
  assert.ok(Number(row.entry_px) > 0.001 && Number(row.entry_px) < 0.002);
  assert.equal(row.exit_px, 0.001352);
  assert.ok(Number(row.pnl_pct) > -15 && Number(row.pnl_pct) < 15);
});

test("applyTimePricesToRow recomputes long pnl", () => {
  const row = applyTimePricesToRow(
    { side: "long", status: "done", open_time: "2026-01-01T00:00:00+08:00" },
    { openPx: 100, closePx: 110 },
  );
  assert.equal(row.entry_px, 100);
  assert.equal(row.exit_px, 110);
  assert.equal(row.pnl_pct, 10);
});