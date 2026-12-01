/**
 * 今日盈亏页：币安实时带单只读并入（operate cards.db / 与 binance-copy-sig-sync 同源本地池）。
 */
import { loadOperateCopyCardsFromLocalDb } from "./binance-copy-operate-local.js";
import {
  cardToHistoryRow,
  isCopySettledOpenLegCard,
} from "./binance-copy-sig-sync.js";
import { copyCardRowId, copyCardTradeAnchorMs, leadIdFromCard } from "./binance-copy-sig-range.js";
import { parseTradeTimeMs } from "./copy-lead-profile.js";
import {
  mergeBloggerRowsBySymbolOpenWindow,
  MERGE_OPEN_WINDOW_MS,
  rowSideKind,
} from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import { todayPnlSourceBucketLabel } from "./today-autotrade-pnl-sources.js";

/** @readonly */
export const TODAY_PNL_COPY_TRADE_SOURCE = "operate_cards.db+binance-copy-sig-sync";

const DEFAULT_MARGIN_USDT = 2;

/**
 * @param {unknown[]} cards
 * @param {number} fromMs
 * @param {number} toMs
 */
export function filterCopyCardsByShanghaiDay(cards, fromMs, toMs) {
  const lo = Number(fromMs);
  const hi = Number(toMs);
  return (cards || []).filter((card) => {
    if (!card || typeof card !== "object") return false;
    if (isCopySettledOpenLegCard(card)) return false;
    const ms = copyCardTradeAnchorMs(card);
    return Number.isFinite(ms) && ms >= lo && ms <= hi;
  });
}

/** @param {string} raw */
function sideToDirectionLabel(raw) {
  const k = rowSideKind(raw);
  if (k === "long") return "做多";
  if (k === "short") return "做空";
  if (String(raw ?? "").toLowerCase() === "mixed") return "混合";
  const s = String(raw ?? "").trim();
  if (/多/.test(s)) return "做多";
  if (/空/.test(s)) return "做空";
  return s || "—";
}

/** @param {string} id */
export function syntheticCopyCardId(id) {
  const s = String(id || "").trim() || "_";
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = (h * 33) ^ s.charCodeAt(i);
  }
  const n = h >>> 0;
  return n > 0 ? -Math.min(n, 2_000_000_000) : -1;
}

/** @param {unknown} raw */
export function parseTodayPnlMarkCardId(raw) {
  if (raw == null || raw === "") return null;
  const cardId = Number(raw);
  if (!Number.isFinite(cardId) || cardId === 0) return null;
  return cardId;
}

/** @param {number} cardId */
export function isCopySyntheticCardId(cardId) {
  return Number.isFinite(cardId) && cardId < 0;
}

/**
 * 在 operate 池内按合成 cardId 找回今日盈亏行（只读）。
 * @param {number} cardId
 * @param {{ fromMs?: number, toMs?: number, loadCards?: () => unknown[] }} [opts]
 */
export function findTodayPnlCopyTradeByCardId(cardId, opts = {}) {
  if (!isCopySyntheticCardId(cardId)) return null;
  const loader = opts.loadCards ?? loadOperateCopyCardsFromLocalDb;
  const pool = loader();
  const fromMs = Number(opts.fromMs ?? 0);
  const toMs = Number(opts.toMs ?? Number.MAX_SAFE_INTEGER);

  const tryFind = (/** @type {unknown[]} */ cards) => {
    const trades = buildTodayPnlTradesFromCopyDayCards(cards);
    return trades.find((t) => Number(t.cardId) === cardId) ?? null;
  };

  const inDay = filterCopyCardsByShanghaiDay(pool, fromMs, toMs);
  const hit = tryFind(inDay);
  if (hit) return hit;
  if (inDay.length < pool.length) return tryFind(pool);
  return null;
}

/**
 * @param {Record<string, unknown>} row
 * @param {Record<string, unknown>} [card]
 */
