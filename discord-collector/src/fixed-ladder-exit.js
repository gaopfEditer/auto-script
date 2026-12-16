/**
 * 固定出场规则（WEEX / Bitget 自动下单共用，用户 2026-12-15 确认）：
 *   2u 保证金、10x 杠杆（名义 20u）；
 *   初始止损 = 成本价 ∓10%；
 *   价格到 +10%：平掉一半仓位，剩余仓位止损上移到成本价（开仓价 / 保本）；
 *   价格到 +20%：剩余仓位全部止盈。
 * 百分比均为标的价格涨跌幅，不含杠杆。信号自带的止损/止盈不再覆盖这套规则。
 *
 * +10% 减半与 +20% 全平在开仓后直接挂到交易所（分批止盈计划单），程序不在线也会成交；
 * 前一半 +10% 止盈单成交（达到）后，由 card-price-monitor 的轮询（默认 30s）检查仓位是否已减半
 * 或价格是否到过 +10%，再把剩余仓位止损上移到成本价。程序不会用市价单去减仓。
 */
import { formatOrderSize } from "./bitget-order-from-signal.js";
import { isShortDirection, resolveTradeDirection } from "./card-direction.js";

export const FIXED_LADDER_POLICY = "fixed_3u_10x_sl10_half10_be_tp20";
export const FIXED_LADDER_MARGIN_USDT = 2;
export const FIXED_LADDER_LEVERAGE = 10;
export const FIXED_LADDER_SL_PCT = 10;
export const FIXED_LADDER_HALF_TP_PCT = 10;
export const FIXED_LADDER_FINAL_TP_PCT = 20;
export const FIXED_LADDER_HALF_RATIO = 0.5;

/** @param {unknown} direction */
export function fixedLadderIsShort(direction) {
  const d = String(direction ?? "").trim().toLowerCase();
  if (d === "short" || d === "sell") return true;
  if (d === "long" || d === "buy") return false;
  return isShortDirection(String(direction ?? ""));
}

/** @param {unknown} direction */
export function fixedLadderDirectionKnown(direction) {
  const d = String(direction ?? "").trim().toLowerCase();
  if (!d) return false;
  if (d === "long" || d === "short" || d === "buy" || d === "sell") return true;
  return resolveTradeDirection(d) === "long" || isShortDirection(d);
}

/** @param {number} n */
function fmtPrice(n) {
  return Number(n.toFixed(8)).toString();
}

/**
 * @param {number} entry 成本价（开仓参考价）
 * @param {unknown} direction
 * @returns {{ short: boolean; stopLoss: string; halfTp: string; finalTp: string; breakevenSl: string } | null}
 */
export function computeFixedLadderPrices(entry, direction) {
  const e = Number(entry);
  if (!Number.isFinite(e) || e <= 0) return null;
  if (!fixedLadderDirectionKnown(direction)) return null;
  const short = fixedLadderIsShort(direction);
  const s = short ? -1 : 1;
  return {
    short,
    stopLoss: fmtPrice(e * (1 - (s * FIXED_LADDER_SL_PCT) / 100)),
    halfTp: fmtPrice(e * (1 + (s * FIXED_LADDER_HALF_TP_PCT) / 100)),
    finalTp: fmtPrice(e * (1 + (s * FIXED_LADDER_FINAL_TP_PCT) / 100)),
    breakevenSl: fmtPrice(e),
  };
}

/**
 * 一半仓位向下取整到合约精度；剩下的一半 = 总量 − 一半。
 * @param {unknown} size
 * @param {{ volumePlace?: number; sizeMultiplier?: number }} [contractMeta]
 * @returns {{ half: string; rest: string }}
 */
export function splitFixedLadderSize(size, contractMeta) {
  const total = Number(size);
  if (!Number.isFinite(total) || total <= 0) return { half: "", rest: "" };
  const half = formatOrderSize(total * FIXED_LADDER_HALF_RATIO, contractMeta, { mode: "floor" });
  const halfNum = Number(half);
  if (!(halfNum > 0) || halfNum >= total) {
    // 数量太小无法拆半：不挂减半单，+20% 平全部
    return { half: "", rest: formatOrderSize(total, contractMeta, { mode: "floor" }) || String(size) };
  }
  const rest = formatOrderSize(total - halfNum, contractMeta, { mode: "floor" }) || String(total - halfNum);
  return { half, rest };
}

