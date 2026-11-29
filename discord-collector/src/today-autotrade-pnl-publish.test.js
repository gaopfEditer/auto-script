import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTodayPnlPublishSignalMeta,
  formatPlazaEveningPnlText,
  formatTodayPnlPublishText,
  pickPlazaEveningHighlightRows,
} from "./today-autotrade-pnl-publish.js";

describe("buildTodayPnlPublishSignalMeta", () => {
  it("单笔带卡号与频道", () => {
    const m = buildTodayPnlPublishSignalMeta({
      rows: [
        {
          cardId: 3233,
          channelName: "华尔街女王",
          symbol: "BTCUSDT",
          direction: "做多",
          signalAt: "2026-11-28T02:59:00.000Z",
        },
      ],
    });
    assert.equal(m.cardId, "3233");
    assert.equal(m.channel, "华尔街女王");
    assert.equal(m.symbol, "BTCUSDT");
    assert.equal(m.direction, "做多");
    assert.equal(m.cardOpenedAt, "2026-11-28T02:59:00.000Z");
  });

  it("多笔汇总卡号", () => {
    const m = buildTodayPnlPublishSignalMeta({
      rows: [
        { cardId: 1, symbol: "A", direction: "做多" },
        { cardId: 2, symbol: "B", direction: "做空" },
      ],
    });
    assert.equal(m.cardId, "1,2");
    assert.equal(m.channel, "盈亏发布·2笔");
    assert.equal(m.symbol, "多笔");
    assert.equal(m.direction, "混合");
  });
});

describe("formatTodayPnlPublishText", () => {
  it("生成多行结算正文", () => {
    const text = formatTodayPnlPublishText({
      dayLabel: "2026年11月23日星期一",
      sumPnlUsdt: 1.5,
      tradeCount: 1,
      rows: [
        {
          sourceLabel: "巨鲸",
          channelName: "女王",
          symbol: "BTC",
          effectiveMarginUsdt: 2,
          pnlPct: 5,
          effectivePnlUsdt: 0.1,
          statusLabel: "止盈",
        },
      ],
    });
    assert.match(text, /合计 \+1\.50 U/);
    assert.match(text, /巨鲸 · 女王 · #BTC/);
  });
});

describe("formatPlazaEveningPnlText", () => {
  it("晒单含发单时间与杠杆且不带来源", () => {
    const text = formatPlazaEveningPnlText({
      rows: [
        {
          symbol: "XAUUSDT",
          direction: "做空",
          leverage: 50,
          pnlPct: 19.57,
          signalAt: "2026-11-26T08:48:05.000Z",
        },
      ],
    });
    assert.match(text, /今日盈利 1 笔/);
    assert.match(text, /#XAU 做空 50倍 \+19\.57%/);
    assert.match(text, /发单 16:48/);
    assert.doesNotMatch(text, /巨鲸/);
  });

  it("精选高盈利，无内部发车块", () => {
    const rows = [
      {
        symbol: "XAUUSDT",
        direction: "做空",
        leverage: 50,
        pnlPct: 19.57,
        signalAt: "2026-11-26T08:48:05.000Z",
      },
      {
        symbol: "XAUUSDT",
        direction: "做空",
        leverage: 50,
        pnlPct: 17.14,
        signalAt: "2026-11-26T04:50:00.000Z",
      },
      { symbol: "ETHUSDT", direction: "做多", leverage: 20, pnlPct: 5, signalAt: "2026-11-26T10:00:00.000Z" },
    ];
    assert.equal(pickPlazaEveningHighlightRows(rows, { minPnlPct: 8 }).length, 2);
    const text = formatPlazaEveningPnlText({
      rows,
      moodLine: "够吃就行。",
    });
    assert.match(text, /今日盈利 2 笔/);
    assert.doesNotMatch(text, /\+5\.00%/);
    assert.match(text, /\+17\.14%/);
    assert.doesNotMatch(text, /内部发车/);
    assert.match(text, /够吃就行/);
  });
});