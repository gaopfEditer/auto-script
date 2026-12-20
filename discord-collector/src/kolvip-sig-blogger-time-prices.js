/**
 * 博主明细：按开单/结算时刻用 1m K 线开盘价/收盘价补全开平仓价并重算 price-move %。
 * 适用于 Telegram、币安带单、kolvip 同源行（有开单时间即可尝试补开仓价）。
 */
import { fetchFuturesKlines, fetchKlinesForCard } from "./card-price-fetch.js";
import { parseKolvipSigTimeMs } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";
import {
  isBloggerSideLong,
  priceMovePnlPct,
  reconcileBloggerRowYield,
  rowDisplayYieldPct,
  rowOpenTimeMs,
  rowSymbolKey,
} from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import { fetchKolvipRealtimePrices } from "./kolvip-sig-realtime-prices.js";
import {
  isPlausibleMarkPriceForEntry,
  levelNearAnchor,
} from "./today-pnl-price-sanity.js";
import {
  adjustHistoricalStockPrice,
  entryNeedsSplitAdjust,
} from "./stock-split-adjust.js";
import {
  PATH_MFE_MAE_BASIS,
  PATH_MFE_MAE_KLINE_INTERVAL,
  pathFirstTouchFromKlines,
} from "./path-mfe-mae-first.js";

const MS_MIN = 60_000;
const CONTRACT_SCALE_FACTORS = [1, 8, 10, 100, 1000, 10000, 0.1, 0.01, 0.001];
const LITE_KLINE_TIMEOUT_MS = 6_000;
const LITE_KLINE_MAX_SYMBOLS = 10;

/**
 * MFE/MAE 专用：合约 5m，限时，避免 Alpha/多后缀兜底把请求拖到几分钟。
 * @param {string} symbol
 * @param {number} startMs
 * @param {number} endMs
 */
async function fetchLiteHoldKlines(symbol, startMs, endMs) {
  const sym = String(symbol ?? "").trim().toUpperCase();
  if (!sym) return [];
  try {
    const rows = await Promise.race([
      fetchFuturesKlines(sym, startMs, endMs, PATH_MFE_MAE_KLINE_INTERVAL),
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error("kline_lite_timeout")), LITE_KLINE_TIMEOUT_MS),
      ),
    ]);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/**
 * @param {unknown} symbolBare 如 CKB、BTC
 * @param {number} entry
 * @param {number} mark
 */
