import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCopyLeadProfile,
  mergeEnabledCopyLeadsIntoRankList,
  parseTradeTimeMs,
} from "./copy-lead-profile.js";

test("mergeEnabledCopyLeadsIntoRankList 7d does not stamp last_30d trip_count", () => {
  const merged = mergeEnabledCopyLeadsIntoRankList(
    [],
    [{ id: "5221328836951983617", name: "Eth孙满仓", enabled: true }],
    { 5221328836951983617: { trip_count: 36, win_rate_pct: 70, sum_actual_r: 3 } },
    {},
    { sigRange: "7" },
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].count, 0);
});

test("mergeEnabledCopyLeadsIntoRankList adds enabled lead with zero trips", () => {
  const list = [{ name: "熬鹰", count: 5, ranked: true, win_rate: 60 }];
  const merged = mergeEnabledCopyLeadsIntoRankList(
    list,
    [
      { id: "901", name: "阿哲实记", enabled: true },
      { id: "507", name: "熬鹰", enabled: true },
    ],
    {},
    { 901: "阿哲实记" },
  );
  assert.equal(merged.length, 2);
  const azhe = merged.find((r) => r.name === "阿哲实记");
  assert.ok(azhe);
  assert.equal(azhe.count, 0);
  assert.equal(azhe.ranked, false);
  assert.equal(azhe.win_rate, null);
  assert.equal(azhe.leadId, "901");
});

test("buildCopyLeadProfile marks window and coverage from card times", () => {
  const profile = buildCopyLeadProfile({
    name: "测试带单",
    sigRange: "30",
    cards: [
      {
        created_at: "2026-11-01T08:00:00+08:00",
        signal: {
          direction: "long",
          copy_settlement: { status: "settled", net_u_5: 120 },
          copy_round_legs: {
            open_time: "2026-11-01T08:00:00+08:00",
            close_time: "2026-11-01T20:00:00+08:00",
          },
        },
      },
      {
        created_at: "2026-11-25T10:00:00+08:00",
        signal: {
          direction: "short",
          copy_settlement: { status: "settled", net_u_5: 80 },
          copy_round_legs: {
            open_time: "2026-11-25T10:00:00+08:00",
            close_time: "2026-11-26T10:00:00+08:00",
          },
        },
      },
    ],
    history: [
      { status: "done", side: "long", r: 1, open_time: "2026-11-01T08:00:00+08:00" },
      { status: "done", side: "short", r: -0.5, open_time: "2026-11-25T10:00:00+08:00" },
    ],
    open: [],
    stat: { wins: 1, losses: 1, win_rate: 50 },
    leadRow: { trip_count: 2, win_rate_pct: 50, sum_actual_r: 0.5 },
    leadConfig: { id: "1", name: "测试带单", aum: 50000 },
    syncedAt: "2026-11-30T12:00:00.000Z",
  });
  assert.equal(profile.window.api_range, "last_30d");
  assert.ok(profile.window.coverage_from);
  assert.ok(profile.window.coverage_to);
  assert.equal(profile.win_rate_pct, 50);
  assert.equal(profile.style.long_short_ratio, "1:1");
  assert.equal(profile.scale?.value, 50000);
  assert.equal(profile.style.avg_open_notional_u, 100);
  assert.ok(profile.style.avg_hold_hours > 0);
});

test("buildCopyLeadProfile all range uses local label", () => {
  const profile = buildCopyLeadProfile({
    name: "X",
    sigRange: "all",
    history: [{ status: "done", r: 1, open_time: "2026-09-01T08:00:00+08:00" }],
    open: [],
    stat: { win_rate: 100, count: 1 },
    window: {
      label: "全部（本地已同步数据）",
      local_all: true,
      coverage_from: "2026-09-01T08:00:00.000Z",
      coverage_to: "2026-11-30T08:00:00.000Z",
    },
  });
  assert.equal(profile.window.local_all, true);
  assert.match(profile.window.label, /本地/);
  assert.equal(profile.win_rate_pct, 100);
});

test("parseTradeTimeMs accepts seconds timestamp", () => {
  const ms = parseTradeTimeMs(1_700_000_000);
  assert.equal(ms, 1_700_000_000_000);
});