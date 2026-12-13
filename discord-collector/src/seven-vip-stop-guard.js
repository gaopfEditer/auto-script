/**
 * Seven VIP — 交易所止损应有却无则补挂。
 */
import { resolveSevenVipReentryStop } from "./seven-vip-parse.js";
import { resolveAlgoOrderStatus } from "./seven-vip-algo-status.js";

/** @typedef {import("./seven-vip-engine.js").SevenVipCycle} SevenVipCycle */

/**
 * @param {SevenVipCycle} cycle
 * @returns {number|null} null = 不应挂止损（先不帶且频道未给）
 */
export function requiredExchangeStopPrice(cycle) {
  if (!cycle.tp1Filled && cycle.slDeferred && cycle.activeStop == null) {
    return null;
  }
  if (cycle.leg === "reentry_open" || (cycle.leg === "reentry_pending" && cycle.reentryFilled)) {
    return resolveSevenVipReentryStop(
      cycle.entryPrice,
      cycle.direction,
      cycle.stopLoss,
      cycle.slDeferred
    );
  }
  if (cycle.tp1Filled && cycle.leg === "primary") {
    return cycle.entryPrice;
  }
  if (cycle.tp1Filled) return cycle.activeStop ?? cycle.entryPrice;
  if (cycle.activeStop != null && Number(cycle.activeStop) > 0) return Number(cycle.activeStop);
  if (cycle.stopLoss != null && Number(cycle.stopLoss) > 0 && !cycle.slDeferred) {
    return Number(cycle.stopLoss);
  }
  return null;
}

/**
 * @param {SevenVipCycle} cycle
 * @param {{ sl?: string }} algoSnap
 */
export function exchangeStopMissing(cycle, algoSnap) {
  const need = requiredExchangeStopPrice(cycle);
  if (!(need > 0)) return false;
  const st = algoSnap.sl;
  return st !== "OPEN" && st !== "FILLED";
}

/**
 * @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client
 * @param {SevenVipCycle} cycle
 */
export async function readStopGuardAlgoSnap(client, cycle) {
  const symbol = cycle.symbol;
  const sl = cycle.exchangeOrders?.slOrderId;
  const slStatus = await resolveAlgoOrderStatus(client, { symbol, orderId: sl });
  return { sl: slStatus };
}