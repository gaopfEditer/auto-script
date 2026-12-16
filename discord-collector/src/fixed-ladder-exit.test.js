import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildFixedLadderPlan,
  decideFixedLadderStep,
  stampFixedLadderRecord,
} from "./fixed-ladder-exit.js";
import { attachFixedLadderAfterOpen, runFixedLadderStep } from "./fixed-ladder-exchange.js";
import { executeStagedMarketOpen } from "./bitget-staged-order.js";
import { executeWeexStagedMarketOpen } from "./weex-staged-order.js";
import { resolveChannelBitgetTrade, loadBitgetTradeConfig } from "./bitget-trade-config.js";
import { resolveChannelWeexTrade, loadWeexTradeConfig } from "./weex-trade-config.js";
import { resolveBitgetOrderSize } from "./bitget-order-from-signal.js";

const channelTrade = {
  marginMode: "crossed",
  leverage: 10,
  orderSizeUsdt: 2,
  orderType: "market",
  productType: "USDT-FUTURES",
  stagedTrade: true,
  initialSlPct: 10,
  tpPartialRatios: [0.5, 1],
};

describe("固定阶梯计算", () => {
  it("多单：-10% 止损、+10% 减半、+20% 全平、成本价", () => {
    const p = buildFixedLadderPlan({ entry: 100, direction: "多", size: "10", contractMeta: { volumePlace: 2 } });
    assert.equal(p.stopLoss, "90");
    assert.equal(p.halfTp, "110");
    assert.equal(p.finalTp, "120");
    assert.equal(p.breakevenSl, "100");
    assert.equal(Number(p.halfSize), 5);
    assert.equal(Number(p.finalSize), 5);
  });
  it("空单：方向相反", () => {
    const p = buildFixedLadderPlan({ entry: 100, direction: "空", size: "3", contractMeta: { volumePlace: 0 } });
    assert.equal(p.stopLoss, "110");
    assert.equal(p.halfTp, "90");
    assert.equal(p.finalTp, "80");
    assert.equal(Number(p.halfSize), 1);
    assert.equal(Number(p.finalSize), 2);
  });
  it("2u 保证金 × 10x = 名义 20u", () => {
    const r = resolveBitgetOrderSize(2, 2, { minTradeNum: 0, minTradeUsdt: 0, volumePlace: 3, sizeMultiplier: 0 }, { dryRun: true, leverage: 10 });
    assert.equal(r.ok, true);
    assert.equal(Number(r.size), 10);
  });
});

describe("渠道参数 2u / 10x / 初始止损 10%", () => {
  it("Telegram 下单白名单与 copy_lead", () => {
    const cfg = loadBitgetTradeConfig();
    for (const cid of ["-1001720924085", "copy_lead_123"]) {
      const r = resolveChannelBitgetTrade(cid, { ...cfg, enabled: true });
      if (!r) continue;
      assert.equal(r.channel.orderSizeUsdt, 2, cid);
      assert.equal(r.channel.marginMode, "crossed", cid);
      assert.equal(r.channel.leverage, 10, cid);
      assert.equal(r.channel.initialSlPct, 10, cid);
    }
    const w = resolveChannelWeexTrade("-1001720924085", { ...loadWeexTradeConfig(), enabled: true });
    if (w) {
      assert.equal(w.channel.orderSizeUsdt, 2);
      assert.equal(w.channel.marginMode, "crossed");
      assert.equal(w.channel.leverage, 10);
    }
  });
});

