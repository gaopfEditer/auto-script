/**
 * 卡片批量清算：按信号时间查交易所 K 线，模拟入场与严格止盈止损结算。
 */
import {
  alignPnlWithOutcome,
  calcLeveragePnl,
  fetchKlinesForCard,
  parseEntryPrice,
  parseEntryRangeBounds,
  plannedEntryIsRange,
  parsePrice,
} from "./card-price-fetch.js";
import { isShortDirection } from "./card-direction.js";
import { getCardVerifyPlan, getVerifyWindowSpec, resolveVerifyMode } from "./card-verify-policy.js";
import {
  emptyProgress,
  parseProgressJson,
  resolveCardExecution,
} from "./card-level-progress.js";
import { hasEvaluatedYield, normalizeExecution, normalizePriceList } from "./discord-signal-execution.js";
import { resolveCardSignalAt } from "./discord-signal-card-service.js";
import { archiveCardToClient, normalizeCardSourceType } from "./card-archive-service.js";
import { archiveCardMatchesSourceTypes } from "./card-archive-list-cache.js";
import { detectAssetClass } from "./card-verify-policy.js";
import { telegramChannelEvalMessageTpslOnly } from "./telegram-channel-profiles.js";

export const LIQUIDATION_ENTRY_TOLERANCE_PCT = 0.5;
export const LIQUIDATION_DEFAULT_TP_SL_PCT = 5;
/** 缺止盈时：TP1/2/3 相对入场价涨跌幅（%） */
export const LIQUIDATION_DEFAULT_TP_PCTS = [0.05, 0.08, 0.12];
/** 缺 exitPlan 时的默认分批比例 */
export const LIQUIDATION_DEFAULT_TP_SIZE_PCTS = [0.3, 0.3, 0.4];
/** 限价入场最长等待：超时未触及则判未入场，且不再重复匹配 */
export const LIQUIDATION_ENTRY_WINDOW_MS = 12 * 60 * 60 * 1000;

import { resolveStatsLeverage } from "./card-symbol-leverage.js";

/**
 * 统计/清算杠杆：XAU 50x · BTC/ETH 100x · 其余 20x。
 * @param {unknown} symbol
 * @param {unknown} [assetClass]
 */
export function resolveLiquidationLeverage(symbol, assetClass) {
  return resolveStatsLeverage(symbol, assetClass);
}

/** @param {unknown} v */
export function isMarketEntryHint(v) {
  const s = String(v ?? "").trim();
  if (!s) return false;
  if (/市价|现价|市场价|market|当前价|现价入场/i.test(s)) return true;
  // 「2520 附近」有具体价位 → 限价附近，不是市价
  if (/附近/i.test(s)) return parseEntryPrice(s) == null;
  return false;
}

/**
 * @param {number} entry
 * @param {boolean} isShort
 * @param {number[]} tps
 * @param {number | null} sl
 */
export function applyDefaultTpSl(entry, isShort, tps, sl) {
  const slPct = LIQUIDATION_DEFAULT_TP_SL_PCT / 100;
  /** @type {number[]} */
  const outTps = [...tps];
  let outSl = sl;
  if (!outTps.length) {
    for (const pct of LIQUIDATION_DEFAULT_TP_PCTS) {
      outTps.push(isShort ? entry * (1 - pct) : entry * (1 + pct));
    }
  }
  if (outSl == null) {
    outSl = isShort ? entry * (1 + slPct) : entry * (1 - slPct);
  }
  return { tps: outTps, sl: outSl };
}

/**
 * 自动下单：信号止损若严于 minPct，放宽到至少 minPct（相对参考价）。
 * 多单：止损价更低更远；空单：止损价更高更远。
 * @param {number} refPrice 参考价（市价/成交价）
 * @param {number | null | undefined} sl
 * @param {boolean} isShort
 * @param {number} [minPct] 默认 5
 */
export function widenStopLossToMinPct(refPrice, sl, isShort, minPct = LIQUIDATION_DEFAULT_TP_SL_PCT) {
  if (!Number.isFinite(refPrice) || refPrice <= 0) return sl ?? null;
  const pct = Number(minPct);
  const ratio = (Number.isFinite(pct) && pct > 0 ? pct : LIQUIDATION_DEFAULT_TP_SL_PCT) / 100;
  const floorSl = isShort ? refPrice * (1 + ratio) : refPrice * (1 - ratio);
  const slNum = sl != null ? Number(sl) : NaN;
  if (!Number.isFinite(slNum) || slNum <= 0) return floorSl;
  if (isShort) {
    if (!isValidSlLevel(refPrice, slNum, true)) return floorSl;
    return Math.max(slNum, floorSl);
  }
  if (!isValidSlLevel(refPrice, slNum, false)) return floorSl;
  return Math.min(slNum, floorSl);
}

/** @param {Record<string, unknown>} card @param {ReturnType<typeof resolveCardExecution>} execution */
export function resolveCardExitPlan(card, execution) {
  const parsed =
    card.parsedJson && typeof card.parsedJson === "object"
      ? card.parsedJson
      : card.parsed_json && typeof card.parsed_json === "object"
        ? card.parsed_json
        : {};
  const plan = execution.planned?.exitPlan ?? parsed.exitPlan;
  return plan && typeof plan === "object" && !Array.isArray(plan)
    ? /** @type {Record<string, unknown>} */ (plan)
    : null;
}

/** @param {Record<string, unknown> | null} plan @param {number} n */
export function tpSizePctsForPlan(plan, n) {
  const count = Math.max(1, n);
  const raw = plan?.takeProfitSizePcts;
  if (Array.isArray(raw) && raw.length >= count) {
    return raw.slice(0, count).map((x) => {
      const v = Number(x);
      if (!Number.isFinite(v) || v <= 0) return 1 / count;
      return v > 1 ? v / 100 : v;
    });
  }
  if (count === LIQUIDATION_DEFAULT_TP_PCTS.length) {
    return [...LIQUIDATION_DEFAULT_TP_SIZE_PCTS];
  }
  return Array(count).fill(1 / count);
}

