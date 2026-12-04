import { readJsonResponse } from "./httpJson.js";
import { contentAccessRequestHeaders } from "./httpAccessHeaders.js";

/** @typedef {'7'|'30'|'180'|'all'} KolvipSigRange */

export async function fetchKolvipSigMeta() {
  const res = await fetch("/api/kolvip/sig/meta", { cache: "no-store" });
  return readJsonResponse(res, "加载博主胜率元数据失败");
}

/**
 * @param {KolvipSigRange} range
 * @param {string} [sources] 例 kolvip,copy,telegram
 */
export async function fetchKolvipSigRank(range = "30", sources = "kolvip,copy,telegram") {
  const q = new URLSearchParams({ range, sources });
  const res = await fetch(`/api/kolvip/sig/rank?${q}`, {
    cache: "no-store",
    headers: contentAccessRequestHeaders(),
  });
  return readJsonResponse(res, "加载博主胜率榜单失败");
}

/**
 * @param {string} name
 * @param {KolvipSigRange} range
 */
/**
 * @param {string} name
 * @param {KolvipSigRange} range
 * @param {string} [sources]
 * @param {string} [sigSource]
 */
export async function fetchKolvipSigBlogger(name, range = "30", sources = "kolvip,copy,telegram", sigSource = "") {
  const q = new URLSearchParams({ name, range, sources });
  if (sigSource) q.set("sigSource", sigSource);
  const res = await fetch(`/api/kolvip/sig/blogger?${q}`, {
    cache: "no-store",
    headers: contentAccessRequestHeaders(),
  });
  return readJsonResponse(res, "加载博主详情失败");
}

/**
 * @param {{ kolvip?: boolean, copy?: boolean, telegram?: boolean, detailLimit?: number }} [body]
 */
export async function syncKolvipSigLocal(body = {}) {
  const res = await fetch("/api/kolvip/sig/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ detailLimit: 0, ...body, sources: body.sources ?? { kolvip: true, copy: true, telegram: true } }),
  });
  return readJsonResponse(res, "同步博主胜率失败");
}

/** @param {{ kolvip: boolean, copy: boolean, telegram: boolean }} flags */
/**
 * @param {string[]} symbols
 */
export async function fetchKolvipSigRealtimePrices(symbols) {
  const res = await fetch("/api/kolvip/sig/realtime-prices", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbols }),
  });
  return readJsonResponse(res, "获取实时现价失败");
}

export function sigSourcesParam(flags) {
  const parts = [];
  if (flags.kolvip) parts.push("kolvip");
  if (flags.copy) parts.push("copy");
  if (flags.telegram) parts.push("telegram");
  return parts.join(",") || "kolvip";
}