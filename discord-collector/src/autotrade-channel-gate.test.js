import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "./config.js";
import {
  getAutoTradeChannelIds,
  getTradeOrderSizeUsdt,
  isAutoTradeChannel,
  shouldPushToTradePlatform,
} from "./trade-platform-toggles.js";
import { resolveChannelBitgetTrade, loadBitgetTradeConfig } from "./bitget-trade-config.js";
import {
  defaultKolvipBitgetAutotradePath,
  isKolvipAutotradeChannelBlocked,
  listKolvipAutotradeChannelIds,
  listKolvipAutotradeDenyChannelIds,
  loadKolvipBitgetAutotrade,
  resolveKolvipBitgetPolicy,
} from "./kolvip-bitget-autotrade.js";
import { classifyWeexAutoTradeChannel } from "./weex-trade-config.js";

const EXAMPLE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "telegram",
  "channel_profiles.example.json"
);
const KOLVIP_FIXTURE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "config",
  "kolvip-autotrade.fixture-enabled.json"
);

/** seven / 山寨之王：保留在 BITGET_AUTO_TRADE_CHANNEL_IDS 的常见 Discord 白名单 */
const DISCORD_ENV = ["1444963372134301827", "1444963506431463474"];

const KOLVIP_CHANNELS = [
  { id: "kolvip-scan-39", name: "华尔街女王" },
  { id: "kolvip-scan-13", name: "零下二度VIP禁言群" },
  { id: "kolvip-scan-33", name: "kacang-团队" },
  { id: "kolvip-scan-31", name: "FX-黄金信号" },
  { id: "kolvip-scan-37", name: "币安杀手" },
  { id: "kolvip-scan-27", name: "熬鹰" },
];

const KOLVIP_DISCORD_SNOWFLAKES = ["1444967575858581545", "1559133861617602630", "1444967547169669160"];

const TELEGRAM_AUTO_TRADE = [
  { id: "-1001720924085", name: "Leo-加密貨幣頻道" },
  { id: "-1003962150986", name: "熊貓說交易" },
  { id: "-1001766481463", name: "砸锅卖铁去炒币" },
  { id: "-1002355647897", name: "[KAI]的幣圈策略分享" },
  { id: "-1003938902957", name: "Nine Call" },
];

