/**
 * 币安带单 copy_open → Bitget / WEEX 自动下单（仅 YAML/卡片 autotrade:true 的带单员）。
 * 保证金与 Telegram 2U 统一口径一致（getTradeOrderSizeUsdt）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "./config.js";
import { createLogger } from "./logger.js";
import { resolveCopyTradeSymbol } from "./binance-copy-trade-symbol.js";
import { leadIdFromCard } from "./binance-copy-sig-sync.js";
import {
  copyLeadChannelId,
  copyLeadHintsFromOperateCard,
  isCopyLeadAutoTradeChannel,
  resolveCopyLeadFlags,
} from "./binance-copy-lead-flags.js";
import { executionFromParsed, normalizeExecution } from "./discord-signal-execution.js";
import {
  isAutoTradeExcludedMajorSymbol,
  shouldPushToTradePlatform,
} from "./trade-platform-toggles.js";
import {
  prepareAutoTradeForOrder,
  telegramTradeRequiresStopLoss,
} from "./telegram-auto-trade.js";
import { syntheticCopyCardId } from "./today-autotrade-pnl-copy.js";
import { appendKolvipPipelineAudit } from "./kolvip-pipeline-audit-log.js";
import { loadOperateCopyCardsFromLocalDb } from "./binance-copy-operate-local.js";

const _dir = path.dirname(fileURLToPath(import.meta.url));
const SEEN_FILE = path.join(_dir, "..", "data", "binance-copy-autotrade-seen.json");
const DEFAULT_POLL_MS = 45_000;
const MAX_SEEN = 4000;

const log = createLogger("binance-copy-autotrade");

/** @param {unknown} raw */
function copyDirectionLabel(raw) {
  const s = String(raw ?? "").trim();
  const low = s.toLowerCase();
  if (low === "long" || /多/.test(s)) return "做多";
  if (low === "short" || /空/.test(s)) return "做空";
  return s;
}

/** @param {unknown} card */
export function isOperateCopyOpenAutotradeCard(card) {
  if (!card || typeof card !== "object") return false;
  const modes = Array.isArray(card.source_modes) ? card.source_modes : [];
  const mode = String(card.source_mode ?? "").trim();
  const isCopy = mode === "binance_copy_trading" || modes.includes("binance_copy_trading");
  if (!isCopy) return false;
  const sig = card.signal && typeof card.signal === "object" ? card.signal : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
  if (st.status === "settled" && st.role === "open") return false;
  if (st.status === "settled") return false;
  const rawAction = String(sig.raw_action ?? "").trim();
  if (/平/.test(rawAction)) return false;
  const isOpen =
    st.status === "open" ||
    st.role === "open" ||
    /开/.test(rawAction) ||
    String(sig.summary ?? card.text ?? "").includes("开仓");
  if (!isOpen) return false;
  const leadId = leadIdFromCard(card);
  if (!leadId) return false;
  const flags = resolveCopyLeadFlags(leadId, copyLeadHintsFromOperateCard(card));
  return flags.autotrade === true;
}

/** @param {Record<string, unknown>} card */
export function operateCopyCardToAutotradeParsed(card) {
  const sig = card.signal && typeof card.signal === "object" ? card.signal : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
  const pathLeg =
    sig.copy_path && typeof sig.copy_path === "object" ? sig.copy_path : {};
  const legs =
    sig.copy_round_legs && typeof sig.copy_round_legs === "object" ? sig.copy_round_legs : {};
  const { symbol } = resolveCopyTradeSymbol(card);
  const direction = copyDirectionLabel(st.side ?? sig.direction ?? sig.side ?? legs.side);
  const entry = String(
    sig.entry ??
      legs.open_entry_px ??
      st.entry_px ??
      pathLeg.entry ??
      "",
  ).trim();
  const tpsRaw = sig.take_profits ?? sig.targets ?? pathLeg.take_profits ?? pathLeg.targets;
  /** @type {string[]} */
  const takeProfits = Array.isArray(tpsRaw)
    ? tpsRaw.map((x) => String(x ?? "").trim()).filter(Boolean)
    : String(tpsRaw ?? "")
        .split(/[,，/|]/)
        .map((x) => x.trim())
        .filter(Boolean);
  const sl = String(sig.stop_loss ?? sig.stopLoss ?? pathLeg.stop_loss ?? pathLeg.stopLoss ?? "").trim();
  const leadId = leadIdFromCard(card);
  return {
    symbol,
    direction,
    entry,
    takeProfits,
    stopLoss: sl || undefined,
    via: "copy_trading",
    source_mode: "binance_copy_trading",
    copyLeadId: leadId,
    copyContentId: String(
      st.open_content_id ??
        st.content_id ??
        card.content_id ??
        card.tweet_id ??
        card.id ??
        "",
    ).trim(),
  };
}

