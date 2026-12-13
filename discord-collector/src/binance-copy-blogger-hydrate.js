import { hydrateCopyHistoryExcursionPrices } from "./binance-copy-exit-resolve.js";
import { loadOperateCopyCardsFromLocalDb } from "./binance-copy-operate-local.js";
import { leadIdFromCard } from "./binance-copy-sig-range.js";

/** @param {Record<string, unknown>} row */
function rowNeedsExcursionPrice(row) {
  if (!row || typeof row !== "object") return false;
  if (row.prices_from_path_excursion) return false;
  const e = Number(row.entry_px ?? row.entry_price);
  const x = Number(row.exit_px ?? row.exit_price);
  if (!Number.isFinite(e) || !Number.isFinite(x) || e <= 0) return true;
  return Math.abs(e - x) / e < 1e-6;
}

/**
 * 已落盘的博主 JSON 若开平同价，用本地 cards.db 的 path excursion 补真价（无需全量 K 线）。
 * @param {Record<string, unknown>} detail
 */
export function hydrateCopyBloggerDetailExcursionPrices(detail) {
  if (!detail || typeof detail !== "object") return detail;
  const history = Array.isArray(detail.history) ? detail.history : [];
  if (!history.some(rowNeedsExcursionPrice)) return detail;

  const leadId = String(
    history.find((r) => r?.lead_id)?.lead_id ?? history[0]?.lead_id ?? "",
  ).trim();
  if (!leadId) return detail;

  /** @type {Set<string>} */
  const wantIds = new Set();
  for (const row of history) {
    if (!rowNeedsExcursionPrice(row)) continue;
    const id = String(row.id ?? "").trim();
    if (id) wantIds.add(id);
  }
  if (!wantIds.size) return detail;

  const cards = loadOperateCopyCardsFromLocalDb({ leadId });
  /** @type {Map<string, unknown>} */
  const byId = new Map();
  for (const card of cards) {
    if (leadIdFromCard(card) !== leadId) continue;
    const id = String(card.tweet_id ?? card.id ?? "").trim();
    if (id && wantIds.has(id)) byId.set(id, card);
    if (byId.size >= wantIds.size) break;
  }
  if (!byId.size) return detail;

  return {
    ...detail,
    history: hydrateCopyHistoryExcursionPrices(
      /** @type {Array<Record<string, unknown>>} */ (history),
      byId,
    ),
  };
}