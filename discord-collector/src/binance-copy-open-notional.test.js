import assert from "node:assert/strict";
import { test } from "node:test";
import {
  meanOpenNotionalUFromCopyCards,
  notionalUsdtToOpenNotionalU,
  openNotionalUFromCopyCard,
  parseOpenNotionalUFromText,
} from "./binance-copy-open-notional.js";
import { mergeBloggerRowsBySymbolOpenWindow, rowOpenNotionalU } from "./kolvip-sig-blogger-display.js";

const SOXL_OPEN_BODY =
  "以均价为36.52USDT 卖出开空SOXLUSDT永续合约 ，成交数量为 1,368.92SOXL，总价值为 49,992.96USDT 。";

test("notionalUsdtToOpenNotionalU uses kilo-USDT for panel U", () => {
  assert.equal(notionalUsdtToOpenNotionalU(49992.96), 50);
  assert.equal(notionalUsdtToOpenNotionalU(3840.22), 3.8);
  assert.equal(notionalUsdtToOpenNotionalU(6169.78), 6.2);
});

test("parseOpenNotionalUFromText reads binance ledger", () => {
  assert.equal(parseOpenNotionalUFromText(SOXL_OPEN_BODY), 50);
});

test("openNotionalUFromCopyCard prefers legs.open_notional_usdt", () => {
  const u = openNotionalUFromCopyCard({
    text: SOXL_OPEN_BODY,
    signal: {
      notional_usdt: "100",
      copy_round_legs: { open_notional_usdt: "49992.96" },
      copy_settlement: { status: "settled", role: "round" },
    },
  });
  assert.equal(u, 50);
});

test("SOXL three opens merge to 60U cluster notional", () => {
  const legs = [
    { id: "1", coin: "SOXL", side: "short", status: "open", open_time: "2026-11-27T21:00:26+08:00", open_notional_u: 50 },
    { id: "2", coin: "SOXL", side: "short", status: "open", open_time: "2026-11-27T21:05:55+08:00", open_notional_u: 3.8 },
    { id: "3", coin: "SOXL", side: "short", status: "open", open_time: "2026-11-27T21:06:00+08:00", open_notional_u: 6.2 },
  ];
  const merged = mergeBloggerRowsBySymbolOpenWindow(legs);
  assert.equal(merged.length, 1);
  assert.equal(rowOpenNotionalU(merged[0]), 60);
});

test("meanOpenNotionalUFromCopyCards skips close-only notionals without open leg", () => {
  const { mean, sampleSize } = meanOpenNotionalUFromCopyCards([
    {
      signal: {
        notional_usdt: "203151.48",
        raw_action: "平空",
        copy_settlement: { status: "settled", role: "close" },
      },
    },
    {
      text: SOXL_OPEN_BODY,
      signal: {
        notional_usdt: "49992.96",
        raw_action: "开空",
        copy_settlement: { status: "open" },
      },
    },
  ]);
  assert.equal(sampleSize, 1);
  assert.equal(mean, 50);
});