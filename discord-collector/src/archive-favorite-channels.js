/**
 * /cards「特别关注」：channel_profiles.json favorite + binance_copy_trading_signals.yaml favorite 带单员。
 */
import fs from "node:fs";

import {
  loadCopyTradingSignalsLeads,
  truthyYamlFlag,
} from "./binance-copy-signals-config.js";
import {
  CHANNEL_PROFILE_RESERVED_KEYS,
  CHANNEL_PROFILES_FILE,
  normalizeTelegramChatIdKey,
  telegramChatIdsMatch,
} from "./telegram-channel-profiles.js";
import { resolveSourcePlatform } from "./card-archive-service.js";

/** @param {unknown} raw */
export function truthyProfileFavorite(raw) {
  if (raw === true || raw === 1) return true;
  const s = String(raw ?? "").trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

/**
 * @param {string} [profilesFile]
 * @returns {string[]}
 */
export function listFavoriteTelegramChatIds(profilesFile = CHANNEL_PROFILES_FILE) {
  const file = String(profilesFile || CHANNEL_PROFILES_FILE);
  /** @type {string[]} */
  const out = [];
  try {
    if (!fs.existsSync(file)) return out;
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    for (const [key, meta] of Object.entries(raw)) {
      if (CHANNEL_PROFILE_RESERVED_KEYS.has(key) || key.startsWith("_comment")) continue;
      if (!meta || typeof meta !== "object" || Array.isArray(meta)) continue;
      if (!truthyProfileFavorite(/** @type {Record<string, unknown>} */ (meta).favorite)) continue;
      const id = normalizeTelegramChatIdKey(key);
      if (id) out.push(id);
    }
  } catch {
    /* ignore */
  }
  return out;
}

/** @returns {string[]} copy_lead_{id} */
export function listFavoriteCopyLeadChannelIds() {
  /** @type {string[]} */
  const out = [];
  for (const lead of loadCopyTradingSignalsLeads()) {
    if (!truthyYamlFlag(lead.favorite)) continue;
    const lid = String(lead.id ?? "").trim();
    if (lid) out.push(`copy_lead_${lid}`);
  }
  return out;
}

/**
 * @param {string} [profilesFile]
 */
export function buildArchiveFavoriteChannelIds(profilesFile) {
  const set = new Set([
    ...listFavoriteTelegramChatIds(profilesFile),
    ...listFavoriteCopyLeadChannelIds(),
  ]);
  return [...set];
}

/**
 * @param {Record<string, unknown>} card
 * @param {readonly string[] | Set<string>} channelIds
 */
export function archiveCardMatchesFavoriteChannels(card, channelIds) {
  if (!card || typeof card !== "object") return false;
  const ids = channelIds instanceof Set ? channelIds : new Set(channelIds);
  if (!ids.size) return false;

  const ch = String(card.channelId ?? card.channel_id ?? "").trim();
  if (ch && ids.has(ch)) return true;
  if (ch) {
    for (const id of ids) {
      if (String(id).startsWith("-") && telegramChatIdsMatch(id, ch)) return true;
    }
  }

  const sourceType = String(card.sourceType ?? card.source_type ?? "").trim();
  const platform = resolveSourcePlatform(sourceType);
  const parsed =
    card.parsedJson && typeof card.parsedJson === "object" && !Array.isArray(card.parsedJson)
      ? /** @type {Record<string, unknown>} */ (card.parsedJson)
      : card.parsed_json && typeof card.parsed_json === "object"
        ? /** @type {Record<string, unknown>} */ (card.parsed_json)
        : {};

  if (platform === "binance") {
    const lead = String(parsed.copyLeadId ?? parsed.copy_lead_id ?? "").trim();
    if (lead && ids.has(`copy_lead_${lead}`)) return true;
    if (ch.startsWith("copy_lead_") && ids.has(ch)) return true;
  }

  if (platform === "telegram" && ch) {
    for (const id of ids) {
      if (String(id).startsWith("-") && telegramChatIdsMatch(id, ch)) return true;
    }
  }

  return false;
}