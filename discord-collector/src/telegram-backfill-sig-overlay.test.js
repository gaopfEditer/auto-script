import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backtestItemToTelegramSigHistoryRow,
  buildRowsFromBacktestItems,
  enforceTelegramSigRowTimePricePnL,
  recoverBacktestExitPrice,
  resolveTelegramBackfillItemSide,
} from "./telegram-backfill-sig-overlay.js";
import {
  computeSignalBacktestOffsetMs,
  isTelegramCloseNoticeText,
  leadingTradeActionInPreview,
} from "./telegram-backfill-timeline.js";
import { isCloseNoticeMessage } from "./telegram-sig-message-classify.js";
import { enrichBloggerDetailForDisplay, sanitizeHistoryRowCloseFields } from "./kolvip-sig-blogger-display.js";
import { formatBloggerSideLabel } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import {
  formatKolvipSigOpenTime,
  formatKolvipSigCloseTime,
  parseKolvipSigTimeMs,
} from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";
import { messagePriceCacheKey } from "./telegram-sig-message-price.js";

const SEVEN = { evalSideDefault: "short", chatId: "-1004431244373", name: "Seven-VIP" };
const SIM_NOW = Date.parse("2026-12-13T00:00:00Z");

function sevenOpts(extra = {}) {
  return { skipNetwork: true, simulationNowMs: SIM_NOW, ...extra };
}

function mockCache(pairs) {
  const m = new Map();
  for (const [sym, iso, px] of pairs) {
    const key = messagePriceCacheKey(sym, Date.parse(iso));
    if (key) m.set(key, px);
  }
  return m;
}

/** @type {Record<string, unknown>} */
const BTW_ITEM = {
  digest: "1f56aad669377f2e90e7",
  symbol: "BTW",
  direction: "多",
  directionNorm: "long",
  signalAt: "2026-12-12T10:26:11+00:00",
  entered: true,
  outcome: "take_profit",
  pnlPct: 160,
  preview: "#BTW 市價進多 (輕倉）",
  flat: {
    profiles: {
      card: {
        isShort: false,
        leverage: 20,
        entryHitAt: "2026-12-12T02:26:11.000Z",
        settlementAt: "2026-12-12T03:10:00.000Z",
        entryPriceUsed: 4.5059,
        settlementPrice: 4.866372,
        outcome: "take_profit",
        entered: true,
      },
    },
  },
};

test("leadingTradeAction: POWER TP2 before 市價進空 is close notice", () => {
  const t =
    "#POWER TP2觸发止盈平仓！✅ #POWER 市價進空 槓桿建議：穩健20x";
  assert.equal(leadingTradeActionInPreview(t), "close");
  assert.equal(isTelegramCloseNoticeText(t), true);
});

test("computeSignalBacktestOffsetMs detects 8h skew", () => {
  const o = computeSignalBacktestOffsetMs("2026-12-12T10:26:11+00:00", "2026-12-12T02:26:11.000Z");
  assert.equal(o, 8 * 3_600_000);
});

test("formatBloggerSideLabel: Chinese 多", () => {
  assert.equal(formatBloggerSideLabel("多"), "多");
  assert.equal(formatBloggerSideLabel("空"), "空");
});

test("sanitize keeps exit when close is 8h early on clock", () => {
  const row = sanitizeHistoryRowCloseFields({
    status: "done",
    settled: true,
    side: "多",
    open_time: "2026-12-12T10:26:11+00:00",
    close_time: "2026-12-12T03:10:00.000Z",
    entry_px: 4.5059,
    exit_px: 4.866372,
  });
  assert.equal(row.exit_px, 4.866372);
  assert.ok(row.close_time);
  assert.ok(parseKolvipSigTimeMs(row.close_time) >= parseKolvipSigTimeMs(row.open_time) - 60_000);
});