/**
 * @param {Record<string, unknown> | null} plan
 * @param {number} tpIndex
 * @param {number} entry
 * @param {number[]} tps
 */
export function slPriceAfterTpHit(plan, tpIndex, entry, tps) {
  const trail = plan?.slTrailAfterTp;
  if (!Array.isArray(trail)) return null;
  const rule = String(trail[tpIndex] ?? "").toLowerCase();
  if (rule === "entry") return entry;
  if ((rule === "tp1" || rule === "tp0") && tps[0] != null) return tps[0];
  return null;
}

/**
 * @param {Array<{ sizePct: number, price: number }>} tpHits
 * @param {number | null} sl
 * @param {number} entry
 * @param {boolean} isShort
 * @param {number} leverage
 */
/**
 * 分批止盈/止损后的 1× 价幅收益 %（Show 榜单用，不含杠杆）。
 */
export function sumPartialExitPriceMovePct(tpHits, sl, slHitAt, entry, isShort) {
  let pct = 0;
  let used = 0;
  const leg = (exitPx, w) => {
    if (!Number.isFinite(exitPx) || exitPx <= 0 || w <= 1e-9) return;
    const move = isShort
      ? ((entry - exitPx) / entry) * 100
      : ((exitPx - entry) / entry) * 100;
    pct += w * move;
    used += w;
  };
  for (const h of tpHits) {
    leg(Number(h.price), Number(h.sizePct) || 0);
  }
  if (slHitAt && sl != null && Number.isFinite(Number(sl))) {
    leg(Number(sl), Math.max(0, 1 - used));
  } else if (tpHits.length > 0 && used < 1 - 1e-9) {
    const last = tpHits[tpHits.length - 1];
    leg(Number(last?.price), Math.max(0, 1 - used));
  }
  return Math.round(pct * 100) / 100;
}

/** @param {number} entry @param {boolean} isShort @param {number[]} tps */
export function sortTakeProfitLevels(entry, isShort, tps) {
  const valid = tps.filter((tp) => isValidTpLevel(entry, tp, isShort));
  return [...valid].sort((a, b) => (isShort ? b - a : a - b));
}

export function sumPartialExitPnlPct(tpHits, sl, slHitAt, entry, isShort, leverage) {
  let pnlPct = 0;
  let used = 0;
  for (const h of tpHits) {
    const p = calcLeveragePnl(entry, h.price, isShort, leverage);
    const w = Number(h.sizePct) || 0;
    if (p && w > 0) pnlPct += w * p.pnlPctOnMargin;
    used += w;
  }
  if (slHitAt && sl != null) {
    const rem = Math.max(0, 1 - used);
    if (rem > 1e-9) {
      const p = calcLeveragePnl(entry, sl, isShort, leverage);
      if (p) pnlPct += rem * p.pnlPctOnMargin;
    }
  } else if (tpHits.length > 0 && used < 1 - 1e-9) {
    const last = tpHits[tpHits.length - 1];
    const rem = Math.max(0, 1 - used);
    const p = calcLeveragePnl(entry, last.price, isShort, leverage);
    if (p) pnlPct += rem * p.pnlPctOnMargin;
  }
  return Math.round(pnlPct * 100) / 100;
}

/** @param {number} entry @param {number} tp @param {boolean} isShort */
export function isValidTpLevel(entry, tp, isShort) {
  if (!Number.isFinite(entry) || !Number.isFinite(tp) || tp <= 0) return false;
  return isShort ? tp < entry : tp > entry;
}

/** @param {number} entry @param {number} sl @param {boolean} isShort */
export function isValidSlLevel(entry, sl, isShort) {
  if (!Number.isFinite(entry) || !Number.isFinite(sl) || sl <= 0) return false;
  return isShort ? sl > entry : sl < entry;
}

/**
 * 丢弃方向错误的止盈/止损，再补默认 ±5%。
 * @param {number} entry
 * @param {boolean} isShort
 * @param {number[]} tps
 * @param {number | null} sl
 */
export function sanitizeLiquidationLevels(entry, isShort, tps, sl) {
  const validTps = tps.filter((tp) => isValidTpLevel(entry, tp, isShort));
  const validSl = sl != null && isValidSlLevel(entry, sl, isShort) ? sl : null;
  return applyDefaultTpSl(entry, isShort, validTps, validSl);
}

/**
 * 只用卡片/消息里方向正确的止盈止损；缺失则不补默认 ±5%。
 * @param {number} entry
 * @param {boolean} isShort
 * @param {number[]} tps
 * @param {number | null} sl
 */
export function sanitizeLiquidationLevelsMessageOnly(entry, isShort, tps, sl) {
  const validTps = tps.filter((tp) => isValidTpLevel(entry, tp, isShort));
  const validSl = sl != null && isValidSlLevel(entry, sl, isShort) ? sl : null;
  return { tps: validTps, sl: validSl };
}

/** @param {number} a @param {number} b @param {number} ref */
function priceNear(a, b, ref) {
  const tol = Math.max(ref * 0.0005, 1e-8);
  return Math.abs(a - b) <= tol;
}

/**
 * 按结算价相对入场/止盈/止损严格归类（禁止「止损 + 正收益」矛盾展示）。
 * @param {number} entry
 * @param {number} exit
 * @param {boolean} isShort
 * @param {number | null} sl
 * @param {number[]} tps
 */
