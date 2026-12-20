/**
 * 多套 WEEX 合约密钥：默认 WEEX_*、Telegram 专户 WEEX_SEVEN_* / WEEX_HEXIN_*。
 * 实盘须同时满足 DRY_RUN=0 与 LIVE_SUBMIT=1（专户）；默认账户仍只看 WEEX_DRY_RUN。
 */
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

import { config } from "./config.js";
import {
  CHANNEL_PROFILES_FILE,
  isTelegramGroupChatId,
  normalizeTelegramChatIdKey,
  telegramChatIdsMatch,
} from "./telegram-channel-profiles.js";

const _dir = path.dirname(fileURLToPath(import.meta.url));
const _envPath = path.join(_dir, "..", ".env");

/** @typedef {"default"|"seven"|"hexin"} WeexAccountKey */

/** Telegram 群 → 专户（可被 channel_profiles.weexAccount 覆盖） */
export const TELEGRAM_WEEX_ACCOUNT_BY_CHAT_ID = {
  "-1001503727738": "seven",
  "-1006046756625": "hexin",
};

/** @param {unknown} raw @param {boolean} [defaultOn] */
function envTruthy(raw, defaultOn = false) {
  const v = raw === undefined || raw === null || String(raw).trim() === ""
    ? defaultOn ? "1" : "0"
  : String(raw);
  return !["0", "false", "no", "off"].includes(v.toLowerCase());
}

export function refreshWeexAccountsEnv() {
  dotenv.config({ path: _envPath, override: true });
}

/** @returns {number} */
export function readAutoTradeDefaultMarginUsdt() {
  refreshWeexAccountsEnv();
  const n = Number(process.env.AUTO_TREADE_DEFAULT_VALUE ?? process.env.AUTO_TRADE_DEFAULT_VALUE ?? 2);
  return Number.isFinite(n) && n > 0 ? n : 2;
}

/**
 * @param {unknown} chatId
 * @param {string} [profilesFile]
 * @returns {WeexAccountKey}
 */
export function resolveWeexAccountKeyForChannel(chatId, profilesFile = CHANNEL_PROFILES_FILE) {
  const id = normalizeTelegramChatIdKey(chatId);
  if (!id) return "default";

  try {
    const file = String(profilesFile || CHANNEL_PROFILES_FILE);
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const [key, ent] of Object.entries(raw)) {
        if (!ent || typeof ent !== "object") continue;
        if (telegramChatIdsMatch(key, id)) {
          const wa = String(/** @type {Record<string, unknown>} */ (ent).weexAccount ?? "").trim().toLowerCase();
          if (wa === "seven" || wa === "hexin") return /** @type {WeexAccountKey} */ (wa);
          if (wa === "default") return "default";
        }
      }
    }
  } catch {
    /* ignore */
  }

  const mapped = TELEGRAM_WEEX_ACCOUNT_BY_CHAT_ID[id];
  if (mapped === "seven" || mapped === "hexin") return mapped;
  return "default";
}

/**
 * @param {WeexAccountKey} accountKey
 * @returns {{
 *   key: WeexAccountKey,
 *   enabled: boolean,
 *   configured: boolean,
 *   dryRun: boolean,
 *   liveSubmit: boolean,
 *   apiKey: string,
 *   apiSecret: string,
 *   passphrase: string,
 *   baseUrl: string,
 *   timeoutMs: number,
 *   proxy?: string,
 * }}
 */
export function loadWeexAccount(accountKey = "default") {
  refreshWeexAccountsEnv();
  const key = accountKey === "seven" || accountKey === "hexin" ? accountKey : "default";

  if (key === "default") {
    const enabled = config.weexEnabled;
    const dryRun = envTruthy(process.env.WEEX_DRY_RUN ?? process.env.BITGET_DRY_RUN ?? "1", true);
    const apiKey = config.weexApiKey;
    const apiSecret = config.weexApiSecret;
    const passphrase = config.weexPassphrase;
    return {
      key: "default",
      enabled,
      configured: Boolean(apiKey && apiSecret && passphrase),
      dryRun,
      liveSubmit: !dryRun,
      apiKey,
      apiSecret,
      passphrase,
      baseUrl: config.weexBaseUrl,
      timeoutMs: config.weexRequestTimeoutMs,
      proxy: config.weexProxy,
    };
  }

  const P = `WEEX_${key.toUpperCase()}_`;
  const enabled = envTruthy(process.env[P + "ENABLED"], false);
  const dryRunEnv = envTruthy(process.env[P + "DRY_RUN"], true);
  const liveSubmit = envTruthy(process.env[P + "LIVE_SUBMIT"], false);
  const dryRun = dryRunEnv || !liveSubmit;
  const apiKey = String(process.env[P + "API_KEY"] ?? "").trim();
  const apiSecret = String(process.env[P + "API_SECRET"] ?? "").trim();
  const passphrase = String(process.env[P + "PASSPHRASE"] ?? "").trim();
  const baseUrl = String(process.env[P + "BASE_URL"] ?? process.env.WEEX_BASE_URL ?? config.weexBaseUrl).trim();
  const timeoutMs = Number(process.env[P + "REQUEST_TIMEOUT_MS"] ?? config.weexRequestTimeoutMs);

  return {
    key,
    enabled,
    configured: Boolean(apiKey && apiSecret && passphrase),
    dryRun,
    liveSubmit,
    apiKey,
    apiSecret,
    passphrase,
    baseUrl,
    timeoutMs,
    proxy: config.weexProxy,
  };
}

/**
 * @param {unknown} channelId
 * @param {string} [profilesFile]
 */
export function isWeexEnabledForChannel(channelId, profilesFile) {
  const cid = String(channelId ?? "").trim();
  if (!cid) return false;
  if (isTelegramGroupChatId(cid)) {
    const acc = resolveWeexAccountKeyForChannel(cid, profilesFile);
    const cfg = loadWeexAccount(acc);
    return cfg.enabled && cfg.configured;
  }
  const cfg = loadWeexAccount("default");
  return cfg.enabled && cfg.configured;
}

/**
 * @param {unknown} channelId
 * @param {string} [profilesFile]
 * @returns {ReturnType<typeof loadWeexAccount> | null}
 */
export function weexAccountForChannel(channelId, profilesFile) {
  const cid = String(channelId ?? "").trim();
  if (!cid) return null;
  const key = isTelegramGroupChatId(cid)
    ? resolveWeexAccountKeyForChannel(cid, profilesFile)
    : "default";
  const cfg = loadWeexAccount(key);
  if (!cfg.enabled || !cfg.configured) return null;
  return cfg;
}

/** @param {ReturnType<typeof loadWeexAccount>} account */
export function weexClientCredentialsFromAccount(account) {
  if (!account?.configured) return null;
  return {
    apiKey: account.apiKey,
    apiSecret: account.apiSecret,
    passphrase: account.passphrase,
    baseUrl: account.baseUrl,
    timeoutMs: account.timeoutMs,
    proxy: account.proxy,
  };
}