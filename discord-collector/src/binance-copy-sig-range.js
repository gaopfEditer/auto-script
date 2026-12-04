/**
 * 币安带单 sig 窗口：7 / 30 / 近半年(180) / 全部（全部 = 本地已同步合并池）。
 */
import { parseTradeTimeMs } from "./copy-lead-profile.js";

/** @type {Record<string, number|null>} */
export const SIG_RANGE_DAYS = Object.freeze({
  7: 7,
  30: 30,
  180: 180,
  all: null,
});

/**
 * 同步时向 Operate 请求的 range（`all` 用最长官方 last_90d，再与本地 cards.db 合并）。
 * @param {string} uiRange
 */
export function operateFetchRangeForSigRange(uiRange) {
  const r = String(uiRange || "30");
  if (r === "7") return "last_7d";
  if (r === "30") return "last_30d";
  if (r === "180") return "last_180d";
  return "last_90d";
}

/**
 * @param {string} sigRange
 */
export function sigRangeWindowLabel(sigRange) {
  const r = String(sigRange || "30");
  if (r === "7") return "近 7 天";
  if (r === "30") return "近 30 天";
  if (r === "180") return "近半年（180 天）";
  return "全部（本地已同步数据）";
}

/**
 * @param {unknown} card
 */
export function copyCardRowId(card) {
  if (!card || typeof card !== "object") return "";
  const c = /** @type {Record<string, unknown>} */ (card);
  const top = String(c.tweet_id || c.id || c.content_id || "").trim();
  if (top) return top;
  const sig = c.signal && typeof c.signal === "object" ? /** @type {Record<string, unknown>} */ (c.signal) : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
      : {};
  const fromSettle = String(st.content_id ?? st.close_content_id ?? st.open_content_id ?? "").trim();
  return fromSettle;
}

/**
 * @param {unknown} card
 */
export function leadIdFromCard(card) {
  if (!card || typeof card !== "object") return "";
  const c = /** @type {Record<string, unknown>} */ (card);
  const h = String(c.user_handle || "").trim();
  if (h.startsWith("copy-")) return h.slice(5);
  const lid = String(c.list_id || "");
  if (lid.startsWith("binance:copy:")) return lid.split(":").pop() || "";
  const sig = c.signal && typeof c.signal === "object" ? /** @type {Record<string, unknown>} */ (c.signal) : {};
  const sid = String(sig.list_id ?? sig.lead_id ?? "").trim();
  if (sid.startsWith("binance:copy:")) return sid.split(":").pop() || "";
  return "";
}

/**
 * Operate API 行常缺结算字段；本地 cards.db 更完整时应在同 id 合并中胜出。
 * @param {unknown} card
 */
export function copyCardSettlementScore(card) {
  if (!card || typeof card !== "object") return 0;
  const c = /** @type {Record<string, unknown>} */ (card);
  const sig = c.signal && typeof c.signal === "object" ? /** @type {Record<string, unknown>} */ (c.signal) : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
      : {};
  let score = 1;
  if (c.created_at || c.display_time) score += 2;
  if (c.list_id || c.user_handle) score += 2;
  if (!st || typeof st !== "object") return score;
  if (st.status === "settled") score += 28;
  else if (st.status === "open") score += 10;
  if (st.role === "close") score += 18;
  else if (st.role === "round") score += 14;
  else if (st.role === "open") score += 2;
  if (st.pnl_pct != null && Number.isFinite(Number(st.pnl_pct))) score += 12;
  if (st.close_time || st.settled_at) score += 6;
  if (st.open_time) score += 2;
  const legs =
    sig.copy_round_legs && typeof sig.copy_round_legs === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_round_legs)
      : {};
  if (legs.close_time || legs.pnl_pct != null) score += 4;
  return score;
}

/**
 * @param {unknown} card
 */
export function copyCardTradeAnchorMs(card) {
  if (!card || typeof card !== "object") return NaN;
  const c = /** @type {Record<string, unknown>} */ (card);
  const sig = c.signal && typeof c.signal === "object" ? /** @type {Record<string, unknown>} */ (c.signal) : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
      : {};
  const legs =
    sig.copy_round_legs && typeof sig.copy_round_legs === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_round_legs)
      : {};
  const rt = sig.round_trip && typeof sig.round_trip === "object" ? sig.round_trip : {};
  const closeMs = parseTradeTimeMs(
    legs.close_time ?? st.close_time ?? st.settled_at ?? legs.close_at,
  );
  const openMs = parseTradeTimeMs(
    legs.open_time ?? st.open_time ?? rt.open_time ?? c.created_at ?? c.display_time,
  );
  if (Number.isFinite(closeMs)) return closeMs;
  if (Number.isFinite(openMs)) return openMs;
  return parseTradeTimeMs(c.created_at ?? c.display_time);
}

/**
 * @param {unknown[]} pools
 */