export function classifyOutcomeByExit(entry, exit, isShort, sl, tps) {
  if (!Number.isFinite(entry) || !Number.isFinite(exit)) return "pending";
  if (sl != null && isValidSlLevel(entry, sl, isShort) && priceNear(exit, sl, entry)) {
    return "stop_loss";
  }
  for (const tp of tps) {
    if (isValidTpLevel(entry, tp, isShort) && priceNear(exit, tp, entry)) {
      return "take_profit";
    }
  }
  const spotMove = isShort ? (entry - exit) / entry : (exit - entry) / entry;
  if (spotMove > 1e-6) return "take_profit";
  if (spotMove < -1e-6) return "stop_loss";
  return "pending";
}

/**
 * 单根 K 线内：open 更接近哪一侧先触达（严格价序，避免误标止损）。
 * @param {number} open
 * @param {boolean} isShort
 * @param {number | null} sl
 * @param {number[]} tpPrices
 */
function isTpHitBeforeSl(open, isShort, sl, tpPrices) {
  if (!Number.isFinite(open) || sl == null || !tpPrices.length) return false;
  const slDist = Math.abs(sl - open);
  const minTpDist = Math.min(...tpPrices.map((tp) => Math.abs(tp - open)));
  return minTpDist < slDist;
}

/**
 * @param {boolean} isShort
 * @param {number} high
 * @param {number} low
 * @param {number} level
 * @param {'entry'|'sl'|'tp'} kind
 */
function touchesLevel(isShort, high, low, level, kind) {
  if (!Number.isFinite(level)) return false;
  if (kind === "entry") return isShort ? high >= level : low <= level;
  if (kind === "sl") return isShort ? high >= level : low <= level;
  return isShort ? low <= level : high >= level;
}

/**
 * @param {Array<{ open?: number, high: number, low: number, close?: number, ts?: number }>} klines
 * @param {number} signalMs
 */
function marketPriceAtSignal(klines, signalMs) {
  const sorted = [...klines].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
  const bar = sorted.find((k) => (k.ts ?? 0) >= signalMs) ?? sorted[0];
  if (!bar) return null;
  const p = Number(bar.open ?? bar.close ?? bar.high ?? bar.low);
  return Number.isFinite(p) && p > 0 ? p : null;
}

/**
 * @param {string} note
 * @param {{ leverage: number, marketAtSignal?: number | null, plannedEntry?: number | null, isShort?: boolean }} ctx
 */
function buildNotEnteredResult(note, ctx) {
  const { leverage, marketAtSignal = null, plannedEntry = null, isShort = false } = ctx;
  return {
    mode: "liquidation",
    entered: false,
    status: "not_entered",
    outcome: "pending",
    pnlPct: 0,
    leverage,
    marketAtSignal,
    plannedEntry,
    note,
    isShort,
    progress: emptyProgress({
      status: "not_entered",
      outcome: "pending",
      pnlPct: 0,
      leverage,
      note,
      lastPrice: marketAtSignal,
      mode: "liquidation",
      entryWindowMs: LIQUIDATION_ENTRY_WINDOW_MS,
    }),
  };
}

/**
 * @param {Record<string, unknown>} card
 * @param {Array<{ open?: number, high: number, low: number, close?: number, ts?: number }>} klines
 * @param {{ signalMs: number, maxEndMs?: number, entryTolerancePct?: number, ignoreEntryDeadline?: boolean, forcedEntry?: { price: number, hitAt?: string }, fixedLevels?: { tps: number[], sl: number } }} opts
 */
