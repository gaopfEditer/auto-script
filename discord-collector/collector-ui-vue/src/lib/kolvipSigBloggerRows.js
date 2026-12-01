import { parseKolvipSigTimeMs } from "./kolvipSigTimeFmt.js";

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
    if (closeMissing) {
      next.close_time = null;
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

export const MERGE_OPEN_WINDOW_MS = MS_HOUR;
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
export function rowOpenTimeMs(row, refMs = NaN) {
  return parseKolvipSigTimeMs(row.open_time ?? row.entry_time ?? row.at, {
    refMs,
  });
}

/**
 * @param {Record<string, unknown>} row
 */
export function priceMovePnlPct(row) {
  const entry = Number(row.entry_px ?? row.entry_price);
  const exit = Number(row.exit_px ?? row.mark_price ?? row.exit_price);
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(exit) || exit <= 0) return null;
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
  const fromPx = priceMovePnlPct(next);
  const status = String(next.status ?? "");
  const isOpen = status === "open" || next.settlement_state === "unsettled" || next.pnl_kind === "snapshot";

  if (fromPx != null) {
    const rMissing = !Number.isFinite(r);
    const rZeroed = Number.isFinite(r) && Math.abs(r) < 0.0001 && Math.abs(fromPx) > 0.02;
    const pnlMissing = !Number.isFinite(pnl);
    const pnlZeroed = Number.isFinite(pnl) && Math.abs(pnl) < 0.0001 && Math.abs(fromPx) > 0.02;
    if (pnlMissing || pnlZeroed) next.pnl_pct = fromPx;
    if (!isOpen && (rMissing || rZeroed) && (pnlMissing || pnlZeroed)) {
      next.r = fromPx;
      next.r_from_prices = true;
    }
  }

  const r2 = Number(next.r);
  const pnl2 = Number(next.pnl_pct);
  if (isOpen && Number.isFinite(pnl2) && Math.abs(pnl2) > 0.0001) {
    if (!Number.isFinite(r2) || Math.abs(r2) < 0.0001) {
      next.r = null;
    }
  }
  return next;
}

/**
 * @param {Array<Record<string, unknown>>} open
 * @param {Array<Record<string, unknown>>|undefined} snapRows
 */
export function applySnapshotPnlToOpenRows(open, snapRows) {
  const list = Array.isArray(open) ? open.map((r) => ({ ...r })) : [];
  const snaps = Array.isArray(snapRows) ? snapRows : [];
  if (!list.length || !snaps.length) return list;
  /** @type {Map<string, number>} */
  const byId = new Map();
  for (const s of snaps) {
    const id = String(s?.id ?? "").trim();
  const p = Number(s?.pnl_pct);
    if (id && Number.isFinite(p)) byId.set(id, p);
  }
  return list.map((row) => {
    const id = String(row.id ?? "").trim();
    const hit = id ? byId.get(id) : null;
    if (hit == null) return reconcileBloggerRowYield(row);
    return reconcileBloggerRowYield({
      ...row,
      pnl_pct: hit,
      pnl_kind: row.pnl_kind || "snapshot",
      settlement_state: row.settlement_state || "unsettled",
    });
  });
}

/**
 * @param {Record<string, unknown>} a
 * @param {Record<string, unknown>} b
 */
function combineNumericField(a, b, key) {
  const x = Number(a[key]);
  const y = Number(b[key]);
  if (!Number.isFinite(x) && !Number.isFinite(y)) return null;
  return (Number.isFinite(x) ? x : 0) + (Number.isFinite(y) ? y : 0);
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
  const sides = new Set(sorted.map((r) => rowSideKind(r.side)).filter((s) => s !== "unknown"));
  const mixed = sides.size > 1;
  let side = first.side;
  if (mixed) side = "mixed";

  let pnl_pct = null;
  let r = null;
  for (const row of sorted) {
    const rec = reconcileBloggerRowYield(row);
    pnl_pct = combineNumericField({ pnl_pct }, { pnl_pct: rec.pnl_pct }, "pnl_pct");
    r = combineNumericField({ r }, { r: rec.r }, "r");
  }

  const legCount = sorted.length;
  /** @type {Record<string, unknown>} */
  const merged = {
    ...first,
    side,
    open_time: first.open_time ?? first.at,
    pnl_pct: pnl_pct != null ? Math.round(pnl_pct * 100) / 100 : null,
    r: r != null ? Math.round(r * 100) / 100 : null,
    merged_leg_count: legCount,
    merge_ids: sorted.map((x) => x.id).filter(Boolean),
  };
  if (legCount > 1) {
    if (mixed) {
      merged.merge_tag = MERGE_TAG_MIXED;
    } else {
      merged.merge_tag = MERGE_TAG_ADD;
    }
  }
  return reconcileBloggerRowYield(merged);
}

