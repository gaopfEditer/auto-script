/**
 * 今日盈亏 / 博主明细：现价与入场价量级校验（无 Node、无网络、无 store）。
 */

/** @param {unknown} symbol */
export function bareTradeSymbol(symbol) {
  return String(symbol ?? "")
    .toUpperCase()
    .trim()
    .replace(/(USDT|USDC|BUSD)$/, "");
}

/** 主流永续合理价格下限（展示过滤，非行情真值） */
const MAJOR_MIN_DISPLAY_PRICE = {
  BTC: 5000,
  ETH: 200,
  SOL: 5,
  BNB: 50,
  XRP: 0.01,
};

/**
 * @param {unknown} symbol
 * @param {number | null} price
 */
export function priceSaneForSymbol(symbol, price) {
  if (price == null || !Number.isFinite(price) || price <= 0) return false;
  const bare = bareTradeSymbol(symbol);
  const floor = MAJOR_MIN_DISPLAY_PRICE[bare];
  if (floor != null && price < floor) return false;
  return true;
}

/**
 * @param {number} anchor
 * @param {number} level
 * @param {number} [maxRatio]
 */
export function levelNearAnchor(anchor, level, maxRatio = 4) {
  if (!Number.isFinite(anchor) || anchor <= 0 || !Number.isFinite(level) || level <= 0) {
    return false;
  }
  const r = level / anchor;
  return r >= 1 / maxRatio && r <= maxRatio;
}

/**
 * @param {unknown} symbol
 * @param {number | null | undefined} entry
 * @param {number | null | undefined} mark
 */
export function isPlausibleMarkPriceForEntry(symbol, entry, mark) {
  const px = Number(mark);
  if (!Number.isFinite(px) || px <= 0) return false;
  if (!priceSaneForSymbol(symbol, px)) return false;
  const ent = Number(entry);
  if (!Number.isFinite(ent) || ent <= 0) return true;
  return levelNearAnchor(ent, px, 2.5);
}