export function evaluateLiquidation(card, klines, opts) {
  const signalMs = Number(opts.signalMs);
  const execution = resolveCardExecution(card);
  const isShort = isShortDirection(execution.direction);
  const leverage = resolveLiquidationLeverage(
    card.symbol,
    card.assetClass ?? card.asset_class ?? detectAssetClass(card.symbol, card.parsedJson, execution, card.rawContent)
  );
  const plannedEntryRaw = execution.planned?.entryPrice;
  const marketHint = isMarketEntryHint(plannedEntryRaw);
  const plannedEntry = parseEntryPrice(plannedEntryRaw);
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  const entryDeadlineMs = signalMs + LIQUIDATION_ENTRY_WINDOW_MS;

  const sorted = [...klines].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
  if (!sorted.length) {
    return {
      mode: "liquidation",
      error: "no_klines",
      entered: false,
      status: "watching",
      outcome: "pending",
      pnlPct: 0,
      leverage,
      note: "无 K 线",
    };
  }

  const marketAtSignal = marketPriceAtSignal(sorted, signalMs);
  if (marketAtSignal == null) {
    return {
      mode: "liquidation",
      error: "no_market_price",
      entered: false,
      status: "watching",
      outcome: "pending",
      pnlPct: 0,
      leverage,
      note: "无法取市价",
    };
  }

  /** @type {string | null} */
  let entryHitAt = null;
  /** @type {number | null} */
  let entryPriceUsed = null;

  const entryTol = Number(opts.entryTolerancePct);
  const entryTolerancePct =
    Number.isFinite(entryTol) && entryTol > 0 ? entryTol : LIQUIDATION_ENTRY_TOLERANCE_PCT;
  const entryDeadline = opts.ignoreEntryDeadline
    ? Number.isFinite(Number(opts.maxEndMs))
      ? Number(opts.maxEndMs)
      : nowMs
    : entryDeadlineMs;

  if (
    opts.forcedEntry &&
    opts.forcedEntry.price != null &&
    Number.isFinite(Number(opts.forcedEntry.price))
  ) {
    entryHitAt =
      typeof opts.forcedEntry.hitAt === "string"
        ? opts.forcedEntry.hitAt
        : new Date(signalMs).toISOString();
    entryPriceUsed = Number(opts.forcedEntry.price);
  } else if (marketHint || plannedEntry == null) {
    entryHitAt = new Date(signalMs).toISOString();
    entryPriceUsed = marketAtSignal;
  } else {
    const entryRange = plannedEntryIsRange(plannedEntryRaw)
      ? parseEntryRangeBounds(plannedEntryRaw)
      : null;
  if (entryRange) {
      const touch = isShort ? entryRange.low : entryRange.high;
      const fill = isShort ? entryRange.high : entryRange.low;
      for (const k of sorted) {
        const kTs = k.ts ?? 0;
        if (kTs < signalMs) continue;
        if (kTs > entryDeadline) break;
        const high = Number(k.high);
        const low = Number(k.low);
        if (!Number.isFinite(high) || !Number.isFinite(low)) continue;
        if (touchesLevel(isShort, high, low, touch, "entry")) {
          entryHitAt = k.ts ? new Date(k.ts).toISOString() : nowIso;
          entryPriceUsed = fill;
          break;
        }
      }
    } else {
      const diffPct = (Math.abs(marketAtSignal - plannedEntry) / plannedEntry) * 100;
      if (diffPct <= entryTolerancePct) {
        entryHitAt = new Date(signalMs).toISOString();
        entryPriceUsed = marketAtSignal;
      } else {
        for (const k of sorted) {
          const kTs = k.ts ?? 0;
          if (kTs < signalMs) continue;
          if (kTs > entryDeadline) break;
          const high = Number(k.high);
          const low = Number(k.low);
          if (!Number.isFinite(high) || !Number.isFinite(low)) continue;
          if (touchesLevel(isShort, high, low, plannedEntry, "entry")) {
            entryHitAt = k.ts ? new Date(k.ts).toISOString() : nowIso;
            entryPriceUsed = plannedEntry;
            break;
          }
        }
      }
    }
  }

  if (!entryHitAt || entryPriceUsed == null) {
    if (!opts.ignoreEntryDeadline && nowMs < entryDeadlineMs) {
      return {
        mode: "liquidation",
        skipped: true,
        reason: "awaiting_entry",
        entered: false,
        status: "watching",
        outcome: "pending",
        pnlPct: 0,
        leverage,
        marketAtSignal,
        plannedEntry: plannedEntry ?? null,
        note: "等待入场（12小时内）",
        isShort,
        entryDeadlineMs,
      };
    }
    return buildNotEnteredResult("12小时内未入场", {
      leverage,
      marketAtSignal,
      plannedEntry: plannedEntry ?? null,
      isShort,
    });
  }

  let sl = parsePrice(execution.planned?.stopLossPrice);
  /** @type {number[]} */
  let tps = (execution.planned?.takeProfitPrices ?? [])
    .map((p) => parsePrice(p))
    .filter((x) => x != null);
  const fixedLevels = opts.fixedLevels;
  if (
    fixedLevels &&
    typeof fixedLevels === "object" &&
    Array.isArray(fixedLevels.tps) &&
    fixedLevels.sl != null
  ) {
    tps = fixedLevels.tps.map((x) => Number(x)).filter((x) => Number.isFinite(x) && x > 0);
    sl = Number(fixedLevels.sl);
  } else {
    const messageOnly =
      telegramChannelEvalMessageTpslOnly(card.channelId ?? card.channel_id) ||
      Boolean(card.parsedJson?.evalMessageTpslOnly ?? card.parsed_json?.evalMessageTpslOnly);
    const sanitized = messageOnly
      ? sanitizeLiquidationLevelsMessageOnly(entryPriceUsed, isShort, tps, sl)
      : sanitizeLiquidationLevels(entryPriceUsed, isShort, tps, sl);
    tps = sortTakeProfitLevels(entryPriceUsed, isShort, sanitized.tps);
    sl = sanitized.sl;
  }

  const exitPlan = resolveCardExitPlan(card, execution);
  const tpSizePcts = tpSizePctsForPlan(exitPlan, tps.length);
  const n = Math.max(tps.length, 1);
  const sizePct = 1 / n;
  /** @type {Array<{ index: number, price: number, hitAt: string, sizePct: number }>} */
  const tpHits = [];
  /** @type {Set<number>} */
  const hitIdx = new Set();
  let slHitAt = null;
  /** @type {number | null} */
  let settlementPrice = null;
  /** @type {string} */
  let settlementAt = "";
  /** @type {string} */
  let outcome = "pending";

  const entryMs = Date.parse(entryHitAt);

  /** @param {string} hitAt @param {number} high @param {number} low @param {number} remaining */
  function applyStopLoss(hitAt, high, low, remaining) {
    if (remaining <= 1e-9 || sl == null || !touchesLevel(isShort, high, low, sl, "sl")) return false;
    slHitAt = hitAt;
    settlementPrice = sl;
    settlementAt = hitAt;
    outcome = "stop_loss";
    return true;
  }

  /** @param {string} hitAt @param {number} high @param {number} low */
  function applyTakeProfitTouches(hitAt, high, low) {
    for (let i = 0; i < tps.length; i++) {
      if (hitIdx.has(i)) continue;
      const tp = tps[i];
      if (!touchesLevel(isShort, high, low, tp, "tp")) continue;
      hitIdx.add(i);
      const pct = tpSizePcts[i] ?? sizePct;
      tpHits.push({ index: i, price: tp, hitAt, sizePct: pct });
      const nextSl = slPriceAfterTpHit(exitPlan, i, entryPriceUsed, tps);
      if (nextSl != null && Number.isFinite(nextSl)) {
        sl = nextSl;
      }
    }
  }

  const maxEndMs = Number(opts.maxEndMs);
  for (const k of sorted) {
    if ((k.ts ?? 0) < entryMs - 1) continue;
    if (Number.isFinite(maxEndMs) && (k.ts ?? 0) > maxEndMs) break;
    const hitAt = k.ts ? new Date(k.ts).toISOString() : nowIso;
    const high = Number(k.high);
    const low = Number(k.low);
    const open = Number(k.open ?? (high + low) / 2);
    if (!Number.isFinite(high) || !Number.isFinite(low)) continue;

    const remaining = Math.max(0, 1 - tpHits.reduce((s, h) => s + (h.sizePct || 0), 0));
    const slTouch =
      remaining > 1e-9 && sl != null && touchesLevel(isShort, high, low, sl, "sl");
    /** @type {number[]} */
    const pendingTpIdx = [];
    for (let i = 0; i < tps.length; i++) {
      if (hitIdx.has(i)) continue;
      if (touchesLevel(isShort, high, low, tps[i], "tp")) pendingTpIdx.push(i);
    }

    if (slTouch && pendingTpIdx.length > 0) {
      applyTakeProfitTouches(hitAt, high, low);
      if (hitIdx.size >= tps.length && tps.length > 0) {
        const lastTp = tpHits[tpHits.length - 1];
        settlementPrice = lastTp?.price ?? tps[tps.length - 1];
        settlementAt = lastTp?.hitAt ?? hitAt;
        outcome = "take_profit";
        break;
      }
      const remainingAfterTp = Math.max(
        0,
        1 - tpHits.reduce((s, h) => s + (h.sizePct || 0), 0),
      );
      if (applyStopLoss(hitAt, high, low, remainingAfterTp)) {
        break;
      }
    } else if (slTouch && applyStopLoss(hitAt, high, low, remaining)) {
      break;
    } else {
      applyTakeProfitTouches(hitAt, high, low);
    }

    if (hitIdx.size >= tps.length && tps.length > 0) {
      const lastTp = tpHits[tpHits.length - 1];
      settlementPrice = lastTp?.price ?? tps[tps.length - 1];
      settlementAt = lastTp?.hitAt ?? hitAt;
      outcome = "take_profit";
      break;
    }
  }

  if (outcome === "pending" && tpHits.length > 0) {
    const lastTp = tpHits[tpHits.length - 1];
    settlementPrice = lastTp?.price ?? null;
    settlementAt = lastTp?.hitAt ?? "";
    outcome = "take_profit";
  }

  /** @type {import("./card-level-progress.js").ProgressStatus} */
  let status = "entered";
  if (slHitAt) status = "closed_sl";
  else if (tps.length > 0 && hitIdx.size >= tps.length) status = "closed_tp";
  else if (tpHits.length > 0) status = "partial_tp";

  // 分批止盈 + 移动止损：按各档 sizePct 加权；否则整仓结算价
  let roundedPnl = 0;
  let pnlLabel = "0%";
  if (entryPriceUsed != null) {
    const usePartial =
      Boolean(exitPlan?.defaultApplied) ||
      tpHits.some((h, i) => Math.abs((h.sizePct || 0) - (tpSizePcts[i] ?? sizePct)) > 1e-6);
    if (usePartial && (tpHits.length > 0 || slHitAt)) {
      roundedPnl = sumPartialExitPnlPct(
        tpHits,
        sl,
        slHitAt,
        entryPriceUsed,
        isShort,
        leverage
      );
      roundedPnl = alignPnlWithOutcome(outcome, roundedPnl);
      pnlLabel = `${roundedPnl >= 0 ? "+" : ""}${roundedPnl.toFixed(2)}% (@${leverage}x)`;
    } else if (settlementPrice != null) {
      if (tps.length > 0 && hitIdx.size >= tps.length) {
        outcome = "take_profit";
        const lastTp = tpHits[tpHits.length - 1];
        if (lastTp) settlementPrice = lastTp.price;
      } else {
        const classified = classifyOutcomeByExit(entryPriceUsed, settlementPrice, isShort, sl, tps);
        if (classified !== "pending") outcome = classified;
      }
      const strictPnl = calcLeveragePnl(entryPriceUsed, settlementPrice, isShort, leverage);
      if (strictPnl) {
        roundedPnl = alignPnlWithOutcome(
          outcome,
          Math.round(strictPnl.pnlPctOnMargin * 100) / 100
        );
        pnlLabel = `${roundedPnl >= 0 ? "+" : ""}${roundedPnl.toFixed(2)}% (@${leverage}x)`;
      }
    }
  }

  if (outcome === "take_profit") {
    status =
      tps.length > 0 && hitIdx.size >= tps.length
        ? "closed_tp"
        : tpHits.length > 0
          ? "partial_tp"
          : "entered";
  } else if (outcome === "stop_loss") {
    status = "closed_sl";
  }

  const pnl =
    settlementPrice != null && entryPriceUsed != null
      ? calcLeveragePnl(entryPriceUsed, settlementPrice, isShort, leverage)
      : null;

  const progress = emptyProgress({
    entryHitAt,
    entryPriceUsed,
    tpHits,
    slHitAt,
    slPrice: sl,
    status,
    lastCheckAt: nowIso,
    lastPrice: settlementPrice ?? marketAtSignal,
    pnlPct: roundedPnl,
    outcome: outcome === "pending" ? "pending" : outcome,
    sizePct,
    leverage,
    note: outcome === "pending" ? "窗口内未触达止盈止损" : undefined,
    mode: "liquidation",
  });

  return {
    mode: "liquidation",
    entered: true,
    status,
    outcome,
    isShort,
    leverage,
    marketAtSignal,
    plannedEntry: plannedEntry ?? null,
    entryPriceUsed,
    entryHitAt,
    takeProfits: tps,
    stopLoss: sl,
    tpHits,
    slHitAt,
    settlementPrice,
    settlementAt,
    pnlPct: roundedPnl,
    pnlLabel: pnl?.pnlLabel ?? pnlLabel,
    note:
      outcome === "stop_loss"
        ? "止损结算"
        : outcome === "take_profit"
          ? "止盈结算"
          : "窗口内未触达止盈止损",
    progress,
  };
}

