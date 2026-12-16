/**
 * MySQL 无 TG 卡时，用 telegram/.backfill_cache 已 enrich 的回测项补齐 telegram-sig 榜单/博主页。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveTelegramGroupEvalWindows } from "./card-eval-api.js";
import { telegramWindowKeyForSigRange } from "./kolvip-sig-sources.js";
import {
  normalizeTelegramChatIdKey,
  telegramChannelEvalSideDefault,
  telegramChannelEvalMessageTpslOnly,
} from "./telegram-channel-profiles.js";
import { sumPartialExitPriceMovePct } from "./card-liquidation-engine.js";
import {
  mergeBloggerRowsBySymbolOpenWindow,
  priceMovePnlPct,
  reconcileBloggerRowYield,
  rowDisplayYieldPct,
} from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKFILL_CACHE_DIR = path.join(__dirname, "..", "..", "telegram", ".backfill_cache");

/** @type {{ loadedAt: number, map: Map<string, Record<string, unknown>[]> } | null} */
let cacheIndex = null;
const INDEX_TTL_MS = 60_000;

/**
 * @param {unknown} item
 */
function signalMs(item) {
  const t = item && typeof item === "object" ? item.signalAt ?? item.at : null;
  if (!t) return NaN;
  const ms = Date.parse(String(t));
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * @param {Record<string, unknown>} item
 */
function backfillItemLiquidationCard(item) {
  const flat = item?.flat && typeof item.flat === "object" ? item.flat : null;
  const profiles =
    flat?.profiles && typeof flat.profiles === "object"
      ? /** @type {Record<string, unknown>} */ (flat.profiles).card
      : null;
  return profiles && typeof profiles === "object" ? profiles : null;
}

export function isDecidedBackfillBacktestItem(item, chatId = "") {
  if (!item?.entered || item.backtestInvalid) return false;
  const card = backfillItemLiquidationCard(item);
  const tpHits = Array.isArray(card?.tpHits) ? card.tpHits : [];
  const pathClosed =
    Boolean(card?.slHitAt) ||
    String(card?.status ?? "") === "closed_sl" ||
    String(card?.status ?? "") === "closed_tp" ||
    (tpHits.length > 0 && String(card?.status ?? "") === "partial_tp");
  if (telegramChannelEvalMessageTpslOnly(chatId)) {
    return pathClosed;
  }
  const move = backfillItemPriceMovePct(item, chatId);
  if (move != null && (move > 0.01 || move < -0.01)) return true;
  if (item.pnlPct == null || Number.isNaN(Number(item.pnlPct))) return false;
  const pnl = Number(item.pnlPct);
  const outcome = String(item.outcome ?? "");
  if (outcome === "take_profit" || outcome === "stop_loss") return true;
  return pnl > 0.01 || pnl < -0.01;
}

/**
 * @param {Record<string, unknown>} item
 * @param {number} fromMs
 * @param {number} toMs
 */
export function backfillItemInEvalWindow(item, fromMs, toMs) {
  const ms = signalMs(item);
  if (!Number.isFinite(ms)) return false;
  if (fromMs > 0 && ms < fromMs) return false;
  if (toMs > 0 && ms > toMs) return false;
  return true;
}

/**
 * @param {Record<string, unknown>|null} card
 * @param {Record<string, unknown>} item
 */
export function backfillItemSideLabel(card, item, chatId = "") {
  const d = String(item.direction ?? "").trim();
  if (/空|short/i.test(d)) return "空";
  if (/多|long/i.test(d)) return "多";
  if (card?.isShort === true) return "空";
  if (card?.isShort === false) return "多";
  const channelDefault = chatId ? telegramChannelEvalSideDefault(chatId) : null;
  return channelDefault;
}

/**
 * KPI/明细收益按开平价 1x 涨跌幅（不用信号里杠杆后的 pnlPct 相加）。
 * @param {Record<string, unknown>} item
 */
export function backfillItemPriceMovePct(item, chatId = "") {
  const flat = item.flat && typeof item.flat === "object" ? item.flat : null;
  const card =
    flat?.profiles && typeof flat.profiles === "object"
      ? /** @type {Record<string, unknown>} */ (flat.profiles).card
      : null;
  const c = card && typeof card === "object" ? card : null;
  const entry = Number(item.entryPriceUsed ?? c?.entryPriceUsed);
  const side = backfillItemSideLabel(c, item, chatId);
  const isShort = side === "空";
  const isLong = side === "多";
  if (!Number.isFinite(entry) || entry <= 0 || (!isShort && !isLong)) return null;
  const tpHits = Array.isArray(c?.tpHits) ? c.tpHits : [];
  const sl = c?.slPrice ?? c?.stopLoss ?? null;
  const slHitAt = c?.slHitAt ?? null;
  if (tpHits.length > 0 || slHitAt) {
    return sumPartialExitPriceMovePct(
      /** @type {Array<{ sizePct: number, price: number }>} */ (tpHits),
      sl != null ? Number(sl) : null,
      slHitAt ? String(slHitAt) : null,
      entry,
      isShort,
    );
  }
  const exit = Number(c?.settlementPrice);
  if (!Number.isFinite(exit) || exit <= 0) return null;
  let pct;
  if (isShort) pct = ((entry - exit) / entry) * 100;
  else pct = ((exit - entry) / entry) * 100;
  return Math.round(pct * 100) / 100;
}

/**
 * 同一仓位多段 TP/加仓消息只计一笔（按 symbol+入场+结算价+时间）。
 * @param {Record<string, unknown>[]} items
 */
export function dedupeBackfillBacktestItems(items, chatId = "") {
  /** @type {Map<string, Record<string, unknown>>} */
  const byKey = new Map();
  for (const it of items) {
    if (!isDecidedBackfillBacktestItem(it, chatId)) continue;
    const flat = it.flat && typeof it.flat === "object" ? it.flat : null;
    const card =
      flat?.profiles && typeof flat.profiles === "object"
        ? /** @type {Record<string, unknown>} */ (flat.profiles).card
        : null;
    const c = card && typeof card === "object" ? card : null;
    const key = [
      String(it.symbol ?? ""),
      String(c?.entryPriceUsed ?? it.entryPriceUsed ?? ""),
      String(c?.settlementPrice ?? ""),
      String(c?.settlementAt ?? c?.slHitAt ?? ""),
    ].join("|");
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, it);
      continue;
    }
    const t = signalMs(it);
    const pt = signalMs(prev);
    if (Number.isFinite(t) && (!Number.isFinite(pt) || t < pt)) byKey.set(key, it);
  }
  return [...byKey.values()].sort((a, b) => (signalMs(b) || 0) - (signalMs(a) || 0));
}

