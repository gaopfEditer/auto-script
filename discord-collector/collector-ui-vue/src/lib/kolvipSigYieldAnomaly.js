import {
  isPlausibleMarkPriceForEntry,
  levelNearAnchor,
  priceSaneForSymbol,
} from "../../../src/today-pnl-price-sanity.js";

/**
 * @param {Record<string, unknown>|null|undefined} row
 */
function rowSymbolKey(row) {
  const raw = String(row?.symbol ?? row?.coin ?? row?.pair ?? row?.instId ?? "")
    .trim()
    .toUpperCase();
  if (!raw) return "";
  return raw
    .replace(/USDT.*$/i, "")
    .replace(/USD$/i, "")
    .replace(/永续.*$/u, "")
    .replace(/-SWAP$/i, "")
    .trim() || raw;
}

/** @param {unknown} side */
function rowSideKind(side) {
  const raw = String(side ?? "").toLowerCase();
  if (raw === "long" || raw === "1" || raw === "buy" || raw === "多") return "long";
  if (raw === "short" || raw === "-1" || raw === "sell" || raw === "空") return "short";
  const n = Number(side);
  if (Number.isFinite(n)) return n > 0 ? "long" : "short";
  return "unknown";
}

/**
 * @param {Record<string, unknown>} row
 */
function priceMovePnlPct(row) {
  const entry = Number(row.entry_px ?? row.entry_price);
  const exit = Number(row.exit_px ?? row.mark_price ?? row.exit_price);
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(exit) || exit <= 0) return null;
  const kind = rowSideKind(row.side);
  if (kind === "short") return Math.round(((entry - exit) / entry) * 10000) / 100;
  if (kind === "long") return Math.round(((exit - entry) / entry) * 10000) / 100;
  return null;
}

/** 单笔价幅 % 超过该阈值且价量不一致时标为异常 */
export const YIELD_ANOMALY_ABS_PCT = 2000;

const CONTRACT_SCALE_FACTORS = [
  1, 10, 100, 1000, 10000, 100000,
  0.1, 0.01, 0.001, 0.0001, 0.00001,
];

/**
 * @param {number} entry
 * @param {number} exit
 */
export function entryExitMagnitudes(entry, exit) {
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(exit) || exit <= 0) {
    return { ratio: null, saneEntry: false, saneExit: false };
  }
  const lo = Math.min(entry, exit);
  const hi = Math.max(entry, exit);
  const ratio = hi / lo;
  const symBare = "";
  return {
    ratio,
    saneEntry: priceSaneForSymbol(symBare, entry),
    saneExit: priceSaneForSymbol(symBare, exit),
  };
}

/**
 * @param {Record<string, unknown>} row
 * @returns {{ anomaly: boolean, reason?: string }}
 */
