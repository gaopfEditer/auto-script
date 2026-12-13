import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { canRetryMissedOpen, createMissedOpenRecord, missedOpenExpired } from "./seven-vip-missed-open.js";
import { SEVEN_VIP_MAX_HOLD_MS } from "./seven-vip-constants.js";

describe("Seven VIP missed open gate", () => {
  it("blocks delayed long retry while mark is below signal price", () => {
    assert.equal(canRetryMissedOpen("做多", 100, 99), false);
    assert.equal(canRetryMissedOpen("做多", 100, 95), false);
  });

  it("allows delayed long retry when mark is at or above signal price", () => {
    assert.equal(canRetryMissedOpen("做多", 100, 100), true);
    assert.equal(canRetryMissedOpen("做多", 100, 101), true);
  });

  it("blocks delayed short retry while mark is above signal price", () => {
    assert.equal(canRetryMissedOpen("做空", 100, 101), false);
    assert.equal(canRetryMissedOpen("做空", 100, 105), false);
  });

  it("allows delayed short retry when mark is at or below signal price", () => {
    assert.equal(canRetryMissedOpen("做空", 100, 100), true);
    assert.equal(canRetryMissedOpen("做空", 100, 99), true);
  });

  it("expires missed open after 72h from signal", () => {
    const ms = 1_700_000_000_000;
    const row = createMissedOpenRecord({
      channelId: "-1",
      symbol: "BTCUSDT",
      direction: "做多",
      cardId: 1,
      entryTimingPrice: 100,
      signalMs: ms,
      reason: "test",
    });
    assert.equal(row.deadlineMs, ms + SEVEN_VIP_MAX_HOLD_MS);
    assert.equal(missedOpenExpired(row, ms + SEVEN_VIP_MAX_HOLD_MS - 1), false);
    assert.equal(missedOpenExpired(row, ms + SEVEN_VIP_MAX_HOLD_MS), true);
  });
});