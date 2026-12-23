/**
 * 固定阶梯出场的交易所动作（Bitget / WEEX）。
 * 开仓后：挂 +10% 减半止盈、+20% 剩余全平止盈（初始 -10% 止损由开仓预设带上）。
 * 轮询后：必要时补平一半、把剩余仓位止损改到成本价、或在已回到成本价时平掉剩余仓位。
 */
import { formatOrderSize } from "./bitget-order-from-signal.js";
import { formatWeexPrice } from "./weex-api.js";
import {
  buildFixedLadderPlan,
  decideFixedLadderStep,
  isFixedLadderOrder,
  stampFixedLadderRecord,
} from "./fixed-ladder-exit.js";

export { decideFixedLadderStep, isFixedLadderOrder };

function errMsg(e) {
  return String(/** @type {Error} */ (e)?.message ?? e);
}

/** @param {unknown} price @param {Record<string, unknown>} record @param {{ pricePrecision?: number; priceStep?: number }} [contractMeta] */
function formatLadderTriggerPrice(exchange, price, record, contractMeta) {
  if (exchange !== "weex") return String(price);
  const meta = contractMeta ?? {
    pricePrecision: Number(record.pricePrecision) >= 0 ? Number(record.pricePrecision) : 2,
    priceStep: Number(record.priceStep) > 0 ? Number(record.priceStep) : undefined,
  };
  return formatWeexPrice(price, meta) || String(price);
}

/**
 * @param {"bitget"|"weex"} exchange
 * @param {any} client
 * @param {Record<string, unknown>} record
 * @param {{ cardId: number; dryRun?: boolean; contractMeta?: any; log?: any }} opts
 */
export async function attachFixedLadderAfterOpen(exchange, client, record, opts) {
  const entry = Number(record.fillPrice);
  const direction = String(record.holdSide ?? record.side ?? "");
  const plan = buildFixedLadderPlan({
    entry,
    direction,
    size: record.size,
    contractMeta: opts.contractMeta ?? {
      volumePlace: Number(record.volumePlace) || undefined,
      sizeMultiplier: Number(record.sizeMultiplier) || 0,
    },
  });
  if (!plan) {
    record.fixedLadderError = "cannot_build_plan";
    return record;
  }
  stampFixedLadderRecord(record, plan);
  const fl = /** @type {Record<string, unknown>} */ (record.fixedLadder);
  if (opts.dryRun || String(record.status) === "dry_run") {
    fl.dryRun = true;
    fl.halfTpPlaced = Boolean(plan.halfSize);
    fl.finalTpPlaced = Boolean(plan.finalSize);
    return record;
  }
  const symbol = String(record.symbol ?? "").toUpperCase();
  const holdSide = String(record.holdSide ?? (record.side === "buy" ? "long" : "short"));
  const productType = String(record.productType ?? "USDT-FUTURES");
  /** @type {Array<Record<string, unknown>>} */
  const results = [];
  const legs = [
    { key: "halfTpPlaced", tag: "half10", price: plan.halfTp, size: plan.halfSize },
    { key: "finalTpPlaced", tag: "tp20", price: plan.finalTp, size: plan.finalSize },
  ];
  for (const leg of legs) {
    if (!leg.size) continue;
    try {
      let resp;
      if (exchange === "bitget") {
        resp = await client.withHoldSideFallback(
          (hs) =>
            client.placeTpslOrder({
              symbol,
              productType,
              marginCoin: "USDT",
              planType: "profit_plan",
              triggerPrice: String(leg.price),
              holdSide: hs,
              size: String(leg.size),
              clientOid: `dc-${leg.tag}-${opts.cardId}-${Date.now()}`,
            }),
          holdSide
        );
      } else {
        const tpPrice = formatLadderTriggerPrice(exchange, leg.price, record, opts.contractMeta);
        resp = await client.placeTpSlOrder({
          symbol,
          holdSide,
          planType: "TAKE_PROFIT",
          triggerPrice: tpPrice,
          quantity: String(leg.size),
          clientOid: `wx-${leg.tag}-${opts.cardId}-${Date.now()}`,
        });
      }
      fl[leg.key] = true;
      results.push({ leg: leg.tag, price: leg.price, size: leg.size, orderId: resp?.data?.orderId ?? resp?.orderId ?? null });
    } catch (e) {
      fl[leg.key] = false;
      results.push({ leg: leg.tag, price: leg.price, size: leg.size, error: errMsg(e) });
      opts.log?.warn?.(
        `${exchange} 固定阶梯挂单失败 card=#${opts.cardId} ${symbol} ${leg.tag} @${leg.price}: ${errMsg(e)}`
      );
    }
  }
  fl.placeResults = results;
  return record;
}

