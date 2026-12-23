import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  TELEGRAM_WEEX_BITGET_DUAL_PLACE_CHAT_ID,
  isTelegramWeexBitgetDualPlaceChannel,
} from "./telegram-dual-exchange-autotrade.js";
import {
  shouldPushToTradePlatform,
  setTradePlatformToggles,
} from "./trade-platform-toggles.js";
import { resolveChannelBitgetTrade, loadBitgetTradeConfig } from "./bitget-trade-config.js";
import { resolveWeexAccountKeyForChannel, isWeexEnabledForChannel } from "./weex-accounts.js";
import { resolveTelegramChannelOrderSizeUsdt } from "./telegram-channel-trade.js";
import { config } from "./config.js";

const NUCLEAR = TELEGRAM_WEEX_BITGET_DUAL_PLACE_CHAT_ID;
const OTHER_TG = "-1001720924085";

function writeNuclearProfiles(dir, overrides = {}) {
  const file = path.join(dir, "channel_profiles.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      placeAnOrder: [NUCLEAR, OTHER_TG],
      [NUCLEAR]: {
        name: "核動力鈔級玩家",
        tradeValue: 5,
        weexAccount: "hexin",
        tradeBitget: false,
        tradeWeex: true,
        ...overrides.nuclear,
      },
      [OTHER_TG]: {
        name: "其它群",
        tradeBitget: false,
        tradeWeex: true,
        ...overrides.other,
      },
    })
  );
  return file;
}

/**
 * 与 card-archive `maybeAutoTradeTelegramCard` 相同：两所独立 await，一侧失败不 return。
 * @param {string} channelId
 * @param {{ profilesFile: string }} opts
 * @param {{ bitget?: () => Promise<unknown>; weex?: () => Promise<unknown> }} fns
 */
async function runDualPlatformAutotrade(channelId, opts, fns) {
  const tradeOpts = { profilesFile: opts.profilesFile };
  /** @type {Record<string, unknown>} */
  const results = {};
  if (shouldPushToTradePlatform("bitget", channelId, tradeOpts)) {
    try {
      results.bitget = await fns.bitget?.();
    } catch (e) {
      results.bitget = { failed: true, reason: "exception", error: String(/** @type {Error} */ (e).message) };
    }
  } else {
    results.bitget = { skipped: "platform_toggle_off", platform: "bitget" };
  }
  if (shouldPushToTradePlatform("weex", channelId, tradeOpts)) {
    try {
      results.weex = await fns.weex?.();
    } catch (e) {
      results.weex = { failed: true, reason: "exception", error: String(/** @type {Error} */ (e).message) };
    }
  } else {
    results.weex = { skipped: "platform_toggle_off", platform: "weex" };
  }
  return results;
}

