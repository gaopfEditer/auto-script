/**
 * /show/rank · Telegram 频道：未触达 TP/SL 的单子最多跟踪 48h（与卡片 eval 待结算同理，按窗口末 1m 价强制结案）。
 */
import { config } from "./config.js";

/** @returns {number} */
export function telegramShowRankMaxHoldMs() {
  const h = Number(config.telegramShowRankMaxHoldHours);
  return (Number.isFinite(h) && h > 0 ? h : 48) * 3_600_000;
}

/**
 * @param {number} entryMs
 * @param {number} windowEndMs
 * @param {number} [nowMs]
 */
export function telegramShowRankPathEndMs(entryMs, windowEndMs, nowMs = Date.now()) {
  const anchor = Number(entryMs);
  const win = Number(windowEndMs);
  if (!Number.isFinite(anchor) || anchor <= 0) return win;
  const holdEnd = anchor + telegramShowRankMaxHoldMs();
  return Math.min(Number.isFinite(win) ? win : nowMs, nowMs, holdEnd);
}

/**
 * @param {number} entryMs
 * @param {number} [nowMs]
 */
export function isTelegramShowRankHoldExpired(entryMs, nowMs = Date.now()) {
  const anchor = Number(entryMs);
  if (!Number.isFinite(anchor) || anchor <= 0) return false;
  return nowMs >= anchor + telegramShowRankMaxHoldMs();
}