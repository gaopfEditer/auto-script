import assert from "node:assert";
import { describe, it } from "node:test";
import {
  applyTodayPnlLeverageBatch,
  parseTodayPnlLeverageInput,
  resolveTodayPnlDisplayLeverage,
  TODAY_PNL_LEVERAGE_MAX,
  TODAY_PNL_LEVERAGE_MIN,
} from "./today-autotrade-pnl-leverage.js";

describe("parseTodayPnlLeverageInput", () => {
  it("accepts integer leverage in range", () => {
    const r = parseTodayPnlLeverageInput(20);
    assert.equal(r.ok, true);
    assert.equal(r.value, 20);
  });

  it("rejects out-of-range", () => {
    const low = parseTodayPnlLeverageInput(TODAY_PNL_LEVERAGE_MIN - 1);
    assert.equal(low.ok, false);
    const high = parseTodayPnlLeverageInput(TODAY_PNL_LEVERAGE_MAX + 1);
    assert.equal(high.ok, false);
  });
});

describe("resolveTodayPnlDisplayLeverage", () => {
  it("uses override then trade.leverage then default", () => {
    assert.equal(
      resolveTodayPnlDisplayLeverage({ "1": 50 }, { cardId: 1, leverage: 20 }, 100),
      50,
    );
    assert.equal(resolveTodayPnlDisplayLeverage({}, { cardId: 2, leverage: 20 }, 100), 20);
    assert.equal(resolveTodayPnlDisplayLeverage({}, { cardId: 3 }, 100), 100);
  });
});

describe("applyTodayPnlLeverageBatch", () => {
  it("sets leverage for all filtered trades", () => {
    const trades = [{ cardId: 10 }, { cardId: 11 }];
    const next = applyTodayPnlLeverageBatch(trades, { "9": 5 }, 25);
    assert.equal(next["10"], 25);
    assert.equal(next["11"], 25);
    assert.equal(next["9"], 5);
  });
});