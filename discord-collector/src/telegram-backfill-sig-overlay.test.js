import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backtestItemToTelegramSigHistoryRow,
  buildRowsFromBacktestItems,
  enforceTelegramSigRowTimePricePnL,
  recoverBacktestExitPrice,
  resolveTelegramBackfillItemSide,
} from "./telegram-backfill-sig-overlay.js";
import { computeSignalBacktestOffsetMs as offsetMs } from "./telegram-backfill-timeline.js";
import { enrichBloggerDetailForDisplay } from "./kolvip-sig-blogger-display.js";
import { formatBloggerSideLabel } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import { formatKolvipSigOpenTime, formatKolvipSigCloseTime } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";

const SEVEN = { evalSideDefault: "short", chatId: "-1004431244373", name: "Seven-VIP" };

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

test("computeSignalBacktestOffsetMs detects 8h skew", () => {
  const o = offsetMs("2026-12-12T10:26:11+00:00", "2026-12-12T02:26:11.000Z");
  assert.equal(o, 8 * 3_600_000);
});

test("resolveTelegramBackfillItemSide: parsed 多 beats evalSideDefault short", () => {
  assert.equal(
    resolveTelegramBackfillItemSide({ direction: "多", directionNorm: "long" }, SEVEN),
    "多",
  );
  assert.equal(
    resolveTelegramBackfillItemSide(
      { direction: "多", preview: "#BTW TP1觸发止盈平仓" },
      SEVEN,
      { inheritedSide: "多", preferCloseNotice: true },
    ),
    "多",
  );
});

test("BTW row: open on signalAt, close shifted +8h, survives display enrich", () => {
  const row = backtestItemToTelegramSigHistoryRow(BTW_ITEM, SEVEN);
  assert.ok(row);
  assert.equal(row.side, "多");
  assert.equal(row.open_time, "2026-12-12T10:26:11+00:00");
  assert.equal(formatKolvipSigOpenTime(row).display, "2026-12-12 18:26");
  const closeDisplay = formatKolvipSigCloseTime(row).display;
  assert.notEqual(closeDisplay, "–");
  assert.equal(row.exit_px, 4.866372);
  assert.ok(Number(row.pnl_pct) > 7.5 && Number(row.pnl_pct) < 8.5);

  const detail = enrichBloggerDetailForDisplay({ stat: { count: 1 }, history: [row], open: [] });
  const h = detail.history[0];
  assert.equal(h.side, "多");
  assert.equal(h.exit_px, 4.866372);
  assert.ok(h.close_time);
  assert.ok(Number(h.pnl_pct) > 0);
});

test("evalSideDefault cannot flip BTW long pnl negative", () => {
  const row = backtestItemToTelegramSigHistoryRow(BTW_ITEM, SEVEN);
  assert.ok(row && Number(row.pnl_pct) > 0);
  assert.equal(formatBloggerSideLabel(row.side), "多");
});

test("BTC close notice pairs with prior open and keeps mark exit", () => {
  const openItem = {
    digest: "btc-open",
    symbol: "BTC",
    direction: "多",
    directionNorm: "long",
    signalAt: "2026-12-11T10:04:15+00:00",
    entered: true,
    outcome: "pending",
    preview: "#BTC 市价进多",
    flat: {
      profiles: {
        card: {
          entryHitAt: "2026-12-11T02:04:15.000Z",
          entryPriceUsed: 47115.5,
          entered: true,
          outcome: "pending",
        },
      },
    },
  };
  const closeItem = {
    digest: "d9438ba772e20ae00784",
    symbol: "BTC",
    direction: "多",
    signalAt: "2026-12-12T04:05:05+00:00",
    entered: true,
    outcome: "take_profit",
    preview: "#BTC TP2觸发止盈平仓！✅",
    flat: {
      profiles: {
        card: {
          entered: true,
          outcome: "pending",
          entryPriceUsed: 46592,
          entryHitAt: "2026-12-11T20:05:05.000Z",
          settlementPrice: null,
          periodicMark: { price: 47637.6, pnlPct: 224.42 },
        },
      },
    },
  };
  const rows = buildRowsFromBacktestItems([openItem, closeItem], SEVEN);
  const btcDone = rows.filter((r) => r.symbol === "BTC" && r.status === "done");
  assert.ok(btcDone.length >= 1);
  const paired = btcDone.find((r) => String(r.id).includes("d9438ba"));
  assert.ok(paired);
  assert.equal(paired.entry_px, 47115.5);
  assert.equal(paired.open_time, openItem.signalAt);
  assert.equal(paired.close_time, closeItem.signalAt);
  assert.equal(paired.exit_px, 47637.6);
  assert.equal(paired.side, "多");
});

test("recoverBacktestExitPrice uses periodicMark", () => {
  const liq = { periodicMark: { price: 47637.6 } };
  assert.equal(recoverBacktestExitPrice(liq, {}), 47637.6);
});

test("enforce drops incomplete done without exit but not paired rows", () => {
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