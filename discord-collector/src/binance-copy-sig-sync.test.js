import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COPY_SNAPSHOT_PNL_LABEL,
  applyCopySnapshotOverlay,
  copyOpenUnrealizedPnlPct,
} from "./binance-copy-open-snapshot.js";
import { buildBloggerPayload, cardToHistoryRow } from "./binance-copy-sig-sync.js";

test("copy open snapshot pnl matches operate price move percent", () => {
  assert.equal(copyOpenUnrealizedPnlPct(100, 102, false), 2);
  assert.equal(copyOpenUnrealizedPnlPct(100, 98, true), 2);
});

test("nightly stats include unsettled copy row with snapshot pnl", () => {
  const card = {
    tweet_id: "open-1",
    author: "带单员A",
    created_at: "2026-11-29T12:00:00+08:00",
    signal: {
      direction: "long",
      entry: "50000",
      coins: ["BTC"],
      copy_settlement: { status: "open", symbol: "BTCUSDT", side: "long" },
    },
  };
  const overlay = {
    ok: true,
    pnl_pct: 1.5,
    snapshot_pnl_pct: 1.5,
    settlement_state: "unsettled",
    pnl_kind: "snapshot",
    snapshot_at: "2026-11-29T23:00:00+08:00",
    snapshot_label: COPY_SNAPSHOT_PNL_LABEL,
    status: "open",
  };
  const blogger = buildBloggerPayload(
    "带单员A",
    [card],
    null,
    { "open-1": overlay },
    { snapshotAt: "2026-11-29T23:00:00+08:00", timezone: "Asia/Shanghai" },
  );
  assert.ok(blogger.nightly_stats);
  assert.equal(blogger.nightly_stats.unsettled_count, 1);
  const snapRow = blogger.nightly_stats.rows.find((r) => r.id === "open-1");
  assert.ok(snapRow);
  assert.equal(snapRow.settlement_state, "unsettled");
  assert.equal(snapRow.pnl_kind, "snapshot");
  assert.equal(snapRow.pnl_pct, 1.5);
  assert.equal(snapRow.snapshot_label, COPY_SNAPSHOT_PNL_LABEL);
  assert.equal(blogger.open[0].pnl_pct, 1.5);
  assert.equal(blogger.history.length, 0);
});

test("applyCopySnapshotOverlay labels unsettled snapshot", () => {
  const row = cardToHistoryRow({
    tweet_id: "x",
    signal: { copy_settlement: { status: "open" } },
  });
  const next = applyCopySnapshotOverlay(row, {
    pnl_pct: -0.8,
    snapshot_pnl_pct: -0.8,
    settlement_state: "unsettled",
    pnl_kind: "snapshot",
    snapshot_label: COPY_SNAPSHOT_PNL_LABEL,
  });
  assert.equal(next.status, "open");
  assert.equal(next.settled, false);
  assert.equal(next.pnl_pct, -0.8);
  assert.match(String(next.display_pnl), /^-0\.80%$/);
});

test("buildBloggerPayload all range stats from cards not leadRow", () => {
  const card30 = {
    tweet_id: "c30",
    author: "博主",
    created_at: "2026-11-20T08:00:00+08:00",
    signal: {
      copy_settlement: { status: "settled", pnl_pct: 5, actual_r: 1 },
      copy_round_legs: { open_time: "2026-11-20T08:00:00+08:00" },
    },
  };
  const cardOld = {
    tweet_id: "cold",
    author: "博主",
    created_at: "2026-10-01T08:00:00+08:00",
    signal: {
      copy_settlement: { status: "settled", pnl_pct: -3, actual_r: -0.5 },
      copy_round_legs: { open_time: "2026-10-01T08:00:00+08:00" },
    },
  };
  const only30 = buildBloggerPayload("博主", [card30], { trip_count: 1, win_rate_pct: 100 }, {}, {}, {
    sigRange: "30",
    useLeadSummary: true,
  });
  const allLocal = buildBloggerPayload("博主", [card30, cardOld], { trip_count: 1, win_rate_pct: 100 }, {}, {}, {
    sigRange: "all",
    useLeadSummary: false,
  });
  assert.equal(only30.stat.count, 1);
  assert.equal(allLocal.stat.count, 2);
  assert.notEqual(only30.stat.win_rate, allLocal.stat.win_rate);
});

test("enrichCopyCardsOpenSnapshots attaches snapshot pnl to open copy card", async () => {
  const { enrichCopyCardsOpenSnapshots } = await import("./binance-copy-open-snapshot.js");
  const cards = [
    {
      tweet_id: "snap-42",
      signal: {
        direction: "short",
        entry: 2000,
        coins: ["ETH"],
        copy_settlement: { status: "open", symbol: "ETHUSDT", side: "short" },
      },
    },
  ];
  const snap = await enrichCopyCardsOpenSnapshots(cards, {
    snapshotAtMs: Date.parse("2026-11-29T15:00:00+08:00"),
    fetchPrice: async () => ({ price: 1960 }),
  });
  assert.equal(snap.enriched, 1);
  const o = snap.overlays["snap-42"];
  assert.equal(o.pnl_kind, "snapshot");
  assert.equal(o.settlement_state, "unsettled");
  assert.equal(o.pnl_pct, 2);
});