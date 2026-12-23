/**
 * 核动力等频道：同一张开单信号在 WEEX 专户与 Bitget 各下一笔（互不影响，各所自行防重复）。
 * 仅由 `shouldPushToTradePlatform` 等门控读取；不改动 channel_profiles 里 tradeBitget/tradeWeex 的读写语义。
 */
import { normalizeTelegramChatIdKey, telegramChatIdsMatch } from "./telegram-channel-profiles.js";

/** 核動力鈔級玩家（与 telegram-channel-tpsl-page CHANNEL_TPSL_PAGE_CHAT_ID 一致） */
export const TELEGRAM_WEEX_BITGET_DUAL_PLACE_CHAT_ID = "-1006046756625";

const DUAL_PLACE_CHAT_IDS = [TELEGRAM_WEEX_BITGET_DUAL_PLACE_CHAT_ID];

/**
 * @param {unknown} chatId
 * @returns {boolean}
 */
export function isTelegramWeexBitgetDualPlaceChannel(chatId) {
  const id = normalizeTelegramChatIdKey(chatId);
  if (!id) return false;
  return DUAL_PLACE_CHAT_IDS.some((want) => telegramChatIdsMatch(want, id));
}