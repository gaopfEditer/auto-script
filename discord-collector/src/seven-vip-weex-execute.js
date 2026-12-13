/**
 * Seven VIP 专用 WEEX 下单执行（与默认 WEEX 凭证隔离）。
 */
import { normalizeHumanSymbol } from "./card-fields.js";
import { formatWeexPrice, parseWeexContractMeta } from "./weex-api.js";
import { directionToSide, formatOrderSize } from "./bitget-order-from-signal.js";
import { TELEGRAM_TRADE_LEVERAGE } from "./telegram-auto-trade.js";
import { cancelOpenSevenTpSlAlgos, replaceSevenStopLoss } from "./seven-vip-weex-algo.js";
import { readWeexHoldSizeResult } from "./seven-vip-position.js";
import { syncSevenVipExchange } from "./seven-vip-exchange-sync.js";

/** @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client @param {string} symbol */
async function fetchContractMeta(client, symbol) {
  try {
    return parseWeexContractMeta(await client.getContractInfo({ symbol }));
  } catch {
    return parseWeexContractMeta(null);
  }
}

/** @param {unknown} raw */
function extractOrderId(raw) {
  if (!raw || typeof raw !== "object") return null;
  const r = /** @type {Record<string, unknown>} */ (raw);
  const id = r.orderId ?? r.algoId ?? r.clientAlgoId;
  return id != null && id !== "" ? String(id) : null;
}

/**
 * @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client
 * @param {{
 *   symbol: string,
 *   direction: string,
 *   holdSide: "long"|"short",
 *   cycle: import("./seven-vip-engine.js").SevenVipCycle,
 *   planIntent: Record<string, unknown>,
 *   cardId: number,
 *   dryRun: boolean,
 * }} input
 */
export async function executeSevenVipPlanAttach(client, input) {
  const symbol = normalizeHumanSymbol(input.symbol);
  const holdSide = input.holdSide;
  const { planIntent, cycle, dryRun, cardId } = input;
  if (dryRun) {
    return { ok: true, dryRun: true, planPlaced: false };
  }

  const contractMeta = await fetchContractMeta(client, symbol);
  /** @type {{ slOrderId: string|null; tp1OrderId: string|null; tp2OrderId: string|null; tpErrors: string[] }} */
  const exchangeOrders = { slOrderId: null, tp1OrderId: null, tp2OrderId: null, tpErrors: [] };

  const sl = planIntent.stopLoss;
  const slDeferred = Boolean(planIntent.slDeferred);
  const totalSize = formatOrderSize(cycle.fullSize, contractMeta, { mode: "floor" });
  const tp1Size = formatOrderSize(Number(planIntent.tp1Size), contractMeta, { mode: "floor" });
  const tp2Size = formatOrderSize(Number(planIntent.tp2Size), contractMeta, { mode: "floor" });

  if (!tp1Size || !tp2Size || !totalSize) {
    return { ok: false, planPlaced: false, reason: "invalid_plan_sizes" };
  }

  if (sl != null && Number(sl) > 0 && !slDeferred) {
    const slPrice = formatWeexPrice(Number(sl), contractMeta);
    if (slPrice) {
      try {
        const slResp = await client.placeTpSlOrder({
          symbol,
          holdSide,
          planType: "STOP_LOSS",
          triggerPrice: slPrice,
          quantity: totalSize,
          clientOid: `sv-sl-${cardId}-${Date.now()}`,
        });
        exchangeOrders.slOrderId = extractOrderId(slResp);
      } catch (e) {
        return {
          ok: false,
          planPlaced: false,
          reason: "sl_attach_failed",
          error: String(/** @type {Error} */ (e).message ?? e),
        };
      }
    }
  }

  for (const row of [
    { key: "tp1OrderId", level: 1, price: planIntent.tp1Price, size: tp1Size },
    { key: "tp2OrderId", level: 2, price: planIntent.tp2Price, size: tp2Size },
  ]) {
    const tpPrice = formatWeexPrice(Number(row.price), contractMeta);
    if (!tpPrice || !row.size) {
      exchangeOrders.tpErrors.push(`tp${row.level}_invalid`);
      continue;
    }
    try {
      const resp = await client.placeTpSlOrder({
        symbol,
        holdSide,
        planType: "TAKE_PROFIT",
        triggerPrice: tpPrice,
        quantity: String(row.size),
        clientOid: `sv-tp${row.level}-${cardId}-${Date.now()}`,
      });
      exchangeOrders[row.key] = extractOrderId(resp);
    } catch (e) {
      exchangeOrders.tpErrors.push(`tp${row.level}:${String(/** @type {Error} */ (e).message ?? e)}`);
    }
  }

  const planPlaced = Boolean(exchangeOrders.tp1OrderId && exchangeOrders.tp2OrderId);
  return {
    ok: planPlaced,
    planPlaced,
    exchangeOrders,
    reason: planPlaced ? undefined : "tp_attach_incomplete",
  };
}

