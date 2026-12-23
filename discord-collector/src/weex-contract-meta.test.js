import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseWeexContractMeta, formatWeexPrice, resolveWeexQuantityPrecision } from "./weex-api.js";
import { resolveBitgetOrderSize } from "./bitget-order-from-signal.js";
import { attachFixedLadderAfterOpen } from "./fixed-ladder-exchange.js";
import { computeFixedLadderPrices } from "./fixed-ladder-exit.js";
import { persistTelegramAutoTradeFailure } from "./telegram-auto-trade.js";

describe("resolveWeexQuantityPrecision", () => {
  it("0 保留为 0（不误回落到 3）", () => {
    assert.deepEqual(resolveWeexQuantityPrecision(0), { volumePlace: 0, sizeMultiplier: 0 });
  });
  it("负数按 10^n 步长", () => {
    assert.deepEqual(resolveWeexQuantityPrecision(-1), { volumePlace: 0, sizeMultiplier: 10 });
    assert.deepEqual(resolveWeexQuantityPrecision(-2), { volumePlace: 0, sizeMultiplier: 100 });
  });
});

function metaFromExchangeInfo(partial) {
  return parseWeexContractMeta(partial);
}

describe("parseWeexContractMeta 今日合约样例", () => {
  const cases = [
    {
      name: "ETHUSDT",
      info: { pricePrecision: 2, quantityPrecision: 3, minOrderSize: 0.001, maxLeverage: 400 },
      expect: { volumePlace: 3, sizeMultiplier: 0, minTradeNum: 0.001 },
    },
    {
      name: "GRASSUSDT",
      info: { pricePrecision: 4, quantityPrecision: -1, minOrderSize: 10, contractVal: 10, maxLeverage: 100 },
      expect: { volumePlace: 0, sizeMultiplier: 10, minTradeNum: 10 },
    },
    {
      name: "ALGOUSDT",
      info: { pricePrecision: 5, quantityPrecision: -1, minOrderSize: 10, contractVal: 10, maxLeverage: 200 },
      expect: { volumePlace: 0, sizeMultiplier: 10, minTradeNum: 10 },
    },
    {
      name: "HOMEUSDT",
      info: { pricePrecision: 6, quantityPrecision: -2, minOrderSize: 100, contractVal: 100, maxLeverage: 50 },
      expect: { volumePlace: 0, sizeMultiplier: 100, minTradeNum: 100 },
    },
    {
      name: "SOXSUSDT",
      info: { pricePrecision: 3, quantityPrecision: 0, minOrderSize: 1, maxLeverage: 25 },
      expect: { volumePlace: 0, sizeMultiplier: 1, minTradeNum: 1 },
    },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const m = metaFromExchangeInfo(c.info);
      assert.equal(m.volumePlace, c.expect.volumePlace, "volumePlace");
      assert.equal(m.sizeMultiplier, c.expect.sizeMultiplier, "sizeMultiplier");
      assert.equal(m.minTradeNum, c.expect.minTradeNum, "minTradeNum");
    });
  }
});

describe("resolveBitgetOrderSize 离线回放", () => {
  it("ETH 核动力 5U×100x @1523.25 → 0.328", () => {
    const meta = metaFromExchangeInfo({
      pricePrecision: 2,
      quantityPrecision: 3,
      minOrderSize: 0.001,
    });
    const r = resolveBitgetOrderSize(5, 1523.25, meta, { leverage: 100, dryRun: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.size, "0.328");
  });

  it("步长合约向下取整，避免 ceil 放大仓位", () => {
    const meta = metaFromExchangeInfo({ pricePrecision: 4, quantityPrecision: -1, minOrderSize: 10 });
  const exact = resolveBitgetOrderSize(5, 2.5, meta, { leverage: 10, dryRun: true });
    assert.equal(exact.ok, true);
    assert.equal(exact.size, "20");
    const floored = resolveBitgetOrderSize(5, 2.8, meta, { leverage: 10, dryRun: true });
    assert.equal(floored.ok, true);
    assert.equal(floored.size, "10");
  });

  it("GRASS/ALGO/HOME 不因负数 precision 抛错", () => {
    for (const sym of [
      { quantityPrecision: -1, minOrderSize: 10, price: 2.5 },
      { quantityPrecision: -1, minOrderSize: 10, price: 0.11 },
      { quantityPrecision: -2, minOrderSize: 100, price: 0.07204 },
    ]) {
      const meta = metaFromExchangeInfo({
        pricePrecision: 4,
        quantityPrecision: sym.quantityPrecision,
        minOrderSize: sym.minOrderSize,
      });
      const r = resolveBitgetOrderSize(5, sym.price, meta, { leverage: 10, dryRun: true });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.match(r.size, /^\d+(\.\d+)?$/);
    }
  });

  it("SOXS 整数张且不低于最小量", () => {
    const meta = metaFromExchangeInfo({ pricePrecision: 3, quantityPrecision: 0, minOrderSize: 1 });
    const r = resolveBitgetOrderSize(5, 39.605, meta, { leverage: 10, dryRun: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.size, "1");
    assert.equal(Number(r.size) % 1, 0);
  });
});

describe("固定阶梯 ETH 止盈价对齐 pricePrecision", () => {
  it("half10 1675.575 → 1675.58", () => {
    const meta = metaFromExchangeInfo({ pricePrecision: 2, quantityPrecision: 3 });
    const p = computeFixedLadderPrices(1523.25, "long");
    assert.ok(p);
    assert.equal(formatWeexPrice(p.halfTp, meta), "1675.58");
  });

  it("attachFixedLadderAfterOpen WEEX 提交两位小数触发价", async () => {
    const calls = [];
    const client = {
      placeTpSlOrder: async (p) => {
        calls.push(p);
        return { orderId: "1" };
      },
    };
    const meta = metaFromExchangeInfo({ pricePrecision: 2, quantityPrecision: 3 });
    const rec = {
      status: "open_placed",
      symbol: "ETHUSDT",
      holdSide: "long",
      side: "buy",
      size: "0.328",
      fillPrice: 1523.25,
      pricePrecision: 2,
      priceStep: 0.01,
      volumePlace: 3,
    };
    await attachFixedLadderAfterOpen("weex", client, rec, { cardId: 2641219, dryRun: false, contractMeta: meta });
    const half = calls.find((c) => String(c.triggerPrice).startsWith("1675"));
    assert.ok(half, JSON.stringify(calls));
    assert.equal(half.triggerPrice, "1675.58");
  });
});

describe("persistTelegramAutoTradeFailure", () => {
  it("写入审计与 parsedJson", async () => {
    /** @type {Record<string, unknown>} */
    let saved = {};
    const store = {
      async getSignalCardById() {
        return { parsed_json: { symbol: "GRASSUSDT", parser: "telegram" } };
      },
      async updateSignalCard(_id, patch) {
        saved = patch.parsedJson;
        return {};
      },
    };
    await persistTelegramAutoTradeFailure(store, {
      cardId: 2651408,
      exchange: "weex",
      error: "toFixed() digits argument must be between 0 and 100",
      symbol: "GRASSUSDT",
      direction: "long",
      parsed: { symbol: "GRASSUSDT" },
    });
    assert.equal(/** @type {Record<string, unknown>} */ (saved).weexOrder?.status, "failed");
    assert.match(String(/** @type {Record<string, unknown>} */ (saved).autoTradeLastError), /toFixed/);
  });
});