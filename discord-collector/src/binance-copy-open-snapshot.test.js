import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCopyPnlSnapshotPayload } from "./binance-copy-pnl-snapshot.js";
import {
  enrichCopyCardsOpenSnapshots,
  resolveCopyOpenSnapshotContext,
  snapshotCopyOpenCard,
} from "./binance-copy-open-snapshot.js";
import { cardToHistoryRow } from "./binance-copy-sig-sync.js";

function ethShortOpen(id, openTime) {
  return {
    tweet_id: id,
    author: "鍥渊",
    signal: {
      direction: "short",
      coins: ["ETH"],
      copy_settlement: { status: "open", symbol: "ETHUSDT", side: "short" },
      copy_round_legs: { open_time: openTime, side: "short" },
    },
  };
}

test("snapshotCopyOpenCard fetches mark when symbol known but entry missing", async () => {
  const card = ethShortOpen("eth-a", "2026-12-07, 10:57:00");
  const snap = await snapshotCopyOpenCard(card, {
    snapshotAtMs: Date.parse("2026-12-07T12:00:00+08:00"),
    fetchPrice: async () => ({ price: 3100 }),
  });
  assert.equal(snap?.ok, true);
  assert.equal(snap?.mark_price, 3100);
  assert.equal(snap?.snapshot_error, "no_entry");
  assert.equal(snap?.pnl_pct, undefined);
});

test("snapshotCopyOpenCard uses reference mark_at_open for floating pnl", async () => {
  const card = {
    tweet_id: "eth-ref",
    signal: {
      direction: "short",
      coins: ["ETH"],
      copy_settlement: {
        status: "open",
        symbol: "ETHUSDT",
        side: "short",
        ref_entry_px: 3200,
        entry_px_kind: "mark_at_open",
      },
    },
  };
  const snap = await snapshotCopyOpenCard(card, {
    fetchPrice: async () => ({ price: 3100 }),
  });
  assert.equal(snap?.ok, true);
  assert.equal(snap?.pnl_pct, 3.13);
  assert.equal(snap?.entry_px_kind, "mark_at_open");
  assert.equal(snap?.ref_entry_px, 3200);
});

test("enrichCopyCardsOpenSnapshots keeps three same-side ETH opens with marks", async () => {
  const cards = [
    ethShortOpen("eth-1", "2026-12-07, 10:57:00"),
    ethShortOpen("eth-2", "2026-12-07, 13:17:00"),
    ethShortOpen("eth-3", "2026-12-07, 16:30:00"),
  ];
  const price = await enrichCopyCardsOpenSnapshots(cards, {
    fetchPrice: async () => ({ price: 3050 }),
  });
  assert.equal(price.openCount, 3);
  assert.equal(price.enriched, 3);
  for (const id of ["eth-1", "eth-2", "eth-3"]) {
    assert.equal(price.overlays[id]?.mark_price, 3050);
    assert.equal(price.overlays[id]?.snapshot_error, "no_entry");
  }
  const payload = buildCopyPnlSnapshotPayload(cards, price.overlays);
  assert.equal(payload.open_rows, 3);
  assert.equal(payload.leads[0].rows.length, 3);
});

test("cardToHistoryRow separates fill entry from reference mark_at_open", () => {
  const row = cardToHistoryRow({
    tweet_id: "r1",
    signal: {
      copy_settlement: {
        status: "open",
        symbol: "ETHUSDT",
        ref_entry_px: 3188,
        entry_px_kind: "mark_at_open",
      },
    },
  });
  assert.equal(row.entry_px, null);
  assert.equal(row.ref_entry_px, 3188);
  assert.equal(row.entry_px_kind, "mark_at_open");
});

test("resolveCopyOpenSnapshotContext returns symbol without fill entry", () => {
  const ctx = resolveCopyOpenSnapshotContext(ethShortOpen("x", "t"));
  assert.ok(ctx);
  assert.equal(ctx.symbol, "ETHUSDT");
  assert.equal(ctx.entryForPnl, null);
  assert.equal(ctx.isShort, true);
});