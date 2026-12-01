import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildMtmLockFromMarkResponse,
  parseMtmLocksFromCache,
  recomputeLockedMtmPnlPct,
  serializeMtmLocksForCache,
} from "./today-autotrade-pnl-mtm-lock.js";

describe("recomputeLockedMtmPnlPct", () => {
  it("scales pnl% when display leverage changes", () => {
    const lock = { entryPrice: 100, markPrice: 110, isShort: false, pnlPct: 200 };
    const at20 = recomputeLockedMtmPnlPct(lock, 20);
    const at40 = recomputeLockedMtmPnlPct(lock, 40);
    assert.equal(at20, 200);
    assert.equal(at40, 400);
  });

  it("short profit stays positive when mark below entry", () => {
    const lock = { entryPrice: 100, markPrice: 90, isShort: true, pnlPct: 100 };
    assert.equal(recomputeLockedMtmPnlPct(lock, 10), 100);
  });
});

describe("mtm lock cache round-trip", () => {
  it("serializes locked rows only", () => {
    const serialized = serializeMtmLocksForCache({
      1: { status: "ok", locked: true, markPrice: 99, entryPrice: 100, isShort: false, pnlPct: 5, settledAt: "t" },
      2: { status: "pending" },
    });
    assert.deepEqual(Object.keys(serialized), ["1"]);
    const restored = parseMtmLocksFromCache({ mtmLocks: serialized });
    assert.equal(restored[1].markPrice, 99);
  });
});

describe("buildMtmLockFromMarkResponse", () => {
  it("fills entry from trade when API omits it", () => {
    const lock = buildMtmLockFromMarkResponse(
      { ok: true, pnlPct: 3, markPrice: 105, markAt: "2026-12-01T00:00:00.000Z" },
      { entryPrice: 100, direction: "做多" },
    );
    assert.equal(lock.locked, true);
    assert.equal(lock.entryPrice, 100);
    assert.equal(lock.isShort, false);
  });
});