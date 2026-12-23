import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  loadWeexAccount,
  resolveWeexAccountKeyForChannel,
  isWeexEnabledForChannel,
} from "./weex-accounts.js";
import {
  resolveTelegramChannelOrderSizeUsdt,
  resolveTelegramChannelTradePlatforms,
} from "./telegram-channel-trade.js";
import { resolveChannelBitgetTrade, loadBitgetTradeConfig } from "./bitget-trade-config.js";
import { shouldPushToTradePlatform, setTradePlatformToggles } from "./trade-platform-toggles.js";
import { config } from "./config.js";

describe("WEEX 专户与 Telegram 保证金", () => {
  it("核动力 → hexin 专户、5U；profile 仅 WEEX 时门控仍双所（Bitget 由 dual-place 覆盖）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-prof-"));
    const file = path.join(dir, "channel_profiles.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        placeAnOrder: ["-1006046756625"],
        "-1006046756625": {
          name: "核動力鈔級玩家",
          tradeValue: 5,
          weexAccount: "hexin",
          tradeBitget: false,
          tradeWeex: true,
        },
      })
    );

    assert.equal(resolveWeexAccountKeyForChannel("-1006046756625", file), "hexin");
    assert.equal(resolveTelegramChannelOrderSizeUsdt("-1006046756625", file), 5);
    assert.deepEqual(resolveTelegramChannelTradePlatforms("-1006046756625", file), {
      bitget: false,
      weex: true,
    });

    const cfg = loadBitgetTradeConfig();
    const bitget = resolveChannelBitgetTrade("-1006046756625", { ...cfg, enabled: true }, file);
    assert.ok(bitget);
    assert.equal(bitget.channel.orderSizeUsdt, 5);

    const prev = { ...process.env };
    process.env.WEEX_HEXIN_ENABLED = "1";
    process.env.WEEX_HEXIN_API_KEY = "k";
    process.env.WEEX_HEXIN_API_SECRET = "s";
    process.env.WEEX_HEXIN_PASSPHRASE = "p";
    process.env.WEEX_HEXIN_DRY_RUN = "0";
    process.env.WEEX_HEXIN_LIVE_SUBMIT = "1";
    try {
      const acc = loadWeexAccount("hexin");
      assert.equal(acc.enabled, true);
      assert.equal(acc.configured, true);
      assert.equal(acc.dryRun, false);
      assert.equal(isWeexEnabledForChannel("-1006046756625", file), true);
      setTradePlatformToggles({ bitget: true, weex: true });
      const prevBitget = config.bitgetEnabled;
      config.bitgetEnabled = true;
      assert.equal(
        shouldPushToTradePlatform("weex", "-1006046756625", { profilesFile: file }),
        true
      );
      assert.equal(
        shouldPushToTradePlatform("bitget", "-1006046756625", { profilesFile: file }),
        true
      );
      config.bitgetEnabled = prevBitget;
    } finally {
      for (const k of Object.keys(process.env)) {
        if (!(k in prev)) delete process.env[k];
      }
      Object.assign(process.env, prev);
    }
  });
});