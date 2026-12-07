import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildSigWindowMeta,
  copyCardRowId,
  copyCardSettlementScore,
  copyCardTradeAnchorMs,
  dedupeCopyTradeRows,
  filterCopyCardsBySigRange,
  mergeBloggerCopyCardsForRange,
  mergeCopyCardPools,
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
  const r180 = filterCopyCardsBySigRange(pool, "180", NOW);
  const rall = filterCopyCardsBySigRange(pool, "all", NOW);
  assert.equal(r7.length, 1);
  assert.equal(r7[0].tweet_id, "new");
  assert.equal(r30.length, 2);
  assert.equal(r180.length, 2);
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

test("mergeCopyCardPools keeps cards.db settled close over Operate stub", () => {
  const operateStub = {
    tweet_id: "trip-1",
    author: "Eth孙满仓",
    list_id: "binance:copy:99",
    signal: { copy_settlement: { status: "settled", role: "open", symbol: "ETHUSDT" } },
  };
  const localClose = {
    tweet_id: "trip-1",
    list_id: "binance:copy:99",
    user_handle: "copy-99",
    created_at: "2026-11-23T21:59:56+08:00",
    signal: {
      copy_settlement: {
        status: "settled",
        role: "close",
        close_time: "11-23, 21:59:56",
        pnl_pct: 1.2,
        symbol: "ETHUSDT",
      },
    },
  };
  const merged = mergeCopyCardPools([operateStub], [localClose]);
  assert.equal(merged.length, 1);
  assert.equal(copyCardSettlementScore(merged[0]), copyCardSettlementScore(localClose));
  const st = /** @type {Record<string, unknown>} */ (merged[0]).signal?.copy_settlement;
  assert.equal(st.role, "close");
});

test("mergeBloggerCopyCardsForRange injects local lead cards after short Operate window", () => {
  const ETH_LEAD = "5221328836951983617";
  const NOW = Date.parse("2026-12-01T08:49:00+08:00");
  const operateRecent = {
    tweet_id: "op-recent",
    author: "Eth孙满仓",
    list_id: `binance:copy:${ETH_LEAD}`,
    signal: {
      copy_settlement: {
        status: "settled",
        role: "close",
        close_time: "11-29, 21:23:52",
        pnl_pct: 2,
      },
    },
  };
  const localOnly = Array.from({ length: 36 }, (_, i) => ({
    tweet_id: `db-close-${i}`,
    list_id: `binance:copy:${ETH_LEAD}`,
    created_at: `2026-11-${String(12 + (i % 17)).padStart(2, "0")}T12:00:00+08:00`,
    signal: {
      copy_settlement: {
        status: "settled",
        role: "close",
        close_time: `11-${String(12 + (i % 17)).padStart(2, "0")}, 12:00:00`,
        pnl_pct: 0.5,
        symbol: "ETHUSDT",
      },
    },
  }));
  localOnly.push({
    tweet_id: "db-close-nov24",
    list_id: `binance:copy:${ETH_LEAD}`,
    created_at: "2026-11-24T13:23:19+08:00",
    signal: {
      copy_settlement: {
        status: "settled",
        role: "close",
        close_time: "11-24, 13:23:19",
        pnl_pct: 0.8,
        symbol: "ETHUSDT",
      },
    },
  });
  const operatePool = [operateRecent];
  const mergedFor30 = mergeBloggerCopyCardsForRange(operatePool, localOnly, ETH_LEAD, "30", NOW);
  assert.ok(mergedFor30.length >= 37);
  const mergedFor7 = mergeBloggerCopyCardsForRange(operatePool, localOnly, ETH_LEAD, "7", NOW);
  const nov24 = mergedFor7.find((c) => copyCardRowId(c) === "db-close-nov24");
  assert.ok(nov24, "11-24 close should remain in 7d window");
  assert.ok(mergedFor7.length >= 6);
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

test("mergeCopyCardPools keeps path excursion when higher-score Operate card lacks it", () => {
  const id = "trip-excursion-merge";
  const operateRich = {
    tweet_id: id,
    list_id: "binance:copy:5221328836951983617",
    created_at: "2026-11-28T08:00:00+08:00",
    signal: {
      copy_settlement: {
        status: "settled",
        role: "round",
        pnl_pct: 1.2,
        close_time: "2026-11-28T10:00:00+08:00",
        open_time: "2026-11-28T08:00:00+08:00",
      },
    },
  };
  const localPath = {
    tweet_id: id,
    list_id: "binance:copy:5221328836951983617",
    created_at: "2026-11-28T08:00:00+08:00",
    signal: {
      copy_settlement: { status: "settled", pnl_pct: 1.1 },
      copy_path: {
        excursion: { ok: true, mfe_pct: 4.5, mae_pct: -2.1, capture_ratio: 0.62 },
      },
    },
  };
  assert.ok(copyCardSettlementScore(operateRich) > copyCardSettlementScore(localPath));
  const [merged] = mergeCopyCardPools([operateRich], [localPath]);
  const row = cardToHistoryRow(merged);
  assert.equal(row.mfe_pct, 4.5);
  assert.equal(row.mae_pct, -2.1);
});