import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeTodayPnlUnifiedSummary,
  filterTodayPnlTradesBySources,
  parseTodayPnlSourceFilter,
  resolveTodayPnlSourceBucket,
} from "./today-autotrade-pnl-sources.js";

describe("resolveTodayPnlSourceBucket", () => {
  it("kolvip_api / kolvip channel", () => {
    assert.equal(
      resolveTodayPnlSourceBucket({ sourceType: "kolvip", source: "kolvip_api", channelId: "kolvip_huajie" }),
      "kolvip",
    );
  });

  it("copy_trading via copy_lead channel", () => {
    assert.equal(
      resolveTodayPnlSourceBucket({
        sourceType: "binance",
        channelId: "copy_lead_507",
        parsedJson: { via: "copy_trading", source_mode: "binance_copy_trading" },
      }),
      "copy_trading",
    );
  });

  it("telegram sourceType", () => {
    assert.equal(resolveTodayPnlSourceBucket({ sourceType: "telegram", channelId: "-100123" }), "telegram");
  });

  it("binance plaza without copy markers", () => {
    assert.equal(resolveTodayPnlSourceBucket({ sourceType: "binance", sourceRef: "12345678" }), "binance_plaza");
  });
});

describe("parseTodayPnlSourceFilter", () => {
  it("defaults to kolvip only", () => {
    assert.deepEqual(parseTodayPnlSourceFilter(undefined), ["kolvip"]);
    assert.deepEqual(parseTodayPnlSourceFilter(""), ["kolvip"]);
  });

  it("parses multi-select", () => {
    assert.deepEqual(parseTodayPnlSourceFilter("kolvip,copy,telegram"), [
      "kolvip",
      "copy_trading",
      "telegram",
    ]);
  });
});

describe("filterTodayPnlTradesBySources", () => {
  const rows = [
    { cardId: 1, sourceBucket: "kolvip", closed: true, pnlUsdt: 3 },
    { cardId: 2, sourceBucket: "copy_trading", closed: false, pnlUsdt: -1 },
    { cardId: 3, sourceBucket: "telegram", closed: true, pnlUsdt: 5 },
  ];

  it("filters to kolvip default", () => {
    const out = filterTodayPnlTradesBySources(rows, ["kolvip"]);
    assert.equal(out.length, 1);
    assert.equal(out[0].cardId, 1);
  });

  it("allows all three", () => {
    const out = filterTodayPnlTradesBySources(rows, ["kolvip", "copy_trading", "telegram"]);
    assert.equal(out.length, 3);
  });
});

describe("computeTodayPnlUnifiedSummary", () => {
  it("sums settled + open mark-to-market", () => {
    const rows = [
      { closed: true, pnlUsdt: 10 },
      { closed: true, pnlUsdt: -2 },
      { closed: false, pnlUsdt: 3.5 },
    ];
    const sum = computeTodayPnlUnifiedSummary(rows, (t) => t.pnlUsdt);
    assert.equal(sum.unifiedTotalUsdt, 11.5);
    assert.equal(sum.settledPnlUsdt, 8);
    assert.equal(sum.openPnlUsdt, 3.5);
    assert.equal(sum.closedCount, 2);
    assert.equal(sum.openCount, 1);
  });

  it("ignores rows without pnl", () => {
    const sum = computeTodayPnlUnifiedSummary(
      [{ closed: false, pnlUsdt: null }, { closed: true, pnlUsdt: 4 }],
      (t) => t.pnlUsdt,
    );
    assert.equal(sum.unifiedTotalUsdt, 4);
  });
});