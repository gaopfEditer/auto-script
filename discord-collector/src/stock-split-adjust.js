/**
 * 币股永续：美股拆股后历史入场价需按生效日折算，否则与现价不可比。
 * 数据来源：AlphaVantage SPLITS（手工入库，按主要合约维护）。
 */

/** @typedef {{ effectiveDate: string, factor: number, note?: string }} StockSplitEvent */

/** @type {Record<string, StockSplitEvent[]>} */
export const STOCK_SPLIT_EVENTS = {
  SNDK: [
    {
      effectiveDate: "2026-11-20",
      factor: 8,
      note: "8-for-1 forward; AV SPLITS 2026-12",
    },
  ],
  NVDA: [
    { effectiveDate: "2024-06-10", factor: 10 },
    { effectiveDate: "2021-07-20", factor: 4 },
  ],
};

const MS_DAY = 86_400_000;

/** @param {unknown} symbol */
export function bareEquitySymbol(symbol) {
  return String(symbol ?? "")
    .toUpperCase()
    .trim()
    .replace(/(USDT|USDC|BUSD|USD|PERP)$/i, "")
    .replace(/-SWAP$/i, "");
}

/**
 * 开仓时刻之后已生效的拆股乘数之积（价幅折算：新价 = 旧价 / factor）。
 * @param {string} symbolBare
 * @param {number} entryMs
 */
export function cumulativeSplitDivisorAfterEntry(symbolBare, entryMs) {
  const sym = bareEquitySymbol(symbolBare);
  const events = STOCK_SPLIT_EVENTS[sym];
  if (!events?.length || !Number.isFinite(entryMs)) return 1;
  const entryDay = Math.floor(entryMs / MS_DAY);
  let div = 1;
  for (const ev of events) {
    const effMs = Date.parse(`${ev.effectiveDate}T00:00:00.000Z`);
    if (!Number.isFinite(effMs)) continue;
    const effDay = Math.floor(effMs / MS_DAY);
    if (effDay > entryDay) {
      const f = Number(ev.factor);
      if (Number.isFinite(f) && f > 1) div *= f;
    }
  }
  return div;
}

/**
 * 将拆股前记录的入场/止盈止损价折算到当前合约刻度。
 * @param {string} symbolBare
 * @param {number|null|undefined} price
 * @param {number|null|undefined} entryMs
 */
export function adjustHistoricalStockPrice(symbolBare, price, entryMs) {
  const px = Number(price);
  if (!Number.isFinite(px) || px <= 0) return price == null ? null : px;
  const div = cumulativeSplitDivisorAfterEntry(symbolBare, Number(entryMs));
  if (div <= 1) return px;
  return Math.round((px / div) * 1e6) / 1e6;
}

/**
 * @param {string} symbolBare
 * @param {number|null|undefined} entry
 * @param {number|null|undefined} mark
 * @param {number|null|undefined} entryMs
 */
export function entryNeedsSplitAdjust(symbolBare, entry, mark, entryMs) {
  const div = cumulativeSplitDivisorAfterEntry(symbolBare, Number(entryMs));
  if (div <= 1) return false;
  const ent = Number(entry);
  const mk = Number(mark);
  if (!Number.isFinite(ent) || !Number.isFinite(mk) || mk <= 0) return true;
  const adjusted = ent / div;
  const rawRatio = ent / mk;
  const adjRatio = adjusted / mk;
  return rawRatio > 4 && adjRatio >= 0.25 && adjRatio <= 4;
}