/** @param {Record<string, unknown>} card */
export function copyOpenDedupeKey(card) {
  const parsed = operateCopyCardToAutotradeParsed(card);
  const leadId = String(parsed.copyLeadId ?? "").trim();
  const ref = String(parsed.copyContentId ?? "").trim();
  if (leadId && ref) return `${leadId}|${ref}`;
  const rowId = String(card.tweet_id ?? card.id ?? card.content_id ?? "").trim();
  return leadId && rowId ? `${leadId}|${rowId}` : "";
}

/** @returns {Set<string>} */
function loadSeenKeys() {
  try {
    const j = JSON.parse(fs.readFileSync(SEEN_FILE, "utf8"));
    const keys = Array.isArray(j?.keys) ? j.keys : [];
    return new Set(keys.map(String));
  } catch {
    return new Set();
  }
}

/** @param {Set<string>} keys */
function saveSeenKeys(keys) {
  const arr = [...keys].slice(-MAX_SEEN);
  try {
    fs.mkdirSync(path.dirname(SEEN_FILE), { recursive: true });
    fs.writeFileSync(SEEN_FILE, JSON.stringify({ keys: arr, at: new Date().toISOString() }, null, 0));
  } catch (e) {
    log.warn(`写入跟单 autotrade 去重失败: ${/** @type {Error} */ (e).message}`);
  }
}

/**
 * @param {Record<string, unknown>} card
 * @param {{ bitgetOrder?: { onSignalCardCreated: Function }, weexOrder?: { onSignalCardCreated: Function }, tradePlatforms?: { bitget?: boolean, weex?: boolean }, seen?: Set<string> }} deps
 */
