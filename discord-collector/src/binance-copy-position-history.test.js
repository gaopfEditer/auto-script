import test from "node:test";
import assert from "node:assert/strict";
import {
  enrichCopyClosePriorityItemsWithPositionHistory,
  matchPositionAvgForCloseTime,
  positionRowOpenedMs,
} from "./binance-copy-position-history.js";

const skyClose = {
  id: "copy:copy_lead_4532994172262753536:d10062f62198399962ac",
  source: "copy_lead_4532994172262753536",
  createdAt: "2025-12-15T23:31:51.000Z",
  card: {
    channel: "Sky株式会社",
    symbol: "SUIUSDT",
    direction: "做空",
    entry: "0.53",
    close_px: "0.53",
    title: "Sky株式会社【平仓】SUIUSDT 做空 → 平 0.53",
    text: "📉 SUIUSDT 做空\n入场：0.53 USDT",
  },
  meta: { via: "copy_trading", isClose: true, event: "copy_close", closePx: 0.53 },
};

test("matchPositionAvgForCloseTime picks open window containing close, not later position", () => {
  const closeMs = Date.parse("2025-12-15T23:31:51.000Z");
  const openedOld = positionRowOpenedMs({ opened: Date.parse("2025-10-08T13:13:00.000Z") });
  const positions = [
    {
      symbol: "SUIUSDT",
      side: "Short",
      avgCost: 1.0285349,
      opened: openedOld,
      closed: null,
      status: "Partially Closed",
    },
    {
      symbol: "SUIUSDT",
      side: "Short",
      avgCost: 2.5,
      opened: Date.parse("2025-12-20T00:00:00.000Z"),
      closed: null,
    },
  ];
  const avg = matchPositionAvgForCloseTime(positions, {
    symbol: "SUIUSDT",
    side: "SHORT",
    closeTimeMs: closeMs,
  });
  assert.equal(avg, 1.0285349);
});

test("enrichCopyClosePriorityItemsWithPositionHistory fills Sky close avgCost", async () => {
  const closeMs = Date.parse(skyClose.createdAt);
  const history = [
    {
      symbol: "SUIUSDT",
      side: "Short",
      avgCost: 1.0285349,
      opened: Date.parse("2025-10-08T13:13:00.000Z"),
      closed: null,
    },
  ];
  const out = await enrichCopyClosePriorityItemsWithPositionHistory([skyClose], {
    loadHistory: async () => history,
  });
  assert.equal(out[0].meta.avgCost, 1.0285349);
  assert.ok(Math.abs(Number(out[0].card.yield_pct) - 48.47) < 0.1);
});