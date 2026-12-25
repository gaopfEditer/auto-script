import { parseKolvipSigTimeMs } from "./kolvipSigTimeFmt.js";
import {
  adjustHistoricalStockPrice,
  bareEquitySymbol,
  entryNeedsSplitAdjust,
} from "../../../src/stock-split-adjust.js";
import {
  buildOpenNotionalMeta,
  computeDefaultOpenNotionalMean,
  rowOpenNotionalU,
} from "./kolvipSigOpenNotional.js";
import {
  annotateBloggerRowYieldAnomaly,
  rowCountsForYieldStats,
} from "./kolvipSigYieldAnomaly.js";
import { sanitizeCopyDisplayRow } from "../../../src/binance-copy-row-sanitize.js";

/** 带单镜像行：打上 sourceTag 并剔除超界 ROE。 */
export function sanitizeCopyLeadRowForDisplay(row) {
  if (!row || typeof row !== "object") return row;
  return sanitizeCopyDisplayRow({
    ...row,
    sourceTag: row.sourceTag || "实时带单",
    copy_lead_mirror: true,
  });
}

/** @param {unknown} raw */
function blankTime(raw) {
  return raw == null || String(raw).trim() === "";
}

/**
 * 展示前去掉误写入的开仓副本（未平仓 signal、缺 close、开平价相同等），不写库。
 * @param {Record<string, unknown>} row
 */
export function sanitizeHistoryRowCloseFields(row) {
  if (!row || typeof row !== "object") return row;
  const next = { ...row };
  const status = String(next.status ?? "").trim();
  const isOpen =
    status === "open" ||
    next.settlement_state === "unsettled" ||
    next.pnl_kind === "snapshot";
  const isSignal = status === "signal";
  const isSettled =
    status === "done" || next.settled === true || next.settlement_state === "settled";

  const openMs = rowOpenTimeMs(next);
  const closeRaw = next.close_time;
  let closeMs = NaN;
  if (!blankTime(closeRaw)) {
    closeMs = parseKolvipSigTimeMs(closeRaw, { refMs: openMs });
  }

  const entry = Number(next.entry_px ?? next.entry_price);
  const exit = Number(next.exit_px ?? next.exit_price);
  const hasEntry = Number.isFinite(entry) && entry > 0;
  const hasExit = Number.isFinite(exit) && exit > 0;
  const exitLooksCopied = hasEntry && hasExit && entry === exit;
  const closeLooksCopied =
    Number.isFinite(openMs) && Number.isFinite(closeMs) && openMs === closeMs;
  const closeMissing = blankTime(closeRaw) || !Number.isFinite(closeMs);
  const closeEqualsOpenString =
    !blankTime(closeRaw) &&
    !blankTime(next.open_time) &&
    String(closeRaw).trim() === String(next.open_time).trim();

  if (isSignal || isOpen) {
    if (closeMissing || closeLooksCopied || closeEqualsOpenString) {
      next.close_time = null;
    }
    if (!hasExit || exitLooksCopied) {
      next.exit_px = null;
    }
    return next;
  }

  if (isSettled) {
    if (
      hasExit &&
      Number.isFinite(openMs) &&
      Number.isFinite(closeMs) &&
      closeMs < openMs - 60_000
    ) {
      const aligned = tryAlignCloseMsToOpenTimeline(openMs, closeMs);
      if (aligned >= openMs - 60_000) {
        next.close_time = new Date(aligned).toISOString();
      }
      return next;
    }
    if (closeMissing) {
      if (hasExit) {
        return next;
      }
      next.close_time = null;
    } else if (
      Number.isFinite(openMs) &&
      Number.isFinite(closeMs) &&
      closeMs < openMs - 60_000
    ) {
      next.close_time = null;
      next.exit_px = null;
    } else if (closeLooksCopied && exitLooksCopied) {
      next.close_time = null;
      next.exit_px = null;
    }
    if (!hasExit) {
      next.exit_px = null;
    } else if (exitLooksCopied && (closeMissing || closeLooksCopied)) {
      next.exit_px = null;
    }
  }

  return next;
}

const MS_HOUR = 3_600_000;
const MS_8H = 8 * MS_HOUR;

/** @param {number} openMs @param {number} closeMs */
function tryAlignCloseMsToOpenTimeline(openMs, closeMs) {
  if (!Number.isFinite(openMs) || !Number.isFinite(closeMs) || closeMs >= openMs - 60_000) {
    return closeMs;
  }
  const shifted = closeMs + MS_8H;
  return shifted >= openMs - 60_000 ? shifted : closeMs;
}

export const MERGE_OPEN_WINDOW_MS = MS_HOUR;
/** 币安带单：同 symbol 分批加仓窗口（展示合并） */
export const COPY_MERGE_OPEN_WINDOW_MS = 24 * MS_HOUR;
/** 币安带单：同批平仓时间允差 */
export const COPY_CLOSE_MERGE_MS = 8 * MS_HOUR;
/** 带单「刷百分比」：单笔 |ROE| 不超过该阈值视为微笔 */
export const COPY_MICRO_SCALP_ABS_PCT = 5;
/** 倍数（开仓价值÷均值）低于该值的腿，可与 2h 内同窗同向腿合并 */
export const COPY_SMALL_NOTIONAL_MULT_MAX = 0.2;
/**
 * 实时带单「短期加仓」：只有本腿倍数 < 该值、且与相邻腿开仓间隔 < 2h，才并入短期加仓。
 * 0.3～0.6（含边界）不合并；倍数 > 0.6 的腿单独成行。
 */
export const COPY_SHORT_ADD_MULT_MAX = 0.3;
export const COPY_SMALL_LEG_MERGE_WINDOW_MS = 2 * MS_HOUR;
export const MERGE_TAG_ADD = "短期加仓";
export const MERGE_TAG_MIXED = "混合多空";

/**
 * @param {Record<string, unknown>|null|undefined} row
 */
export function rowSymbolKey(row) {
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

/**
 * @param {unknown} side
 * @returns {"long"|"short"|"unknown"}
 */
export function rowSideKind(side) {
  const plain = String(side ?? "").trim();
  if (plain === "多" || plain === "做多" || plain === "开多") return "long";
  if (plain === "空" || plain === "做空" || plain === "开空") return "short";
  const raw = plain.toLowerCase();
  if (raw === "long" || raw === "1" || raw === "buy") {
    return "long";
  }
  if (raw === "short" || raw === "-1" || raw === "sell") {
    return "short";
  }
  if (/做多|开多|偏多|多单/.test(plain)) return "long";
  if (/做空|开空|偏空|空单/.test(plain)) return "short";
  const n = Number(side);
  if (Number.isFinite(n)) return n > 0 ? "long" : "short";
  return "unknown";
}

/** @param {unknown} side */
export function formatBloggerSideLabel(side) {
  const plain = String(side ?? "").trim();
  if (plain === "多" || plain === "做多" || plain === "开多") return "多";
  if (plain === "空" || plain === "做空" || plain === "开空") return "空";
  const raw = plain.toLowerCase();
  if (raw === "mixed") return "多/空";
  const kind = rowSideKind(side);
  if (kind === "long") return "多";
  if (kind === "short") return "空";
  return "–";
}

/** @param {unknown} side */
export function isBloggerSideLong(side) {
  const raw = String(side ?? "").trim().toLowerCase();
  if (raw === "mixed") return true;
  const kind = rowSideKind(side);
  if (kind === "long") return true;
  if (kind === "short") return false;
  return Number(side) > 0;
}

/**
 * 结算价相对入场与 outcome 推断方向（修正库里 direction 与价路径不一致）。
 * @param {unknown} outcome
 * @param {number} entry
 * @param {number} exit
 */
export function inferSideFromOutcomeAndPrices(outcome, entry, exit) {
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(exit) || exit <= 0) {
    return null;
  }
  const up = exit > entry * 1.000_001;
  const down = exit < entry * 0.999_999;
  if (!up && !down) return null;
  const oc = String(outcome ?? "").toLowerCase();
  const win = oc === "take_profit";
  const loss = oc === "stop_loss";
  if (win && down) return "short";
  if (win && up) return "long";
  if (loss && up) return "short";
  if (loss && down) return "long";
  return null;
}

