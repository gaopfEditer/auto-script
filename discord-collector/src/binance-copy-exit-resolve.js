/**
 * 币安带单历史行：修正 Operate 镜像里 exit=entry 的占位，优先用 path excursion / settlement 真价。
 */

/** @param {unknown} v */
function positive(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * @param {unknown} card
 * @returns {{ entry: number, exit: number }|null}
 */
export function copyExcursionPricesFromCard(card) {
  if (!card || typeof card !== "object") return null;
  const sig =
    card.signal && typeof card.signal === "object"
      ? /** @type {Record<string, unknown>} */ (card.signal)
      : {};
  const path = sig.copy_path && typeof sig.copy_path === "object" ? sig.copy_path : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object"
      ? sig.copy_settlement
      : {};
  const excursion =
    (path.excursion && typeof path.excursion === "object" ? path.excursion : null) ||
    (sig.path_excursion && typeof sig.path_excursion === "object" ? sig.path_excursion : null);
  if (excursion?.ok) {
    const e = positive(excursion.entry_px);
    const x = positive(excursion.exit_px);
    if (e != null && x != null && Math.abs(e - x) / e > 1e-6) {
      return { entry: e, exit: x };
    }
  }
  const se = positive(st.entry_px);
  const sx = positive(st.exit_px);
  if (se != null && sx != null && Math.abs(se - sx) / se > 1e-6) {
    return { entry: se, exit: sx };
  }
  return null;
}

/**
 * @param {Record<string, unknown>} row
 * @param {unknown} [card]
 */
export function applyCopyExcursionPricesToRow(row, card = undefined) {
  if (!row || typeof row !== "object") return row;
  const next = { ...row };
  const storedEntry = positive(next.entry_px ?? next.entry_price);
  const storedExit = positive(next.exit_px ?? next.exit_price);
  const staleSame =
    storedEntry != null &&
    storedExit != null &&
    Math.abs(storedEntry - storedExit) / storedEntry < 1e-6;
  if (!staleSame && storedExit != null) return next;

  const px = card ? copyExcursionPricesFromCard(card) : null;
  if (!px) return next;

  next.entry_px = Math.round(px.entry * 1e6) / 1e6;
  next.exit_px = Math.round(px.exit * 1e6) / 1e6;
  next.entry_px_kind = "path_excursion";
  next.exit_px_kind = "path_excursion";
  next.prices_from_path_excursion = true;
  delete next.exit_px_stale_placeholder;
  return next;
}

/**
 * @param {Array<Record<string, unknown>>} history
 * @param {Map<string, unknown>} cardsById tweet_id / id → card
 */
export function hydrateCopyHistoryExcursionPrices(history, cardsById) {
  if (!Array.isArray(history) || !cardsById?.size) return history;
  return history.map((row) => {
    if (!row || typeof row !== "object") return row;
    const id = String(row.id ?? "").trim();
    const card = id ? cardsById.get(id) : undefined;
    return /** @type {Record<string, unknown>} */ (applyCopyExcursionPricesToRow(row, card));
  });
}