import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isCopyLeadAutotradeEnabled,
  loadCopyTradingLeadsById,
  parseCopyLeadsYaml,
} from "./binance-copy-signals-config.js";
import {
  copyCardAutotradeEnabled,
  copyCardTradeId,
  copyAutotradeDedupeKey,
  isCopyAutotradeCloseEvent,
  isCopyAutotradeOpenEvent,
  shouldAutotradeCopyOperateCard,
  copyOperateCardToAutoTradeFields,
} from "./binance-copy-autotrade.js";
import { isAutoTradeChannel } from "./trade-platform-toggles.js";
import { buildCopyLeadSourceEntries, copyLeadRowsToFeedSources, mapOperateCopyTradeCard } from "./taskos-live-feed.js";

test("parseCopyLeadsYaml reads favorite and autotrade", () => {
  const leads = parseCopyLeadsYaml(`
leads:
- id: '1'
  name: A
  favorite: true
  autotrade: true
  enabled: true
- id: '2'
  name: B
  enabled: true
`);
  assert.equal(leads.length, 2);
  assert.equal(leads[0].favorite, true);
  assert.equal(leads[0].autotrade, true);
  assert.equal(leads[1].autotrade, false);
});

test("copy lead catalog and priority card carry favorite", () => {
  const rows = buildCopyLeadSourceEntries({
    leads: [
      { id: "5230099962881911809", name: "IMPERIAL", enabled: true, favorite: true, autotrade: true },
      { id: "2", name: "Other", enabled: true },
    ],
  });
  assert.equal(rows[0].favorite, true);
  assert.equal(rows[0].autotrade, true);
  const sources = copyLeadRowsToFeedSources(rows);
  const fav = sources.find((s) => s.leadId === "5230099962881911809");
  assert.equal(fav?.favorite, true);
  const mapped = mapOperateCopyTradeCard({
    source_mode: "binance_copy_trading",
    list_id: "binance:copy:5230099962881911809",
    author: "IMPERIAL",
    favorite: true,
    autotrade: true,
    tweet_id: "open-99",
    content_id: "open-99",
    created_at: "2026-12-04T12:00:00+08:00",
    signal: {
      coins: ["BTCUSDT"],
      direction: "long",
      raw_action: "开多",
      entry: "90000",
      copy_settlement: { status: "open", role: "open" },
      copy_path: { stop_price: 88000 },
    },
  });
  assert.ok(mapped?.favorite);
  assert.ok(mapped?.meta?.autotrade);
});

test("autotrade channel gate for copy_lead id", () => {
  const yaml = `
leads:
- id: '5230099962881911809'
  name: IMPERIAL
  autotrade: true
  enabled: true
`;
  const leads = parseCopyLeadsYaml(yaml);
  const byId = new Map(leads.map((l) => [String(l.id), l]));
  assert.equal(isCopyLeadAutotradeEnabled("5230099962881911809", byId), true);
  assert.equal(isAutoTradeChannel("copy_lead_5230099962881911809"), true);
  assert.equal(isAutoTradeChannel("copy_lead_2"), false);
});

test("open copy card with autotrade maps trade fields", () => {
  const card = {
    autotrade: true,
    list_id: "binance:copy:5230099962881911809",
    user_handle: "copy-5230099962881911809",
    signal: {
      coins: ["ETHUSDT"],
      direction: "short",
      raw_action: "开空",
      entry: "3000",
      copy_settlement: { status: "open" },
      copy_path: { stop_price: 3100 },
    },
  };
  assert.equal(shouldAutotradeCopyOperateCard(card), true);
  assert.equal(isCopyAutotradeOpenEvent(card), true);
  assert.equal(copyCardAutotradeEnabled(card), true);
  const fields = copyOperateCardToAutoTradeFields(card);
  assert.equal(fields.channelId, "copy_lead_5230099962881911809");
  assert.equal(fields.direction, "SHORT");
  assert.equal(fields.parsed.stopLoss, "3100");
});

test("close copy card triggers autotrade with separate dedupe key", () => {
  const card = {
    autotrade: true,
    list_id: "binance:copy:5230099962881911809",
    tweet_id: "674d2851c8d4c21c1792",
    signal: {
      direction: "short",
      raw_action: "平仓",
      copy_settlement: { role: "close", status: "settled" },
    },
  };
  assert.equal(isCopyAutotradeCloseEvent(card), true);
  assert.equal(isCopyAutotradeOpenEvent(card), false);
  assert.equal(shouldAutotradeCopyOperateCard(card), true);
  assert.match(copyAutotradeDedupeKey(card), /^5230099962881911809:close:/);
});

test("copyCardTradeId uses distinct ids for hex content_id (no 2147483647 pile-up)", () => {
  const a = copyCardTradeId({ tweet_id: "eba77a262cf30d494df0", content_id: "eba77a262cf30d494df0" });
  const b = copyCardTradeId({ tweet_id: "6bfb138b1785500243c3", content_id: "6bfb138b1785500243c3" });
  assert.notEqual(a, b);
  assert.notEqual(a, 2_147_483_647);
  assert.notEqual(b, 2_147_483_647);
});

test("loadCopyTradingLeadsById reads project yaml when present", () => {
  const map = loadCopyTradingLeadsById();
  const imperial = map.get("5230099962881911809");
  if (imperial) {
    assert.equal(imperial.autotrade, true);
    assert.equal(imperial.favorite, true);
  }
});