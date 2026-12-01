import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTodayPnlChannelTopN,
  isTodayPnlScenarioSettled,
  TODAY_PNL_CHANNEL_RANK_BY,
} from "./today-pnl-channel-stats.js";

describe("isTodayPnlScenarioSettled", () => {
  it("includes closed and mtm-locked ok rows", () => {
    assert.equal(isTodayPnlScenarioSettled({ closed: true }), true);
    assert.equal(isTodayPnlScenarioSettled({ closed: false, mtmLocked: true, mtmStatus: "ok" }), true);
    assert.equal(isTodayPnlScenarioSettled({ closed: false, mtmLocked: true, mtmStatus: "pending" }), false);
  });
});

describe("buildTodayPnlChannelTopN", () => {
  it("ranks channels by total PnL and picks top 5", () => {
    const rows = [
      { channelId: "a", channelName: "A", closed: true, effectivePnlUsdt: 10, symbol: "BTC", direction: "做多" },
      { channelId: "a", channelName: "A", closed: true, effectivePnlUsdt: -2, symbol: "ETH", direction: "做空" },
      { channelId: "b", channelName: "B", closed: true, effectivePnlUsdt: 4, symbol: "SOL", direction: "做多" },
      { channelId: "b", channelName: "B", closed: true, effectivePnlUsdt: 2, symbol: "XRP", direction: "做多" },
      { channelId: "c", channelName: "C", mtmLocked: true, mtmStatus: "ok", effectivePnlUsdt: 1, symbol: "DOGE", direction: "做多" },
      { channelId: "d", channelName: "D", closed: false, effectivePnlUsdt: 99, symbol: "LTC", direction: "做多" },
    ];
    const out = buildTodayPnlChannelTopN(rows, { topN: 5 });
    assert.equal(out.rankBy, TODAY_PNL_CHANNEL_RANK_BY);
    assert.equal(out.settledCount, 5);
    assert.equal(out.channels.length, 3);
    assert.equal(out.channels[0].channelName, "A");
    assert.equal(out.channels[0].totalPnlUsdt, 8);
    assert.equal(out.channels[0].winCount, 1);
    assert.equal(out.channels[0].winRatePct, 50);
    assert.equal(out.channels[0].bestWin?.symbol, "BTC");
    assert.equal(out.channels[0].bestWin?.pnlUsdt, 10);
  });
});