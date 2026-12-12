import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backtestItemToTelegramSigHistoryRow,
  enforceTelegramSigRowTimePricePnL,
  parseReportedLeveragedYieldPct,
  resolveTelegramBackfillItemSide,
} from "./telegram-backfill-sig-overlay.js";
import { formatBloggerSideLabel, priceMovePnlPct } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";

const SEVEN_PROFILE = { evalSideDefault: "short", chatId: "-1004431244373", name: "Seven-VIP" };

test("resolveTelegramBackfillItemSide: 多/short default does not flip parsed long", () => {
  assert.equal(
    resolveTelegramBackfillItemSide({ direction: "多", directionNorm: "long" }, SEVEN_PROFILE),
    "多",
  );
  assert.equal(resolveTelegramBackfillItemSide({ direction: "空" }, SEVEN_PROFILE), "空");
  assert.equal(resolveTelegramBackfillItemSide({ direction: "" }, SEVEN_PROFILE), "空");
  assert.equal(resolveTelegramBackfillItemSide({ direction: "" }, { evalSideDefault: "long" }), "多");
});

test("formatBloggerSideLabel: Chinese 多 is long not short (old UI bug)", () => {
  assert.equal(formatBloggerSideLabel("多"), "多");
  assert.equal(formatBloggerSideLabel("空"), "空");
});

test("backtestItemToTelegramSigHistoryRow: settled row has paired times and prices + pnl from prices", () => {
  /** @type {Record<string, unknown>} */
  const item = {
    digest: "1f56aad669377f2e90e7",
    symbol: "BTW",
    direction: "多",
    directionNorm: "long",
    signalAt: "2026-12-12T10:26:11+00:00",
    entered: true,
    outcome: "take_profit",
    pnlPct: 160,
    pnlLabel: "+160.00% (@20x)",
    flat: {
      profiles: {
        card: {
          isShort: false,
          leverage: 20,
          entryHitAt: "2026-12-12T10:26:11.000Z",
          settlementAt: "2026-12-12T11:10:00.000Z",
          entryPriceUsed: 4.5059,
          settlementPrice: 4.866372,
          pnlPct: 160,
        },
      },
    },
  };
  const row = backtestItemToTelegramSigHistoryRow(item, SEVEN_PROFILE, { cacheLabel: "month2" });
  assert.ok(row);
  assert.equal(row.side, "多");
  assert.ok(row.open_time);
  assert.ok(row.close_time);
  assert.ok(Number(row.entry_px) > 0);
  assert.ok(Number(row.exit_px) > 0);
  const expected = priceMovePnlPct({
    side: "多",
    entry_px: row.entry_px,
    exit_px: row.exit_px,
  });
  assert.equal(row.pnl_pct, expected);
  assert.ok(Number(row.pnl_pct) > 0);
  assert.equal(row.yield_basis, "price_move_1x");
});

test("backtestItemToTelegramSigHistoryRow: wrong evalSideDefault alone cannot invert BTW long pnl sign", () => {
  const item = {
    digest: "bt-fake",
    symbol: "BTW",
    direction: "多",
    entered: true,
    outcome: "take_profit",
    pnlPct: 160,
    flat: {
      profiles: {
        card: {
          isShort: false,
          entryHitAt: "2026-12-12T10:26:11.000Z",
          settlementAt: "2026-12-12T11:10:00.000Z",
          entryPriceUsed: 4.5,
          settlementPrice: 4.86,
          pnlPct: 160,
          leverage: 20,
        },
      },
    },
  };
  const row = backtestItemToTelegramSigHistoryRow(item, SEVEN_PROFILE);
  assert.ok(row && Number(row.pnl_pct) > 0);
  const asShort = priceMovePnlPct({
    side: "空",
    entry_px: row.entry_px,
    exit_px: row.exit_px,
  });
  assert.ok(Number(asShort) < 0);
  assert.notEqual(row.pnl_pct, asShort);
});

test("enforceTelegramSigRowTimePricePnL drops close_time when exit_px missing", () => {
  const row = enforceTelegramSigRowTimePricePnL({
    side: "多",
    status: "done",
    settled: true,
    open_time: "2026-12-12T10:26:11.000Z",
    close_time: "2026-12-12T11:10:00.000Z",
    entry_px: 100,
    exit_px: null,
    pnl_pct: 8,
  });
  assert.equal(row, null);
});

test("settled row without close price is omitted from history (no time-only close)", () => {
  const row = backtestItemToTelegramSigHistoryRow(
    {
      digest: "btc-close-only",
      symbol: "BTC",
      direction: "多",
      entered: true,
      outcome: "take_profit",
      pnlPct: 224,
      preview: "收益率：+141.72🛍 槓桿：150x",
      flat: {
        profiles: {
          card: {
            isShort: false,
            entryHitAt: "2026-12-12T04:05:05.000Z",
            entryPriceUsed: 46592,
            settlementAt: "",
            settlementPrice: null,
            leverage: 150,
          },
        },
      },
    },
    SEVEN_PROFILE,
  );
  assert.equal(row, null);
});

test("parseReportedLeveragedYieldPct reads Seven-style close message", () => {
  assert.equal(parseReportedLeveragedYieldPct("收益率：+141.72🛍 槓桿：150x"), 141.72);
});