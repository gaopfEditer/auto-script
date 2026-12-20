import { formatKolvipSigTimeMs } from "./kolvipSigTimeFmt.js";
import {
  copyLegYieldContributionPct,
  priceMovePnlPct,
  reconcileBloggerRowYield,
  rowDisplayYieldPct,
  rowSymbolKey,
} from "./kolvipSigBloggerRows.js";
import {
  annotateBloggerRowYieldAnomaly,
  detectBloggerYieldAnomaly,
  rowCountsForYieldStats,
  tryRepairMisscaledBloggerEntry,
} from "./kolvipSigYieldAnomaly.js";

export const LS_REALTIME_SETTLE_PREFIX = "kolvip.sig.realtime-settle.v1";

/**
 * @param {{ name?: string, sigSource?: string, range?: string }} ctx
 */
export function bloggerRealtimeSettleStorageKey(ctx) {
  const name = String(ctx?.name ?? "").trim();
  const src = String(ctx?.sigSource ?? "").trim() || "_";
  const range = String(ctx?.range ?? "30").trim() || "30";
  return `${LS_REALTIME_SETTLE_PREFIX}:${name}:${src}:${range}`;
}

/**
 * @param {Record<string, unknown>} row
 */
export function isOpenUnsettledRow(row) {
  const st = String(row?.status ?? "").trim();
  return (
    st === "open" ||
    row?.settlement_state === "unsettled" ||
    row?.pnl_kind === "snapshot" ||
    st === "进行中" ||
    st === "signal"
  );
}

/**
 * @param {Record<string, unknown>} row
 */
export function isRealtimeLockedRow(row) {
  return row?.settlement_state === "realtime_locked" || row?.pnl_kind === "realtime_settle";
}

/**
 * @param {Record<string, unknown>} row
 */
export function displayRowKey(row) {
  const id = String(row?.id ?? "").trim();
  if (id) return id;
  const mergeIds = row?.merge_ids;
  if (Array.isArray(mergeIds) && mergeIds.length) {
    return mergeIds.map((x) => String(x)).filter(Boolean).sort().join("+");
  }
  return `${row?.coin || row?.symbol || ""}-${row?.open_time || ""}-${row?.entry_px || ""}`;
}

/**
 * 未平仓表：有任一行已实时锁价时列头改为「结算价」。
 * @param {Array<Record<string, unknown>>} openRows
 */
export function openTableExitColumnLabel(openRows) {
  const rows = Array.isArray(openRows) ? openRows : [];
  return rows.some(isRealtimeLockedRow) ? "结算价" : "平仓价";
}

/**
 * @param {unknown} settledAt
 */
export function formatRealtimeSettledAtDisplay(settledAt) {
  if (settledAt == null || String(settledAt).trim() === "") {
    return "尚未结算";
  }
  const ms = Date.parse(String(settledAt));
  if (!Number.isFinite(ms)) return "–";
  return formatKolvipSigTimeMs(ms, { withSeconds: true });
}

/**
 * @param {Record<string, unknown>} row
 */
export function rowRealtimeSettlementPrice(row) {
  if (!isRealtimeLockedRow(row)) return null;
  const px = Number(row.realtime_settlement_px ?? row.mark_price);
  if (!Number.isFinite(px) || px <= 0) return null;
  return px;
}

/**
 * @param {Record<string, unknown>} row
 * @param {number} markPrice
 * @param {string} settledAtIso
 */
export function settleOpenRowAtMark(row, markPrice, settledAtIso) {
  const px = Number(markPrice);
  if (!Number.isFinite(px) || px <= 0) return null;
  /** @type {Record<string, unknown>} */
  let next = { ...row };
  const repaired = tryRepairMisscaledBloggerEntry({
    ...next,
    exit_px: px,
    mark_price: px,
  });
  if (repaired) next = repaired;
  const probe = { ...next, mark_price: px, exit_px: px };
  const det = detectBloggerYieldAnomaly(probe);
  if (det.anomaly) {
    return annotateBloggerRowYieldAnomaly(next);
  }
  const pnl = priceMovePnlPct(probe);
  next.realtime_settlement_px = Math.round(px * 1e6) / 1e6;
  next.mark_price = next.realtime_settlement_px;
  if (pnl != null) next.pnl_pct = pnl;
  next.r = null;
  next.settlement_state = "realtime_locked";
  next.pnl_kind = "realtime_settle";
  next.realtime_settled_at = settledAtIso;
  return annotateBloggerRowYieldAnomaly(reconcileBloggerRowYield(next));
}

/**
 * @param {Array<Record<string, unknown>>} openRows
 * @param {Record<string, number>} pricesBySymbol coin/symbol key → price
 * @param {string} settledAtIso
 */
export function buildRealtimeSettlementState(openRows, pricesBySymbol, settledAtIso) {
  const rows = Array.isArray(openRows) ? openRows : [];
  /** @type {Record<string, { settlement_px: number, pnl_pct: number|null, rowKey: string }>} */
  const locks = {};
  /** @type {Array<Record<string, unknown>>} */
  const applied = [];
  for (const row of rows) {
    const sym = rowSymbolKey(row);
    const mark = sym ? Number(pricesBySymbol[sym]) : NaN;
    const key = displayRowKey(row);
    if (!sym || !Number.isFinite(mark) || mark <= 0) {
      applied.push(row);
      continue;
    }
    const settled = settleOpenRowAtMark(row, mark, settledAtIso);
    if (!settled || settled.yield_anomaly) {
      applied.push(settled && settled.yield_anomaly ? settled : row);
      continue;
    }
    locks[key] = {
      rowKey: key,
      settlement_px: Number(settled.realtime_settlement_px),
      pnl_pct: settled.pnl_pct != null ? Number(settled.pnl_pct) : null,
    };
    applied.push(settled);
  }
  return {
    version: 1,
    settledAt: settledAtIso,
    rows: locks,
    open: applied,
  };
}

