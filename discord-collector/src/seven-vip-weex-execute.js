/**
 * Seven VIP 专用 WEEX 下单执行（与默认 WEEX 凭证隔离）。
 */
import { normalizeHumanSymbol } from "./card-fields.js";
import { formatWeexPrice, parseWeexContractMeta } from "./weex-api.js";
import { directionToSide, formatOrderSize } from "./bitget-order-from-signal.js";

/** @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client @param {string} symbol */
async function fetchContractMeta(client, symbol) {
  try {
    return parseWeexContractMeta(await client.getContractInfo({ symbol }));
  } catch {
    return parseWeexContractMeta(null);
  }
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
    return { ok: true, dryRun: true, planPlaced: true };
  }

  const contractMeta = await fetchContractMeta(client, symbol);
  const meta = /** @type {Record<string, unknown>} */ ({
    planPlaced: true,
    tpResults: [],
    slOrderId: null,
  });

  const sl = planIntent.stopLoss;
  const totalSize = formatOrderSize(cycle.fullSize, contractMeta, { mode: "floor" });
  const tp1Size = formatOrderSize(Number(planIntent.tp1Size), contractMeta, { mode: "floor" });
  const tp2Size = formatOrderSize(Number(planIntent.tp2Size), contractMeta, { mode: "floor" });

  if (sl != null && Number(sl) > 0) {
    const slPrice = formatWeexPrice(Number(sl), contractMeta);
    if (slPrice) {
      const slResp = await client.placeTpSlOrder({
        symbol,
        holdSide,
        planType: "STOP_LOSS",
        triggerPrice: slPrice,
        quantity: totalSize,
        clientOid: `sv-sl-${cardId}-${Date.now()}`,
      });
      meta.slOrderId = slResp?.orderId ?? null;
    }
  }

  for (const row of [
    { level: 1, price: planIntent.tp1Price, size: tp1Size },
    { level: 2, price: planIntent.tp2Price, size: tp2Size },
  ]) {
    const tpPrice = formatWeexPrice(Number(row.price), contractMeta);
    if (!tpPrice || !row.size) continue;
    const resp = await client.placeTpSlOrder({
      symbol,
      holdSide,
      planType: "TAKE_PROFIT",
      triggerPrice: tpPrice,
      quantity: String(row.size),
      clientOid: `sv-tp${row.level}-${cardId}-${Date.now()}`,
    });
    meta.tpResults.push({ level: row.level, orderId: resp?.orderId });
  }

  return { ok: true, ...meta };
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

  if (intent.type === "market_open") {
    const openSide = directionToSide(cycle.direction);
    const openHold = openSide === "buy" ? "long" : "short";
    const size = formatOrderSize(Number(intent.size ?? cycle.fullSize), contractMeta, { mode: "floor" });
    if (!size) return { ok: false, reason: "invalid_open_size" };
    const resp = await client.placeMarketOrder({
      symbol,
      side: openSide,
      holdSide: openHold,
      size,
      clientOid: `sv-open-${cardId}-${Date.now()}`,
    });
    return { ok: true, orderId: resp?.orderId };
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
    const qty = formatOrderSize(cycle.remainingSize, contractMeta, { mode: "floor" }) || String(cycle.remainingSize);
    const slResp = await client.placeTpSlOrder({
      symbol,
      holdSide,
      planType: "STOP_LOSS",
      triggerPrice: slPrice,
      quantity: qty,
      clientOid: `sv-msl-${cardId}-${Date.now()}`,
    });
    return { ok: true, slOrderId: slResp?.orderId ?? null };
  }

  if (intent.type === "close_market" || intent.type === "take_profit") {
    const size = formatOrderSize(Number(intent.size ?? cycle.remainingSize), contractMeta, { mode: "floor" });
    if (!size) return { ok: false, reason: "invalid_close_size" };
    const resp = await client.placeMarketOrder({
      symbol,
      side: closeSide,
      holdSide,
      size,
      clientOid: `sv-close-${cardId}-${Date.now()}`,
    });
    return { ok: true, orderId: resp?.orderId };
  }

  if (intent.type === "limit_open") {
    const limitPx = Number(intent.price ?? cycle.entryPrice);
    const size = formatOrderSize(Number(intent.size ?? cycle.fullSize), contractMeta, { mode: "floor" });
    if (!(limitPx > 0) || !size) return { ok: false, reason: "invalid_reentry" };
    const limitStr = formatWeexPrice(limitPx, contractMeta);
    const resp = await client.placeMarketOrder({
      symbol,
      side,
      holdSide,
      size,
      clientOid: `sv-reentry-${cardId}-${Date.now()}`,
    });
    return { ok: true, orderId: resp?.orderId, note: "reentry_market_at_touch" };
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
    return { ok: true, tpOrderId: resp?.orderId };
  }

  return { ok: true, skipped: String(intent.type ?? "unknown") };
}