/**
 * 币安带单开仓价：成交价 vs 参考开仓价（如 mark_at_open），供快照与明细行共用。
 */

/** @param {unknown} raw */
function positiveFinite(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * 币安带单卡片正文里的「入场：123.45 USDT」。 「入场：市价」返回 null。
 * @param {unknown} text
 */
export function entryPxFromCopyText(text) {
  const m = String(text ?? "").match(/入场[:：]\s*([0-9][0-9,]*(?:\.[0-9]+)?)/);
  if (!m) return null;
  return positiveFinite(m[1].replace(/,/g, ""));
}

/**
 * @param {unknown} card
 */
export function resolveCopyCardEntryFields(card) {
  if (!card || typeof card !== "object") {
    return {
      fillEntry: null,
      refEntry: null,
      entry_px_kind: null,
      entryForPnl: null,
    };
  }
  const c = /** @type {Record<string, unknown>} */ (card);
  const sig = c.signal && typeof c.signal === "object" ? /** @type {Record<string, unknown>} */ (c.signal) : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
      : {};
  const path = sig.copy_path && typeof sig.copy_path === "object" ? /** @type {Record<string, unknown>} */ (sig.copy_path) : {};
  const legs =
    sig.copy_round_legs && typeof sig.copy_round_legs === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_round_legs)
      : {};
  const entries = Array.isArray(sig.entries) ? sig.entries : [];

  let fillEntry = positiveFinite(sig.entry);
  if (fillEntry == null) fillEntry = positiveFinite(entries[0]);
  if (fillEntry == null) {
    // 卡片正文「入场：<价格> USDT」有成交价、但 signal.entry 为空（早期回填只改了正文）
    fillEntry = entryPxFromCopyText(c.text) ?? entryPxFromCopyText(sig.summary);
  }
  if (fillEntry == null) {
    fillEntry = positiveFinite(
      legs.open_entry_px ?? legs.entry_px ?? legs.fill_entry_px ?? st.entry_px ?? path.entry,
    );
  }

  const refEntry = positiveFinite(st.ref_entry_px ?? legs.ref_entry_px ?? sig.ref_entry_px);
  const kindRaw = String(st.entry_px_kind ?? legs.entry_px_kind ?? sig.entry_px_kind ?? "").trim();
  const entry_px_kind = fillEntry != null ? "fill" : kindRaw || (refEntry != null ? "mark_at_open" : null);

  let entryForPnl = fillEntry;
  if (entryForPnl == null && refEntry != null && entry_px_kind === "mark_at_open") {
    entryForPnl = refEntry;
  }

  return { fillEntry, refEntry, entry_px_kind, entryForPnl };
}

/**
 * @param {Record<string, unknown>} row
 */
export function rowEntryPxForPriceMove(row) {
  const fill = positiveFinite(row.entry_px ?? row.entry_price);
  if (fill != null) return { px: fill, entry_px_kind: "fill" };
  const ref = positiveFinite(row.ref_entry_px);
  const kind = String(row.entry_px_kind ?? "").trim();
  if (ref != null && kind === "mark_at_open") return { px: ref, entry_px_kind: "mark_at_open" };
  return { px: null, entry_px_kind: kind || null };
}