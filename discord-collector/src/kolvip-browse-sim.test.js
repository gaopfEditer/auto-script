import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isKolvipBrowseNight,
  nextKolvipBrowseDelayMs,
  nextKolvipBrowseStayMs,
  parseKolvipBrowseAction,
  pickKolvipBrowseAction,
  resolveKolvipBrowseSimConfig,
  hourInTimeZone,
} from "./kolvip-browse-sim.js";

const cfg = {
  timezone: "Asia/Hong_Kong",
  nightStartHour: 23,
  nightEndHour: 8,
  dayActionsPerHourMin: 1,
  dayActionsPerHourMax: 3,
  nightActionsPerHourMin: 0,
  nightActionsPerHourMax: 1,
  stayMsMin: 8000,
  stayMsMax: 60000,
  actions: ["top1", "top2", "channel1", "channel2"],
};

describe("kolvip-browse-sim", () => {
  it("parses official-style action names", () => {
    assert.deepEqual(parseKolvipBrowseAction("top1"), { kind: "top", index: 1 });
    assert.deepEqual(parseKolvipBrowseAction("top2"), { kind: "top", index: 2 });
    assert.deepEqual(parseKolvipBrowseAction("channel1"), { kind: "channel", index: 1 });
    assert.deepEqual(parseKolvipBrowseAction("频道2"), { kind: "channel", index: 2 });
    assert.equal(parseKolvipBrowseAction("noop"), null);
  });

  it("picks among configured actions", () => {
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
      const a = pickKolvipBrowseAction(cfg, () => i / 40);
      assert.ok(a);
      seen.add(`${a.kind}${a.index}`);
    }
    assert.ok(seen.has("top1"));
    assert.ok(seen.has("channel2"));
  });

  it("treats 23:00–08:00 Asia/Hong_Kong as night", () => {
    // 2026-12-03 15:00 UTC = 23:00 HKT; 2026-12-02 16:00 UTC = 00:00 HKT
    const night = new Date("2026-12-03T15:30:00Z");
    const morning = new Date("2026-12-03T00:00:00Z"); // 08:00 HKT, end exclusive
    const afternoon = new Date("2026-12-03T06:00:00Z"); // 14:00 HKT
    assert.equal(hourInTimeZone(night, "Asia/Hong_Kong"), 23);
    assert.equal(isKolvipBrowseNight(night, cfg), true);
    assert.equal(isKolvipBrowseNight(morning, cfg), false);
    assert.equal(isKolvipBrowseNight(afternoon, cfg), false);
  });

  it("night delays can be much longer than daytime (almost idle)", () => {
    const dayNow = new Date("2026-12-03T06:00:00Z"); // 14:00 HKT
    const nightNow = new Date("2026-12-03T16:00:00Z"); // 00:00 HKT
    const dayDelay = nextKolvipBrowseDelayMs(cfg, dayNow, () => 0); // min 1/hour = 1h
    const nightIdle = nextKolvipBrowseDelayMs(cfg, nightNow, () => 0); // min 0 → long idle
    assert.ok(dayDelay <= 3_600_000);
    assert.ok(nightIdle >= 30 * 60_000);
    const dayMax = nextKolvipBrowseDelayMs(cfg, dayNow, () => 1); // 3/hour
    assert.ok(dayMax >= 1_200_000 - 1);
    assert.ok(dayMax <= 3_600_000);
  });

  it("stay duration is between configured bounds", () => {
    const a = nextKolvipBrowseStayMs(cfg, () => 0);
    const b = nextKolvipBrowseStayMs(cfg, () => 1);
    assert.equal(a, 8000);
    assert.equal(b, 60000);
  });

  it("can be turned off via file enabled=false", () => {
    const resolved = resolveKolvipBrowseSimConfig({ file: { enabled: false } });
    // env may override in this process; only assert when env unset
    if (process.env.KOLVIP_BROWSE_SIM_ENABLED === undefined) {
      assert.equal(resolved.enabled, false);
    }
  });
});