describe("开仓干跑：预挂 +10% 减半与 +20% 剩余止盈", () => {
  it("Bitget dry-run", async () => {
    const r = await executeStagedMarketOpen(null, {
      parsed: { symbol: "SOLUSDT", direction: "多", entry: "100", stopLoss: "97", takeProfits: ["103"] },
      channelTrade,
      cardId: 1,
      dryRun: true,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    const rec = r.record;
    assert.equal(Number(rec.stopLossPrice), 90, "信号自带止损 97 被固定 -10% 覆盖");
    assert.deepEqual(rec.takeProfits, ["110", "120"]);
    assert.equal(rec.fixedLadder.halfTpPlaced, true);
    assert.equal(rec.fixedLadder.finalTpPlaced, true);
    assert.equal(Number(rec.fixedLadder.halfSize) * 2 <= Number(rec.size) + 1e-9, true);
    assert.equal(rec.phase, "full");
  });
  it("WEEX dry-run 空单", async () => {
    const r = await executeWeexStagedMarketOpen(null, {
      parsed: { symbol: "SOLUSDT", direction: "空", entry: "100", stopLoss: "103", takeProfits: ["97"] },
      channelTrade,
      cardId: 2,
      dryRun: true,
    });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(Number(r.record.stopLossPrice), 110);
    assert.deepEqual(r.record.takeProfits, ["90", "80"]);
  });
});

function ladderOrder(extra = {}) {
  const rec = { status: "open_placed", symbol: "SOLUSDT", holdSide: "long", side: "buy", size: "10", fillPrice: 100 };
  stampFixedLadderRecord(rec, buildFixedLadderPlan({ entry: 100, direction: "long", size: "10", contractMeta: { volumePlace: 2 } }));
  rec.fixedLadder.halfTpPlaced = true;
  rec.fixedLadder.finalTpPlaced = true;
  return { ...rec, ...extra };
}

describe("前一半达到后：剩余止损移到成本价", () => {
  it("未到 +10% 不动", () => {
    assert.equal(decideFixedLadderStep(ladderOrder(), { price: 105, positionSize: 10 }).action, "none");
  });
  it("价格到 +10% → 移到成本价", () => {
    assert.equal(decideFixedLadderStep(ladderOrder(), { price: 110, positionSize: 10 }).action, "breakeven_only");
  });
  it("仓位已减半但价格回落 → 仍移到成本价", () => {
    assert.equal(decideFixedLadderStep(ladderOrder(), { price: 104, positionSize: 5 }).action, "breakeven_only");
  });
  it("减半后回到成本价 → 平掉剩余", () => {
    assert.equal(decideFixedLadderStep(ladderOrder(), { price: 99.5, positionSize: 5 }).action, "close_rest_at_breakeven");
  });
  it("仓位已平 → 跳过", () => {
    assert.equal(decideFixedLadderStep(ladderOrder(), { price: 111, positionSize: 0 }).action, "skip");
  });

  for (const exchange of ["bitget", "weex"]) {
    it(`${exchange}：+10% 后把止损改到成本价，且不发市价减仓单`, async () => {
      const calls = [];
      const client = {
        withHoldSideFallback: async (fn) => fn("long"),
        placePosTpsl: async (p) => (calls.push(["placePosTpsl", p]), { data: { orderId: "sl1" } }),
        placeTpslOrder: async (p) => (calls.push(["placeTpslOrder", p]), { data: { orderId: "tp" } }),
        placeTpSlOrder: async (p) => (calls.push(["placeTpSlOrder", p]), { orderId: "x" }),
        placeOrder: async (p) => (calls.push(["placeOrder", p]), {}),
        placeMarketOrder: async (p) => (calls.push(["placeMarketOrder", p]), {}),
        getSinglePosition: async () => ({ data: [{ symbol: "SOLUSDT", holdSide: "long", total: "5" }] }),
        getPositionList: async () => [{ symbol: "SOLUSDT", positionSide: "LONG", size: "5" }],
        getMixTicker: async () => ({ markPrice: "111" }),
      };
      const r = await runFixedLadderStep(exchange, client, { prevOrder: ladderOrder(), cardId: 9, price: 111 });
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.action, "breakeven_only");
      assert.equal(r.record.fixedLadder.breakevenDone, true);
      assert.equal(Number(r.record.stopLossPrice), 100);
      const sl = calls.find((c) => c[0] === "placePosTpsl" || (c[0] === "placeTpSlOrder" && c[1].planType === "STOP_LOSS"));
      assert.ok(sl, JSON.stringify(calls));
      assert.equal(Number(sl[1].stopLossTriggerPrice ?? sl[1].triggerPrice), 100);
      assert.equal(calls.some((c) => c[0] === "placeOrder" || c[0] === "placeMarketOrder"), false);
    });

    it(`${exchange}：开仓后挂出的两张止盈单`, async () => {
      const calls = [];
      const client = {
        withHoldSideFallback: async (fn) => fn("long"),
        placeTpslOrder: async (p) => (calls.push(p), { data: {} }),
        placeTpSlOrder: async (p) => (calls.push(p), {}),
      };
      const rec = { status: "open_placed", symbol: "SOLUSDT", holdSide: "long", side: "buy", size: "10", fillPrice: 100, volumePlace: 2 };
      await attachFixedLadderAfterOpen(exchange, client, rec, { cardId: 3, dryRun: false });
      assert.equal(calls.length, 2);
      const prices = calls.map((c) => Number(c.triggerPrice));
      const sizes = calls.map((c) => Number(c.size ?? c.quantity));
      assert.deepEqual(prices, [110, 120]);
      assert.deepEqual(sizes, [5, 5]);
    });
  }
});
