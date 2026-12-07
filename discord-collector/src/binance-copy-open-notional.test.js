import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computePriorCalendarMonthOpenNotionalMean,
  openNotionalUsdtFromCard,
  openNotionalUsdtFromText,
  roundOpenNotionalU,
  rowOpenNotionalU,
} from "./binance-copy-open-notional.js";
import { cardToHistoryRow } from "./binance-copy-sig-sync.js";

test("roundOpenNotionalU keeps 1:1 USDT display scale", () => {
  assert.equal(roundOpenNotionalU(2635.57), 2635.6);
  assert.equal(roundOpenNotionalU(95.79), 95.8);
  assert.equal(roundOpenNotionalU(99.99), 100);
});

test("openNotionalUsdtFromCard prefers open leg notional_usdt", () => {
  const usdt = openNotionalUsdtFromCard({
    text: "平仓总价值为 999 USDT",
    signal: {
      copy_settlement: { status: "settled", net_u_5: 2.6, notional_usdt: 900 },
      copy_round_legs: { open_notional_usdt: 2635.57, notional_usdt: 900 },
    },
  });
  assert.equal(usdt, 2635.57);
});

test("openNotionalUsdtFromText parses 总价值为", () => {
  assert.equal(openNotionalUsdtFromText("ETH 开仓，总价值为 1200.5 USDT"), 1200.5);
});

test("cardToHistoryRow does not map net_u_5 to notional", () => {
  const row = cardToHistoryRow({
    tweet_id: "nu1",
    signal: {
      copy_settlement: { status: "settled", net_u_5: 125.5 },
      copy_path: { net_u_5margin: 999 },
      copy_round_legs: { open_notional_usdt: 2635.57 },
    },
  });
  assert.equal(row.net_u_5, 125.5);
  assert.equal(row.notional, 2635.6);
  assert.equal(row.open_notional_u, 2635.6);
});

test("rowOpenNotionalU ignores net_u_5 fallback", () => {
  assert.equal(rowOpenNotionalU({ net_u_5: 3.3, r: 1 }), null);
  assert.equal(rowOpenNotionalU({ open_notional_u: 2635.6 }), 2635.6);
});

test("computePriorCalendarMonthOpenNotionalMean filters by Shanghai calendar month", () => {
  const now = Date.parse("2026-12-07T12:00:00+08:00");
  const nov = "2026-11-15T10:00:00+08:00";
  const dec = "2026-12-02T10:00:00+08:00";
  const { mean, sampleSize } = computePriorCalendarMonthOpenNotionalMean(
    [
      { open_time: nov, open_notional_u: 100 },
      { open_time: nov, open_notional_u: 200 },
      { open_time: dec, open_notional_u: 999 },
    ],
    now,
  );
  assert.equal(sampleSize, 2);
  assert.equal(mean, 150);
});