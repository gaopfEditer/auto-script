import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  advanceSevenVipOnPrice,
  applySevenVipPlan,
  createSevenVipCycle,
} from "./seven-vip-engine.js";
import { syncSevenVipExchange } from "./seven-vip-exchange-sync.js";

describe("Seven VIP exchange sync", () => {
  it("re-entry: limit fill detected by position attaches TP1-all and stop even if mark left entry", () => {
    let cycle = createSevenVipCycle({
      cycleId: "r",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    cycle = applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle;
    cycle = {
      ...cycle,
      planPlaced: true,
      tp1Filled: true,
      breakevenRemainderClosed: true,
      reentryUsed: true,
      leg: "reentry_pending",
      remainingSize: 0,
    };
    const away = advanceSevenVipOnPrice(cycle, Date.now(), 106);
    assert.equal(away.cycle.leg, "reentry_pending");
    assert.ok(!away.intents.some((i) => i.type === "attach_tp_all"));
    const synced = syncSevenVipExchange(away.cycle, { positionSize: 300, reentryLimitOpen: false }, 110, Date.now());
    assert.ok(synced.intents.some((i) => i.type === "attach_tp_all"));
    assert.ok(synced.intents.some((i) => i.type === "attach_stop"));
    assert.equal(synced.cycle.leg, "reentry_open");
    assert.equal(synced.cycle.reentryFilled, true);
  });

  it("planPlaced stop touch emits ensure_flat not only cancel+treat closed in engine", () => {
    let cycle = createSevenVipCycle({
      cycleId: "s",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    cycle = { ...applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle, planPlaced: true };
    const step = advanceSevenVipOnPrice(cycle, Date.now(), 89);
    assert.ok(step.intents.some((i) => i.type === "ensure_flat_after_stop"));
    assert.ok(!step.intents.some((i) => i.type === "cancel_exchange_tpsl"));
    assert.notEqual(step.cycle.leg, "closed");
  });

  it("breakeven cancels exchange stop before limit re-entry at entry", () => {
    let cycle = createSevenVipCycle({
      cycleId: "b",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    cycle = { ...applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle, planPlaced: true };
    const tp1Step = syncSevenVipExchange(
      advanceSevenVipOnPrice(cycle, Date.now(), 110).cycle,
      { positionSize: 100 },
      110,
      Date.now()
    );
    cycle = { ...tp1Step.cycle, tp1Filled: true, remainingSize: 100 };
    const step = advanceSevenVipOnPrice(cycle, Date.now(), 100);
    const types = step.intents.map((i) => i.type);
    assert.ok(types.includes("cancel_exchange_stop"));
    assert.ok(types.includes("cancel_exchange_tp2"));
    const stopIdx = types.indexOf("cancel_exchange_stop");
    const limIdx = types.indexOf("limit_reentry");
    assert.ok(stopIdx >= 0 && limIdx >= 0 && stopIdx < limIdx);
  });

  it("planPlaced: confirms TP1 from ~1/3 position even when mark left TP1", () => {
    let cycle = createSevenVipCycle({
      cycleId: "t",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    cycle = { ...applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle, planPlaced: true };
    const synced = syncSevenVipExchange(
      cycle,
      { positionSize: 100, positionReadOk: true },
      105,
      Date.now()
    );
    assert.equal(synced.cycle.tp1Filled, true);
    assert.equal(synced.cycle.remainingSize, 100);
    assert.ok(synced.intents.some((i) => i.type === "move_stop" && i.quantity === 100));
    const atEntry = syncSevenVipExchange(synced.cycle, { positionSize: 100, positionReadOk: true }, 100, Date.now());
    assert.equal(atEntry.cycle.tp1Filled, true);
  });

  it("flat after both TPs between samples closes cycle with exitedViaTp2", () => {
    let cycle = createSevenVipCycle({
      cycleId: "f",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    cycle = { ...applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle, planPlaced: true };
    const synced = syncSevenVipExchange(
      cycle,
      { positionSize: 0, positionReadOk: true, algo: { tp1: "FILLED", tp2: "FILLED", sl: "CANCELED" } },
      121,
      Date.now()
    );
    assert.equal(synced.cycle.leg, "closed");
    assert.equal(synced.cycle.exitedViaTp2, true);
    assert.equal(synced.cycle.tp1Filled, true);
  });

  it("flat after TP2 fill must not place re-entry (not breakeven)", () => {
    let cycle = createSevenVipCycle({
      cycleId: "tp2",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    cycle = {
      ...applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle,
      planPlaced: true,
      tp1Filled: true,
      stopMovedToEntry: true,
      activeStop: 100,
      remainingSize: 100,
    };
    const synced = syncSevenVipExchange(
      cycle,
      { positionSize: 0, positionReadOk: true, algo: { tp1: "FILLED", tp2: "FILLED", sl: "CANCELED" } },
      118,
      Date.now()
    );
    assert.equal(synced.cycle.exitedViaTp2, true);
    assert.equal(synced.cycle.leg, "closed");
    assert.ok(!synced.intents.some((i) => i.type === "limit_reentry"));
  });

  it("unknown algo status when flat after TP1 does not re-enter", () => {
    let cycle = createSevenVipCycle({
      cycleId: "unk",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    cycle = {
      ...applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle,
      planPlaced: true,
      tp1Filled: true,
      stopMovedToEntry: true,
      activeStop: 100,
      remainingSize: 100,
    };
    const synced = syncSevenVipExchange(
      cycle,
      { positionSize: 0, positionReadOk: true, algo: { tp1: "UNKNOWN", tp2: "UNKNOWN", sl: "UNKNOWN" } },
      118,
      Date.now()
    );
    assert.ok(!synced.intents.some((i) => i.type === "limit_reentry"));
    assert.equal(synced.cycle.leg, "closed");
    assert.equal(synced.cycle.exitedViaTp2, false);
  });

  it("flat after TP1 with stop at entry but algo ABSENT does not breakeven re-enter", () => {
    let cycle = createSevenVipCycle({
      cycleId: "absent",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    cycle = {
      ...applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle,
      planPlaced: true,
      tp1Filled: true,
      stopMovedToEntry: true,
      activeStop: 100,
      remainingSize: 100,
    };
    const synced = syncSevenVipExchange(
      cycle,
      { positionSize: 0, positionReadOk: true, algo: { tp1: "ABSENT", tp2: "ABSENT", sl: "ABSENT" } },
      105,
      Date.now()
    );
    assert.ok(!synced.intents.some((i) => i.type === "limit_reentry"));
    assert.notEqual(synced.cycle.leg, "reentry_pending");
  });

  it("flat after breakeven stop at entry enables re-entry limit without mark at entry", () => {
    let cycle = createSevenVipCycle({
      cycleId: "be",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    cycle = {
      ...applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle,
      planPlaced: true,
      tp1Filled: true,
      stopMovedToEntry: true,
      activeStop: 100,
      remainingSize: 100,
    };
    const synced = syncSevenVipExchange(
      cycle,
      { positionSize: 0, positionReadOk: true, algo: { tp1: "FILLED", tp2: "CANCELED", sl: "FILLED" } },
      121,
      Date.now()
    );
    assert.ok(synced.intents.some((i) => i.type === "limit_reentry"));
    assert.equal(synced.cycle.leg, "reentry_pending");
    assert.equal(synced.cycle.breakevenRemainderClosed, true);
  });

  it("position read failure produces no exchange intents", () => {
    const cycle = createSevenVipCycle({
      cycleId: "x",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    const synced = syncSevenVipExchange(cycle, { positionSize: 0, positionReadOk: false }, 100, Date.now());
    assert.equal(synced.intents.length, 0);
    assert.equal(synced.cycle.leg, "primary");
  });

  it("reentry 72h with filled position attaches exits instead of abandoning", () => {
    let cycle = createSevenVipCycle({
      cycleId: "tmo",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now() - 73 * 3600_000,
      fullSize: 60,
    });
    cycle = {
      ...cycle,
      leg: "reentry_pending",
      reentryUsed: true,
      planAttached: true,
      tp1: 110,
      deadlineMs: Date.now() - 1000,
      remainingSize: 0,
    };
    const mark = advanceSevenVipOnPrice(cycle, Date.now(), 105);
    assert.ok(mark.intents.some((i) => i.type === "reentry_timeout_resolve"));
    const synced = syncSevenVipExchange(mark.cycle, { positionSize: 60 }, 105, Date.now());
    assert.ok(synced.intents.some((i) => i.type === "attach_tp_all"));
    assert.equal(synced.cycle.leg, "reentry_open");
    assert.notEqual(synced.cycle.leg, "closed");
  });
});