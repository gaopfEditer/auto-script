import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COPY_SNAPSHOT_PNL_LABEL,
  applyCopySnapshotOverlay,
  copyOpenUnrealizedPnlPct,
  resolveCopyOpenMarkInputs,
} from "./binance-copy-open-snapshot.js";
import { augmentCopyStatFromLeadRow } from "./binance-copy-stat-augment.js";
import {
  filterCopyCardsBySigRange,
  mergeBloggerCopyCardsForRange,
  mergeCopyCardPools,
} from "./binance-copy-sig-range.js";
import {
  buildBloggerPayload,
  cardBelongsToCopyBlogger,
  cardToHistoryRow,
  enrichCopyBloggerMissingCoins,
  isCopySettledOpenLegCard,
} from "./binance-copy-sig-sync.js";

test("copy open snapshot pnl matches operate price move percent", () => {
  assert.equal(copyOpenUnrealizedPnlPct(100, 102, false), 2);
  assert.equal(copyOpenUnrealizedPnlPct(100, 98, true), 2);
});

test("ZEC short unrealized pnl negative when mark above entry (rt.side)", () => {
  const card = {
    tweet_id: "zec-short",
    author: "阿哲实记",
    signal: {
      entry: 744.82,
      coins: ["ZEC"],
      round_trip: { side: "short" },
      copy_settlement: { status: "open", symbol: "ZECUSDT", entry_px: 744.82 },
    },
  };
  const inputs = resolveCopyOpenMarkInputs(card);
  assert.ok(inputs);
  assert.equal(inputs.isShort, true);
  const pnl = copyOpenUnrealizedPnlPct(inputs.entry, 840, inputs.isShort);
  assert.ok(pnl != null && pnl < 0);
  assert.ok(Math.abs(pnl - -12.78) < 0.15, `expected ~-12.8%, got ${pnl}`);
  const snap = copyOpenUnrealizedPnlPct(744.82, 840, true);
  assert.equal(pnl, snap);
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

test("cardToHistoryRow maps notional_usdt to open_notional_u for detail multiple", () => {
  const row = cardToHistoryRow({
    tweet_id: "nu1",
    text: "以均价为36.52USDT 卖出开空SOXLUSDT永续合约 ，成交数量为 1,368.92SOXL，总价值为 49,992.96USDT 。",
    signal: {
      notional_usdt: "49992.96",
      copy_settlement: { status: "settled", net_u_5: 125.5 },
      copy_path: { net_u_5margin: 999 },
    },
  });
  assert.equal(row.net_u_5, 125.5);
  assert.equal(row.open_notional_u, 50);
  assert.equal(row.notional, 50);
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
  });
  const allLocal = buildBloggerPayload("博主", [card30, cardOld], { trip_count: 1, win_rate_pct: 100 }, {}, {}, {
    sigRange: "all",
  });
  assert.equal(only30.stat.count, 1);
  assert.equal(allLocal.stat.count, 2);
  assert.notEqual(only30.stat.win_rate, allLocal.stat.win_rate);
});

test("enrichCopyBloggerMissingCoins fills coin from cards by id", () => {
  const cards = [
    {
      tweet_id: "open-x",
      author: "Eth孙满仓",
      signal: {
        copy_settlement: { status: "open", side: "long" },
        copy_round_legs: { symbol: "SOLUSDT" },
      },
    },
  ];
  const detail = {
    open: [{ id: "open-x", side: "long", status: "open" }],
    history: [],
  };
  const next = enrichCopyBloggerMissingCoins("Eth孙满仓", detail, cards);
  assert.equal(next.open[0].coin, "SOL");
});

test("buildBloggerPayload uses official wins losses when by_lead has both", () => {
  const cards = [
    {
      tweet_id: "c1",
      author: "Eth孙满仓",
      signal: {
        copy_settlement: { status: "settled", pnl_pct: 1, symbol: "ETHUSDT" },
        copy_round_legs: { open_time: "2026-11-28T08:00:00+08:00" },
      },
    },
  ];
  const leadRow = { trip_count: 36, win_rate_pct: 91.7, wins: 33, losses: 3 };
  const w30 = buildBloggerPayload("Eth孙满仓", cards, leadRow, {}, {}, { sigRange: "30" });
  assert.equal(w30.stat.count, 36);
  assert.equal(w30.stat.wins, 33);
  assert.equal(w30.stat.losses, 3);
});

