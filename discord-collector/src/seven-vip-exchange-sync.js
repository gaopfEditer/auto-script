/**
 * Seven VIP — 用交易所持仓/挂单校准状态机（不依赖 mark 仍触价才挂回补出场）。
 */
import { isShortDirection } from "./card-direction.js";
import { resolveSevenVipReentryStop } from "./seven-vip-parse.js";

/** @typedef {import("./seven-vip-engine.js").SevenVipCycle} SevenVipCycle */

/** @typedef {{ positionSize: number; reentryLimitOpen?: boolean|null }} SevenVipExchangeSnap */

/** @param {number} a @param {number} b */
function frac(a, b) {
  return Math.round((a / b) * 1e8) / 1e8;
}

/** @param {boolean} isShort @param {number} level @param {number} price */
function priceTouchesLevel(isShort, level, price) {
  if (!(level > 0) || !(price > 0)) return false;
  if (isShort) return price <= level;
  return price >= level;
}

/** @param {number} full @param {number} pos */
function tp1ExchangeFilled(full, pos) {
  const third = frac(full, 3);
  if (!(third > 0)) return false;
  return pos > 0 && pos <= third * 1.08;
}

/** @param {number} full @param {number} pos */
function reentryExchangeFilled(full, pos) {
  return pos >= full * 0.92;
}

/**
 * @param {SevenVipCycle} cycle
 * @param {SevenVipExchangeSnap} snap
 * @param {number} markPrice
 * @param {number} nowMs
 */
export function syncSevenVipExchange(cycle, snap, markPrice, nowMs) {
  /** @type {Array<Record<string, unknown>>} */
  const intents = [];
  let c = { ...cycle };
  const pos = Math.max(0, Number(snap.positionSize ?? 0));
  const isShort = isShortDirection(c.direction);
  const entry = c.entryPrice;

  if (c.leg === "primary" && c.planPlaced && c.planAttached && !c.tp1Filled && c.tp1 != null) {
    const touched = priceTouchesLevel(isShort, c.tp1, markPrice);
    if (touched && tp1ExchangeFilled(c.fullSize, pos)) {
      c = {
        ...c,
        tp1Filled: true,
        remainingSize: pos,
        activeStop: entry,
      };
      intents.push({
        type: "move_stop",
        stopLoss: entry,
        reason: "after_tp1_exchange_confirmed",
        quantity: pos,
      });
    }
  }

  if (nowMs >= c.deadlineMs && c.leg === "reentry_pending") {
    if (reentryExchangeFilled(c.fullSize, pos)) {
      if (!c.reentryFilled) {
        const sl = resolveSevenVipReentryStop(entry, c.direction, c.stopLoss, c.slDeferred);
        intents.push({
          type: "attach_tp_all",
          tpPrice: c.tp1,
          size: c.fullSize,
          reason: "reentry_timeout_exits",
        });
        if (sl != null) intents.push({ type: "attach_stop", stopLoss: sl, phase: "reentry" });
        c = {
          ...c,
          leg: "reentry_open",
          reentryFilled: true,
          remainingSize: pos,
          activeStop: sl,
          reentryExitsAttached: true,
        };
      }
      return { cycle: c, intents };
    }
    intents.push({ type: "cancel_reentry_limit", reason: "timeout_72h_reentry" });
    if (pos > 0) {
      intents.push({ type: "close_market", size: pos, reason: "timeout_72h_reentry_flat", reduceOnly: true });
    }
    intents.push({ type: "cancel_exchange_tpsl", reason: "timeout_72h_reentry" });
    c = { ...c, leg: "closed", remainingSize: 0, reentryLimitOrderId: null };
    return { cycle: c, intents };
  }

  if (c.leg === "reentry_pending" && reentryExchangeFilled(c.fullSize, pos) && !c.reentryFilled) {
    const sl = resolveSevenVipReentryStop(entry, c.direction, c.stopLoss, c.slDeferred);
    intents.push({
      type: "attach_tp_all",
      tpPrice: c.tp1,
      size: c.fullSize,
      reason: "reentry_exchange_fill",
    });
    if (sl != null) intents.push({ type: "attach_stop", stopLoss: sl, phase: "reentry" });
    c = {
      ...c,
      leg: "reentry_open",
      reentryFilled: true,
      remainingSize: pos,
      activeStop: sl,
      reentryExitsAttached: true,
      reentryLimitOrderId: null,
    };
  }

  return { cycle: c, intents };
}

/** @param {SevenVipCycle} cycle @param {SevenVipExchangeSnap} snap */
export function isSevenVipPositionFlat(cycle, snap) {
  return Math.max(0, Number(snap.positionSize ?? 0)) <= cycle.fullSize * 0.001;
}