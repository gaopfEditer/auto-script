import assert from "node:assert/strict";
import test from "node:test";

import {
  keepLastGoodItems,
  mergeAutoscriptFeedSnapshot,
  applyLivePriorityCard,
} from "./priority-miniapp-feed.js";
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

test("filterItemsByRange respects Hong Kong today", () => {
  const now = new Date("2026-11-30T12:00:00+08:00");
  const inside = sample("in", "autoscript_cards", "2026-11-30T03:00:00.000Z");
  const outside = sample("out", "autoscript_cards", "2026-11-28T03:00:00.000Z");
  const filtered = filterItemsByRange([inside, outside], parseRangeKey("today"), now);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, "in");
  assert.equal(itemInRange(outside, "today", now), false);
});