import assert from "node:assert/strict";
import { test } from "node:test";
import { formatKolvipSigCloseTime } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";
import {
  MERGE_TAG_ADD,
  MERGE_TAG_MIXED,
  alignPnlSnapshotLatestToOpenRows,
  applySnapshotPnlToOpenRows,
  computeCumulativeReturnPct,
  computeDefaultOpenNotionalMean,
  computeLocalPayoffRatio,
  enrichBloggerDetailForDisplay,
  formatBloggerExitPx,
  formatBloggerYieldPct,
  formatOpenNotionalMultiple,
  mergeBloggerRowsBySymbolOpenWindow,
  reconcileBloggerRowYield,
  rowDisplayYieldPct,
  rowOpenNotionalU,
  sanitizeHistoryRowCloseFields,
} from "./kolvip-sig-blogger-display.js";

test("rowOpenNotionalU uses open notional fields only", () => {
  assert.equal(rowOpenNotionalU({ open_notional_u: 2635.6, net_u_5: 120 }), 2635.6);
  assert.equal(rowOpenNotionalU({ notional: 80.4 }), 80.4);
  assert.equal(rowOpenNotionalU({ net_u_5: 120 }), null);
  assert.equal(rowOpenNotionalU({ r: 5, pnl_pct: 3 }), null);
});

test("formatOpenNotionalMultiple is open value / mean without R or %", () => {
  assert.equal(formatOpenNotionalMultiple({ open_notional_u: 2635.6 }, 2860), "0.92");
  assert.equal(formatOpenNotionalMultiple({ notional: 240 }, 200), "1.2");
  assert.equal(formatOpenNotionalMultiple({ notional: 50 }, null), "–");
  assert.equal(formatOpenNotionalMultiple({}, 100), "–");
});

test("computeDefaultOpenNotionalMean uses prior calendar month rows only", () => {
  const { mean, sampleSize } = computeDefaultOpenNotionalMean(
    [{ open_notional_u: 100, open_time: "2026-11-10T08:00:00+08:00" }],
    [
      { notional: 200, open_time: "2026-11-20T08:00:00+08:00" },
      { notional: 999, open_time: "2026-12-01T08:00:00+08:00", pnl_pct: 1 },
    ],
  );
  assert.equal(sampleSize, 2);
  assert.equal(mean, 150);
});

