import test from "node:test";
import assert from "node:assert/strict";
import {
  DISPLAY_PAYLOAD_SCHEMA,
  isBloggerDisplayCacheFresh,
  mergeTimePricesFromCachedPayload,
  OPEN_POSITION_RECOMPUTE_MS,
} from "./kolvip-sig-display-cache.js";

test("display cache: settled blogger stays fresh when source unchanged", () => {
  const now = Date.parse("2026-12-12T12:00:00.000Z");
  const entry = {
    schemaVersion: DISPLAY_PAYLOAD_SCHEMA,
    computedAt: "2026-12-11T08:00:00.000Z",
    sourceSyncedAt: "2026-12-10T01:00:00.000Z",
    openCount: 0,
  };
  assert.equal(
    isBloggerDisplayCacheFresh(entry, {
      sourceSyncedAt: "2026-12-10T01:00:00.000Z",
      openCount: 0,
      nowMs: now,
    }),
    true,
  );
});

test("display cache: open positions expire after 4h", () => {
  const computed = Date.parse("2026-12-12T04:00:00.000Z");
  const now = computed + OPEN_POSITION_RECOMPUTE_MS + 1000;
  const entry = {
    schemaVersion: DISPLAY_PAYLOAD_SCHEMA,
    computedAt: new Date(computed).toISOString(),
    sourceSyncedAt: "2026-12-12T03:00:00.000Z",
    openCount: 2,
  };
  assert.equal(
    isBloggerDisplayCacheFresh(entry, {
      sourceSyncedAt: "2026-12-12T03:00:00.000Z",
      openCount: 2,
      nowMs: now,
    }),
    false,
  );
});

test("display cache: invalid when source syncedAt changes", () => {
  const entry = {
    schemaVersion: DISPLAY_PAYLOAD_SCHEMA,
    computedAt: "2026-12-12T11:00:00.000Z",
    sourceSyncedAt: "2026-12-12T09:00:00.000Z",
    openCount: 1,
  };
  assert.equal(
    isBloggerDisplayCacheFresh(entry, {
      sourceSyncedAt: "2026-12-12T10:00:00.000Z",
      openCount: 1,
      nowMs: Date.parse("2026-12-12T11:30:00.000Z"),
    }),
    false,
  );
});

test("merge timePrices cache restores MFE on refresh-shaped payload", () => {
  const base = {
    history: [{ id: "a1", coin: "BTC", pnl_pct: 2 }],
    open: [],
    stat: { count: 1 },
  };
  const tp = {
    history: [{ id: "a1", coin: "BTC", mfe_pct: 5, mae_pct: -1.2, capture_ratio: 0.4 }],
    time_prices_enriched: true,
  };
  const merged = mergeTimePricesFromCachedPayload(base, tp);
  assert.equal(merged.history[0].mfe_pct, 5);
  assert.equal(merged.history[0].mae_pct, -1.2);
  assert.equal(merged.time_prices_enriched, true);
  assert.equal(merged.stat.count, 1);
});

test("display cache: legacy entry without schema is stale", () => {
  assert.equal(
    isBloggerDisplayCacheFresh(
      { computedAt: "2026-12-12T11:00:00.000Z", sourceSyncedAt: "x", openCount: 0 },
      { sourceSyncedAt: "x", openCount: 0, nowMs: Date.now() },
    ),
    false,
  );
});