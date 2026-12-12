import { parseKolvipSigTimeMs } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";

export const MS_HOUR = 3_600_000;
const MS_8H = 8 * MS_HOUR;

const CLOSE_LEAD_RE =
  /TP\s*\d+\s*觸[发發].*止盈|TP\s*\d+\s*触[发發].*止盈|TP\s*\d+\s*觸發止盈|觸[发發]止盈平仓|觸[发發]止盈平倉|止盈平仓|止盈平倉|止损平仓|止損平倉|SL\s*觸[发發]/i;
const OPEN_LEAD_RE =
  /市[价價]进|市[价價]進|市[价價]做空|市[价價]做多|开仓|開倉|進多|进多|進空|进空|做空|做多/i;

/**
 * 拼接预览里可能同时有「TP 平仓」与「市價進X」；以先出现的动作判定本条消息性质。
 * @param {unknown} text
 * @returns {"close"|"open"|"unknown"}
 */
export function leadingTradeActionInPreview(text) {
  const t = String(text ?? "");
  if (!t.trim()) return "unknown";
  const closeIdx = (() => {
    const m = t.match(CLOSE_LEAD_RE);
    return m && typeof m.index === "number" ? m.index : -1;
  })();
  const openIdx = (() => {
    const m = t.match(OPEN_LEAD_RE);
    return m && typeof m.index === "number" ? m.index : -1;
  })();
  if (closeIdx >= 0 && (openIdx < 0 || closeIdx < openIdx)) return "close";
  if (openIdx >= 0 && (closeIdx < 0 || openIdx < closeIdx)) return "open";
  if (closeIdx >= 0) return "close";
  if (openIdx >= 0) return "open";
  return "unknown";
}

/**
 * @param {unknown} text
 */
export function isTelegramCloseNoticeText(text) {
  return leadingTradeActionInPreview(text) === "close";
}

/** @param {unknown} text */
export function isTelegramOpenEntryText(text) {
  return leadingTradeActionInPreview(text) === "open";
}

/**
 * 回测 entryHitAt 相对 Telegram signalAt 常见固定 +8h 偏差（用于回测时钟上的时刻）。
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
 * @param {unknown} signalAt
 * @param {unknown} backtestInstant
 * @param {number} offsetMs
 */
/**
 * settlement/entryHit 时刻是否落在回测 entryHit 时钟（比 signal 早 ~8h）上。
 */
export function shouldShiftInstantFromBacktestClock(signalAt, instant, entryHitAt) {
  const raw = String(instant ?? "").trim();
  if (!raw) return false;
  const sigMs = parseKolvipSigTimeMs(signalAt);
  const insMs = parseKolvipSigTimeMs(raw);
  const entMs = parseKolvipSigTimeMs(entryHitAt);
  if (!Number.isFinite(sigMs) || !Number.isFinite(insMs)) return false;
  if (insMs >= sigMs - 2 * MS_HOUR) return false;
  const offsetMs = computeSignalBacktestOffsetMs(signalAt, entryHitAt);
  if (!(offsetMs >= 7 * MS_HOUR)) return false;
  if (Number.isFinite(entMs) && insMs <= entMs + MS_HOUR) return true;
  return insMs < sigMs - 7 * MS_HOUR;
}

export function resolveInstantOnMessageTimeline(signalAt, backtestInstant, offsetMs, entryHitAt) {
  const raw = String(backtestInstant ?? "").trim();
  if (!raw) return "";
  const sigMs = parseKolvipSigTimeMs(signalAt);
  const btMs = parseKolvipSigTimeMs(raw);
  if (!Number.isFinite(sigMs) || !Number.isFinite(btMs)) return raw;
  if (btMs >= sigMs - 2 * MS_HOUR) return raw;
  const ent = entryHitAt ?? signalAt;
  if (offsetMs > 0 && shouldShiftInstantFromBacktestClock(signalAt, raw, ent)) {
    return new Date(btMs + offsetMs).toISOString();
  }
  return raw;
}

/**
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

/**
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