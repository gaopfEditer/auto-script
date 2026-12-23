/**
 * WEEX 自动下单配置：密钥来自 WEEX_*；频道策略与 Bitget 共用 JSON；保证金/杠杆等沿用 BITGET_* 交易参数。
 */
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { config } from "./config.js";
import { isTelegramGroupChatId } from "./telegram-channel-profiles.js";
import { isTelegramAutoTradeChannel } from "./telegram-auto-trade.js";
import { loadBitgetTradeConfig, resolveChannelBitgetTrade } from "./bitget-trade-config.js";
import {
  isKolvipAutotradeChannelBlocked,
  listKolvipAutotradeChannelIds,
  loadKolvipBitgetAutotrade,
} from "./kolvip-bitget-autotrade.js";
import { isCopyLeadAutotradeEnabled } from "./binance-copy-signals-config.js";
import {
  isWeexEnabledForChannel,
  resolveWeexAccountKeyForChannel,
  loadWeexAccount,
} from "./weex-accounts.js";

const _dir = path.dirname(fileURLToPath(import.meta.url));
const _envPath = path.join(_dir, "..", ".env");

export function refreshWeexEnvFromDotenv() {
  dotenv.config({ path: _envPath, override: true });
}

/** @returns {boolean} */
export function readWeexDryRunFromEnv() {
  refreshWeexEnvFromDotenv();
  const raw = process.env.WEEX_DRY_RUN ?? process.env.BITGET_DRY_RUN ?? "1";
  return !["0", "false", "no", "off"].includes(String(raw).toLowerCase());
}

/** @returns {boolean} */
function readWeexEnabledFromEnv() {
  return !["0", "false", "no", "off"].includes(String(process.env.WEEX_ENABLED ?? "0").toLowerCase());
}

/** @returns {ReturnType<typeof loadBitgetTradeConfig>} */
export function loadWeexTradeConfig(filePath = config.bitgetTradeConfigFile) {
  const base = loadBitgetTradeConfig(filePath);
  return {
    ...base,
    enabled: readWeexEnabledFromEnv(),
    dryRun: readWeexDryRunFromEnv(),
  };
}

/**
 * WEEX 频道资格。Telegram 群只看 placeAnOrder；
 * WEEX_AUTO_TRADE_CHANNEL_IDS / BITGET_AUTO_TRADE_CHANNEL_IDS 只约束 Discord 雪花频道。
 * 非空的 Discord 白名单不能把 placeAnOrder 群挡在外面，也不能单独放行一个 Telegram 群。
 * @param {unknown} channelId
 * @param {readonly unknown[]} envList
 * @param {string} [profilesFile]
 * @returns {"telegram"|"discord"|"reject"}
 */
export function classifyWeexAutoTradeChannel(channelId, envList, profilesFile) {
  const cid = String(channelId ?? "").trim();
  if (!cid) return "reject";
  if (isKolvipAutotradeChannelBlocked(cid)) return "reject";
  if (cid.startsWith("copy_lead_")) {
    return isCopyLeadAutotradeEnabled(cid.slice("copy_lead_".length)) ? "discord" : "reject";
  }
  if (isTelegramGroupChatId(cid)) {
    return isTelegramAutoTradeChannel(cid, profilesFile) ? "telegram" : "reject";
  }
  const ids = (Array.isArray(envList) ? envList : []).map((id) => String(id ?? "").trim()).filter(Boolean);
  if (ids.includes(cid)) return "discord";
  const kolvip = loadKolvipBitgetAutotrade();
  if (kolvip.enabled && listKolvipAutotradeChannelIds().map(String).includes(cid)) return "discord";
  if (ids.length) return "reject";
  return "discord";
}

/** @param {string} channelId @param {ReturnType<typeof loadWeexTradeConfig>} cfg @param {string} [channelName] @param {string} [profilesFile] */
export function resolveChannelWeexTrade(channelId, cfg, channelName, profilesFile) {
  const cid = String(channelId ?? "").trim();
  if (!cid) return null;
  if (!isWeexEnabledForChannel(cid, profilesFile)) return null;

  const weexAccountKey = resolveWeexAccountKeyForChannel(cid, profilesFile);
  const weexAccount = loadWeexAccount(weexAccountKey);
  const accountDryRun = weexAccount.dryRun;

  const bitgetResolved = resolveChannelBitgetTrade(
    channelId,
    { ...cfg, enabled: true, dryRun: accountDryRun },
    profilesFile,
    channelName
  );
  if (bitgetResolved) {
    return { ...bitgetResolved, dryRun: accountDryRun, weexAccountKey, weexAccount };
  }

  const envList = config.weexAutoTradeChannelIds;
  const kind = classifyWeexAutoTradeChannel(cid, envList);
  if (kind === "reject") return null;

  if (kind === "discord" && envList.includes(cid)) {
    return {
      enabled: true,
      dryRun: accountDryRun,
      weexAccountKey,
      weexAccount,
      channel: { ...cfg.default },
    };
  }
  return null;
}

/** @returns {{ configured: boolean; enabled: boolean; dryRun: boolean; channelCount: number; configFile: string }} */
export function getWeexTradeStatus() {
  const cfg = loadWeexTradeConfig();
  const configured = Boolean(config.weexApiKey && config.weexApiSecret && config.weexPassphrase);
  const channelCount = Object.values(cfg.channels).filter((c) => c.enabled !== false).length;
  return {
    configured,
    enabled: cfg.enabled && configured,
    dryRun: cfg.dryRun,
    channelCount: config.weexAutoTradeChannelIds.length || channelCount,
    configFile: config.bitgetTradeConfigFile,
  };
}
