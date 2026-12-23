/**
 * 统一卡片归档：Discord / YouTube / 外部 API → 同一套 Discord 字段结构。
 */
import { signalTextHash } from "./discord-signal-dedup.js";
import {
  buildCardFieldsFromExecution,
  buildDiscordCardFields,
  extractSymbolFromPayload,
  normalizeSymbol,
} from "./card-fields.js";
import {
  executionFromParsed,
  formatManualRawContent,
  normalizeExecution,
  normalizePriceList,
} from "./discord-signal-execution.js";
import { resolveTradeDirection } from "./card-direction.js";
import { signalCardToClient, resolveCardSignalAt } from "./discord-signal-card-service.js";
import { getSignalChannelConfig, COIN_ACTION_SIGNAL_CHANNEL_ID, isSignalChannel } from "./discord-signal-config.js";
import {
  isTechnicalChannelLabel,
  isPlaceholderChannelLabel,
  resolveKolvipChannelDisplayName,
} from "./kolvip-channel-display.js";
import { lookupOperateBinanceAuthor } from "./binance-square-author-lookup.js";
import { resolveCardSourcePostUrl } from "./card-source-post-url.js";
import { detectAssetClass, resolveVerifyMode } from "./card-verify-policy.js";
import { formatCardUid, stampCardFieldsUid, stampCardsByStyle } from "./card-uid.js";
import { buildCardSinkPayload, pickCardSinkText } from "./card-external-sink.js";
import { extractSignalCardRowId } from "./store.js";
import { messageContentPreview, messageRowToClientForPush } from "./discord-message-format.js";
import { isDebugMode } from "./discord-debug.js";
import { config } from "./config.js";
import {
  COIN_ACTION_DEDUP_WINDOW_MS,
  COIN_ACTION_ENTRY_SIMILAR_PCT,
  isSimilarEntryPrice,
  shouldSkipSimilarCoinAction,
} from "./discord-signal-numeric-dedup.js";
import {
  buildSignalCardMergePatch,
  findMergeTargetCard,
  resolveAuthorKey,
} from "./card-signal-merge.js";
import { notifyTradeSignalAiPublish } from "./trade-signal-ai-publish.js";
import { notifyKolvipOperateCdpPublish } from "./kolvip-operate-cdp.js";
import {
  isTelegramPushBypassMessage,
  markTelegramCardPushSent,
  resolveTelegramMessageRef,
  shouldSkipTelegramCardPushDuplicate,
} from "./telegram-card-push-dedup.js";
import { isCdpSendChannel } from "./telegram-channel-profiles.js";
import { notifyPlazaBotSignalCard } from "./plaza-bot-webhook.js";
import { sanitizeTelegramPushText } from "./telegram-content-sanitize.js";
import { preferSingleLanguageSignalText } from "./message-text-format.js";
import { recordTelegramCardAlertStats } from "./telegram-card-alert-stats.js";
import { formatPipelineLog, formatSendCdpLog } from "./signal-pipeline-log.js";
import {
  createKolvipTop10CardTelegramPush,
  mirrorKolvipTop10SignalCardTelegram,
} from "./kolvip-top10-telegram.js";
import {
  isTelegramAutoTradeChannel,
  prepareAutoTradeForOrder,
  persistTelegramAutoTradeFailure,
  TELEGRAM_TRADE_INITIAL_SL_PCT,
  telegramTradeRequiresStopLoss,
} from "./telegram-auto-trade.js";
import { isPlaceholderTradeSymbol } from "./symbol-aliases.js";
import {
  isAutoTradeChannel,
  isAutoTradeExcludedMajorSymbol,
  shouldPushToTradePlatform,
} from "./trade-platform-toggles.js";
import { isHistoricalIngestSourceNoAutotrade } from "./discord-signal-card-source.js";
import { evaluateTelegramPushBlock } from "./telegram-push-guard.js";

/** Discord 雪花频道 ID（排除 api/youtube 等占位） */
function isDiscordChannelId(id) {
  return /^\d{16,22}$/.test(String(id ?? "").trim());
}

const CARD_FEED_PLACEHOLDER_IDS = new Set([
  "api",
  "youtube",
  "telegram",
  "discord",
  "manual",
  "external",
  "paste",
]);

/** 可写入 Show 时间线的频道 id（Discord 雪花 / Telegram 群 id 等） */
function isCardFeedChannelId(id) {
  const s = String(id ?? "").trim();
  if (!s || CARD_FEED_PLACEHOLDER_IDS.has(s.toLowerCase())) return false;
  if (isDiscordChannelId(s)) return true;
  return /^-?\d{8,22}$/.test(s);
}

/**
 * 非 Discord 来源的虚拟服务器（Show 左侧栏）。
 * @param {string} sourceType
 */
function resolveVirtualGuildForCardSource(sourceType) {
  const t = resolveSourcePlatform(sourceType);
  if (t === "telegram") return { guildId: "telegram", guildName: "Telegram" };
  if (t === "youtube") return { guildId: "youtube", guildName: "YouTube" };
  if (t === "x") return { guildId: "x", guildName: "X" };
  if (t === "api" || t === "manual") return { guildId: "external", guildName: "外部来源" };
  return null;
}

/**
 * 卡片 → Show 频道时间线正文。
 * @param {ReturnType<typeof archiveCardToClient>} card
 */
export function formatCardAsChannelMessage(card) {
  const text = pickCardSinkText(card);
  if (text) return String(text).trim().slice(0, 1900);
  const symbol = String(card.symbol ?? "").trim();
  const ex = card.execution && typeof card.execution === "object" ? card.execution : null;
  const dir = String(ex?.direction ?? "").trim();
  const entry = String(ex?.planned?.entryPrice ?? "").trim();
  const parts = ["【卡片】"];
  if (symbol) parts.push(symbol);
  if (dir) parts.push(dir);
  if (entry) parts.push(`入场 ${entry}`);
  const raw = String(card.rawContent ?? "").trim();
  if (raw) parts.push(raw.slice(0, 400));
  return parts.filter(Boolean).join("\n").slice(0, 1900) || "【卡片】";
}

/** @param {string} channelId @param {string|null|undefined} [dbName] */
/**
 * 开放 API / 币安广场等写入 parsed 的作者、博主字段。
 * @param {Record<string, unknown> | null | undefined} parsed
 */
export function resolveAuthorLabelFromParsed(parsed) {
  if (!parsed || typeof parsed !== "object") return "";
  const p = /** @type {Record<string, unknown>} */ (parsed);
  const keys = [
    "channelDisplayName",
    "blogger",
    "authorName",
    "author",
    "sender",
    "authorKey",
    "userHandle",
    "user_handle",
    "binanceProfile",
    "profileName",
    "profile",
  ];
  for (const k of keys) {
    let v = String(p[k] ?? "").trim();
    if (!v || isPlaceholderChannelLabel(v) || isTechnicalChannelLabel(v)) continue;
    if (v.startsWith("@")) v = v.slice(1).trim();
    if (v) return v;
  }
  const lid = String(p.listId ?? p.list_id ?? "").trim();
  if (lid.toLowerCase().startsWith("binance:")) {
    const slug = lid.split(":").slice(1).join(":").trim();
    if (slug && slug !== "square" && !isPlaceholderChannelLabel(slug)) return slug;
  }
  return "";
}

export function resolveCardChannelName(channelId, dbName) {
  const id = String(channelId ?? "").trim();
  if (!id) return "";
  const dn = String(dbName ?? "").trim();
  if (dn && !isTechnicalChannelLabel(dn) && !isPlaceholderChannelLabel(dn)) return dn;

  const kolvipName = resolveKolvipChannelDisplayName(id);
  if (kolvipName) return kolvipName;

  const cfgName = getSignalChannelConfig(id)?.name;
  if (cfgName && !isTechnicalChannelLabel(cfgName)) return cfgName;

  if (dn) return dn;
  return kolvipName || cfgName || "";
}

export const SOURCE_TYPES = /** @type {const} */ ([
  "discord",
  "youtube",
  "telegram",
  "x",
  "binance",
  "api",
  "manual",
  "kolvip",
]);

/** 与 discord_signal_cards.source_type VARCHAR(32) 对齐 */
export const MAX_CARD_SOURCE_TYPE_LEN = 32;

/**
 * 复合来源里的平台段（twitter → x）。
 * @param {unknown} raw
 */
export function normalizeSourcePlatform(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (s === "twitter") return "x";
  if (s === "telegram_backfill") return "telegram";
  return s;
}

/**
 * 开放 API `source` / `sourceType` 归一化。
 * 支持：`x`、`python-ai-operate:x`（项目:平台，twitter → x）。
 * @param {unknown} raw
 */
export function normalizeCardSourceType(raw) {
  const s = String(raw ?? "api").trim().toLowerCase();
  if (!s) return "api";
  const colon = s.indexOf(":");
  if (colon > 0) {
    const project = s.slice(0, colon).trim();
    const platform = normalizeSourcePlatform(s.slice(colon + 1));
    if (project && platform) {
      const out = `${project}:${platform}`;
      return out.length > MAX_CARD_SOURCE_TYPE_LEN ? out.slice(0, MAX_CARD_SOURCE_TYPE_LEN) : out;
    }
  }
  return normalizeSourcePlatform(s);
}

/**
 * @param {unknown} raw
 */
export function isValidCardSourceType(raw) {
  const s = normalizeCardSourceType(raw);
  if (!s) return false;
  if (s.length > MAX_CARD_SOURCE_TYPE_LEN) return false;
  if (SOURCE_TYPES.includes(/** @type {typeof SOURCE_TYPES[number]} */ (s))) return true;
  const colon = s.indexOf(":");
  if (colon <= 0 || colon >= s.length - 1) return false;
  const project = s.slice(0, colon);
  const platform = s.slice(colon + 1);
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(project)) return false;
  return SOURCE_TYPES.includes(/** @type {typeof SOURCE_TYPES[number]} */ (platform));
}

/**
 * 复合来源的平台段；纯平台名则原样返回。
 * @param {unknown} raw
 */
export function resolveSourcePlatform(raw) {
  const s = normalizeCardSourceType(raw);
  if (SOURCE_TYPES.includes(/** @type {typeof SOURCE_TYPES[number]} */ (s))) return s;
  const colon = s.indexOf(":");
  return colon > 0 ? s.slice(colon + 1) : s;
}

/**
 * 非 Discord 网关采集的卡片（外部 API / Telegram / X / YouTube / 手动等）允许删除。
 * @param {Record<string, unknown> | null | undefined} row
 */
export function isExternallySourcedCard(row) {
  if (!row || typeof row !== "object") return false;
  const sourceType = normalizeCardSourceType(row.source_type ?? row.sourceType ?? "discord");
  return resolveSourcePlatform(sourceType) !== "discord";
}

/**
 * 复合来源的项目段；无冒号则空串。
 * @param {unknown} raw
 */
export function resolveSourceProject(raw) {
  const s = normalizeCardSourceType(raw);
  const colon = s.indexOf(":");
  return colon > 0 ? s.slice(0, colon) : "";
}

