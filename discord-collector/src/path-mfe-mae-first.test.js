import test from "node:test";
import assert from "node:assert/strict";
import {
  pathFirstTouchFromKlines,
  pathFirstTouchStep,
  pathFirstTouchFinalize,
  resolveMfeBeforeMae,
  aggregateKlinesToBarMs,
  PATH_MFE_MAE_BAR_MS,
} from "./path-mfe-mae-first.js";

test("resolveMfeBeforeMae", () => {
  assert.equal(resolveMfeBeforeMae(100, 200), true);
  assert.equal(resolveMfeBeforeMae(200, 100), false);
  assert.equal(resolveMfeBeforeMae(100, 100), null);
});

test("long: MAE bar then MFE bar", () => {
  const klines = [
    [0, 0, 100.04, 98, 100],
    [60_000, 0, 102, 99, 101],
  ];
  const r = pathFirstTouchFromKlines(100, true, klines, 0, 120_000);
  assert.equal(r.mfe_before_mae, false);
});

test("long: MFE only on first bar", () => {
  const klines = [[0, 0, 102, 99.96, 100]];
  const r = pathFirstTouchFromKlines(100, true, klines, 0, 60_000);
  assert.equal(r.mfe_before_mae, true);
});

test("same bar both thresholds → null", () => {
  const klines = [[0, 0, 102, 98, 100]];
  const r = pathFirstTouchFromKlines(100, true, klines, 0, 60_000);
  assert.equal(r.mfe_before_mae, null);
});

test("simulate steps match finalize", () => {
  let st = { first_mfe_ms: null, first_mae_ms: null };
  st = pathFirstTouchStep(st, 100, false, [0, 0, 100.04, 98, 99]);
  st = pathFirstTouchStep(st, 100, false, [60_000, 0, 102, 99, 101]);
  const out = pathFirstTouchFinalize(st);
  assert.equal(out.mfe_before_mae, false);
});

test("aggregate 1m to 5m", () => {
  const oneM = [];
  for (let i = 0; i < 10; i++) {
    oneM.push([i * 60_000, 100, 100.5, 99.5, 100]);
  }
  const five = aggregateKlinesToBarMs(oneM, PATH_MFE_MAE_BAR_MS);
  assert.equal(five.length, 2);
  assert.equal(five[0][0], 0);
  assert.equal(five[1][0], PATH_MFE_MAE_BAR_MS);
});