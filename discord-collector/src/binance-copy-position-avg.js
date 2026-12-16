/**
 * 平仓卡持仓均价（币安 lead 持仓 avgCost / 上游写入的 position_avg），
 * 区别于 copy_round_legs 单腿 FIFO 开仓价或 copy_settled 的 leg entry_px。
 */

/** @param {unknown} raw */
function positiveFinite(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** @param {number} avg @param {number|null|undefined} closePx */
function avgSameAsExit(avg, closePx) {
  if (closePx == null) return false;
  const x = Number(closePx);
  if (!Number.isFinite(x) || x <= 0) return false;
  const scale = Math.max(Math.abs(avg), Math.abs(x), 1);
  return Math.abs(avg - x) <= scale * 1e-9;
}

/**
 * @param {Record<string, unknown>} card operate / cards.db 行
 * @param {number|null|undefined} closePx
 */
export function resolveCopyClosePositionAvgFromCard(card, closePx) {
  if (!card || typeof card !== "object") return null;
  const sig = card.signal && typeof card.signal === "object" ? /** @type {Record<string, unknown>} */ (card.signal) : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
      : {};
  const pos =
    sig.copy_position && typeof sig.copy_position === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_position)
      : {};
  const candidates = [
    sig.position_avg_entry_px,
    sig.positionAvgEntryPx,
    sig.avg_cost,
    sig.avgCost,
    st.position_avg_entry_px,
    st.positionAvgEntryPx,
    st.avg_cost,
    st.avgCost,
    pos.avgCost,
    pos.avg_cost,
    pos.avgEntryPx,
    pos.entryPrice,
    card.position_avg_entry_px,
    card.avg_cost,
    card.avgCost,
  ];
  for (const raw of candidates) {
    const n = positiveFinite(raw);
    if (n == null || avgSameAsExit(n, closePx)) continue;
    return n;
  }
  return null;
}