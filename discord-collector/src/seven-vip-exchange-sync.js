/**
 * Seven VIP — 用交易所持仓/挂单校准状态机（不依赖 mark 仍触价）。
 */
import { isShortDirection } from "./card-direction.js";
import { canSevenVipReenter } from "./seven-vip-engine.js";
import { resolveSevenVipReentryStop } from "./seven-vip-parse.js";

/** @typedef {import("./seven-vip-engine.js").SevenVipCycle} SevenVipCycle */

/**
 * @typedef {{
 *   positionSize: number,
 *   positionReadOk?: boolean,
 *   reentryLimitOpen?: boolean|null,
 *   algo?: { tp1?: string, tp2?: string, sl?: string },
 * }} SevenVipExchangeSnap
 */

/** @param {number} full @param {number} pos */
/** @param {number} a @param {number} b */
function fracThird(a, b) {
  return Math.round((a / b) * 1e8) / 1e8;
}

export function tp1ExchangeFilled(full, pos) {
  const third = fracThird(full, 3);
  if (!(third > 0)) return false;
  return pos > 0 && pos <= third * 1.08;
}

/** @param {number} full @param {number} pos */
function reentryExchangeFilled(full, pos) {
  return pos >= full * 0.92;
}

/** @param {number} full @param {number} pos */
function isExchangeFlat(full, pos) {
  return pos <= Math.max(full * 0.02, 1e-8);
}

/** @param {SevenVipExchangeSnap} snap */
export function tp2FullyExited(snap) {
  return (snap.algo ?? {}).tp2 === "FILLED";
}

/** @param {SevenVipExchangeSnap} snap */
export function breakevenStopExited(snap) {
  const a = snap.algo ?? {};
  return a.sl === "FILLED" && a.tp2 !== "FILLED";
}

/** @param {SevenVipExchangeSnap} snap */
function stoppedBeforeTp1(snap) {
  const a = snap.algo ?? {};
  if (a.tp1 === "FILLED" || a.tp2 === "FILLED") return false;
  return a.sl === "FILLED";
}

/** @param {SevenVipExchangeSnap} snap */
function flatExitKnowable(snap) {
  const a = snap.algo ?? {};
  const keys = [a.tp1, a.tp2, a.sl].filter((x) => x && x !== "NOT_SET");
  return keys.length > 0 && !keys.some((x) => x === "UNKNOWN");
}

/**
 * @param {SevenVipCycle} cycle
 * @param {SevenVipExchangeSnap} snap
 * @param {number} markPrice
 * @param {number} nowMs
 */
function resolveFlatPrimary(cycle, snap, markPrice, nowMs) {
  /** @type {Array<Record<string, unknown>>} */
  const intents = [];
  let c = { ...cycle };
  const pos = Math.max(0, Number(snap.positionSize ?? 0));
  if (!isExchangeFlat(c.fullSize, pos)) return { cycle: c, intents };

  if (!c.tp1Filled) {
    if (tp2FullyExited(snap)) {
      intents.push({ type: "cancel_exchange_tpsl", reason: "flat_both_tp_fills" });
      c = {
        ...c,
        tp1Filled: true,
        tp2Filled: true,
        exitedViaTp2: true,
        breakevenRemainderClosed: true,
        remainingSize: 0,
        leg: "closed",
      };
      return { cycle: c, intents };
    }
    if (stoppedBeforeTp1(snap)) {
      intents.push({ type: "cancel_exchange_tpsl", reason: "flat_initial_stop" });
      c = { ...c, remainingSize: 0, leg: "closed" };
      return { cycle: c, intents };
    }
    if (tp2FullyExited(snap)) {
      intents.push({ type: "cancel_exchange_tpsl", reason: "flat_both_tp_fills_history" });
      c = {
        ...c,
        tp1Filled: true,
        tp2Filled: true,
        exitedViaTp2: true,
        remainingSize: 0,
        leg: "closed",
      };
      return { cycle: c, intents };
    }
    intents.push({ type: "cancel_exchange_tpsl", reason: "flat_unknown_primary" });
    c = { ...c, remainingSize: 0, leg: "closed" };
    return { cycle: c, intents };
  }

  if (c.tp1Filled && !c.exitedViaTp2 && !c.breakevenRemainderClosed) {
    if (tp2FullyExited(snap)) {
      intents.push({ type: "cancel_exchange_tpsl", reason: "flat_tp2_exit" });
      c = {
        ...c,
        tp2Filled: true,
        exitedViaTp2: true,
        remainingSize: 0,
        leg: "closed",
      };
      return { cycle: c, intents };
    }
    const atBreakevenTrail = c.stopMovedToEntry || c.activeStop === c.entryPrice;
    if (atBreakevenTrail && breakevenStopExited(snap) && flatExitKnowable(snap)) {
      intents.push({ type: "cancel_exchange_stop", reason: "flat_breakeven_stop" });
      intents.push({ type: "cancel_exchange_tp2", reason: "flat_breakeven_stop" });
      c = {
        ...c,
        breakevenRemainderClosed: true,
        remainingSize: 0,
      };
      const eligible = canSevenVipReenter({ ...c, breakevenRemainderClosed: true }) && nowMs < c.deadlineMs;
      if (eligible) {
        intents.push({
          type: "limit_reentry",
          price: c.entryPrice,
          size: c.fullSize,
          reason: "reentry_once_after_breakeven_stop",
        });
        c = { ...c, reentryUsed: true, leg: "reentry_pending" };
      } else {
        c = { ...c, leg: "closed" };
      }
      return { cycle: c, intents };
    }
    intents.push({ type: "cancel_exchange_tpsl", reason: "flat_after_tp1_unknown" });
    c = { ...c, remainingSize: 0, leg: "closed" };
    return { cycle: c, intents };
  }

  if (c.leg !== "closed") {
    intents.push({ type: "cancel_exchange_tpsl", reason: "flat_cleanup" });
    c = { ...c, remainingSize: 0, leg: "closed" };
  }
  return { cycle: c, intents };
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
  if (snap.positionReadOk === false) {
    return { cycle: c, intents };
  }

  const pos = Math.max(0, Number(snap.positionSize ?? 0));
  const entry = c.entryPrice;

  if (c.leg === "primary" && c.planPlaced && c.planAttached && !c.tp1Filled) {
    if (tp1ExchangeFilled(c.fullSize, pos)) {
      c = {
        ...c,
        tp1Filled: true,
        remainingSize: pos,
        activeStop: entry,
        stopMovedToEntry: false,
      };
      intents.push({
        type: "move_stop",
        stopLoss: entry,
        reason: "after_tp1_exchange_confirmed",
        quantity: pos,
      });
    }
  }

  if (c.leg === "primary" && c.planAttached && isExchangeFlat(c.fullSize, pos)) {
    const flat = resolveFlatPrimary(c, snap, markPrice, nowMs);
    return { cycle: flat.cycle, intents: [...intents, ...flat.intents] };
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
  if (snap.positionReadOk === false) return false;
  return isExchangeFlat(cycle.fullSize, Math.max(0, Number(snap.positionSize ?? 0)));
}