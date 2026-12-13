/**
 * /cards「特别关注」客户端筛选（与 GET /api/cards/favorite-channels 同源）。
 */
import { resolveArchiveSourcePlatform } from "./cardArchiveFilters.js";

/**
 * @param {unknown} a
 * @param {unknown} b
 */
function telegramIdsLooseMatch(a, b) {
  const x = String(a ?? "").trim();
  const y = String(b ?? "").trim();
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.startsWith("-") || y.startsWith("-")) {
    return x.replace(/^-/, "") === y.replace(/^-/, "");
  }
  return false;
}

/**
 * @param {import("./cardArchiveApi.js").ArchiveCard | Record<string, unknown>} card
 * @param {readonly string[] | Set<string>} channelIds
 */
export function cardMatchesArchiveFavorite(card, channelIds) {
  const ids = channelIds instanceof Set ? channelIds : new Set(channelIds || []);
  if (!ids.size) return false;

  const ch = String(card.channelId ?? card.channel_id ?? "").trim();
  if (ch && ids.has(ch)) return true;
  if (ch) {
    for (const id of ids) {
      if (telegramIdsLooseMatch(id, ch)) return true;
    }
  }

  const platform = resolveArchiveSourcePlatform(card.sourceType ?? card.source_type);
  const parsed =
    card.parsedJson && typeof card.parsedJson === "object" && !Array.isArray(card.parsedJson)
      ? /** @type {Record<string, unknown>} */ (card.parsedJson)
      : {};

  if (platform === "binance") {
    const lead = String(parsed.copyLeadId ?? parsed.copy_lead_id ?? "").trim();
    if (lead && ids.has(`copy_lead_${lead}`)) return true;
  }

  if (platform === "telegram" && ch) {
    for (const id of ids) {
      if (String(id).startsWith("-") && telegramIdsLooseMatch(id, ch)) return true;
    }
  }

  return false;
}