import assert from "node:assert/strict";
import test from "node:test";
import {
  isTelegramShowRankHoldExpired,
  telegramShowRankPathEndMs,
} from "./telegram-show-rank-hold.js";

test("48h hold caps path end before window end", () => {
  const entry = Date.parse("2026-01-01T00:00:00.000Z");
  const windowEnd = entry + 7 * 24 * 3_600_000;
  const now = entry + 50 * 3_600_000;
  const end = telegramShowRankPathEndMs(entry, windowEnd, now);
  assert.equal(end, entry + 48 * 3_600_000);
});

test("hold not expired before 48h", () => {
  const entry = Date.now() - 24 * 3_600_000;
  assert.equal(isTelegramShowRankHoldExpired(entry), false);
});

test("hold expired at 48h", () => {
  const entry = Date.now() - 49 * 3_600_000;
  assert.equal(isTelegramShowRankHoldExpired(entry), true);
});