/**
 * 博主明细：开仓价值（U）与相对均值倍数（非 R、非 %）。
 */

/**
 * @param {Record<string, unknown>|null|undefined} row
 * @returns {number|null}
 */
export function rowOpenNotionalU(row) {
  if (!row || typeof row !== "object") return null;
  const candidates = [
    row.open_notional_u,
    row.notional,
    row.notional_usdt_u,
    row.qty_notional,
    row.usd_notional,
    row.notional_u,
    row.notionalU,
    row.open_value_u,
  ];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n) && n > 0) return Math.round(n * 10) / 10;
  }
  return null;
}

/**
 * @param {Array<Record<string, unknown>>} open
 * @param {Array<Record<string, unknown>>} history
 */
export function computeDefaultOpenNotionalMean(open, history) {
  const vals = [];
  for (const r of [...(Array.isArray(open) ? open : []), ...(Array.isArray(history) ? history : [])]) {
    const nu = rowOpenNotionalU(r);
    if (nu != null && nu > 0) vals.push(nu);
  }
  if (!vals.length) return { mean: null, total: null, sampleSize: 0 };
  const total = vals.reduce((s, v) => s + v, 0);
  const mean = total / vals.length;
  return {
    mean: Math.round(mean * 10) / 10,
    total: Math.round(total * 10) / 10,
    sampleSize: vals.length,
  };
}

/**
 * @param {Record<string, unknown>|null|undefined} row
 * @param {number|null|undefined} meanU
 */
export function formatOpenNotionalMultiple(row, meanU) {
  const mean = Number(meanU);
  if (!Number.isFinite(mean) || mean <= 0) return "–";
  const nu = rowOpenNotionalU(row);
  if (nu == null || !Number.isFinite(nu) || nu <= 0) return "–";
  const mult = Math.round((nu / mean) * 100) / 100;
  return String(mult);
}