/**
 * @param {Array<Record<string, unknown>>} openRows
 * @param {{ settledAt?: string, rows?: Record<string, { settlement_px?: number, pnl_pct?: number|null }> }|null} state
 */
export function applyRealtimeSettlementToOpenRows(openRows, state) {
  const list = Array.isArray(openRows) ? openRows.map((r) => ({ ...r })) : [];
  if (!state?.rows || typeof state.rows !== "object") return list;
  const settledAt = typeof state.settledAt === "string" ? state.settledAt : new Date().toISOString();
  return list.map((row) => {
    const key = displayRowKey(row);
    const hit = state.rows[key];
    if (!hit) return row;
    const px = Number(hit.settlement_px);
    if (!Number.isFinite(px) || px <= 0) return row;
    /** @type {Record<string, unknown>} */
    const patched = { ...row };
    patched.realtime_settlement_px = px;
    patched.mark_price = px;
    if (hit.pnl_pct != null && Number.isFinite(Number(hit.pnl_pct))) {
      patched.pnl_pct = Number(hit.pnl_pct);
    } else {
      const pnl = priceMovePnlPct(patched);
      if (pnl != null) patched.pnl_pct = pnl;
    }
    patched.r = null;
    patched.settlement_state = "realtime_locked";
    patched.pnl_kind = "realtime_settle";
    patched.realtime_settled_at = settledAt;
    return annotateBloggerRowYieldAnomaly(reconcileBloggerRowYield(patched));
  });
}

/**
 * @param {{ settledAt?: string, rows?: Record<string, unknown> }} state
 * @param {Array<Record<string, unknown>>} openRows
 */
export function pruneRealtimeSettlementState(state, openRows) {
  if (!state?.rows || typeof state.rows !== "object") return state;
  const keys = new Set((Array.isArray(openRows) ? openRows : []).map(displayRowKey));
  /** @type {Record<string, unknown>} */
  const nextRows = {};
  for (const [k, v] of Object.entries(state.rows)) {
    if (!keys.has(k)) continue;
    const pnl = Number(/** @type {{ pnl_pct?: number }} */ (v)?.pnl_pct);
    if (Number.isFinite(pnl) && Math.abs(pnl) >= 500) continue;
    nextRows[k] = v;
  }
  const out = { ...state, rows: nextRows };
  if (!Object.keys(nextRows).length) {
    out.settledAt = null;
  }
  return out;
}

/**
 * @param {Array<Record<string, unknown>>} openRows
 * @param {{ snapshotTotal?: number|null, snapshotAt?: unknown, openCount?: number, copyWeighted?: boolean, defaultOpenNotionalU?: number|null }} [opts]
 */
export function computeOpenFloatingSummary(openRows, opts = {}) {
  const rows = Array.isArray(openRows) ? openRows : [];
  const copyWeighted = opts.copyWeighted === true;
  const meanU = Number(opts.defaultOpenNotionalU);
  let total = null;
  let sum = 0;
  let hasAny = false;
  for (const r of rows) {
    if (!rowCountsForYieldStats(r)) continue;
    const y = copyWeighted
      ? copyLegYieldContributionPct(r, Number.isFinite(meanU) && meanU > 0 ? meanU : null)
      : rowDisplayYieldPct(r);
    if (y != null && Number.isFinite(y)) {
      sum += y;
      hasAny = true;
    }
  }
  if (hasAny) total = Math.round(sum * 100) / 100;

  const useLocked = rows.some(isRealtimeLockedRow);
  if (!useLocked && !hasAny) {
    const snap = opts.snapshotTotal;
    if (snap != null && Number.isFinite(Number(snap))) {
      total = Number(snap);
    }
  }

  const snapAt = opts.snapshotAt ?? null;
  return {
    total,
    snapshotAt: useLocked ? null : snapAt,
    count: rows.length || Number(opts.openCount) || 0,
    useRealtimeLock: useLocked,
  };
}

/**
 * @param {string} storageKey
 * @param {{ getItem?: (k: string) => string|null, setItem?: (k: string, v: string) => void }} [storage]
 */
export function loadRealtimeSettlementState(storageKey, storage = localStorage) {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (!j || typeof j !== "object") return null;
    return j;
  } catch {
    return null;
  }
}

/**
 * @param {string} storageKey
 * @param {Record<string, unknown>|null} state
 * @param {{ getItem?: (k: string) => string|null, setItem?: (k: string, v: string) => void, removeItem?: (k: string) => void }} [storage]
 */
export function saveRealtimeSettlementState(storageKey, state, storage = localStorage) {
  try {
    if (!state || !state.rows || !Object.keys(state.rows).length) {
      storage.removeItem(storageKey);
      return;
    }
    storage.setItem(storageKey, JSON.stringify(state));
  } catch {
    /* ignore quota */
  }
}

/**
 * @param {Array<Record<string, unknown>>} openRows
 */
export function collectOpenRowSymbols(openRows) {
  const rows = Array.isArray(openRows) ? openRows : [];
  const out = new Set();
  for (const r of rows) {
    const sym = rowSymbolKey(r);
    if (sym) out.add(sym);
  }
  return [...out];
}