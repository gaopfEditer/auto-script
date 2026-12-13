import test from "node:test";
import assert from "node:assert/strict";
import {
  annotateBloggerRowYieldAnomaly,
  detectBloggerYieldAnomaly,
  tryRepairMisscaledBloggerEntry,
} from "./kolvipSigYieldAnomaly.js";

test("detect BTC mis-scaled entry as anomaly", () => {
  const row = {
    coin: "BTCUSDC",
    side: "long",
    status: "done",
    entry_px: 0.354081,
    exit_px: 38734.24,
    pnl_pct: 10939278.59,
  };
  const det = detectBloggerYieldAnomaly(row);
  assert.equal(det.anomaly, true);
});

test("repair BTC entry from exit anchor", () => {
  const row = {
    coin: "BTCUSDC",
    side: "long",
    status: "done",
    entry_px: 0.354081,
    exit_px: 38734.24,
    pnl_pct: 10939278.59,
  };
  const fixed = tryRepairMisscaledBloggerEntry(row);
  assert.ok(fixed);
  assert.ok(Number(fixed.entry_px) > 30000);
  const det = detectBloggerYieldAnomaly(fixed);
  assert.equal(det.anomaly, false);
});

test("annotate clears anomaly after repair", () => {
  const row = {
    coin: "BTCUSDC",
    side: "long",
    status: "done",
    entry_px: 0.354081,
    exit_px: 38734.24,
    pnl_pct: 10939278.59,
  };
  const out = annotateBloggerRowYieldAnomaly(row);
  assert.notEqual(out.yield_anomaly, true);
  assert.ok(Number(out.pnl_pct) < 500);
});