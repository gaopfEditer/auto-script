import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  collapseSameMomentBreakevenLegs,
  findSevenVipPlanTextForOpen,
  isSevenVipStandalonePlanMessage,
  parseSevenVipPlanLevels,
  simulateSevenVipPartialSettlement,
  PLAN_SETTLEMENT_MAX_MS,
} from "./telegram-seven-vip-plan-settlement.js";
import { mergeBloggerRowsBySymbolOpenWindow } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import { openMessagesDb } from "./telegram-backfill-message-resolver.js";
import { parseKolvipSigTimeMs } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";

const MS_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../telegram/.backfill_cache/messages_db/1004431244373.sqlite",
);

const H = 3_600_000;

function mkPos(overrides = {}) {
  const entryMs = Date.parse("2026-12-01T10:00:00Z");
  return {
    symbol: "TEST",
    side: "空",
    entryMs,
    entryPx: 100,
    entryIso: new Date(entryMs).toISOString(),
    openDigest: "open1",
    openText: "#TEST 市價進空",
    tp1: 95,
    tp2: 90,
    tp3: 85,
    stopLoss: 105,
    moveSlToEntryAfterTp1: true,
    channelNotices: [],
    stopOverrides: [],
    klines: [],
    ...overrides,
  };
}

function candle(tsIso, high, low, open = (high + low) / 2) {
  const ts = Date.parse(tsIso);
  return { ts, open, high, low, close: open };
}

test("parseSevenVipPlanLevels", () => {
  const t = `#BTC 第一止盈：95000\n第二止盈：92000\n第三止盈：90000\n止损：98000`;
  const p = parseSevenVipPlanLevels(t);
  assert.equal(p.tp1, 95000);
  assert.equal(p.stopLoss, 98000);
  const defer = parseSevenVipPlanLevels(`止损：先不帶 要出我會通知`);
  assert.equal(defer.stopLoss, null);
  assert.equal(defer.slDeferred, true);
});

test("SL before TP1 closes all three legs", () => {
  const entryMs = Date.parse("2026-12-01T10:00:00Z");
  const legs = simulateSevenVipPartialSettlement(
    mkPos({
      klines: [candle("2026-12-01T11:00:00Z", 106, 104)],
    }),
  );
  const done = legs.filter((r) => r.status === "done");
  assert.equal(done.length, 3);
  assert.ok(done.every((r) => r.settlement_kind === "sl"));
  assert.ok(done.every((r) => r.exit_px === 105));
});

test("TP1 then breakeven closes remainder at entry", () => {
  const entryMs = Date.parse("2026-12-01T10:00:00Z");
  const legs = simulateSevenVipPartialSettlement(
    mkPos({
      klines: [
        candle("2026-12-01T11:00:00Z", 100, 94),
        candle("2026-12-01T12:00:00Z", 101, 99),
      ],
    }),
  );
  const tp1 = legs.find((r) => r.settlement_kind === "tp1");
  const be = legs.filter((r) => r.settlement_kind === "breakeven");
  assert.ok(tp1);
  assert.equal(tp1.exit_px, 95);
  assert.equal(be.length, 1);
  assert.equal(be[0].exit_px, 100);
  assert.equal(be[0].slice_fraction, 2 / 3);
});

test("later channel TP2 survives earlier entry touch", () => {
  const entryMs = Date.parse("2026-12-01T10:00:00Z");
  const tp2Ms = Date.parse("2026-12-01T14:00:00Z");
  const legs = simulateSevenVipPartialSettlement(
    mkPos({
      klines: [
        candle("2026-12-01T11:00:00Z", 100, 94),
        candle("2026-12-01T12:00:00Z", 101, 99),
      ],
      channelNotices: [
        {
          tpIndex: 2,
          ms: tp2Ms,
          iso: new Date(tp2Ms).toISOString(),
          marketPx: 89,
          text: "#TEST TP2觸發止盈平倉",
        },
      ],
    }),
  );
  const tp2 = legs.find((r) => r.settlement_kind === "tp2");
  assert.ok(tp2);
  assert.equal(tp2.exit_px, 89);
  const be = legs.filter((r) => r.settlement_kind === "breakeven");
  assert.equal(be.length, 1);
});