/**
 * 归档卡片来源日志（排查用：频道 / YouTube / API 等）。
 * @param {ReturnType<typeof archiveCardToClient>} card
 * @param {{
 *   sourceType: string,
 *   channelId: string,
 *   guildId?: string,
 *   sourceRef?: string,
 *   messageId?: string,
 *   symbol?: string,
 *   assetClass?: string,
 *   verifyMode?: string,
 *   source?: string,
 *   note?: string,
 * }} meta
 */
export function formatCardSourceLog(card, meta) {
  const uid = card?.uid || (card?.id != null ? `#${card.id}` : "?");
  const sourceType = String(meta.sourceType || card?.sourceType || "?").toLowerCase();
  const channelId = String(meta.channelId || card?.channelId || "").trim();
  const channelName =
    String(card?.channelName || "").trim() || resolveCardChannelName(channelId, null) || "";
  const sourceRef = String(meta.sourceRef || card?.sourceRef || "").trim();
  const guildId = String(meta.guildId || "").trim();
  const messageId = String(meta.messageId || card?.messageId || "").trim();
  const symbol = String(meta.symbol || card?.symbol || "").trim();
  const assetClass = String(meta.assetClass || card?.assetClass || "").trim();
  const verifyMode = String(meta.verifyMode || card?.verifyMode || "").trim();
  const pipeline = String(meta.source || card?.source || "").trim();
  const note = String(meta.note || card?.note || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

  /** @type {string[]} */
  const parts = [`卡片归档 ${uid}`, `sourceType=${sourceType}`];

  if (resolveSourcePlatform(sourceType) === "discord") {
    parts.push(
      channelName ? `discord频道=${channelName}(${channelId || "?"})` : `discord频道Id=${channelId || "?"}`
    );
    if (guildId) parts.push(`guildId=${guildId}`);
  } else if (resolveSourcePlatform(sourceType) === "youtube") {
    parts.push(`youtube=${sourceRef || channelId || "?"}`);
    if (channelId && channelId !== "youtube" && channelId !== sourceRef) {
      parts.push(`channelId=${channelId}${channelName ? `(${channelName})` : ""}`);
    }
  } else if (resolveSourcePlatform(sourceType) === "telegram") {
    const project = resolveSourceProject(sourceType);
    parts.push(
      project
        ? `telegram项目=${project}`
        : channelName
          ? `telegram=${channelName}(${channelId || sourceRef || "?"})`
          : `telegram=${sourceRef || channelId || "?"}`
    );
    if (channelName) parts.push(`channel=${channelName}(${channelId || "?"})`);
  } else if (resolveSourcePlatform(sourceType) === "x") {
    const project = resolveSourceProject(sourceType);
    parts.push(
      project
        ? `x项目=${project}`
        : channelName
          ? `x=${channelName}(${channelId || sourceRef || "?"})`
          : `x=${sourceRef || channelId || "?"}`
    );
    if (channelName) parts.push(`channel=${channelName}(${channelId || "?"})`);
  } else if (sourceType === "api" || resolveSourcePlatform(sourceType) === "api") {
    parts.push(`api来源=${sourceRef || channelId || "external"}`);
    if (channelId) parts.push(`channelId=${channelId}`);
  } else if (sourceType === "manual" || resolveSourcePlatform(sourceType) === "manual") {
    parts.push(`manual=${sourceRef || channelId || "ui"}`);
  } else {
    if (channelId) parts.push(`channelId=${channelId}${channelName ? `(${channelName})` : ""}`);
    if (sourceRef) parts.push(`sourceRef=${sourceRef}`);
  }

  if (messageId) parts.push(`messageId=${messageId}`);
  if (symbol) parts.push(`symbol=${symbol}`);
  if (assetClass) parts.push(`asset=${assetClass}`);
  if (verifyMode) parts.push(`verify=${verifyMode}`);
  if (pipeline) parts.push(`pipeline=${pipeline}`);
  if (note) parts.push(`note=${note}`);

  return parts.join(" ");
}

/**
 * 卡片来源追溯（仅写日志，勿发到 Telegram 群）。
 * @param {ReturnType<typeof archiveCardToClient> | Record<string, unknown> | null | undefined} card
 */
export function formatTelegramCardSourceTrace(card) {
  if (!card || typeof card !== "object") return "";
  const sourceType = normalizeCardSourceType(card.sourceType ?? card.source_type ?? "api");
  const platform = resolveSourcePlatform(sourceType);
  const project = resolveSourceProject(sourceType);
  const sourceRef = String(card.sourceRef ?? card.source_ref ?? "").trim();
  const channelId = String(card.channelId ?? card.channel_id ?? "").trim();
  const channelName =
    String(card.channelName ?? card.channel_name ?? "").trim() ||
    resolveCardChannelName(channelId, null);
  const uid =
    card.uid != null && String(card.uid).trim()
      ? String(card.uid).trim()
      : card.id != null
        ? `#${card.id}`
        : "";

  /** @type {string[]} */
  const parts = [];

  if (project) parts.push(`项目=${project}`);

  if (platform === "api") {
    parts.push("API");
    if (sourceRef) parts.push(`ref=${sourceRef}`);
    if (channelName && channelId && channelId !== "api") {
      parts.push(`频道=${channelName}(${channelId})`);
    } else if (channelName) {
      parts.push(`频道=${channelName}`);
    } else if (channelId && channelId !== "api") {
      parts.push(`channelId=${channelId}`);
    }
  } else if (platform === "telegram") {
    parts.push("Telegram");
    if (channelName) parts.push(`群=${channelName}`);
    if (channelId) parts.push(`chat=${channelId}`);
    if (sourceRef) parts.push(`ref=${sourceRef}`);
  } else {
    parts.push(`source=${sourceType}`);
    if (sourceRef) parts.push(`ref=${sourceRef}`);
    if (channelName || channelId) {
      parts.push(
        channelName && channelId
          ? `频道=${channelName}(${channelId})`
          : channelName || `channelId=${channelId}`
      );
    }
  }

  if (uid) parts.push(`卡片${uid}`);

  return parts.length ? parts.join(" · ") : "";
}

/**
 * 经开放 API 归档且需推 Telegram 的来源平台。
 * @param {unknown} sourceType
 */
export function shouldPushArchivedCardToTelegram(sourceType) {
  const platform = resolveSourcePlatform(sourceType);
  return platform === "telegram" || platform === "api";
}

/**
 * @param {ReturnType<typeof import("./store.js").openStore>} store
 * @param {ReturnType<typeof import("./logger.js").createLogger>} log
 * @param {(channel: string, payload: Record<string, unknown>) => void} [broadcast]
 * @param {{ cardSink?: ReturnType<typeof import("./card-external-sink.js").createCardExternalSink>, communityFeed?: ReturnType<typeof import("./community-feed-service.js").createCommunityFeedService>, telegram?: ReturnType<typeof import("./discord-signal-telegram.js").createDiscordSignalTelegramPush>, bitgetOrder?: ReturnType<typeof import("./bitget-order-service.js").createBitgetOrderService>, weexOrder?: ReturnType<typeof import("./weex-order-service.js").createWeexOrderService> }} [deps]
 */
export function createCardArchiveService(store, log, broadcast, deps = {}) {
  const cardSink = deps.cardSink ?? null;
  const communityFeed = deps.communityFeed ?? null;
  const telegram = deps.telegram ?? null;
  const kolvipTop10Telegram = createKolvipTop10CardTelegramPush(log);
  const bitgetOrder = deps.bitgetOrder ?? null;
  const weexOrder = deps.weexOrder ?? null;

  /**
   * channel_profiles.send 白名单 → python-ai-operate CDP（与 Telegram 群推送独立）。
   * @param {ReturnType<typeof archiveCardToClient>} clientCard
   * @param {{ publishEvent?: string, narrativeOverride?: string, ingestSourceRef?: string }} [opts]
   */
  function maybeNotifyTradeSignalCdp(clientCard, opts = {}) {
    const channelId = String(clientCard?.channelId ?? "").trim();
    const cardId = extractSignalCardRowId(clientCard?.id);
    const ingestRef = opts.ingestSourceRef ? String(opts.ingestSourceRef) : "";
    if (isCdpSendChannel(channelId)) {
      log.info(
        formatSendCdpLog("cdp_invoke", {
          cardId: cardId ?? "?",
          channelId,
          channelName: String(clientCard?.channelName ?? ""),
          symbol: String(clientCard?.symbol ?? ""),
          sourceRef: ingestRef || String(clientCard?.sourceRef ?? ""),
          event: String(opts.publishEvent || "entry").trim() || "entry",
        }),
      );
    }
    const text =
      String(opts.narrativeOverride ?? "").trim() ||
      pickCardSinkText(clientCard) ||
      formatCardAsChannelMessage(clientCard);
    const publishEvent = String(opts.publishEvent || "entry").trim() || "entry";
    notifyTradeSignalAiPublish(clientCard, {
      event: publishEvent,
      log,
      narrativeOverride: text,
      ingestSourceRef: opts.ingestSourceRef,
    });
    notifyKolvipOperateCdpPublish(clientCard, {
      event: publishEvent,
      log,
      bodyText: text,
    });
  }

  /**
   * channel_profiles 内交易群卡片 → OI 胜率库（分批 TP / Runner 回溯）。
   * @param {ReturnType<typeof archiveCardToClient>} clientCard
   */
  function maybeRecordTelegramCardAlertStats(clientCard) {
    if (resolveSourcePlatform(clientCard?.sourceType) !== "telegram") return;
    void recordTelegramCardAlertStats(clientCard).catch((e) => {
      log.warn(`TG交易卡胜率登记未捕获异常: ${String(/** @type {Error} */ (e).message ?? e)}`);
    });
  }

  /**
   * channel_profiles.placeAnOrder 白名单的 Telegram 卡片 → 按 Debug 勾选平台自动开单（须含止盈止损）。
   * 仅在 send 里、或不在 placeAnOrder 里的群不会下单。
   * @param {ReturnType<typeof archiveCardToClient>} clientCard
   * @param {ReturnType<typeof normalizeExecution>} executionJson
   * @param {Record<string, unknown>} parsedJson
   * @param {{ tradePlatforms?: { bitget?: boolean; weex?: boolean } }} [opts]
   */
  async function maybeAutoTradeTelegramCard(clientCard, executionJson, parsedJson, opts = {}) {
    const channelId = String(clientCard?.channelId ?? "").trim();
    if (resolveSourcePlatform(clientCard?.sourceType) !== "telegram") return {};
    if (!isTelegramAutoTradeChannel(channelId) || !isAutoTradeChannel(channelId)) return {};

    const cardId = extractSignalCardRowId(clientCard.id);
    if (!cardId) return {};

    const symbol = String(clientCard.symbol ?? executionJson.symbol ?? "").trim();
    if (isAutoTradeExcludedMajorSymbol(symbol)) {
      log.info(`Telegram 自动交易跳过主流币 symbol=${symbol} card=#${cardId}`);
      return {
        bitget: { skipped: "major_symbol_excluded", symbol },
        weex: { skipped: "major_symbol_excluded", symbol },
      };
    }

    let execution = normalizeExecution(executionJson, parsedJson);
    /** @type {Record<string, unknown>} */
    const parsedForTrade = { ...(parsedJson && typeof parsedJson === "object" ? parsedJson : {}) };
    const rawBody = String(clientCard?.rawContent ?? clientCard?.body ?? "").trim();
    if (rawBody && !String(parsedForTrade.rawContent ?? parsedForTrade.body ?? "").trim()) {
      parsedForTrade.rawContent = rawBody;
    }
    const prepared = await prepareAutoTradeForOrder(parsedForTrade, execution, symbol);
    execution = prepared.execution;
    const parsed = prepared.parsed;
    const tradeSymbol = String(parsed.symbol || execution.symbol || symbol || "").trim();
    const tradeDir = String(parsed.direction || execution.direction || "").trim();

    if (!tradeSymbol || isPlaceholderTradeSymbol(tradeSymbol) || !tradeDir) {
      log.info(
        `Telegram 自动交易等待补全 card=#${cardId} symbol=${tradeSymbol || "待补充"} direction=${tradeDir || "待补充"}`
      );
      return {
        bitget: { skipped: "incomplete_signal", symbol: tradeSymbol },
        weex: { skipped: "incomplete_signal", symbol: tradeSymbol },
      };
    }
    if (isAutoTradeExcludedMajorSymbol(tradeSymbol)) {
      log.info(`Telegram 自动交易跳过主流币 symbol=${tradeSymbol} card=#${cardId}`);
      return {
        bitget: { skipped: "major_symbol_excluded", symbol: tradeSymbol },
        weex: { skipped: "major_symbol_excluded", symbol: tradeSymbol },
      };
    }

    if (!telegramTradeRequiresStopLoss(execution)) {
      log.warn(
        `Telegram 自动交易跳过 card=#${cardId} channel=${channelId}：必须挂止损（默认 ${TELEGRAM_TRADE_INITIAL_SL_PCT}%）；无法补全入场价或方向`
      );
      return { bitget: { skipped: "missing_stop_loss" }, weex: { skipped: "missing_stop_loss" } };
    }

    /** @type {Record<string, unknown>} */
    const results = {};
    const ingestSource = String(opts.ingestSource ?? clientCard?.source ?? "").trim();
    const tradeOpts = { tradePlatforms: opts.tradePlatforms, source: ingestSource };

    if (bitgetOrder && shouldPushToTradePlatform("bitget", channelId, tradeOpts)) {
      try {
        results.bitget = await bitgetOrder.onSignalCardCreated({
          cardId,
          channelId,
          parsed,
          executionJson: execution,
          symbol: tradeSymbol,
          channelName: String(clientCard.channelName ?? ""),
        });
        log.info(
          `Telegram Bitget 开单 card=#${cardId} symbol=${tradeSymbol} channel=${channelId} result=${JSON.stringify(results.bitget)?.slice(0, 200)}`
        );
      } catch (e) {
        const errMsg = String(/** @type {Error} */ (e).message ?? e);
        log.warn(`Telegram Bitget 自动下单异常 card=#${cardId}: ${errMsg}`);
        results.bitget = { failed: true, reason: "exception", error: errMsg };
        await persistTelegramAutoTradeFailure(store, {
          cardId,
          channelId,
          channelName: String(clientCard.channelName ?? ""),
          symbol: tradeSymbol,
          direction: tradeDir,
          parsed,
          exchange: "bitget",
          error: errMsg,
        });
      }
    } else if (bitgetOrder && !shouldPushToTradePlatform("bitget", channelId, tradeOpts)) {
      results.bitget = { skipped: "platform_toggle_off", platform: "bitget" };
    }

    if (weexOrder && shouldPushToTradePlatform("weex", channelId, tradeOpts)) {
      try {
        results.weex = await weexOrder.onSignalCardCreated({
          cardId,
          channelId,
          parsed,
          executionJson: execution,
          symbol: tradeSymbol,
          channelName: String(clientCard.channelName ?? ""),
        });
        log.info(
          `Telegram WEEX 开单 card=#${cardId} symbol=${tradeSymbol} channel=${channelId} result=${JSON.stringify(results.weex)?.slice(0, 200)}`
        );
      } catch (e) {
        const errMsg = String(/** @type {Error} */ (e).message ?? e);
        log.warn(`Telegram WEEX 自动下单异常 card=#${cardId}: ${errMsg}`);
        results.weex = { failed: true, reason: "exception", error: errMsg };
        await persistTelegramAutoTradeFailure(store, {
          cardId,
          channelId,
          channelName: String(clientCard.channelName ?? ""),
          symbol: tradeSymbol,
          direction: tradeDir,
          parsed,
          exchange: "weex",
          error: errMsg,
        });
      }
    } else if (weexOrder && !shouldPushToTradePlatform("weex", channelId, tradeOpts)) {
      results.weex = { skipped: "platform_toggle_off", platform: "weex" };
    }

    return results;
  }

  /**
   * placeAnOrder 群：先 await Bitget/WEEX 下单，再按 send 白名单决定是否 CDP（避免 CDP 占用浏览器导致下单失败）。
   * @param {ReturnType<typeof archiveCardToClient>} clientCard
   * @param {ReturnType<typeof normalizeExecution>} executionJson
   * @param {Record<string, unknown>} parsedJson
   * @param {{ tradePlatforms?: { bitget?: boolean; weex?: boolean }, publishEvent?: string, ingestSourceRef?: string }} [opts]
   */
  async function runTelegramAutoTradeThenCdp(clientCard, executionJson, parsedJson, opts = {}) {
    const channelId = String(clientCard?.channelId ?? "").trim();
    const ingestSource = String(
      opts.ingestSource ?? clientCard?.source ?? opts.ingestSourceRef ?? ""
    ).trim();
    if (ingestSource && isHistoricalIngestSourceNoAutotrade(ingestSource)) {
      log.info(
        `Telegram 回溯建卡跳过自动开单/CDP source=${ingestSource} channel=${channelId} card=#${extractSignalCardRowId(clientCard?.id) ?? "?"}`
      );
      return;
    }
    if (!isTelegramAutoTradeChannel(channelId)) return;
    const cardId = extractSignalCardRowId(clientCard?.id);
    log.info(
      `Telegram 自动开单开始 card=#${cardId ?? "?"} channel=${channelId} symbol=${String(clientCard?.symbol ?? "")}`
    );
    try {
      await maybeAutoTradeTelegramCard(clientCard, executionJson, parsedJson, opts);
    } catch (e) {
      log.warn(
        `Telegram 自动开单异常 card=#${cardId ?? "?"}: ${String(/** @type {Error} */ (e).message ?? e)}`
      );
    }
    maybeNotifyTradeSignalCdp(clientCard, {
      publishEvent: opts.publishEvent ?? "entry",
      ingestSourceRef: opts.ingestSourceRef,
    });
  }

  /**
   * 经开放 API 归档的卡片（API / Telegram 等）→ 推送到 TELEGRAM_PUSH_CHAT_ID（不含追溯行，追溯仅日志）。
   * @param {ReturnType<typeof archiveCardToClient>} clientCard
   * @param {{ publishEvent?: string, ingestSourceRef?: string }} [opts]
   */
  async function pushArchivedCardToTelegram(clientCard, opts = {}) {
    const channelId = String(clientCard.channelId ?? "").trim();
    const channelName = resolveCardChannelName(channelId, clientCard.channelName);
    const cardId = extractSignalCardRowId(clientCard.id);
    const ingestRef = opts.ingestSourceRef ? String(opts.ingestSourceRef) : "";
    const publishEvent = String(opts.publishEvent || "entry").trim() || "entry";
    const pipelineBase = {
      cardId: cardId ?? "?",
      channelId,
      channelName,
      symbol: String(clientCard.symbol ?? ""),
      sourceRef: ingestRef || String(clientCard.sourceRef ?? ""),
      event: publishEvent,
    };
    log.info(formatPipelineLog("tg_push_start", pipelineBase));

    if (!telegram?.enabled) {
      log.info(
        formatPipelineLog("tg_push_skip", {
          ...pipelineBase,
          reason: "telegram_disabled",
          detail: "未配置 TELEGRAM_PUSH_CHAT_ID 或 TELEGRAM_SEND_URL",
        }),
      );
      return { skipped: "telegram_disabled" };
    }
    const sourceType = normalizeCardSourceType(clientCard.sourceType);
    if (!shouldPushArchivedCardToTelegram(sourceType)) {
      log.info(
        formatPipelineLog("tg_push_skip", {
          ...pipelineBase,
          reason: "not_pushable_source",
          detail: `sourceType=${sourceType}`,
        }),
      );
      return { skipped: "not_pushable_source" };
    }

    const platform = resolveSourcePlatform(sourceType);
    let text = pickCardSinkText(clientCard) || formatCardAsChannelMessage(clientCard);
    if (platform === "telegram") {
      text = preferSingleLanguageSignalText(text, "zh");
      text = sanitizeTelegramPushText(text);
    }
    if (!String(text ?? "").trim()) {
      log.info(
        formatPipelineLog("tg_push_skip", {
          ...pipelineBase,
          reason: "empty",
        }),
      );
      return { skipped: "empty" };
    }

    const trace = formatTelegramCardSourceTrace(clientCard);
    const bodyText = String(text).trim();

    const skipChannelLabel =
      platform === "api" &&
      (!channelId || channelId === "api" || CARD_FEED_PLACEHOLDER_IDS.has(channelId));

    const messageRef = resolveTelegramMessageRef(clientCard, opts.ingestSourceRef);
    const bypass = isTelegramPushBypassMessage(bodyText, text, clientCard.rawContent);
    const dedupInput = {
      channelId,
      symbol: String(clientCard.symbol ?? "").trim(),
      bodyText,
      cardId: cardId ?? null,
      messageRef,
    };
    if (shouldSkipTelegramCardPushDuplicate(dedupInput)) {
      log.info(
        formatPipelineLog("tg_push_skip", {
          ...pipelineBase,
          messageRef: messageRef || "?",
          reason: "duplicate_message",
        }),
      );
      return { skipped: "duplicate_message" };
    }

    const ingestSource = String(opts.ingestSource ?? clientCard.source ?? "").trim();
    const pushBlock = evaluateTelegramPushBlock({
      source: ingestSource,
      card: clientCard,
      row: clientCard,
      signalAt: clientCard.signalAt ?? clientCard.signal_at,
      createdAt: clientCard.createdAt ?? clientCard.created_at,
    });
    if (pushBlock.blocked) {
      log.info(
        formatPipelineLog("tg_push_skip", {
          ...pipelineBase,
          messageRef: messageRef || "?",
          reason: pushBlock.reason ?? "push_guard",
          detail: ingestSource ? `source=${ingestSource}` : undefined,
        }),
      );
      return { skipped: pushBlock.reason ?? "push_guard" };
    }
    if (
      !bypass &&
      publishEvent === "update" &&
      !config.telegramPushOnCardUpdate &&
      clientCard.telegramSentAt &&
      !messageRef
    ) {
      log.info(
        formatPipelineLog("tg_push_skip", {
          ...pipelineBase,
          reason: "update_skipped",
          detail: "合并更新且无法识别新 TG 消息 id",
        }),
      );
      return { skipped: "update_skipped" };
    }
    if (bypass) {
      log.info(
        formatPipelineLog("tg_push_bypass", {
          ...pipelineBase,
          reason: "测试标记跳过去重",
        }),
      );
    }

    let claimed = false;
    const firstTelegramPush = !clientCard.telegramSentAt;
    if (cardId && store.claimSignalCardTelegramSend && firstTelegramPush) {
      claimed = await store.claimSignalCardTelegramSend(cardId);
      if (!claimed) {
        log.info(
          formatPipelineLog("tg_push_skip", {
            ...pipelineBase,
            reason: "already_sent",
            detail: "claim 失败，其它流程已推送",
          }),
        );
        return { skipped: "already_sent" };
      }
    } else if (cardId && clientCard.telegramSentAt && !messageRef) {
      log.info(
        formatPipelineLog("tg_push_skip", {
          ...pipelineBase,
          messageRef: messageRef || "?",
          reason: "already_sent",
          detail: "已推送且无新 TG 消息 ref",
        }),
      );
      return { skipped: "already_sent" };
    }

    try {
      log.info(
        formatPipelineLog("tg_send", {
          ...pipelineBase,
          messageRef: messageRef || "?",
          chatId: config.telegramPushChatId,
        }),
      );
      await telegram.send(bodyText, {
        channelId,
        channelName,
        cardId: cardId ?? undefined,
        skipChannelLabel,
      });
      await mirrorKolvipTop10SignalCardTelegram(log, kolvipTop10Telegram, channelId, bodyText, {
        channelId,
        channelName,
        cardId: cardId ?? undefined,
        skipChannelLabel,
      });
      markTelegramCardPushSent(dedupInput);
      if (cardId && !claimed && store.markSignalCardTelegramSent) {
        await store.markSignalCardTelegramSent(cardId);
      }
      log.info(
        formatPipelineLog("tg_push_ok", {
          ...pipelineBase,
          messageRef: messageRef || "?",
          chatId: config.telegramPushChatId,
          detail: trace || undefined,
        }),
      );
      return { ok: true };
    } catch (e) {
      if (claimed && cardId && store.releaseSignalCardTelegramSend) {
        await store.releaseSignalCardTelegramSend(cardId);
      }
      const errMsg = String(/** @type {Error} */ (e).message ?? e);
      log.warn(
        formatPipelineLog("tg_push_fail", {
          ...pipelineBase,
          messageRef: messageRef || "?",
          chatId: config.telegramPushChatId,
          reason: errMsg,
        }),
      );
      return { error: errMsg };
    }
  }

  /**
   * API/归档卡片写入对应频道时间线（按 signalAt/当前时间排序为最新）。
   * 频道不存在时自动创建虚拟服务器/频道（Telegram 等）。
   * @param {ReturnType<typeof archiveCardToClient>} clientCard
   * @param {{ force?: boolean }} [opts]
   */
  async function publishCardToChannelFeed(clientCard, opts = {}) {
    if (!config.cardApiInjectChannelMessage && !opts.force) {
      log.info("卡片→频道消息 跳过: CARD_API_INJECT_CHANNEL_MESSAGE=0");
      return { skipped: "disabled" };
    }
    const channelId = String(clientCard.channelId ?? "").trim();
    const sourceType = String(clientCard.sourceType ?? "api").trim().toLowerCase();
    const symbol = String(clientCard.symbol ?? "").trim();
    const cardUid = clientCard.uid || (clientCard.id != null ? `#${clientCard.id}` : "?");

    log.info(
      `收到卡片消息 ${cardUid} source=${sourceType} channelId=${channelId} symbol=${symbol || "-"} name=${String(clientCard.channelName ?? "").trim() || "-"}`
    );

    if (!isCardFeedChannelId(channelId)) {
      log.info(`卡片→频道消息 跳过: channelId=${channelId || "?"} 非可注入频道`);
      return { skipped: "not_feed_channel" };
    }

    let meta = store.getChannelMeta ? await store.getChannelMeta(channelId) : null;
    const knownBefore = Boolean(meta) || isSignalChannel(channelId);
    let channelCreated = false;
    let guildCreated = false;

    const channelName =
      String(clientCard.channelName ?? meta?.name ?? "").trim() ||
      resolveCardChannelName(channelId, null);

    if (!knownBefore) {
      let guildId = String(clientCard.guildId ?? meta?.guild_id ?? meta?.guildId ?? "").trim();
      let guildName = "";

      if (!guildId) {
        const virtual = resolveVirtualGuildForCardSource(sourceType);
        if (virtual) {
          guildId = virtual.guildId;
          guildName = virtual.guildName;
        }
      }

      if (guildId && guildName && store.upsertDiscordGuildsBatch) {
        const gn = await store.upsertDiscordGuildsBatch([{ guildId, name: guildName }]);
        if (gn > 0) {
          guildCreated = true;
          log.info(`卡片→创建服务器 ${guildName}(${guildId})`);
          broadcast?.("meta", { kind: "guilds_updated", count: gn });
        }
      }

      if (store.upsertDiscordChannelsBatch) {
        await store.upsertDiscordChannelsBatch([
          {
            channelId,
            guildId,
            name: channelName,
            type: 0,
          },
        ]);
        channelCreated = true;
        log.info(
          `卡片→创建频道 ${channelName}(${channelId}) guild=${guildId || "(空)"} source=${sourceType}`
        );
        if (guildId) {
          broadcast?.("meta", { kind: "channels_updated", guildId, count: 1 });
        }
      }

      meta = store.getChannelMeta ? await store.getChannelMeta(channelId) : null;
    } else {
      log.info(`卡片→频道已存在 ${channelName}(${channelId})`);
    }

    const guildId = String(
      clientCard.guildId ?? meta?.guild_id ?? meta?.guildId ?? ""
    ).trim();
    const signalIso = clientCard.signalAt || new Date().toISOString();
    const createdAtMs = Date.parse(String(signalIso)) || Date.now();
    const content = formatCardAsChannelMessage(clientCard);
    const messageId = `card-api-${clientCard.id ?? clientCard.uid ?? Date.now()}`;

    const row = {
      messageId,
      guildId,
      guildName: null,
      channelId,
      channelName,
      authorId: "card-api",
      authorUsername: "CardAPI",
      authorGlobalName: "卡片 API",
      authorAvatar: String(clientCard.channelAvatar ?? "").trim() || null,
      content,
      eventType: "MESSAGE_CREATE",
      source: "card_api",
      createdAtMs,
      receivedAt: new Date().toISOString(),
      rawJson: {
        cardApi: true,
        cardId: clientCard.id ?? null,
        cardUid: clientCard.uid ?? null,
        symbol: clientCard.symbol ?? null,
      },
    };

    if (store.insertDiscordMessagesBatch) {
      await store.insertDiscordMessagesBatch([row]);
    }

    broadcast?.("message", {
      kind: "discord_message_batch",
      debugMode: isDebugMode(),
      count: 1,
      source: "card_api",
      rows: [
        messageRowToClientForPush({
          message_id: row.messageId,
          guild_id: row.guildId,
          guild_name: row.guildName,
          channel_id: row.channelId,
          channel_name: row.channelName,
          author_id: row.authorId,
          author_username: row.authorUsername,
          author_global_name: row.authorGlobalName,
          author_avatar: row.authorAvatar,
          content: row.content,
          event_type: row.eventType,
          source: row.source,
          created_at_ms: row.createdAtMs,
          raw_json: row.rawJson,
        }),
      ],
      channels: [
        {
          channelId,
          guildId,
          name: channelName,
          lastMessagePreview: messageContentPreview(row),
          lastMessageAtMs: createdAtMs,
        },
      ],
    });

    // 与自动建卡一致，方便 Show 信号栏 upsert
    broadcast?.("meta", { kind: "signal_card_created", card: clientCard, source: "card_api" });
    log.info(
      `卡片→写入频道消息 ok channel=${channelName}(${channelId}) msg=${messageId} createdChannel=${channelCreated} createdGuild=${guildCreated} preview=${content.slice(0, 80)}`
    );
    return {
      ok: true,
      messageId,
      channelId,
      createdAtMs,
      channelCreated,
      guildCreated,
      channelExisted: !channelCreated,
    };
  }

  /**
   * @param {{
   *   messageId?: string,
   *   channelId?: string,
   *   guildId?: string,
   *   sourceType: string,
   *   sourceRef?: string,
   *   rawContent?: string,
   *   parsedJson?: unknown,
   *   cardsByStyle?: Record<string, string>,
   *   execution?: unknown,
   *   executionJson?: unknown,
   *   cardFields?: unknown,
   *   symbol?: string,
   *   status?: string,
   *   note?: string | null,
   *   signalAt?: string | null,
   *   source?: string,
   *   injectChannelMessage?: boolean,
   *   channelName?: string,
   *   channelAvatar?: string,
   *   images?: string[],
   * }} input
   */
  function archiveContentUnchanged(prevRow, next) {
    if (!prevRow) return false;
    const prevRaw = String(prevRow.rawContent ?? prevRow.raw_content ?? "").trim();
    const nextRaw = String(next.rawContent ?? "").trim();
    if (prevRaw !== nextRaw) return false;
    const prevSym = String(prevRow.symbol ?? "").trim().toUpperCase();
    const nextSym = String(next.symbol ?? "").trim().toUpperCase();
    if (prevSym && nextSym && prevSym !== nextSym) return false;
    const norm = (v) => { try { return JSON.stringify(v ?? null); } catch { return String(v); } };
    if (norm(prevRow.executionJson ?? prevRow.execution_json) !== norm(next.executionJson)) return false;
    if (norm(prevRow.parsedJson ?? prevRow.parsed_json) !== norm(next.parsedJson)) return false;
    const stripIdField = (fields) => {
      if (!fields || typeof fields !== "object") return fields ?? null;
      const f = { ...fields };
      if (Array.isArray(f.fields)) {
        f.fields = f.fields.filter((x) => !(x && typeof x === "object" && String(x.name) === "标识"));
      }
      if (f.footer && typeof f.footer === "object") {
        const footer = { ...f.footer };
        const t = String(footer.text ?? "");
        footer.text = t.replace(/\s*·?\s*SC-\d+/g, "").replace(/^SC-\d+$/, "").trim();
        f.footer = footer;
      }
      return f;
    };
    const prevFields = prevRow.cardFieldsJson ?? prevRow.card_fields_json;
    if (norm(stripIdField(prevFields)) !== norm(stripIdField(next.cardFieldsJson))) return false;
    return true;
  }

  function cardFieldsHasUid(cardFields, cardId) {
    const uid = formatCardUid(cardId);
    if (!uid || !cardFields || typeof cardFields !== "object") return false;
    const fields = Array.isArray(cardFields.fields) ? cardFields.fields : [];
    return fields.some((f) => f && typeof f === "object" && String(f.name) === "标识" && String(f.value ?? "").includes(uid));
  }

  async function archiveCard(input) {
    const sourceType = normalizeCardSourceType(input.sourceType ?? "api");
    if (!isValidCardSourceType(sourceType)) {
      throw new Error(`invalid sourceType: ${sourceType}`);
    }
    const sourceProject = resolveSourceProject(sourceType);

    const execution = normalizeExecution(input.execution ?? input.executionJson ?? input, input.parsedJson);
    const symbol = normalizeSymbol(input.symbol ?? execution.symbol ?? extractSymbolFromPayload(input.parsedJson, execution));
    if (symbol) execution.symbol = symbol.replace("USDT", "");
    const parsedExitPlan =
      input.parsedJson &&
      typeof input.parsedJson === "object" &&
      !Array.isArray(input.parsedJson) &&
      input.parsedJson.exitPlan &&
      typeof input.parsedJson.exitPlan === "object"
        ? input.parsedJson.exitPlan
        : null;
    if (parsedExitPlan && execution.planned) {
      execution.planned.exitPlan = parsedExitPlan;
    }

    const rawContent = String(input.rawContent ?? "").trim();
    const channelNameIn = String(input.channelName ?? "").trim();
    const channelAvatarIn = String(input.channelAvatar ?? "").trim();
    const imagesIn = Array.isArray(input.images)
      ? input.images.map((x) => String(x ?? "").trim()).filter(Boolean)
      : [];
    const prevParsed =
      input.parsedJson && typeof input.parsedJson === "object" && !Array.isArray(input.parsedJson)
        ? /** @type {Record<string, unknown>} */ (input.parsedJson)
        : {};
    const parsedJson = {
      ...prevParsed,
      ...(channelNameIn ? { channelName: channelNameIn } : {}),
      ...(channelAvatarIn ? { channelAvatar: channelAvatarIn } : {}),
      ...(imagesIn.length ? { images: imagesIn } : {}),
    };

    const cardFields =
      input.cardFields && typeof input.cardFields === "object"
        ? input.cardFields
        : buildCardFieldsFromExecution(execution, parsedJson, rawContent, {
            sourceType,
            sourceRef: input.sourceRef,
            note: input.note,
          });

    const messageId =
      String(input.messageId ?? "").trim() ||
      `${sourceType}-${input.sourceRef || Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    const channelId = String(input.channelId ?? input.sourceRef ?? sourceType).trim() || sourceType;
    const textHash = signalTextHash(rawContent || JSON.stringify(cardFields));
    const assetClass =
      input.assetClass === "stock" ||
      input.assetClass === "crypto" ||
      input.assetClass === "alpha"
        ? input.assetClass
        : detectAssetClass(symbol, parsedJson, execution, rawContent);
    const verifyMode = resolveVerifyMode(assetClass, input.verifyMode);
    const signalAtIso = input.signalAt ?? new Date().toISOString();
    const authorKey = resolveAuthorKey({
      parsedJson,
      note: input.note,
      sender: parsedJson.sender,
    });
    if (authorKey) parsedJson.authorKey = authorKey;

    // existing messageId: skip unchanged UPDATE to avoid SC marker thrash
    if (typeof store.getSignalCardByMessageId === "function") {
      const existingByMsg = await store.getSignalCardByMessageId(messageId);
      if (existingByMsg) {
        const existId = extractSignalCardRowId(existingByMsg.id ?? existingByMsg.ID);
        if (existId) {
          const stampedExistingFields = stampCardFieldsUid(cardFields, existId);
          const unchanged = archiveContentUnchanged(existingByMsg, {
            rawContent: rawContent || String(cardFields.title ?? "归档卡片"),
            parsedJson,
            executionJson: execution,
            cardFieldsJson: stampedExistingFields,
            symbol,
          });
          const hasUid = cardFieldsHasUid(
            existingByMsg.cardFieldsJson ?? existingByMsg.card_fields_json,
            existId
          );
          if (unchanged && hasUid) {
            const clientCard = archiveCardToClient(existingByMsg);
            log.info("归档跳过无变更 #" + existId + " channel=" + channelId + " message=" + messageId);
            return Object.assign(clientCard, { channelMessage: null, skippedUnchanged: true });
          }
          // 有变更：继续走后续 insert/merge；ON DUPLICATE 已保留 card_fields_json 标识
        }
      }
    }

    if (symbol && authorKey) {
      const signalAtMs = new Date(signalAtIso).getTime();
      const mergeTarget = await findMergeTargetCard(store, {
        channelId,
        symbol,
        authorKey,
        direction: String(execution.direction ?? parsedJson.direction ?? ""),
        signalAtMs,
        withinMs:
          Number(input.mergeWindowMs) > 0
            ? Number(input.mergeWindowMs)
            : String(input.note ?? "").includes("#prom")
              ? 10 * 60 * 1000
              : undefined,
      });
      if (mergeTarget) {
        const openId = extractSignalCardRowId(mergeTarget.id ?? mergeTarget.ID);
        if (openId) {
          const patch = buildSignalCardMergePatch({
            prevRow: mergeTarget,
            parsedJson,
            executionJson: execution,
            rawContent: rawContent || String(cardFields.title ?? "归档卡片"),
            signalAt: signalAtIso,
            authorKey,
          });
          const mergedParsed = /** @type {Record<string, unknown>} */ (patch.parsedJson);
          const mergedExecution = patch.executionJson;
          const mergedRaw = patch.rawContent;
          const mergedFields = buildCardFieldsFromExecution(mergedExecution, mergedParsed, mergedRaw, {
            sourceType,
            sourceRef: input.sourceRef,
            note: input.note,
          });
          const mergedStyles = stampCardsByStyle(
            input.cardsByStyle ?? { archive: mergedRaw || String(mergedFields.title ?? "") },
            openId
          );
          const stampedFields = stampCardFieldsUid(mergedFields, openId);
          const updated =
            (await store.updateSignalCard(openId, {
              parsedJson: mergedParsed,
              executionJson: mergedExecution,
              rawContent: mergedRaw,
              signalAt: patch.signalAt,
              symbol: patch.symbol || symbol,
              cardsByStyle: mergedStyles,
              cardFieldsJson: stampedFields,
            })) ?? mergeTarget;
          if (!updated) {
            throw new Error(`合并更新卡片失败 openId=${openId}`);
          }
          const clientCard = archiveCardToClient(updated);
          if (cardSink?.enabled) {
            const text = pickCardSinkText(clientCard);
            if (text) {
              try {
                await cardSink.publish(
                  buildCardSinkPayload({
                    text,
                    card: clientCard,
                    channelId: String(clientCard.channelId ?? ""),
                    channelName: String(clientCard.channelName ?? ""),
                    event: "updated",
                    parsed: mergedParsed,
                    execution: clientCard.execution,
                    embed: clientCard.cardFields,
                  })
                );
              } catch (e) {
                log.warn(`卡片外送异常: ${/** @type {Error} */ (e).message}`);
              }
            }
          }
          broadcast?.("meta", { kind: "signal_card_updated", card: clientCard });
          log.info(
            `归档雷同合并 → #${openId} channel=${channelId} symbol=${symbol} author=${authorKey}`
          );
          if (communityFeed?.publishCard) {
            try {
              const text =
                pickCardSinkText(clientCard) || formatCardAsChannelMessage(clientCard);
              await communityFeed.publishCard({
                text,
                channelId: String(clientCard.channelId ?? channelId),
                channelName: String(clientCard.channelName ?? ""),
                cardId: openId,
                symbol: String(clientCard.symbol ?? symbol ?? ""),
              });
            } catch (e) {
              log.warn(`社区消息频道(合并)失败: ${/** @type {Error} */ (e).message}`);
            }
          }
          const ingestRef = input.sourceRef ? String(input.sourceRef) : undefined;
          await pushArchivedCardToTelegram(clientCard, {
            publishEvent: "update",
            ingestSourceRef: ingestRef,
            ingestSource: String(input.source ?? clientCard.source ?? ""),
          });
          maybeRecordTelegramCardAlertStats(clientCard);
          await runTelegramAutoTradeThenCdp(clientCard, mergedExecution, mergedParsed, {
            tradePlatforms:
              input.tradePlatforms && typeof input.tradePlatforms === "object"
                ? /** @type {{ bitget?: boolean; weex?: boolean }} */ (input.tradePlatforms)
                : undefined,
            publishEvent: "update",
            ingestSourceRef: ingestRef,
            ingestSource: String(input.source ?? clientCard.source ?? ""),
          });
          return Object.assign(clientCard, { channelMessage: null, merged: true });
        }
      }
    }

    const row = await store.insertSignalCard({
      messageId,
      channelId,
      guildId: String(input.guildId ?? "").trim(),
      sourceTextHash: textHash,
      rawContent: rawContent || String(cardFields.title ?? "归档卡片"),
      parsedJson,
      cardsByStyle: input.cardsByStyle ?? { archive: rawContent || String(cardFields.title ?? "") },
      executionJson: execution,
      source: input.source ?? (sourceType === "manual" ? "manual" : "auto"),
      status: input.status ?? "active",
      note: input.note ?? null,
      sourceType,
      sourceRef: input.sourceRef ? String(input.sourceRef) : sourceProject || null,
      symbol,
      cardFieldsJson: cardFields,
      signalAt: signalAtIso,
      verifyMode,
      assetClass,
    });

    if (!row) {
      const offlineHint = store.offline
        ? "MySQL 未连接（collect:ui 离线模式），无法持久化卡片。请启动 MySQL 并重启 collect:ui。"
        : "insertSignalCard 返回空，建卡失败";
      throw new Error(offlineHint);
    }

    const cardId = extractSignalCardRowId(row?.id ?? row?.ID);
    let stampedRow = row;
    if (cardId) {
      const styles = stampCardsByStyle(
        input.cardsByStyle ?? { archive: rawContent || String(cardFields.title ?? "") },
        cardId
      );
      const fields = stampCardFieldsUid(cardFields, cardId);
      const prevFields = row.cardFieldsJson ?? row.card_fields_json;
      const prevStyles = row.cardsByStyle ?? row.cards_by_style;
      const norm = (v) => {
        try { return JSON.stringify(v ?? null); } catch { return String(v); }
      };
      if (norm(prevFields) !== norm(fields) || norm(prevStyles) !== norm(styles)) {
        stampedRow = (await store.updateSignalCard(cardId, {
          cardsByStyle: styles,
          cardFieldsJson: fields,
        })) ?? row;
      } else {
        stampedRow = row;
      }
    }

    const clientCard = archiveCardToClient(stampedRow);
    if (!clientCard?.id) {
      throw new Error("archiveCard: 建卡后无有效 id");
    }
    if (cardSink?.enabled) {
      const text = pickCardSinkText(clientCard);
      if (text) {
        try {
          await cardSink.publish(
            buildCardSinkPayload({
              text,
              card: clientCard,
              channelId: String(clientCard.channelId ?? ""),
              channelName: String(clientCard.channelName ?? ""),
              event: "archived",
              parsed:
                clientCard.parsedJson && typeof clientCard.parsedJson === "object"
                  ? /** @type {Record<string, unknown>} */ (clientCard.parsedJson)
                  : null,
              execution: clientCard.execution,
              embed: clientCard.cardFields,
            })
          );
        } catch (e) {
          log.warn(`卡片外送异常: ${/** @type {Error} */ (e).message}`);
        }
      }
    }
    broadcast?.("meta", { kind: "card_archived", card: clientCard });
    log.info(formatCardSourceLog(clientCard, {
      sourceType,
      channelId,
      guildId: String(input.guildId ?? "").trim(),
      sourceRef: input.sourceRef ? String(input.sourceRef) : "",
      messageId,
      symbol,
      assetClass,
      verifyMode,
      source: input.source ?? (sourceType === "manual" ? "manual" : "auto"),
      note: input.note != null ? String(input.note) : "",
    }));

    if (communityFeed?.publishCard) {
      try {
        const text =
          pickCardSinkText(clientCard) ||
          formatCardAsChannelMessage(clientCard);
        await communityFeed.publishCard({
          text,
          channelId: String(clientCard.channelId ?? channelId),
          channelName: String(clientCard.channelName ?? ""),
          cardId: clientCard.id != null ? Number(clientCard.id) : null,
          symbol: String(clientCard.symbol ?? symbol ?? ""),
        });
      } catch (e) {
        log.warn(`社区消息频道(归档)失败: ${/** @type {Error} */ (e).message}`);
      }
    }

    const ingestRef = input.sourceRef ? String(input.sourceRef) : undefined;
    await pushArchivedCardToTelegram(clientCard, {
      publishEvent: "entry",
      ingestSourceRef: ingestRef,
      ingestSource: String(input.source ?? clientCard.source ?? ""),
    });
    maybeRecordTelegramCardAlertStats(clientCard);

    void notifyPlazaBotSignalCard(clientCard, {
      channelName: String(clientCard.channelName ?? input.channelName ?? ""),
      source: String(clientCard.source ?? input.source ?? ""),
      log,
    }).catch((e) => {
      log.warn(`[plaza-bot-webhook] ${/** @type {Error} */ (e).message}`);
    });

    /** @type {Awaited<ReturnType<typeof publishCardToChannelFeed>> | null} */
    let channelMessage = null;
    const injectFlag = (() => {
      const v = input.injectChannelMessage;
      if (v === undefined || v === null || v === "") return undefined;
      if (v === true || v === 1 || v === "1" || v === "true") return true;
      if (v === false || v === 0 || v === "0" || v === "false") return false;
      return undefined;
    })();
    const injectPlatforms = new Set(["api", "manual", "youtube", "telegram", "x"]);
    const wantInject =
      injectFlag === true ||
      (injectFlag !== false && injectPlatforms.has(resolveSourcePlatform(sourceType)));
    if (wantInject) {
      try {
        channelMessage = await publishCardToChannelFeed(clientCard, {
          force: injectFlag === true,
        });
        if (channelMessage?.skipped) {
          log.info(
            `卡片→频道消息未写入: ${channelMessage.skipped}${channelMessage.error ? ` (${channelMessage.error})` : ""}`
          );
        }
      } catch (e) {
        log.warn(`卡片写入频道消息失败: ${/** @type {Error} */ (e).message}`);
        channelMessage = { skipped: "error", error: /** @type {Error} */ (e).message };
      }
    } else {
      log.info(`卡片→频道消息 跳过: injectChannelMessage=false source=${sourceType}`);
    }

    const autoTradeTelegram =
      resolveSourcePlatform(sourceType) === "telegram" && isTelegramAutoTradeChannel(channelId);
    if (autoTradeTelegram) {
      await runTelegramAutoTradeThenCdp(clientCard, execution, parsedJson, {
        tradePlatforms:
          input.tradePlatforms && typeof input.tradePlatforms === "object"
            ? /** @type {{ bitget?: boolean; weex?: boolean }} */ (input.tradePlatforms)
            : undefined,
        publishEvent: "entry",
        ingestSourceRef: ingestRef,
        ingestSource: String(input.source ?? clientCard.source ?? ""),
      });
    } else {
      maybeNotifyTradeSignalCdp(clientCard, {
        publishEvent: "entry",
        ingestSourceRef: ingestRef,
      });
    }

    return Object.assign(clientCard, { channelMessage });
  }

  /**
   * 从 YouTube 文稿/摘要创建交易卡片。
   * @param {{
   *   videoId: string,
   *   title?: string,
   *   symbol: string,
   *   direction?: string,
   *   entry?: string,
   *   targets?: string[],
   *   stopLoss?: string,
   *   note?: string,
   *   rawContent?: string,
   * }} body
   */
  async function archiveFromYoutube(body) {
    const videoId = String(body.videoId ?? "").trim();
    if (!videoId) throw new Error("videoId required");

    const execution = normalizeExecution({
      symbol: body.symbol,
      direction: body.direction,
      planned: {
        entryPrice: body.entry,
        takeProfitPrices: normalizePriceList(body.targets),
        stopLossPrice: body.stopLoss,
      },
      outcome: "pending",
    });

    const parsedJson = {
      youtube: true,
      videoId,
      title: body.title,
      symbol: execution.symbol,
      direction: execution.direction,
      entry: execution.planned.entryPrice,
      targets: execution.planned.takeProfitPrices,
      stopLoss: execution.planned.stopLossPrice,
    };

    const cardFields = buildDiscordCardFields({
      symbol: body.symbol,
      direction: body.direction,
      entry: body.entry,
      targets: normalizePriceList(body.targets),
      stopLoss: body.stopLoss,
      title: body.title || `YouTube 信号 · ${videoId}`,
      description: body.rawContent?.slice(0, 2000),
      sourceType: "youtube",
      sourceRef: videoId,
      note: body.note,
    });

    return archiveCard({
      messageId: `yt-${videoId}-${Date.now().toString(36)}`,
      channelId: "youtube",
      sourceType: "youtube",
      sourceRef: videoId,
      rawContent: body.rawContent || body.title || videoId,
      parsedJson,
      execution,
      cardFields,
      symbol: body.symbol,
      note: body.note,
      assetClass: body.assetClass,
      verifyMode: body.verifyMode,
    });
  }

  /** YouTube 文稿 coin-action 入场监听默认 ±5%、每 5min */
  const COIN_WATCH_BAND_PCT = 5;
  const COIN_WATCH_CHECK_MS = 300_000;

  /**
   * 将 paste 预览中的 coinActions 注册为可监听的归档卡片（仅入场 ±band）。
   * 只在文稿解析后调用；只同步币种操作结构化字段，不同步文稿全文。
   * 近 1 小时内同币种 + 入场价相近（≤1%）则跳过。
   * @param {{
   *   sourceRef: string,
   *   title?: string,
   *   rawContent?: string,
   *   coinActions?: Array<Record<string, unknown>>,
   *   bandPct?: number,
   * }} input
   */
  async function registerCoinActionWatches(input) {
    const sourceRef = String(input.sourceRef ?? "").trim();
    if (!sourceRef) throw new Error("sourceRef required");

    if (store.migrateCoinActionPasteCards) {
      const moved = await store.migrateCoinActionPasteCards(COIN_ACTION_SIGNAL_CHANNEL_ID);
      if (moved > 0) {
        log.info(`coin-action 卡片迁移至颜驰 channel=${COIN_ACTION_SIGNAL_CHANNEL_ID} count=${moved}`);
      }
    }

    const bandPct = Number(input.bandPct) > 0 ? Number(input.bandPct) : COIN_WATCH_BAND_PCT;
    const list = Array.isArray(input.coinActions) ? input.coinActions : [];
    /** @type {ReturnType<typeof archiveCardToClient>[]} */
    const cards = [];
    /** @type {Array<{ symbol: string, entry: string, reason: string }>} */
    const skipped = [];
    /** 本批次已同步的 entry，避免同文多条重复 */
    /** @type {Array<{ symbol: string, entry: string, execution: unknown }>} */
    const sessionSynced = [];

    for (let i = 0; i < list.length; i++) {
      const coin = /** @type {Record<string, unknown>} */ (list[i]);
      const symbol = String(coin.symbol ?? "").trim();
      const entry = String(coin.entry ?? "").trim();
      const actionType = String(coin.actionType ?? "new");
      if (!symbol || !entry || actionType === "end") continue;

      const safeRef = sourceRef.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
      const messageId = `yt-paste-${safeRef}-${symbol}-${actionType}-${i}`.slice(0, 180);
      const direction = String(coin.direction ?? "").trim();
      const targets = normalizePriceList(coin.targets);
      const stopLoss = String(coin.stopLoss ?? "").trim();
      const coinNote = String(coin.description ?? "").trim().slice(0, 200);
      const typeLabel = actionTypeLabel(actionType);
      const bodyText = formatCoinActionCardBody({
        actionLabel: typeLabel,
        direction,
        entry,
        targets,
        stopLoss,
        bandPct,
        note: coinNote,
      });

      const execution = normalizeExecution({
        symbol,
        direction: coin.direction,
        planned: {
          entryPrice: entry,
          takeProfitPrices: targets,
          stopLossPrice: stopLoss || coin.stopLoss,
        },
        outcome: "pending",
      });

      const existing = store.getSignalCardByMessageId
        ? await store.getSignalCardByMessageId(messageId)
        : null;

      // 同文件重新解析 → 允许更新已有卡片；新建则做 1h 去重
      if (!existing) {
        const dupInSession = sessionSynced.find(
          (s) =>
            s.symbol === normalizeSymbol(symbol) &&
            isSimilarEntryPrice(s.entry, entry, COIN_ACTION_ENTRY_SIMILAR_PCT)
        );
        if (dupInSession) {
          skipped.push({ symbol, entry, reason: "同批文稿内币种+相近入场价" });
          continue;
        }

        const recentDup = await findRecentSimilarCoinAction(symbol, execution);
        if (recentDup) {
          skipped.push({
            symbol,
            entry,
            reason: `近1小时已有相近信号 #${recentDup.id ?? ""}`.trim(),
          });
          continue;
        }
      }

      const parsedJson = {
        youtube: true,
        paste: true,
        blogger: "颜驰",
        sourceRef,
        sourceTitle: String(input.title ?? "").slice(0, 200),
        coinActionIndex: i,
        actionType,
        description: coinNote || undefined,
        coinWatch: {
          entryOnly: true,
          bandPct,
          checkIntervalMs: COIN_WATCH_CHECK_MS,
        },
      };

      const cardFields = buildDiscordCardFields({
        symbol,
        direction,
        entry,
        targets,
        stopLoss,
        title: `${symbol} · ${typeLabel}`,
        description: bodyText,
        sourceType: "文章",
        sourceRef,
        note: `颜驰 · 文稿 coin-action · 入场监听 ±${bandPct}% · 每 5min`,
      });

      const cardsByStyle = { archive: bodyText };
      const note = `颜驰 · 文稿 coin-action · 入场监听 ±${bandPct}% · 每 5min`;

      if (existing) {
        const id = Number(existing.id ?? existing.ID);
        await store.updateSignalCard(id, {
          channelId: COIN_ACTION_SIGNAL_CHANNEL_ID,
          executionJson: execution,
          parsedJson,
          cardFieldsJson: cardFields,
          cardsByStyle: stampCardsByStyle(cardsByStyle, id),
          rawContent: bodyText,
          symbol: normalizeSymbol(symbol),
          status: "active",
          note,
        });
        const row = await store.getSignalCardById(id);
        if (row) {
          const client = archiveCardToClient(row);
          cards.push(client);
          log.info(
            formatCardSourceLog(client, {
              sourceType: "youtube",
              channelId: COIN_ACTION_SIGNAL_CHANNEL_ID,
              sourceRef,
              messageId,
              symbol: normalizeSymbol(symbol) || symbol,
              note: `${note} · 更新已有卡片`,
              source: "coin-action-update",
            })
          );
        }
        sessionSynced.push({ symbol: normalizeSymbol(symbol), entry, execution });
        continue;
      }

      const created = await archiveCard({
        messageId,
        channelId: COIN_ACTION_SIGNAL_CHANNEL_ID,
        sourceType: "youtube",
        sourceRef,
        rawContent: bodyText,
        cardsByStyle,
        parsedJson,
        execution,
        cardFields,
        symbol,
        note,
        signalAt: new Date().toISOString(),
      });
      cards.push(created);
      sessionSynced.push({ symbol: normalizeSymbol(symbol), entry, execution });
    }

    log.info(
      `coin-action 监听注册 source=${sourceRef} registered=${cards.length} skipped=${skipped.length} total=${list.length}`
    );
    return { cards, registered: cards.length, skipped: skipped.length, skippedItems: skipped };
  }

  /**
   * @param {string} symbol
   * @param {unknown} execution
   */
  async function findRecentSimilarCoinAction(symbol, execution) {
    if (!store.listSignalCards) return null;
    const cutoff = Date.now() - COIN_ACTION_DEDUP_WINDOW_MS;
    const rows = await store.listSignalCards({
      channelId: COIN_ACTION_SIGNAL_CHANNEL_ID,
      symbol: normalizeSymbol(symbol) || symbol,
      limit: 100,
    });
    for (const row of rows) {
      const t = Math.max(
        rowTimeMs(row.signal_at ?? row.signalAt),
        rowTimeMs(row.created_at ?? row.createdAt),
        rowTimeMs(row.updated_at ?? row.updatedAt)
      );
      if (t < cutoff) continue;

      const prevEx = row.execution_json ?? row.executionJson;
      if (shouldSkipSimilarCoinAction(prevEx, execution, COIN_ACTION_ENTRY_SIMILAR_PCT)) {
        return row;
      }
      const rawParsed = row.parsed_json ?? row.parsedJson;
      const prevParsed =
        rawParsed && typeof rawParsed === "object"
          ? /** @type {Record<string, unknown>} */ (rawParsed)
          : typeof rawParsed === "string"
            ? (() => {
                try {
                  return /** @type {Record<string, unknown>} */ (JSON.parse(rawParsed));
                } catch {
                  return {};
                }
              })()
            : {};
      const prevEntry =
        normalizeExecution(prevEx).planned.entryPrice || String(prevParsed.entry ?? "");
      const nextEntry = normalizeExecution(execution).planned.entryPrice;
      if (isSimilarEntryPrice(prevEntry, nextEntry, COIN_ACTION_ENTRY_SIMILAR_PCT)) {
        return row;
      }
    }
    return null;
  }

  /** @param {unknown} v */
  function rowTimeMs(v) {
    if (v instanceof Date) return v.getTime();
    if (typeof v === "number" && Number.isFinite(v)) return v;
    const n = Date.parse(String(v ?? ""));
    return Number.isFinite(n) ? n : 0;
  }

  /** @param {string} type */
  function actionTypeLabel(type) {
    switch (String(type)) {
      case "new":
        return "新开仓";
      case "continue":
        return "持仓更新";
      case "toend":
        return "临近目标";
      case "end":
        return "已结束";
      default:
        return String(type || "信号");
    }
  }

  async function deleteCard(cardId) {
    const id = Number(cardId);
    if (!Number.isFinite(id) || id <= 0) throw new Error("invalid card id");
    const row = await store.getSignalCardById(id);
    if (!row) throw new Error("not found");
    if (!isExternallySourcedCard(row)) {
      throw new Error("Discord 采集卡片不可删除（仅外部 API / Telegram / X 等来源可删）");
    }

    const messageId = String(row.message_id ?? row.messageId ?? "").trim();
    const channelId = String(row.channel_id ?? row.channelId ?? "").trim();

    if (store.deleteDiscordMessageIfCardApi) {
      await store.deleteDiscordMessageIfCardApi(messageId);
    }
    if (store.deleteCommunityFeedByCardId) {
      await store.deleteCommunityFeedByCardId(id);
    }
    const deleted = await store.deleteSignalCard(id);
    if (!deleted) throw new Error("delete failed");

    broadcast?.("meta", {
      kind: "signal_card_deleted",
      cardId: id,
      channelId,
      messageId,
    });
    log.info(
      `删除外部卡片 #${id} sourceType=${row.source_type ?? row.sourceType} channel=${channelId}`
    );
    return { id, deleted: true, channelId, messageId };
  }

  /**
   * Local 手动统计：按博主名归档（channelId=manual-<slug>，名称唯一），写入与其它来源同一套卡片表。
   * @param {Record<string, unknown>} body
   */
  async function createManualStatsCard(body) {
    if (store.offline) {
      throw new Error("MySQL 未连接，无法入库手动统计卡片。请启动数据库并重启 collect:ui。");
    }
    const b = body && typeof body === "object" ? body : {};
    const bloggerRaw = String(b.bloggerName ?? b.blogger ?? b.channelName ?? b.name ?? "").trim();
    if (!bloggerRaw) throw new Error("bloggerName required");
    const blogger = parseManualBloggerInput(bloggerRaw);
    const channelId = blogger.channelId;
    const displayName = blogger.displayName;
    const symbolRaw = String(b.symbol ?? b.coin ?? "").trim();
    if (!symbolRaw) throw new Error("symbol required");
    const direction = normalizeManualDirectionLabel(b.direction ?? b.side);
    const signalAt = parseManualSignalAt(b.signalAt ?? b.date ?? b.time);
    const entry = String(b.entry ?? b.entryPrice ?? "").trim();
    const stopLoss = String(b.stopLoss ?? b.stopLossPrice ?? "").trim();
    const targets = Array.isArray(b.targets ?? b.takeProfits)
      ? /** @type {unknown[]} */ (b.targets ?? b.takeProfits)
      : String(b.takeProfit ?? b.tp ?? "")
          .split(/[,/，\s]+/)
          .map((x) => x.trim())
          .filter(Boolean);
    const note = String(b.note ?? "").trim();

    const execution = normalizeExecution(
      {
        symbol: symbolRaw,
        direction,
        planned: {
          entryPrice: entry,
          takeProfitPrices: targets,
          stopLossPrice: stopLoss,
        },
      },
      null
    );
    const signalLabel = String(b.date ?? b.signalAt ?? "").trim() || signalAt;
    const rawContent =
      String(b.rawContent ?? "").trim() ||
      [
        `手动统计 · ${displayName}`,
        formatManualRawContent(execution),
        `信号时间: ${signalLabel}`,
      ]
        .filter(Boolean)
        .join("\n");

    return archiveCard({
      sourceType: "manual",
      source: "manual",
      channelId,
      channelName: displayName,
      guildId: "manual",
      sourceRef: channelId,
      symbol: symbolRaw,
      direction,
      entry,
      targets,
      stopLoss,
      execution,
      rawContent,
      signalAt,
      note: note || null,
      parsedJson: {
        manual: true,
        manualStats: true,
        channelName: displayName,
        bloggerKey: blogger.bloggerKey,
        bloggerAlias: displayName,
        symbol: execution.symbol,
        direction,
        entry: entry || undefined,
        targets: targets.length ? targets : undefined,
        stopLoss: stopLoss || undefined,
      },
      cardsByStyle: { manual: rawContent },
      injectChannelMessage: b.injectChannelMessage === true,
      messageId: `manual-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    });
  }

  /**
   * 更新手动统计条目（仅 sourceType=manual）。
   * @param {number} cardId
   * @param {Record<string, unknown>} body
   */
  async function updateManualStatsCard(cardId, body) {
    if (store.offline) {
      throw new Error("MySQL 未连接，无法更新手动统计卡片。请启动数据库并重启 collect:ui。");
    }
    const id = Number(cardId);
    if (!Number.isFinite(id) || id <= 0) throw new Error("invalid card id");
    const row = await store.getSignalCardById(id);
    if (!row) throw new Error("not found");
    if (!isExternallySourcedCard(row) || normalizeCardSourceType(row.source_type ?? row.sourceType) !== "manual") {
      throw new Error("仅可编辑手动统计卡片");
    }

    const b = body && typeof body === "object" ? body : {};
    const prevParsed =
      row.parsed_json && typeof row.parsed_json === "object" && !Array.isArray(row.parsed_json)
        ? /** @type {Record<string, unknown>} */ (row.parsed_json)
        : row.parsedJson && typeof row.parsedJson === "object"
          ? /** @type {Record<string, unknown>} */ (row.parsedJson)
          : {};
    const prevEx = normalizeExecution(row.execution_json ?? row.executionJson, prevParsed);

    const bloggerRaw = String(
      b.bloggerName ?? b.blogger ?? b.channelName ?? prevParsed.channelName ?? row.channel_name ?? ""
    ).trim();
    if (!bloggerRaw) throw new Error("bloggerName required");
    const blogger = parseManualBloggerInput(
      b.bloggerName != null || b.blogger != null || b.channelName != null
        ? bloggerRaw
        : prevParsed.bloggerKey
          ? `${prevParsed.bloggerKey}|${prevParsed.bloggerAlias ?? prevParsed.channelName ?? bloggerRaw}`
          : bloggerRaw
    );
    const channelId = blogger.channelId;
    const displayName = blogger.displayName;

    const symbolRaw = String(b.symbol ?? b.coin ?? prevEx.symbol ?? row.symbol ?? "").trim();
    if (!symbolRaw) throw new Error("symbol required");
    const direction = normalizeManualDirectionLabel(
      b.direction ?? b.side ?? prevEx.direction ?? prevParsed.direction
    );
    const signalAt =
      b.signalAt != null || b.date != null || b.time != null
        ? parseManualSignalAt(b.signalAt ?? b.date ?? b.time)
        : resolveCardSignalAt(row) || new Date().toISOString();
    const entry = String(
      b.entry ?? b.entryPrice ?? prevEx.planned?.entryPrice ?? prevParsed.entry ?? ""
    ).trim();
    const stopLoss = String(
      b.stopLoss ?? b.stopLossPrice ?? prevEx.planned?.stopLossPrice ?? prevParsed.stopLoss ?? ""
    ).trim();
    const targets = Array.isArray(b.targets ?? b.takeProfits)
      ? /** @type {unknown[]} */ (b.targets ?? b.takeProfits)
      : b.takeProfit != null || b.tp != null
        ? String(b.takeProfit ?? b.tp ?? "")
            .split(/[,/，\s]+/)
            .map((x) => x.trim())
            .filter(Boolean)
        : prevEx.planned?.takeProfitPrices ?? [];
    const note =
      b.note !== undefined ? (String(b.note ?? "").trim() || null) : row.note != null ? String(row.note) : null;

    const execution = normalizeExecution(
      {
        ...prevEx,
        symbol: symbolRaw,
        direction,
        planned: {
          ...prevEx.planned,
          entryPrice: entry,
          takeProfitPrices: targets,
          stopLossPrice: stopLoss,
        },
      },
      null
    );
    const rawContent =
      String(b.rawContent ?? "").trim() ||
      [
        `手动统计 · ${displayName}`,
        formatManualRawContent(execution),
        `信号时间: ${String(b.date ?? b.signalAt ?? "").trim() || String(signalAt).slice(0, 16)}`,
      ]
        .filter(Boolean)
        .join("\n");

    const parsedJson = {
      ...prevParsed,
      manual: true,
      manualStats: true,
      channelName: displayName,
      bloggerKey: blogger.bloggerKey,
      bloggerAlias: displayName,
      symbol: execution.symbol,
      direction,
      entry: entry || undefined,
      targets: Array.isArray(targets) && targets.length ? targets : undefined,
      stopLoss: stopLoss || undefined,
    };
    const cardFields = stampCardFieldsUid(
      buildCardFieldsFromExecution(execution, parsedJson, rawContent, {
        sourceType: "manual",
        sourceRef: channelId,
        note,
      }),
      id
    );
    const cardsByStyle = stampCardsByStyle({ manual: rawContent }, id);

    const updated = await store.updateSignalCard(id, {
      channelId,
      symbol: normalizeSymbol(symbolRaw) || symbolRaw,
      rawContent,
      signalAt,
      note,
      executionJson: execution,
      parsedJson,
      cardFieldsJson: cardFields,
      cardsByStyle,
    });
    if (!updated) throw new Error("update failed");
    const clientCard = archiveCardToClient(updated);
    broadcast?.("meta", { kind: "signal_card_updated", card: clientCard });
    log.info(`手动统计更新 #${id} blogger=${displayName}(${blogger.bloggerKey}) symbol=${symbolRaw} dir=${direction}`);
    return clientCard;
  }

  async function deleteCards(cardIds) {
    const ids = Array.isArray(cardIds) ? cardIds : [];
    let deleted = 0;
    let skipped = 0;
    /** @type {Array<{ id: number, error: string }>} */
    const errors = [];
    for (const raw of ids) {
      const id = Number(raw);
      if (!Number.isFinite(id) || id <= 0) {
        skipped += 1;
        continue;
      }
      try {
        await deleteCard(id);
        deleted += 1;
      } catch (e) {
        const msg = String(/** @type {Error} */ (e).message ?? e);
        if (msg === "not found" || msg.includes("不可删除")) {
          skipped += 1;
        } else {
          errors.push({ id, error: msg });
        }
      }
    }
    return { deleted, skipped, failed: errors.length, errors };
  }

  return {
    archiveCard,
    archiveFromYoutube,
    archiveCardToClient,
    registerCoinActionWatches,
    publishCardToChannelFeed,
    createManualStatsCard,
    updateManualStatsCard,
    deleteCard,
    deleteCards,
  };
}

/**
 * 博主输入：`标识|别名`（如 thankUcrypto|熬鹰）→ channelId 用标识，显示用别名。
 * 无 `|` 时标识与显示同为整串。
 * @param {unknown} raw
 * @returns {{ bloggerKey: string, displayName: string, channelId: string, raw: string }}
 */
export function parseManualBloggerInput(raw) {
  const s = String(raw ?? "").trim();
  if (!s) throw new Error("bloggerName required");
  const pipe = s.indexOf("|");
  let bloggerKey = s;
  let displayName = s;
  if (pipe >= 0) {
    bloggerKey = s.slice(0, pipe).trim();
    displayName = s.slice(pipe + 1).trim() || bloggerKey;
    if (!bloggerKey) throw new Error("博主标识不能为空（格式：标识|别名）");
  }
  return {
    bloggerKey,
    displayName,
    channelId: manualBloggerChannelId(bloggerKey),
    raw: s,
  };
}

/**
 * 博主标识 → 稳定 channelId（manual-<slug>），同标识归同一频道。
 * @param {unknown} name
 */
export function manualBloggerChannelId(name) {
  const display = String(name ?? "").trim();
  if (!display) throw new Error("blogger name required");
  const slug = display
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}\-_]+/gu, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
  if (slug) return `manual-${slug}`;
  const fallback = Buffer.from(display, "utf8").toString("base64url").replace(/=+$/g, "").slice(0, 24);
  return `manual-${fallback || Date.now().toString(36)}`;
}

