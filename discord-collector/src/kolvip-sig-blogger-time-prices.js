/**
 * 博主明细：按开单/结算时刻用 1m K 线开盘价/收盘价补全开平仓价并重算 price-move %。
 * 适用于 Telegram、币安带单、kolvip 同源行（有开单时间即可尝试补开仓价）。
 */
import { fetchKlinesForCard } from "./card-price-fetch.js";
import { parseKolvipSigTimeMs } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";
import {
  priceMovePnlPct,
  reconcileBloggerRowYield,
  rowSymbolKey,
} from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import { fetchKolvipRealtimePrices } from "./kolvip-sig-realtime-prices.js";
import {
  isPlausibleMarkPriceForEntry,
  levelNearAnchor,
} from "./today-autotrade-pnl-display.js";

const MS_MIN = 60_000;
const CONTRACT_SCALE_FACTORS = [1, 10, 100, 1000, 10000, 0.1, 0.01, 0.001];

/**
 * @param {unknown} symbolBare 如 CKB、BTC
 * @param {number} entry
 * @param {number} mark
 */
export function reconcileEntryWithMarkPrice(symbolBare, entry, mark, klineOpen = null) {
  const sym = String(symbolBare ?? "").trim() || "UNK";
  const ent = Number(entry);
  const mk = Number(mark);
  if (!Number.isFinite(ent) || ent <= 0 || !Number.isFinite(mk) || mk <= 0) {
    return ent > 0 ? ent : null;
  }
  if (isPlausibleMarkPriceForEntry(`${sym}USDT`, ent, mk)) return ent;
  const ko = Number(klineOpen);
  if (Number.isFinite(ko) && ko > 0 && isPlausibleMarkPriceForEntry(`${sym}USDT`, ko, mk)) {
    return ko;
  }
  let best = null;
  let bestErr = Infinity;
  for (const f of CONTRACT_SCALE_FACTORS) {
    if (f === 1) continue;
    const down = ent / f;
    if (
      isPlausibleMarkPriceForEntry(`${sym}USDT`, down, mk) &&
      levelNearAnchor(mk, down, 2.5)
    ) {
      const err = Math.abs(down - mk) / mk;
      if (err < bestErr) {
        bestErr = err;
        best = down;
      }
    }
    const up = ent * f;
    if (isPlausibleMarkPriceForEntry(`${sym}USDT`, up, mk) && levelNearAnchor(mk, up, 2.5)) {
      const err = Math.abs(up - mk) / mk;
      if (err < bestErr) {
        bestErr = err;
        best = up;
      }
    }
  }
  return best ?? ent;
}

const PAD_MS = 5 * MS_MIN;

/** @param {number} ms */
function floorMinute(ms) {
  return Math.floor(ms / MS_MIN) * MS_MIN;
}

/**
 * @param {Array<{ ts?: number, open?: number, close?: number }>} klines
 * @param {number} tsMs
 */
function klineCoveringMinute(klines, tsMs) {
  const target = floorMinute(tsMs);
  const sorted = [...klines].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
  let last = null;
  for (const k of sorted) {
    const kts = floorMinute(k.ts ?? 0);
    if (kts === target) return k;
    if (kts < target) last = k;
    if (kts > target) break;
  }
  return last;
}

/**
 * @param {Array<{ ts?: number, open?: number, close?: number }>} klines
 * @param {number} tsMs
 */
export function klineOpenAtTime(klines, tsMs) {
  const k = klineCoveringMinute(klines, tsMs);
  if (!k) return null;
  const o = Number(k.open);
  return Number.isFinite(o) && o > 0 ? o : null;
}

/**
 * @param {Array<{ ts?: number, open?: number, close?: number }>} klines
 * @param {number} tsMs
 */
export function klineCloseAtTime(klines, tsMs) {
  const k = klineCoveringMinute(klines, tsMs);
  if (!k) return null;
  const c = Number(k.close);
  return Number.isFinite(c) && c > 0 ? c : null;
}

/**
 * @param {Record<string, unknown>} row
 */
function rowOpenMs(row) {
  const fields = [row.open_time, row.entry_time, row.entryTime, row.at, row.call_time];
  for (const f of fields) {
    if (f == null || f === "" || f === 0 || String(f).trim() === "0") continue;
    const ms = parseKolvipSigTimeMs(f);
    if (Number.isFinite(ms)) return ms;
  }
  return NaN;
}

/**
 * @param {Record<string, unknown>} row
 * @param {number} openMs
 */
function rowCloseMs(row, openMs) {
  const raw = row.close_time;
  if (raw == null || String(raw).trim() === "") return NaN;
  let closeMs = parseKolvipSigTimeMs(raw, { refMs: openMs });
  const exit = positive(row.exit_px ?? row.exit_price);
  if (
    exit != null &&
    Number.isFinite(openMs) &&
    Number.isFinite(closeMs) &&
    closeMs < openMs - 60_000
  ) {
    closeMs += 8 * 3_600_000;
  }
  return closeMs;
}

