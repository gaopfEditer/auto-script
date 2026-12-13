/**
 * Seven VIP — WEEX 条件单（TP/SL）辅助：撤旧挂新、避免重复止损。
 */

/** @param {unknown} raw */
function unwrapAlgoRows(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    const o = /** @type {Record<string, unknown>} */ (raw);
    if (Array.isArray(o.data)) return o.data;
    if (Array.isArray(o.list)) return o.list;
  }
  return [];
}

/** @param {Record<string, unknown>} row */
function rowOrderId(row) {
  const id = row.orderId ?? row.algoId ?? row.id;
  if (id == null || id === "") return null;
  return String(id);
}

/**
 * @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client
 * @param {{ symbol: string; holdSide: "long"|"short"; planType?: "STOP_LOSS"|"TAKE_PROFIT" }} p
 */
export async function cancelOpenSevenTpSlAlgos(client, p) {
  const symbol = String(p.symbol).toUpperCase();
  const wantSide = p.holdSide === "short" ? "SHORT" : "LONG";
  const wantPlan = p.planType;
  /** @type {Array<{ orderId: string; ok: boolean }>} */
  const cancelled = [];
  let rows = [];
  try {
    rows = unwrapAlgoRows(await client.getOpenAlgoOrders({ symbol }));
  } catch {
    return cancelled;
  }
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const r = /** @type {Record<string, unknown>} */ (row);
    if (String(r.symbol ?? "").toUpperCase() !== symbol) continue;
    if (String(r.positionSide ?? "").toUpperCase() !== wantSide) continue;
    const orderType = String(r.orderType ?? r.planType ?? "").toUpperCase();
    const isSl = orderType.includes("STOP");
    const isTp = orderType.includes("TAKE_PROFIT");
    if (wantPlan === "STOP_LOSS" && !isSl) continue;
    if (wantPlan === "TAKE_PROFIT" && !isTp) continue;
    const oid = rowOrderId(r);
    if (!oid) continue;
    try {
      await client.cancelAlgoOrder({ orderId: oid });
      cancelled.push({ orderId: oid, ok: true });
    } catch {
      cancelled.push({ orderId: oid, ok: false });
    }
  }
  return cancelled;
}

/**
 * @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client
 * @param {{ symbol: string; holdSide: "long"|"short"; slOrderId?: string|number|null; stopPrice: string; quantity: string; clientOid: string }} p
 */
export async function replaceSevenStopLoss(client, p) {
  await cancelOpenSevenTpSlAlgos(client, {
    symbol: p.symbol,
    holdSide: p.holdSide,
    planType: "STOP_LOSS",
  });
  const slResp = await client.placeTpSlOrder({
    symbol: p.symbol,
    holdSide: p.holdSide,
    planType: "STOP_LOSS",
    triggerPrice: p.stopPrice,
    quantity: p.quantity,
    clientOid: p.clientOid,
  });
  const slOrderId = slResp?.orderId ?? slResp?.algoId ?? null;
  return { slOrderId, cancelled: true, slResp };
}