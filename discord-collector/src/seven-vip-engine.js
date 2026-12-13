/**
 * Seven VIP 可执行状态机：2/3@TP1 + 1/3@TP2、TP1 后止损→进场价、一次回补、72h 超时。
 * 纯函数 + 意图列表；不直接调交易所。
 */
import { isLongDirection, isShortDirection } from "./card-direction.js";
import {
  SEVEN_VIP_MAX_HOLD_MS,
  isSevenVipMajorSymbol,
} from "./seven-vip-constants.js";
import {
  parseSevenVipPlanLevels,
  resolveSevenVipReentryStop,
} from "./seven-vip-parse.js";

/** @typedef {"primary"|"reentry_pending"|"reentry_open"|"closed"} SevenLeg */

/**
 * @typedef {{
 *   cycleId: string,
 *   symbol: string,
 *   direction: string,
 *   entryPrice: number,
 *   entryMs: number,
 *   fullSize: number,
 *   leg: SevenLeg,
 *   planAttached: boolean,
 *   planPlaced?: boolean,
 *   tp1: number|null,
 *   tp2: number|null,
 *   stopLoss: number|null,
 *   slDeferred: boolean,
 *   activeStop: number|null,
 *   tp1Filled: boolean,
 *   tp2Filled: boolean,
 *   breakevenRemainderClosed: boolean,
 *   exitedViaTp2: boolean,
 *   reentryUsed: boolean,
 *   reentryFilled: boolean,
 *   remainingSize: number,
 *   deadlineMs: number,
 *   exchangeOrders?: { slOrderId?: string|null; tp1OrderId?: string|null; tp2OrderId?: string|null },
 *   reentryLimitOrderId?: string|null,
 * }} SevenVipCycle
 */

/** @param {number} a @param {number} b */
function frac(a, b) {
  const r = a / b;
  return Math.round(r * 1e8) / 1e8;
}

/** @param {boolean} isShort @param {number} level @param {number} price */
function priceTouchesLevel(isShort, level, price) {
  if (!(level > 0) || !(price > 0)) return false;
  if (isShort) return price <= level;
  return price >= level;
}

/** @param {boolean} isShort @param {number} stop @param {number} price */
function priceTouchesStop(isShort, stop, price) {
  if (!(stop > 0) || !(price > 0)) return false;
  if (isShort) return price >= stop;
  return price <= stop;
}

/** @param {boolean} isShort @param {number} entry @param {number} price */
function priceTouchesEntry(isShort, entry, price) {
  if (!(entry > 0) || !(price > 0)) return false;
  if (isShort) return price >= entry;
  return price <= entry;
}

/** @param {number} entry @param {string} direction */
export function createSevenVipCycle({ cycleId, symbol, direction, entryPrice, entryMs, fullSize }) {
  return /** @type {SevenVipCycle} */ ({
    cycleId,
    symbol,
    direction,
    entryPrice,
    entryMs,
    fullSize,
    leg: "primary",
    planAttached: false,
    tp1: null,
    tp2: null,
    stopLoss: null,
    slDeferred: false,
    activeStop: null,
    tp1Filled: false,
    tp2Filled: false,
    breakevenRemainderClosed: false,
    exitedViaTp2: false,
    reentryUsed: false,
    reentryFilled: false,
    remainingSize: fullSize,
    deadlineMs: entryMs + SEVEN_VIP_MAX_HOLD_MS,
    exchangeOrders: { slOrderId: null, tp1OrderId: null, tp2OrderId: null },
    reentryLimitOrderId: null,
  });
}

/**
 * @param {SevenVipCycle} cycle
 * @param {string} planText
 */
