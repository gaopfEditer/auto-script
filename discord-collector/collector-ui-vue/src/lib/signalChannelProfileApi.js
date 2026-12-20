import { readJsonResponse } from "./httpJson.js";
import { contentAccessRequestHeaders } from "./httpAccessHeaders.js";

/** @typedef {Record<string, unknown>} ChannelProfileReport */

/**
 * @param {string} range
 * @param {string} sources 与榜单一致，如 kolvip,copy,telegram
 */
export async function fetchSignalChannelProfilesLive(range = "30", sources = "kolvip,copy,telegram") {
  const q = new URLSearchParams({ range, sources });
  const res = await fetch(`/api/signal-channel-profiles/live?${q}`, {
    cache: "no-store",
    headers: contentAccessRequestHeaders(),
  });
  return readJsonResponse(res, "加载频道画像失败");
}

export async function fetchSignalChannelReviewLatest() {
  const res = await fetch("/api/signal-channel-profiles/review/latest", { cache: "no-store" });
  return readJsonResponse(res, "加载月度快照失败");
}

/**
 * @param {string} [period] YYYY-MM
 */
export async function runSignalChannelMonthlyReview(period = "") {
  const res = await fetch("/api/signal-channel-profiles/review/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(period ? { period } : {}),
  });
  return readJsonResponse(res, "生成月度快照失败");
}