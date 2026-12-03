import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { config } from "./config.js";
import {
  isOperateCopyOpenAutotradeCard,
  operateCopyCardToAutotradeParsed,
} from "./binance-copy-autotrade.js";
import { loadCopyLeadFlagMap } from "./binance-copy-lead-flags.js";
import {
  isAutoTradeChannel,
  shouldPushToTradePlatform,
} from "./trade-platform-toggles.js";
import { resolveChannelBitgetTrade, loadBitgetTradeConfig } from "./bitget-trade-config.js";

const LEAD_AUTOTRADE = "5221328836951983617";
const LEAD_FAV_ONLY = "5256864043517141504";

const YAML = `
leads:
  - id: "${LEAD_AUTOTRADE}"
    favorite: true
    autotrade: true
  - id: "${LEAD_FAV_ONLY}"
    favorite: true
    autotrade: false
`;

function openCard(leadId, extra = {}) {
  return {
    source_mode: "binance_copy_trading",
    list_id: `binance:copy:${leadId}`,
    author: "测试带单",
    signal: {
      raw_action: "开仓",
      direction: "long",
      copy_settlement: { status: "open", role: "open", side: "long", symbol: "WLDUSDT" },
    },
    ...extra,
  };
}

describe("binance-copy-autotrade gate", () => {
  it("autotrade card detection respects yaml autotrade flag", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copy-at-"));
    const yamlPath = path.join(dir, "signals.yaml");
    fs.writeFileSync(yamlPath, YAML, "utf8");
    const prevY = config.binanceCopyTradingSignalsYaml;
    const prevB = config.bitgetEnabled;
    const prevW = config.weexEnabled;
    config.binanceCopyTradingSignalsYaml = yamlPath;
    config.bitgetEnabled = true;
    config.weexEnabled = true;
    try {
      loadCopyLeadFlagMap({ force: true });
      assert.equal(isOperateCopyOpenAutotradeCard(openCard(LEAD_AUTOTRADE)), true);
      assert.equal(isOperateCopyOpenAutotradeCard(openCard(LEAD_FAV_ONLY)), false);
      assert.equal(
        isOperateCopyOpenAutotradeCard(openCard(LEAD_FAV_ONLY, { autotrade: true })),
        true,
      );
      const ch = `copy_lead_${LEAD_AUTOTRADE}`;
      assert.equal(isAutoTradeChannel(ch), true);
      assert.equal(isAutoTradeChannel(`copy_lead_${LEAD_FAV_ONLY}`), false);
      const opts = { tradePlatforms: { bitget: true, weex: true } };
      assert.equal(shouldPushToTradePlatform("bitget", ch, opts), true);
      assert.equal(shouldPushToTradePlatform("weex", ch, opts), true);
      assert.equal(shouldPushToTradePlatform("bitget", `copy_lead_${LEAD_FAV_ONLY}`, opts), false);
      const tradeCfg = { ...loadBitgetTradeConfig(), enabled: true };
      const resolved = resolveChannelBitgetTrade(ch, tradeCfg, undefined, "Eth孙满仓");
      assert.ok(resolved);
      assert.equal(resolved.channel.orderSizeUsdt, 2);
    } finally {
      config.binanceCopyTradingSignalsYaml = prevY;
      config.bitgetEnabled = prevB;
      config.weexEnabled = prevW;
    }
  });

  it("operateCopyCardToAutotradeParsed builds direction and symbol", () => {
    const parsed = operateCopyCardToAutotradeParsed(openCard(LEAD_AUTOTRADE));
    assert.equal(parsed.direction, "做多");
    assert.ok(String(parsed.symbol).includes("WLD"));
    assert.equal(parsed.via, "copy_trading");
  });
});