export function mergeCopyCardPools(...pools) {
  /** @type {Map<string, Record<string, unknown>>} */
  const byId = new Map();
  const put = (card, key) => {
    const prev = byId.get(key);
    if (!prev || copyCardSettlementScore(card) >= copyCardSettlementScore(prev)) {
      byId.set(key, /** @type {Record<string, unknown>} */ (card));
    }
  };
  for (const pool of pools) {
    for (const card of pool || []) {
      if (!card || typeof card !== "object") continue;
      const id = copyCardRowId(card);
      const c = /** @type {Record<string, unknown>} */ (card);
      if (id) put(c, id);
      else {
        const key = `anon:${String(c.author || "")}:${String(c.created_at || "")}:${String(c.list_id || "")}`;
        put(c, key);
      }
    }
  }
  return [...byId.values()];
}

/**
 * 博主明细：在 range 过滤后的全局池上，再并入该 lead 的本地 cards.db 子集（避免 Operate 窗口截断）。
 * @param {unknown[]} mergedPool
 * @param {unknown[]} localPool
 * @param {string} leadId
 * @param {string} sigRange
 * @param {number} [nowMs]
 */
export function mergeBloggerCopyCardsForRange(mergedPool, localPool, leadId, sigRange, nowMs = Date.now()) {
  const want = String(leadId || "").trim();
  if (!want) return filterCopyCardsBySigRange(mergedPool, sigRange, nowMs);
  const localLead = (localPool || []).filter((c) => leadIdFromCard(c) === want);
  return mergeCopyCardPools(
    filterCopyCardsBySigRange(mergedPool, sigRange, nowMs),
    filterCopyCardsBySigRange(localLead, sigRange, nowMs),
  );
}

/**
 * @param {unknown[]} cards
 * @param {string} sigRange
 * @param {number} [nowMs]
 */
export function filterCopyCardsBySigRange(cards, sigRange, nowMs = Date.now()) {
  const days = SIG_RANGE_DAYS[String(sigRange || "30")];
  if (days == null) return Array.isArray(cards) ? [...cards] : [];
  const cutoff = nowMs - days * 86_400_000;
  return (cards || []).filter((card) => {
    const ms = copyCardTradeAnchorMs(card);
    return Number.isFinite(ms) && ms >= cutoff;
  });
}

/**
 * @param {Record<string, unknown>} row
 */
function rowDedupeKey(row) {
  const id = String(row.id ?? "").trim();
  if (id) return `id:${id}`;
  const lead = String(row.lead_id ?? row.leadId ?? "").trim();
  const sym = String(row.symbol ?? row.coin ?? "").trim().toUpperCase();
  const side = String(row.side ?? "").trim();
  const t = String(row.open_time ?? row.at ?? "").trim();
  const px = String(row.entry_px ?? "").trim();
  return `fp:${lead}|${sym}|${side}|${t}|${px}`;
}

/**
 * 仅合并完全相同的行（同 id 或同 lead+币+方向+开单时间+入场价）。
 * @param {Array<Record<string, unknown>>} rows
 */
export function dedupeCopyTradeRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  /** @type {Map<string, Record<string, unknown>>} */
  const seen = new Map();
  let removed = 0;
  for (const row of list) {
    const key = rowDedupeKey(row);
    if (seen.has(key)) {
      removed += 1;
      continue;
    }
    seen.set(key, row);
  }
  return { rows: [...seen.values()], removedDuplicates: removed };
}

/**
 * @param {Array<Record<string, unknown>>} rows
 */
export function computeSigCoverageFromRows(rows) {
  const times = [];
  for (const row of rows || []) {
    const ms = parseTradeTimeMs(row.open_time ?? row.at ?? row.close_time ?? row.entry_time);
    if (Number.isFinite(ms)) times.push(ms);
  }
  if (!times.length) {
    return {
      coverage_from: null,
      coverage_to: null,
      coverage_days: null,
    };
  }
  const min = Math.min(...times);
  const max = Math.max(...times);
  return {
    coverage_from: new Date(min).toISOString(),
    coverage_to: new Date(max).toISOString(),
    coverage_days: Math.max(1, Math.round((max - min) / 86_400_000) + 1),
  };
}

/**
 * @param {string} sigRange
 * @param {{ coverage_from?: string|null, coverage_to?: string|null, coverage_days?: number|null }} [coverage]
 */
export function buildSigWindowMeta(sigRange, coverage = {}) {
  const r = String(sigRange || "30");
  return {
    sig_range: r,
    label: sigRangeWindowLabel(r),
    local_all: r === "all",
    api_note:
      r === "all"
        ? "Operate last_90d 卡池 + 本地 cards.db 合并；深度历史以本地 DB 为准"
        : r === "180"
          ? "Operate last_180d 汇总 + 本地 cards.db 合并"
          : `Operate ${operateFetchRangeForSigRange(r)}`,
    ...coverage,
  };
}