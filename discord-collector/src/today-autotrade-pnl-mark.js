/**
 * 今日盈亏页：持仓中按现价浮盈浮亏（只读，不写库、不触发下单）。
 */
import { forceCloseEvalCardAtMark } from "./card-eval-pending-settle.js";
import {
  isProgressTerminal,
  parseProgressJson,
} from "./card-level-progress.js";
import { isShortDirection } from "./card-direction.js";
import {
  alignPnlWithOutcome,
  calcLeveragePnl,
  fetchFuturesPrice,
  parseEntryPrice,
} from "./card-price-fetch.js";
import {
  resolveMarkEntryPriceForDisplay,
  resolveTodayPnlMarkContext,
} from "./today-autotrade-pnl-display.js";

/** @param {string} code */
export function markOpenUserMessage(code) {
  switch (code) {
    case "closed":
      return "已结算";
    case "no_symbol":
      return "无币种";
    case "no_entry":
      return "无入场价";
    case "price_invalid":
      return "现价无效";
    case "price_fetch_failed":
      return "现价获取失败";
    default:
      return code || "失败";
  }
}

/** @param {Record<string, unknown>} card */
export function resolveMarkEntryPrice(card) {
  return resolveMarkEntryPriceForDisplay(card);
}

/**
 * 已入场：复用评估强制现价逻辑；未入场：计划入场价 × 现价。
 * @param {ReturnType<typeof import("./card-archive-service.js").archiveCardToClient>} card
 */
/**
 * @param {Record<string, unknown>} card
 * @param {{ leverageOverride?: number }} [opts]
 */
export async function computeTodayPnlOpenMark(card, opts = {}) {
  const levRaw = Number(opts.leverageOverride);
  const leverageOverride =
    Number.isFinite(levRaw) && levRaw > 0 ? levRaw : undefined;
  if (isProgressTerminal(card.progress)) {
    return { ok: false, skip: true, reason: "closed" };
  }
  const sym = String(card.symbol ?? "").trim();
  if (!sym) {
    return { ok: false, error: "no_symbol", markError: markOpenUserMessage("no_symbol") };
  }

  const markCtx = resolveTodayPnlMarkContext(card);
  const prog = parseProgressJson(card.progress);
  if (prog?.entryHitAt) {
    const markResult = await forceCloseEvalCardAtMark(card, { leverageOverride });
    if (markResult && markResult.pnlPct != null) {
      return {
        ok: true,
        pnlPct: Number(markResult.pnlPct),
        markPrice: markResult.settlementPrice ?? null,
        entryPrice: markResult.entryPriceUsed ?? null,
        isShort: markCtx.isShort,
        mode: "eval_force_mark",
      };
    }
    return {
      ok: false,
      error: "price_fetch_failed",
      markError: markOpenUserMessage("price_fetch_failed"),
    };
  }

  const entry = resolveMarkEntryPrice(card);
  if (entry == null || !Number.isFinite(entry) || entry <= 0) {
    return { ok: false, error: "no_entry", markError: markOpenUserMessage("no_entry") };
  }

  const { isShort, leverage: lev } = markCtx;
  const effectiveLev = leverageOverride ?? lev;

  try {
    const tick = await fetchFuturesPrice(sym);
    const px = Number(tick?.price);
    if (!Number.isFinite(px) || px <= 0) {
      return { ok: false, error: "price_invalid", markError: markOpenUserMessage("price_invalid") };
    }
    const pnl = calcLeveragePnl(entry, px, isShort, effectiveLev);
    const raw = pnl ? Math.round(pnl.pnlPctOnMargin * 100) / 100 : 0;
    const outcome = raw >= 0 ? "take_profit" : "stop_loss";
    const rounded = alignPnlWithOutcome(outcome, raw);
    return {
      ok: true,
      pnlPct: rounded,
      markPrice: px,
      entryPrice: entry,
      isShort,
      leverage: effectiveLev,
      mode: "planned_entry_mark",
    };
  } catch (e) {
    return {
      ok: false,
      error: "price_fetch_failed",
      markError: markOpenUserMessage("price_fetch_failed"),
      detail: String(/** @type {Error} */ (e).message ?? e),
    };
  }
}

/**
 * 实时带单合成行：按 entry × 现价 × 杠杆浮盈（不写库）。
 * @param {Record<string, unknown>} trade today-pnl 行（historyRowToTodayPnlCopyTrade）
 * @param {{ leverageOverride?: number }} [opts]
 */
export async function computeTodayPnlCopyOpenMark(trade, opts = {}) {
  const levOverrideRaw = Number(opts.leverageOverride);
  const leverageOverride =
    Number.isFinite(levOverrideRaw) && levOverrideRaw > 0 ? levOverrideRaw : undefined;
  if (trade.closed) {
    return { ok: false, skip: true, reason: "closed" };
  }
  const sym = String(trade.symbol ?? "").trim();
  if (!sym) {
    return { ok: false, error: "no_symbol", markError: markOpenUserMessage("no_symbol") };
  }

  const entry = parseEntryPrice(trade.entryPrice);
  if (entry == null || !Number.isFinite(entry) || entry <= 0) {
    return { ok: false, error: "no_entry", markError: markOpenUserMessage("no_entry") };
  }

  const levRaw = Number(trade.leverage);
  const baseLev =
    Number.isFinite(levRaw) && levRaw > 0 ? levRaw : resolveTodayPnlMarkContext(trade).leverage;
  const lev = leverageOverride ?? baseLev;
  const isShort = isShortDirection(String(trade.direction ?? ""));

  try {
    const tick = await fetchFuturesPrice(sym);
    const px = Number(tick?.price);
    if (!Number.isFinite(px) || px <= 0) {
      return { ok: false, error: "price_invalid", markError: markOpenUserMessage("price_invalid") };
    }
    const pnl = calcLeveragePnl(entry, px, isShort, lev);
    const raw = pnl ? Math.round(pnl.pnlPctOnMargin * 100) / 100 : 0;
    const outcome = raw >= 0 ? "take_profit" : "stop_loss";
    const rounded = alignPnlWithOutcome(outcome, raw);
    return {
      ok: true,
      pnlPct: rounded,
      markPrice: px,
      entryPrice: entry,
      isShort,
      leverage: lev,
      mode: "copy_trading_mark",
    };
  } catch (e) {
    return {
      ok: false,
      error: "price_fetch_failed",
      markError: markOpenUserMessage("price_fetch_failed"),
      detail: String(/** @type {Error} */ (e).message ?? e),
    };
  }
}