/**
 * 生成固定阶梯计划（纯计算，便于测试与干跑）。
 * @param {{ entry: number; direction: unknown; size: unknown; contractMeta?: { volumePlace?: number; sizeMultiplier?: number } }} p
 */
export function buildFixedLadderPlan(p) {
  const prices = computeFixedLadderPrices(p.entry, p.direction);
  if (!prices) return null;
  const { half, rest } = splitFixedLadderSize(p.size, p.contractMeta);
  return {
    policy: FIXED_LADDER_POLICY,
    entry: Number(p.entry),
    short: prices.short,
    stopLoss: prices.stopLoss,
    halfTp: prices.halfTp,
    halfSize: half,
    finalTp: prices.finalTp,
    finalSize: rest,
    breakevenSl: prices.breakevenSl,
    marginUsdt: FIXED_LADDER_MARGIN_USDT,
    leverage: FIXED_LADDER_LEVERAGE,
  };
}

/**
 * 把计划写进下单记录：takeProfits[0] = +10%（TP1），供现有 TP1 判断读取。
 * @param {Record<string, unknown>} record
 * @param {NonNullable<ReturnType<typeof buildFixedLadderPlan>>} plan
 */
export function stampFixedLadderRecord(record, plan) {
  record.fixedLadder = {
    policy: plan.policy,
    entry: plan.entry,
    stopLoss: plan.stopLoss,
    halfTp: plan.halfTp,
    halfSize: plan.halfSize,
    finalTp: plan.finalTp,
    finalSize: plan.finalSize,
    breakevenSl: plan.breakevenSl,
    halfTpPlaced: false,
    finalTpPlaced: false,
    halfClosed: false,
    breakevenDone: false,
  };
  record.takeProfits = [plan.halfTp, plan.finalTp];
  record.tpPlans = [
    { level: 1, price: plan.halfTp, size: plan.halfSize, ratio: FIXED_LADDER_HALF_RATIO },
    { level: 2, price: plan.finalTp, size: plan.finalSize, ratio: 1 },
  ].filter((p) => p.size);
  record.stopLossPrice = plan.stopLoss;
  record.initialSlPrice = Number(plan.stopLoss);
  record.initialSlPct = FIXED_LADDER_SL_PCT;
  record.initialTpPrice = Number(plan.halfTp);
  // 让现有 TP1 保本轮询能识别这张单（phase=full）
  record.phase = "full";
  return record;
}

/** @param {Record<string, unknown> | null | undefined} order */
export function isFixedLadderOrder(order) {
  return Boolean(
    order &&
      typeof order === "object" &&
      order.fixedLadder &&
      typeof order.fixedLadder === "object" &&
      /** @type {Record<string, unknown>} */ (order.fixedLadder).policy === FIXED_LADDER_POLICY
  );
}

/**
 * 轮询时判断固定阶梯单需要做什么（纯计算）。
 * @param {Record<string, unknown>} order
 * @param {{ price: number; positionSize?: number | null }} obs
 *   positionSize: 交易所当前持仓数量；null 表示没查到
 * @returns {{ action: "none"|"skip"|"breakeven_only"|"close_rest_at_breakeven"|"done"; reason: string }}
 */
