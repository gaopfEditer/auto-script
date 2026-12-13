/**
 * 博主胜率多数据源：巨鲸 / 币安带单 / Telegram。
 */
import { compareRankRowsByTotalPnl } from "./copy-lead-rank-sort.js";

/** @typedef {{ kolvip: boolean, copy: boolean, telegram: boolean }} SigSourceFlags */

const RANGE_TO_TG = Object.freeze({ 7: "week", 30: "month", 180: "halfYear", all: "all" });

/**
 * @param {unknown} raw
 * @returns {SigSourceFlags}
 */
export function parseSigSourceFlags(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const o = /** @type {Record<string, unknown>} */ (raw);
    return {
      kolvip: o.kolvip !== false,
      copy: o.copy !== false,
      telegram: o.telegram !== false,
    };
  }
  const parts = String(raw ?? "")
    .split(/[,+]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.length) {
    return { kolvip: true, copy: true, telegram: true };
  }
  return {
    kolvip: parts.some((p) => p === "kolvip" || p === "whale" || p === "巨鲸"),
    copy: parts.some((p) => p === "copy" || p === "binance" || p === "binance_copy" || p === "带单"),
    telegram: parts.some((p) => p === "telegram" || p === "tg"),
  };
}

/**
 * @param {import("express").Request} req
 */
export function parseSigSourcesFromQuery(req) {
  const q = req.query?.sources;
  if (q == null || q === "") return { kolvip: true, copy: false, telegram: false };
  return parseSigSourceFlags(q);
}

/**
 * @param {unknown} body
 */
export function parseSigSourcesFromBody(body) {
  if (body?.sources && typeof body.sources === "object") {
    return parseSigSourceFlags(body.sources);
  }
  if (body?.sources != null) return parseSigSourceFlags(body.sources);
  return { kolvip: true, copy: true, telegram: true };
}

/**
 * @param {SigSourceFlags} flags
 */
export function sigSourcesQueryString(flags) {
  const parts = [];
  if (flags.kolvip) parts.push("kolvip");
  if (flags.copy) parts.push("copy");
  if (flags.telegram) parts.push("telegram");
  return parts.join(",") || "kolvip";
}

/**
 * @param {string} range
 */
export function telegramWindowKeyForSigRange(range) {
  return RANGE_TO_TG[range] || "month";
}

/**
 * @param {Record<string, unknown>|null|undefined} data
 * @param {string} defaultSource
 * @param {string} defaultTag
 */
export function tagSigRankRows(data, defaultSource, defaultTag) {
  if (!data || typeof data !== "object") return null;
  const list = Array.isArray(data.list) ? data.list : [];
  return {
    ...data,
    list: list.map((row) => {
      if (!row || typeof row !== "object") return row;
      const r = /** @type {Record<string, unknown>} */ (row);
      return {
        ...r,
        sigSource: r.sigSource || defaultSource,
        sourceTag: r.sourceTag || defaultTag,
      };
    }),
  };
}

/**
 * @param {Array<Record<string, unknown>|null|undefined>} chunks
 */
export function mergeSigRankPayloads(chunks) {
  /** @type {Array<Record<string, unknown>>} */
  const list = [];
  let open = 0;
  let min_count = 5;
  const sourceTags = [];
  for (const chunk of chunks) {
    if (!chunk) continue;
    const rows = Array.isArray(chunk.list) ? chunk.list : [];
    for (const row of rows) {
      if (row && typeof row === "object") list.push(/** @type {Record<string, unknown>} */ (row));
    }
    if (typeof chunk.open === "number") open += chunk.open;
    if (typeof chunk.min_count === "number") min_count = Math.min(min_count, chunk.min_count);
    if (chunk.source) sourceTags.push(String(chunk.source));
  }
  list.sort(compareRankRowsByTotalPnl);
  return {
    list,
    open,
    min_count,
    source: sourceTags.length ? sourceTags.join(" + ") : "merged",
  };
}