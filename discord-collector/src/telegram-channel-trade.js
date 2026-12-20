/**
 * Telegram 频道级自动下单：保证金 tradeValue、平台开关（Bitget / WEEX）。
 */
import fs from "node:fs";

import {
  CHANNEL_PROFILES_FILE,
  normalizeTelegramChatIdKey,
  telegramChatIdsMatch,
} from "./telegram-channel-profiles.js";
import { readAutoTradeDefaultMarginUsdt } from "./weex-accounts.js";

/** @param {string} file @param {string} chatId */
function readChannelEntry(file, chatId) {
  const id = normalizeTelegramChatIdKey(chatId);
  if (!id || !fs.existsSync(file)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const [key, ent] of Object.entries(raw)) {
      if (ent && typeof ent === "object" && telegramChatIdsMatch(key, id)) {
        return /** @type {Record<string, unknown>} */ (ent);
      }
    }
    const direct = raw[id];
    return direct && typeof direct === "object" ? /** @type {Record<string, unknown>} */ (direct) : null;
  } catch {
    return null;
  }
}

/**
 * channel_profiles：`tradeValue` 或 `orderSizeUsdt`；否则 .env `AUTO_TREADE_DEFAULT_VALUE`（默认 2）。
 * @param {unknown} chatId
 * @param {string} [profilesFile]
 */
export function resolveTelegramChannelOrderSizeUsdt(chatId, profilesFile = CHANNEL_PROFILES_FILE) {
  const ent = readChannelEntry(String(profilesFile || CHANNEL_PROFILES_FILE), chatId);
  if (ent) {
    for (const k of ["tradeValue", "orderSizeUsdt"]) {
      const n = Number(ent[k]);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return readAutoTradeDefaultMarginUsdt();
}

/**
 * @param {unknown} chatId
 * @param {string} [profilesFile]
 * @returns {{ bitget: boolean; weex: boolean }}
 */
export function resolveTelegramChannelTradePlatforms(chatId, profilesFile = CHANNEL_PROFILES_FILE) {
  const ent = readChannelEntry(String(profilesFile || CHANNEL_PROFILES_FILE), chatId);
  /** @type {{ bitget?: boolean; weex?: boolean }} */
  let from = {};
  if (ent?.autoTradePlatforms && typeof ent.autoTradePlatforms === "object") {
    from = /** @type {Record<string, unknown>} */ (ent.autoTradePlatforms);
  }
  if (typeof ent?.tradeBitget === "boolean") from.bitget = ent.tradeBitget;
  if (typeof ent?.tradeWeex === "boolean") from.weex = ent.tradeWeex;
  if (ent?.weexOnly === true) {
    from.weex = true;
    from.bitget = false;
  }
  return {
    bitget: from.bitget !== false,
    weex: from.weex !== false,
  };
}