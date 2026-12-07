/**
 * 币安带单未平仓：按快照时刻市价估算浮动盈亏（价幅 %，与 operate round_trips 已平仓口径一致）。
 */
import { isShortDirection } from "./card-direction.js";
import { resolveCopyTradeSymbol } from "./binance-copy-trade-symbol.js";
import { resolveCopyCardEntryFields } from "./binance-copy-entry-resolve.js";

export const COPY_SNAPSHOT_TZ = "Asia/Shanghai";
export const COPY_SNAPSHOT_PNL_LABEL = "当时结算盈亏";

/**
 * @param {unknown} card
 */
export function isCopySettlementOpen(card) {
  if (!card || typeof card !== "object") return false;
  const sig = /** @type {Record<string, unknown>} */ (card).signal;
  if (!sig || typeof sig !== "object") return false;
  const st = /** @type {Record<string, unknown>} */ (sig).copy_settlement;
  return Boolean(st && typeof st === "object" && st.status === "open");
}

/**
 * @param {unknown} card
 * @returns {{ symbol: string, isShort: boolean, entryForPnl: number|null, fillEntry: number|null, refEntry: number|null, entry_px_kind: string|null }|null}
 */
export function resolveCopyOpenSnapshotContext(card) {
  if (!card || typeof card !== "object") return null;
  const c = /** @type {Record<string, unknown>} */ (card);
  const sig = c.signal && typeof c.signal === "object" ? /** @type {Record<string, unknown>} */ (c.signal) : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
      : {};
  let sym = resolveCopyTradeSymbol(c).symbol.trim().toUpperCase();
  if (sym && !sym.endsWith("USDT")) sym = `${sym.replace(/USD$/i, "")}USDT`;
  if (!sym) return null;

  const rt = sig.round_trip && typeof sig.round_trip === "object" ? sig.round_trip : {};
  const legs = sig.copy_round_legs && typeof sig.copy_round_legs === "object" ? sig.copy_round_legs : {};
  const sideForDisplay = st.side || rt.side || legs.side || sig.direction || "";
  const isShort = isShortDirection(sideForDisplay);
  const pricing = resolveCopyCardEntryFields(card);
  return {
    symbol: sym,
    isShort,
    entryForPnl: pricing.entryForPnl,
    fillEntry: pricing.fillEntry,
    refEntry: pricing.refEntry,
    entry_px_kind: pricing.entry_px_kind,
  };
}

/**
 * @param {unknown} card
 * @returns {{ symbol: string, entry: number, isShort: boolean } | null}
 */
export function resolveCopyOpenMarkInputs(card) {
  const ctx = resolveCopyOpenSnapshotContext(card);
  if (!ctx || !ctx.entryForPnl) return null;
  return { symbol: ctx.symbol, entry: ctx.entryForPnl, isShort: ctx.isShort };
}

/**
 * @param {number} entry
 * @param {number} mark
 * @param {boolean} isShort
 */
export function copyOpenUnrealizedPnlPct(entry, mark, isShort) {
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(mark) || mark <= 0) return null;
  const pct = isShort ? ((entry - mark) / entry) * 100 : ((mark - entry) / entry) * 100;
  return Math.round(pct * 100) / 100;
}

/**
 * @param {unknown} card
 * @param {{ snapshotAtMs?: number, fetchPrice?: (sym: string) => Promise<{ price?: number }> }} [opts]
 */