export function reconcileEntryWithMarkPrice(
  symbolBare,
  entry,
  mark,
  klineOpen = null,
  entryMs = null,
) {
  const sym = String(symbolBare ?? "").trim() || "UNK";
  let ent = Number(entry);
  const mk = Number(mark);
  if (!Number.isFinite(ent) || ent <= 0 || !Number.isFinite(mk) || mk <= 0) {
    return ent > 0 ? ent : null;
  }
  const splitPx = adjustHistoricalStockPrice(sym, ent, entryMs);
  if (
    splitPx != null &&
    Number.isFinite(splitPx) &&
    splitPx > 0 &&
    entryNeedsSplitAdjust(sym, ent, mk, entryMs)
  ) {
    ent = splitPx;
    if (isPlausibleMarkPriceForEntry(`${sym}USDT`, ent, mk)) return ent;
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
  return parseKolvipSigTimeMs(raw, { refMs: openMs });
}

/** @param {unknown} v */
function positive(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * 持仓区间（开→平）内价幅 MFE/MAE（%），供 Telegram 等与带单同列展示。
 * @param {Record<string, unknown>} row
 * @param {Array<{ ts?: number, high?: number, low?: number }>} klines
 * @param {number} openMs
 * @param {number} closeMs
 */
export function computeHoldPathExcursionPct(row, klines, openMs, closeMs) {
  const entry = positive(row.entry_px ?? row.entry_price);
  if (
    entry == null ||
    !Number.isFinite(openMs) ||
    !Number.isFinite(closeMs) ||
    closeMs < openMs ||
    !Array.isArray(klines) ||
    !klines.length
  ) {
    return null;
  }
  const lo = floorMinute(openMs);
  const hi = floorMinute(closeMs);
  let highMax = -Infinity;
  let lowMin = Infinity;
  let n = 0;
  for (const k of klines) {
    const t = floorMinute(k.ts ?? 0);
    if (t < lo || t > hi) continue;
    const h = Number(k.high);
    const l = Number(k.low);
    if (Number.isFinite(h) && h > highMax) highMax = h;
    if (Number.isFinite(l) && l < lowMin) lowMin = l;
    n += 1;
  }
  if (!n || !Number.isFinite(highMax) || !Number.isFinite(lowMin)) return null;
  const isLong = isBloggerSideLong(row.side);
  const mfe = isLong
    ? ((highMax - entry) / entry) * 100
    : ((entry - lowMin) / entry) * 100;
  const mae = isLong
    ? ((lowMin - entry) / entry) * 100
    : ((entry - highMax) / entry) * 100;
  const finalPnl = rowDisplayYieldPct(row) ?? priceMovePnlPct(row);
  const capture =
    Number.isFinite(mfe) && mfe > 0.05 && finalPnl != null && Number.isFinite(finalPnl)
      ? Math.round((finalPnl / mfe) * 1000) / 1000
      : null;
  const first = pathFirstTouchFromKlines(entry, isLong, klines, lo, hi);
  return {
    ok: true,
    mfe_pct: Math.round(mfe * 100) / 100,
    mae_pct: Math.round(mae * 100) / 100,
    capture_ratio: capture,
    path_accurate: first.mfe_before_mae === true,
    mfe_before_mae: first.mfe_before_mae,
    path_mfe_mae_basis: PATH_MFE_MAE_BASIS,
  };
}

/** @param {Record<string, unknown>} row */
export function rowNeedsPathExcursion(row) {
  if (!row || typeof row !== "object") return false;
  if (row.mfe_pct != null && Number.isFinite(Number(row.mfe_pct))) {
    const basisOk = row.path_mfe_mae_basis === PATH_MFE_MAE_BASIS;
    if (
      basisOk &&
      (row.mfe_before_mae === true || row.mfe_before_mae === false)
    ) {
      return false;
    }
    if (basisOk && row.mfe_before_mae == null) {
      // 5m 路径下仍未形成先后 — 不再重拉
      return false;
    }
    // 旧口径（1m 或无 basis）— 按 5m 重算
  }
  const st = String(row.status ?? "");
  if (st !== "done" && row.settled !== true) return false;
  const openMs = rowOpenMs(row);
  const closeMs = rowCloseMs(row, openMs);
  return (
    positive(row.entry_px ?? row.entry_price) != null &&
    Number.isFinite(openMs) &&
    Number.isFinite(closeMs)
  );
}

/** 仅需补 K 线价时才拉行情（带单 stale 平仓等）。 */
export function rowNeedsTimePricePatch(row, opts = {}) {
  if (!row || typeof row !== "object") return false;
  const markOpenNow = opts.markOpenNow !== false;
  const openMs = rowOpenMs(row);
  if (!Number.isFinite(openMs)) return false;

  const isOpen =
    String(row.status ?? "") === "open" ||
    row.settlement_state === "unsettled" ||
    row.pnl_kind === "snapshot";
  const hadEntry = positive(row.entry_px ?? row.entry_price);
  const storedExit = positive(row.exit_px ?? row.exit_price);
  const closeMs = rowCloseMs(row, openMs);

  if (isOpen && markOpenNow) return hadEntry == null || storedExit == null;

  const copyRow = String(row.lead_id ?? "").trim() !== "";
  const pnlRoe = Number(row.pnl_pct);
  const staleFlatExit =
    copyRow &&
    hadEntry != null &&
    storedExit != null &&
    Math.abs(storedExit - hadEntry) / hadEntry < 1e-6 &&
    Number.isFinite(pnlRoe) &&
    Math.abs(pnlRoe) > 0.02;

  if (
    !isOpen &&
    Number.isFinite(closeMs) &&
    (storedExit == null || staleFlatExit)
  ) {
    return true;
  }
  return hadEntry == null && Number.isFinite(closeMs);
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

  const openMs = rowOpenTimeMs(next);
  if (closePx != null && hadFill != null && sym) {
    const aligned = reconcileEntryWithMarkPrice(sym, hadFill, closePx, openPx, openMs);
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

  const copyTradeRow = String(next.lead_id ?? "").trim() !== "";
  if (!copyTradeRow) {
    const fromPx = priceMovePnlPct(next);
    if (fromPx != null) {
      next.pnl_pct = fromPx;
      if (String(next.status ?? "") === "done" || next.settled === true) {
        next.r = fromPx;
        next.r_from_prices = true;
      }
    }
  }
  return reconcileBloggerRowYield(next);
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {number} [maxRows]
 */
function capRows(rows, maxRows = 80, mode = "open") {
  const list = Array.isArray(rows) ? rows : [];
  if (list.length <= maxRows) return list.map((r) => ({ ...r }));
  if (mode === "history") {
    const sorted = [...list].sort(
      (a, b) => (rowOpenTimeMs(b) || 0) - (rowOpenTimeMs(a) || 0),
    );
    return sorted.slice(0, maxRows).map((r) => ({ ...r }));
  }
  return list.slice(0, maxRows).map((r) => ({ ...r }));
}

/**
 * @param {Record<string, unknown>} detail
 * @param {{ maxRows?: number, markOpenNow?: boolean }} [opts]
 */
export async function enrichBloggerDetailTimePrices(detail, opts = {}) {
  if (!detail || typeof detail !== "object") return detail;
  const maxRows = opts.maxRows ?? 80;
  const pathExcursionMaxRows = opts.pathExcursionMaxRows ?? maxRows;
  const markOpenNow = opts.markOpenNow !== false;
  const staleOnly = Boolean(opts.staleOnly);
  const pathExcursion = opts.pathExcursion !== false;
  const liteKlines = Boolean(opts.liteKlines);

  const fullHistory = Array.isArray(detail.history) ? detail.history : [];
  const fullOpen = Array.isArray(detail.open) ? detail.open : [];
  const history = capRows(fullHistory, maxRows, "history");
  const open = capRows(fullOpen, maxRows, "open");
  const all = [...history, ...open];
  const excursionScan = pathExcursion
    ? capRows(
        fullHistory.filter((r) => rowNeedsPathExcursion(r)),
        pathExcursionMaxRows,
        "history",
      )
    : [];
  if (!all.length && !excursionScan.length) return detail;

  const patchTargets = staleOnly
    ? all.filter((r) => rowNeedsTimePricePatch(r, { markOpenNow }))
    : all;
  const klineRowSet = new Set();
  for (const row of patchTargets) klineRowSet.add(row);
  for (const row of excursionScan) klineRowSet.add(row);
  if (!klineRowSet.size) return detail;

  /** @type {Map<string, { min: number, max: number, rows: Record<string, unknown>[] }>} */
  const bySym = new Map();
  const now = Date.now();

  for (const row of klineRowSet) {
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
  /** @type {Map<string, Array<{ ts?: number, open?: number, close?: number }>>} */
  const klinesPathBySym = new Map();
  let symEntries = [...bySym.entries()];
  if (liteKlines && symEntries.length > LITE_KLINE_MAX_SYMBOLS) {
    symEntries = symEntries
      .slice()
      .sort((a, b) => b[1].max - a[1].max)
      .slice(0, LITE_KLINE_MAX_SYMBOLS);
  }
  const KL_FETCH_CONCURRENCY = liteKlines ? 4 : 8;
  for (let i = 0; i < symEntries.length; i += KL_FETCH_CONCURRENCY) {
    const chunk = symEntries.slice(i, i + KL_FETCH_CONCURRENCY);
    await Promise.all(
      chunk.map(async ([sym, bucket]) => {
        try {
          if (liteKlines) {
            const k5 = await fetchLiteHoldKlines(sym, bucket.min, bucket.max);
            klinesBySym.set(sym, k5);
            klinesPathBySym.set(sym, k5);
          } else {
            const [k1, k5] = await Promise.all([
              fetchKlinesForCard(sym, "crypto", bucket.min, bucket.max, "1m"),
              pathExcursion
                ? fetchKlinesForCard(
                    sym,
                    "crypto",
                    bucket.min,
                    bucket.max,
                    PATH_MFE_MAE_KLINE_INTERVAL,
                  )
                : Promise.resolve([]),
            ]);
            klinesBySym.set(sym, k1);
            klinesPathBySym.set(sym, Array.isArray(k5) && k5.length ? k5 : k1);
          }
        } catch {
          klinesBySym.set(sym, []);
          klinesPathBySym.set(sym, []);
        }
      }),
    );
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
    const pathKlines =
      sym && (klinesPathBySym.get(sym)?.length ?? 0) > 0
        ? klinesPathBySym.get(sym) ?? []
        : klines;
    const openMs = rowOpenMs(row);
    if (!sym || !Number.isFinite(openMs) || !klines.length) return row;

    const hadEntry = positive(row.entry_px ?? row.entry_price);
    const storedExit = positive(row.exit_px ?? row.exit_price);
    const closeMs = rowCloseMs(row, openMs);
    const isOpen =
      String(row.status ?? "") === "open" ||
      row.settlement_state === "unsettled" ||
      row.pnl_kind === "snapshot";
    const copyRow = String(row.lead_id ?? "").trim() !== "";
    const pnlRoe = Number(row.pnl_pct);
    const staleFlatExit =
      copyRow &&
      hadEntry != null &&
      storedExit != null &&
      Math.abs(storedExit - hadEntry) / hadEntry < 1e-6 &&
      Number.isFinite(pnlRoe) &&
      Math.abs(pnlRoe) > 0.02;
    const needClose =
      !isOpen &&
      Number.isFinite(closeMs) &&
      (storedExit == null || staleFlatExit);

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
    if (openPx == null && closePx == null) {
      if (pathExcursion && rowNeedsPathExcursion(row) && pathKlines.length) {
        const oMs = rowOpenMs(row);
        const cMs = rowCloseMs(row, oMs);
        const ex =
          Number.isFinite(oMs) && Number.isFinite(cMs)
            ? computeHoldPathExcursionPct(row, pathKlines, oMs, cMs)
            : null;
        if (ex) {
          return {
            ...row,
            mfe_pct: ex.mfe_pct,
            mae_pct: ex.mae_pct,
            capture_ratio: ex.capture_ratio,
            path_accurate: ex.path_accurate,
            mfe_before_mae: ex.mfe_before_mae,
            path_mfe_mae_basis: ex.path_mfe_mae_basis,
          };
        }
      }
      return row;
    }
    let next = applyTimePricesToRow(row, {
      openPx,
      closePx,
      closeMs: Number.isFinite(closeMs) ? closeMs : undefined,
    });
    if (pathExcursion && rowNeedsPathExcursion(next)) {
      const oMs = rowOpenMs(next);
      const cMs = rowCloseMs(next, oMs);
      const ex =
        Number.isFinite(oMs) && Number.isFinite(cMs)
          ? computeHoldPathExcursionPct(next, pathKlines, oMs, cMs)
          : null;
      if (ex) {
        next = {
          ...next,
          mfe_pct: ex.mfe_pct,
          mae_pct: ex.mae_pct,
          capture_ratio: ex.capture_ratio,
          path_accurate: ex.path_accurate,
          mfe_before_mae: ex.mfe_before_mae,
          path_mfe_mae_basis: ex.path_mfe_mae_basis,
        };
      }
    }
    return next;
  };

  const applyPathOnly = (row) => {
    if (!pathExcursion || !rowNeedsPathExcursion(row)) return row;
    const sym = rowSymbolKey(row);
    const pathKlines =
      sym && (klinesPathBySym.get(sym)?.length ?? 0) > 0
        ? klinesPathBySym.get(sym) ?? []
        : sym
          ? klinesBySym.get(sym) ?? []
          : [];
    const openMs = rowOpenMs(row);
    const closeMs = rowCloseMs(row, openMs);
    if (!sym || !pathKlines.length || !Number.isFinite(openMs) || !Number.isFinite(closeMs)) {
      return row;
    }
    const ex = computeHoldPathExcursionPct(row, pathKlines, openMs, closeMs);
    if (!ex) return row;
    return {
      ...row,
      mfe_pct: ex.mfe_pct,
      mae_pct: ex.mae_pct,
      capture_ratio: ex.capture_ratio,
      path_accurate: ex.path_accurate,
      mfe_before_mae: ex.mfe_before_mae,
      path_mfe_mae_basis: ex.path_mfe_mae_basis,
    };
  };

  /** @type {Map<string, Record<string, unknown>>} */
  const patchedById = new Map();
  for (const row of patchTargets) {
    const next = patchRow(row);
    if (row.id) patchedById.set(String(row.id), next);
  }
  for (const row of excursionScan) {
    const id = row?.id ? String(row.id) : "";
    if (id && patchedById.has(id)) continue;
    const next = applyPathOnly(row);
    if (id) patchedById.set(id, next);
  }
  const mergePatched = (list) =>
    list.map((r) =>
      r?.id && patchedById.has(String(r.id)) ? patchedById.get(String(r.id)) : r,
    );

  return {
    ...detail,
    history: mergePatched(fullHistory),
    open: mergePatched(fullOpen),
    time_prices_enriched: true,
  };
}