import assert from "node:assert/strict";
import { test } from "node:test";
import { computeHoldPathExcursionPct } from "./kolvip-sig-blogger-time-prices.js";

test("computeHoldPathExcursionPct long", () => {
  const openMs = Date.parse("2026-01-01T10:00:00.000Z");
  const closeMs = Date.parse("2026-01-01T10:02:00.000Z");
  const klines = [
    { ts: openMs, high: 110, low: 98, open: 100, close: 105 },
    { ts: openMs + 60_000, high: 115, low: 99, open: 105, close: 108 },
    { ts: closeMs, high: 112, low: 100, open: 108, close: 102 },
  ];
  const ex = computeHoldPathExcursionPct(
    { side: "long", entry_px: 100, status: "done", pnl_pct: 2 },
    klines,
    openMs,
    closeMs,
  );
  assert.ok(ex);
  assert.equal(ex.mfe_pct, 15);
  assert.equal(ex.mae_pct, -2);
});

test("computeHoldPathExcursionPct short", () => {
  const openMs = Date.parse("2026-01-01T12:00:00.000Z");
  const closeMs = Date.parse("2026-01-01T12:01:00.000Z");
  const klines = [
    { ts: openMs, high: 102, low: 90, open: 100, close: 95 },
    { ts: closeMs, high: 101, low: 88, open: 95, close: 92 },
  ];
  const ex = computeHoldPathExcursionPct(
    { side: "short", entry_px: 100, status: "done", pnl_pct: 8 },
    klines,
    openMs,
    closeMs,
  );
  assert.ok(ex);
  assert.equal(ex.mfe_pct, 12);
  assert.equal(ex.mae_pct, -2);
});