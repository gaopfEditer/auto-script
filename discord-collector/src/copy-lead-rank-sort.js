/**
 * 博主胜率榜单：按窗口累计盈亏率 total_pnl_pct 排序（与 Show 右侧 KPI 一致）。
 * @param {Record<string, unknown>|null|undefined} row
 */
export function rankRowTotalPnlPct(row) {
  if (!row || typeof row !== "object") return null;
  const tag = String(row.sourceTag ?? "");
  const isCopy =
    row.sigSource === "binance_copy" || tag === "实时带单" || tag === "币安带单";
  const r = Number(row.r);
  const explicit = row.total_pnl_pct ?? row.pnl_pct_sum;
  const n = Number(explicit);
  if (isCopy && Number.isFinite(r)) {
    if (!Number.isFinite(n) || (n === 0 && Math.abs(r) > 0.01)) return r;
  }
  return Number.isFinite(n) ? n : Number.isFinite(r) ? r : null;
}

/**
 * @param {Record<string, unknown>|null|undefined} a
 * @param {Record<string, unknown>|null| undefined} b
 */
export function compareRankRowsByTotalPnl(a, b) {
  const pa = rankRowTotalPnlPct(a);
  const pb = rankRowTotalPnlPct(b);
  if (pa != null && pb != null) return pb - pa;
  if (pa != null) return -1;
  if (pb != null) return 1;
  return (Number(b?.r) || 0) - (Number(a?.r) || 0);
}