import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveAutoTradeLeverage } from "./fixed-ladder-exit.js";
import { executeStagedMarketOpen } from "./bitget-staged-order.js";
import { executeWeexStagedMarketOpen } from "./weex-staged-order.js";
import { buildBitgetOrderPlan } from "./bitget-order-from-signal.js";
import { resolveChannelBitgetTrade, loadBitgetTradeConfig } from "./bitget-trade-config.js";
import { resolveChannelWeexTrade, loadWeexTradeConfig } from "./weex-trade-config.js";
import { config } from "./config.js";
import {
  leverageForKolvipSymbol,
  resolveKolvipBitgetPolicy,
  resolveKolvipMarginUsdt,
} from "./kolvip-bitget-autotrade.js";
import { isAutoTradeExcludedMajorSymbol } from "./trade-platform-toggles.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

const KOLVIP_FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "config",
  "kolvip-autotrade.fixture-enabled.json"
);
const PROFILES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "telegram",
  "channel_profiles.example.json"
);

const EXPECT = { SOL: 10, BTC: 100, ETH: 100, XAU: 50, MU: 50, SNDK: 50 };
const PATHS = [["telegram", "-1001720924085"]];

describe("杠杆约定", () => {
  it("山寨 10x / BTC ETH 100x / 黄金与美股代币 50x", () => {
    for (const [s, lev] of Object.entries(EXPECT)) {
      assert.equal(resolveAutoTradeLeverage(s), lev, s);
      assert.equal(resolveAutoTradeLeverage(`${s}USDT`), lev, `${s}USDT`);
    }
    assert.equal(resolveAutoTradeLeverage("PAXGUSDT"), 50);
    assert.equal(resolveAutoTradeLeverage("MUBARAK"), 10);
    assert.equal(resolveAutoTradeLeverage("PEPE"), 10);
  });

  for (const [name, cid] of PATHS) {
    it(`${name} 路径：Bitget / WEEX 干跑开仓的保证金与杠杆`, async () => {
      const bcfg = { ...loadBitgetTradeConfig(), enabled: true };
      const wcfg = { ...loadWeexTradeConfig(), enabled: true };
      const b = resolveChannelBitgetTrade(cid, bcfg, PROFILES);
      assert.ok(b, `bitget ${cid}`);
      const w = resolveChannelWeexTrade(cid, wcfg, undefined, PROFILES);
      const exchanges = w
        ? [
            ["bitget", b, executeStagedMarketOpen],
            ["weex", w, executeWeexStagedMarketOpen],
          ]
        : [["bitget", b, executeStagedMarketOpen]];
      if (!w && config.weexApiKey) assert.fail(`weex ${cid}`);
      const kolvip =
        cid.startsWith("kolvip-scan-") ? resolveKolvipBitgetPolicy(cid, undefined, KOLVIP_FIXTURE) : null;
      for (const [sym, lev] of Object.entries(EXPECT)) {
        for (const [ex, resolved, open] of exchanges) {
          const channelTrade = { ...resolved.channel };
          if (kolvip) {
            channelTrade.leverage = leverageForKolvipSymbol(sym, kolvip);
            channelTrade.orderSizeUsdt = kolvip.orderSizeUsdt;
          }
          const r = await open(null, {
            parsed: { symbol: `${sym}USDT`, direction: "多", entry: "100" },
            channelTrade,
            cardId: 1,
            dryRun: true,
          });
          assert.equal(r.ok, true, `${ex} ${name} ${sym}: ${JSON.stringify(r)}`);
          assert.equal(r.record.leverage, lev, `${ex} ${name} ${sym} leverage`);
          const margin = Number(r.record.orderSizeUsdt ?? resolveKolvipMarginUsdt({}, channelTrade));
          assert.equal(margin, 2, `${ex} ${name} ${sym} margin`);
          assert.equal(Number(r.record.size) * 100, 2 * lev * 1.0000001 > 0 ? Number(r.record.size) * 100 : 0);
          assert.ok(Math.abs(Number(r.record.size) * 100 - 2 * lev) < 1e-6, `${ex} ${name} ${sym} notional ${Number(r.record.size) * 100}`);
        }
      }
    });
  }

  it("Bitget 非分阶段计划也按币种杠杆、2u", () => {
    for (const [sym, lev] of Object.entries(EXPECT)) {
      const p = buildBitgetOrderPlan({
        cardId: 1,
        parsed: { symbol: sym, direction: "long", entry: "100" },
        channelTrade: { leverage: 20, orderSizeUsdt: 2, orderType: "market", marginMode: "isolated", productType: "USDT-FUTURES" },
      });
      assert.equal(p.ok, true, JSON.stringify(p));
      assert.equal(p.plan.leverage, lev, sym);
      assert.equal(p.plan.orderSizeUsdt, 2, sym);
      assert.equal(p.plan.stopLossPrice, "90");
    }
  });

  it("kolvip 策略（fixture enabled）杠杆与 2u 保证金", async () => {
    const cid = "kolvip-scan-39";
    const kolvip = resolveKolvipBitgetPolicy(cid, "华尔街女王", KOLVIP_FIXTURE);
    assert.ok(kolvip);
    for (const [sym, lev] of Object.entries(EXPECT)) {
      assert.equal(leverageForKolvipSymbol(`${sym}USDT`, kolvip), lev, sym);
    }
    assert.equal(resolveKolvipMarginUsdt({}, { orderSizeUsdt: kolvip.orderSizeUsdt }), 2);
  });

  it("BTC/ETH 已放开自动下单", () => {
    assert.equal(isAutoTradeExcludedMajorSymbol("BTC"), false);
    assert.equal(isAutoTradeExcludedMajorSymbol("ETHUSDT"), false);
    assert.equal(isAutoTradeExcludedMajorSymbol("SOL"), false);
  });
});