export function historyRowToTodayPnlCopyTrade(row, card = {}) {
  const leadId = String(row.lead_id ?? leadIdFromCard(card) ?? "").trim();
  const rowId = String(row.id ?? copyCardRowId(card) ?? "").trim();
  const author = String(card.author ?? row.channelName ?? "").trim();
  const channelName = author || (leadId ? `带单 ${leadId}` : "币安带单");
  const channelId = leadId ? `copy_lead_${leadId}` : "binance_copy_trading";
  const margin = DEFAULT_MARGIN_USDT;
  const pnlPct =
    row.pnl_pct != null && Number.isFinite(Number(row.pnl_pct))
      ? Number(row.pnl_pct)
      : row.r != null && Number.isFinite(Number(row.r))
        ? Number(row.r)
        : null;
  const pnlUsdt =
    pnlPct != null && Number.isFinite(pnlPct)
      ? Math.round((margin * pnlPct) / 100 * 100) / 100
      : null;
  const closed = row.status === "done" || row.settled === true || row.settlement_state === "settled";
  const anchorRaw = row.open_time ?? row.at ?? row.close_time ?? card.created_at ?? "";
  const anchorMs = parseTradeTimeMs(anchorRaw);
  const openRaw = String(row.open_time ?? "").trim();
  const closeRaw = String(row.close_time ?? "").trim();
  const openMs = parseTradeTimeMs(openRaw);
  const signalAt = Number.isFinite(openMs)
    ? new Date(openMs).toISOString()
    : Number.isFinite(anchorMs)
      ? new Date(anchorMs).toISOString()
      : String(anchorRaw || "");
  const closeAtMs = closed && closeRaw ? parseTradeTimeMs(closeRaw) : NaN;
  const closeAt =
    closed && closeRaw
      ? Number.isFinite(closeAtMs)
        ? new Date(closeAtMs).toISOString()
        : closeRaw
      : null;
  const exitPx = row.exit_px != null ? Number(row.exit_px) : null;
  const listId = leadId ? `binance:copy:${leadId}` : "";
  /** @type {Record<string, unknown>} */
  const trade = {
    cardId: syntheticCopyCardId(rowId || `${leadId}|${row.symbol}|${signalAt}`),
    uid: rowId ? `COPY-${rowId}` : `COPY-${leadId}:${row.symbol}`,
    copyContentId: rowId || null,
    symbol: row.symbol ?? row.coin,
    channelId,
    channelName,
    sourceType: "binance_copy_trading",
    source: "binance_copy_trading",
    sourceRef: listId || "binance_copy_trading",
    sourceLabel: todayPnlSourceBucketLabel("copy_trading"),
    sourceBucket: "copy_trading",
    signalAt,
    orderAt: openRaw || signalAt,
    openAt: openRaw || signalAt,
    closeAt,
    exitPriceDisplay:
      closed && exitPx != null && Number.isFinite(exitPx) && exitPx > 0 ? String(exitPx) : null,
    marginUsdt: margin,
    defaultMarginUsdt: margin,
    hasLiveAutotrade: false,
    pnlPct,
    pnlUsdt,
    closed,
    progressStatus: closed ? "settled" : row.status === "open" ? "open" : "",
    progressOutcome: pnlPct != null && closed ? (pnlPct >= 0 ? "take_profit" : "stop_loss") : "",
    displayOutcome: pnlPct != null && closed ? (pnlPct >= 0 ? "take_profit" : "stop_loss") : "",
    exchanges: [],
    brief: String(row.text ?? card.text ?? "").slice(0, 120),
    direction: sideToDirectionLabel(row.side),
    entryPrice: row.entry_px != null ? String(row.entry_px) : null,
    entryPriceDisplay: row.entry_px != null ? String(row.entry_px) : "—",
    entryPriceKind: row.entry_px != null ? "used" : "",
    stopLossPrice: null,
    takeProfitPrices: [],
    takeProfitText: null,
    copyTradeSource: TODAY_PNL_COPY_TRADE_SOURCE,
    isCopySynthetic: true,
    parsedJson: {
      via: "copy_trading",
      source_mode: "binance_copy_trading",
      source_modes: ["binance_copy_trading"],
      list_id: listId || undefined,
      copy_settlement: { status: closed ? "settled" : "open" },
    },
  };
  if (row.merged_leg_count != null && Number(row.merged_leg_count) > 1) {
    trade.merged_leg_count = Number(row.merged_leg_count);
    if (row.merge_tag) trade.merge_tag = row.merge_tag;
    if (Array.isArray(row.merge_ids)) trade.merge_ids = row.merge_ids;
  }
  return trade;
}

/**
 * @param {unknown[]} dayCards
 */
export function buildTodayPnlTradesFromCopyDayCards(dayCards) {
  /** @type {Map<string, Array<Record<string, unknown>>>} */
  const byLead = new Map();
  /** @type {Map<string, Record<string, unknown>>} */
  const cardById = new Map();

  for (const card of dayCards || []) {
    if (!card || typeof card !== "object") continue;
    const c = /** @type {Record<string, unknown>} */ (card);
    const lid = leadIdFromCard(c) || "_";
    const bucket = byLead.get(lid) || [];
    bucket.push(c);
    byLead.set(lid, bucket);
    const rid = copyCardRowId(c);
    if (rid) cardById.set(rid, c);
  }

  /** @type {Record<string, unknown>[]} */
  const trades = [];
  for (const [leadId, cards] of byLead.entries()) {
    const history = cards
      .map((c) => cardToHistoryRow(c))
      .filter((r) => r.id);
    const merged = mergeBloggerRowsBySymbolOpenWindow(history, { windowMs: MERGE_OPEN_WINDOW_MS });
    for (const row of merged) {
      const card =
        cardById.get(String(row.id ?? "")) ??
        cards.find((c) => copyCardRowId(c) === String(row.id ?? "")) ??
        cards[0];
      trades.push(historyRowToTodayPnlCopyTrade(row, /** @type {Record<string, unknown>} */ (card)));
    }
    if (!merged.length && leadId !== "_") {
      /* unexpected empty after filter */
    }
  }
  trades.sort((a, b) => parseTradeTimeMs(b.signalAt) - parseTradeTimeMs(a.signalAt));
  return trades;
}

