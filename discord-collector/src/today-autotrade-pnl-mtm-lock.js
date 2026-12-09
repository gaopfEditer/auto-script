/**
 * 今日盈亏页：未平仓一次性市价结算锁定（只读展示，localStorage，不写库）。
 */
import { isShortDirection } from "./card-direction.js";
import { alignPnlWithOutcome, calcLeveragePnl, parseEntryPrice } from "./card-price-math.js";
import { isPlausibleMarkPriceForEntry } from "./today-autotrade-pnl-display.js";

/**
 * @param {Record<string, unknown>} trade
 */
export function resolveTradeMtmEntry(trade) {
  const fromTrade = parseEntryPrice(
    trade.entryPrice ?? trade.entryPriceDisplay ?? trade.entry_price,
  );
  if (fromTrade != null && Number.isFinite(fromTrade) && fromTrade > 0) return fromTrade;
  return null;
}

/**
 * @param {Record<string, unknown>} trade
 */
export function resolveTradeMtmIsShort(trade) {
  return isShortDirection(String(trade.direction ?? ""));
}

/**
 * @param {Record<string, unknown>} markJson mark-open 响应
 * @param {Record<string, unknown>} trade
 */
/**
 * @param {Record<string, unknown>} trade
 * @param {{ markPrice?: number, entryPrice?: number }} lock
 */
export function isSaneMtmLockForTrade(trade, lock) {
  const sym = String(trade.symbol ?? "").trim();
  const entry =
    lock.entryPrice != null && Number.isFinite(Number(lock.entryPrice))
      ? Number(lock.entryPrice)
      : resolveTradeMtmEntry(trade);
  const mark = Number(lock.markPrice);
  return isPlausibleMarkPriceForEntry(sym, entry, mark);
}

export function buildMtmLockFromMarkResponse(markJson, trade) {
  const markPrice = Number(markJson.markPrice);
  const entryRaw = markJson.entryPrice != null ? Number(markJson.entryPrice) : resolveTradeMtmEntry(trade);
  const isShort =
    markJson.isShort != null ? Boolean(markJson.isShort) : resolveTradeMtmIsShort(trade);
  const pnlPct = Number(markJson.pnlPct);
  if (!isSaneMtmLockForTrade(trade, { markPrice, entryPrice: entryRaw })) {
    return {
      status: "error",
      markError: "现价与入场价不匹配，未锁定",
    };
  }
  return {
    status: "ok",
    locked: true,
    markPrice: Number.isFinite(markPrice) ? markPrice : undefined,
    entryPrice: entryRaw != null && Number.isFinite(entryRaw) ? entryRaw : undefined,
    isShort,
    pnlPct: Number.isFinite(pnlPct) ? pnlPct : undefined,
    settledAt:
      typeof markJson.markAt === "string" && markJson.markAt.trim()
        ? markJson.markAt.trim()
        : new Date().toISOString(),
  };
}

/**
 * @param {{ entryPrice?: number, markPrice?: number, isShort?: boolean, pnlPct?: number }} lock
 * @param {number} leverage
 */
export function recomputeLockedMtmPnlPct(lock, leverage) {
  const entry = Number(lock.entryPrice);
  const mark = Number(lock.markPrice);
  const lev = Number(leverage);
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(mark) || mark <= 0) {
    const fallback = Number(lock.pnlPct);
    return Number.isFinite(fallback) ? fallback : null;
  }
  if (!Number.isFinite(lev) || lev <= 0) {
    const fallback = Number(lock.pnlPct);
    return Number.isFinite(fallback) ? fallback : null;
  }
  const pnl = calcLeveragePnl(entry, mark, Boolean(lock.isShort), lev);
  if (!pnl) {
    const fallback = Number(lock.pnlPct);
    return Number.isFinite(fallback) ? fallback : null;
  }
  const raw = Math.round(pnl.pnlPctOnMargin * 100) / 100;
  const outcome = raw >= 0 ? "take_profit" : "stop_loss";
  return alignPnlWithOutcome(outcome, raw);
}

/**
 * @param {Record<string, unknown>} cacheJson today-pnl-margin-v2 解析结果
 */
export function parseMtmLocksFromCache(cacheJson) {
  const raw = cacheJson?.mtmLocks;
  if (!raw || typeof raw !== "object") return {};
  /** @type {Record<number, Record<string, unknown>>} */
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const id = Number(k);
    if (!Number.isFinite(id) || !v || typeof v !== "object") continue;
    if (v.status !== "ok" || !v.locked || v.markPrice == null) continue;
    out[id] = { ...v };
  }
  return out;
}

/**
 * @param {Record<number, Record<string, unknown>>} mtmByCardId
 */
export function serializeMtmLocksForCache(mtmByCardId) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(mtmByCardId)) {
    if (v?.status !== "ok" || !v.locked) continue;
    out[k] = {
      status: "ok",
      locked: true,
      markPrice: v.markPrice,
      entryPrice: v.entryPrice,
      isShort: v.isShort,
      pnlPct: v.pnlPct,
      settledAt: v.settledAt,
    };
  }
  return out;
}