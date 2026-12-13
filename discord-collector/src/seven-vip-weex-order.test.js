import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  readWeexSevenDryRunFromEnv,
  readWeexSevenLiveFromEnv,
  readWeexSevenLiveSubmitFromEnv,
} from "./weex-seven-config.js";
import { SEVEN_VIP_CHAT_ID, isSevenVipTelegramChannel } from "./seven-vip-constants.js";
import {
  advanceSevenVipOnPrice,
  applySevenVipPlan,
  canSevenVipReenter,
  createSevenVipCycle,
} from "./seven-vip-engine.js";
import { parseSevenVipPlanLevels, parseSevenVipStopUpdate } from "./seven-vip-parse.js";
import { syncSevenVipExchange } from "./seven-vip-exchange-sync.js";
import { createSevenVipWeexOrderService } from "./seven-vip-weex-order.js";
import { createSevenVipCycleStore } from "./seven-vip-cycle-store.js";
import { createSevenVipMissedOpenStore } from "./seven-vip-missed-open-store.js";

const CHANNEL = SEVEN_VIP_CHAT_ID;

function mockStore() {
  return {
    async updateSignalCard() {},
    async getSignalCardById() {
      return null;
    },
  };
}

describe("Seven VIP WEEX flow", () => {
  const envBackup = { ...process.env };

  beforeEach(() => {
    process.env.WEEX_SEVEN_ENABLED = "1";
    process.env.WEEX_SEVEN_API_KEY = "k";
    process.env.WEEX_SEVEN_API_SECRET = "s";
    process.env.WEEX_SEVEN_PASSPHRASE = "p";
    process.env.WEEX_SEVEN_ENABLED = "1";
  });

  afterEach(() => {
    process.env = { ...envBackup };
  });

  it("does not treat non-VIP Seven channel as Seven VIP", () => {
    assert.equal(isSevenVipTelegramChannel("-1001503727738"), false);
    assert.equal(isSevenVipTelegramChannel(SEVEN_VIP_CHAT_ID), true);
  });

  it("WEEX_SEVEN_ENABLED=0 stays dry-run; ENABLED=1 + DRY_RUN=0 is live-capable", () => {
    process.env.WEEX_SEVEN_ENABLED = "0";
    assert.equal(readWeexSevenDryRunFromEnv(), true);
    process.env.WEEX_SEVEN_ENABLED = "1";
    process.env.WEEX_SEVEN_DRY_RUN = "0";
    assert.equal(readWeexSevenDryRunFromEnv(), false);
    assert.equal(readWeexSevenLiveSubmitFromEnv(), true);
    assert.equal(readWeexSevenLiveFromEnv(), true);
    process.env.WEEX_SEVEN_DRY_RUN = "1";
    assert.equal(readWeexSevenDryRunFromEnv(), true);
    assert.equal(readWeexSevenLiveFromEnv(), false);
  });

  it("parses stop move phrases like 止損移動到前高8.71", () => {
    assert.equal(parseSevenVipStopUpdate("止損移動到前高8.71"), 8.71);
  });

  it("parse plan: 先不帶 means no initial SL", () => {
    const p = parseSevenVipPlanLevels(`第一止盈：1.1\n第二止盈：1.2\n止損：先不帶`);
    assert.equal(p.tp1, 1.1);
    assert.equal(p.tp2, 1.2);
    assert.equal(p.stopLoss, null);
    assert.equal(p.slDeferred, true);
  });

  it("immediate market open without waiting for plan", async () => {
    process.env.WEEX_SEVEN_ENABLED = "0";
    const svc = createSevenVipWeexOrderService(
      mockStore(),
      { info() {}, warn() {} },
      { cycles: createSevenVipCycleStore(), persistCycles: false }
    );
    const openText = "#WOO 市價進多";
    const r = await svc.onTelegramCard({
      cardId: 1,
      channelId: CHANNEL,
      parsed: { parser: "seven_vip_tg", symbol: "WOO", direction: "long" },
      rawContent: openText,
      entryPrice: 0.5,
    });
    assert.equal(r.ok, true);
    assert.equal(r.dryRun, true);
    assert.ok(r.intents.some((i) => i.type === "market_open"));
    const plan = await svc.onTelegramCard({
      cardId: 2,
      channelId: CHANNEL,
      parsed: { symbol: "WOO" },
      rawContent: "第一止盈：0.55\n第二止盈：0.60\n止損：0.45",
    });
    assert.equal(plan.ok, true);
    assert.ok(plan.intents.some((i) => i.type === "attach_plan"));
    const ap = plan.intents.find((i) => i.type === "attach_plan");
    assert.ok(Math.abs(ap.tp1Size / (ap.tp1Size + ap.tp2Size) - 2 / 3) < 0.01);
    assert.equal(ap.stopLoss, 0.45);
  });

  it("after TP1 stop moves to entry; breakeven closes remainder and enables alt re-entry once", () => {
    // dry-run path: planPlaced false uses mark-based TP1
    let cycle = createSevenVipCycle({
      cycleId: "t",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    const plan = applySevenVipPlan(
      cycle,
      "第一止盈：110\n第二止盈：120\n止損：90"
    );
    cycle = plan.cycle;
    let step = advanceSevenVipOnPrice(cycle, Date.now(), 110);
    assert.ok(step.intents.some((i) => i.type === "move_stop" && i.stopLoss === 100));
    cycle = step.cycle;
    assert.equal(cycle.tp1Filled, true);
    step = advanceSevenVipOnPrice(cycle, Date.now(), 100);
    assert.ok(step.intents.some((i) => i.reason === "breakeven_remainder"));
    assert.ok(step.intents.some((i) => i.type === "limit_reentry"));
    assert.equal(step.cycle.leg, "reentry_pending");
    assert.equal(step.cycle.reentryUsed, true);
    assert.equal(canSevenVipReenter(step.cycle), false);
  });

  it("no re-entry for BTC; re-entry exits all at TP1", () => {
    let cycle = createSevenVipCycle({
      cycleId: "b",
      symbol: "BTC",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 100,
    });
    cycle = applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle;
    cycle = { ...cycle, tp1Filled: true, breakevenRemainderClosed: true, remainingSize: 0, leg: "reentry_pending" };
    assert.equal(canSevenVipReenter(cycle), false);
  });

  it("no re-entry after full TP2 exit", () => {
    let cycle = createSevenVipCycle({
      cycleId: "a",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 300,
    });
    cycle = applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle;
    cycle = advanceSevenVipOnPrice(cycle, Date.now(), 110).cycle;
    cycle = advanceSevenVipOnPrice(cycle, Date.now(), 120).cycle;
    assert.equal(cycle.exitedViaTp2, true);
    assert.equal(cycle.leg, "closed");
    const again = advanceSevenVipOnPrice(cycle, Date.now(), 100);
    assert.equal(again.cycle.leg, "closed");
    assert.ok(!again.intents.some((i) => i.type === "limit_open"));
  });

  it("re-entry fills once and closes all at TP1; no duplicate re-entry", () => {
    let cycle = createSevenVipCycle({
      cycleId: "r",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 50,
      entryMs: Date.now(),
      fullSize: 60,
    });
    cycle = applySevenVipPlan(cycle, "第一止盈：55\n第二止盈：60\n止損：45").cycle;
    cycle = advanceSevenVipOnPrice(cycle, Date.now(), 55).cycle;
    cycle = advanceSevenVipOnPrice(cycle, Date.now(), 50).cycle;
    assert.equal(cycle.reentryUsed, true);
    const away = advanceSevenVipOnPrice(cycle, Date.now(), 60);
    assert.equal(away.cycle.leg, "reentry_pending");
    assert.ok(!away.intents.some((i) => i.type === "attach_tp_all"));
    const step2 = syncSevenVipExchange(away.cycle, { positionSize: 60 }, 60, Date.now());
    assert.ok(step2.intents.some((i) => i.type === "attach_tp_all"));
    assert.equal(step2.cycle.leg, "reentry_open");
    const step3 = advanceSevenVipOnPrice(step2.cycle, Date.now(), 55);
    assert.ok(step3.intents.some((i) => i.reason === "reentry_tp1_all"));
  const step4 = advanceSevenVipOnPrice(step3.cycle, Date.now(), 50);
    assert.ok(!step4.intents.some((i) => i.type === "limit_reentry"));
  });

  it("persists skipped live open when exit monitor not ready", async () => {
    process.env.WEEX_SEVEN_ENABLED = "1";
    process.env.WEEX_SEVEN_DRY_RUN = "0";
    const missed = createSevenVipMissedOpenStore();
    const svc = createSevenVipWeexOrderService(
      mockStore(),
      { info() {}, warn() {} },
      {
        cycles: createSevenVipCycleStore(),
        missedOpens: missed,
        persistCycles: false,
        exitManagementReady: false,
      }
    );
    const r = await svc.onTelegramCard({
      cardId: 42,
      channelId: CHANNEL,
      parsed: { symbol: "WOO", direction: "long", entry: "100" },
      rawContent: "#WOO 市價進多",
      entryPrice: 100,
    });
    assert.equal(r.skipped, "exit_management_not_ready");
    assert.equal(missed.list().length, 1);
    assert.equal(missed.list()[0].entryTimingPrice, 100);
    assert.equal(missed.list()[0].reason, "exit_management_not_ready");
    assert.equal(svc.cycles.listOpen(CHANNEL).length, 0);
  });

  it("runMissedOpenRetries uses live mark (not signal price) when deps.fetchPrice omitted", async () => {
    process.env.WEEX_SEVEN_ENABLED = "1";
    process.env.WEEX_SEVEN_DRY_RUN = "1";
    const missed = createSevenVipMissedOpenStore();
    const cycles = createSevenVipCycleStore();
    let mark = 99;
    const svc = createSevenVipWeexOrderService(
      mockStore(),
      { info() {}, warn() {} },
      {
        cycles,
        missedOpens: missed,
        persistCycles: false,
        exitManagementReady: true,
        fetchFuturesPrice: async () => ({ price: mark, symbol: "WOOUSDT" }),
      }
    );
    missed.upsert({
      id: "mo-gate",
      channelId: CHANNEL,
      symbol: "WOOUSDT",
      direction: "做多",
      cardId: 1,
      signalMs: Date.now(),
      entryTimingPrice: 100,
      deadlineMs: Date.now() + 72 * 3600_000,
      reason: "exit_management_not_ready",
    });
    const blocked = await svc.runMissedOpenRetries();
    assert.equal(blocked.retried, 0);
    assert.equal(cycles.listOpen(CHANNEL).length, 0);
    mark = 101;
    const allowed = await svc.runMissedOpenRetries();
    assert.equal(allowed.retried, 1);
    assert.equal(cycles.listOpen(CHANNEL).length, 1);
  });

  it("queues plan on missed open and applies after retry", async () => {
    process.env.WEEX_SEVEN_ENABLED = "1";
    process.env.WEEX_SEVEN_DRY_RUN = "0";
    const missed = createSevenVipMissedOpenStore();
    const cycles = createSevenVipCycleStore();
    const svc = createSevenVipWeexOrderService(
      mockStore(),
      { info() {}, warn() {} },
      {
        cycles,
        missedOpens: missed,
        persistCycles: false,
        exitManagementReady: false,
      }
    );
    await svc.onTelegramCard({
      cardId: 10,
      channelId: CHANNEL,
      parsed: { symbol: "WOO", direction: "long", entry: "100" },
      rawContent: "#WOO 市價進多",
    });
    process.env.WEEX_SEVEN_DRY_RUN = "1";
    const plan = await svc.onTelegramCard({
      cardId: 11,
      channelId: CHANNEL,
      parsed: { symbol: "WOO" },
      rawContent: "第一止盈：110\n第二止盈：120\n止損：90",
    });
    assert.equal(plan.deferred, "plan_queued_for_missed_open");
    assert.equal(missed.list()[0].pendingPlanText?.includes("110"), true);
    svc.setExitManagementReady(true);
    const svc2 = createSevenVipWeexOrderService(
      mockStore(),
      { info() {}, warn() {} },
      {
        cycles,
        missedOpens: missed,
        persistCycles: false,
        exitManagementReady: true,
        fetchFuturesPrice: async () => ({ price: 101 }),
      }
    );
    await svc2.runMissedOpenRetries();
    const c = cycles.get(CHANNEL, "WOOUSDT");
    assert.ok(c);
    assert.equal(c.planAttached, true);
    assert.equal(c.tp1, 110);
    assert.equal(c.tp2, 120);
    assert.equal(c.stopLoss, 90);
    assert.equal(c.slDeferred, false);
  });

  it("retries persisted open only when price gate allows", async () => {
    process.env.WEEX_SEVEN_ENABLED = "1";
    process.env.WEEX_SEVEN_DRY_RUN = "1";
    const missed = createSevenVipMissedOpenStore();
    const cycles = createSevenVipCycleStore();
    let mark = 99;
    const svc = createSevenVipWeexOrderService(
      mockStore(),
      { info() {}, warn() {} },
      {
        cycles,
        missedOpens: missed,
        persistCycles: false,
        exitManagementReady: true,
        fetchPrice: async () => ({ price: mark }),
      }
    );
    missed.upsert({
      id: "mo-1",
      channelId: CHANNEL,
      symbol: "WOOUSDT",
      direction: "做多",
      cardId: 1,
      signalMs: Date.now(),
      entryTimingPrice: 100,
      deadlineMs: Date.now() + 72 * 3600_000,
      reason: "exit_management_not_ready",
    });
    await svc.runMissedOpenRetries();
    assert.equal(cycles.listOpen(CHANNEL).length, 0);
    mark = 101;
    await svc.runMissedOpenRetries();
    assert.equal(cycles.listOpen(CHANNEL).length, 1);
    assert.equal(missed.list().length, 0);
  });

  it("reentry_pending expires at 72h without fill", () => {
    let cycle = createSevenVipCycle({
      cycleId: "tmo",
      symbol: "WOO",
      direction: "做多",
      entryPrice: 10,
      entryMs: Date.now() - 73 * 3600_000,
      fullSize: 30,
    });
    cycle = {
      ...cycle,
      leg: "reentry_pending",
      reentryUsed: true,
      planAttached: true,
      tp1: 11,
      tp2: 12,
      deadlineMs: Date.now() - 1000,
      remainingSize: 0,
    };
    const step = advanceSevenVipOnPrice(cycle, Date.now(), 10);
    assert.ok(step.intents.some((i) => i.type === "reentry_timeout_resolve"));
    assert.notEqual(step.cycle.leg, "closed");
  });
});