/**
 * @param {Record<string, unknown>[]} mysqlTrades
 * @param {ReturnType<typeof archiveCardToClient>|Record<string, unknown>} [card]
 */
function collectMysqlCopyFingerprints(mysqlTrades, card) {
  /** @type {Set<string>} */
  const ids = new Set();
  const add = (x) => {
    const s = String(x ?? "").trim();
    if (!s) return;
    ids.add(s);
    if (s.startsWith("COPY-")) ids.add(s.slice(5));
    if (s.startsWith("SC-")) ids.add(s.slice(3));
  };

  for (const t of mysqlTrades || []) {
    if (String(t.sourceBucket ?? "") !== "copy_trading") continue;
    add(t.copyContentId);
    add(t.uid);
    if (Array.isArray(t.merge_ids)) {
      for (const mid of t.merge_ids) add(mid);
    }
  }

  if (card && typeof card === "object") {
    const pj =
      card.parsedJson && typeof card.parsedJson === "object"
        ? /** @type {Record<string, unknown>} */ (card.parsedJson)
        : {};
    add(card.uid);
    add(card.sourceRef);
    const sig =
      pj.signal && typeof pj.signal === "object"
        ? /** @type {Record<string, unknown>} */ (pj.signal)
        : {};
    const st =
      pj.copy_settlement && typeof pj.copy_settlement === "object"
        ? /** @type {Record<string, unknown>} */ (pj.copy_settlement)
        : sig.copy_settlement && typeof sig.copy_settlement === "object"
          ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
          : {};
    add(st.content_id);
    add(st.close_content_id);
    add(st.open_content_id);
    add(pj.content_id);
    add(card.id != null ? `SC-${card.id}` : "");
  }
  return ids;
}

/**
 * @param {Record<string, unknown>[]} mysqlTrades
 * @param {Record<string, unknown>[]} copyTrades
 * @param {Set<string>} [extraIds]
 */
export function omitCopyTradesAlreadyInMysql(mysqlTrades, copyTrades, extraIds = new Set()) {
  const seen = new Set(extraIds);
  for (const t of mysqlTrades || []) {
    for (const id of collectMysqlCopyFingerprints([t], null)) seen.add(id);
  }
  return (copyTrades || []).filter((ct) => {
    const id = String(ct.copyContentId ?? "").trim();
    if (id && seen.has(id)) return false;
    if (Array.isArray(ct.merge_ids) && ct.merge_ids.some((mid) => seen.has(String(mid)))) return false;
    const uid = String(ct.uid ?? "").trim();
    if (uid && seen.has(uid.replace(/^COPY-/, ""))) return false;
    return true;
  });
}

/**
 * @param {{ fromMs: number, toMs: number, loadCards?: () => unknown[] }} opts
 */
export function loadTodayPnlCopyTrades(opts) {
  const loader = opts.loadCards ?? loadOperateCopyCardsFromLocalDb;
  const pool = loader();
  const dayCards = filterCopyCardsByShanghaiDay(pool, opts.fromMs, opts.toMs);
  return {
    source: TODAY_PNL_COPY_TRADE_SOURCE,
    poolCount: pool.length,
    dayCount: dayCards.length,
    trades: buildTodayPnlTradesFromCopyDayCards(dayCards),
  };
}

/**
 * 在主流程中并入：MySQL 行上的 copy 指纹 + 外部带单行。
 * @param {Record<string, unknown>[]} mysqlTrades
 * @param {{ fromMs: number, toMs: number, loadCards?: () => unknown[] }} range
 * @param {Iterable<{ card: Record<string, unknown> }>} [mysqlCopyCards]
 */
export function appendTodayPnlCopyTrades(mysqlTrades, range, mysqlCopyCards = []) {
  const extra = new Set();
  for (const item of mysqlCopyCards) {
    const card = item?.card;
    if (!card) continue;
    for (const id of collectMysqlCopyFingerprints([], card)) extra.add(id);
  }
  const loaded = loadTodayPnlCopyTrades(range);
  const filtered = omitCopyTradesAlreadyInMysql(mysqlTrades, loaded.trades, extra);
  return { ...loaded, trades: filtered, appended: filtered.length };
}