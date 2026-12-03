import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  nextKolvipListFetchDelayMs,
  kolvipChannelSpacingMs,
  KOLVIP_LIST_FETCH_PER_HOUR_MIN,
  KOLVIP_LIST_FETCH_PER_HOUR_MAX,
  isKolvipHttpQuietHours,
  msUntilKolvipHttpQuietEnd,
  applyKolvipHttpQuietToDelayMs,
} from "./kolvip-schedule.js";

describe("kolvip-schedule", () => {
  it("next delay stays in the 3–10 per hour window", () => {
    const lo = Math.round(3_600_000 / KOLVIP_LIST_FETCH_PER_HOUR_MAX);
    const hi = Math.round(3_600_000 / KOLVIP_LIST_FETCH_PER_HOUR_MIN);
    let i = 0;
    const delays = Array.from({ length: 400 }, () =>
      nextKolvipListFetchDelayMs({ random: () => {
        i += 1;
        return (i * 17 % 1000) / 1000;
      } })
    );
    for (const d of delays) {
      assert.ok(d >= lo, `delay ${d} < ${lo}`);
      assert.ok(d <= hi, `delay ${d} > ${hi}`);
    }
    const uniq = new Set(delays);
    assert.ok(uniq.size > 10, "delays should not be a metronome");
    assert.equal(nextKolvipListFetchDelayMs({ random: () => 0 }), hi);
    assert.equal(nextKolvipListFetchDelayMs({ random: () => 1 }), lo);
  });

  it("channel spacing is at least 1s plus jitter", () => {
    const samples = Array.from({ length: 50 }, (_, i) =>
      kolvipChannelSpacingMs(800, () => i / 50)
    );
    assert.ok(samples.every((ms) => ms >= 1000));
    assert.ok(Math.min(...samples) >= 1000);
    assert.ok(Math.max(...samples) > Math.min(...samples));
  });
});

describe("kolvip HTTP quiet hours (00:00–09:00 Asia/Hong_Kong)", () => {
  const quiet = { timezone: "Asia/Hong_Kong", startHour: 0, endHour: 9 };

  it("is quiet from midnight up to but not including 09:00 HKT", () => {
    const midnight = new Date("2026-12-02T16:00:00Z"); // 00:00 HKT
    const almostNine = new Date("2026-12-03T00:59:59Z"); // 08:59:59 HKT
    const nine = new Date("2026-12-03T01:00:00Z"); // 09:00 HKT
    const noon = new Date("2026-12-03T04:00:00Z"); // 12:00 HKT
    const evening = new Date("2026-12-03T14:00:00Z"); // 22:00 HKT
    assert.equal(isKolvipHttpQuietHours(midnight, quiet), true);
    assert.equal(isKolvipHttpQuietHours(almostNine, quiet), true);
    assert.equal(isKolvipHttpQuietHours(nine, quiet), false);
    assert.equal(isKolvipHttpQuietHours(noon, quiet), false);
    assert.equal(isKolvipHttpQuietHours(evening, quiet), false);
  });

  it("waits until 09:00 HKT when already in the window", () => {
    const atOne = new Date("2026-12-02T17:00:00Z"); // 01:00 HKT
    const ms = msUntilKolvipHttpQuietEnd(atOne, quiet);
    assert.equal(ms, 8 * 60 * 60 * 1000);
    const atNine = new Date("2026-12-03T01:00:00Z");
    assert.equal(msUntilKolvipHttpQuietEnd(atNine, quiet), 0);
  });

  it("extends a delay that would land inside the quiet window to 09:00", () => {
    const lateEvening = new Date("2026-12-03T15:50:00Z"); // 23:50 HKT
    const twentyMin = 20 * 60 * 1000;
    const delayed = applyKolvipHttpQuietToDelayMs(twentyMin, lateEvening, {
      ...quiet,
      resumeJitterMs: 0,
    });
    // 23:50 + wait should reach 09:00 next morning = 9h 10min
    assert.equal(delayed, (9 * 60 + 10) * 60 * 1000);
  });

  it("can be disabled when start === end or enabled=false", () => {
    const midnight = new Date("2026-12-02T16:00:00Z");
    assert.equal(isKolvipHttpQuietHours(midnight, { ...quiet, enabled: false }), false);
    assert.equal(isKolvipHttpQuietHours(midnight, { ...quiet, startHour: 9, endHour: 9 }), false);
    const d = applyKolvipHttpQuietToDelayMs(60_000, midnight, { ...quiet, enabled: false, resumeJitterMs: 0 });
    assert.equal(d, 60_000);
  });
});