test("buildBloggerPayload all stat count 不低于 30d by_lead", () => {
  const cards = Array.from({ length: 6 }, (_, i) => ({
    tweet_id: `c${i}`,
    author: "Eth孙满仓",
    created_at: "2026-11-28T08:00:00+08:00",
    signal: {
      copy_settlement: { status: "settled", pnl_pct: 1, actual_r: 0.2 },
      copy_round_legs: { open_time: "2026-11-28T08:00:00+08:00" },
    },
  }));
  const leadRow = { trip_count: 36, win_rate_pct: 70, sum_actual_r: 5.2 };
  const w30 = buildBloggerPayload("Eth孙满仓", cards, leadRow, {}, {}, { sigRange: "30" });
  const wall = buildBloggerPayload("Eth孙满仓", cards, leadRow, {}, {}, { sigRange: "all" });
  const w7 = buildBloggerPayload(
    "Eth孙满仓",
    cards,
    { trip_count: 8, win_rate_pct: 60 },
    {},
    {},
    { sigRange: "7" },
  );
  assert.equal(w30.stat.count, 36);
  assert.equal(wall.stat.count, 36);
  assert.equal(w7.stat.count, 8);
  assert.ok(wall.stat.count >= w30.stat.count);
  assert.equal(wall.settled_count_note, "官方已结算 36，本地明细 6");
  assert.equal(wall.stat.settled_count_note, "官方已结算 36，本地明细 6");
});

test("augmentCopyStatFromLeadRow 7d uses 7d lead summary when higher", () => {
  const base = { count: 3, wins: 2, losses: 1, sumR: 1, sumU: 10, winRate: 66.7 };
  const next = augmentCopyStatFromLeadRow("7", base, { trip_count: 99, win_rate_pct: 80 });
  assert.equal(next.count, 99);
});

const ETH_LEAD = "5221328836951983617";
const ETH_NOW = Date.parse("2026-11-30T16:30:00+08:00");

function ethStyleCloseCard(tweetId, closeLabel, createdAtIso) {
  return {
    tweet_id: tweetId,
    list_id: `binance:copy:${ETH_LEAD}`,
    user_handle: `copy-${ETH_LEAD}`,
    created_at: createdAtIso,
    signal: {
      copy_settlement: {
        status: "settled",
        role: "close",
        close_time: closeLabel,
        pnl_pct: 1.5,
        actual_r: 0.3,
        symbol: "ETHUSDT",
      },
      copy_round_legs: { close_time: closeLabel },
    },
  };
}

function ethStyleOpenLeg(tweetId) {
  return {
    tweet_id: tweetId,
    list_id: `binance:copy:${ETH_LEAD}`,
    signal: {
      copy_settlement: { status: "settled", role: "open", symbol: "ETHUSDT" },
    },
  };
}

test("cardBelongsToCopyBlogger matches list_id when author missing", () => {
  const card = ethStyleCloseCard("c1", "11-28, 10:00:00", "2026-11-28T10:00:00+08:00");
  assert.equal(cardBelongsToCopyBlogger(card, "Eth孙满仓", ETH_LEAD), true);
  assert.equal(cardBelongsToCopyBlogger(card, "Eth孙满仓", "other-lead"), false);
  card.author = "Eth孙满仓";
  assert.equal(cardBelongsToCopyBlogger(card, "Eth孙满仓", ""), true);
});

test("isCopySettledOpenLegCard excludes settled open legs from history pool", () => {
  assert.equal(isCopySettledOpenLegCard(ethStyleOpenLeg("open-leg")), true);
  assert.equal(
    isCopySettledOpenLegCard(ethStyleCloseCard("c1", "11-28, 10:00:00", "2026-11-28T10:00:00+08:00")),
    false,
  );
});

