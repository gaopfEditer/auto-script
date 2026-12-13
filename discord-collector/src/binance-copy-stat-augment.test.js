import assert from "node:assert/strict";
import { test } from "node:test";
import {
  augmentCopyRankRowFromLeadRow,
  augmentCopyStatFromLeadRow,
  buildCopySettledCountNote,
  pickOfficialCopyWinsLosses,
} from "./binance-copy-stat-augment.js";
import { mergeEnabledCopyLeadsIntoRankList } from "./copy-lead-profile.js";

const lead30 = { trip_count: 36, win_rate_pct: 70, sum_actual_r: 5.2, sum_net_u: 120 };

test("rank all augments existing row 6 local -> 36 official", () => {
  const list = [
    {
      name: "Eth孙满仓",
      leadId: "lid-eth",
      count: 6,
      win_rate: 50,
      r: 1,
      pl: "10U",
      ranked: true,
    },
  ];
  const merged = mergeEnabledCopyLeadsIntoRankList(
    list,
    [{ id: "lid-eth", name: "Eth孙满仓", enabled: true }],
    { "lid-eth": lead30 },
    {},
    { sigRange: "all", byLead30: { "lid-eth": lead30 } },
  );
  assert.equal(merged[0].count, 36);
  assert.equal(merged[0].win_rate, 70);
  assert.ok(merged[0].count >= 30);
});

test("7d uses last_7d by_lead not last_30d", () => {
  const list = [{ name: "Eth孙满仓", leadId: "1", count: 0, win_rate: 0, r: 0, pl: "–" }];
  const merged = mergeEnabledCopyLeadsIntoRankList(
    list,
    [{ id: "1", name: "Eth孙满仓", enabled: true }],
    { 1: { trip_count: 8, win_rate_pct: 60, sum_actual_r: 2 } },
    {},
    {
      sigRange: "7",
      byLead30: { 1: lead30 },
    },
  );
  assert.equal(merged[0].count, 8);
  assert.notEqual(merged[0].count, 36);
});

test("augmentCopyStatFromLeadRow 7d uses official when cards sparse", () => {
  const base = { count: 0, wins: 0, losses: 0, sumR: 0, sumU: 0, winRate: 0 };
  const next = augmentCopyStatFromLeadRow("7", base, { trip_count: 12, win_rate_pct: 55 });
  assert.equal(next.count, 12);
  assert.equal(next.winRate, 55);
});

test("7d ignores inflated official trip_count vs local deduped rows", () => {
  const base = { count: 18, wins: 10, losses: 8, sumR: 3, sumU: 40, winRate: 55.6 };
  const next = augmentCopyStatFromLeadRow("7", base, {
    trip_count: 146,
    win_rate_pct: 86,
    sum_actual_r: 67.67,
    sum_net_u: 287.3,
  });
  assert.equal(next.count, 18);
  assert.equal(next.winRate, 55.6);
});

test("7d uses official sum_actual_r when card sumR is zero and counts align", () => {
  const base = { count: 18, wins: 16, losses: 2, sumR: 0, sumU: null, winRate: 88.9 };
  const next = augmentCopyStatFromLeadRow("7", base, {
    trip_count: 18,
    win_rate_pct: 88.9,
    sum_actual_r: 12.4,
    sum_net_u: 88,
  });
  assert.equal(next.sumR, 12.4);
  assert.equal(next.count, 18);
});

test("buildCopySettledCountNote when official exceeds local rows", () => {
  assert.equal(buildCopySettledCountNote(36, 6), "官方已结算 36，本地明细 6");
  assert.equal(buildCopySettledCountNote(6, 6), null);
});

test("pickOfficialCopyWinsLosses requires explicit wins and losses matching trip_count", () => {
  assert.equal(pickOfficialCopyWinsLosses({ trip_count: 10, win_count: 8 }, 10), null);
  const ok = pickOfficialCopyWinsLosses({ trip_count: 36, wins: 33, losses: 3 }, 36);
  assert.deepEqual(ok, { wins: 33, losses: 3 });
  assert.equal(pickOfficialCopyWinsLosses({ trip_count: 36, wins: 33, losses: 2 }, 36), null);
});

test("augmentCopyRankRowFromLeadRow all floor via byLead30", () => {
  const row = augmentCopyRankRowFromLeadRow(
    "all",
    { name: "X", count: 6, win_rate: 50, r: 1, pl: "1U" },
    { trip_count: 6 },
    { byLead30: lead30 },
  );
  assert.equal(row.count, 36);
});