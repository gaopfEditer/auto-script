import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildSigWindowMeta,
  copyCardTradeAnchorMs,
  dedupeCopyTradeRows,
  filterCopyCardsBySigRange,
} from "./binance-copy-sig-range.js";
import { cardToHistoryRow } from "./binance-copy-sig-sync.js";
import { buildCopyPnlSnapshotPayload } from "./binance-copy-pnl-snapshot.js";

const NOW = Date.parse("2026-11-30T12:00:00+08:00");

test("filterCopyCardsBySigRange separates 7 30 and drops untimed from bounded windows", () => {
  const untimed = {
    tweet_id: "u",
    author: "A",
    signal: { copy_settlement: { status: "settled" } },
  };
  const mid = {
    tweet_id: "mid",
    author: "A",
    signal: {
      copy_settlement: { status: "settled", open_time: "2026-11-20T08:00:00+08:00" },
    },
  };
  const recent = {
    tweet_id: "new",
    author: "A",
    signal: {
      copy_settlement: { status: "settled", open_time: "2026-11-28T08:00:00+08:00" },
    },
  };
  const pool = [untimed, mid, recent];
  const r7 = filterCopyCardsBySigRange(pool, "7", NOW);
  const r30 = filterCopyCardsBySigRange(pool, "30", NOW);
  const rall = filterCopyCardsBySigRange(pool, "all", NOW);
  assert.equal(r7.length, 1);
  assert.equal(r7[0].tweet_id, "new");
  assert.equal(r30.length, 2);
  assert.equal(rall.length, 3);
  assert.notDeepEqual(
    r7.map((c) => c.tweet_id).sort(),
    r30.map((c) => c.tweet_id).sort(),
  );
});

test("filterCopyCardsBySigRange all keeps older than 30d", () => {
  const old = {
    tweet_id: "old",
    author: "A",
    created_at: "2026-10-01T08:00:00+08:00",
    signal: { copy_settlement: { status: "settled", open_time: "2026-10-01T08:00:00+08:00" } },
  };
  const recent = {
    tweet_id: "new",
    author: "A",
    created_at: "2026-11-28T08:00:00+08:00",
    signal: { copy_settlement: { status: "settled", open_time: "2026-11-28T08:00:00+08:00" } },
  };
  const pool = [old, recent];
  const r30 = filterCopyCardsBySigRange(pool, "30", NOW);
  const rall = filterCopyCardsBySigRange(pool, "all", NOW);
  assert.equal(r30.length, 1);
  assert.equal(rall.length, 2);
});

test("cardToHistoryRow exposes entry price and open time", () => {
  const row = cardToHistoryRow({
    tweet_id: "t1",
    author: "Eth孙满仓",
    signal: {
      direction: "long",
      copy_settlement: { status: "open", symbol: "ETHUSDT", side: "long" },
      copy_round_legs: { open_entry_px: 3456.78, open_time: "2026-11-29T09:30:00+08:00" },
    },
  });
  assert.equal(row.entry_px, 3456.78);
  assert.match(String(row.open_time), /2026-11-29/);
});

test("dedupeCopyTradeRows only removes identical fingerprint", () => {
  const rows = [
    { id: "a", coin: "ETH", side: "long", open_time: "t1", entry_px: 100 },
    { id: "a", coin: "ETH", side: "long", open_time: "t1", entry_px: 100 },
    { id: "b", coin: "ETH", side: "long", open_time: "t2", entry_px: 101 },
  ];
  const { rows: out, removedDuplicates } = dedupeCopyTradeRows(rows);
  assert.equal(removedDuplicates, 1);
  assert.equal(out.length, 2);
});

test("buildCopyPnlSnapshotPayload pure fixture", () => {
  const openCard = {
    tweet_id: "open-9",
    author: "熬鹰",
    signal: {
      direction: "long",
      entry: 100,
      coins: ["BTC"],
      copy_settlement: { status: "open", symbol: "BTCUSDT", side: "long" },
    },
  };
  const overlays = {
    "open-9": { pnl_pct: 1.2, mark_price: 101.2, entry_price: 100 },
  };
  const payload = buildCopyPnlSnapshotPayload([openCard], overlays, NOW);
  assert.equal(payload.lead_count, 1);
  assert.equal(payload.leads[0].name, "熬鹰");
  assert.equal(payload.leads[0].total_unrealized_pnl_pct, 1.2);
});

test("buildSigWindowMeta all is labeled local", () => {
  const w = buildSigWindowMeta("all", { coverage_from: "2026-10-01", coverage_to: "2026-11-30" });
  assert.equal(w.local_all, true);
  assert.match(w.label, /本地/);
});

test("filterCopyCardsBySigRange keeps label close_time in 30d window", () => {
  const ethClose = {
    tweet_id: "eth-close-1",
    author: "Eth孙满仓",
    list_id: "binance:copy:5221328836951983617",
    created_at: "2026-11-29T21:23:52+08:00",
    signal: {
      copy_settlement: {
        status: "settled",
        role: "close",
        close_time: "11-29, 21:23:52",
        pnl_pct: 2.1,
      },
    },
  };
  const anchor = copyCardTradeAnchorMs(ethClose);
  assert.ok(Number.isFinite(anchor));
  const r30 = filterCopyCardsBySigRange([ethClose], "30", NOW);
  const r7 = filterCopyCardsBySigRange([ethClose], "7", NOW);
  assert.equal(r30.length, 1);
  assert.equal(r7.length, 1);
});