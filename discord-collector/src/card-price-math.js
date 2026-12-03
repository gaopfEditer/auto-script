/**
 * 纯价格 / 盈亏计算（无 Node、无网络依赖），可供页面与行情模块共用。
 */

export function parsePrice(v) {
  const n = Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * 入场价：区间取均价，如 60500-62200。
 * @param {unknown} v
 */
export function parseEntryPrice(v) {
  const s = String(v ?? "").trim();
  if (!s) return null;
  const range = s.match(/([\d.]+)\s*[-~–—]\s*([\d.]+)/);
  if (range) {
    const a = parsePrice(range[1]);
    const b = parsePrice(range[2]);
    if (a != null && b != null) return (a + b) / 2;
  }
  const direct = parsePrice(s);
  if (direct != null) return direct;
  const first = s.match(/([\d.]+)/);
  return first ? parsePrice(first[1]) : null;
}

/** @param {unknown} v */
export function parseEntryRangeBounds(v) {
  const s = String(v ?? "")
    .replace(/\$/g, " ")
    .trim();
  if (!s) return null;
  const range = s.match(/([\d.]+)\s*[-~–—]\s*([\d.]+)/);
  if (!range) return null;
  const a = parsePrice(range[1]);
  const b = parsePrice(range[2]);
  if (a == null || b == null) return null;
  return { low: Math.min(a, b), high: Math.max(a, b) };
}

/** 入场为「3560 - 3568」这类区间，不能按±0.5% 偷跑市价入场。 */
export function plannedEntryIsRange(v) {
  return parseEntryRangeBounds(v) != null;
}

/**
 * @param {number} price
 * @param {number} level
 */
export function distancePct(price, level) {
  if (!level || !price) return 999;
  return (Math.abs(price - level) / level) * 100;
}

/**
 * @param {number} entry
 * @param {number} exitPrice
 * @param {boolean} isShort
 * @param {number} [leverage] 默认 100；服务端可传入 config.cardVerifyLeverage
 */
export function calcLeveragePnl(entry, exitPrice, isShort, leverage = 100) {
  if (!entry || !exitPrice || !leverage) return null;
  const movePct = isShort ? (entry - exitPrice) / entry : (exitPrice - entry) / entry;
  const pnlPctOnMargin = movePct * leverage * 100;
  return {
    leverage,
    entry,
    exitPrice,
    movePct: movePct * 100,
    pnlPctOnMargin,
    pnlLabel: `${pnlPctOnMargin >= 0 ? "+" : ""}${pnlPctOnMargin.toFixed(2)}% (@${leverage}x)`,
  };
}

/**
 * 结算结果与盈亏符号对齐：止损不为正、止盈不为负。
 * @param {unknown} outcome
 * @param {number | null | undefined} pnlPct
 */
export function alignPnlWithOutcome(outcome, pnlPct) {
  if (pnlPct == null || !Number.isFinite(Number(pnlPct))) return pnlPct ?? null;
  const p = Number(pnlPct);
  const o = String(outcome ?? "").trim();
  if (o === "stop_loss" && p > 0) return -Math.abs(p);
  if (o === "take_profit" && p < 0) return Math.abs(p);
  return p;
}
