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
  const path =
    sig.copy_path && typeof sig.copy_path === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_path)
      : {};
  const ex =
    path.excursion && typeof path.excursion === "object"
      ? /** @type {Record<string, unknown>} */ (path.excursion)
      : {};
  if (ex.ok && ex.mfe_pct != null) score += 16;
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
 * @param {Record<string, unknown>} card
 */
export function copyPathExcursionFromCard(card) {
  if (!card || typeof card !== "object") return null;
  const sig =
    card.signal && typeof card.signal === "object"
      ? /** @type {Record<string, unknown>} */ (card.signal)
      : {};
  const path =
    sig.copy_path && typeof sig.copy_path === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_path)
      : {};
  const ex =
    path.excursion && typeof path.excursion === "object"
      ? /** @type {Record<string, unknown>} */ (path.excursion)
      : null;
  if (ex?.ok && ex.mfe_pct != null) return ex;
  const alt =
    sig.path_excursion && typeof sig.path_excursion === "object"
      ? /** @type {Record<string, unknown>} */ (sig.path_excursion)
      : null;
  if (alt?.ok && alt.mfe_pct != null) return alt;
  return null;
}

/**
 * Operate 同步卡常缺 K 线路径；合并时把较完整一侧的 excursion 留在胜出卡上。
 * @param {Record<string, unknown>} winner
 * @param {Record<string, unknown>} donor
 */
export function mergeCopyPathExcursionIntoCard(winner, donor) {
  if (copyPathExcursionFromCard(winner)) return winner;
  const ex = copyPathExcursionFromCard(donor);
  if (!ex) return winner;
  const sig =
    winner.signal && typeof winner.signal === "object"
      ? { .../** @type {Record<string, unknown>} */ (winner.signal) }
      : {};
  const path =
    sig.copy_path && typeof sig.copy_path === "object"
      ? { .../** @type {Record<string, unknown>} */ (sig.copy_path) }
      : {};
  return {
    ...winner,
    signal: { ...sig, copy_path: { ...path, excursion: { ...ex } } },
  };
}

/**
 * @param {unknown[]} pools
 */
export function mergeCopyCardPools(...pools) {
  /** @type {Map<string, Record<string, unknown>>} */
  const byId = new Map();
  const put = (card, key) => {
    const prev = byId.get(key);
    const next = /** @type {Record<string, unknown>} */ (card);
    if (!prev) {
      byId.set(key, next);
      return;
    }
    const scoreNew = copyCardSettlementScore(next);
    const scorePrev = copyCardSettlementScore(prev);
    if (scoreNew >= scorePrev) {
      byId.set(key, mergeCopyPathExcursionIntoCard(next, prev));
    } else {
      byId.set(key, mergeCopyPathExcursionIntoCard(prev, next));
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

function rowPathScore(row) {
  if (!row || typeof row !== "object") return 0;
  let s = 0;
  if (row.mfe_pct != null && Number.isFinite(Number(row.mfe_pct))) s += 16;
  if (row.mae_pct != null && Number.isFinite(Number(row.mae_pct))) s += 8;
  if (row.capture_ratio != null && Number.isFinite(Number(row.capture_ratio))) s += 2;
  if (row.open_notional_u != null || row.notional != null) s += 1;
  return s;
}

/**
 * 仅合并完全相同的行（同 id 或同 lead+币+方向+开单时间+入场价）。
 * 同指纹时保留路径更完整（有 MFE/MAE）的一侧。
 * @param {Array<Record<string, unknown>>} rows
 */
export function dedupeCopyTradeRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  /** @type {Map<string, Record<string, unknown>>} */
  const seen = new Map();
  let removed = 0;
  for (const row of list) {
    const key = rowDedupeKey(row);
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, row);
      continue;
    }
    removed += 1;
    if (rowPathScore(row) > rowPathScore(prev)) {
      seen.set(key, row);
    }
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