/**
 * 同 symbol、开仓时间在 1h 窗口内的腿合并展示。
 * @param {Array<Record<string, unknown>>} rows
 * @param {{ windowMs?: number }} [opts]
 */
export function mergeBloggerRowsBySymbolOpenWindow(rows, opts = {}) {
  const windowMs = Number(opts.windowMs) > 0 ? Number(opts.windowMs) : MERGE_OPEN_WINDOW_MS;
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
      out.push(cluster.length === 1 ? cluster[0] : buildMergedClusterRow(cluster));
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
      if (Number.isFinite(ms) && Number.isFinite(clusterStart) && ms - clusterStart <= windowMs) {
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
 * @param {Array<Record<string, unknown>>} history
 */
export function computeLocalPayoffRatio(history) {
  const rows = (Array.isArray(history) ? history : []).map(reconcileBloggerRowYield);
  const wins = [];
  const losses = [];
  for (const h of rows) {
    const y = Number(h.r ?? h.pnl_pct);
    if (!Number.isFinite(y)) continue;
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
  for (const h of rows.map(reconcileBloggerRowYield)) {
    const y = Number(h.r ?? h.pnl_pct);
    if (Number.isFinite(y) && y < -0.01) {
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
export function enrichBloggerDetailForDisplay(detail) {
  if (!detail || typeof detail !== "object") return detail;
  const out = { ...detail };
  const openRaw = Array.isArray(out.open) ? out.open : [];
  const historyRaw = Array.isArray(out.history) ? out.history : [];
  const snaps =
    out.pnl_snapshots && typeof out.pnl_snapshots === "object"
      ? /** @type {Record<string, unknown>} */ (out.pnl_snapshots)
      : null;
  const snapRows =
    snaps?.latest && typeof snaps.latest === "object"
      ? /** @type {Array<Record<string, unknown>>} */ (
          Array.isArray(snaps.latest.rows) ? snaps.latest.rows : []
        )
      : [];

  let open = applySnapshotPnlToOpenRows(openRaw, snapRows);
  let history = historyRaw.map((r) =>
    sanitizeHistoryRowCloseFields(reconcileBloggerRowYield({ ...r })),
  );

  open = mergeBloggerRowsBySymbolOpenWindow(open);
  history = mergeBloggerRowsBySymbolOpenWindow(history);

  out.open = open;
  out.history = history;

  if (snaps?.latest && typeof snaps.latest === "object") {
    const latest = { ...snaps.latest };
    const mergedSnap = mergeBloggerRowsBySymbolOpenWindow(
      Array.isArray(latest.rows) ? latest.rows.map((r) => reconcileBloggerRowYield({ ...r })) : [],
    );
    let total = 0;
    for (const r of mergedSnap) {
      const p = Number(r.pnl_pct);
      if (Number.isFinite(p)) total += p;
    }
    latest.rows = mergedSnap;
    latest.total_unrealized_pnl_pct = Math.round(total * 100) / 100;
    latest.open_count = mergedSnap.length;
    out.pnl_snapshots = { ...snaps, latest };
  }

  if (out.stat && typeof out.stat === "object") {
    const stat = { ...out.stat };
    const pl = String(stat.pl ?? "").trim();
    const looksLikeU = /U$/i.test(pl);
    if (!pl || pl === "–" || looksLikeU) {
      const ratio = computeLocalPayoffRatio(history);
      if (ratio != null) stat.pl = String(ratio);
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
    out.stat = stat;
  }
  return out;
}