import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildCopyLeadPortrait,
  buildCopyLeadProfile,
  mergeEnabledCopyLeadsIntoRankList,
  parseTradeTimeMs,
  sanitizeCopyLeadConfig,
} from "./copy-lead-profile.js";

test("mergeEnabledCopyLeadsIntoRankList 7d does not stamp last_30d trip_count", () => {
  const merged = mergeEnabledCopyLeadsIntoRankList(
    [],
    [{ id: "5221328836951983617", name: "Eth孙满仓", enabled: true }],
    { 5221328836951983617: { trip_count: 36, win_rate_pct: 70, sum_actual_r: 3 } },
    {},
    { sigRange: "7", byLead30: { 5221328836951983617: { trip_count: 36 } } },
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].count, 0);
});

test("mergeEnabledCopyLeadsIntoRankList 7d uses last_7d when present", () => {
  const merged = mergeEnabledCopyLeadsIntoRankList(
    [],
    [{ id: "9", name: "Eth孙满仓", enabled: true }],
    { 9: { trip_count: 5, win_rate_pct: 55 } },
    {},
    { sigRange: "7", byLead30: { 9: { trip_count: 36 } } },
  );
  assert.equal(merged[0].count, 5);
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
          notional_usdt: "120000",
          copy_settlement: { status: "settled", role: "round" },
          copy_round_legs: {
            open_notional_usdt: "120000",
            open_time: "2026-11-01T08:00:00+08:00",
            close_time: "2026-11-01T20:00:00+08:00",
          },
        },
      },
      {
        created_at: "2026-11-25T10:00:00+08:00",
        signal: {
          direction: "short",
          notional_usdt: "80000",
          copy_settlement: { status: "settled", role: "round" },
          copy_round_legs: {
            open_notional_usdt: "80000",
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

test("parseTradeTimeMs parses MM-DD, HH:mm:ss in Asia/Shanghai", () => {
  const now = Date.parse("2026-11-30T16:30:00+08:00");
  const ms = parseTradeTimeMs("11-29, 21:23:52", now);
  assert.equal(ms, Date.parse("2026-11-29T21:23:52+08:00"));
  const oldYear = parseTradeTimeMs("01-15, 08:00:00", now);
  assert.equal(oldYear, Date.parse("2026-01-15T08:00:00+08:00"));
});

test("sanitizeCopyLeadConfig keeps tip1 and url", () => {
  const row = sanitizeCopyLeadConfig({
    id: "1",
    name: "测试",
    enabled: true,
    tip1: "杠杆 5x，滚仓注意风控",
    url: "https://example.com/lead",
    secret_key: "drop-me",
  });
  assert.ok(row);
  assert.equal(row.tip1, "杠杆 5x，滚仓注意风控");
  assert.equal(row.url, "https://example.com/lead");
  assert.equal(row.secret_key, undefined);
});

test("buildCopyLeadPortrait high win rate and frequency", () => {
  const text = buildCopyLeadPortrait({
    sigRange: "30",
    winRate: 91.7,
    settledTrips: 36,
    tradeFrequency: { per_day: 2, per_week: 14, basis_days: 30 },
    performance: { sum_r: 169.3, avg_r: 4.7, wins: 33, losses: 3 },
    style: { long_short_ratio: "20:16", avg_hold_hours: 8.5, long_count: 20, short_count: 16 },
    scale: { value: 50000, field: "aum", source: "operate config" },
    tip1: null,
  });
  assert.match(text, /近30天胜率 91\.7%（36 回合）/);
  assert.match(text, /约 2 单\/天、14 单\/周/);
  assert.match(text, /\+169\.3R/);
  assert.match(text, /资产规模约 50000 U/);
  assert.doesNotMatch(text, /配置未提供带单资产规模/);
});

test("buildCopyLeadPortrait missing scale does not invent AUM", () => {
  const text = buildCopyLeadPortrait({
    sigRange: "30",
    winRate: 60,
    settledTrips: 10,
    tradeFrequency: { per_day: 0.5, per_week: 3.5 },
    performance: { sum_r: 2, avg_r: 0.2 },
    style: { long_short_ratio: "–", long_count: 0, short_count: 0 },
    scale: null,
    tip1: "本金约 2000U，5倍杠杆",
  });
  assert.match(text, /配置未提供带单资产规模/);
  assert.match(text, /备注提及：/);
  assert.match(text, /杠杆/);
  assert.doesNotMatch(text, /资产规模约 \d+ U/);
});

test("buildCopyLeadProfile includes portrait and leadRow wins", () => {
  const profile = buildCopyLeadProfile({
    name: "画像测试",
    sigRange: "30",
    history: [],
    open: [],
    stat: { wins: 0, losses: 0 },
    leadRow: { trip_count: 36, win_rate_pct: 91.7, sum_actual_r: 169.3, wins: 33, losses: 3 },
    leadConfig: {
      id: "9",
      name: "画像测试",
      tip1: "滚仓需轻仓",
    },
    syncedAt: "2026-11-30T12:00:00.000Z",
  });
  assert.equal(profile.performance.wins, 33);
  assert.equal(profile.performance.losses, 3);
  assert.ok(profile.portrait);
  assert.equal(profile.summary, profile.portrait);
  assert.match(profile.portrait, /胜率 91\.7%/);
  assert.match(profile.portrait, /备注：滚仓需轻仓/);
  assert.equal(profile.tip1, "滚仓需轻仓");
});