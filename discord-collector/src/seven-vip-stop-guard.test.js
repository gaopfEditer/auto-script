import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createSevenVipCycle, applySevenVipPlan } from "./seven-vip-engine.js";
import {
  exchangeStopMissing,
  requiredExchangeStopPrice,
} from "./seven-vip-stop-guard.js";

describe("Seven VIP stop guard", () => {
  it("先不帶 does not invent initial stop", () => {
    let cycle = createSevenVipCycle({
      cycleId: "x",
      symbol: "WOOUSDT",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 60,
    });
    cycle = applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：先不帶").cycle;
    assert.equal(requiredExchangeStopPrice(cycle), null);
    assert.equal(exchangeStopMissing(cycle, { sl: "ABSENT" }), false);
  });

  it("after TP1 requires stop at entry for remainder", () => {
    let cycle = createSevenVipCycle({
      cycleId: "x",
      symbol: "WOOUSDT",
      direction: "做多",
      entryPrice: 100,
      entryMs: Date.now(),
      fullSize: 60,
    });
    cycle = {
      ...applySevenVipPlan(cycle, "第一止盈：110\n第二止盈：120\n止損：90").cycle,
      tp1Filled: true,
      remainingSize: 20,
    };
    assert.equal(requiredExchangeStopPrice(cycle), 100);
    assert.equal(exchangeStopMissing(cycle, { sl: "ABSENT" }), true);
    assert.equal(exchangeStopMissing(cycle, { sl: "OPEN" }), false);
  });
});