export async function maybeAutotradeOperateCopyOpen(card, deps = {}) {
  if (!isOperateCopyOpenAutotradeCard(card)) {
    return { skipped: "not_copy_autotrade_open" };
  }
  const dedupe = copyOpenDedupeKey(card);
  if (!dedupe) return { skipped: "missing_dedupe_key" };
  const seen = deps.seen ?? loadSeenKeys();
  if (seen.has(dedupe)) return { skipped: "already_seen", dedupe };

  const leadId = leadIdFromCard(card);
  const channelId = copyLeadChannelId(leadId);
  const hints = copyLeadHintsFromOperateCard(card);
  if (!isCopyLeadAutoTradeChannel(channelId, hints)) {
    return { skipped: "autotrade_flag_off" };
  }

  const parsed0 = operateCopyCardToAutotradeParsed(card);
  const symbol = String(parsed0.symbol ?? "").trim();
  const channelName = String(card.author ?? hints.name ?? `带单 ${leadId}`).trim();
  if (!symbol) return { skipped: "missing_symbol" };
  if (isAutoTradeExcludedMajorSymbol(symbol)) {
    return { skipped: "major_symbol_excluded", symbol };
  }

  let execution = normalizeExecution(null, parsed0);
  const prepared = await prepareAutoTradeForOrder(parsed0, execution, symbol, { forceLivePrice: true });
  const parsed = prepared.parsed;
  execution = prepared.execution;
  const tradeSymbol = String(parsed.symbol || execution.symbol || symbol).trim();
  const tradeDir = String(parsed.direction || execution.direction || "").trim();
  if (!tradeSymbol || !tradeDir) return { skipped: "incomplete_signal" };
  if (!telegramTradeRequiresStopLoss(execution) && !execution.planned?.entryPrice) {
    return { skipped: "missing_stop_or_entry" };
  }

  const cardId = syntheticCopyCardId(dedupe);
  const tradeOpts = { tradePlatforms: deps.tradePlatforms };
  /** @type {Record<string, unknown>} */
  const results = {};

  if (deps.bitgetOrder && shouldPushToTradePlatform("bitget", channelId, tradeOpts)) {
    try {
      results.bitget = await deps.bitgetOrder.onSignalCardCreated({
        cardId,
        channelId,
        parsed,
        executionJson: execution,
        symbol: tradeSymbol,
        channelName,
        skipRangeEntry: true,
      });
    } catch (e) {
      results.bitget = { error: String(/** @type {Error} */ (e).message ?? e) };
    }
  } else if (deps.bitgetOrder) {
    results.bitget = { skipped: "platform_or_gate" };
  }

  if (deps.weexOrder && shouldPushToTradePlatform("weex", channelId, tradeOpts)) {
    try {
      results.weex = await deps.weexOrder.onSignalCardCreated({
        cardId,
        channelId,
        parsed,
        executionJson: execution,
        symbol: tradeSymbol,
        channelName,
      });
    } catch (e) {
      results.weex = { error: String(/** @type {Error} */ (e).message ?? e) };
    }
  } else if (deps.weexOrder) {
    results.weex = { skipped: "platform_or_gate" };
  }

  const attempted = Boolean(
    (results.bitget && !results.bitget.skipped && !results.bitget.error) ||
      (results.weex && !results.weex.skipped && !results.weex.error),
  );
  if (attempted || results.bitget?.skipped === "platform_or_gate" || results.weex?.skipped === "platform_or_gate") {
    seen.add(dedupe);
    if (!deps.seen) saveSeenKeys(seen);
    appendKolvipPipelineAudit("trade_gate", {
      channelId,
      channelName,
      cardId,
      source: "binance_copy_autotrade",
      symbol: tradeSymbol,
      result: attempted ? "enter" : "skip",
      reason: attempted ? "copy_autotrade" : "platform_or_source_blocked",
      detail: JSON.stringify(results).slice(0, 240),
    });
  }

  return { dedupe, cardId, channelId, results };
}

/**
 * @param {{ bitgetOrder?: unknown, weexOrder?: unknown, loadCards?: () => unknown[] }} deps
 */
export async function scanOperateCopyCardsForAutotrade(deps = {}) {
  const loader = deps.loadCards ?? loadOperateCopyCardsFromLocalDb;
  const cards = loader();
  const seen = loadSeenKeys();
  /** @type {unknown[]} */
  const out = [];
  for (const card of cards) {
    if (!card || typeof card !== "object") continue;
    const r = await maybeAutotradeOperateCopyOpen(/** @type {Record<string, unknown>} */ (card), {
      bitgetOrder: deps.bitgetOrder,
      weexOrder: deps.weexOrder,
      seen,
    });
    if (r && !r.skipped) out.push(r);
  }
  saveSeenKeys(seen);
  return out;
}

let pollTimer = null;

/**
 * @param {number} intervalMs
 * @param {{ bitgetOrder?: unknown, weexOrder?: unknown, log?: ReturnType<typeof createLogger> }} deps
 */
export function startBinanceCopyAutotradeJob(intervalMs = config.binanceCopyAutotradePollMs, deps = {}) {
  if (pollTimer) return () => {};
  if (!config.binanceCopyAutotradeEnabled) return () => {};
  if (!config.bitgetEnabled && !config.weexEnabled) return () => {};
  const lg = deps.log ?? log;
  const ms = Math.max(15_000, Number(intervalMs) || DEFAULT_POLL_MS);
  const tick = () => {
    void scanOperateCopyCardsForAutotrade({
      bitgetOrder: deps.bitgetOrder,
      weexOrder: deps.weexOrder,
    }).catch((e) => {
      lg.warn(`跟单 autotrade 扫描: ${/** @type {Error} */ (e).message}`);
    });
  };
  tick();
  pollTimer = setInterval(tick, ms);
  if (typeof pollTimer.unref === "function") pollTimer.unref();
  lg.info(`币安带单 autotrade 轮询已启动 intervalMs=${ms}`);
  return () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  };
}