export function applySevenVipPlan(cycle, planText) {
  const p = parseSevenVipPlanLevels(planText);
  /** @type {Array<Record<string, unknown>>} */
  const intents = [];
  if (!p.tp1 || !p.tp2) {
    return { cycle, intents, ok: false, reason: "plan_incomplete" };
  }
  const next = { ...cycle, planAttached: true, tp1: p.tp1, tp2: p.tp2, stopLoss: p.stopLoss, slDeferred: p.slDeferred };
  if (!next.tp1Filled) {
    next.activeStop = p.slDeferred ? null : p.stopLoss;
  }
  const tp1Size = frac(next.fullSize * 2, 3);
  const tp2Size = frac(next.fullSize, 3);
  intents.push({
    type: "attach_plan",
    tp1Price: p.tp1,
    tp2Price: p.tp2,
    tp1Size,
    tp2Size,
    stopLoss: next.activeStop,
    slDeferred: p.slDeferred,
  });
  return { cycle: next, intents, ok: true };
}

/** @param {SevenVipCycle} cycle @param {number} stopPrice */
export function applySevenVipStopUpdate(cycle, stopPrice) {
  /** @type {Array<Record<string, unknown>>} */
  const intents = [];
  const next = { ...cycle, stopLoss: stopPrice, slDeferred: false };
  if (!next.tp1Filled) {
    next.activeStop = stopPrice;
    intents.push({ type: "update_stop", stopLoss: stopPrice, phase: "before_tp1" });
  } else if (next.leg === "reentry_open" || next.leg === "reentry_pending") {
    next.activeStop = stopPrice;
    intents.push({ type: "update_stop", stopLoss: stopPrice, phase: "reentry" });
  } else {
    next.activeStop = next.entryPrice;
    intents.push({ type: "update_stop", stopLoss: next.entryPrice, phase: "breakeven_trail" });
  }
  return { cycle: next, intents };
}

/** @param {SevenVipCycle} cycle */
export function canSevenVipReenter(cycle) {
  if (cycle.reentryUsed || cycle.exitedViaTp2 || cycle.leg === "closed") return false;
  if (!cycle.tp1Filled || !cycle.breakevenRemainderClosed) return false;
  if (isSevenVipMajorSymbol(cycle.symbol)) return false;
  return true;
}

/**
 * @param {SevenVipCycle} cycle
 * @param {number} nowMs
 * @param {number} markPrice
 */
