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
export async function fetchKolvipSigRank(
  range = "30",
  sources = "kolvip,copy,telegram",
  opts = {},
) {
  const q = new URLSearchParams({ range, sources });
  if (opts.refresh) q.set("refresh", "1");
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
/**
 * @param {string} name
 * @param {KolvipSigRange} range
 * @param {string} [sources]
 * @param {string} [sigSource]
 * @param {{ timePrices?: 'skip'|'full'|'1', light?: boolean, refresh?: boolean }} [opts]
 */
export async function fetchKolvipSigBlogger(
  name,
  range = "30",
  sources = "kolvip,copy,telegram",
  sigSource = "",
  opts = {},
) {
  const q = new URLSearchParams({ name, range, sources });
  if (sigSource) q.set("sigSource", sigSource);
  if (opts.light) q.set("light", "1");
  if (opts.refresh) q.set("refresh", "1");
  if (opts.timePrices === "skip") q.set("timePrices", "skip");
  else if (opts.timePrices === "full" || opts.timePrices === "1") q.set("timePrices", "1");
  const timeoutMs =
    opts.timePrices === "full" || opts.timePrices === "1"
      ? opts.light
        ? 90_000
        : 180_000
      : 90_000;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`/api/kolvip/sig/blogger?${q}`, {
      cache: "no-store",
      headers: contentAccessRequestHeaders(),
      signal: ctrl.signal,
    });
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new Error(`博主详情超时（>${Math.round(timeoutMs / 1000)}s），请稍后再试或减少窗口`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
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