/** 当前持仓数量；查不到返回 null。 */
async function readPositionSize(exchange, client, record) {
  const symbol = String(record.symbol ?? "").toUpperCase();
  const holdSide = String(record.holdSide ?? (record.side === "buy" ? "long" : "short"));
  try {
    if (exchange === "bitget") {
      const resp = await client.getSinglePosition({
        symbol,
        productType: String(record.productType ?? "USDT-FUTURES"),
        marginCoin: "USDT",
      });
      const data = resp?.data;
      const rows = Array.isArray(data) ? data : data && typeof data === "object" ? [data] : [];
      let total = 0;
      let seen = false;
      for (const r of rows) {
        if (!r || typeof r !== "object") continue;
        if (String(r.symbol ?? symbol).toUpperCase() !== symbol) continue;
        const hs = String(r.holdSide ?? "").toLowerCase();
        if (hs && hs !== holdSide && !(holdSide === "long" ? hs === "buy" : hs === "sell")) continue;
        seen = true;
        total += Number(r.total ?? r.available ?? 0) || 0;
      }
      return seen || rows.length === 0 ? total : null;
    }
    const resp = await client.getPositionList({ symbol });
    const rows = Array.isArray(resp) ? resp : Array.isArray(resp?.data) ? resp.data : [];
    let total = 0;
    for (const r of rows) {
      if (!r || typeof r !== "object") continue;
      const rs = String(r.symbol ?? "").toUpperCase().replace(/^CMT_/, "");
      if (rs && rs !== symbol) continue;
      const side = String(r.positionSide ?? r.holdSide ?? r.side ?? "").toLowerCase();
      if (side && !side.includes(holdSide)) continue;
      total += Math.abs(Number(r.size ?? r.positionAmt ?? r.total ?? r.quantity ?? 0) || 0);
    }
    return total;
  } catch {
    return null;
  }
}

async function moveSlToEntry(exchange, client, record, entryStr, size, cardId) {
  const symbol = String(record.symbol ?? "").toUpperCase();
  const holdSide = String(record.holdSide ?? (record.side === "buy" ? "long" : "short"));
  if (exchange === "weex") {
    return client.placeTpSlOrder({
      symbol,
      holdSide,
      planType: "STOP_LOSS",
      triggerPrice: entryStr,
      quantity: String(size || "0"),
      clientOid: `wx-sl-be-${cardId}-${Date.now()}`,
    });
  }
  const productType = String(record.productType ?? "USDT-FUTURES");
  try {
    return await client.withHoldSideFallback(
      (hs) =>
        client.placePosTpsl({
          symbol,
          productType,
          marginCoin: "USDT",
          holdSide: hs,
          stopLossTriggerPrice: entryStr,
          stopLossClientOid: `dc-sl-be-${cardId}-${Date.now()}`,
        }),
      holdSide
    );
  } catch {
    return client.withHoldSideFallback(
      (hs) =>
        client.placeTpslOrder({
          symbol,
          productType,
          marginCoin: "USDT",
          planType: "loss_plan",
          triggerPrice: entryStr,
          holdSide: hs,
          size: String(size || record.size || "0"),
          clientOid: `dc-sl-be-${cardId}-${Date.now()}`,
        }),
      holdSide
    );
  }
}

/**
 * 补挂开仓时失败的 +10% 减半 / +20% 全平止盈计划单。
 */
async function retryMissingLadderTakeProfits(exchange, client, record, cardId, log) {
  const fl = /** @type {Record<string, unknown>} */ (record.fixedLadder);
  const symbol = String(record.symbol ?? "").toUpperCase();
  const holdSide = String(record.holdSide ?? (record.side === "buy" ? "long" : "short"));
  const productType = String(record.productType ?? "USDT-FUTURES");
  const legs = [
    { key: "halfTpPlaced", tag: "half10", price: fl.halfTp, size: fl.halfSize },
    { key: "finalTpPlaced", tag: "tp20", price: fl.finalTp, size: fl.finalSize },
  ];
  for (const leg of legs) {
    if (fl[leg.key] === true || !leg.size) continue;
    try {
      if (exchange === "bitget") {
        await client.withHoldSideFallback(
          (hs) =>
            client.placeTpslOrder({
              symbol,
              productType,
              marginCoin: "USDT",
              planType: "profit_plan",
              triggerPrice: String(leg.price),
              holdSide: hs,
              size: String(leg.size),
              clientOid: `dc-${leg.tag}-r-${cardId}-${Date.now()}`,
            }),
          holdSide
        );
      } else {
        const tpPrice = formatLadderTriggerPrice(exchange, leg.price, record, undefined);
        await client.placeTpSlOrder({
          symbol,
          holdSide,
          planType: "TAKE_PROFIT",
          triggerPrice: tpPrice,
          quantity: String(leg.size),
          clientOid: `wx-${leg.tag}-r-${cardId}-${Date.now()}`,
        });
      }
      fl[leg.key] = true;
    } catch (e) {
      log?.warn?.(`${exchange} 固定阶梯补挂止盈失败 card=#${cardId} ${symbol} ${leg.tag}: ${errMsg(e)}`);
    }
  }
}

