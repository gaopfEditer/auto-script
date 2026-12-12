import { parseKolvipSigTimeMs } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";

export const MS_HOUR = 3_600_000;
const MS_8H = 8 * MS_HOUR;

/**
 * 回测 entryHitAt/settlementAt 相对 Telegram signalAt 常见固定 +8h 偏差。
 * @param {unknown} signalAt
 * @param {unknown} entryHitAt
 */
export function computeSignalBacktestOffsetMs(signalAt, entryHitAt) {
  const sigMs = parseKolvipSigTimeMs(signalAt);
  const entMs = parseKolvipSigTimeMs(entryHitAt);
  if (!Number.isFinite(sigMs) || !Number.isFinite(entMs)) return 0;
  const delta = sigMs - entMs;
  if (delta >= 7 * MS_HOUR && delta <= 9 * MS_HOUR) return delta;
  return 0;
}

/**
 * 将回测时间戳平移到与 signalAt 同一展示时间轴（不加在 open 上，只用于 settlement/tp/sl 时刻）。
 * @param {unknown} backtestIso
 * @param {number} offsetMs
 */
export function shiftBacktestInstantToSignalTimeline(backtestIso, offsetMs) {
  const raw = String(backtestIso ?? "").trim();
  if (!raw || !(offsetMs > 0)) return raw;
  const btMs = parseKolvipSigTimeMs(raw);
  if (!Number.isFinite(btMs)) return raw;
  return new Date(btMs + offsetMs).toISOString();
}

/** @param {unknown} text */
export function isTelegramCloseNoticeText(text) {
  const t = String(text ?? "");
  if (!t.trim()) return false;
  const hasOpen = /市[价價]进|市[价價]進|开仓|開倉|進多|进多|進空|进空/i.test(t);
  const hasClose =
    /TP\s*\d*\s*觸[发發].*止盈|TP\s*\d*\s*触[发發].*止盈|止盈平仓|止盈平倉|觸[发發]止盈平仓|觸[发發]止盈平倉/i.test(
      t,
    ) || /止损平仓|止損平倉|SL\s*觸[发發]|平仓通知/i.test(t);
  if (hasClose && hasOpen) return false;
  return hasClose;
}

/** @param {unknown} text */
export function isTelegramOpenNoticeText(text) {
  const t = String(text ?? "");
  return /市[价價]进|市[价價]進|开仓|開倉|進多|进多|進空|进空|做空|做多/i.test(t);
}

/**
 * 展示层：已结算行 close 比 open 早且 exit 存在时，尝试 +8h 对齐（兼容旧镜像）。
 * @param {number} openMs
 * @param {number} closeMs
 */
export function tryAlignCloseMsToOpenTimeline(openMs, closeMs) {
  if (!Number.isFinite(openMs) || !Number.isFinite(closeMs) || closeMs >= openMs - 60_000) {
    return closeMs;
  }
  const shifted = closeMs + MS_8H;
  if (shifted >= openMs - 60_000) return shifted;
  return closeMs;
}