test("BTW row: open on signalAt, TP close paired, survives display enrich", async () => {
  const cache = mockCache([
    ["BTW", "2026-12-12T06:21:11+00:00", 4.448867],
    ["BTW", "2026-12-12T08:27:00+00:00", 4.55],
  ]);
  const openItem = {
    ...BTW_ITEM,
    digest: "btw-open",
    signalAt: "2026-12-12T06:21:11+00:00",
    entered: true,
    outcome: "pending",
    preview: "#BTW 市價進多 (輕倉）",
    flat: { profiles: { card: { entered: true, outcome: "pending", entryHitAt: "2025-12-11T22:21:11.000Z" } } },
  };
  const closeItem = {
    digest: "btw-tp1",
    symbol: "BTW",
    signalAt: "2026-12-12T08:27:00+00:00",
    entered: true,
    outcome: "take_profit",
    preview: "#BTW TP1觸发止盈平仓",
    flat: { profiles: { card: { entered: true, outcome: "take_profit" } } },
  };
  const rows = await buildRowsFromBacktestItems([openItem, closeItem], SEVEN, {
    ...sevenOpts(),
    priceCache: cache,
  });
  const done = rows.find((r) => r.status === "done" && r.settlement_kind === "tp1");
  assert.ok(done);
  assert.equal(done.side, "多");
  assert.equal(done.open_time, openItem.signalAt);
  assert.ok(
    Math.abs(
      parseKolvipSigTimeMs(done.close_time) - parseKolvipSigTimeMs(closeItem.signalAt),
    ) <= 60_000,
  );
  assert.ok(Number(done.pnl_pct) > 0);
  const detail = enrichBloggerDetailForDisplay({ stat: { count: 1 }, history: [done], open: [] });
  assert.equal(detail.history[0].side, "多");
});

test("BTC close notice pairs with prior open", async () => {
  const cache = mockCache([
    ["BTC", "2026-12-11T10:04:15+00:00", 47115.5],
    ["BTC", "2026-12-11T11:30:52+00:00", 47350],
  ]);
  const openItem = {
    digest: "btc-open",
    symbol: "BTC",
    direction: "多",
    signalAt: "2026-12-11T10:04:15+00:00",
    entered: true,
    outcome: "pending",
    preview: "#BTC 市价进多",
    flat: { profiles: { card: { entered: true, outcome: "pending", entryHitAt: "2026-12-11T02:04:15.000Z" } } },
  };
  const closeItem = {
    digest: "d117ece72814a2701008",
    symbol: "BTC",
    signalAt: "2026-12-11T11:30:52+00:00",
    entered: true,
    outcome: "take_profit",
    preview: "#BTC TP1觸发止盈平仓",
    flat: { profiles: { card: { entered: true, outcome: "pending", periodicMark: { price: 47350 } } } },
  };
  const rows = await buildRowsFromBacktestItems([openItem, closeItem], SEVEN, {
    ...sevenOpts(),
    priceCache: cache,
  });
  const paired = rows.find((r) => r.status === "done" && r.settlement_kind === "tp1");
  assert.ok(paired);
  assert.equal(paired.open_time, openItem.signalAt);
  assert.equal(parseKolvipSigTimeMs(paired.close_time), parseKolvipSigTimeMs(closeItem.signalAt));
  assert.equal(paired.side, "多");
  assert.equal(paired.exit_px, 47350);
});

test("close notice alone does not become a row", async () => {
  const cache = mockCache([]);
  const closeOnly = {
    digest: "tp3",
    symbol: "POWER",
    signalAt: "2026-12-10T13:20:29+00:00",
    entered: true,
    outcome: "take_profit",
    preview: "#POWER TP3觸發止盈平倉！✅",
    flat: { profiles: { card: { settlementPrice: 0.07731, entered: true } } },
  };
  const rows = await buildRowsFromBacktestItems([closeOnly], SEVEN, {
    ...sevenOpts(),
    priceCache: cache,
  });
  assert.equal(rows.length, 0);
});

