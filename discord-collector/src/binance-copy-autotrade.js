/**
 * binance_copy_trading_signals.yaml `autotrade: true` → Bitget/WEEX（与 Telegram placeAnOrder 同套下单服务）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { leadIdFromOperateCard } from "./taskos-live-feed.js";
import { resolveCopyTradeSymbol } from "./binance-copy-trade-symbol.js";
import {
  copyLeadAutotradeChannelId,
  isCopyLeadAutotradeEnabled,
  loadCopyTradingLeadsById,
  truthyYamlFlag,
} from "./binance-copy-signals-config.js";
import { normalizeExecution } from "./discord-signal-execution.js";
import { prepareAutoTradeForOrder } from "./telegram-auto-trade.js";
import { shouldPushToTradePlatform, isAutoTradeExcludedMajorSymbol } from "./trade-platform-toggles.js";
import { isShortDirection } from "./card-direction.js";
import { createLogger } from "./logger.js";
import { requireLocalRequest } from "./local-request.js";

const log = createLogger("copy-autotrade");
const _dir = path.dirname(fileURLToPath(import.meta.url));
const SEEN_PATH = path.join(_dir, "..", "data", "binance-copy-autotrade-seen.json");

/** @param {Record<string, unknown>} card */
export function copyCardAutotradeEnabled(card) {
  if (truthyYamlFlag(card?.autotrade) || truthyYamlFlag(card?.channel?.autotrade)) return true;
  const leadId = leadIdFromOperateCard(card);
  return isCopyLeadAutotradeEnabled(leadId);
}

/** @param {Record<string, unknown>} card */
export function isCopyAutotradeCloseEvent(card) {
  const sig = card?.signal && typeof card.signal === "object" ? card.signal : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
  if (st.role === "close") return true;
  const raw = String(sig.raw_action ?? card?.raw_text ?? "").trim();
  if (st.status === "open") return false;
  if (/【平仓】|平仓/.test(raw)) return true;
  if (/平/.test(raw) && !/开/.test(raw)) return true;
  return false;
}

/** @param {Record<string, unknown>} card */
export function isCopyAutotradeOpenEvent(card) {
  if (isCopyAutotradeCloseEvent(card)) return false;
  const sig = card?.signal && typeof card.signal === "object" ? card.signal : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
  if (st.status === "settled") return false;
  const raw = String(sig.raw_action ?? card?.raw_text ?? "").trim();
  if (/平/.test(raw) && st.status !== "open") return false;
  if (st.status === "open") return true;
  if (/开/.test(raw)) return true;
  return false;
}

/** @param {Record<string, unknown>} card */
export function shouldAutotradeCopyOperateCard(card) {
  return (
    copyCardAutotradeEnabled(card) &&
    (isCopyAutotradeOpenEvent(card) || isCopyAutotradeCloseEvent(card))
  );
}

/** @param {Record<string, unknown>} card */
export function copyAutotradeDedupeKey(card) {
  const leadId = leadIdFromOperateCard(card);
  const sig = card?.signal && typeof card.signal === "object" ? card.signal : {};
  const st = sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
  const ref = String(
    st.open_content_id ??
      st.close_content_id ??
      st.content_id ??
      card.content_id ??
      card.tweet_id ??
      card.id ??
      "",
  ).trim();
  const kind = isCopyAutotradeCloseEvent(card) ? "close" : "open";
  return ref ? `${leadId}:${kind}:${ref}` : "";
}

function loadSeenKeys() {
  try {
    const j = JSON.parse(fs.readFileSync(SEEN_PATH, "utf8"));
    const keys = Array.isArray(j?.keys) ? j.keys.map(String) : [];
    return new Set(keys);
  } catch {
    return new Set();
  }
}