export function detectBloggerYieldAnomaly(row) {
  if (!row || typeof row !== "object") return { anomaly: false };
  const entry = Number(row.entry_px ?? row.entry_price);
  const exit = Number(row.exit_px ?? row.mark_price ?? row.exit_price);
  const sym = rowSymbolKey(row);
  const symbol = sym ? `${sym}USDT` : "";
  const pnl = Number(row.pnl_pct);
  const fromPx = priceMovePnlPct(row);
  const yieldAbs = Math.max(
    Number.isFinite(pnl) ? Math.abs(pnl) : 0,
    fromPx != null ? Math.abs(fromPx) : 0,
  );
  const status = String(row.status ?? "");
  const openLike =
    status === "open" ||
    row.pnl_kind === "snapshot" ||
    row.settlement_state === "unsettled" ||
    row.settlement_state === "realtime_locked";

  if (sym && Number.isFinite(entry) && entry > 0 && !priceSaneForSymbol(symbol, entry)) {
    return { anomaly: true, reason: "开仓价与币种不符" };
  }
  if (
    sym &&
    Number.isFinite(exit) &&
    exit > 0 &&
    !priceSaneForSymbol(symbol, exit) &&
    (!Number.isFinite(entry) || entry <= 0 || !priceSaneForSymbol(symbol, entry))
  ) {
    return { anomaly: true, reason: "平仓价与币种不符" };
  }

  if (openLike && Number.isFinite(pnl) && Math.abs(pnl) > 500) {
    return { anomaly: true, reason: "Operate ROE 超界" };
  }
  if (
    (openLike ||
      row.pnl_kind === "realtime_settle" ||
      String(row.sourceTag ?? "") === "实时带单" ||
      String(row.sourceTag ?? "") === "币安带单" ||
      String(row.lead_id ?? "").trim() !== "") &&
    Number.isFinite(pnl) &&
    Math.abs(pnl) > 100
  ) {
    const entryOk =
      sym &&
      Number.isFinite(entry) &&
      entry > 0 &&
      priceSaneForSymbol(symbol, entry);
    if (!entryOk || (fromPx != null && Math.abs(pnl - fromPx) > 40)) {
      return { anomaly: true, reason: "未平 ROE 不可信" };
    }
  }
  if (openLike && Number.isFinite(pnl) && Math.abs(pnl) > 180 && sym) {
    const entryOk = Number.isFinite(entry) && entry > 0 && priceSaneForSymbol(symbol, entry);
    if (!entryOk) {
      return { anomaly: true, reason: "Operate ROE 与开仓价不符" };
    }
  }
  if (
    openLike &&
    row.pnl_kind === "snapshot" &&
    Number.isFinite(pnl) &&
    fromPx != null &&
    Math.abs(pnl) > Math.max(80, Math.abs(fromPx) * 2 + 25)
  ) {
    return { anomaly: true, reason: "ROE 与价幅不一致" };
  }

  if (Number.isFinite(entry) && entry > 0 && Number.isFinite(exit) && exit > 0) {
    const lo = Math.min(entry, exit);
    const hi = Math.max(entry, exit);
    const ratio = hi / lo;
    const entryOk = priceSaneForSymbol(symbol, entry);
    const exitOk = priceSaneForSymbol(symbol, exit);
    if (sym && (!entryOk || !exitOk) && ratio > 8) {
      return { anomaly: true, reason: "开/平价与币种量级不符" };
    }
    if (ratio > 25 && yieldAbs > 150) {
      return { anomaly: true, reason: "开平价相差过大" };
    }
    if (ratio > 120 && yieldAbs > 80) {
      return { anomaly: true, reason: "开平价相差过大" };
    }
    if (
      sym &&
      !isPlausibleMarkPriceForEntry(symbol, entry, exit) &&
      !isPlausibleMarkPriceForEntry(symbol, exit, entry) &&
      yieldAbs > 50
    ) {
      return { anomaly: true, reason: "开平价不匹配" };
    }
  }

  if (yieldAbs >= YIELD_ANOMALY_ABS_PCT) {
    return { anomaly: true, reason: "收益%极端偏离" };
  }
  return { anomaly: false };
}

/**
 * 尝试用平仓价锚定纠正缩放入场价（与 time-prices 同思路）。
 * @param {Record<string, unknown>} row
 */
export function tryRepairMisscaledBloggerEntry(row) {
  if (!row || typeof row !== "object") return null;
  const sym = rowSymbolKey(row);
  if (!sym) return null;
  const entry = Number(row.entry_px ?? row.entry_price);
  const exit = Number(row.exit_px ?? row.exit_price);
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(exit) || exit <= 0) return null;
  const symbol = `${sym}USDT`;
  if (isPlausibleMarkPriceForEntry(symbol, entry, exit)) return null;

  let best = null;
  let bestErr = Infinity;
  for (const f of CONTRACT_SCALE_FACTORS) {
    if (f === 1) continue;
    for (const candidate of [entry / f, entry * f]) {
      if (
        !Number.isFinite(candidate) ||
        candidate <= 0 ||
        !isPlausibleMarkPriceForEntry(symbol, candidate, exit) ||
        !levelNearAnchor(exit, candidate, 2.5)
      ) {
        continue;
      }
      const err = Math.abs(candidate - exit) / exit;
      if (err < bestErr) {
        bestErr = err;
        best = candidate;
      }
    }
  }
  if (best == null) return null;
  /** @type {Record<string, unknown>} */
  const next = { ...row };
  next.ref_entry_px = entry;
  next.entry_px = Math.round(best * 1e6) / 1e6;
  next.entry_px_kind = "repaired_scale";
  next.entry_repaired = true;
  const fromPx = priceMovePnlPct(next);
  if (fromPx != null) {
    next.pnl_pct = fromPx;
    if (String(next.status ?? "") === "done" || next.settled === true) {
      next.r = fromPx;
      next.r_from_prices = true;
    }
  }
  return next;
}

/**
 * @param {Record<string, unknown>} row
 */
export function annotateBloggerRowYieldAnomaly(row) {
  if (!row || typeof row !== "object") return row;
  let next = { ...row };
  const repaired = tryRepairMisscaledBloggerEntry(next);
  if (repaired) next = repaired;
  const det = detectBloggerYieldAnomaly(next);
  if (det.anomaly) {
    next.yield_anomaly = true;
    next.yield_anomaly_reason = det.reason ?? "异常";
    next.yield_anomaly_excluded = true;
    next.pnl_pct = null;
    next.r = null;
  } else {
    delete next.yield_anomaly;
    delete next.yield_anomaly_reason;
    delete next.yield_anomaly_excluded;
  }
  return next;
}

/**
 * @param {Record<string, unknown>} row
 */
export function rowCountsForYieldStats(row) {
  if (row?.yield_anomaly_excluded) return false;
  return true;
}