test("72h timeout on remainder", () => {
  const entryMs = Date.parse("2026-12-01T10:00:00Z");
  const timeoutMs = entryMs + PLAN_SETTLEMENT_MAX_MS;
  const legs = simulateSevenVipPartialSettlement(
    mkPos({
      tp1: null,
      tp2: null,
      tp3: null,
      stopLoss: null,
      klines: [
        { ts: timeoutMs, open: 99.5, high: 100, low: 99, close: 99.5 },
      ],
    }),
  );
  const timeouts = legs.filter((r) => r.settlement_kind === "timeout72h");
  assert.equal(timeouts.length, 3);
  assert.equal(timeouts[0].exit_px, 99.5);
});

test("concatenated next-open text is not a standalone plan", () => {
  const concat =
    "#AT 市價進多\n第一止盈：0.115\n第二止盈：0.122\n第三止盈：0.126\n止損：0.105";
  assert.equal(isSevenVipStandalonePlanMessage(concat), false);
});

test("TAG plan binds to TAG open via messages_db timeline", () => {
  if (!fs.existsSync(MS_DB)) return;
  const db = openMessagesDb("-1004431244373");
  assert.ok(db);
  const rows = db
    .prepare(`SELECT ts_ms, text FROM messages WHERE ts_ms >= ? ORDER BY ts_ms ASC`)
    .all(Date.parse("2026-12-11T06:35:00Z"));
  const tagOpenMs = Date.parse("2026-12-11T06:40:28Z");
  const nextOpenMs = Date.parse("2026-12-11T07:30:00Z");
  const planText = findSevenVipPlanTextForOpen(rows, tagOpenMs, nextOpenMs);
  const levels = parseSevenVipPlanLevels(planText);
  assert.equal(levels.tp1, 0.000811);
  assert.equal(levels.stopLoss, 0.000986);
  const wrong = parseSevenVipPlanLevels(
    "#TAG 市價進空\n第一止盈：0.115\n第二止盈：0.122",
  );
  assert.equal(wrong.tp1, 0.115);
  assert.notEqual(levels.tp1, wrong.tp1);
});

test("BTC short plan uses SL 50000 not WOO levels from concatenated card", () => {
  if (!fs.existsSync(MS_DB)) return;
  const db = openMessagesDb("-1004431244373");
  const rows = db
    .prepare(`SELECT ts_ms, text FROM messages WHERE ts_ms >= ? ORDER BY ts_ms ASC`)
    .all(Date.parse("2026-12-09T08:20:00Z"));
  const btcOpenMs = Date.parse("2026-12-09T08:24:11Z");
  const nextOpenMs = Date.parse("2026-12-09T09:00:00Z");
  const planText = findSevenVipPlanTextForOpen(rows, btcOpenMs, nextOpenMs);
  const levels = parseSevenVipPlanLevels(planText);
  assert.equal(levels.stopLoss, 50000);
  assert.equal(levels.tp1, 47798);
});

test("collapse merges twin breakeven slice legs", () => {
  const t = "2026-12-11T12:00:00.000Z";
  const legs = collapseSameMomentBreakevenLegs([
    {
      status: "done",
      settlement_kind: "breakeven",
      open_time: t,
      close_time: t,
      exit_px: 1.1,
      id: "a-s2",
      slice_index: 2,
    },
    {
      status: "done",
      settlement_kind: "breakeven",
      open_time: t,
      close_time: t,
      exit_px: 1.1,
      id: "a-s3",
      slice_index: 3,
    },
  ]);
  assert.equal(legs.length, 1);
  assert.equal(legs[0].slice_fraction, 2 / 3);
  assert.equal(legs[0].remaining_slices, "1/3");
});

test("partial legs are not merged in display", () => {
  const openMs = Date.parse("2026-12-01T10:00:00Z");
  const rows = [
    {
      symbol: "WOO",
      status: "done",
      open_time: new Date(openMs).toISOString(),
      close_time: new Date(openMs + H).toISOString(),
      exit_px: 0.01222,
      settlement_kind: "tp1",
      slice_index: 1,
      entry_px: 0.01273,
      side: "空",
    },
    {
      symbol: "WOO",
      status: "done",
      open_time: new Date(openMs).toISOString(),
      close_time: new Date(openMs + 2 * H).toISOString(),
      exit_px: 0.01273,
      settlement_kind: "breakeven",
      slice_index: 2,
      entry_px: 0.01273,
      side: "空",
    },
  ];
  const merged = mergeBloggerRowsBySymbolOpenWindow(rows);
  assert.equal(merged.length, 2);
});