/**
 * 轮询处理一张固定阶梯单。
 * @param {"bitget"|"weex"} exchange
 * @param {any} client
 * @param {{ prevOrder: Record<string, unknown>; cardId: number; price: number; dryRun?: boolean; log?: any }} input
 */
export async function runFixedLadderStep(exchange, client, input) {
  const prev = input.prevOrder;
  if (!isFixedLadderOrder(prev)) return { ok: true, skipped: true, reason: "not_fixed_ladder" };
  const dryRun = input.dryRun === true || String(prev.status) === "dry_run";
  const flPrev0 = /** @type {Record<string, unknown>} */ (prev.fixedLadder);
  // 开仓时若某张预挂止盈单失败，这里补挂同一张 +10% / +20% 止盈计划单（仍然是挂单，不用市价减仓）
  /** @type {Record<string, unknown> | null} */
  let retryRecord = null;
  if (!dryRun && (flPrev0.halfTpPlaced !== true || flPrev0.finalTpPlaced !== true)) {
    retryRecord = { ...prev, fixedLadder: { ...flPrev0 } };
    await retryMissingLadderTakeProfits(exchange, client, retryRecord, input.cardId, input.log);
  }
  const base = retryRecord ?? prev;
  const positionSize = dryRun ? null : await readPositionSize(exchange, client, base);
  const decision = decideFixedLadderStep(base, { price: input.price, positionSize });
  if (decision.action === "none" || decision.action === "skip" || decision.action === "done") {
    if (retryRecord) return { ok: true, skipped: true, reason: decision.reason, action: decision.action, record: retryRecord };
    return { ok: true, skipped: true, reason: decision.reason, action: decision.action };
  }

  const flPrev = /** @type {Record<string, unknown>} */ (base.fixedLadder);
  const entry = Number(flPrev.entry ?? base.fillPrice);
  const entryStr = String(flPrev.breakevenSl ?? entry);
  const meta = {
    volumePlace: Number(prev.volumePlace) || undefined,
    sizeMultiplier: Number(prev.sizeMultiplier) || 0,
  };
  const fl = { ...flPrev };
  /** @type {Record<string, unknown>} */
  const record = { ...base, fixedLadder: fl, fixedLadderLastAction: decision.action, fixedLadderLastReason: decision.reason };
  const now = new Date().toISOString();

  if (decision.action === "close_rest_at_breakeven") {
    fl.halfClosed = true;
    if (dryRun) {
      fl.breakevenDone = true;
      fl.closedAtBreakeven = true;
      fl.breakevenAt = now;
      record.status = base.status;
      return { ok: true, record, action: decision.action, dryRun: true };
    }
    try {
      if (exchange === "bitget") {
        record.breakevenCloseResponse = await client.closePositions({
          symbol: String(base.symbol ?? "").toUpperCase(),
          productType: String(base.productType ?? "USDT-FUTURES"),
          holdSide: String(base.holdSide ?? "long"),
        });
      } else {
        record.breakevenCloseResponse = await client.closePositions({ symbol: String(base.symbol ?? "").toUpperCase() });
      }
      fl.breakevenDone = true;
      fl.closedAtBreakeven = true;
      fl.breakevenAt = now;
      record.status = "closed";
      return { ok: true, record, action: decision.action };
    } catch (e) {
      fl.breakevenError = errMsg(e);
      return { ok: false, reason: "close_rest_failed", error: errMsg(e), record };
    }
  }

  fl.halfClosed = true;


  const remaining =
    positionSize != null && positionSize > 0
      ? formatOrderSize(positionSize, meta, { mode: "floor" }) || String(positionSize)
      : String(fl.finalSize ?? base.size ?? "");

  record.stopLossPrice = entryStr;
  record.breakevenEntryPrice = entry;
  if (dryRun) {
    fl.breakevenDone = true;
    fl.breakevenAt = now;
    fl.breakevenDryRun = true;
    record.breakevenArmed = true;
    record.slMovedToEntry = true;
    return { ok: true, record, action: decision.action, dryRun: true };
  }
  try {
    record.breakevenSlResponse = await moveSlToEntry(exchange, client, base, entryStr, remaining, input.cardId);
    fl.breakevenDone = true;
    fl.breakevenAt = now;
    record.breakevenArmed = true;
    record.slMovedToEntry = true;
    record.slPlan = { planType: exchange === "weex" ? "STOP_LOSS" : "pos_loss", triggerPrice: entryStr, reason: "fixed_ladder_half10_breakeven" };
    return { ok: true, record, action: decision.action };
  } catch (e) {
    fl.breakevenError = errMsg(e);
    return { ok: false, reason: "move_sl_failed", error: errMsg(e), record };
  }
}