describe("核动力 WEEX+Bitget 双所下单", () => {
  it("仅核动力频道启用双所门控", () => {
    assert.equal(isTelegramWeexBitgetDualPlaceChannel(NUCLEAR), true);
    assert.equal(isTelegramWeexBitgetDualPlaceChannel(OTHER_TG), false);
  });

  it("profile tradeBitget=false 时仍向 Bitget 与 WEEX 放行（需 env 与 Debug 开关）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dual-tg-"));
    const file = writeNuclearProfiles(dir);
    setTradePlatformToggles({ bitget: true, weex: true });
    const prevBitget = config.bitgetEnabled;
    const prevEnv = { ...process.env };
    config.bitgetEnabled = true;
    process.env.WEEX_HEXIN_ENABLED = "1";
    process.env.WEEX_HEXIN_API_KEY = "k";
    process.env.WEEX_HEXIN_API_SECRET = "s";
    process.env.WEEX_HEXIN_PASSPHRASE = "p";
    try {
      assert.equal(shouldPushToTradePlatform("bitget", NUCLEAR, { profilesFile: file }), true);
      assert.equal(shouldPushToTradePlatform("weex", NUCLEAR, { profilesFile: file }), true);
      assert.equal(shouldPushToTradePlatform("bitget", OTHER_TG, { profilesFile: file }), false);
    } finally {
      config.bitgetEnabled = prevBitget;
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
    }
  });

  it("Bitget 解析仍用 channel tradeValue=5；WEEX 走 hexin", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dual-margin-"));
    const file = writeNuclearProfiles(dir);
    assert.equal(resolveTelegramChannelOrderSizeUsdt(NUCLEAR, file), 5);
    assert.equal(resolveWeexAccountKeyForChannel(NUCLEAR, file), "hexin");
    const bitget = resolveChannelBitgetTrade(NUCLEAR, { ...loadBitgetTradeConfig(), enabled: true }, file);
    assert.ok(bitget);
    assert.equal(bitget.channel.orderSizeUsdt, 5);
  });

  it("WEEX 不支持品种时 Bitget 仍会尝试；WEEX 失败不阻断 Bitget", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dual-fail-"));
    const file = writeNuclearProfiles(dir);
    setTradePlatformToggles({ bitget: true, weex: true });
    const prevBitget = config.bitgetEnabled;
    const prevEnv = { ...process.env };
    config.bitgetEnabled = true;
    process.env.WEEX_HEXIN_ENABLED = "1";
    process.env.WEEX_HEXIN_API_KEY = "k";
    process.env.WEEX_HEXIN_API_SECRET = "s";
    process.env.WEEX_HEXIN_PASSPHRASE = "p";
    let bitgetCalls = 0;
    let weexCalls = 0;
    try {
      const results = await runDualPlatformAutotrade(
        NUCLEAR,
        { profilesFile: file },
        {
          bitget: async () => {
            bitgetCalls += 1;
            return { status: "tpsl_partial", exchange: "bitget", orderId: "bg-dia" };
          },
          weex: async () => {
            weexCalls += 1;
            return {
              failed: true,
              reason: "set_leverage_failed",
              error: "WEEX HTTP 403: The trading pair is not supported via the API",
            };
          },
        }
      );
      assert.equal(bitgetCalls, 1);
      assert.equal(weexCalls, 1);
      assert.equal(/** @type {Record<string, unknown>} */ (results.bitget).orderId, "bg-dia");
      assert.equal(/** @type {Record<string, unknown>} */ (results.weex).reason, "set_leverage_failed");
    } finally {
      config.bitgetEnabled = prevBitget;
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
    }
  });

  it("supported 品种两所各下一笔；同所不重复调用", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dual-skh-"));
    const file = writeNuclearProfiles(dir);
    setTradePlatformToggles({ bitget: true, weex: true });
    const prevBitget = config.bitgetEnabled;
    const prevEnv = { ...process.env };
    config.bitgetEnabled = true;
    process.env.WEEX_HEXIN_ENABLED = "1";
    process.env.WEEX_HEXIN_API_KEY = "k";
    process.env.WEEX_HEXIN_API_SECRET = "s";
    process.env.WEEX_HEXIN_PASSPHRASE = "p";
    try {
      const results = await runDualPlatformAutotrade(
        NUCLEAR,
        { profilesFile: file },
        {
          bitget: async () => ({ status: "tpsl_partial", exchange: "bitget" }),
          weex: async () => ({ status: "tpsl_partial", exchange: "weex", weexAccount: "hexin" }),
        }
      );
      assert.equal(/** @type {Record<string, unknown>} */ (results.bitget).exchange, "bitget");
      assert.equal(/** @type {Record<string, unknown>} */ (results.weex).exchange, "weex");
      assert.equal(isWeexEnabledForChannel(NUCLEAR, file), true);
    } finally {
      config.bitgetEnabled = prevBitget;
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
    }
  });

  it("Bitget 抛错时 WEEX 仍会尝试", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dual-bg-fail-"));
    const file = writeNuclearProfiles(dir);
    setTradePlatformToggles({ bitget: true, weex: true });
    const prevBitget = config.bitgetEnabled;
    const prevEnv = { ...process.env };
    config.bitgetEnabled = true;
    process.env.WEEX_HEXIN_ENABLED = "1";
    process.env.WEEX_HEXIN_API_KEY = "k";
    process.env.WEEX_HEXIN_API_SECRET = "s";
    process.env.WEEX_HEXIN_PASSPHRASE = "p";
    try {
      const results = await runDualPlatformAutotrade(
        NUCLEAR,
        { profilesFile: file },
        {
          bitget: async () => {
            throw new Error("bitget timeout");
          },
          weex: async () => ({ status: "tpsl_partial", exchange: "weex" }),
        }
      );
      assert.equal(/** @type {Record<string, unknown>} */ (results.bitget).failed, true);
      assert.equal(/** @type {Record<string, unknown>} */ (results.weex).status, "tpsl_partial");
    } finally {
      config.bitgetEnabled = prevBitget;
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
    }
  });
});