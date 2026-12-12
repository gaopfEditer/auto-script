import {
  isTelegramCloseNoticeText,
  isTelegramOpenEntryText,
  leadingTradeActionInPreview,
} from "./telegram-backfill-timeline.js";

const PLAN_OPEN_LEAD_RE = /^[\s#]*(第一止盈|第二止盈|第三止盈|止损)[：:]/i;

/** @param {unknown} text */
export function parseSymbolFromTelegramMessage(text) {
  const t = String(text ?? "");
  const m = t.match(/#([A-Za-z][A-Za-z0-9]{0,24})\b/);
  return m ? String(m[1]).trim().toUpperCase() : "";
}

/** @param {unknown} text */
export function isPlanStyleOpenMessage(text) {
  const t = String(text ?? "").trim();
  if (!t) return false;
  if (PLAN_OPEN_LEAD_RE.test(t)) return true;
  if (/^[\s#]*止盈[：:]/i.test(t) && /市[价價]进|市[价價]進/.test(t)) return true;
  return false;
}

/**
 * @param {unknown} text
 * @param {unknown} symbol
 */
export function isPrimaryOpenMessage(text, symbol) {
  const t = String(text ?? "").trim();
  if (!t) return false;
  if (isTelegramCloseNoticeText(t)) return false;
  if (isPlanStyleOpenMessage(t)) return false;
  const sym =
    parseSymbolFromTelegramMessage(t) ||
    String(symbol ?? "")
      .replace(/USDT.*$/i, "")
      .trim()
      .toUpperCase();
  if (sym && new RegExp(`#${sym}\\b`, "i").test(t) && /市[价價]进|市[价價]進/.test(t)) {
    return true;
  }
  return isTelegramOpenEntryText(t) || leadingTradeActionInPreview(t) === "open";
}

/**
 * @param {unknown} text
 */
export function isCloseNoticeMessage(text) {
  return isTelegramCloseNoticeText(String(text ?? ""));
}

/**
 * @param {unknown} entry
 * @param {unknown} exit
 */
/**
 * @param {unknown} entry
 * @param {unknown} messageText
 */
export function entryMatchesTpLevelInMessage(entry, messageText) {
  const ent = Number(entry);
  if (!Number.isFinite(ent) || ent <= 0) return false;
  const t = String(messageText ?? "");
  const nums = [...t.matchAll(/(?:第一|第二|第三)?止盈[：:]\s*([0-9][0-9,]*(?:\.[0-9]+)?)/gi)].map(
    (m) => Number(String(m[1]).replace(/,/g, "")),
  );
  for (const n of nums) {
    if (!Number.isFinite(n) || n <= 0) continue;
    const rel = Math.abs(n - ent) / ent;
    if (rel < 0.0005) return true;
  }
  return false;
}

export function looksLikeSyntheticPercentBucket(entry, exit) {
  const ent = Number(entry);
  const ex = Number(exit);
  if (!Number.isFinite(ent) || ent <= 0 || !Number.isFinite(ex) || ex <= 0) return false;
  const pct = ((ex - ent) / ent) * 100;
  const targets = [5, 8, 12, -5, -8, -12, 10, -10, 3, -3];
  for (const t of targets) {
    if (Math.abs(pct - t) < 0.15) return true;
  }
  return false;
}