/**
 * @param {ReturnType<typeof archiveCardToClient>} card
 */
export function shouldSkipLiquidation(card) {
  const ex = normalizeExecution(card.execution);
  if (hasEvaluatedYield(ex)) return "evaluated_yield";
  if (ex.outcome && ex.outcome !== "pending") return "outcome_set";

  const progress = parseProgressJson(card.progress);
  if (progress && String(progress.mode) === "liquidation") return "already_liquidated";

  const bt =
    card.backtest && typeof card.backtest === "object"
      ? /** @type {Record<string, unknown>} */ (card.backtest)
      : null;
  if (bt && String(bt.mode) === "liquidation") return "already_liquidated";

  const a = ex.actual;
  if (a?.buyPrice && a?.sellPrice && !ex.autoEval) return "manual_eval";
  return null;
}

/** @param {number | null | undefined} n */
function formatPriceLevel(n) {
  if (n == null || !Number.isFinite(n)) return "";
  const abs = Math.abs(n);
  let digits = 8;
  if (abs >= 1000) digits = 2;
  else if (abs >= 1) digits = 4;
  else if (abs >= 0.01) digits = 6;
  return String(Number(n.toFixed(digits)));
}

/**
 * @param {ReturnType<typeof archiveCardToClient>} card
 * @param {ReturnType<typeof evaluateLiquidation>} result
 */