/**
 * @param {Record<string, unknown>} item
 */
export function backfillItemToSigHistoryRow(item, chatId = "") {
  const flat = item.flat && typeof item.flat === "object" ? item.flat : null;
  const profiles =
    flat?.profiles && typeof flat.profiles === "object"
      ? /** @type {Record<string, unknown>} */ (flat.profiles).card
      : null;
  const card = profiles && typeof profiles === "object" ? profiles : null;
  const tpHits = Array.isArray(card?.tpHits) ? card.tpHits : [];
  let exitPx = null;
  if (card?.settlementPrice != null && Number.isFinite(Number(card.settlementPrice))) {
    exitPx = Number(card.settlementPrice);
  }
  let closeAt =
    String(card?.settlementAt ?? card?.slHitAt ?? flat?.closedAt ?? "").trim() || "";
  if (card?.slHitAt && !closeAt) closeAt = String(card.slHitAt);
  if (tpHits.length && !closeAt) {
    const last = tpHits[tpHits.length - 1];
    if (last?.hitAt) closeAt = String(last.hitAt);
    if (last?.price != null && exitPx == null) exitPx = Number(last.price);
  }
  const openRaw = item.signalAt ?? item.at ?? "";
  if (closeAt && openRaw) {
    const o = Date.parse(String(openRaw));
    const c = Date.parse(String(closeAt));
    if (Number.isFinite(o) && Number.isFinite(c) && c < o - 60_000) closeAt = "";
  }
  const sym = String(item.symbol ?? "");
  const priceMove = backfillItemPriceMovePct(item, chatId);
  const lev = Number(item.pnlPct);
  const base = {
    id: String(item.digest ?? item.id ?? ""),
    coin: sym.replace(/USDT.*$/i, "").trim(),
    symbol: sym,
    side: backfillItemSideLabel(card, item, chatId),
    outcome: item.outcome ?? null,
    status: "done",
    r: null,
    pnl_pct: priceMove != null ? priceMove : item.pnlPct,
    pnl_pct_leveraged: Number.isFinite(lev) ? lev : null,
    at: item.signalAt ?? item.at,
    open_time: openRaw ? String(openRaw) : "",
    close_time: closeAt,
    text: String(item.preview ?? "").slice(0, 200),
    entry_px: item.entryPriceUsed ?? card?.entryPriceUsed ?? null,
    exit_px: exitPx,
    settled: true,
    source: "backfill-cache/month3",
    yield_basis: priceMove != null ? "price_move_1x_tpsl_path" : "leveraged_backfill",
  };
  let row = reconcileBloggerRowYield(base);
  const fromPx = priceMovePnlPct(row);
  if (fromPx != null) {
    row.pnl_pct = fromPx;
    row.r = fromPx;
    row.yield_basis = "price_move_1x_tpsl_path";
  }
  return row;
}