/**
 * @param {unknown} raw
 * @returns {string} 多 / 空
 */
export function normalizeManualDirectionLabel(raw) {
  const side = resolveTradeDirection(raw);
  if (side === "short") return "空";
  if (side === "long") return "多";
  const s = String(raw ?? "").trim();
  if (!s) throw new Error("direction required");
  if (/空|short|sell/i.test(s) && !/多|long|buy/i.test(s)) return "空";
  if (/多|long|buy/i.test(s)) return "多";
  throw new Error("direction must be 多/空 (long/short)");
}

/**
 * 日期或 ISO / datetime-local → 信号时间。
 * 仅日期 → 当天 12:00 +08:00；无时区的本地时间按 +08:00。
 * @param {unknown} raw
 */
export function parseManualSignalAt(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return new Date().toISOString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T12:00:00+08:00`;
  // datetime-local: YYYY-MM-DDTHH:mm 或带秒
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return `${s}:00+08:00`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(s)) return `${s}+08:00`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+$/.test(s)) return `${s}+08:00`;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error("invalid date / signalAt");
  return d.toISOString();
}

/**
 * 币种操作 → 卡片正文（不含文稿全文）
 * @param {{
 *   actionLabel: string,
 *   direction?: string,
 *   entry?: string,
 *   targets?: string[],
 *   stopLoss?: string,
 *   bandPct?: number,
 *   note?: string,
 * }} opts
 */
export function formatCoinActionCardBody(opts) {
  /** @type {string[]} */
  const lines = [];
  if (opts.actionLabel) lines.push(String(opts.actionLabel));
  if (opts.direction) lines.push(String(opts.direction));
  if (opts.bandPct) lines.push(`监听 ±${opts.bandPct}%`);
  if (opts.entry) lines.push(`入场 ${opts.entry}`);
  const tps = Array.isArray(opts.targets) ? opts.targets.filter(Boolean) : [];
  if (tps.length) lines.push(`止盈 ${tps.join(" / ")}`);
  if (opts.stopLoss) lines.push(`止损 ${opts.stopLoss}`);
  if (opts.note) lines.push(`备注 ${opts.note}`);
  return lines.join("\n");
}

/** @param {Record<string, unknown>} row */
export function archiveCardToClient(row) {
  const base = signalCardToClient(row);
  let cardFields = row.card_fields_json ?? row.cardFieldsJson;
  if (typeof cardFields === "string") {
    try {
      cardFields = JSON.parse(cardFields);
    } catch {
      cardFields = null;
    }
  }
  let verify3h = row.verify_3h_json ?? row.verify3hJson;
  let verify1m = row.verify_1m_json ?? row.verify1mJson;
  let proximity = row.proximity_json ?? row.proximityJson;
  let backtest = row.backtest_json ?? row.backtestJson;
  let progress = row.progress_json ?? row.progressJson;
  for (const [key, val] of [
    ["verify3h", verify3h],
    ["verify1m", verify1m],
    ["proximity", proximity],
    ["backtest", backtest],
    ["progress", progress],
  ]) {
    if (typeof val === "string") {
      try {
        if (key === "verify3h") verify3h = JSON.parse(val);
        if (key === "verify1m") verify1m = JSON.parse(val);
        if (key === "proximity") proximity = JSON.parse(val);
        if (key === "backtest") backtest = JSON.parse(val);
        if (key === "progress") progress = JSON.parse(val);
      } catch {
        /* ignore */
      }
    }
  }

  const channelId = String(row.channel_id ?? row.channelId ?? base.channelId ?? "").trim();
  const dbChannelName = row.channel_name ?? row.channelName ?? null;
  const parsed =
    base.parsedJson && typeof base.parsedJson === "object"
      ? /** @type {Record<string, unknown>} */ (base.parsedJson)
      : {};
  const parsedChannelName = String(parsed.channelName ?? "").trim();
  const sourceType = String(row.source_type ?? row.sourceType ?? "discord");
  const platform = resolveSourcePlatform(sourceType);
  const authorLabel = resolveAuthorLabelFromParsed(parsed);
  const sourceRef = String(row.source_ref ?? row.sourceRef ?? "").trim();
  const binanceOperateAuthor =
    platform === "binance" && sourceRef ? lookupOperateBinanceAuthor(sourceRef) : "";
  const displayParsedName =
    parsedChannelName && !isPlaceholderChannelLabel(parsedChannelName) ? parsedChannelName : "";
  const channelAvatar = String(parsed.channelAvatar ?? "").trim();
  const images = Array.isArray(parsed.images)
    ? parsed.images.map((x) => String(x ?? "").trim()).filter(Boolean)
    : [];

  const client = {
    ...base,
    /** 正文（与 rawContent 同值） */
    body: String(base.rawContent ?? row.raw_content ?? row.rawContent ?? ""),
    channelId,
    channelName:
      displayParsedName ||
      authorLabel ||
      binanceOperateAuthor ||
      resolveCardChannelName(channelId, dbChannelName) ||
      (platform === "binance" ? "币安广场" : ""),
    channelAvatar: channelAvatar || null,
    images,
    sourceType: String(row.source_type ?? row.sourceType ?? "discord"),
    sourceRef: row.source_ref ?? row.sourceRef ?? null,
    symbol: String(row.symbol ?? base.execution?.symbol ?? "").toUpperCase(),
    assetClass: String(row.asset_class ?? row.assetClass ?? "crypto"),
    verifyMode: String(row.verify_mode ?? row.verifyMode ?? "1d"),
    cardFields: cardFields && typeof cardFields === "object" ? cardFields : null,
    signalAt: resolveCardSignalAt(row) ?? base.createdAt,
    sourceTextHash:
      String(row.source_text_hash ?? row.sourceTextHash ?? base.sourceTextHash ?? "").trim() ||
      undefined,
    messageCreatedAtMs:
      Number(row.message_created_at_ms ?? row.messageCreatedAtMs ?? 0) > 0
        ? Number(row.message_created_at_ms ?? row.messageCreatedAtMs)
        : null,
    displayNo:
      row.display_no != null && Number(row.display_no) > 0
        ? Number(row.display_no)
        : base.displayNo,
    verify3h: verify3h && typeof verify3h === "object" ? verify3h : null,
    verify1m: verify1m && typeof verify1m === "object" ? verify1m : null,
    proximity: proximity && typeof proximity === "object" ? proximity : null,
    backtest: backtest && typeof backtest === "object" ? backtest : null,
    progress: progress && typeof progress === "object" ? progress : null,
  };
  client.sourcePostUrl = resolveCardSourcePostUrl(client) ?? null;
  return client;
}