test("merged cluster sums open notional for multiple column", () => {
  const merged = mergeBloggerRowsBySymbolOpenWindow([
    {
      id: "a",
      coin: "BTC",
      side: "long",
      status: "open",
      open_time: "2026-12-01T10:00:00+08:00",
      open_notional_u: 80,
    },
    {
      id: "b",
      coin: "BTC",
      side: "long",
      status: "open",
      open_time: "2026-12-01T10:30:00+08:00",
      open_notional_u: 120,
    },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(rowOpenNotionalU(merged[0]), 200);
  assert.equal(formatOpenNotionalMultiple(merged[0], 100), "2");
});

test("enrich attaches open_notional_meta with window total and prior month basis", () => {
  const detail = enrichBloggerDetailForDisplay({
    profile: { style: { avg_open_notional_u: 90 } },
    open: [
      {
        coin: "A",
        open_notional_u: 100,
        status: "open",
        pnl_pct: 0,
        open_time: "2026-11-12T08:00:00+08:00",
      },
    ],
    history: [
      { coin: "B", notional: 80, status: "done", pnl_pct: 1, open_time: "2026-11-18T08:00:00+08:00" },
    ],
  });
  assert.equal(detail.open_notional_meta.default_open_notional_u, 90);
  assert.equal(detail.open_notional_meta.default_open_notional_sample, 2);
  assert.equal(detail.open_notional_meta.default_open_notional_basis_label, "上月日历月");
  assert.equal(detail.open_notional_meta.window_open_notional_total_u, 180);
  assert.equal(detail.open_notional_meta.profile_open_notional_u, 90);
});

test("enrich telegram row without notional still yields – multiple", () => {
  const detail = enrichBloggerDetailForDisplay({
    open: [],
    history: [{ coin: "TG", status: "done", pnl_pct: 2, r: 9 }],
  });
  assert.equal(detail.open_notional_meta.default_open_notional_sample, 0);
  assert.equal(formatOpenNotionalMultiple(detail.history[0], 50), "–");
});

test("rowDisplayYieldPct uses price-move % and ignores R multiples", () => {
  const kolvip = rowDisplayYieldPct({
    side: "long",
    entry_px: 100,
    exit_px: 110,
    r: 2.5,
    pnl_pct: 10,
    status: "done",
  });
  assert.equal(kolvip, 10);
  const copy = rowDisplayYieldPct({
    side: "short",
    entry_px: 50,
    exit_px: 45,
    r: 99,
    status: "done",
  });
  assert.equal(copy, 10);
  const telegram = rowDisplayYieldPct({
    side: "long",
    pnl_pct: -3.2,
    r: 8,
    status: "done",
  });
  assert.equal(telegram, -3.2);
});

test("computeLocalPayoffRatio from average win% / |average loss%|", () => {
  const history = [
    { pnl_pct: 10, r: 2, status: "done" },
    { pnl_pct: 8, r: 1.5, status: "done" },
    { pnl_pct: -5, r: -1, status: "done" },
    { pnl_pct: -5, r: -1.2, status: "done" },
  ];
  const ratio = computeLocalPayoffRatio(history);
  assert.equal(ratio, 1.8);
});

test("computeCumulativeReturnPct sums per-trade price-move %", () => {
  const cum = computeCumulativeReturnPct([
    { pnl_pct: 5.5, status: "done" },
    { pnl_pct: -2, status: "done" },
    { side: "long", entry_px: 10, exit_px: 11, status: "done", r: 40 },
  ]);
  assert.equal(cum, 13.5);
});

test("formatBloggerYieldPct never appends R unit", () => {
  assert.equal(formatBloggerYieldPct({ pnl_pct: 7.85, r: 7.85, status: "done" }), "+7.85%");
  assert.equal(formatBloggerYieldPct({ side: "long", entry_px: 1, status: "open" }), "–");
  assert.ok(!formatBloggerYieldPct({ pnl_pct: -1, status: "done" }).includes("R"));
});

test("enrichBloggerDetailForDisplay overwrites kolvip R KPIs with % from history", () => {
  const detail = enrichBloggerDetailForDisplay({
    stat: { count: 3, wins: 2, losses: 1, win_rate: 66, pl: "2.1", r: 12.5 },
    open: [],
    history: [
      { coin: "BTC", side: "long", status: "done", pnl_pct: 4, r: 3, entry_px: 1, exit_px: 1.04 },
      { coin: "ETH", side: "long", status: "done", pnl_pct: 2.5, r: 2, entry_px: 1, exit_px: 1.025 },
      { coin: "SOL", side: "short", status: "done", pnl_pct: -1.2, r: -0.8, entry_px: 1, exit_px: 1.012 },
    ],
  });
  assert.equal(detail.stat.pl, "2.71");
  assert.equal(detail.stat.total_pnl_pct, 5.3);
});

test("enrichBloggerDetailForDisplay copy_trading open row yields %", () => {
  const detail = enrichBloggerDetailForDisplay({
    stat: { count: 0, r: 0 },
    history: [],
    open: [
      {
        id: "c1",
        coin: "DOGE",
        side: "long",
        status: "open",
        entry_px: 0.1,
        mark_price: 0.105,
        r: 15,
      },
    ],
  });
  assert.equal(formatBloggerYieldPct(detail.open[0]), "+5%");
});

test("enrichBloggerDetailForDisplay telegram settled uses pnl_pct only", () => {
  const detail = enrichBloggerDetailForDisplay({
    stat: { count: 2, pl: "–", r: 100 },
    open: [],
    history: [
      { coin: "XRP", status: "done", pnl_pct: 1.5, r: 50 },
      { coin: "XRP", status: "done", pnl_pct: -0.5, r: -20 },
    ],
  });
  assert.equal(detail.stat.total_pnl_pct, 1);
  assert.equal(formatBloggerYieldPct(detail.history[0]), "+1.5%");
});

test("enrichBloggerDetailForDisplay copy lead cumulative is history + open", () => {
  const detail = enrichBloggerDetailForDisplay({
    stat: { sourceTag: "实时带单", count: 2, r: 99, win_rate: 50 },
    history: [
      {
        coin: "BTC",
        lead_id: "1",
        status: "done",
        pnl_pct: 10,
        r: 5,
        entry_px: 1,
        exit_px: 1.1,
        open_notional_u: 100,
      },
      {
        coin: "ETH",
        lead_id: "1",
        status: "done",
        pnl_pct: -3,
        r: -2,
        entry_px: 1,
        exit_px: 1.03,
        open_notional_u: 100,
      },
    ],
    open: [
      {
        coin: "SOL",
        lead_id: "1",
        status: "open",
        pnl_pct: 5,
        entry_px: 1,
        mark_price: 1.05,
        open_notional_u: 50,
      },
    ],
    open_notional_meta: { default_open_notional_u: 100 },
  });
  assert.equal(detail.stat.total_pnl_pct, 9.5);
  assert.equal(detail.stat.count, 2);
});

test("copy leg yield uses notional multiple not raw ROE sum", () => {
  const mean = 100;
  const hist = [
    { lead_id: "x", status: "done", pnl_pct: 20, open_notional_u: 5 },
    { lead_id: "x", status: "done", pnl_pct: 20, open_notional_u: 5 },
  ];
  const raw = computeCumulativeReturnPct(hist);
  const weighted = computeCumulativeReturnPct(hist, {
    copyWeighted: true,
    defaultOpenNotionalU: mean,
  });
  assert.equal(raw, 40);
  assert.equal(weighted, 2);
});

test("reconcileBloggerRowYield fills r from prices when stored zero", () => {
  const row = reconcileBloggerRowYield({
    side: "long",
    entry_px: 38.99,
    exit_px: 38.86,
    r: 0,
    pnl_pct: 0,
    status: "done",
  });
  assert.ok(Number(row.pnl_pct) < 0);
  assert.ok(Number(row.r) < 0);
});

test("reconcileBloggerRowYield prefers 1x price move over leveraged pnl", () => {
  const row = reconcileBloggerRowYield({
    side: "short",
    entry_px: 4.506,
    exit_px: 4.866,
    pnl_pct: 8,
    status: "done",
  });
  assert.ok(Number(row.pnl_pct) < -7);
  assert.equal(Number(row.pnl_pct_leveraged), 8);
});

test("reconcileBloggerRowYield keeps copy lead ROE when exit_px stale equals entry", () => {
  const row = reconcileBloggerRowYield({
    lead_id: "5298756035999092224",
    side: "short",
    entry_px: 1536.65,
    exit_px: 1536.65,
    pnl_pct: -5.4537,
    status: "done",
  });
  assert.equal(row.pnl_pct, -5.4537);
  assert.equal(row.yield_basis, "copy_settlement_roe");
  assert.equal(row.exit_px_stale_placeholder, true);
  assert.equal(formatBloggerExitPx(row), "–");
  assert.ok(formatBloggerYieldPct(row).includes("ROE"));
});

test("mergeBloggerRowsBySymbolOpenWindow 1h cluster tags 短期加仓", () => {
  const base = Date.parse("2026-11-30T20:10:00+08:00");
  const rows = [
    {
      id: "a",
      coin: "SOXL",
      side: "long",
      status: "open",
      entry_px: 40,
      mark_price: 41,
      open_time: new Date(base).toISOString(),
    },
    {
      id: "b",
      coin: "SOXL",
      side: "long",
      status: "open",
      entry_px: 42,
      mark_price: 41,
      open_time: new Date(base + 45 * 60_000).toISOString(),
    },
    {
      id: "c",
      coin: "SOXL",
      side: "long",
      status: "open",
      entry_px: 50,
      mark_price: 52,
      open_time: new Date(base + 3 * 3_600_000).toISOString(),
    },
  ];
  const merged = mergeBloggerRowsBySymbolOpenWindow(rows);
  assert.equal(merged.length, 2);
  const cluster = merged.find((r) => Number(r.merged_leg_count) === 2);
  assert.ok(cluster);
  assert.equal(cluster.merge_tag, MERGE_TAG_ADD);
  assert.ok(Math.abs(Number(cluster.pnl_pct)) < 0.05);
  assert.notEqual(Number(cluster.pnl_pct), 2.5);
});

test("merge same-direction cluster recomputes one price-move pnl not sum", () => {
  const base = Date.parse("2026-12-01T20:00:00+08:00");
  const mark = 43.65;
  const merged = mergeBloggerRowsBySymbolOpenWindow([
    {
      id: "s1",
      coin: "SOXL",
      side: "short",
      status: "open",
      entry_px: 35.14,
      mark_price: mark,
      open_time: new Date(base).toISOString(),
    },
    {
      id: "s2",
      coin: "SOXL",
      side: "short",
      status: "open",
      entry_px: 35.14,
      mark_price: mark,
      open_time: new Date(base + 10 * 60_000).toISOString(),
    },
    {
      id: "s3",
      coin: "SOXL",
      side: "short",
      status: "open",
      entry_px: 35.14,
      mark_price: mark,
      open_time: new Date(base + 20 * 60_000).toISOString(),
    },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].merge_tag, MERGE_TAG_ADD);
  assert.equal(Number(merged[0].merged_leg_count), 3);
  assert.equal(merged[0].open_time, new Date(base).toISOString());
  const pnl = Number(merged[0].pnl_pct);
  assert.ok(Math.abs(pnl + 24.22) < 0.1);
  assert.ok(Math.abs(pnl + 69.66) > 10);
});

test("merge two longs same entry uses one unrealized pct", () => {
  const base = Date.parse("2026-12-01T18:00:00+08:00");
  const mark = 41.65;
  const merged = mergeBloggerRowsBySymbolOpenWindow([
    {
      id: "l1",
      coin: "SOXL",
      side: "long",
      status: "open",
      entry_px: 51.38,
      mark_price: mark,
      open_time: new Date(base).toISOString(),
    },
    {
      id: "l2",
      coin: "SOXL",
      side: "long",
      status: "open",
      entry_px: 51.38,
      mark_price: mark,
      open_time: new Date(base + 15 * 60_000).toISOString(),
    },
  ]);
  assert.equal(merged.length, 1);
  const pnl = Number(merged[0].pnl_pct);
  assert.ok(Math.abs(pnl + 18.94) < 0.1);
  assert.ok(Math.abs(pnl + 37.8) > 5);
});

test("merge mixed long short within 1h keeps separate legs (no 混合多空)", () => {
  const base = Date.parse("2026-11-30T20:00:00+08:00");
  const merged = mergeBloggerRowsBySymbolOpenWindow([
    {
      id: "1",
      coin: "SOXL",
      side: "long",
      open_time: new Date(base).toISOString(),
      close_time: "2026-11-30T20:05:00+08:00",
      pnl_pct: 1,
    },
    {
      id: "2",
      coin: "SOXL",
      side: "short",
      open_time: new Date(base + 30 * 60_000).toISOString(),
      close_time: "2026-11-30T20:40:00+08:00",
      pnl_pct: -0.5,
    },
  ]);
  assert.equal(merged.length, 2);
  const longLeg = merged.find((r) => r.id === "1");
  const shortLeg = merged.find((r) => r.id === "2");
  assert.ok(longLeg);
  assert.ok(shortLeg);
  assert.equal(longLeg.merge_tag, undefined);
  assert.equal(shortLeg.merge_tag, undefined);
  assert.equal(Number(longLeg.pnl_pct), 1);
  assert.equal(Number(shortLeg.pnl_pct), -0.5);
});

test("merge long short long within 1h yields three rows", () => {
  const base = Date.parse("2026-11-30T20:00:00+08:00");
  const merged = mergeBloggerRowsBySymbolOpenWindow([
    { id: "a", coin: "ETH", side: "long", open_time: new Date(base).toISOString(), pnl_pct: 1 },
    {
      id: "b",
      coin: "ETH",
      side: "short",
      open_time: new Date(base + 20 * 60_000).toISOString(),
      pnl_pct: -0.3,
    },
    {
      id: "c",
      coin: "ETH",
      side: "long",
      open_time: new Date(base + 40 * 60_000).toISOString(),
      pnl_pct: 0.8,
    },
  ]);
  assert.equal(merged.length, 3);
  assert.ok(!merged.some((r) => r.merge_tag === MERGE_TAG_MIXED));
});

test("alignPnlSnapshotLatestToOpenRows drops snapshot legs not in open table", () => {
  const aligned = alignPnlSnapshotLatestToOpenRows(
    [
      { id: "a", coin: "BTC", side: "short", pnl_pct: 10 },
      { id: "b", coin: "ETH", side: "short", pnl_pct: 5 },
    ],
    {
      total_unrealized_pnl_pct: -900,
      rows: [
        { id: "a", pnl_pct: 10 },
        { id: "b", pnl_pct: 5 },
        { id: "ghost", pnl_pct: -800 },
      ],
    },
  );
  assert.equal(aligned.rows.length, 2);
  assert.equal(aligned.total_unrealized_pnl_pct, 15);
});

test("merge copy small-notional legs within 2h into nearby same-side row", () => {
  const base = Date.parse("2026-12-10T10:00:00+08:00");
  const meanU = 1000;
  const merged = mergeBloggerRowsBySymbolOpenWindow(
    [
      {
        id: "big",
        lead_id: "L1",
        coin: "ETH",
        side: "long",
        status: "done",
        pnl_pct: 5,
        open_notional_u: 800,
        entry_px: 3000,
        exit_px: 3150,
        open_time: new Date(base).toISOString(),
        close_time: "2026-12-10T11:00:00+08:00",
      },
      {
        id: "tiny",
        lead_id: "L1",
        coin: "ETH",
        side: "long",
        status: "done",
        pnl_pct: 0.5,
        open_notional_u: 150,
        entry_px: 3010,
        exit_px: 3025,
        open_time: new Date(base + 90 * 60_000).toISOString(),
        close_time: "2026-12-10T11:30:00+08:00",
      },
    ],
    { copyLead: true, defaultOpenNotionalU: meanU },
  );
  assert.equal(merged.length, 1);
  assert.equal(Number(merged[0].merged_leg_count), 2);
});

test("merge copy micro-scalp cluster to first open not sum of tiny ROEs", () => {
  const base = Date.parse("2026-12-10T21:20:00+08:00");
  const lead = "lead-buddy";
  const shellLeg = (id, minOff, roe, exitPx, closeIso) => ({
    id,
    lead_id: lead,
    coin: "SHELL",
    side: "long",
    status: "done",
    pnl_pct: roe,
    entry_px: 0.02816,
    exit_px: exitPx,
    open_time: new Date(base + minOff * 60_000).toISOString(),
    close_time: closeIso,
  });
  const rows = [
    shellLeg("m1", 4, 38.71, 0.03906, "2026-12-14T22:28:00+08:00"),
    shellLeg("m2", 5, 0.69, 0.02922, "2026-12-10T21:51:00+08:00"),
    shellLeg("m3", 6, 0.84, 0.02878, "2026-12-10T21:31:00+08:00"),
    shellLeg("m4", 7, -0.64, 0.02849, "2026-12-10T21:25:00+08:00"),
  ];
  const merged = mergeBloggerRowsBySymbolOpenWindow(rows, { copyLead: true });
  assert.equal(merged.length, 1, "micro-scalp legs should merge to one row");
  assert.equal(Number(merged[0].merged_leg_count), 4);
  const naiveSum = rows.reduce((s, r) => s + r.pnl_pct, 0);
  const pnl = Number(merged[0].pnl_pct);
  assert.ok(Math.abs(pnl - naiveSum) > 5, "must not sum each micro ROE");
  assert.ok(Math.abs(pnl - 38.71) < 3, "one price-move from first open to last close");
});

test("applySnapshotPnlToOpenRows matches snapshot by id", () => {
  const open = applySnapshotPnlToOpenRows(
    [{ id: "x1", coin: "SOXL", side: "long", status: "open", entry_px: 40, r: 0 }],
    [{ id: "x1", pnl_pct: 2.4, mark_price: 40.96 }],
  );
  assert.equal(open[0].pnl_pct, 2.4);
  assert.equal(open[0].mark_price, 40.96);
});

test("enrichBloggerDetailForDisplay snapshot total sums merged row pnl not legs", () => {
  const detail = enrichBloggerDetailForDisplay({
    open: [
      {
        id: "o1",
        coin: "SOXL",
        side: "long",
        status: "open",
        entry_px: 51.38,
        open_time: "2026-12-01T20:00:00+08:00",
      },
      {
        id: "o2",
        coin: "SOXL",
        side: "long",
        status: "open",
        entry_px: 51.38,
        open_time: "2026-12-01T20:15:00+08:00",
      },
    ],
    history: [],
    pnl_snapshots: {
      latest: {
        snapshot_at: "2026-12-01T14:41:00+08:00",
        rows: [
          {
            id: "o1",
            coin: "SOXL",
            side: "long",
            entry_px: 51.38,
            mark_price: 41.65,
            pnl_pct: -18.94,
            open_time: "2026-12-01T20:00:00+08:00",
          },
          {
            id: "o2",
            coin: "SOXL",
            side: "long",
            entry_px: 51.38,
            mark_price: 41.65,
            pnl_pct: -18.94,
            open_time: "2026-12-01T20:15:00+08:00",
          },
        ],
      },
    },
  });
  assert.equal(detail.open.length, 1);
  assert.equal(detail.pnl_snapshots.latest.rows.length, 1);
  assert.ok(Math.abs(Number(detail.pnl_snapshots.latest.total_unrealized_pnl_pct) + 18.94) < 0.1);
});

test("sanitizeHistoryRowCloseFields signal row drops copied close", () => {
  const row = sanitizeHistoryRowCloseFields({
    status: "signal",
    open_time: "2026-11-23T22:05:00+08:00",
    close_time: "2026-11-23T22:05:00+08:00",
    entry_px: 160.848,
    exit_px: 160.848,
    r: 19.21,
  });
  assert.equal(row.close_time, null);
  assert.equal(row.exit_px, null);
  assert.equal(formatKolvipSigCloseTime(row).display, "–");
});

test("sanitizeHistoryRowCloseFields settled keeps close when prices differ", () => {
  const row = sanitizeHistoryRowCloseFields({
    status: "done",
    open_time: "2026-11-28T15:02:03+08:00",
    close_time: "2026-11-28T15:02:47+08:00",
    entry_px: 0.027796,
    exit_px: 0.028883,
    r: 3.91,
  });
  assert.ok(row.close_time);
  assert.equal(row.exit_px, 0.028883);
});

test("sanitizeHistoryRowCloseFields drops fake close when time and price match entry", () => {
  const row = sanitizeHistoryRowCloseFields({
    status: "done",
    open_time: "2026-11-24T20:07:00+08:00",
    close_time: "2026-11-24T20:07:00+08:00",
    entry_px: 843.226,
    exit_px: 843.226,
  });
  assert.equal(row.close_time, null);
  assert.equal(row.exit_px, null);
});

test("enrichBloggerDetailForDisplay merges snapshot rows", () => {
  const detail = enrichBloggerDetailForDisplay({
    stat: { count: 2, wins: 1, losses: 1, win_rate: 50, r: 0 },
    open: [],
    history: [
      {
        id: "h1",
        coin: "SOXL",
        side: "long",
        open_time: "2026-11-30T20:10:00+08:00",
        close_time: "11-30, 21:00:00",
        entry_px: 38.99,
        exit_px: 38.86,
        r: 0,
        status: "done",
      },
    ],
    pnl_snapshots: {
      latest: {
        snapshot_at: "2026-12-01T12:00:00.000Z",
        rows: [
          {
            id: "o1",
            coin: "SOXL",
            side: "long",
            entry_px: 40,
            mark_price: 40.8,
            open_time: "2026-12-01T08:00:00+08:00",
            pnl_pct: 2,
          },
          {
            id: "o2",
            coin: "SOXL",
            side: "long",
            entry_px: 42,
            mark_price: 40.8,
            open_time: "2026-12-01T08:20:00+08:00",
            pnl_pct: -2.86,
          },
        ],
      },
    },
  });
  assert.equal(formatKolvipSigCloseTime(detail.history[0]).display, "2026-11-30 21:00");
  assert.equal(detail.pnl_snapshots.latest.rows.length, 1);
  assert.equal(detail.pnl_snapshots.latest.rows[0].merge_tag, MERGE_TAG_ADD);
});