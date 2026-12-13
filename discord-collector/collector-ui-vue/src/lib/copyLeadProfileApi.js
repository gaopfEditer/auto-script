import { readJsonResponse } from "./httpJson.js";
import { contentAccessRequestHeaders } from "./httpAccessHeaders.js";

/**
 * @param {string} name
 * @param {'7'|'30'|'180'|'all'} range
 */
export async function fetchCopyLeadProfile(name, range = "30") {
  const q = new URLSearchParams({ name, range });
  const res = await fetch(`/api/kolvip/sig/copy-profile?${q}`, {
    cache: "no-store",
    headers: contentAccessRequestHeaders(),
  });
  return readJsonResponse(res, "加载带单员画像失败");
}