export function buildLiquidationPatch(card, result) {
  const ex = normalizeExecution(card.execution, card.parsedJson ?? card.parsed_json);
  const parsed =
    card.parsedJson && typeof card.parsedJson === "object"
      ? card.parsedJson
      : card.parsed_json && typeof card.parsed_json === "object"
        ? card.parsed_json
        : {};
  const entry = result.entryPriceUsed;
  const tps = Array.isArray(result.takeProfits) ? result.takeProfits : [];
  const sl = result.stopLoss;
  const parsedTp = normalizePriceList(parsed.takeProfits ?? parsed.targets);
  const parsedSl = String(parsed.stopLoss ?? "").trim();
  const parsedEntry = String(parsed.entry ?? "").trim();
  const plannedTpStrings = (parsedTp.length > tps.length ? parsedTp : tps).map((p) =>
    /[-~–—]/.test(String(p)) ? String(p) : formatPriceLevel(Number(p))
  );
  const plannedSlString = parsedSl || (sl != null ? formatPriceLevel(Number(sl)) : "");
  const preserveEntryRange = plannedEntryIsRange(ex.planned?.entryPrice) || plannedEntryIsRange(parsedEntry);
  const entryString = entry != null ? formatPriceLevel(Number(entry)) : String(ex.planned?.entryPrice ?? "");

  const plannedPatch = {
    ...ex.planned,
    entryPrice: preserveEntryRange ? String(ex.planned?.entryPrice || parsedEntry) : entryString,
    takeProfitPrices: plannedTpStrings.map((p) => String(p).replace(/\$/g, "")),
    stopLossPrice: plannedSlString,
  };

  /** @type {Record<string, unknown>} */
  const patch = {
    progressJson: {
      ...(result.progress && typeof result.progress === "object" ? result.progress : {}),
      mode: "liquidation",
      settledAt: new Date().toISOString(),
    },
    backtestJson: {
      mode: "liquidation",
      outcome: result.outcome,
      settlementPrice: result.settlementPrice ?? null,
      entry: result.entryPriceUsed ?? null,
      pnlPct: result.pnlPct ?? 0,
      pnlLabel: result.pnlLabel ?? null,
      leverage: result.leverage,
      marketAtSignal: result.marketAtSignal ?? null,
      plannedEntry: result.plannedEntry ?? null,
      takeProfits: result.takeProfits ?? [],
      stopLoss: result.stopLoss ?? null,
      note: result.note ?? null,
      entered: result.entered,
      status: result.status,
      settledAt: new Date().toISOString(),
      autoEval: true,
    },
  };

  if (result.entered && (result.outcome === "take_profit" || result.outcome === "stop_loss")) {
    const exit = result.settlementPrice;
    if (entry != null && exit != null) {
      const exitStr = formatPriceLevel(Number(exit));
      /** @type {string[]} */
      const actualTp =
        result.outcome === "take_profit"
          ? (result.tpHits?.length
              ? result.tpHits.map((h) => formatPriceLevel(Number(h.price)))
              : plannedTpStrings)
          : [...(ex.actual?.takeProfitPrices ?? [])];
      const actualSl =
        result.outcome === "stop_loss"
          ? plannedSlString || exitStr
          : plannedSlString || String(ex.actual?.stopLossPrice ?? "");

      patch.executionJson = {
        ...ex,
        planned: plannedPatch,
        outcome: result.outcome,
        outcomeNote: result.note ?? "",
        actual: {
          ...ex.actual,
          buyPrice: entryString,
          sellPrice: exitStr,
          takeProfitPrices: actualTp,
          stopLossPrice: actualSl,
          exitPrice: exitStr,
          closedAt: result.settlementAt ?? ex.actual?.closedAt ?? null,
        },
        autoEval: {
          source: "liquidation",
          pnlPct: result.pnlPct,
          settlementPrice: exit,
          at: result.settlementAt ?? null,
        },
      };
    }
  } else if (result.entered) {
    patch.executionJson = {
      ...ex,
      planned: plannedPatch,
      outcome: ex.outcome && ex.outcome !== "pending" ? ex.outcome : "pending",
      outcomeNote: result.note ?? ex.outcomeNote ?? "",
      autoEval: {
        source: "liquidation",
        pnlPct: result.pnlPct ?? 0,
        note: result.note ?? "",
        at: result.settlementAt ?? null,
      },
    };
  } else if (!result.entered) {
    const note = String(result.note ?? "未入场");
    patch.executionJson = {
      ...ex,
      outcome: "pending",
      outcomeNote: note,
      autoEval: {
        source: "liquidation",
        pnlPct: 0,
        note,
      },
    };
  }

  return patch;
}