/**
 * @param {Record<string, unknown>} row
 */
export function rowOpenTimeMs(row, refMs = NaN) {
  return parseKolvipSigTimeMs(row.open_time ?? row.entry_time ?? row.at, {
    refMs,
  });
}

/**
 * @param {Record<string, unknown>} row
 */
export function priceMovePnlPct(row) {
  let entry = Number(row.entry_px ?? row.entry_price);
  const exit = Number(row.exit_px ?? row.mark_price ?? row.exit_price);
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(exit) || exit <= 0) return null;
  const sym = bareEquitySymbol(rowSymbolKey(row));
  const entryMs = rowOpenTimeMs(row);
  const splitEntry = adjustHistoricalStockPrice(sym, entry, entryMs);
  if (
    splitEntry != null &&
    Number.isFinite(splitEntry) &&
    splitEntry > 0 &&
    entryNeedsSplitAdjust(sym, entry, exit, entryMs)
  ) {
    entry = splitEntry;
  }
  const kind = rowSideKind(row.side);
  if (kind === "short") return Math.round(((entry - exit) / entry) * 10000) / 100;
  if (kind === "long") return Math.round(((exit - entry) / entry) * 10000) / 100;
  return null;
}

/**
 * @param {Record<string, unknown>} row
 * @returns {Record<string, unknown>}
 */
export function reconcileBloggerRowYield(row) {
  if (!row || typeof row !== "object") return row;
  const next = { ...row };
  const r = Number(next.r);
  const pnl = Number(next.pnl_pct);
  const status = String(next.status ?? "");
  const isOpen = status === "open" || next.settlement_state === "unsettled" || next.pnl_kind === "snapshot";
  const entryN = Number(next.entry_px ?? next.entry_price);
  const exitN = Number(next.exit_px ?? next.exit_price);
  if (
    !isOpen &&
    next.side_locked !== true &&
    Number.isFinite(entryN) &&
      entryN > 0 &&
      Number.isFinite(exitN) &&
      exitN > 0
  ) {
    const inferred = inferSideFromOutcomeAndPrices(
      next.outcome ?? (status === "done" ? "take_profit" : ""),
      entryN,
      exitN,
    );
    if (inferred) {
      const label = inferred === "short" ? "空" : "多";
      if (rowSideKind(next.side) !== inferred) {
        next.side = label;
        next.side_inferred_from_prices = true;
      }
    }
  }

  const fromPx = priceMovePnlPct(next);

  /** 币安带单镜像行：盈亏以 Operate copy_settlement 的 ROE 为准，不用价幅覆盖。 */
  const copyTradeRow =
    next.copy_lead_mirror === true ||
    String(next.lead_id ?? "").trim() !== "" ||
    String(next.sourceTag ?? "") === "实时带单" ||
    String(next.sourceTag ?? "") === "币安带单" ||
    next.pnl_kind === "snapshot" ||
    String(next.yield_basis ?? "").startsWith("copy_");

  if (isOpen && Number.isFinite(pnl) && Math.abs(pnl) > 500) {
    next.pnl_pct = null;
    next.r = null;
    next.yield_anomaly = true;
    next.yield_anomaly_excluded = true;
    next.yield_anomaly_reason = next.yield_anomaly_reason || "Operate ROE 超界";
  }

  if (
    !isOpen &&
    (!Number.isFinite(exitN) || exitN <= 0) &&
    Number.isFinite(pnl) &&
    Math.abs(pnl) > 20
  ) {
    if (next.pnl_pct_leveraged == null) next.pnl_pct_leveraged = pnl;
    next.pnl_pct = null;
    next.r = null;
    next.yield_missing_exit = true;
  }

  if (fromPx != null) {
    const pnlMissing = !Number.isFinite(pnl);
    if (copyTradeRow && !pnlMissing && !isOpen) {
      if (next.yield_basis == null) next.yield_basis = "copy_settlement_roe";
    } else if (
      copyTradeRow &&
      isOpen &&
      next.pnl_kind === "snapshot" &&
      Number.isFinite(pnl)
    ) {
      if (next.yield_basis == null) next.yield_basis = "copy_snapshot_roe";
    } else {
    const rMissing = !Number.isFinite(r);
    const rZeroed = Number.isFinite(r) && Math.abs(r) < 0.0001 && Math.abs(fromPx) > 0.02;
    const pnlZeroed = Number.isFinite(pnl) && Math.abs(pnl) < 0.0001 && Math.abs(fromPx) > 0.02;
    const signMismatch =
      !pnlMissing &&
      Math.sign(pnl) !== 0 &&
      Math.sign(fromPx) !== 0 &&
      Math.sign(pnl) !== Math.sign(fromPx);
    const leverageSkew =
      !pnlMissing &&
      (Math.abs(pnl) > Math.max(25, Math.abs(fromPx) * 1.8 + 0.5) ||
        (Math.abs(pnl) > 15 && Math.abs(fromPx) < 8 && Math.abs(pnl) > Math.abs(fromPx) * 2.5));
    const preferPx =
      pnlMissing ||
      pnlZeroed ||
      (!isOpen && (signMismatch || leverageSkew || Number.isFinite(exitN)));
    if (preferPx) {
      if (leverageSkew || signMismatch) {
        if (Number.isFinite(pnl)) next.pnl_pct_leveraged = pnl;
      }
      next.pnl_pct = fromPx;
      next.yield_basis = "price_move_1x";
    }
    if (!isOpen && (rMissing || rZeroed || preferPx)) {
      next.r = fromPx;
      next.r_from_prices = true;
    }
    }
  }

  const r2 = Number(next.r);
  const pnl2 = Number(next.pnl_pct);
  if (isOpen && Number.isFinite(pnl2) && Math.abs(pnl2) > 0.0001) {
    if (!Number.isFinite(r2) || Math.abs(r2) < 0.0001) {
      next.r = null;
    }
  }
  if (
    copyTradeRow &&
    !isOpen &&
    String(next.status ?? "") === "done" &&
    Number.isFinite(entryN) &&
    entryN > 0 &&
    Number.isFinite(exitN) &&
    exitN > 0 &&
    Math.abs(entryN - exitN) / entryN < 1e-6 &&
    Number.isFinite(pnl2) &&
    Math.abs(pnl2) > 0.02 &&
    !next.exit_from_kline &&
    !next.prices_from_path_excursion
  ) {
    next.exit_px_stale_placeholder = true;
  } else if (next.exit_from_kline) {
    delete next.exit_px_stale_placeholder;
  }

  next.side_display = formatBloggerSideLabel(next.side);
  return next;
}

/**
 * @param {Array<Record<string, unknown>>} open
 * @param {Array<Record<string, unknown>>|undefined} snapRows
 */
/**
 * 明细未平表与快照行对齐：合计只统计当前展示中的未平（及 merge_ids），避免全库陈旧 open 拉低合计。
 * @param {Array<Record<string, unknown>>} openRows
 * @param {Record<string, unknown>|null|undefined} latest
 */