function saveSeenKeys(set) {
  const keys = [...set].slice(-8000);
  fs.mkdirSync(path.dirname(SEEN_PATH), { recursive: true });
  fs.writeFileSync(SEEN_PATH, `${JSON.stringify({ keys, updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
}

/** @param {Record<string, unknown>} card */
export function copyCardTradeId(card) {
  const raw = String(card.tweet_id ?? card.content_id ?? card.id ?? "").trim();
  if (/^\d{1,15}$/.test(raw)) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0 && n <= 2_147_483_647) return n;
  }
  const key = copyAutotradeDedupeKey(card) || raw || JSON.stringify(card).slice(0, 80);
  let h = 0;
  for (let i = 0; i < key.length; i += 1) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return 9_000_000_000 + (h % 99_999_999);
}

/** @param {unknown} r */
function platformAutotradeSucceeded(r) {
  if (!r || typeof r !== "object") return false;
  const rec = /** @type {Record<string, unknown>} */ (r);
  if (rec.error) return false;
  if (rec.failed === true) return false;
  const skipped = String(rec.skipped ?? "");
  if (
    skipped &&
    ![
      "duplicate_position",
      "range_waiting",
      "major_symbol_excluded",
    ].includes(skipped)
  ) {
    return false;
  }
  const staged = rec.staged && typeof rec.staged === "object" ? rec.staged : null;
  const record =
    staged && staged.record && typeof staged.record === "object"
      ? /** @type {Record<string, unknown>} */ (staged.record)
      : null;
  if (record) {
    const st = String(record.status ?? "");
    if (st === "failed") return false;
    if (["open_placed", "tpsl_set", "tpsl_partial", "dry_run"].includes(st)) return true;
  }
  if (rec.dryRun === true) return true;
  if (rec.closed === true) return true;
  if (skipped === "duplicate_position" || skipped === "range_waiting") return true;
  if (skipped === "no_position_to_close") return true;
  return false;
}

/** @param {Record<string, unknown>} row */
function shouldMarkCopyAutotradeSeen(row) {
  const tried = Boolean(row.bitget !== undefined || row.weex !== undefined);
  if (!tried) return false;
  const bitgetOk = platformAutotradeSucceeded(row.bitget);
  const weexOk = platformAutotradeSucceeded(row.weex);
  if (row.bitget !== undefined && row.weex !== undefined) {
    return bitgetOk || weexOk;
  }
  if (row.bitget !== undefined) return bitgetOk;
  if (row.weex !== undefined) return weexOk;
  return false;
}

/** @param {Record<string, unknown>} card */
export function copyOperateCardToAutoTradeFields(card) {
  const sig = card?.signal && typeof card.signal === "object" ? card.signal : {};
  const pathObj = sig.copy_path && typeof sig.copy_path === "object" ? sig.copy_path : {};
  const { symbol } = resolveCopyTradeSymbol(card);
  const rawDir = String(sig.direction ?? sig.side ?? "").trim();
  const direction =
    isShortDirection(rawDir) || /空|short/i.test(rawDir)
      ? "SHORT"
      : /多|long/i.test(rawDir)
        ? "LONG"
        : rawDir.toUpperCase();
  const entry = String(sig.entry ?? pathObj.entry ?? "").trim();
  const stopCandidates = [
    pathObj.stop_price,
    pathObj.sl_price,
    pathObj.sl,
    sig.stop_loss,
    sig.stopLoss,
  ];
  let stopLoss = "";
  for (const v of stopCandidates) {
    const s = String(v ?? "").trim();
    if (s) {
      stopLoss = s;
      break;
    }
  }
  const tpRaw = pathObj.tp_prices ?? pathObj.take_profits ?? sig.takeProfits ?? sig.take_profits;
  /** @type {string[]} */
  const takeProfits = [];
  if (Array.isArray(tpRaw)) {
    for (const t of tpRaw) {
      const s = String(t ?? "").trim();
      if (s) takeProfits.push(s);
    }
  }
  const leadId = leadIdFromOperateCard(card);
  const channelName = String(card.author ?? card.channel?.channelName ?? "").trim();
  /** @type {Record<string, unknown>} */
  const parsed = {
    symbol,
    direction,
    entry,
    stopLoss,
    takeProfits,
    parser: "binance_copy_trading",
    copyLeadId: leadId,
    rawContent: String(card.text ?? card.raw_text ?? sig.summary ?? "").trim(),
  };
  const execution = normalizeExecution({}, parsed);
  return {
    leadId,
    channelId: copyLeadAutotradeChannelId(leadId),
    channelName,
    symbol,
    direction,
    parsed,
    execution,
    cardId: copyCardTradeId(card),
  };
}

/**
 * @param {unknown[]} cards operate 原始卡
 * @param {{ bitgetOrder?: { onSignalCardCreated: Function }, weexOrder?: { onSignalCardCreated: Function }, tradePlatforms?: { bitget?: boolean, weex?: boolean } }} deps
 */
export async function processCopyCardsAutotrade(cards, deps = {}) {
  const seen = loadSeenKeys();
  const byLead = loadCopyTradingLeadsById();
  /** @type {Array<Record<string, unknown>>} */
  const results = [];
  for (const raw of cards || []) {
    if (!raw || typeof raw !== "object") continue;
    const card = /** @type {Record<string, unknown>} */ (raw);
    if (!shouldAutotradeCopyOperateCard(card)) continue;
    const leadId = leadIdFromOperateCard(card);
    if (!isCopyLeadAutotradeEnabled(leadId, byLead) && !truthyYamlFlag(card.autotrade)) continue;
    const dedupe = copyAutotradeDedupeKey(card);
    if (!dedupe) continue;
    if (seen.has(dedupe)) {
      results.push({ dedupe, skipped: "already_seen" });
      continue;
    }
    const fields = copyOperateCardToAutoTradeFields(card);
    if (!fields.symbol || isAutoTradeExcludedMajorSymbol(fields.symbol)) {
      results.push({ dedupe, skipped: "symbol_blocked", symbol: fields.symbol });
      seen.add(dedupe);
      continue;
    }
    const tradeOpts = { tradePlatforms: deps.tradePlatforms };
    const isClose = isCopyAutotradeCloseEvent(card);
    /** @type {Record<string, unknown>} */
    const row = { dedupe, leadId, symbol: fields.symbol, kind: isClose ? "close" : "open" };

    if (isClose) {
      const closeInput = {
        cardId: fields.cardId,
        channelId: fields.channelId,
        channelName: fields.channelName,
        symbol: fields.symbol,
        direction: fields.direction,
        parsed: fields.parsed,
      };
      if (deps.bitgetOrder?.closeCopyLeadMirror && shouldPushToTradePlatform("bitget", fields.channelId, tradeOpts)) {
        try {
          row.bitget = await deps.bitgetOrder.closeCopyLeadMirror(closeInput);
        } catch (e) {
          row.bitget = { error: String(/** @type {Error} */ (e).message ?? e) };
        }
      }
      if (deps.weexOrder?.closeCopyLeadMirror && shouldPushToTradePlatform("weex", fields.channelId, tradeOpts)) {
        try {
          row.weex = await deps.weexOrder.closeCopyLeadMirror(closeInput);
        } catch (e) {
          row.weex = { error: String(/** @type {Error} */ (e).message ?? e) };
        }
      }
    } else {
      if (!isCopyAutotradeOpenEvent(card)) continue;
      const prepared = await prepareAutoTradeForOrder(fields.parsed, fields.execution, fields.symbol);
      const input = {
        cardId: fields.cardId,
        channelId: fields.channelId,
        channelName: fields.channelName,
        symbol: fields.symbol,
        parsed: prepared.parsed,
        executionJson: prepared.execution,
      };
      if (deps.bitgetOrder && shouldPushToTradePlatform("bitget", fields.channelId, tradeOpts)) {
        try {
          row.bitget = await deps.bitgetOrder.onSignalCardCreated(input);
        } catch (e) {
          row.bitget = { error: String(/** @type {Error} */ (e).message ?? e) };
        }
      }
      if (deps.weexOrder && shouldPushToTradePlatform("weex", fields.channelId, tradeOpts)) {
        try {
          row.weex = await deps.weexOrder.onSignalCardCreated(input);
        } catch (e) {
          row.weex = { error: String(/** @type {Error} */ (e).message ?? e) };
        }
      }
    }
    if (shouldMarkCopyAutotradeSeen(row)) {
      seen.add(dedupe);
    } else {
      log.warn(
        `跟单自动开单未成功入库 seen，可重试 lead=${fields.channelName || leadId} symbol=${fields.symbol} dedupe=${dedupe} bitget=${JSON.stringify(row.bitget ?? null)} weex=${JSON.stringify(row.weex ?? null)}`
      );
    }
    results.push(row);
    log.info(
      `跟单自动开单 lead=${fields.channelName || leadId} symbol=${fields.symbol} dedupe=${dedupe}`
    );
  }
  saveSeenKeys(seen);
  return results;
}

/**
 * @param {import("express").Express} app
 * @param {{ bitgetOrder?: { onSignalCardCreated: Function }, weexOrder?: { onSignalCardCreated: Function } }} deps
 */
export function registerCopyAutotradeRoutes(app, deps) {
  app.post("/api/internal/copy-autotrade", requireLocalRequest, async (req, res) => {
    try {
      const cards = Array.isArray(req.body?.cards) ? req.body.cards : [];
      const tradePlatforms = req.body?.tradePlatforms;
      const results = await processCopyCardsAutotrade(cards, {
        bitgetOrder: deps.bitgetOrder,
        weexOrder: deps.weexOrder,
        tradePlatforms:
          tradePlatforms && typeof tradePlatforms === "object" ? tradePlatforms : undefined,
      });
      res.json({ ok: true, count: results.length, results });
    } catch (e) {
      res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });
}