import assert from "node:assert/strict";
import test from "node:test";

import {
  keepLastGoodItems,
  mergeAutoscriptFeedSnapshot,
  applyLivePriorityCard,
  mergeMiniappBulkWithTelegramDepth,
  miniappTelegramQueueLimit,
  telegramFeedSourceIdsFromCatalog,
} from "./priority-miniapp-feed.js";
import { displayFeedItems, isTelegramFeedNoiseItem } from "../telegram-priority-miniapp/vendor/priority-footer.js";
import {
  filterItemsByRange,
  itemInRange,
  parseRangeKey,
} from "../telegram-priority-miniapp/vendor/priority-footer.js";

const sample = (id, source, at) => ({
  id,
  source,
  type: "priority_card",
  createdAt: at,
  card: { symbol: "BTC", direction: "多" },
  meta: { via: "ocr" },
});

test("keepLastGoodItems retains list while refresh returns empty", () => {
  const cur = [sample("a", "autoscript_cards", "2026-11-30T08:00:00.000Z")];
  const next = keepLastGoodItems(cur, [], { refreshing: true });
  assert.equal(next.length, 1);
  assert.equal(next[0].id, "a");
  const replaced = keepLastGoodItems(cur, [sample("b", "autoscript_cards", "2026-11-30T09:00:00.000Z")], {
    refreshing: true,
  });
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].id, "b");
});

test("mergeAutoscriptFeedSnapshot keeps extended feed on empty refresh", () => {
  const cur = [
    sample("x", "autoscript_cards", "2026-11-30T08:00:00.000Z"),
    sample("y", "pangmao", "2026-11-30T08:01:00.000Z"),
  ];
  const kept = mergeAutoscriptFeedSnapshot(cur, [], { refreshing: true });
  assert.equal(kept.length, 2);
});

test("mergeAutoscriptFeedSnapshot replaces autoscript rows", () => {
  const cur = [sample("old", "autoscript_cards", "2026-11-30T08:00:00.000Z")];
  const merged = mergeAutoscriptFeedSnapshot(cur, [sample("new", "autoscript_cards", "2026-11-30T09:00:00.000Z")]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "new");
});

test("applyLivePriorityCard ingests ws frame", () => {
  const base = [sample("a", "tg_1", "2026-11-30T08:00:00.000Z")];
  const frame = sample("b", "tg_1", "2026-11-30T08:05:00.000Z");
  const out = applyLivePriorityCard(base, frame);
  assert.ok(out.some((it) => it.id === "b"));
});

test("telegram catalog ids and deep merge keep copy while replacing ashley window", () => {
  const catalog = [
    { id: "copy_lead_x", name: "带单" },
    { id: "tg_1002666021235", name: "Ashley" },
    { id: "tg_1006046756625", name: "核动力" },
  ];
  assert.deepEqual(telegramFeedSourceIdsFromCatalog(catalog), [
    "tg_1002666021235",
    "tg_1006046756625",
  ]);
  assert.equal(miniappTelegramQueueLimit("today"), 200);

  const bulk = [
    sample("c1", "copy_lead_x", "2026-12-17T10:00:00.000Z"),
    { id: "noise", source: "tg_1002666021235", createdAt: "2026-12-17T12:00:00.000Z", card: { text: "闲聊" }, meta: { kind: "message", via: "message" } },
  ];
  const deepAshley = [
    { id: "n1", source: "tg_1002666021235", createdAt: "2026-12-17T11:00:00.000Z", card: { text: "marketing" }, meta: { kind: "message", via: "message" } },
    { id: "card-based", source: "tg_1002666021235", createdAt: "2026-12-17T09:00:00.000Z", card: { symbol: "BASED", direction: "空", text: "#BASED 空" }, meta: { kind: "card", via: "card" } },
    { id: "card-mira", source: "tg_1002666021235", createdAt: "2026-12-17T08:00:00.000Z", card: { symbol: "MIRA", direction: "多", text: "#MIRA 多" }, meta: { kind: "card", via: "card" } },
  ];
  const merged = mergeMiniappBulkWithTelegramDepth(bulk, [{ sourceId: "tg_1002666021235", ok: true, items: deepAshley }]);
  assert.ok(merged.some((it) => it.id === "c1"));
  assert.equal(merged.filter((it) => it.source === "tg_1002666021235").length, 3);
  const packed = displayFeedItems(merged, "tg_1002666021235");
  assert.equal(packed.items.length, 2);
  assert.ok(packed.items.some((it) => it.card.symbol === "BASED"));
});

test("emoji win-rate promo card is noise", () => {
  const promo = {
    source: "tg_1002666021235",
    card: { title: "卡片 #932340 🏆勝率1️⃣0️⃣0️⃣哈哈沒有一單止損", text: "待补充" },
    meta: { kind: "card", via: "card" },
  };
  assert.equal(isTelegramFeedNoiseItem(promo), true);
});

test("filterItemsByRange respects Hong Kong today", () => {
  const now = new Date("2026-11-30T12:00:00+08:00");
  const inside = sample("in", "autoscript_cards", "2026-11-30T03:00:00.000Z");
  const outside = sample("out", "autoscript_cards", "2026-11-28T03:00:00.000Z");
  const filtered = filterItemsByRange([inside, outside], parseRangeKey("today"), now);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, "in");
  assert.equal(itemInRange(outside, "today", now), false);
});