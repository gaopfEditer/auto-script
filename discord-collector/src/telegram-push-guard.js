/**
 * Telegram 主群推送闸门：按信号产生时间、禁止回溯/回测/调试批量。
 */
import { config } from "./config.js";
import { parseProgressJson } from "./card-level-progress.js";
import {
  isHistoricalIngestSourceNoAutotrade,
  TELEGRAM_BACKFILL_SOURCE,
} from "./discord-signal-card-source.js";
import { resolveCardSignalAt } from "./discord-signal-card-service.js";

const DEFAULT_PUSH_MAX_AGE_MS = 15 * 60_000;
const DEFAULT_TRAIL_MAX_AGE_MS = 24 * 60 * 60_000;

export function telegramPushMaxSignalAgeMs() {
  const n = Number(config.telegramPushMaxSignalAgeMs);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_PUSH_MAX_AGE_MS;
}

export function cardProfitTrailMaxSignalAgeMs() {
  const n = Number(config.cardProfitTrailMaxSignalAgeMs);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TRAIL_MAX_AGE_MS;
}

/**
 * @param {{
 *   signalAt?: string | null,
 *   signalAtMs?: number | null,
 *   messageCreatedAtMs?: number | null,
 *   createdAt?: string | null,
 *   row?: Record<string, unknown> | null,
 * }} ctx
 * @returns {number | null}
 */
export function resolvePushSignalTimeMs(ctx = {}) {
  const row = ctx.row && typeof ctx.row === "object" ? ctx.row : null;
  if (row) {
    const fromRow = resolveCardSignalAt(row);
    if (fromRow) {
      const t = Date.parse(String(fromRow));
      if (Number.isFinite(t)) return t;
    }
  }
  const msgMs = Number(ctx.messageCreatedAtMs);
  if (Number.isFinite(msgMs) && msgMs > 0) return msgMs;
  const atMs = Number(ctx.signalAtMs);
  if (Number.isFinite(atMs) && atMs > 0) return atMs;
  if (ctx.signalAt) {
    const t = Date.parse(String(ctx.signalAt));
    if (Number.isFinite(t)) return t;
  }
  if (ctx.createdAt) {
    const t = Date.parse(String(ctx.createdAt));
    if (Number.isFinite(t)) return t;
  }
  return null;
}

/**
 * @param {number | null | undefined} signalMs
 * @param {number} [nowMs]
 * @param {number} [maxAgeMs]
 */
export function isPushSignalTooOld(signalMs, nowMs = Date.now(), maxAgeMs = telegramPushMaxSignalAgeMs()) {
  if (signalMs == null || !Number.isFinite(signalMs)) return true;
  return nowMs - signalMs > maxAgeMs;
}

/**
 * @param {unknown} source
 * @param {{ debugSimulate?: boolean }} [opts]
 */
export function isNonLiveTelegramPushSource(source, opts = {}) {
  if (opts.debugSimulate) return true;
  const s = String(source ?? "").trim();
  if (!s) return false;
  if (isHistoricalIngestSourceNoAutotrade(s)) return true;
  if (s === TELEGRAM_BACKFILL_SOURCE) return true;
  if (s === "backtest" || s === "debug" || s === "simulate") return true;
  if (s.endsWith("_backfill") || s.includes("backfill")) return true;
  if (s === "kolvip_api_scan") return true;
  return false;
}

/**
 * @param {Record<string, unknown> | null | undefined} card
 */
export function isBatchBacktestSignalCard(card) {
  if (!card || typeof card !== "object") return false;
  const btRaw = card.backtestJson ?? card.backtest_json ?? card.backtest;
  let bt = btRaw;
  if (typeof btRaw === "string") {
    try {
      bt = JSON.parse(btRaw);
    } catch {
      bt = null;
    }
  }
  if (bt && typeof bt === "object" && String(/** @type {Record<string, unknown>} */ (bt).mode ?? "") === "batch_backtest") {
    return true;
  }
  const prog = parseProgressJson(card.progress ?? card.progress_json ?? card.progressJson);
  return String(prog?.mode ?? "") === "batch_backtest";
}

/**
 * @param {{
 *   source?: string,
 *   debugSimulate?: boolean,
 *   signalAt?: string | null,
 *   signalAtMs?: number | null,
 *   messageCreatedAtMs?: number | null,
 *   createdAt?: string | null,
 *   row?: Record<string, unknown> | null,
 *   card?: Record<string, unknown> | null,
 *   nowMs?: number,
 *   maxAgeMs?: number,
 * }} ctx
 * @returns {{ blocked: boolean, reason?: string }}
 */
export function evaluateTelegramPushBlock(ctx = {}) {
  if (isNonLiveTelegramPushSource(ctx.source, ctx)) {
    return { blocked: true, reason: "non_live_ingest" };
  }
  if (isBatchBacktestSignalCard(ctx.card)) {
    return { blocked: true, reason: "batch_backtest" };
  }
  const signalMs = resolvePushSignalTimeMs(ctx);
  const nowMs = Number(ctx.nowMs) || Date.now();
  const maxAge = Number(ctx.maxAgeMs) || telegramPushMaxSignalAgeMs();
  if (signalMs == null) {
    return { blocked: true, reason: "missing_signal_time" };
  }
  if (isPushSignalTooOld(signalMs, nowMs, maxAge)) {
    return { blocked: true, reason: "signal_too_old" };
  }
  return { blocked: false };
}

/**
 * @param {Record<string, unknown>} card
 * @param {number} [nowMs]
 */
export function isCardEligibleForProfitTrailTelegram(card, nowMs = Date.now()) {
  const signalMs = resolvePushSignalTimeMs({
    row: card,
    signalAt: card?.signalAt ?? card?.signal_at,
    createdAt: card?.createdAt ?? card?.created_at,
  });
  if (signalMs == null) return false;
  return !isPushSignalTooOld(signalMs, nowMs, cardProfitTrailMaxSignalAgeMs());
}