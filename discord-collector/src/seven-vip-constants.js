/** Seven-加密貨幣社區-VIP（非 -1001503727738 公开频道） */
export const SEVEN_VIP_CHAT_ID = "-1004431244373";

export const SEVEN_VIP_PLAN_LINK_MS = 15 * 60 * 1000;
export const SEVEN_VIP_MAX_HOLD_MS = 72 * 3_600_000;
export const SEVEN_VIP_REENTRY_STOP_CAP_PCT = 10;
export const SEVEN_VIP_PARSER = "seven_vip_tg";

/** @param {unknown} chatId */
export function isSevenVipTelegramChannel(chatId) {
  return String(chatId ?? "").trim() === SEVEN_VIP_CHAT_ID;
}

/** @param {unknown} symbol */
export function isSevenVipMajorSymbol(symbol) {
  const s = String(symbol ?? "")
    .trim()
    .toUpperCase()
    .replace(/USDT$/i, "");
  return s === "BTC" || s === "ETH";
}