export function advanceSevenVipOnPrice(cycle, nowMs, markPrice) {
  /** @type {Array<Record<string, unknown>>} */
  const intents = [];
  let c = { ...cycle };
  if (c.leg === "closed") return { cycle: c, intents };

  if (nowMs >= c.deadlineMs) {
    if (c.leg === "reentry_pending") {
      intents.push({ type: "cancel_reentry_limit", reason: "timeout_72h_reentry" });
      c = { ...c, leg: "closed", reentryLimitOrderId: null };
      return { cycle: c, intents };
    }
    if (c.remainingSize > 0) {
      intents.push({
        type: "close_market",
        size: c.remainingSize,
        price: markPrice,
        reason: "timeout_72h",
        reduceOnly: true,
      });
      if (c.planPlaced) intents.push({ type: "cancel_exchange_tpsl", reason: "timeout_72h" });
      c = { ...c, remainingSize: 0, leg: "closed" };
      return { cycle: c, intents };
    }
  }

  const isShort = isShortDirection(c.direction);
  const entry = c.entryPrice;

  if (c.leg === "primary" && c.planAttached) {
    if (!c.tp1Filled && c.activeStop != null && priceTouchesStop(isShort, c.activeStop, markPrice)) {
      if (!c.planPlaced) {
        intents.push({
          type: "close_market",
          size: c.remainingSize,
          price: markPrice,
          reason: "stop_loss",
          reduceOnly: true,
        });
      }
      if (c.planPlaced) intents.push({ type: "cancel_exchange_tpsl", reason: "stop_loss" });
      c = { ...c, remainingSize: 0, leg: "closed" };
      return { cycle: c, intents };
    }
    if (!c.tp1Filled && c.tp1 != null && priceTouchesLevel(isShort, c.tp1, markPrice)) {
      const tp1Size = frac(c.fullSize * 2, 3);
      if (!c.planPlaced) {
        intents.push({ type: "take_profit", level: 1, size: tp1Size, price: c.tp1 });
      }
      c = {
        ...c,
        tp1Filled: true,
        remainingSize: frac(c.fullSize, 3),
        activeStop: entry,
      };
      intents.push({ type: "move_stop", stopLoss: entry, reason: "after_tp1" });
    }
    if (c.tp1Filled && !c.breakevenRemainderClosed && priceTouchesEntry(isShort, entry, markPrice)) {
      if (c.planPlaced) intents.push({ type: "cancel_exchange_tp2", reason: "breakeven_remainder" });
      intents.push({
        type: "close_market",
        size: c.remainingSize,
        price: entry,
        reason: "breakeven_remainder",
        reduceOnly: true,
      });
      c = {
        ...c,
        breakevenRemainderClosed: true,
        remainingSize: 0,
      };
      const eligible = canSevenVipReenter({ ...c, breakevenRemainderClosed: true }) && nowMs < c.deadlineMs;
      if (eligible) {
        intents.push({
          type: "limit_reentry",
          price: entry,
          size: c.fullSize,
          reason: "reentry_once",
        });
        c = { ...c, reentryUsed: true, leg: "reentry_pending" };
      } else {
        c = { ...c, leg: "closed" };
      }
      return { cycle: c, intents };
    }
    if (c.tp1Filled && !c.tp2Filled && !c.breakevenRemainderClosed && c.tp2 != null) {
      if (priceTouchesLevel(isShort, c.tp2, markPrice)) {
        if (!c.planPlaced) {
          intents.push({ type: "take_profit", level: 2, size: c.remainingSize, price: c.tp2 });
        }
        c = {
          ...c,
          tp2Filled: true,
          exitedViaTp2: true,
          remainingSize: 0,
          leg: "closed",
        };
      }
    }
  }

  if (c.leg === "reentry_pending" && priceTouchesEntry(isShort, entry, markPrice)) {
    const sl = resolveSevenVipReentryStop(entry, c.direction, c.stopLoss, c.slDeferred);
    intents.push({
      type: "attach_tp_all",
      tpPrice: c.tp1,
      size: c.fullSize,
      reason: "reentry_exit_tp1_only",
    });
    if (sl != null) intents.push({ type: "attach_stop", stopLoss: sl, phase: "reentry" });
    c = {
      ...c,
      leg: "reentry_open",
      reentryFilled: true,
      remainingSize: c.fullSize,
      activeStop: sl,
    };
  }

  if (c.leg === "reentry_open" && c.remainingSize > 0) {
    if (c.activeStop != null && priceTouchesStop(isShort, c.activeStop, markPrice)) {
      intents.push({
        type: "close_market",
        size: c.remainingSize,
        price: markPrice,
        reason: "reentry_sl",
        reduceOnly: true,
      });
      c = { ...c, remainingSize: 0, leg: "closed" };
      return { cycle: c, intents };
    }
    if (c.tp1 != null && priceTouchesLevel(isShort, c.tp1, markPrice)) {
      if (!c.planPlaced) {
        intents.push({
          type: "take_profit",
          level: 1,
          size: c.remainingSize,
          price: c.tp1,
          reason: "reentry_tp1_all",
          reduceOnly: true,
        });
      }
      c = { ...c, remainingSize: 0, leg: "closed" };
    }
  }

  return { cycle: c, intents };
}

/** @param {SevenVipCycle} cycle @param {{ cardId?: number; dryRun?: boolean }} opts */
export function sevenVipMarketOpenIntent(cycle, opts = {}) {
  return {
    type: "market_open",
    symbol: cycle.symbol,
    direction: cycle.direction,
    size: cycle.fullSize,
    entryPrice: cycle.entryPrice,
    dryRun: opts.dryRun !== false,
    cardId: opts.cardId,
  };
}