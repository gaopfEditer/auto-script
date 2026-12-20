import assert from "node:assert/strict";
import test from "node:test";

import {
  analyzeChannelHistory,
  compositeScoreFromMetrics,
  diffReviewSnapshots,
  equityCurveDrawdown,
} from "./signal-channel-monthly-review.js";

test("equityCurveDrawdown", () => {
  const { maxDrawdownPct, curveEndPct } = equityCurveDrawdown([10, -5, -8, 4]);
  assert.equal(curveEndPct, 1);
  assert.equal(maxDrawdownPct, 13);
});

test("analyzeChannelHistory win rate and PF", () => {
  const history = [
    { settled: true, r: 2, side: "long", symbol: "BTCUSDT", open_time: "12-01, 10:00:00", close_time: "12-01, 14:00:00" },
    { settled: true, r: -1, side: "short", symbol: "ETHUSDT", open_time: "12-02, 10:00:00", close_time: "12-02, 16:00:00" },
    { settled: true, r: 3, side: "long", symbol: "BTCUSDT", merged_leg_count: 2, open_time: "12-03, 10:00:00", close_time: "12-03, 12:00:00" },
  ];
  const m = analyzeChannelHistory(history);
  assert.equal(m.sampleSize, 3);
  assert.ok(m.winRatePct > 60);
  assert.equal(m.profitFactor, 5);
});

test("diffReviewSnapshots detects score change", () => {
  const prev = {
    channels: [{ kind: "copy", id: "1", name: "A", score: 70, winRatePct: 50, riskLevel: "较低", verdict: "持续观察" }],
  };
  const curr = {
    channels: [{ kind: "copy", id: "1", name: "A", score: 78, winRatePct: 55, riskLevel: "较低", verdict: "可重点参考" }],
  };
  const d = diffReviewSnapshots(prev, curr);
  assert.match(d.summary, /变化/);
  assert.equal(d.perChannel[0].name, "A");
});

test("compositeScoreFromMetrics low sample", () => {
  const m = analyzeChannelHistory([{ settled: true, r: 1 }]);
  const s = compositeScoreFromMetrics(m);
  assert.equal(s.score, null);
});