export function alignPnlSnapshotLatestToOpenRows(openRows, latest) {
  if (!latest || typeof latest !== "object") return latest;
  const list = Array.isArray(openRows) ? openRows : [];
  /** @type {Set<string>} */
  const allowed = new Set();
  for (const r of list) {
    const id = String(r?.id ?? "").trim();
    if (id) allowed.add(id);
    if (Array.isArray(r?.merge_ids)) {
      for (const mid of r.merge_ids) {
        const m = String(mid ?? "").trim();
        if (m) allowed.add(m);
      }
    }
  }
  const snapRows = Array.isArray(latest.rows) ? latest.rows : [];
  const filtered =
    list.length && allowed.size
      ? snapRows.filter((s) => allowed.has(String(s?.id ?? "").trim()))
      : snapRows;
  let sum = 0;
  let n = 0;
  for (const s of filtered) {
    const row = reconcileBloggerRowYield(
      annotateBloggerRowYieldAnomaly(
        sanitizeCopyLeadRowForDisplay({ ...(s && typeof s === "object" ? s : {}), sourceTag: "实时带单" }),
      ),
    );
    if (!rowCountsForYieldStats(row)) continue;
    const y = rowDisplayYieldPct(row);
    if (y != null && Number.isFinite(y)) {
      sum += y;
      n += 1;
    }
  }
  return {
    ...latest,
    rows: filtered,
    open_count: list.length || filtered.length,
    total_unrealized_pnl_pct: n ? Math.round(sum * 100) / 100 : null,
  };
}

export function applySnapshotPnlToOpenRows(open, snapRows) {
  const list = Array.isArray(open) ? open.map((r) => ({ ...r })) : [];
  const snaps = Array.isArray(snapRows) ? snapRows : [];
  if (!list.length || !snaps.length) return list;
  /** @type {Map<string, { pnl_pct?: number, mark_price?: number }>} */
  const byId = new Map();
  for (const s of snaps) {
    const id = String(s?.id ?? "").trim();
    if (!id) continue;
    const p = Number(s?.pnl_pct);
    const mark = Number(s?.mark_price);
    /** @type {{ pnl_pct?: number, mark_price?: number }} */
    const hit = {};
    if (Number.isFinite(p)) hit.pnl_pct = p;
    if (Number.isFinite(mark) && mark > 0) hit.mark_price = mark;
    if (hit.pnl_pct != null || hit.mark_price != null) byId.set(id, hit);
  }
  return list.map((row) => {
    const id = String(row.id ?? "").trim();
    const hit = id ? byId.get(id) : null;
    let next = row;
    if (hit != null) {
      next = {
        ...row,
        ...(hit.pnl_pct != null ? { pnl_pct: hit.pnl_pct } : {}),
        ...(hit.mark_price != null ? { mark_price: hit.mark_price } : {}),
        pnl_kind: row.pnl_kind || "snapshot",
        settlement_state: row.settlement_state || "unsettled",
      };
    }
    return annotateBloggerRowYieldAnomaly(
      reconcileBloggerRowYield(sanitizeCopyLeadRowForDisplay(next)),
    );
  });
}

/**
 * @param {Record<string, unknown>} row
 */
function rowLegWeight(row) {
  const fromOpen = rowOpenNotionalU(row);
  if (fromOpen != null && fromOpen > 0) return fromOpen;
  const notional = Number(row.notional ?? row.qty_notional ?? row.usd_notional);
  if (Number.isFinite(notional) && notional > 0) return notional;
  const qty = Number(row.qty ?? row.size ?? row.quantity ?? row.vol);
  const entry = Number(row.entry_px ?? row.entry_price);
  if (Number.isFinite(qty) && qty > 0 && Number.isFinite(entry) && entry > 0) return qty * entry;
  if (Number.isFinite(qty) && qty > 0) return qty;
  return 1;
}

/** @param {Record<string, unknown>} row */
function isCopyLeadRow(row) {
  if (!row || typeof row !== "object") return false;
  return String(row.lead_id ?? "").trim() !== "" || row.copy_lead_mirror === true;
}

/**
 * 带单腿对窗口累计收益的贡献：ROE% ×（本笔开仓价值 ÷ 基准均值），非简单相加各腿 ROE。
 * @param {Record<string, unknown>} row
 * @param {number|null|undefined} defaultMeanU
 */
export function copyLegYieldContributionPct(row, defaultMeanU) {
  const y = rowDisplayYieldPct(row);
  if (y == null || !Number.isFinite(y)) return null;
  if (!isCopyLeadRow(row)) return y;
  const nu = rowOpenNotionalU(row);
  const mean = Number(defaultMeanU);
  if (nu != null && nu > 0 && Number.isFinite(mean) && mean > 0) {
    return Math.round(y * (nu / mean) * 100) / 100;
  }
  return y;
}

/**
 * @param {Array<{ v: number, w: number }>} parts
 */
function weightedAverage(parts) {
  let sumW = 0;
  let sumV = 0;
  for (const { v, w } of parts) {
    if (!Number.isFinite(v) || !Number.isFinite(w) || w <= 0) continue;
    sumW += w;
    sumV += v * w;
  }
  if (sumW <= 0) return null;
  return sumV / sumW;
}

/**
 * @param {Record<string, unknown>} row
 */
function impliedMarkFromPnl(row) {
  const entry = Number(row.entry_px ?? row.entry_price);
  const pnl = Number(row.pnl_pct);
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(pnl)) return null;
  const kind = rowSideKind(row.side);
  if (kind === "long") return entry * (1 + pnl / 100);
  if (kind === "short") return entry * (1 - pnl / 100);
  return null;
}

/**
 * @param {Array<Record<string, unknown>>} sorted earliest-first
 */
function clusterRowIsOpen(sorted) {
  return sorted.some((row) => {
    const status = String(row.status ?? "");
    return (
      status === "open" ||
      row.settlement_state === "unsettled" ||
      row.pnl_kind === "snapshot"
    );
  });
}

/**
 * @param {Array<Record<string, unknown>>} sorted earliest-first
 */
function clusterAvgEntryPx(sorted) {
  const parts = [];
  for (const row of sorted) {
    const entry = Number(row.entry_px ?? row.entry_price);
    if (!Number.isFinite(entry) || entry <= 0) continue;
    parts.push({ v: entry, w: rowLegWeight(row) });
  }
  return weightedAverage(parts);
}

/**
 * @param {Array<Record<string, unknown>>} sorted earliest-first
 */
function clusterSharedMarkPx(sorted) {
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const row = sorted[i];
    const mark = Number(row.mark_price);
    if (Number.isFinite(mark) && mark > 0) return mark;
  }
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const implied = impliedMarkFromPnl(sorted[i]);
    if (Number.isFinite(implied) && implied > 0) return implied;
  }
  return null;
}

/**
 * @param {Array<Record<string, unknown>>} sorted earliest-first
 */
function clusterAvgExitPx(sorted) {
  const parts = [];
  for (const row of sorted) {
    const exit = Number(row.exit_px ?? row.exit_price);
    if (!Number.isFinite(exit) || exit <= 0) continue;
    parts.push({ v: exit, w: rowLegWeight(row) });
  }
  return weightedAverage(parts);
}

/**
 * @param {Record<string, unknown>} row
 */
function rowAbsYieldPct(row) {
  const rec = reconcileBloggerRowYield(row);
  const p = Number(rec.pnl_pct);
  return Number.isFinite(p) ? Math.abs(p) : null;
}

/**
 * @param {Record<string, unknown>} row
 */
function isCopyMicroScalpLeg(row) {
  if (!isCopyLeadRow(row)) return false;
  if (String(row.status ?? "") !== "done") return false;
  const a = rowAbsYieldPct(row);
  return a != null && a <= COPY_MICRO_SCALP_ABS_PCT;
}

/**
 * 同 symbol 开窗内至少两笔微 ROE 的带单刷量簇，强制合并到首开，只计一笔 %。
 * @param {Array<Record<string, unknown>>} cluster
 */
function isCopyMicroScalpMergeCluster(cluster) {
  if (!isCopyLeadCluster(cluster)) return false;
  const done = cluster.filter((r) => String(r.status ?? "") === "done");
  if (done.length < 2) return false;
  const microN = done.filter((r) => isCopyMicroScalpLeg(r)).length;
  if (microN >= 2) return true;
  return microN >= 1 && done.length >= 3 && microN / done.length >= 0.34;
}