/**
 * @param {Record<string, unknown>[]} items
 */
/** @param {Record<string, unknown>[]} history */
function statFromDisplayHistory(history) {
  const merged = mergeBloggerRowsBySymbolOpenWindow(history);
  let count = 0;
  let totalPnlPct = 0;
  let wins = 0;
  for (const row of merged) {
    if (String(row.status ?? "") !== "done") continue;
    const y = rowDisplayYieldPct(row);
    if (y == null || !Number.isFinite(y)) continue;
    count += 1;
    totalPnlPct += y;
    if (y > 0.01) wins += 1;
  }
  const win_rate = count ? Math.round((wins / count) * 1000) / 10 : 0;
  const r = Math.round(totalPnlPct * 100) / 100;
  return {
    count,
    win_rate,
    r,
    pl: `${Math.round(totalPnlPct * 10) / 10}%`,
    ranked: count >= 5,
    history: merged,
  };
}

function aggregateBackfillItems(items, chatId = "") {
  const decided = dedupeBackfillBacktestItems(items, chatId);
  /** @type {Record<string, unknown>[]} */
  const history = decided.map((it) => backfillItemToSigHistoryRow(it, chatId));
  const agg = statFromDisplayHistory(history);
  return { ...agg };
}

function loadCacheIndex() {
  const now = Date.now();
  if (cacheIndex && now - cacheIndex.loadedAt < INDEX_TTL_MS) {
    return cacheIndex.map;
  }
  /** @type {Map<string, Record<string, unknown>[]>} */
  const map = new Map();
  if (!fs.existsSync(BACKFILL_CACHE_DIR)) {
    cacheIndex = { loadedAt: now, map };
    return map;
  }
  const tryFile = (filePath) => {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
      const groups = Array.isArray(raw.groups) ? raw.groups : [];
      for (const g of groups) {
        const chatId = normalizeTelegramChatIdKey(g?.chatId);
        const items = Array.isArray(g?.backtestItems) ? g.backtestItems : null;
        if (!chatId || !items?.length) continue;
        const prev = map.get(chatId);
        if (!prev || items.length > prev.length) map.set(chatId, items);
      }
    } catch {
      /* ignore */
    }
  };
  for (const prefer of [
    "month6.latest.json",
    "month4.latest.json",
    "month3.latest.json",
    "month2.latest.json",
    "month1.latest.json",
  ]) {
    tryFile(path.join(BACKFILL_CACHE_DIR, prefer));
  }
  for (const name of fs.readdirSync(BACKFILL_CACHE_DIR)) {
    if (!name.endsWith(".json") || name === "month2.latest.json") continue;
    tryFile(path.join(BACKFILL_CACHE_DIR, name));
  }
  cacheIndex = { loadedAt: now, map };
  return map;
}

/**
 * @param {string} chatId
 */
export function loadBackfillBacktestItemsForChat(chatId) {
  const id = normalizeTelegramChatIdKey(chatId);
  if (!id) return [];
  const map = loadCacheIndex();
  return map.get(id) ?? [];
}

/**
 * @param {string} chatId
 * @param {string} range
 */
export function buildTelegramSigOverlayForChat(chatId, range) {
  const allItems = loadBackfillBacktestItemsForChat(chatId);
  if (!allItems.length) return null;
  const windows = resolveTelegramGroupEvalWindows();
  const winKey = telegramWindowKeyForSigRange(range);
  const win = windows[/** @type {"month"|"week"|"halfYear"|"all"} */ (winKey)];
  if (!win) return null;
  const fromMs = win.allTime ? 0 : Number(win.fromMs) || 0;
  const toMs = Number(win.toMs) || Date.now();
  const inWindow = allItems.filter((it) => backfillItemInEvalWindow(it, fromMs, toMs));
  const agg = aggregateBackfillItems(inWindow, chatId);
  if (!agg.count) return null;
  return {
    stat: {
      count: agg.count,
      win_rate: agg.win_rate,
      r: agg.r,
      pl: agg.pl,
      sourceTag: "Telegram",
    },
    history: agg.history,
    open: [],
    rankRow: {
      count: agg.count,
      win_rate: agg.win_rate,
      r: agg.r,
      pl: agg.pl,
      ranked: agg.ranked,
    },
    source: "backfill-cache/month2",
  };
}