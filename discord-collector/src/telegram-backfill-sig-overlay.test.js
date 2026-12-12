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
import { enrichBloggerDetailForDisplay, sanitizeHistoryRowCloseFields } from "./kolvip-sig-blogger-display.js";
import { formatBloggerSideLabel } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import {
  formatKolvipSigOpenTime,
  formatKolvipSigCloseTime,
  parseKolvipSigTimeMs,
} from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";
import { messagePriceCacheKey } from "./telegram-sig-message-price.js";

const SEVEN = { evalSideDefault: "short", chatId: "-1004431244373", name: "Seven-VIP" };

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

test("BTW row: open on signalAt, close shifted, survives display enrich", async () => {
  const cache = mockCache([
    ["BTW", "2026-12-12T10:26:11+00:00", 4.506],
    ["BTW", "2026-12-12T11:10:00.000Z", 4.866],
  ]);
  const row = await backtestItemToTelegramSigHistoryRow(BTW_ITEM, SEVEN, {
    skipNetwork: true,
    priceCache: cache,
  });
  assert.ok(row);
  assert.equal(row.side, "多");
  assert.equal(formatKolvipSigOpenTime(row).display, "2026-12-12 18:26");
  assert.ok(Number(row.exit_px) > 4.86);
  const detail = enrichBloggerDetailForDisplay({ stat: { count: 1 }, history: [row], open: [] });
  const h = detail.history[0];
  assert.equal(h.side, "多");
  assert.ok(h.exit_px != null && Number(h.exit_px) > 4.86);
  assert.ok(formatKolvipSigCloseTime(h).display !== "–");
  assert.ok(Number(h.pnl_pct) > 0);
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
    skipNetwork: true,
    priceCache: cache,
  });
  const paired = rows.find((r) => String(r.id).includes("d117ece"));
  assert.ok(paired);
  assert.equal(paired.open_time, openItem.signalAt);
  assert.equal(paired.close_time, closeItem.signalAt);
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
  const rows = await buildRowsFromBacktestItems([closeOnly], SEVEN, { skipNetwork: true, priceCache: cache });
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

test("recoverBacktestExitPrice prefers settlement", () => {
  const liq = { settlementPrice: 4.866372, settlementAt: "2026-12-12T03:10:00.000Z" };
  assert.equal(recoverBacktestExitPrice(liq, { signalAt: "2026-12-12T10:26:11+00:00" }), 4.866372);
});