test("enforce drops incomplete done without exit", () => {
  assert.equal(
    enforceTelegramSigRowTimePricePnL({
      side: "多",
      status: "done",
      settled: true,
      open_time: "2026-12-12T10:26:11+00:00",
      close_time: "2026-12-12T11:10:00.000Z",
      entry_px: 4.5,
      exit_px: null,
    }),
    null,
  );
});

test("TAG entered=false still opens from messageText", async () => {
  const cache = mockCache([["TAG", "2026-12-11T06:40:28+00:00", 0.00042]]);
  const openItem = {
    digest: "6c09f29827eada28281f",
    symbol: "TAG",
    direction: "空",
    signalAt: "2026-12-11T06:40:28+00:00",
    entered: false,
    outcome: "pending",
    preview: "concatenated wrong #BTC prices",
    messageText: "#TAG 市價進空",
    flat: { profiles: { card: { entered: false, isShort: true, entryHitAt: "2025-12-10T22:40:28.000Z" } } },
  };
  const rows = await buildRowsFromBacktestItems([openItem], SEVEN, {
    ...sevenOpts({ simulationNowMs: Date.parse("2026-12-11T07:00:00Z") }),
    priceCache: cache,
  });
  const open = rows.find((r) => r.status === "open");
  assert.ok(open);
  assert.equal(open.side, "空");
  assert.equal(open.remaining_slices, "3/3");
});

test("POWER close pairs latest open not oldest", async () => {
  const cache = mockCache([
    ["POWER", "2025-12-08T01:51:00+00:00", 0.17979],
    ["POWER", "2025-12-10T08:18:00+00:00", 0.17],
    ["POWER", "2025-12-10T08:43:00+00:00", 0.165],
  ]);
  const oldOpen = {
    digest: "p-old",
    symbol: "POWER",
    signalAt: "2025-12-08T01:51:00+00:00",
    entered: true,
    preview: "#POWER 市價進空",
    messageText: "#POWER 市價進空",
    flat: { profiles: { card: { entered: true, isShort: true } } },
  };
  const newOpen = {
    digest: "p-new",
    symbol: "POWER",
    signalAt: "2025-12-10T08:18:00+00:00",
    entered: true,
    preview: "#POWER 市價進空",
    messageText: "#POWER 市價進空",
    flat: { profiles: { card: { entered: true, isShort: true } } },
  };
  const plan = {
    digest: "p-plan",
    symbol: "POWER",
    signalAt: "2025-12-10T08:19:00+00:00",
    entered: false,
    messageText: "第一止盈：0.16\n第二止盈：0.15\n第三止盈：0.14\n止损：0.18",
  };
  const tp1 = {
    digest: "p-tp1",
    symbol: "POWER",
    signalAt: "2025-12-10T08:40:00+00:00",
    entered: true,
    messageText: "#POWER TP1觸发止盈平仓",
    flat: { profiles: { card: { entered: true } } },
  };
  const tp2 = {
    digest: "p-tp2",
    symbol: "POWER",
    signalAt: "2025-12-10T08:43:00+00:00",
    entered: true,
    preview: "#POWER TP2觸发止盈平仓",
    messageText: "#POWER TP2觸发止盈平仓",
    flat: { profiles: { card: { entered: true } } },
  };
  const rows = await buildRowsFromBacktestItems([oldOpen, newOpen, plan, tp1, tp2], SEVEN, {
    ...sevenOpts({ simulationNowMs: Date.parse("2025-12-10T09:00:00Z") }),
    priceCache: cache,
  });
  const paired = rows.find((r) => r.status === "done" && r.settlement_kind === "tp2");
  assert.ok(paired);
  assert.equal(paired.open_time, newOpen.signalAt);
});

