import test from "node:test";
import assert from "node:assert/strict";
import {
  mergeSameDayCopyOpensForDisplay,
  formatCopyCardAddOnMarker,
  computeCopyArchiveLegDepthByCardId,
} from "./cardArchiveCopyMerge.js";

function copyCard(partial) {
  return {
    sourceType: "python-ai-operate:binance",
    channelId: "copy_lead_1",
    symbol: "MMTUSDT",
    execution: { direction: "short" },
    rawContent: "📉 MMTUSDT 做空\n入场：1",
    ...partial,
  };
}

test("same-day same lead opens stack onto earliest card", () => {
  const cards = [
    copyCard({ id: 3, signalAt: "2026-12-20T12:10:00+08:00" }),
    copyCard({ id: 1, signalAt: "2026-12-20T11:20:07+08:00" }),
    copyCard({ id: 2, signalAt: "2026-12-20T11:40:00+08:00" }),
  ];
  const packed = mergeSameDayCopyOpensForDisplay(cards);
  assert.deepEqual(packed.items.map((c) => c.id), [1]);
  assert.equal(packed.folded, 2);
  assert.equal(packed.mergeById[1].extraLegs, 2);
  assert.deepEqual(packed.mergeById[1].legIds, [1, 2, 3]);
  assert.equal(formatCopyCardAddOnMarker(packed.mergeById[1]), "（+1）12-20 12:10");
});

test("copy position leg depth rises on add and falls on partial close", () => {
  const cards = [
    copyCard({
      id: 1,
      signalAt: "2026-12-20T07:07:00+08:00",
      rawContent: "Eth孙满仓 【开仓】ETHUSDT 做多\n倍数：6.76",
    }),
    copyCard({
      id: 2,
      signalAt: "2026-12-20T11:16:00+08:00",
      rawContent: "Eth孙满仓 【开仓】ETHUSDT 做多\n倍数：6.27",
    }),
    copyCard({
      id: 3,
      signalAt: "2026-12-20T13:00:00+08:00",
      rawContent: "Eth孙满仓 【平仓】ETHUSDT 做多\n倍数：2.0",
    }),
  ];
  const { depths, meta } = computeCopyArchiveLegDepthByCardId(cards);
  assert.equal(depths[1], 1);
  assert.equal(depths[2], 2);
  assert.equal(depths[3], 1);
  assert.equal(meta[2].delta, 1);
  assert.equal(meta[3].delta, -1);
});

test("different day, side, lead, or close stay separate", () => {
  const cards = [
    copyCard({ id: 1, signalAt: "2026-12-20T11:00:00+08:00" }),
    copyCard({ id: 2, signalAt: "2026-12-19T23:00:00+08:00" }),
    copyCard({
      id: 3,
      signalAt: "2026-12-20T12:00:00+08:00",
      execution: { direction: "long" },
      rawContent: "📈 MMTUSDT 做多",
    }),
    copyCard({ id: 4, channelId: "copy_lead_2", signalAt: "2026-12-20T12:30:00+08:00" }),
    copyCard({
      id: 5,
      signalAt: "2026-12-20T13:00:00+08:00",
      rawContent: "📉 MMTUSDT 平空",
    }),
    {
      id: 6,
      sourceType: "kolvip",
      channelId: "kolvip-1",
      symbol: "MMTUSDT",
      signalAt: "2026-12-20T11:30:00+08:00",
      rawContent: "MMT 做空",
    },
  ];
  const packed = mergeSameDayCopyOpensForDisplay(cards);
  assert.equal(packed.folded, 0);
  assert.deepEqual(packed.items.map((c) => c.id), [1, 2, 3, 4, 5, 6]);
});

test("missing signalAt is not stacked by createdAt", () => {
  const cards = [
    copyCard({ id: 1, signalAt: null, createdAt: "2026-12-20T12:00:00+08:00" }),
    copyCard({ id: 2, signalAt: null, createdAt: "2026-12-20T12:01:00+08:00" }),
  ];
  const packed = mergeSameDayCopyOpensForDisplay(cards);
  assert.equal(packed.folded, 0);
  assert.equal(packed.items.length, 2);
});