export function decideFixedLadderStep(order, obs) {
  if (!isFixedLadderOrder(order)) return { action: "skip", reason: "not_fixed_ladder" };
  const status = String(order.status ?? "");
  if (["failed", "closed", "reversed", "skipped"].includes(status)) return { action: "skip", reason: "terminal" };
  const fl = /** @type {Record<string, unknown>} */ (order.fixedLadder);
  if (fl.breakevenDone === true) return { action: "done", reason: "breakeven_done" };

  const price = Number(obs.price);
  const entry = Number(fl.entry ?? order.fillPrice);
  const halfTp = Number(fl.halfTp);
  if (!(price > 0) || !(entry > 0) || !(halfTp > 0)) return { action: "none", reason: "missing_price" };
  const short = fixedLadderIsShort(order.holdSide ?? order.side ?? "");
  const original = Number(order.size);
  const pos = obs.positionSize == null ? null : Number(obs.positionSize);

  if (pos != null && Number.isFinite(pos) && pos <= 0) return { action: "skip", reason: "position_closed" };

  const half = Number(fl.halfSize);
  const reduced =
    pos != null &&
    Number.isFinite(pos) &&
    original > 0 &&
    half > 0 &&
    pos <= original - half * 0.5 + 1e-12;
  const reachedHalf = short ? price <= halfTp : price >= halfTp;
  const halfDone = fl.halfClosed === true || reduced || reachedHalf;
  if (!halfDone) return { action: "none", reason: "below_half_tp" };

  const pastEntry = short ? price >= entry : price <= entry;
  if (pastEntry) {
    // 已回到成本价或更差：剩余仓位直接按成本价平掉
    return { action: "close_rest_at_breakeven", reason: reduced ? "reduced_and_back_to_entry" : "back_to_entry" };
  }
  // 减半只由开仓时预挂的 +10% 止盈单完成；这里只负责把剩余仓位止损移到成本价
  return { action: "breakeven_only", reason: reduced ? "position_reduced" : "price_reached_half_tp" };
}

/**
 * 自动下单杠杆约定（用户 2026-12-15）：保证金一律 3u；
 *   山寨 10x；BTC / ETH 100x；黄金（XAU / PAXG 等）与美股代币（MU、SNDK 等）50x。
 * 美股代币名单来自 oi_mornitor/data/equity_tradfi_expand_aliases.json 的 symbols，另补 SNDK。
 * 按去掉 USDT/USDC 后缀的基础币种全等匹配，普通山寨不会被误判成美股。
 */
export const AUTO_TRADE_LEVERAGE_ALT = 10;
export const AUTO_TRADE_LEVERAGE_MAJOR = 100;
export const AUTO_TRADE_LEVERAGE_TRADFI = 50;

const MAJOR_BASES = new Set(["BTC", "ETH"]);
const GOLD_BASES = new Set(["XAU", "PAXG", "XAUT", "GOLD", "XAG"]);
const EQUITY_BASES = new Set([
  "QQQ", "SPY", "SOXL", "NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "GOOG", "META", "AVGO", "TSM",
  "TSLA", "PLTR", "ORCL", "MSTR", "COIN", "HOOD", "CRCL", "MU", "INTC", "AMD", "MRVL", "LITE",
  "WDC", "COHR", "ARM", "RKLB", "IREN", "NBIS", "SMH", "BABA", "NFLX", "CRM", "SNOW", "CRWD",
  "ADBE", "ASML", "QCOM", "APP", "DKNG", "IBM", "LLY", "ASTS", "IONQ", "HIMS", "UBER", "RDDT",
  "PANW", "NET", "SNDK",
]);

/** @param {unknown} symbol */
export function autoTradeBaseSymbol(symbol) {
  let s = String(symbol ?? "").toUpperCase().trim();
  s = s.replace(/[-_/]/g, "");
  s = s.replace(/(USDT|USDC|BUSD|USD)$/, "");
  s = s.replace(/^(CMT)/, "");
  return s;
}

/**
 * @param {unknown} symbol
 * @returns {{ leverage: number; tier: "major"|"tradfi"|"alt" }}
 */
export function resolveAutoTradeLeverageTier(symbol) {
  const base = autoTradeBaseSymbol(symbol);
  if (MAJOR_BASES.has(base)) return { leverage: AUTO_TRADE_LEVERAGE_MAJOR, tier: "major" };
  if (GOLD_BASES.has(base) || EQUITY_BASES.has(base)) return { leverage: AUTO_TRADE_LEVERAGE_TRADFI, tier: "tradfi" };
  return { leverage: AUTO_TRADE_LEVERAGE_ALT, tier: "alt" };
}

/** @param {unknown} symbol */
export function resolveAutoTradeLeverage(symbol) {
  return resolveAutoTradeLeverageTier(symbol).leverage;
}