test("backtestInvalid primary open still maps with cached price", async () => {
  const cache = mockCache([["IOTX", "2026-12-09T16:01:48+00:00", 0.004272]]);
  const openItem = {
    digest: "3ec2f7500e3e50885f0c",
    symbol: "WRONG",
    backtestInvalid: true,
    signalAt: "2026-12-09T16:01:48+00:00",
    entered: false,
    preview: "bad preview",
    flat: { profiles: { card: { entered: false } } },
  };
  openItem.messageText = "#IOTX  市價進空";
  const rows = await buildRowsFromBacktestItems([openItem], SEVEN, {
    ...sevenOpts({ simulationNowMs: Date.parse("2026-12-09T17:00:00Z") }),
    priceCache: cache,
  });
  const open = rows.find((r) => r.status === "open" && r.symbol === "IOTX");
  assert.ok(open);
  assert.equal(open.side, "空");
  assert.equal(open.entry_px, 0.004272);
});

test("ETH open uses symbol from message not item.symbol", async () => {
  const cache = mockCache([
    ["ETH", "2026-12-10T02:04:37+00:00", 1475.77],
    ["ETH", "2026-12-10T02:40:30+00:00", 1482.54],
  ]);
  const openItem = {
    digest: "3023fb3710e7f235dcbb",
    symbol: "IOTX",
    signalAt: "2026-12-10T02:04:37+00:00",
    entered: true,
    preview: "wrong",
    messageText: "#ETH   市價進多",
    flat: { profiles: { card: { entered: true } } },
  };
  const closeItem = {
    digest: "cb396d840be5f2b0e010",
    symbol: "IOTX",
    signalAt: "2026-12-10T02:40:30+00:00",
    entered: true,
    messageText: "#ETH     TP1觸發止盈平倉",
    flat: { profiles: { card: { entered: true } } },
  };
  const rows = await buildRowsFromBacktestItems([openItem, closeItem], SEVEN, {
    ...sevenOpts(),
    priceCache: cache,
  });
  const done = rows.find(
    (r) => r.symbol === "ETH" && r.status === "done" && r.settlement_kind === "tp1",
  );
  assert.ok(done);
  assert.equal(done.side, "多");
  assert.equal(
    parseKolvipSigTimeMs(done.open_time),
    parseKolvipSigTimeMs(openItem.signalAt),
  );
  assert.equal(done.entry_px, 1475.77);
  assert.equal(done.exit_px, 1482.54);
  assert.ok(Number(done.pnl_pct) > 0);
});

test("primary open is not closed by backtest settlement", async () => {
  const cache = mockCache([["ENA", "2025-12-09T01:56:42+00:00", 0.1083]]);
  const openItem = {
    digest: "ena-open",
    symbol: "ENA",
    signalAt: "2025-12-09T01:56:42+00:00",
    entered: true,
    outcome: "take_profit",
    messageText: "#ENA  市價進空",
    preview: "#ENA  市價進空",
    flat: {
      profiles: {
        card: {
          entered: true,
          outcome: "take_profit",
          settlementAt: "2025-12-09T02:15:00.000Z",
          settlementPrice: 0.103068,
        },
      },
    },
  };
  const rows = await buildRowsFromBacktestItems([openItem], SEVEN, {
    ...sevenOpts({ simulationNowMs: Date.parse("2025-12-09T03:00:00Z") }),
    priceCache: cache,
  });
  const openRows = rows.filter((r) => r.status === "open");
  assert.equal(openRows.length, 1);
  assert.equal(openRows[0].exit_px, null);
  assert.equal(openRows[0].remaining_slices, "3/3");
});

test("BTW profit doubling notice is a close", () => {
  const t = "#BTW  🔼🔼 5x 利潤翻倍！";
  assert.equal(isCloseNoticeMessage(t), true);
});

test("recoverBacktestExitPrice prefers settlement", () => {
  const liq = { settlementPrice: 4.866372, settlementAt: "2026-12-12T03:10:00.000Z" };
  assert.equal(recoverBacktestExitPrice(liq, { signalAt: "2026-12-12T10:26:11+00:00" }), 4.866372);
});