/** 带单同窗内多笔小 ROE（≤15%）刷单簇：按一次价幅计，不累加 */
function isCopySmallRoeBurstCluster(cluster) {
  if (!isCopyLeadCluster(cluster)) return false;
  const done = cluster.filter((r) => String(r.status ?? "") === "done");
  if (done.length < 3) return false;
  let ok = 0;
  for (const r of done) {
    const a = rowAbsYieldPct(r);
    if (a != null && a <= 15) ok += 1;
  }
  return ok === done.length;
}

function copyClusterSingleYieldRecompute(sorted) {
  return (
    isCopyMicroScalpMergeCluster(sorted) || isCopySmallRoeBurstCluster(sorted)
  );
}

/**
 * 同向合并腿：按均价与单一 exit/mark 重算 price-move %，不累加各腿 pnl。
 * @param {Array<Record<string, unknown>>} sorted earliest-first
 */
function recomputeMergedClusterYield(sorted) {
  const copyCluster =
    sorted.length > 0 &&
    sorted.every((r) => String(r?.lead_id ?? "").trim() !== "");
  if (copyCluster && copyClusterSingleYieldRecompute(sorted)) {
    const first = sorted[0];
    const doneLegs = sorted.filter((r) => String(r.status ?? "") === "done");
    const lastDone =
      doneLegs.length > 0
        ? [...doneLegs].sort((a, b) => rowCloseTimeMs(b) - rowCloseTimeMs(a))[0]
        : sorted[sorted.length - 1];
    const entryPx = clusterAvgEntryPx(sorted);
    const exitPx = Number(lastDone.exit_px ?? lastDone.exit_price);
    const side = first?.side;
    if (Number.isFinite(entryPx) && entryPx > 0 && Number.isFinite(exitPx) && exitPx > 0) {
      const fromPx = priceMovePnlPct({ side, entry_px: entryPx, exit_px: exitPx });
      if (fromPx != null) {
        return {
          pnl_pct: fromPx,
          r: fromPx,
          entry_px: entryPx,
          exit_px: exitPx,
        };
      }
    }
    const legsWithPx = sorted
      .map((r) => ({
        entry: Number(r.entry_px ?? r.entry_price),
        exit: Number(r.exit_px ?? r.exit_price),
        side: r.side,
      }))
      .filter((x) => x.entry > 0 && x.exit > 0);
    if (legsWithPx.length >= 2) {
      const e0 = legsWithPx[0].entry;
      const xN = legsWithPx[legsWithPx.length - 1].exit;
      const fromPx = priceMovePnlPct({ side, entry_px: e0, exit_px: xN });
      if (fromPx != null) {
        return { pnl_pct: fromPx, r: fromPx, entry_px: e0, exit_px: xN };
      }
    }
  }
  if (copyCluster) {
    const parts = [];
    for (const r of sorted) {
      const p = Number(reconcileBloggerRowYield(r).pnl_pct);
      if (!Number.isFinite(p)) continue;
      parts.push({ v: p, w: rowLegWeight(r) });
    }
    const entryPx = clusterAvgEntryPx(sorted);
    const isOpen = clusterRowIsOpen(sorted);
    const exitPx = isOpen ? clusterSharedMarkPx(sorted) : clusterAvgExitPx(sorted);
    const blended = weightedAverage(parts);
    if (blended != null) {
      const val = Math.round(blended * 100) / 100;
      return {
        pnl_pct: val,
        r: isOpen ? null : val,
        entry_px: entryPx,
        ...(isOpen ? { mark_price: exitPx } : { exit_px: exitPx }),
      };
    }
  }
  const entryPx = clusterAvgEntryPx(sorted);
  const side = sorted[0]?.side;
  const isOpen = clusterRowIsOpen(sorted);
  const exitPx = isOpen ? clusterSharedMarkPx(sorted) : clusterAvgExitPx(sorted);
  if (entryPx == null || exitPx == null) {
    const pnls = sorted
      .map((r) => Number(reconcileBloggerRowYield(r).pnl_pct))
      .filter((p) => Number.isFinite(p));
    if (!pnls.length) return { pnl_pct: null, r: null, entry_px: entryPx };
    const avg = pnls.reduce((s, v) => s + v, 0) / pnls.length;
    return {
      pnl_pct: Math.round(avg * 100) / 100,
      r: isOpen ? null : Math.round(avg * 100) / 100,
      entry_px: entryPx,
      mark_price: isOpen ? exitPx : undefined,
      exit_px: isOpen ? undefined : exitPx,
    };
  }
  /** @type {Record<string, unknown>} */
  const synth = {
    side,
    entry_px: entryPx,
    ...(isOpen ? { mark_price: exitPx } : { exit_px: exitPx }),
  };
  const fromPx = priceMovePnlPct(synth);
  return {
    pnl_pct: fromPx,
    r: isOpen ? null : fromPx,
    entry_px: entryPx,
    ...(isOpen ? { mark_price: exitPx } : { exit_px: exitPx }),
  };
}

/**
 * @param {Array<Record<string, unknown>>} cluster
 * @returns {Set<"long"|"short">}
 */
function clusterKnownSides(cluster) {
  const sides = new Set();
  for (const r of cluster) {
    const k = rowSideKind(r.side);
    if (k !== "unknown") sides.add(k);
  }
  return sides;
}

/**
 * 同窗口内若并入新腿会多空混杂，则不得合并（各腿独立展示）。
 * @param {Array<Record<string, unknown>>} cluster
 * @param {Record<string, unknown>} row
 */
function clusterWouldMixLongShort(cluster, row) {
  const incoming = rowSideKind(row.side);
  if (incoming === "unknown" || !cluster.length) return false;
  const existing = clusterKnownSides(cluster);
  if (!existing.size) return false;
  return !existing.has(incoming);
}

/**
 * @param {Array<Record<string, unknown>>} cluster
 * @returns {Record<string, unknown>}
 */
function buildMergedClusterRow(cluster) {
  const sorted = [...cluster].sort(
    (a, b) => (rowOpenTimeMs(a) || 0) - (rowOpenTimeMs(b) || 0),
  );
  const first = sorted[0];
  const yieldPx = recomputeMergedClusterYield(sorted);
  const legCount = sorted.length;
  let summedNotional = 0;
  let hasNotional = false;
  for (const leg of sorted) {
    const nu = rowOpenNotionalU(leg);
    if (nu != null && nu > 0) {
      summedNotional += nu;
      hasNotional = true;
    }
  }
  /** @type {Record<string, unknown>} */
  const merged = {
    ...first,
    side: first.side,
    open_time: first.open_time ?? first.at,
    pnl_pct: yieldPx.pnl_pct != null ? Math.round(Number(yieldPx.pnl_pct) * 100) / 100 : null,
    r: yieldPx.r != null ? Math.round(Number(yieldPx.r) * 100) / 100 : null,
    merged_leg_count: legCount,
    merge_ids: sorted.map((x) => x.id).filter(Boolean),
  };
  if (Number.isFinite(yieldPx.entry_px) && yieldPx.entry_px > 0) {
    merged.entry_px = Math.round(Number(yieldPx.entry_px) * 1e6) / 1e6;
  }
  if (yieldPx.mark_price != null && Number.isFinite(yieldPx.mark_price) && yieldPx.mark_price > 0) {
    merged.mark_price = Math.round(Number(yieldPx.mark_price) * 1e6) / 1e6;
  }
  if (yieldPx.exit_px != null && Number.isFinite(yieldPx.exit_px) && yieldPx.exit_px > 0) {
    merged.exit_px = Math.round(Number(yieldPx.exit_px) * 1e6) / 1e6;
  }
  if (legCount > 1) {
    merged.merge_tag = MERGE_TAG_ADD;
    if (copyClusterSingleYieldRecompute(sorted)) {
      const doneLegs = sorted.filter((r) => String(r.status ?? "") === "done");
      if (doneLegs.length) {
        const lastDone = [...doneLegs].sort(
          (a, b) => rowCloseTimeMs(b) - rowCloseTimeMs(a),
        )[0];
        if (lastDone?.close_time) merged.close_time = lastDone.close_time;
      }
    }
  }
  if (hasNotional) {
    const nu = Math.round(summedNotional * 10) / 10;
    merged.open_notional_u = nu;
    merged.notional = nu;
  }
  return reconcileBloggerRowYield(merged);
}

