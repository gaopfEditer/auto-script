/**
 * Operate 带单行偶发 ROE / R 脏数据（量级错、错币现价）；展示前剔除，避免拖垮累计收益。
 */
export const COPY_DISPLAY_ROE_ABS_MAX = 500;

/**
 * @param {Record<string, unknown>|null|undefined} row
 */
export function sanitizeCopyDisplayRow(row) {
  if (!row || typeof row !== "object") return row;
  /** @type {Record<string, unknown>} */
  const next = { ...row };
  const pnl = Number(next.pnl_pct);
  const r = Number(next.r);
  let bad = false;
  if (Number.isFinite(pnl) && Math.abs(pnl) > COPY_DISPLAY_ROE_ABS_MAX) {
    next.pnl_pct = null;
    bad = true;
  }
  if (Number.isFinite(r) && Math.abs(r) > COPY_DISPLAY_ROE_ABS_MAX) {
    next.r = null;
    bad = true;
  }
  if (bad) {
    next.yield_anomaly = true;
    next.yield_anomaly_excluded = true;
    next.yield_anomaly_reason =
      String(next.yield_anomaly_reason || "") || "Operate ROE 超界已排除";
  }
  return next;
}