describe("autotrade channel gate", { concurrency: 1 }, () => {
  it("kolvip-autotrade.json 已关闭自动下单，拒单列表覆盖配置的巨鲸频道", () => {
    const cfg = loadKolvipBitgetAutotrade();
    assert.equal(cfg.enabled, false);
    assert.deepEqual(listKolvipAutotradeChannelIds(), []);
    const deny = listKolvipAutotradeDenyChannelIds();
    for (const ch of KOLVIP_CHANNELS) {
      assert.equal(deny.includes(ch.id), true, `deny 缺少 ${ch.name}`);
    }
    for (const id of KOLVIP_DISCORD_SNOWFLAKES) {
      assert.equal(deny.includes(id), true, `deny 缺少雪花 ${id}`);
    }
  });

  it("isAutoTradeChannel：kolvip 频道不放行（即使出现在 env 白名单）", () => {
    const prev = config.bitgetAutoTradeChannelIds;
    const envWithKolvip = [...DISCORD_ENV, ...KOLVIP_CHANNELS.map((c) => c.id), ...KOLVIP_DISCORD_SNOWFLAKES];
    config.bitgetAutoTradeChannelIds = envWithKolvip;
    try {
      for (const ch of DISCORD_ENV) {
        assert.equal(isAutoTradeChannel(ch, { discordChannelIds: envWithKolvip }), true);
      }
      for (const ch of KOLVIP_CHANNELS) {
        assert.equal(
          isAutoTradeChannel(ch.id, { discordChannelIds: envWithKolvip, profilesFile: EXAMPLE }),
          false,
          `${ch.name} 不得下单`
        );
      }
      for (const id of KOLVIP_DISCORD_SNOWFLAKES) {
        assert.equal(isAutoTradeChannel(id, { discordChannelIds: envWithKolvip }), false, id);
      }
      for (const ch of TELEGRAM_AUTO_TRADE) {
        assert.equal(
          isAutoTradeChannel(ch.id, { discordChannelIds: envWithKolvip, profilesFile: EXAMPLE }),
          true,
          `${ch.name} Telegram 仍应下单`
        );
      }
    } finally {
      config.bitgetAutoTradeChannelIds = prev;
    }
  });

  it("getAutoTradeChannelIds 不含 kolvip，仍含 Telegram placeAnOrder", () => {
    const ids = getAutoTradeChannelIds({ profilesFile: EXAMPLE, discordChannelIds: DISCORD_ENV });
    for (const ch of KOLVIP_CHANNELS) assert.equal(ids.includes(ch.id), false, ch.name);
    for (const ch of TELEGRAM_AUTO_TRADE) assert.equal(ids.includes(ch.id), true, ch.name);
    for (const ch of DISCORD_ENV) assert.equal(ids.includes(ch), true);
  });

  it("shouldPushToTradePlatform 不放行 kolvip，仍放行 Telegram", () => {
    const prevB = config.bitgetEnabled;
    const prevW = config.weexEnabled;
    const prevIds = config.bitgetAutoTradeChannelIds;
    config.bitgetEnabled = true;
    config.weexEnabled = true;
    config.bitgetAutoTradeChannelIds = [...DISCORD_ENV, "kolvip-scan-39"];
    try {
      const baseOpts = {
        tradePlatforms: { bitget: true, weex: true },
        profilesFile: EXAMPLE,
        discordChannelIds: config.bitgetAutoTradeChannelIds,
      };
      for (const ch of KOLVIP_CHANNELS) {
        assert.equal(shouldPushToTradePlatform("bitget", ch.id, baseOpts), false, ch.name);
        assert.equal(shouldPushToTradePlatform("weex", ch.id, baseOpts), false, ch.name);
      }
      for (const ch of TELEGRAM_AUTO_TRADE) {
        assert.equal(shouldPushToTradePlatform("bitget", ch.id, baseOpts), true, `${ch.name} bitget`);
      }
    } finally {
      config.bitgetEnabled = prevB;
      config.weexEnabled = prevW;
      config.bitgetAutoTradeChannelIds = prevIds;
    }
  });

  it("KOLVIP 策略保证金（fixture enabled）仍为 2 USDT", () => {
    for (const ch of KOLVIP_CHANNELS) {
      const pol = resolveKolvipBitgetPolicy(ch.id, ch.name, KOLVIP_FIXTURE);
      assert.ok(pol, ch.name);
      assert.equal(pol.orderSizeUsdt, 2, `${ch.name} orderSizeUsdt`);
    }
    const cfg = loadBitgetTradeConfig();
    assert.equal(cfg.default.orderSizeUsdt, 2);
    assert.equal(cfg.default.marginMode, "crossed");
    assert.equal(getTradeOrderSizeUsdt(), 2);
  });

  it("resolveChannelBitgetTrade 不对 kolvip 频道返回配置", () => {
    const tradeCfg = loadBitgetTradeConfig();
    tradeCfg.enabled = true;
    const prev = config.bitgetAutoTradeChannelIds;
    config.bitgetAutoTradeChannelIds = [...DISCORD_ENV, "kolvip-scan-39", "1444967575858581545"];
    try {
      assert.equal(resolveChannelBitgetTrade("kolvip-scan-39", tradeCfg, EXAMPLE, "华尔街女王"), null);
      assert.equal(resolveChannelBitgetTrade("1444967575858581545", tradeCfg, EXAMPLE, "华尔街女王"), null);
      assert.ok(resolveChannelBitgetTrade(DISCORD_ENV[0], tradeCfg, EXAMPLE));
    } finally {
      config.bitgetAutoTradeChannelIds = prev;
    }
  });

  it("classifyWeexAutoTradeChannel 拒绝 kolvip Discord 频道", () => {
    const env = [...DISCORD_ENV, "kolvip-scan-27", "1444967575858581545"];
    assert.equal(classifyWeexAutoTradeChannel("kolvip-scan-27", env, EXAMPLE), "reject");
    assert.equal(classifyWeexAutoTradeChannel("1444967575858581545", env, EXAMPLE), "reject");
    assert.equal(classifyWeexAutoTradeChannel(DISCORD_ENV[0], env, EXAMPLE), "discord");
    assert.equal(classifyWeexAutoTradeChannel("1444963405185159238", DISCORD_ENV, EXAMPLE), "reject");
  });

  it("JSON dryRun=true 覆盖 env BITGET_DRY_RUN=0，Bitget 保持演练", () => {
    const prev = process.env.BITGET_DRY_RUN;
    process.env.BITGET_DRY_RUN = "0";
    try {
      const cfg = loadBitgetTradeConfig();
      if (!cfg.enabled) return;
      assert.equal(cfg.dryRun, true);
    } finally {
      if (prev === undefined) delete process.env.BITGET_DRY_RUN;
      else process.env.BITGET_DRY_RUN = prev;
    }
  });

  it("非白名单频道（三马哥/所长/胖猫/大镖客）不进入下单路径", () => {
    const prev = config.bitgetAutoTradeChannelIds;
    config.bitgetAutoTradeChannelIds = [...DISCORD_ENV];
    try {
      const names = ["三马哥合约", "币圈所长", "胖猫社区", "大镖客vip策略"];
      for (const name of names) {
        assert.equal(resolveKolvipBitgetPolicy("", name), null, name);
      }
      assert.equal(isAutoTradeChannel("kolvip-scan-999", { discordChannelIds: DISCORD_ENV }), false);
    } finally {
      config.bitgetAutoTradeChannelIds = prev;
    }
  });

  it("backfill/scan 不当作 live 重推下单；live kolvip 在关闭时也不下单", () => {
    const prevB = config.bitgetEnabled;
    const prevW = config.weexEnabled;
    config.bitgetEnabled = true;
    config.weexEnabled = true;
    const liveCh = KOLVIP_CHANNELS[0].id;
    const baseOpts = {
      tradePlatforms: { bitget: true, weex: true },
      profilesFile: EXAMPLE,
      discordChannelIds: DISCORD_ENV,
    };
    try {
      assert.equal(shouldPushToTradePlatform("bitget", liveCh, { ...baseOpts, source: "kolvip_api" }), false);
      assert.equal(shouldPushToTradePlatform("weex", liveCh, { ...baseOpts, source: "kolvip_api" }), false);
      assert.equal(
        shouldPushToTradePlatform("bitget", liveCh, { ...baseOpts, source: "kolvip_api_scan" }),
        false
      );
      assert.equal(
        shouldPushToTradePlatform("weex", liveCh, { ...baseOpts, source: "kolvip_api_backfill" }),
        false
      );
      assert.equal(isKolvipAutotradeChannelBlocked(liveCh), true);
    } finally {
      config.bitgetEnabled = prevB;
      config.weexEnabled = prevW;
    }
  });

  it("defaultKolvipBitgetAutotradePath 指向 kolvip-autotrade.json", () => {
    assert.ok(defaultKolvipBitgetAutotradePath().endsWith("kolvip-autotrade.json"));
  });
});