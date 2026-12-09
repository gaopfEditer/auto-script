/**
 * 今日盈亏列表：按开单/平仓时刻用 1m K 线补全开仓价、结算价（展示用）。
 */
import { fetchKlinesForCard } from "./card-price-fetch.js";
import {
  klineCloseAtTime,
  klineOpenAtTime,
} from "./kolvip-sig-blogger-time-prices.js";
import { formatDisplayPrice } from "./today-autotrade-pnl-display.js";

const MS_MIN = 60_000;
const PAD_MS = 5 * MS_MIN;

/** @param {Record<string, unknown>} t */
function tradeOpenMs(t) {
  for (const f of [t.openAt, t.orderAt, t.signalAt]) {
    const ms = Date.parse(String(f ?? ""));
    if (Number.isFinite(ms)) return ms;
  }
  return NaN;
}

/** @param {Record<string, unknown>} t @param {number} openMs */
function tradeCloseMs(t, openMs) {
  const ms = Date.parse(String(t.closeAt ?? ""));
  if (Number.isFinite(ms)) return ms;
  if (t.closed && Number.isFinite(openMs)) return openMs;
  return NaN;
}

/** @param {unknown} v */
function hasDisplayPrice(v) {
  const s = String(v ?? "").trim();
  return Boolean(s && s !== "—");
}

/** @param {Record<string, unknown>} t */
function needsEntryKline(t) {
  if (hasDisplayPrice(t.entryPrice) && t.entryPriceKind !== "market_at_signal") return false;
  const d = String(t.entryPriceDisplay ?? "").trim();
  if (d && d !== "—" && d !== "发单市价" && !d.startsWith("发单市价 ")) return false;
  return Number.isFinite(tradeOpenMs(t));
}

/** @param {Record<string, unknown>} t */
function needsExitKline(t) {
  if (!t.closed) return false;
  return !hasDisplayPrice(t.exitPriceDisplay);
}

/**
 * @param {Record<string, unknown>[]} trades
 * @param {{ maxRows?: number }} [opts]
 */
export async function enrichTodayPnlTradesTimePrices(trades, opts = {}) {
  const maxRows = Number(opts.maxRows) > 0 ? Number(opts.maxRows) : 120;
  const list = Array.isArray(trades) ? trades.slice(0, maxRows) : [];
  if (!list.length) return trades;

  /** @type {Map<string, { min: number, max: number, rows: Record<string, unknown>[] }>} */
  const bySym = new Map();

  for (const t of list) {
    const sym = String(t.symbol ?? "").trim();
    const openMs = tradeOpenMs(t);
    if (!sym || !Number.isFinite(openMs)) continue;
    const needOpen = needsEntryKline(t);
    const needClose = needsExitKline(t);
    if (!needOpen && !needClose) continue;
    let closeMs = tradeCloseMs(t, openMs);
    if (!Number.isFinite(closeMs)) closeMs = openMs;
    const bucket = bySym.get(sym) ?? { min: openMs, max: closeMs, rows: [] };
    bucket.min = Math.min(bucket.min, openMs - PAD_MS);
    bucket.max = Math.max(bucket.max, closeMs + PAD_MS);
    bucket.rows.push(t);
    bySym.set(sym, bucket);
  }

  if (!bySym.size) return trades;

  /** @type {Map<string, Array<{ ts?: number, open?: number, close?: number }>>} */
  const klinesBySym = new Map();
  for (const [sym, bucket] of bySym) {
    try {
      const klines = await fetchKlinesForCard(sym, "crypto", bucket.min, bucket.max, "1m");
      klinesBySym.set(sym, klines);
    } catch {
      klinesBySym.set(sym, []);
    }
  }

  for (const [sym, bucket] of bySym) {
    const klines = klinesBySym.get(sym) ?? [];
    if (!klines.length) continue;
    for (const t of bucket.rows) {
      const openMs = tradeOpenMs(t);
      if (!Number.isFinite(openMs)) continue;
      if (needsEntryKline(t)) {
        const px = klineOpenAtTime(klines, openMs);
        if (px != null && px > 0) {
          const s = formatDisplayPrice(px);
          if (s) {
            t.entryPrice = s;
            t.entryPriceKind = "kline_at_open";
            t.entryPriceDisplay = s;
          }
        }
      }
      if (needsExitKline(t)) {
        const closeMs = tradeCloseMs(t, openMs);
        if (Number.isFinite(closeMs)) {
          const px = klineCloseAtTime(klines, closeMs);
          if (px != null && px > 0) {
            const s = formatDisplayPrice(px);
            if (s) t.exitPriceDisplay = s;
          }
        }
      }
    }
  }

  return trades;
}