/**
 * 是否含有可清空的自动清算结果（非手动评价）。
 * @param {ReturnType<typeof archiveCardToClient>} card
 */
export function hasLiquidationSettlement(card) {
  const progress = parseProgressJson(card.progress);
  if (progress && String(progress.mode) === "liquidation") return true;
  const bt =
    card.backtest && typeof card.backtest === "object"
      ? /** @type {Record<string, unknown>} */ (card.backtest)
      : null;
  if (bt && String(bt.mode) === "liquidation") return true;
  const ex = normalizeExecution(card.execution);
  const rawEx = card.execution;
  if (rawEx && typeof rawEx === "object" && rawEx.autoEval) {
    const src = String(/** @type {Record<string, unknown>} */ (rawEx.autoEval).source ?? "");
    if (src === "liquidation") return true;
  }
  return false;
}

/**
 * 清空自动清算写入的 progress / backtest / execution，便于重新清算。
 * @param {ReturnType<typeof archiveCardToClient>} card
 */
export function buildClearLiquidationPatch(card) {
  const ex = normalizeExecution(card.execution);
  const rawEx =
    card.execution && typeof card.execution === "object"
      ? /** @type {Record<string, unknown>} */ (card.execution)
      : null;
  const autoEval = rawEx?.autoEval;
  const wasLiquidation =
    hasLiquidationSettlement(card) ||
    (autoEval &&
      typeof autoEval === "object" &&
      String(/** @type {Record<string, unknown>} */ (autoEval).source ?? "") === "liquidation");

  /** @type {Record<string, unknown>} */
  const patch = {
    progressJson: null,
    backtestJson: null,
  };

  if (!wasLiquidation) {
    return patch;
  }

  const clearedEx = {
    ...ex,
    outcome: "pending",
    outcomeNote: "",
  };
  if (autoEval) {
    delete /** @type {Record<string, unknown>} */ (clearedEx).autoEval;
  }
  if (wasLiquidation) {
    clearedEx.actual = {
      ...ex.actual,
      buyPrice: "",
      sellPrice: "",
      takeProfitPrices: [],
      stopLossPrice: "",
      exitPrice: "",
      closedAt: null,
    };
  }

  patch.executionJson = clearedEx;
  return patch;
}

/**
 * @param {ReturnType<typeof import("./store.js").openStore>} store
 * @param {ReturnType<typeof import("./logger.js").createLogger>} log
 * @param {{ cardIds?: number[] }} opts
 * @param {{ onCardUpdated?: (id: number) => void | Promise<void> }} [hooks]
 */
export async function runBatchClearLiquidation(store, log, opts = {}, hooks = {}) {
  const ids = (opts.cardIds ?? [])
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id) && id > 0);
  if (!ids.length) return { ok: false, error: "cardIds required" };

  let cleared = 0;
  let skipped = 0;
  /** @type {Array<Record<string, unknown>>} */
  const items = [];

  for (const id of ids) {
    const row = await store.getSignalCardById(id);
    if (!row) {
      skipped += 1;
      items.push({ id, skipped: "not_found" });
      continue;
    }
    const card = archiveCardToClient(row);
    if (!hasLiquidationSettlement(card)) {
      skipped += 1;
      items.push({ id, symbol: card.symbol, skipped: "no_liquidation" });
      continue;
    }
    const patch = buildClearLiquidationPatch(card);
    await store.updateSignalCard(id, patch);
    if (hooks.onCardUpdated) await hooks.onCardUpdated(id);
    cleared += 1;
    log.info(`清空卡片清算 #${id} ${card.symbol}`);
    items.push({ id, symbol: card.symbol, cleared: true });
  }

  return { ok: true, cleared, skipped, total: ids.length, items };
}

/** @param {number} ms */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 清算用行情计划：USDT 永续一律走 crypto（避免 HYPE 等误标 stock）。
 * @param {ReturnType<typeof archiveCardToClient>} card
 */
export function resolveLiquidationPlan(card) {
  const plan = getCardVerifyPlan(card);
  const sym = String(card.symbol ?? "").trim().toUpperCase();
  if (/(USDT|USDC|BUSD)$/.test(sym)) {
    const assetClass = "crypto";
    const verifyMode = resolveVerifyMode(assetClass, card.verifyMode ?? card.verify_mode);
    return {
      skip: false,
      assetClass,
      verifyMode,
      window: getVerifyWindowSpec(verifyMode),
    };
  }
  if (plan.assetClass === "stock") {
    return { skip: true, reason: "stock_no_market", assetClass: "stock" };
  }
  return { skip: false, ...plan };
}

/**
 * @param {ReturnType<typeof archiveCardToClient>} card
 */
export async function liquidateCard(card) {
  const plan = resolveLiquidationPlan(card);
  if (plan.skip) {
    return { skipped: true, reason: plan.reason ?? "stock_no_market", mode: "liquidation" };
  }
  const signalAt = resolveCardSignalAt(card) ?? card.signalAt ?? card.createdAt;
  const signalMs = signalAt ? Date.parse(String(signalAt)) : NaN;
  if (!Number.isFinite(signalMs)) {
    return { error: "invalid_signal_at", mode: "liquidation" };
  }
  const sym = String(card.symbol ?? "").trim();
  if (!sym) return { error: "no_symbol", mode: "liquidation" };

  const endMs = Math.min(Date.now(), signalMs + plan.window.durationMs);
  const klines = await fetchKlinesForCard(
    sym,
    plan.assetClass,
    signalMs,
    endMs,
    plan.window.klineInterval
  );
  return evaluateLiquidation(card, klines, { signalMs });
}

