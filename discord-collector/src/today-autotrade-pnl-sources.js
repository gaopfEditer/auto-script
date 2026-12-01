/**
 * 今日盈亏页：来源分桶（巨鲸 / 实时带单 / Telegram），只读展示。
 */
import { resolveSourcePlatform } from "./card-archive-service.js";
import { parseSigSourceFlags } from "./kolvip-sig-sources.js";

/** @typedef {"kolvip"|"copy_trading"|"telegram"|"binance_plaza"|"other"} TodayPnlSourceBucket */

export const TODAY_PNL_UI_SOURCES = Object.freeze({
  kolvip: { id: "kolvip", label: "巨鲸", defaultOn: true },
  copy_trading: { id: "copy_trading", label: "实时带单", defaultOn: false },
  telegram: { id: "telegram", label: "telegram", defaultOn: false },
});

/** @type {TodayPnlSourceBucket[]} */
export const TODAY_PNL_SETTLEMENT_BUCKETS = ["kolvip", "copy_trading", "telegram"];

/**
 * @param {unknown} raw
 */
export function parseTodayPnlSourceFilter(raw) {
  if (raw == null || String(raw).trim() === "") {
    return ["kolvip"];
  }
  const flags = parseSigSourceFlags(raw);
  /** @type {TodayPnlSourceBucket[]} */
  const out = [];
  if (flags.kolvip) out.push("kolvip");
  if (flags.copy) out.push("copy_trading");
  if (flags.telegram) out.push("telegram");
  if (!out.length) return ["kolvip"];
  return out;
}

/**
 * @param {TodayPnlSourceBucket} bucket
 */
export function todayPnlSourceBucketLabel(bucket) {
  if (bucket === "kolvip") return "巨鲸";
  if (bucket === "copy_trading") return "实时带单";
  if (bucket === "telegram") return "Telegram";
  if (bucket === "binance_plaza") return "币安广场";
  return "其他";
}

/**
 * @param {Record<string, unknown>} card archiveCardToClient 形态
 * @returns {TodayPnlSourceBucket}
 */
export function resolveTodayPnlSourceBucket(card) {
  const st = String(card.sourceType ?? card.source_type ?? "").toLowerCase();
  const platform = resolveSourcePlatform(st);
  const source = String(card.source ?? "").toLowerCase();
  const channelId = String(card.channelId ?? card.channel_id ?? "").toLowerCase();
  const sourceRef = String(card.sourceRef ?? card.source_ref ?? "").toLowerCase();
  const pj =
    card.parsedJson && typeof card.parsedJson === "object"
      ? /** @type {Record<string, unknown>} */ (card.parsedJson)
      : card.parsed_json && typeof card.parsed_json === "object"
        ? /** @type {Record<string, unknown>} */ (card.parsed_json)
        : {};

  const metaVia = String(pj.via ?? "").toLowerCase();
  const sourceMode = String(pj.source_mode ?? "").toLowerCase();
  const sourceModes = Array.isArray(pj.source_modes)
    ? pj.source_modes.map((x) => String(x ?? "").toLowerCase())
    : [];
  const listId = String(pj.list_id ?? "").toLowerCase();
  const sig =
    pj.signal && typeof pj.signal === "object"
      ? /** @type {Record<string, unknown>} */ (pj.signal)
      : null;
  const copySettlement =
    pj.copy_settlement ??
    (sig?.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : null);

  const isCopy =
    source.includes("binance_copy") ||
    source.includes("copy_trading") ||
    metaVia === "copy_trading" ||
    metaVia === "copy" ||
    sourceMode === "binance_copy_trading" ||
    sourceModes.includes("binance_copy_trading") ||
    channelId === "binance_copy_trading" ||
    channelId.startsWith("copy_lead_") ||
    sourceRef === "binance_copy_trading" ||
    sourceRef.startsWith("copy_lead_") ||
    listId.startsWith("binance:copy:") ||
    Boolean(copySettlement);

  if (isCopy) return "copy_trading";
  if (platform === "telegram" || st === "telegram") return "telegram";
  if (
    platform === "kolvip" ||
    st === "kolvip" ||
    source.startsWith("kolvip") ||
    channelId.startsWith("kolvip_")
  ) {
    return "kolvip";
  }
  if (platform === "binance" || st === "binance") return "binance_plaza";
  return "other";
}

/**
 * @param {Record<string, unknown>} trade
 * @param {TodayPnlSourceBucket[]} selected
 */
export function tradeMatchesTodayPnlSources(trade, selected) {
  const buckets = selected?.length ? selected : ["kolvip"];
  const b = String(trade.sourceBucket ?? trade.source_bucket ?? "").trim();
  return buckets.includes(/** @type {TodayPnlSourceBucket} */ (b));
}

/**
 * @param {Record<string, unknown>[]} trades
 * @param {TodayPnlSourceBucket[]} selected
 */
export function filterTodayPnlTradesBySources(trades, selected) {
  return (trades ?? []).filter((t) => tradeMatchesTodayPnlSources(t, selected));
}

/**
 * 今日汇总结算总额：已结 progress/路径盈亏 + 未结行用 pickPnl（含现价 MTM）。
 * @param {Record<string, unknown>[]} rows
 * @param {(row: Record<string, unknown>) => number | null | undefined} pickPnlUsdt
 */
export function computeTodayPnlUnifiedSummary(rows, pickPnlUsdt) {
  let settledPnlUsdt = 0;
  let openPnlUsdt = 0;
  let openCount = 0;
  let closedCount = 0;
  for (const t of rows ?? []) {
    if (t.closed) closedCount += 1;
    else openCount += 1;
    const p = pickPnlUsdt(t);
    if (p == null || !Number.isFinite(Number(p))) continue;
    const n = Number(p);
    if (t.closed) settledPnlUsdt += n;
    else openPnlUsdt += n;
  }
  const unifiedTotalUsdt = Math.round((settledPnlUsdt + openPnlUsdt) * 100) / 100;
  settledPnlUsdt = Math.round(settledPnlUsdt * 100) / 100;
  openPnlUsdt = Math.round(openPnlUsdt * 100) / 100;
  return {
    tradeCards: rows?.length ?? 0,
    openCount,
    closedCount,
    settledPnlUsdt,
    openPnlUsdt,
    unifiedTotalUsdt,
    sumPnlUsdt: unifiedTotalUsdt,
    closedPnlUsdt: settledPnlUsdt,
  };
}

/**
 * @param {Record<string, unknown>} card
 */
export function qualifiesTodayPnlSettlementCard(card) {
  const bucket = resolveTodayPnlSourceBucket(card);
  return TODAY_PNL_SETTLEMENT_BUCKETS.includes(bucket);
}