/**
 * 同 symbol、开仓时间在 1h 窗口内的腿合并展示。
 * @param {Array<Record<string, unknown>>} rows
 * @param {{ windowMs?: number }} [opts]
 */
function rowCloseTimeMs(row) {
  const openMs = rowOpenTimeMs(row);
  const raw = row.close_time ?? row.closed_at;
  if (raw == null || String(raw).trim() === "") return NaN;
  return parseKolvipSigTimeMs(raw, { refMs: openMs });
}

function clusterHasCopySmallNotionalBridge(cluster, meanU) {
  if (!isCopyLeadCluster(cluster) || cluster.length < 2) return false;
  const mean = Number(meanU);
  if (!Number.isFinite(mean) || mean <= 0) return false;
  const sorted = [...cluster].sort(
    (a, b) => (rowOpenTimeMs(a) || 0) - (rowOpenTimeMs(b) || 0),
  );
  for (let i = 1; i < sorted.length; i += 1) {
    const prevMs = rowOpenTimeMs(sorted[i - 1]);
    const curMs = rowOpenTimeMs(sorted[i]);
    if (!Number.isFinite(prevMs) || !Number.isFinite(curMs)) continue;
    if (curMs - prevMs > COPY_SMALL_LEG_MERGE_WINDOW_MS) continue;
    if (
      isCopySmallNotionalLeg(sorted[i - 1], mean) ||
      isCopySmallNotionalLeg(sorted[i], mean)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 实时带单短期加仓：相邻两腿各自倍数都 < 0.3，且开仓间隔 < 2h，才允许并入同一行。
 * 倍数按各腿自己的开仓价值算，不用合并后的合计。
 */
function copyShortAddLegCanJoin(cluster, row, meanU) {
  if (!cluster.length || !isCopyLeadRow(row)) return false;
  const last = cluster[cluster.length - 1];
  if (!isCopyLeadRow(last)) return false;
  const ms = rowOpenTimeMs(row);
  const lastMs = rowOpenTimeMs(last);
  if (!Number.isFinite(ms) || !Number.isFinite(lastMs)) return false;
  const gap = ms - lastMs;
  if (gap < -60_000) return false;
  if (gap >= COPY_SMALL_LEG_MERGE_WINDOW_MS) return false;
  const a = rowOpenNotionalMultiple(last, meanU);
  const b = rowOpenNotionalMultiple(row, meanU);
  return a != null && b != null && a < COPY_SHORT_ADD_MULT_MAX && b < COPY_SHORT_ADD_MULT_MAX;
}

function copyShortAddClusterQualifies(cluster, meanU) {
  if (!isCopyLeadCluster(cluster) || cluster.length < 2) return false;
  const sorted = [...cluster].sort(
    (a, b) => (rowOpenTimeMs(a) || 0) - (rowOpenTimeMs(b) || 0),
  );
  for (let i = 1; i < sorted.length; i += 1) {
    if (!copyShortAddLegCanJoin(sorted.slice(0, i), sorted[i], meanU)) return false;
  }
  return true;
}

function shouldMergeBloggerRowCluster(cluster, meanU, copyLead = false) {
  if (!Array.isArray(cluster) || cluster.length <= 1) return false;
  if (copyLead) {
    return copyShortAddClusterQualifies(cluster, meanU);
  }
  if (clusterHasCopySmallNotionalBridge(cluster, meanU)) return true;
  const doneRows = cluster.filter((r) => String(r.status ?? "") === "done");
  const openRows = cluster.filter((r) => String(r.status ?? "") === "open");
  if (openRows.length && doneRows.length) return false;
  if (doneRows.length > 1) {
    const copy = isCopyLeadCluster(cluster);
    const closeKeys = new Set(
      doneRows.map((r) => String(r.close_time ?? "").trim()).filter(Boolean),
    );
    if (closeKeys.size > 1) {
      if (!copy) return false;
      const closes = doneRows
        .map((r) => rowCloseTimeMs(r))
        .filter((t) => Number.isFinite(t));
      if (closes.length < 2) return false;
      const minC = Math.min(...closes);
      const maxC = Math.max(...closes);
      if (maxC - minC > COPY_CLOSE_MERGE_MS) {
        if (copyClusterSingleYieldRecompute(cluster)) return true;
        return false;
      }
    }
  }
  return true;
}

function isCopyLeadCluster(cluster) {
  return Array.isArray(cluster) && cluster.length > 0 && cluster.every((r) => isCopyLeadRow(r));
}

/**
 * @param {Record<string, unknown>} row
 * @param {number|null|undefined} meanU
 */
function rowOpenNotionalMultiple(row, meanU) {
  const mean = Number(meanU);
  const nu = rowOpenNotionalU(row);
  if (!Number.isFinite(mean) || mean <= 0 || nu == null || !Number.isFinite(nu) || nu <= 0) {
    return null;
  }
  return nu / mean;
}

/**
 * @param {Record<string, unknown>} row
 * @param {number|null|undefined} meanU
 */
function isCopySmallNotionalLeg(row, meanU) {
  const mult = rowOpenNotionalMultiple(row, meanU);
  return mult != null && mult < COPY_SMALL_NOTIONAL_MULT_MAX;
}

/**
 * 小倍数探单：2h 内、同向，并入相邻簇（可突破 24h 链式开窗）。
 * @param {Array<Record<string, unknown>>} cluster
 * @param {Record<string, unknown>} row
 * @param {number|null|undefined} meanU
 */
function copySmallNotionalLegCanBridge(cluster, row, meanU) {
  if (!cluster.length || !isCopyLeadRow(row)) return false;
  if (clusterWouldMixLongShort(cluster, row)) return false;
  const last = cluster[cluster.length - 1];
  const ms = rowOpenTimeMs(row);
  const lastMs = rowOpenTimeMs(last);
  if (!Number.isFinite(ms) || !Number.isFinite(lastMs)) return false;
  if (ms < lastMs - 60_000) return false;
  if (ms - lastMs > COPY_SMALL_LEG_MERGE_WINDOW_MS) return false;
  return isCopySmallNotionalLeg(row, meanU) || isCopySmallNotionalLeg(last, meanU);
}

export function mergeBloggerRowsBySymbolOpenWindow(rows, opts = {}) {
  const copyLead = opts.copyLead === true;
  const copyLeadRows =
    copyLead ||
    (Array.isArray(rows) && rows.length > 0 && rows.every((r) => isCopyLeadRow(r)));
  const defaultWindow = copyLeadRows ? COPY_MERGE_OPEN_WINDOW_MS : MERGE_OPEN_WINDOW_MS;
  const windowMs = Number(opts.windowMs) > 0 ? Number(opts.windowMs) : defaultWindow;
  const meanU = Number(opts.defaultOpenNotionalU);
  const mergeMeanU = Number.isFinite(meanU) && meanU > 0 ? meanU : null;
  const list = (Array.isArray(rows) ? rows : []).map((r) => reconcileBloggerRowYield({ ...r }));
  /** @type {Map<string, Array<Record<string, unknown>>>} */
  const bySym = new Map();
  for (const row of list) {
    const sym = rowSymbolKey(row) || "_";
    const bucket = bySym.get(sym) || [];
    bucket.push(row);
    bySym.set(sym, bucket);
  }
  /** @type {Array<Record<string, unknown>>} */
  const out = [];
  for (const bucket of bySym.values()) {
    const sorted = [...bucket].sort(
      (a, b) => (rowOpenTimeMs(a) || 0) - (rowOpenTimeMs(b) || 0),
    );
    /** @type {Array<Record<string, unknown>>} */
    let cluster = [];
    let clusterStart = NaN;
    const flush = () => {
      if (!cluster.length) return;
      if (cluster.length === 1 || !shouldMergeBloggerRowCluster(cluster, mergeMeanU, copyLead)) {
        for (const row of cluster) out.push(row);
      } else {
        out.push(buildMergedClusterRow(cluster));
      }
      cluster = [];
      clusterStart = NaN;
    };
    for (const row of sorted) {
      const ms = rowOpenTimeMs(row);
      if (clusterWouldMixLongShort(cluster, row)) {
        flush();
      }
      if (!cluster.length) {
        cluster = [row];
        clusterStart = ms;
        continue;
      }
      const anchorMs = copyLeadRows
        ? rowOpenTimeMs(cluster[cluster.length - 1]) || clusterStart
        : clusterStart;
      const withinMain = copyLead
        ? copyShortAddLegCanJoin(cluster, row, mergeMeanU)
        : Number.isFinite(ms) && Number.isFinite(anchorMs) && ms - anchorMs <= windowMs;
      if (withinMain) {
        cluster.push(row);
      } else {
        flush();
        cluster = [row];
        clusterStart = ms;
      }
    }
    flush();
  }
  out.sort((a, b) => (rowOpenTimeMs(b) || 0) - (rowOpenTimeMs(a) || 0));
  return out;
}

/**
 * 面板展示用单笔价格振幅 %（不用 R 倍数、不用杠杆收益）。
 * @param {Record<string, unknown>|null|undefined} row
 */
export function rowDisplayYieldPct(row) {
  if (!row || typeof row !== "object") return null;
  if (row.yield_anomaly_excluded || row.yield_anomaly) return null;
  const rec = reconcileBloggerRowYield(row);
  const p = Number(rec.pnl_pct);
  if (Number.isFinite(p)) return Math.round(p * 100) / 100;
  const fromPx = priceMovePnlPct(rec);
  if (fromPx != null) return fromPx;
  return null;
}

/**
 * @param {Record<string, unknown>|null|undefined} row
 * @param {{ snapshotNote?: boolean }} [opts]
 */
export function formatBloggerYieldPct(row, opts = {}) {
  const p = rowDisplayYieldPct(row);
  if (p == null || !Number.isFinite(p)) return "–";
  const base = `${p > 0 ? "+" : ""}${Math.round(p * 100) / 100}%`;
  const showSnapshotNote = opts.snapshotNote !== false;
  if (!showSnapshotNote) return base;
  const openLike =
    String(row?.status ?? "") === "open" ||
    row?.pnl_kind === "snapshot" ||
    row?.settlement_state === "unsettled";
  if (row?.yield_anomaly) return `–（价量异常·已排除）`;
  if (openLike && (row?.pnl_kind === "snapshot" || row?.settlement_state === "unsettled")) {
    return `${base}（当时结算盈亏·未平）`;
  }
  const fill = row?.entry_px ?? row?.entry_price;
  const refOnly =
    (fill == null || fill === "" || !Number.isFinite(Number(fill)) || Number(fill) <= 0) &&
    String(row?.entry_px_kind ?? "") === "mark_at_open" &&
    row?.ref_entry_px != null &&
    Number.isFinite(Number(row.ref_entry_px));
  if (refOnly && !row?.exit_from_kline && !row?.entry_from_kline) {
    return `${base}（按参考开仓价）`;
  }
  const copyDone =
    String(row?.lead_id ?? "").trim() !== "" && String(row?.status ?? "") === "done";
  if (copyDone) {
    return `${base}（ROE）`;
  }
  return base;
}

/**
 * @param {Record<string, unknown>|null|undefined} row
 * @param {(n: number|null|undefined) => string} [fmtPrice]
 */
export function formatBloggerEntryPx(row, fmtPrice = (n) => String(n ?? "–")) {
  if (!row || typeof row !== "object") return "–";
  if (row.yield_anomaly && /开仓价|开\/平价/.test(String(row.yield_anomaly_reason ?? ""))) {
    return "–";
  }
  const fill = row.entry_px ?? row.entry_price;
  if (fill != null && fill !== "" && Number.isFinite(Number(fill)) && Number(fill) > 0) {
    return fmtPrice(Number(fill));
  }
  const ref = row.ref_entry_px;
  if (
    String(row.entry_px_kind ?? "") === "mark_at_open" &&
    ref != null &&
    Number.isFinite(Number(ref)) &&
    Number(ref) > 0
  ) {
    return `${fmtPrice(Number(ref))}（参考）`;
  }
  return "–";
}

/**
 * @param {Record<string, unknown>|null|undefined} row
 * @param {(n: number|null|undefined) => string} [fmtPrice]
 */
export function formatBloggerExitPx(row, fmtPrice = (n) => String(n ?? "–")) {
  if (!row || typeof row !== "object") return "–";
  if (row.yield_anomaly && /平仓价|开\/平价/.test(String(row.yield_anomaly_reason ?? ""))) {
    return "–";
  }
  if (row.exit_px_stale_placeholder && !row.exit_from_kline) return "–";
  const exit = row.exit_px ?? row.exit_price;
  if (exit != null && exit !== "" && Number.isFinite(Number(exit)) && Number(exit) > 0) {
    return fmtPrice(Number(exit));
  }
  return "–";
}

/**
 * @param {Array<Record<string, unknown>>} history
 */
/**
 * @param {Array<Record<string, unknown>>} history
 * @param {{ copyWeighted?: boolean, defaultOpenNotionalU?: number|null }} [opts]
 */
export function computeCumulativeReturnPct(history, opts = {}) {
  const rows = Array.isArray(history) ? history : [];
  const copyWeighted = opts.copyWeighted === true;
  const meanU = Number(opts.defaultOpenNotionalU);
  let sum = 0;
  let n = 0;
  for (const h of rows) {
    if (!rowCountsForYieldStats(h)) continue;
    const y = copyWeighted
      ? copyLegYieldContributionPct(h, Number.isFinite(meanU) && meanU > 0 ? meanU : null)
      : rowDisplayYieldPct(h);
    if (y == null || !Number.isFinite(y)) continue;
    sum += y;
    n += 1;
  }
  if (!n) return null;
  return Math.round(sum * 100) / 100;
}

/**
 * @param {Array<Record<string, unknown>>} history
 * @param {{ copyWeighted?: boolean, defaultOpenNotionalU?: number|null }} [opts]
 */
export function computeHistoryYieldSummary(history, opts = {}) {
  const rows = Array.isArray(history) ? history : [];
  let count = 0;
  for (const h of rows) {
    if (!rowCountsForYieldStats(h)) continue;
    const y = rowDisplayYieldPct(h);
    if (y == null || !Number.isFinite(y)) continue;
    count += 1;
  }
  const total = computeCumulativeReturnPct(history, opts);
  return { total, count };
}

/**
 * @param {boolean} copyLead
 * @param {number|null|undefined} defaultOpenNotionalU
 */
export function copyYieldStatOpts(copyLead, defaultOpenNotionalU) {
  if (!copyLead) return {};
  const mean = Number(defaultOpenNotionalU);
  return {
    copyWeighted: true,
    defaultOpenNotionalU: Number.isFinite(mean) && mean > 0 ? mean : null,
  };
}

/**
 * @param {Array<Record<string, unknown>>} openRows
 * @param {number|null|undefined} snapshotTotal
 */
function sumOpenFloatingYieldPct(openRows, snapshotTotal, opts = {}) {
  const rows = Array.isArray(openRows) ? openRows : [];
  const copyWeighted = opts.copyWeighted === true;
  const meanU = Number(opts.defaultOpenNotionalU);
  let sum = 0;
  let has = false;
  for (const r of rows) {
    if (!rowCountsForYieldStats(r)) continue;
    const y = copyWeighted
      ? copyLegYieldContributionPct(r, Number.isFinite(meanU) && meanU > 0 ? meanU : null)
      : rowDisplayYieldPct(r);
    if (y != null && Number.isFinite(y)) {
      sum += y;
      has = true;
    }
  }
  if (has) return Math.round(sum * 100) / 100;
  if (snapshotTotal != null && Number.isFinite(Number(snapshotTotal))) {
    return Math.round(Number(snapshotTotal) * 100) / 100;
  }
  return null;
}

/**
 * 明细 KPI「累计收益」与榜单 total_pnl_pct：已结算收益 % 之和 + 未平浮动 % 之和。
 * @param {Array<Record<string, unknown>>} history
 * @param {Array<Record<string, unknown>>} open
 * @param {{ snapshotTotal?: number|null }} [opts]
 */
export function computeDetailTotalPnlPct(history, open, opts = {}) {
  const hist = computeCumulativeReturnPct(history, opts);
  const openTotal = sumOpenFloatingYieldPct(open, opts.snapshotTotal, opts);
  if (hist == null && openTotal == null) return null;
  const h = hist ?? 0;
  const o = openTotal ?? 0;
  return Math.round((h + o) * 100) / 100;
}

/**
 * @param {Array<Record<string, unknown>>} history
 */
export function computeLocalPayoffRatio(history) {
  const rows = Array.isArray(history) ? history : [];
  const wins = [];
  const losses = [];
  for (const h of rows) {
    if (!rowCountsForYieldStats(h)) continue;
    const y = rowDisplayYieldPct(h);
    if (y == null || !Number.isFinite(y)) continue;
    if (y > 0.01) wins.push(y);
    else if (y < -0.01) losses.push(y);
  }
  if (!wins.length || !losses.length) return null;
  const avgW = wins.reduce((s, v) => s + v, 0) / wins.length;
  const avgL = Math.abs(losses.reduce((s, v) => s + v, 0) / losses.length);
  if (avgL < 1e-6) return null;
  return Math.round((avgW / avgL) * 100) / 100;
}

/**
 * @param {Array<Record<string, unknown>>} history
 */
export function computeMaxLoseStreak(history) {
  const rows = [...(Array.isArray(history) ? history : [])].sort(
    (a, b) => (rowOpenTimeMs(a) || 0) - (rowOpenTimeMs(b) || 0),
  );
  let best = 0;
  let cur = 0;
  for (const h of rows) {
    if (!rowCountsForYieldStats(h)) continue;
    const y = rowDisplayYieldPct(h);
    if (y != null && Number.isFinite(y) && y < -0.01) {
      cur += 1;
      best = Math.max(best, cur);
    } else {
      cur = 0;
    }
  }
  return best > 0 ? best : null;
}

/**
 * @param {Record<string, unknown>} detail
 */
/**
 * 与明细 KPI「累计收益」同口径：历史行 price-move % 简单相加（不经 enrich 时无合并/去重）。
 * @param {Record<string, unknown>|null|undefined} detail
 */
export function bloggerCumulativeReturnPct(detail) {
  if (!detail || typeof detail !== "object") return null;
  const enriched = enrichBloggerDetailForDisplay(detail);
  const cum = enriched?.stat?.total_pnl_pct;
  return cum != null && Number.isFinite(Number(cum)) ? Number(cum) : null;
}

/** @param {unknown} sigSource */
export function isBinanceCopySigSource(sigSource) {
  return String(sigSource ?? "").trim() === "binance_copy";
}

/** Operate 带单镜像：胜率/笔数/盈亏比以 stat 为准，不用 Telegram 价幅 KPI 重算。 */
export function isCopyLeadOfficialStat(stat) {
  if (!stat || typeof stat !== "object") return false;
  const tag = String(stat.sourceTag ?? "");
  if (tag === "实时带单" || tag === "币安带单") return true;
  return isBinanceCopySigSource(stat.sig_source ?? stat.sigSource);
}

/**
 * 当前明细是否为币安实时带单（含 sigSource 未传但 stat 已标识的情况）。
 * @param {Record<string, unknown>|null|undefined} detail
 * @param {unknown} [sigSource]
 */
export function isCopyLeadDetail(detail, sigSource = "") {
  if (isBinanceCopySigSource(sigSource)) return true;
  if (!detail || typeof detail !== "object") return false;
  if (isBinanceCopySigSource(detail.sig_source ?? detail.sigSource)) return true;
  const st = detail.stat;
  return isCopyLeadOfficialStat(st && typeof st === "object" ? st : null);
}

/** 前端/API 返回的 displayReady 缓存仍须过一遍展示层（避免旧口径 KPI 滞留）。 */
export function enrichBloggerPayloadForClient(payload) {
  if (!payload || typeof payload !== "object") return payload;
  const raw = { ...payload };
  delete raw.displayReady;
  return enrichBloggerDetailForDisplay(raw);
}

export function enrichBloggerDetailForDisplay(detail) {
  if (!detail || typeof detail !== "object") return detail;
  const out = { ...detail };
  const copyLeadSeed = isCopyLeadDetail(out);
  const stampCopy = (r) =>
    copyLeadSeed && r && typeof r === "object"
      ? sanitizeCopyLeadRowForDisplay(r)
      : r;
  const openRaw = (Array.isArray(out.open) ? out.open : []).map(stampCopy);
  const historyRaw = (Array.isArray(out.history) ? out.history : []).map(stampCopy);
  const snaps =
    out.pnl_snapshots && typeof out.pnl_snapshots === "object"
      ? /** @type {Record<string, unknown>} */ (out.pnl_snapshots)
      : null;
  let latestSnap =
    snaps?.latest && typeof snaps.latest === "object"
      ? /** @type {Record<string, unknown>} */ ({ ...snaps.latest })
      : null;

  let open = openRaw.map((r) =>
    annotateBloggerRowYieldAnomaly(reconcileBloggerRowYield({ ...r })),
  );
  let history = historyRaw.map((r) =>
    annotateBloggerRowYieldAnomaly(
      sanitizeHistoryRowCloseFields(reconcileBloggerRowYield({ ...r })),
    ),
  );

  const profileEarly =
    out.profile && typeof out.profile === "object"
      ? /** @type {Record<string, unknown>} */ (out.profile)
      : null;
  const presetEarly =
    out.open_notional_meta && typeof out.open_notional_meta === "object"
      ? /** @type {Record<string, unknown>} */ (out.open_notional_meta)
      : null;
  const presetMean = Number(presetEarly?.default_open_notional_u);
  const { mean: computedMean } = copyLeadSeed
    ? computeDefaultOpenNotionalMean(openRaw, historyRaw)
    : { mean: null };
  const mergeMeanU =
    Number.isFinite(presetMean) && presetMean > 0
      ? presetMean
      : Number.isFinite(Number(computedMean)) && Number(computedMean) > 0
        ? Number(computedMean)
        : Number(profileEarly?.open_notional_u);
  const mergeOpts = copyLeadSeed
    ? { copyLead: true, defaultOpenNotionalU: mergeMeanU }
    : {};
  open = mergeBloggerRowsBySymbolOpenWindow(
    open.map((r) => annotateBloggerRowYieldAnomaly({ ...r })),
    mergeOpts,
  );
  history = mergeBloggerRowsBySymbolOpenWindow(
    history.map((r) => annotateBloggerRowYieldAnomaly({ ...r })),
    mergeOpts,
  );

  if (latestSnap) {
    latestSnap = alignPnlSnapshotLatestToOpenRows(open, latestSnap);
    let snapRows = Array.isArray(latestSnap.rows)
      ? latestSnap.rows.map((r) => reconcileBloggerRowYield({ ...r }))
      : [];
    snapRows = mergeBloggerRowsBySymbolOpenWindow(snapRows, mergeOpts);
    let total = 0;
    for (const r of snapRows) {
      if (!rowCountsForYieldStats(r)) continue;
      const p = Number(r.pnl_pct);
      if (Number.isFinite(p)) total += p;
    }
    latestSnap = {
      ...latestSnap,
      rows: snapRows,
      total_unrealized_pnl_pct: snapRows.length ? Math.round(total * 100) / 100 : null,
      open_count: open.length,
    };
    open = applySnapshotPnlToOpenRows(open, snapRows);
  }

  open = open.map((r) => annotateBloggerRowYieldAnomaly({ ...r }));
  history = history.map((r) => annotateBloggerRowYieldAnomaly({ ...r }));

  out.open = open;
  out.history = history;

  if (latestSnap) {
    out.pnl_snapshots = { ...snaps, latest: latestSnap };
  }

  out.open_notional_meta = buildOpenNotionalMeta({
    open,
    history,
    profile: profileEarly,
    preset: presetEarly,
  });

  const meanAfterMeta = Number(out.open_notional_meta?.default_open_notional_u);
  const copyLeadAfterMeta =
    copyLeadSeed ||
    isCopyLeadDetail(out) ||
    history.some((r) => isCopyLeadRow(r)) ||
    open.some((r) => isCopyLeadRow(r));
  if (
    copyLeadAfterMeta &&
    latestSnap &&
    out.pnl_snapshots?.latest &&
    Number.isFinite(meanAfterMeta) &&
    meanAfterMeta > 0
  ) {
    let snapSum = 0;
    let snapHas = false;
    for (const r of open) {
      if (!rowCountsForYieldStats(r)) continue;
      const c = copyLegYieldContributionPct(r, meanAfterMeta);
      if (c != null && Number.isFinite(c)) {
        snapSum += c;
        snapHas = true;
      }
    }
    if (snapHas) {
      latestSnap = {
        ...latestSnap,
        total_unrealized_pnl_pct: Math.round(snapSum * 100) / 100,
      };
      out.pnl_snapshots = { ...(out.pnl_snapshots || {}), latest: latestSnap };
    }
  }

  if (out.stat && typeof out.stat === "object") {
    const stat = { ...out.stat };
    const anomN =
      history.filter((r) => r?.yield_anomaly).length +
      open.filter((r) => r?.yield_anomaly).length;
    if (anomN > 0) {
      stat.yield_anomaly_count = anomN;
      stat.yield_anomaly_note = `${anomN} 笔价量异常已排除累计收益`;
    }
    const copyOfficial = isCopyLeadOfficialStat(stat) || isCopyLeadDetail(out);
    const plRaw = String(stat.pl ?? "").trim();
    if (
      copyOfficial &&
      (/^\d+(\.\d+)?U$/i.test(plRaw) || (Number.isFinite(Number(plRaw)) && Number(plRaw) > 500))
    ) {
      const ratio = computeLocalPayoffRatio(history);
      stat.pl = ratio != null ? String(ratio) : "–";
    }
    if (history.length && !copyOfficial) {
      const ratio = computeLocalPayoffRatio(history);
      if (ratio != null) stat.pl = String(ratio);
      let localCount = 0;
      let localWins = 0;
      for (const r of history) {
        if (String(r.status ?? "") !== "done") continue;
        const y = rowDisplayYieldPct(r);
        if (y == null || !Number.isFinite(y)) continue;
        localCount += 1;
        if (y > 0.01) localWins += 1;
      }
      const telegramKpi =
        String(stat.sourceTag ?? "") === "Telegram" ||
        history.some((r) => String(r?.source ?? "").includes("backfill"));
      if (telegramKpi && localCount > 0) {
        stat.count = localCount;
        stat.wins = localWins;
        stat.losses = localCount - localWins;
        stat.win_rate = Math.round((localWins / localCount) * 1000) / 10;
        const histCum = computeCumulativeReturnPct(history);
        if (histCum != null && Number.isFinite(histCum)) {
          stat.r = Math.round(histCum * 100) / 100;
          stat.pl = `${Math.round(histCum * 10) / 10}%`;
        }
      }
    } else if (!history.length) {
      const pl = String(stat.pl ?? "").trim();
      const looksLikeU = /U$/i.test(pl);
      if (!pl || pl === "–" || looksLikeU) {
        const ratio = computeLocalPayoffRatio(history);
        if (ratio != null) stat.pl = String(ratio);
      }
    }
    if (stat.max_lose == null || stat.max_lose === "") {
      const streak = computeMaxLoseStreak(history);
      if (streak != null) stat.max_lose = streak;
    }
    const wins = Number(stat.wins);
    const losses = Number(stat.losses);
    const count = Number(stat.count);
    if (
      Number.isFinite(count) &&
      Number.isFinite(wins) &&
      Number.isFinite(losses) &&
      count > wins + losses
    ) {
      stat.wins_losses_note = `赢亏数为本地可核对 ${wins + losses} 笔；已结算 ${count} 笔含官方汇总`;
    }
    const defaultMeanU =
      out.open_notional_meta &&
      typeof out.open_notional_meta === "object" &&
      out.open_notional_meta.default_open_notional_u != null
        ? Number(out.open_notional_meta.default_open_notional_u)
        : null;
    const copyWeighted =
      copyOfficial ||
      isCopyLeadDetail(out) ||
      history.some((r) => isCopyLeadRow(r)) ||
      open.some((r) => isCopyLeadRow(r));
    const pnlOpts = {
      snapshotTotal:
        latestSnap?.total_unrealized_pnl_pct != null
          ? Number(latestSnap.total_unrealized_pnl_pct)
          : null,
      copyWeighted,
      defaultOpenNotionalU: defaultMeanU,
    };
    const detailTotal = computeDetailTotalPnlPct(history, open, pnlOpts);
    if (copyWeighted && history.length) {
      let localCount = 0;
      let localWins = 0;
      for (const r of history) {
        if (String(r.status ?? "") !== "done") continue;
        if (!rowCountsForYieldStats(r)) continue;
        const y = rowDisplayYieldPct(r);
        if (y == null || !Number.isFinite(y)) continue;
        localCount += 1;
        if (y > 0.01) localWins += 1;
      }
      if (localCount > 0) {
        stat.count = localCount;
        stat.wins = localWins;
        stat.losses = localCount - localWins;
        stat.win_rate = Math.round((localWins / localCount) * 1000) / 10;
        stat.settle_basis_note = "实时带单：同币种加仓已合并，胜率按合并后笔数；累计收益按倍数加权";
      }
    }
    if (detailTotal != null) {
      stat.total_pnl_pct = detailTotal;
      if (copyOfficial) {
        const r0 = Number(stat.r);
        if (
          !Number.isFinite(r0) ||
          Math.abs(r0) > 500 ||
          Math.abs(r0 - detailTotal) > Math.max(50, Math.abs(detailTotal) * 0.25)
        ) {
          stat.r = detailTotal;
        }
        if (copyWeighted) {
          stat.r = detailTotal;
        }
      } else {
        const r0 = Number(stat.r);
        const plStr = String(stat.pl ?? "");
        if (
          !Number.isFinite(r0) ||
          Math.abs(r0) > 5000 ||
          /^\d+(\.\d+)?U$/i.test(plStr.trim())
        ) {
          stat.r = detailTotal;
        }
      }
    }
    if (copyWeighted && history.length) {
      const ratio = computeLocalPayoffRatio(history);
      if (ratio != null && Number.isFinite(ratio)) {
        stat.pl = String(Math.round(ratio * 100) / 100);
      }
    }
    out.stat = stat;
  }

  return out;
}