export async function snapshotCopyOpenCard(card, opts = {}) {
  if (!isCopySettlementOpen(card)) return null;
  const ctx = resolveCopyOpenSnapshotContext(card);
  if (!ctx) return { error: "no_symbol" };

  const snapshotAtMs = Number(opts.snapshotAtMs) > 0 ? Number(opts.snapshotAtMs) : Date.now();
  const fetchPrice =
    opts.fetchPrice ??
    (async (sym) => {
      const { fetchFuturesPrice } = await import("./card-price-fetch.js");
      return fetchFuturesPrice(sym);
    });
  try {
    const tick = await fetchPrice(ctx.symbol);
    const mark = Number(tick?.price);
    if (!Number.isFinite(mark) || mark <= 0) return { error: "price_invalid" };
    const snapshotAt = new Date(snapshotAtMs).toISOString();
    /** @type {Record<string, unknown>} */
    const base = {
      ok: true,
      mark_price: mark,
      symbol: ctx.symbol,
      settlement_state: "unsettled",
      pnl_kind: "snapshot",
      snapshot_at: snapshotAt,
      snapshot_label: COPY_SNAPSHOT_PNL_LABEL,
      status: "open",
    };
    if (ctx.fillEntry != null) base.entry_price = ctx.fillEntry;
    if (ctx.refEntry != null) base.ref_entry_px = ctx.refEntry;
    if (ctx.entry_px_kind) base.entry_px_kind = ctx.entry_px_kind;

    if (ctx.entryForPnl == null) {
      return { ...base, snapshot_error: "no_entry" };
    }
    const pnlPct = copyOpenUnrealizedPnlPct(ctx.entryForPnl, mark, ctx.isShort);
    if (pnlPct == null) return { error: "pnl_unavailable", mark_price: mark, symbol: ctx.symbol };
    return {
      ...base,
      pnl_pct: pnlPct,
      snapshot_pnl_pct: pnlPct,
      entry_price: ctx.fillEntry ?? ctx.entryForPnl,
    };
  } catch (e) {
    return { error: "price_fetch_failed", detail: String(/** @type {Error} */ (e).message ?? e) };
  }
}

/**
 * @param {unknown[]} cards
 * @param {{ snapshotAtMs?: number, fetchPrice?: (sym: string) => Promise<{ price?: number }> }} [opts]
 */
export async function enrichCopyCardsOpenSnapshots(cards, opts = {}) {
  const list = Array.isArray(cards) ? cards : [];
  /** @type {Record<string, unknown>} */
  const overlays = {};
  let enriched = 0;
  let failed = 0;
  for (const card of list) {
    if (!isCopySettlementOpen(card)) continue;
    const id = String(
      card?.tweet_id || card?.id || card?.content_id || leadOverlayKey(card) || "",
    ).trim();
    if (!id) continue;
    const snap = await snapshotCopyOpenCard(card, opts);
    if (snap?.ok) {
      overlays[id] = snap;
      enriched += 1;
    } else {
      failed += 1;
      overlays[id] = {
        settlement_state: "unsettled",
        pnl_kind: "snapshot",
        snapshot_label: COPY_SNAPSHOT_PNL_LABEL,
        snapshot_error: snap?.error ?? "unknown",
        status: "open",
        ...(snap?.mark_price != null ? { mark_price: snap.mark_price, symbol: snap.symbol } : {}),
      };
    }
  }
  return { overlays, enriched, failed, openCount: Object.keys(overlays).length };
}

/**
 * @param {unknown} card
 */
function leadOverlayKey(card) {
  const h = String(card?.user_handle || "").trim();
  const tid = String(card?.tweet_id || card?.id || "");
  return tid ? `id:${tid}` : h ? `h:${h}:${String(card?.created_at || "")}` : "";
}

/**
 * @param {Record<string, unknown>} row  history / open 行
 * @param {Record<string, unknown>|undefined} overlay
 */
export function applyCopySnapshotOverlay(row, overlay) {
  if (!overlay || !row) return row;
  const next = { ...row, ...overlay, status: "open", settled: false };
  if (overlay.mark_price != null && Number.isFinite(Number(overlay.mark_price))) {
    next.mark_price = Number(overlay.mark_price);
  }
  if (overlay.entry_price != null && Number.isFinite(Number(overlay.entry_price)) && !next.entry_px) {
    next.entry_px = Number(overlay.entry_price);
  }
  if (overlay.ref_entry_px != null && next.ref_entry_px == null) {
    next.ref_entry_px = overlay.ref_entry_px;
  }
  if (overlay.entry_px_kind && !next.entry_px_kind) {
    next.entry_px_kind = overlay.entry_px_kind;
  }
  if (overlay.pnl_pct != null && Number.isFinite(Number(overlay.pnl_pct))) {
    next.pnl_pct = Number(overlay.pnl_pct);
    next.display_pnl = `${Number(overlay.pnl_pct) >= 0 ? "+" : ""}${Number(overlay.pnl_pct).toFixed(2)}%`;
  }
  return next;
}