test("buildBloggerPayload full local db-like pool after operate abort", () => {
  const NOW = Date.parse("2026-12-01T08:49:00+08:00");
  /** Operate last_30d/7d 中断时仅剩少量近期卡（与 DB 不重叠） */
  const operateShort = Array.from({ length: 5 }, (_, i) => ({
    tweet_id: `op-only-${i}`,
    author: "Eth孙满仓",
    list_id: `binance:copy:${ETH_LEAD}`,
    signal: {
      copy_settlement: {
        status: "settled",
        role: "close",
        close_time: `11-2${6 + i}, 08:00:00`,
        pnl_pct: 1,
        symbol: "ETHUSDT",
      },
    },
  }));
  const localCloses = Array.from({ length: 37 }, (_, i) => ({
    tweet_id: `lc-${i}`,
    list_id: `binance:copy:${ETH_LEAD}`,
    created_at:
      i === 20
        ? "2026-11-24T13:23:19+08:00"
        : `2026-11-${String(12 + (i % 15)).padStart(2, "0")}T10:00:00+08:00`,
    signal: {
      copy_settlement: {
        status: "settled",
        role: "close",
        close_time:
          i === 20 ? "11-24, 13:23:19" : `11-${String(12 + (i % 15)).padStart(2, "0")}, 10:00:00`,
        pnl_pct: 0.6,
        symbol: i % 3 === 0 ? "HYPEUSDT" : "ETHUSDT",
      },
    },
  }));
  const mergedAll = mergeBloggerCopyCardsForRange(operateShort, localCloses, ETH_LEAD, "all", NOW);
  const bloggerAll = buildBloggerPayload(
    "Eth孙满仓",
    mergedAll,
    { trip_count: 36 },
    {},
    {},
    { sigRange: "all", leadId: ETH_LEAD },
  );
  assert.equal(bloggerAll.history.length, 42);
  const merged30 = mergeBloggerCopyCardsForRange(
    mergeCopyCardPools(operateShort),
    localCloses,
    ETH_LEAD,
    "30",
    NOW,
  );
  const blogger30 = buildBloggerPayload(
    "Eth孙满仓",
    merged30,
    { trip_count: 36 },
    {},
    {},
    { sigRange: "30", leadId: ETH_LEAD },
  );
  assert.ok(blogger30.history.length >= 37);
  const merged7 = mergeBloggerCopyCardsForRange(operateShort, localCloses, ETH_LEAD, "7", NOW);
  const blogger7 = buildBloggerPayload(
    "Eth孙满仓",
    merged7,
    { trip_count: 6 },
    {},
    {},
    { sigRange: "7", leadId: ETH_LEAD },
  );
  assert.ok(blogger7.history.length >= 6);
  assert.ok(blogger7.history.some((h) => String(h.close_time).includes("11-24")));
});

test("buildBloggerPayload Eth-like: lead_id + label times fill 30d history", () => {
  const closes = [
    ethStyleCloseCard("c-nov28", "11-28, 18:26:39", "2026-11-28T18:26:39+08:00"),
    ethStyleCloseCard("c-nov23", "11-23, 21:59:56", "2026-11-23T21:59:56+08:00"),
    ethStyleCloseCard("c-nov12", "11-12, 13:54:20", "2026-11-12T13:54:20+08:00"),
  ];
  const openLeg = ethStyleOpenLeg("open-dup");
  const pool = [...closes, openLeg];
  const in30 = filterCopyCardsBySigRange(pool, "30", ETH_NOW);
  assert.equal(in30.length, 3);
  const in7 = filterCopyCardsBySigRange(
    pool.filter((c) => ["c-nov28"].includes(c.tweet_id)),
    "7",
    ETH_NOW,
  );
  assert.equal(in7.length, 1);
  const blogger = buildBloggerPayload(
    "Eth孙满仓",
    in30,
    { trip_count: 36 },
    {},
    {},
    { sigRange: "30", leadId: ETH_LEAD },
  );
  assert.equal(blogger.history.length, 3);
  assert.match(String(blogger.stat.settled_count_note), /本地明细 3/);
  const wall = buildBloggerPayload("Eth孙满仓", pool, { trip_count: 36 }, {}, {}, {
    sigRange: "all",
    leadId: ETH_LEAD,
  });
  assert.equal(wall.history.length, 3);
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

test("enrichCopyBloggerMissingCoins patches mfe from local cards onto stale history", () => {
  const cards = [
    {
      tweet_id: "h1",
      author: "Eth孙满仓",
      list_id: "binance:copy:5221328836951983617",
      signal: {
        copy_settlement: { status: "settled", pnl_pct: 1 },
        copy_path: {
          excursion: { ok: true, mfe_pct: 3.3, mae_pct: -1.1, capture_ratio: 0.5 },
        },
      },
    },
  ];
  const out = enrichCopyBloggerMissingCoins(
    "Eth孙满仓",
    {
      profile: { lead_id: "5221328836951983617" },
      history: [{ id: "h1", coin: "ETH", symbol: "ETHUSDT", open_notional_u: 2.6 }],
    },
    cards,
  );
  assert.equal(out.history[0].mfe_pct, 3.3);
  assert.equal(out.history[0].mae_pct, -1.1);
  assert.equal(out.history[0].capture_ratio, 0.5);
});