/** @param {unknown} v */
function positive(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * @param {Record<string, unknown>} row
 * @param {{ openPx?: number|null, closePx?: number|null, closeMs?: number }} patch
 */
export function applyTimePricesToRow(row, patch) {
  /** @type {Record<string, unknown>} */
  const next = { ...row };
  let openPx = patch.openPx != null ? positive(patch.openPx) : null;
  const closePx = patch.closePx != null ? positive(patch.closePx) : null;
  const sym = rowSymbolKey(next);
  const hadFill = positive(next.entry_px ?? next.entry_price);

  if (closePx != null && hadFill != null && sym) {
    const aligned = reconcileEntryWithMarkPrice(sym, hadFill, closePx, openPx);
    if (
      aligned != null &&
      Number.isFinite(aligned) &&
      aligned > 0 &&
      Math.abs(aligned - hadFill) / hadFill > 0.0005
    ) {
      openPx = aligned;
    }
  }

  if (openPx != null) {
    if (hadFill == null) {
      next.entry_px = Math.round(openPx * 1e6) / 1e6;
      next.entry_px_kind = "mark_at_open";
      next.entry_from_kline = true;
    } else if (Math.abs(hadFill - openPx) / hadFill > 0.0005) {
      next.ref_entry_px = hadFill;
      next.entry_px = Math.round(openPx * 1e6) / 1e6;
      next.entry_px_kind = "fill";
      next.entry_from_kline = true;
    }
  }

  if (closePx != null) {
    next.exit_px = Math.round(closePx * 1e6) / 1e6;
    next.exit_from_kline = true;
    if (patch.closeMs != null && Number.isFinite(patch.closeMs) && !next.close_time) {
      next.close_time = new Date(patch.closeMs).toISOString();
    }
  }

  const fromPx = priceMovePnlPct(next);
  if (fromPx != null) {
    next.pnl_pct = fromPx;
    if (String(next.status ?? "") === "done" || next.settled === true) {
      next.r = fromPx;
      next.r_from_prices = true;
    }
  }
  return reconcileBloggerRowYield(next);
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {number} [maxRows]
 */
function capRows(rows, maxRows = 80) {
  const list = Array.isArray(rows) ? rows : [];
  return list.slice(0, maxRows).map((r) => ({ ...r }));
}

/**
 * @param {Record<string, unknown>} detail
 * @param {{ maxRows?: number, markOpenNow?: boolean }} [opts]
 */
export async function enrichBloggerDetailTimePrices(detail, opts = {}) {
  if (!detail || typeof detail !== "object") return detail;
  const maxRows = opts.maxRows ?? 80;
  const markOpenNow = opts.markOpenNow !== false;

  let history = capRows(detail.history, maxRows);
  let open = capRows(detail.open, maxRows);
  const all = [...history, ...open];
  if (!all.length) return detail;

  /** @type {Map<string, { min: number, max: number, rows: Record<string, unknown>[] }>} */
  const bySym = new Map();
  const now = Date.now();

  for (const row of all) {
    const sym = rowSymbolKey(row);
    const openMs = rowOpenMs(row);
    if (!sym || !Number.isFinite(openMs)) continue;
    let closeMs = rowCloseMs(row, openMs);
    const isOpen =
      String(row.status ?? "") === "open" ||
      row.settlement_state === "unsettled" ||
      row.pnl_kind === "snapshot";
    if (isOpen && markOpenNow && !Number.isFinite(closeMs)) {
      closeMs = now;
    }
    const bucket = bySym.get(sym) ?? { min: openMs, max: closeMs || openMs, rows: [] };
    bucket.min = Math.min(bucket.min, openMs - PAD_MS);
    bucket.max = Math.max(bucket.max, (Number.isFinite(closeMs) ? closeMs : openMs) + PAD_MS);
    bucket.rows.push(row);
    bySym.set(sym, bucket);
  }

  /** @type {Map<string, Array<{ ts?: number, open?: number, close?: number }>>} */
  const klinesBySym = new Map();
  for (const [sym, bucket] of bySym) {
    try {
      const klines = await fetchKlinesForCard(
        sym,
        "crypto",
        bucket.min,
        bucket.max,
        "1m",
      );
      klinesBySym.set(sym, klines);
    } catch {
      klinesBySym.set(sym, []);
    }
  }

  /** @type {Map<string, number>} */
  let livePrices = {};
  if (markOpenNow && open.length) {
    const syms = [...new Set(open.map((r) => rowSymbolKey(r)).filter(Boolean))];
    if (syms.length) {
      try {
        const { prices } = await fetchKolvipRealtimePrices(syms);
        livePrices = prices && typeof prices === "object" ? prices : {};
      } catch {
        livePrices = {};
      }
    }
  }

  const patchRow = (row) => {
    const sym = rowSymbolKey(row);
    const klines = sym ? klinesBySym.get(sym) ?? [] : [];
    const openMs = rowOpenMs(row);
    if (!sym || !Number.isFinite(openMs) || !klines.length) return row;

    const hadEntry = positive(row.entry_px ?? row.entry_price);
    const closeMs = rowCloseMs(row, openMs);
    const isOpen =
      String(row.status ?? "") === "open" ||
      row.settlement_state === "unsettled" ||
      row.pnl_kind === "snapshot";
    const needClose =
      !isOpen &&
      Number.isFinite(closeMs) &&
      positive(row.exit_px ?? row.exit_price) == null;

    const klineOpenPx = klineOpenAtTime(klines, openMs);
    let openPx = hadEntry == null ? klineOpenPx : klineOpenPx;
    let closePx = null;
    if (needClose && Number.isFinite(closeMs)) {
      closePx = klineCloseAtTime(klines, closeMs);
    } else if (isOpen && markOpenNow) {
      const live = positive(livePrices[sym]);
      if (live != null) closePx = live;
      else closePx = klineCloseAtTime(klines, now);
    }

    if (
      openPx != null &&
      hadEntry != null &&
      Math.abs(hadEntry - openPx) / hadEntry <= 0.0005 &&
      closePx == null
    ) {
      openPx = null;
    }
    if (openPx == null && closePx == null) return row;
    return applyTimePricesToRow(row, {
      openPx,
      closePx,
      closeMs: Number.isFinite(closeMs) ? closeMs : undefined,
    });
  };

  history = history.map(patchRow);
  open = open.map(patchRow);

  return {
    ...detail,
    history,
    open,
    time_prices_enriched: true,
  };
}