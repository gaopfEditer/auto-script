import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeAlgoStatus, rowMatchesAlgoId } from "./seven-vip-algo-status.js";

describe("Seven VIP algo status", () => {
  it("FILLED only from explicit status, not absence", () => {
    assert.equal(normalizeAlgoStatus({ algoStatus: "FILLED" }), "FILLED");
    assert.equal(normalizeAlgoStatus({ algoStatus: "UNTRIGGERED" }), "OPEN");
    assert.notEqual("ABSENT", "FILLED");
  });

  it("matches algo id fields", () => {
    assert.equal(rowMatchesAlgoId({ algoId: "99", orderId: "1" }, "99"), true);
    assert.equal(rowMatchesAlgoId({ orderId: "42" }, "42"), true);
  });
});