/**
 * @param {ReturnType<typeof import("./store.js").openStore>} store
 * @param {ReturnType<typeof import("./logger.js").createLogger>} log
 * @param {{ fromMs?: number, toMs?: number, channelId?: string, sourceType?: string, sourceTypes?: string[], source?: string, symbol?: string, limit?: number, cardIds?: number[] }} opts
 * @param {{ onCardUpdated?: (id: number) => void | Promise<void> }} [hooks]
 */
export async function runBatchLiquidation(store, log, opts = {}, hooks = {}) {
  const fromMs = Number(opts.fromMs);
  const toMs = Number(opts.toMs);
  const limit = Math.min(500, Math.max(1, Number(opts.limit) || 300));
  const channelId = String(opts.channelId ?? "").trim();
  const cardIds = (opts.cardIds ?? [])
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id) && id > 0);

  if (!store.listCardsForEval && !store.listSignalCards) {
    return { ok: false, error: "store unavailable" };
  }

  const sourceTypes = Array.isArray(opts.sourceTypes)
    ? opts.sourceTypes.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
    : [];
  const sourceFilter = String(opts.sourceType ?? opts.source ?? "").trim().toLowerCase();
  const srcList = sourceTypes.length ? sourceTypes : sourceFilter ? [sourceFilter] : [];
  const symbolFilter = String(opts.symbol ?? "").trim().toUpperCase();

  /** @type {Awaited<ReturnType<typeof store.listCardsForEval>>} */
  let rows = [];

  if (cardIds.length) {
    for (const id of cardIds) {
      const row = await store.getSignalCardById(id);
      if (row) rows.push(row);
    }
  } else if (store.listCardsForEval) {
    rows = await store.listCardsForEval({
      fromMs: Number.isFinite(fromMs) ? fromMs : Date.now() - 7 * 86400000,
      toMs: Number.isFinite(toMs) ? toMs : Date.now(),
      channelId: channelId || undefined,
      limit: Math.min(500, limit * 3),
    });
  } else if (store.listSignalCards) {
    rows = await store.listSignalCards({
      fromMs: Number.isFinite(fromMs) ? fromMs : Date.now() - 7 * 86400000,
      toMs: Number.isFinite(toMs) ? toMs : Date.now(),
      channelId: channelId || undefined,
      sourceTypes: srcList.length ? srcList : undefined,
      symbol: symbolFilter || undefined,
      limit,
    });
  }

  if (!cardIds.length && (srcList.length || symbolFilter)) {
    rows = rows.filter((row) => {
      const st = normalizeCardSourceType(row.source_type ?? row.sourceType ?? "");
      if (srcList.length && !archiveCardMatchesSourceTypes(st, srcList)) return false;
      if (symbolFilter) {
        const s = String(row.symbol ?? "").toUpperCase();
        const bare = symbolFilter.replace(/USDT$/, "");
        if (!s.includes(bare)) return false;
      }
      return true;
    });
  }
  if (!cardIds.length) {
    rows = rows.slice(0, limit);
  }

  let processed = 0;
  let skipped = 0;
  let failed = 0;
  /** @type {Array<Record<string, unknown>>} */
  const items = [];

  log.info(
    `卡片清算开始 range=${Number.isFinite(fromMs) ? new Date(fromMs).toISOString() : "?"}..${Number.isFinite(toMs) ? new Date(toMs).toISOString() : "?"} total=${rows.length}`
  );

  for (const row of rows) {
    const card = archiveCardToClient(row);
    const skip = shouldSkipLiquidation(card);
    if (skip) {
      skipped += 1;
      items.push({ id: card.id, symbol: card.symbol, skipped: skip });
      continue;
    }

    try {
      const result = await liquidateCard(card);
      if (result.skipped || result.error) {
        skipped += 1;
        log.info(
          `卡片清算跳过 #${card.id} ${card.symbol} ${result.reason ?? result.error ?? "skipped"}`
        );
        items.push({
          id: card.id,
          symbol: card.symbol,
          skipped: result.reason ?? result.error ?? "skipped",
        });
        continue;
      }

      const patch = buildLiquidationPatch(card, result);
      await store.updateSignalCard(card.id, patch);
      if (hooks.onCardUpdated) await hooks.onCardUpdated(card.id);
      processed += 1;
      log.info(
        `卡片清算 #${card.id} ${card.symbol} ${result.status} outcome=${result.outcome} pnl=${result.pnlPct}% entry=${result.entryPriceUsed ?? "-"} exit=${result.settlementPrice ?? "-"}`
      );
      items.push({
        id: card.id,
        symbol: card.symbol,
        status: result.status,
        outcome: result.outcome,
        pnlPct: result.pnlPct,
        entered: result.entered,
        note: result.note,
      });
    } catch (e) {
      failed += 1;
      const msg = String(/** @type {Error} */ (e).message ?? e);
      log.warn(`卡片清算失败 #${card.id} ${card.symbol}: ${msg}`);
      items.push({ id: card.id, symbol: card.symbol, error: msg });
    }
    await sleep(400);
  }

  const errorHints = [...new Set(items.map((i) => String(i.error ?? "")).filter(Boolean))].slice(0, 5);

  log.info(`卡片清算完成 processed=${processed} skipped=${skipped} failed=${failed} total=${rows.length}`);

  return {
    ok: true,
    processed,
    skipped,
    failed,
    total: rows.length,
    items,
    errorHints,
  };
}
