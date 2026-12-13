/**
 * Seven VIP 漏单：信号价门控与 72h 过期。
 */
import { isLongDirection, isShortDirection } from "./card-direction.js";
import { SEVEN_VIP_MAX_HOLD_MS } from "./seven-vip-constants.js";

/** @typedef {{
 *   id: string,
 *   channelId: string,
 *   symbol: string,
 *   direction: string,
 *   cardId: number,
 *   signalMs: number,
 *   entryTimingPrice: number,
 *   deadlineMs: number,
 *   reason: string,
 *   pendingPlanText?: string|null,
 *   pendingPlanCardId?: number|null,
 *   pendingStopPrice?: number|null,
 * }} SevenVipMissedOpen */

/**
 * 延迟重试：多单在信号价下方禁止；空单在信号价上方禁止。未回踩不利侧时可进场。
 * @param {string} direction
 * @param {number} entryTimingPrice
 * @param {number} markPrice
 */
export function canRetryMissedOpen(direction, entryTimingPrice, markPrice) {
  if (!(entryTimingPrice > 0) || !(markPrice > 0)) return false;
  if (isLongDirection(direction)) return markPrice >= entryTimingPrice;
  if (isShortDirection(direction)) return markPrice <= entryTimingPrice;
  return false;
}

/**
 * @param {{
 *   channelId: string,
 *   symbol: string,
 *   direction: string,
 *   cardId: number,
 *   entryTimingPrice: number,
 *   signalMs?: number,
 *   reason: string,
 * }} row
 */
export function createMissedOpenRecord(row) {
  const signalMs = row.signalMs ?? Date.now();
  return /** @type {SevenVipMissedOpen} */ ({
    id: `mo-${row.cardId}-${signalMs}`,
    channelId: String(row.channelId),
    symbol: String(row.symbol).toUpperCase(),
    direction: row.direction,
    cardId: row.cardId,
    signalMs,
    entryTimingPrice: Number(row.entryTimingPrice),
    deadlineMs: signalMs + SEVEN_VIP_MAX_HOLD_MS,
    reason: row.reason,
  });
}

/** @param {SevenVipMissedOpen} row @param {number} nowMs */
export function missedOpenExpired(row, nowMs) {
  return nowMs >= row.deadlineMs;
}