/**
 * @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client
 * @param {{
 *   intent: Record<string, unknown>,
 *   cycle: import("./seven-vip-engine.js").SevenVipCycle,
 *   cardId?: number,
 *   dryRun: boolean,
 * }} input
 */
export async function executeSevenVipIntent(client, input) {
  const { intent, cycle, dryRun } = input;
  const cardId = input.cardId ?? 0;
  if (dryRun) return { ok: true, dryRun: true, intent: intent.type };

  const symbol = normalizeHumanSymbol(cycle.symbol);
  const side = directionToSide(cycle.direction);
  const holdSide = side === "buy" ? "long" : "short";
  const closeSide = side === "buy" ? "sell" : "buy";
  const contractMeta = await fetchContractMeta(client, symbol);

  if (intent.type === "ensure_flat_after_stop") {
    let posResult = await readWeexHoldSizeResult(client, { symbol: cycle.symbol, direction: cycle.direction });
    if (!posResult.ok) {
      return { ok: false, flat: false, reason: "position_read_failed" };
    }
    if (posResult.size > 0) {
      const size = formatOrderSize(posResult.size, contractMeta, { mode: "floor" }) || String(posResult.size);
      await client.placeMarketOrder({
        symbol,
        side: closeSide,
        holdSide,
        size,
        reduceOnly: true,
        clientOid: `sv-stopflat-${cardId}-${Date.now()}`,
      });
      posResult = await readWeexHoldSizeResult(client, { symbol: cycle.symbol, direction: cycle.direction });
      if (!posResult.ok) {
        return { ok: false, flat: false, reason: "position_read_failed_after_close" };
      }
    }
    if (posResult.size > 0) {
      return { ok: false, flat: false, reason: "position_not_flat", positionSize: posResult.size };
    }
    if (intent.cancelAlgos !== false) {
      await cancelOpenSevenTpSlAlgos(client, { symbol, holdSide });
    }
    return { ok: true, flat: true, positionSize: 0 };
  }

  if (intent.type === "reentry_timeout_resolve") {
    const posResult = await readWeexHoldSizeResult(client, { symbol: cycle.symbol, direction: cycle.direction });
    if (!posResult.ok) {
      return { ok: false, reason: "position_read_failed" };
    }
    const synced = syncSevenVipExchange(
      cycle,
      { positionSize: posResult.size, positionReadOk: true },
      cycle.entryPrice,
      Date.now()
    );
    return { ok: true, followUp: synced.intents, cyclePatch: synced.cycle };
  }

  if (intent.type === "cancel_exchange_stop") {
    const cancelled = await cancelOpenSevenTpSlAlgos(client, { symbol, holdSide, planType: "STOP_LOSS" });
    return { ok: true, cancelled };
  }

  if (intent.type === "cancel_exchange_tp2") {
    const oid = cycle.exchangeOrders?.tp2OrderId;
    if (oid) {
      try {
        await client.cancelAlgoOrder({ orderId: oid });
        return { ok: true, cancelled: [oid] };
      } catch {
        return { ok: false, reason: "cancel_tp2_failed" };
      }
    }
    return { ok: true, skipped: "no_tp2_id" };
  }

  if (intent.type === "cancel_exchange_tpsl") {
    const cancelled = await cancelOpenSevenTpSlAlgos(client, { symbol, holdSide });
    return { ok: true, cancelled };
  }

  if (intent.type === "cancel_reentry_limit") {
    const orderId = cycle.reentryLimitOrderId;
    if (orderId) {
      try {
        await client.cancelOrder({ orderId });
      } catch {
        /* limit may already be filled/cancelled */
      }
    }
    return { ok: true, cancelled: Boolean(orderId) };
  }

  if (intent.type === "market_open") {
    const openSide = directionToSide(cycle.direction);
    const openHold = openSide === "buy" ? "long" : "short";
    const size = formatOrderSize(Number(intent.size ?? cycle.fullSize), contractMeta, { mode: "floor" });
    if (!size) return { ok: false, reason: "invalid_open_size" };
    try {
      await client.ensureLeverage({
        symbol,
        leverage: TELEGRAM_TRADE_LEVERAGE,
        holdSide: openHold,
        marginMode: "crossed",
      });
    } catch (e) {
      return { ok: false, reason: "set_leverage_failed", error: String(/** @type {Error} */ (e).message ?? e) };
    }
    const resp = await client.placeMarketOrder({
      symbol,
      side: openSide,
      holdSide: openHold,
      size,
      clientOid: `sv-open-${cardId}-${Date.now()}`,
    });
    return { ok: true, orderId: resp?.orderId, leverage: TELEGRAM_TRADE_LEVERAGE };
  }

  if (intent.type === "attach_plan") {
    return executeSevenVipPlanAttach(client, {
      symbol,
      direction: cycle.direction,
      holdSide,
      cycle,
      planIntent: intent,
      cardId,
      dryRun: false,
    });
  }

  if (intent.type === "move_stop" || intent.type === "update_stop" || intent.type === "attach_stop") {
    const sl = Number(intent.stopLoss);
    if (!(sl > 0)) return { ok: true, skipped: "no_sl" };
    const slPrice = formatWeexPrice(sl, contractMeta);
    if (!slPrice) return { ok: false, reason: "invalid_sl" };
    const qtyRaw = intent.quantity != null ? Number(intent.quantity) : cycle.remainingSize;
    const qty = formatOrderSize(qtyRaw, contractMeta, { mode: "floor" }) || String(qtyRaw);
    const replaced = await replaceSevenStopLoss(client, {
      symbol,
      holdSide,
      stopPrice: slPrice,
      quantity: qty,
      clientOid: `sv-msl-${cardId}-${Date.now()}`,
    });
    return { ok: true, slOrderId: replaced.slOrderId, replaceStop: true };
  }

  if (intent.type === "close_market" || intent.type === "take_profit") {
    const size = formatOrderSize(Number(intent.size ?? cycle.remainingSize), contractMeta, { mode: "floor" });
    if (!size) return { ok: false, reason: "invalid_close_size" };
    const resp = await client.placeMarketOrder({
      symbol,
      side: closeSide,
      holdSide,
      size,
      reduceOnly: true,
      clientOid: `sv-close-${cardId}-${Date.now()}`,
    });
    return { ok: true, orderId: resp?.orderId, reduceOnly: true };
  }

  if (intent.type === "limit_reentry") {
    const limitPx = Number(intent.price ?? cycle.entryPrice);
    const size = formatOrderSize(Number(intent.size ?? cycle.fullSize), contractMeta, { mode: "floor" });
    const limitStr = formatWeexPrice(limitPx, contractMeta);
    if (!(limitPx > 0) || !size || !limitStr) return { ok: false, reason: "invalid_reentry_limit" };
    try {
      await client.ensureLeverage({
        symbol,
        leverage: TELEGRAM_TRADE_LEVERAGE,
        holdSide,
        marginMode: "crossed",
      });
    } catch (e) {
      return { ok: false, reason: "set_leverage_failed", error: String(/** @type {Error} */ (e).message ?? e) };
    }
    const resp = await client.placeLimitOrder({
      symbol,
      side,
      holdSide,
      size,
      price: limitStr,
      clientOid: `sv-re-lim-${cardId}-${Date.now()}`,
    });
    const reentryLimitOrderId = extractOrderId(resp) ?? resp?.clientOrderId ?? null;
    return { ok: true, orderId: reentryLimitOrderId, intent: "limit_reentry", reentryLimitOrderId };
  }

  if (intent.type === "attach_tp_all") {
    const tpPrice = formatWeexPrice(Number(intent.tpPrice), contractMeta);
    const size = formatOrderSize(Number(intent.size ?? cycle.remainingSize), contractMeta, { mode: "floor" });
    if (!tpPrice || !size) return { ok: false, reason: "invalid_tp_all" };
    const resp = await client.placeTpSlOrder({
      symbol,
      holdSide,
      planType: "TAKE_PROFIT",
      triggerPrice: tpPrice,
      quantity: size,
      clientOid: `sv-rtpa-${cardId}-${Date.now()}`,
    });
    return { ok: true, tpOrderId: extractOrderId(resp) };
  }

  return { ok: true, skipped: String(intent.type ?? "unknown") };
}