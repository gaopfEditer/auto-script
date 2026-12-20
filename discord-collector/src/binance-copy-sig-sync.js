/**
 * 从 python-ai-operate 拉取币安带单卡片与回合汇总，写入 data/binance-copy-sig。
 */
import { compareRankRowsByTotalPnl } from "./copy-lead-rank-sort.js";
import { createLogger } from "./logger.js";
import { config } from "./config.js";
import {
  BINANCE_COPY_SIG_RANGES,
  saveBinanceCopySigBlogger,
  saveBinanceCopySigMeta,
  saveBinanceCopySigRank,
  saveBinanceCopyLeadsIndex,
} from "./binance-copy-sig-store.js";
import {
  COPY_SNAPSHOT_TZ,
  applyCopySnapshotOverlay,
  enrichCopyCardsOpenSnapshots,
  isCopySettlementOpen,
} from "./binance-copy-open-snapshot.js";
import { resolveCopyCardEntryFields } from "./binance-copy-entry-resolve.js";
import { COPY_DISPLAY_ROE_ABS_MAX, sanitizeCopyDisplayRow } from "./binance-copy-row-sanitize.js";
import { applyCopyExcursionPricesToRow } from "./binance-copy-exit-resolve.js";
import {
  buildCopyLeadProfile,
  mergeEnabledCopyLeadsIntoRankList,
  sanitizeCopyLeadConfig,
} from "./copy-lead-profile.js";
import { loadOperateCopyCardsFromLocalDb } from "./binance-copy-operate-local.js";
import {
  buildSigWindowMeta,
  computeSigCoverageFromRows,
  dedupeCopyTradeRows,
  filterCopyCardsBySigRange,
  leadIdFromCard,
  mergeBloggerCopyCardsForRange,
  mergeCopyCardPools,
} from "./binance-copy-sig-range.js";
import { saveBinanceCopySigCardsPool } from "./binance-copy-sig-store.js";
import {
  augmentCopyStatFromLeadRow,
  buildCopySettledCountNote,
  pickOfficialCopyWinsLosses,
} from "./binance-copy-stat-augment.js";
import {
  ensureRowCoinFields,
  hydrateCopyBloggerTradeCoins,
  resolveCopyTradeSymbol,
  shortCoinLabel,
} from "./binance-copy-trade-symbol.js";
import { bloggerCumulativeReturnPct } from "./kolvip-sig-blogger-display.js";
import {
  buildOpenNotionalMeta,
  openNotionalUsdtFromCard,
  roundOpenNotionalU,
} from "./binance-copy-open-notional.js";

export { augmentCopyStatFromLeadRow } from "./binance-copy-stat-augment.js";

const log = createLogger("binance-copy-sig-sync");

export const RANGE_TO_API = Object.freeze({
  7: "last_7d",
  30: "last_30d",
  180: "last_180d",
  all: "last_90d",
});

/**
 * @param {string} base
 * @param {string} path
 * @param {number} timeoutMs
 */
/**
 * @param {string} base
 * @param {string} [apiRange] last_7d | last_30d | …
 */
async function fetchBinanceCopyByLead(base, apiRange) {
  const q = apiRange ? `?range=${encodeURIComponent(apiRange)}` : "";
  const cfg = await fetchJson(base, `/api/signals/binance-copy/config${q}`, 12000);
  return cfg?.round_trip_summary?.by_lead && typeof cfg.round_trip_summary.by_lead === "object"
    ? cfg.round_trip_summary.by_lead
    : {};
}

async function fetchJson(base, path, timeoutMs = 15000) {
  const url = `${String(base).replace(/\/$/, "")}${path}`;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      headers: { Accept: "application/json", "User-Agent": "auto-script-binance-copy-sig/1" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

/**
 * @param {string} range
 */
export { leadIdFromCard } from "./binance-copy-sig-range.js";

/**
 * 已结算回合的开仓腿：只计平仓腿，避免重复计入历史。
 * @param {unknown} card
 */
export function isCopySettledOpenLegCard(card) {
  if (!card || typeof card !== "object") return false;
  const sig = /** @type {Record<string, unknown>} */ (card).signal;
  if (!sig || typeof sig !== "object") return false;
  const st =
    /** @type {Record<string, unknown>} */ (sig).copy_settlement;
  if (!st || typeof st !== "object") return false;
  return String(st.status) === "settled" && String(st.role) === "open";
}

/**
 * @param {unknown} card
 * @param {string} bloggerName
 * @param {string} [bloggerLeadId]
 */
export function cardBelongsToCopyBlogger(card, bloggerName, bloggerLeadId = "") {
  const name = String(bloggerName || "").trim();
  if (!name) return false;
  const author = String(/** @type {Record<string, unknown>} */ (card)?.author || "").trim();
  if (author && author === name) return true;
  const want = String(bloggerLeadId || "").trim();
  const lid = leadIdFromCard(card);
  return Boolean(want && lid && lid === want);
}

function rowIdFromCard(card) {
  return String(card?.tweet_id || card?.id || card?.content_id || "").trim();
}

/**
 * @param {Record<string, unknown>} card
 * @param {Record<string, unknown>|null} [snapshotOverlay]
 */
export function cardToHistoryRow(card, snapshotOverlay = null) {
  const sig = card?.signal && typeof card.signal === "object" ? card.signal : {};
  const st = sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
  const path = sig.copy_path && typeof sig.copy_path === "object" ? sig.copy_path : {};
  const excursion =
    (path.excursion && typeof path.excursion === "object" ? path.excursion : null) ||
    (sig.path_excursion && typeof sig.path_excursion === "object" ? sig.path_excursion : null);
  const rt = sig.round_trip && typeof sig.round_trip === "object" ? sig.round_trip : {};
  const legs =
    sig.copy_round_legs && typeof sig.copy_round_legs === "object" ? sig.copy_round_legs : {};
  const { symbol: sym, coin } = resolveCopyTradeSymbol(card);
  const pnlRaw = st.pnl_pct ?? rt.actual_pnl_pct ?? legs.pnl_pct;
  const pnl = pnlRaw != null ? Number(pnlRaw) : null;
  const rRaw = st.actual_r ?? path.actual_r ?? rt.actual_r ?? legs.actual_r;
  const r = rRaw != null ? Number(rRaw) : null;
  const openTime =
    st.open_time ??
    rt.open_time ??
    legs.open_time ??
    st.open_time_label ??
    rt.open_time_label ??
    card.created_at ??
    "";
  const closeTime = st.close_time ?? rt.close_time ?? legs.close_time ?? st.settled_at ?? "";
  const entryRaw = legs.open_entry_px ?? legs.entry_px ?? st.entry_px ?? sig.entry ?? path.entry;
  const exitRaw = legs.close_exit_px ?? st.exit_px ?? rt.exit_px ?? legs.exit_px ?? path.exit;
  const entry = entryRaw != null ? Number(entryRaw) : null;
  const exitPx = exitRaw != null ? Number(exitRaw) : null;
  const nuRaw =
    st.net_u_5 ??
    path.net_u_5margin ??
    legs.net_u_5;
  const netU5 = nuRaw != null ? Number(nuRaw) : null;
  const openNotionalUsdt = openNotionalUsdtFromCard(
    /** @type {Record<string, unknown>} */ (card),
  );
  /** @type {Record<string, unknown>} */
  const row = {
    id: rowIdFromCard(card),
    coin,
    symbol: sym,
    side: String(st.side || rt.side || sig.direction || ""),
    status: st.status === "settled" ? "done" : st.status === "open" ? "open" : "signal",
    r: Number.isFinite(r) ? r : null,
    pnl_pct: Number.isFinite(pnl) ? pnl : null,
    entry_px: Number.isFinite(entry) && entry > 0 ? entry : null,
    exit_px: Number.isFinite(exitPx) && exitPx > 0 ? exitPx : null,
    open_time: String(openTime || ""),
    close_time: String(closeTime || ""),
    at: String(card.created_at || card.display_time || openTime || ""),
    text: String(card.text || sig.summary || "").slice(0, 200),
    settled: st.status === "settled",
    lead_id: leadIdFromCard(card),
  };
  if (excursion && typeof excursion === "object" && excursion.ok) {
    row.mfe_pct = excursion.mfe_pct;
    row.mae_pct = excursion.mae_pct;
    row.giveback_pct = excursion.giveback_pct;
    row.capture_ratio = excursion.capture_ratio;
    row.path_accurate = excursion.accurate_exit_heuristic;
    if (excursion.mfe_before_mae != null) {
      row.mfe_before_mae = excursion.mfe_before_mae;
    }
    if (excursion.path_mfe_mae_basis != null) {
      row.path_mfe_mae_basis = excursion.path_mfe_mae_basis;
    }
  }
  if (Number.isFinite(netU5) && netU5 > 0) {
    row.net_u_5 = Math.round(netU5 * 10) / 10;
  }
  if (openNotionalUsdt != null) {
    const displayU = roundOpenNotionalU(openNotionalUsdt);
    if (displayU != null) {
      row.open_notional_u = displayU;
      row.open_notional_usdt = openNotionalUsdt;
      row.notional = displayU;
    }
  }
  const pricing = resolveCopyCardEntryFields(card);
  if (pricing.fillEntry != null) {
    row.entry_px = pricing.fillEntry;
    if (pricing.entry_px_kind) row.entry_px_kind = pricing.entry_px_kind;
  } else if (pricing.refEntry != null) {
    row.ref_entry_px = pricing.refEntry;
    row.entry_px_kind = pricing.entry_px_kind ?? "mark_at_open";
  }
  const withPrices = applyCopyExcursionPricesToRow(row, card);
  if (snapshotOverlay) return sanitizeCopyDisplayRow(applyCopySnapshotOverlay(withPrices, snapshotOverlay));
  return sanitizeCopyDisplayRow(withPrices);
}

/**
 * @param {unknown[]} cards
 * @param {Record<string, { name?: string }>} leadNames
 * @param {Record<string, unknown>} byLeadSummary
 * @param {{ nightlyStats?: Record<string, unknown>, sigRange?: string }} [extras]
 */
function buildRankPayload(cards, leadNames, extras = {}) {
  const sigRange = String(extras.sigRange ?? "30");
  /** @type {Map<string, unknown[]>} */
  const byLead = new Map();
  for (const card of cards || []) {
    if (!card || typeof card !== "object") continue;
    const lid = leadIdFromCard(card);
    if (!lid) continue;
    if (!byLead.has(lid)) byLead.set(lid, []);
    byLead.get(lid)?.push(card);
  }
  const minCount = 3;
  const list = [...byLead.entries()].map(([lid, leadCards]) => {
    const name = String(leadNames[lid] || leadCards[0]?.author || lid);
    const pay = buildBloggerPayload(name, leadCards, null, {}, {}, { sigRange, leadId: lid });
    const s = pay.stat;
    const count = Number(s.count) || 0;
    const officialR = Number(s.r);
    const total_pnl_pct =
      bloggerCumulativeReturnPct(pay) ??
      (Number.isFinite(officialR) ? Math.round(officialR * 100) / 100 : null);
    return {
      name,
      leadId: lid,
      sigSource: "binance_copy",
      sourceTag: "实时带单",
      count,
      win_rate: s.win_rate,
      r: s.r,
      pl: s.pl ?? "–",
      total_pnl_pct,
      ranked: count >= minCount,
    };
  });
  list.sort(compareRankRowsByTotalPnl);
  const open = (cards || []).filter((c) => isCopySettlementOpen(c)).length;
  return {
    list,
    open,
    min_count: minCount,
    source: "python-ai-operate/binance_copy_trading",
    copy_trading_included: true,
    ...(extras.nightlyStats ? { nightly_stats: extras.nightlyStats } : {}),
  };
}

/**
 * @param {string} name
 * @param {unknown[]} cards
 * @param {Record<string, unknown>|null} [leadRow]
 * @param {Record<string, Record<string, unknown>>} [overlays]
 * @param {{ snapshotAt?: string, timezone?: string }} [nightlyMeta]
 */
export function buildBloggerPayload(name, cards, leadRow = null, overlays = {}, nightlyMeta = {}, opts = {}) {
  const sigRange = String(opts.sigRange ?? "30");
  const bloggerLeadId = String(opts.leadId ?? "").trim();
  const rows = (cards || []).filter(
    (c) => cardBelongsToCopyBlogger(c, name, bloggerLeadId) && !isCopySettledOpenLegCard(c),
  );
  let history = rows
    .map((c) => cardToHistoryRow(c, overlays[rowIdFromCard(c)] ?? null))
    .filter((r) => r.id);
  let open = history
    .filter((h) => h.status === "open")
    .map((h) => (h.pnl_kind === "snapshot" ? h : applyCopySnapshotOverlay(h, overlays[h.id] ?? null)));

  const settledRaw = history.filter(
    (h) => h.status === "done" || (h.pnl_pct != null && h.status !== "open" && h.pnl_kind !== "snapshot"),
  );
  const settledDeduped = dedupeCopyTradeRows(settledRaw);
  const openDeduped = dedupeCopyTradeRows(open);
  const settled = settledDeduped.rows;
  open = openDeduped.rows;
  const dedupeNote =
    settledDeduped.removedDuplicates + openDeduped.removedDuplicates > 0
      ? `已去重 ${settledDeduped.removedDuplicates + openDeduped.removedDuplicates} 条完全重复记录（同 id / 同开单指纹）`
      : null;

  let wins = settled.filter((h) => (Number(h.pnl_pct ?? h.r) || 0) > 0.01).length;
  let losses = settled.filter((h) => (Number(h.pnl_pct ?? h.r) || 0) < -0.01).length;
  const count = settled.length;
  const sumR = settled.reduce((s, h) => {
    const p = Number(h.pnl_pct);
    if (Number.isFinite(p) && Math.abs(p) <= COPY_DISPLAY_ROE_ABS_MAX) return s + p;
    const rr = Number(h.r);
    if (Number.isFinite(rr) && Math.abs(rr) <= COPY_DISPLAY_ROE_ABS_MAX) return s + rr;
    return s;
  }, 0);
  const sumU = settled.reduce((s, h) => {
    const nu = Number(h.net_u_5);
    return Number.isFinite(nu) ? s + nu : s;
  }, 0);
  const baseWinRate = count ? Math.round((wins / count) * 1000) / 10 : 0;
  const augmented = augmentCopyStatFromLeadRow(sigRange, {
    count,
    wins,
    losses,
    sumR,
    sumU,
    winRate: baseWinRate,
  }, /** @type {Record<string, unknown>|null} */ (leadRow && typeof leadRow === "object" ? leadRow : null));
  const statR = augmented.sumR;
  const statCount = augmented.count;
  const statWr = augmented.winRate;
  const plU = augmented.sumU ? augmented.sumU : null;
  const officialWl = pickOfficialCopyWinsLosses(
    /** @type {Record<string, unknown>|null} */ (leadRow && typeof leadRow === "object" ? leadRow : null),
    statCount,
  );
  if (officialWl) {
    wins = officialWl.wins;
    losses = officialWl.losses;
  }
  const localHistoryCount = settled.length;
  const settledCountNote = buildCopySettledCountNote(statCount, localHistoryCount);

  const coverage = computeSigCoverageFromRows([...settled, ...open]);
  const window = buildSigWindowMeta(sigRange, coverage);

  const nightlyRows = [
    ...settled.map((h) => ({ ...h, settlement_state: "settled", pnl_kind: "settled" })),
    ...open.filter((h) => h.pnl_kind === "snapshot" && h.pnl_pct != null),
  ];

  const allRows = rows
    .map((c) => cardToHistoryRow(c, overlays[rowIdFromCard(c)] ?? null))
    .filter((r) => r.id);
  const openNotionalMeta = buildOpenNotionalMeta({
    open,
    history: settled,
    priorMonthRows: allRows,
  });

  return {
    stat: {
      name,
      count: statCount,
      win_rate: statWr,
      r: Math.round(statR * 100) / 100,
      pl: plU != null && Number.isFinite(plU) ? `${Math.round(plU * 10) / 10}U` : undefined,
      wins,
      losses,
      sourceTag: "实时带单",
      window,
      dedupe_note: dedupeNote,
      history_local_count: localHistoryCount,
      settled_count_note: settledCountNote,
    },
    history: settled,
    open,
    window,
    dedupe_note: dedupeNote,
    settled_count_note: settledCountNote,
    nightly_stats: nightlyMeta.snapshotAt
      ? {
          timezone: nightlyMeta.timezone || COPY_SNAPSHOT_TZ,
          snapshot_at: nightlyMeta.snapshotAt,
          rows: nightlyRows,
          unsettled_count: open.filter((h) => h.settlement_state === "unsettled").length,
        }
      : undefined,
    open_notional_meta: openNotionalMeta,
  };
}

/**
 * @param {unknown[]} cards
 * @param {Record<string, Record<string, unknown>>} overlays
 */
function collectBloggerNames(cards, leadNames) {
  const names = new Set();
  for (const c of cards || []) {
    const n = String(c?.author || "").trim();
    if (n) names.add(n);
    const lid = leadIdFromCard(c);
    if (lid && leadNames[lid]) names.add(leadNames[lid]);
  }
  return [...names];
}

/**
 * @param {{ ranges?: string[], nightlySnapshot?: boolean, snapshotAtMs?: number }} [opts]
 */
export async function syncBinanceCopySigLocal(opts = {}) {
  const ranges = opts.ranges?.length ? opts.ranges : [...BINANCE_COPY_SIG_RANGES];
  const nightlySnapshot = opts.nightlySnapshot === true;
  const snapshotAtMs = Number(opts.snapshotAtMs) > 0 ? Number(opts.snapshotAtMs) : Date.now();
  const base = String(
    config.operateConsoleBaseUrl || config.oiWebBaseUrl || "http://127.0.0.1:8787",
  ).replace(/\/$/, "");
  /** @type {Record<string, string>} */
  const leadNames = {};
  /** @type {Array<Record<string, unknown>>} */
  let configLeads = [];
  /** @type {Record<string, Record<string, unknown>>} */
  let lastByLead = {};
  /** @type {Record<string, Record<string, unknown>>} */
  let lastByLead7 = {};
  /** @type {Record<string, Record<string, unknown>>} */
  let lastByLead180 = {};
  try {
    const cfg = await fetchJson(base, "/api/signals/binance-copy/config", 12000);
    configLeads = Array.isArray(cfg?.config?.leads) ? cfg.config.leads : [];
    lastByLead = await fetchBinanceCopyByLead(base, "last_30d");
    if (!Object.keys(lastByLead).length) {
      lastByLead =
        cfg?.round_trip_summary?.by_lead && typeof cfg.round_trip_summary.by_lead === "object"
          ? cfg.round_trip_summary.by_lead
          : {};
    }
    try {
      lastByLead7 = await fetchBinanceCopyByLead(base, "last_7d");
    } catch (e) {
      log.warn(`Operate by_lead last_7d: ${/** @type {Error} */ (e).message}`);
    }
    try {
      lastByLead180 = await fetchBinanceCopyByLead(base, "last_180d");
    } catch (e) {
      log.warn(`Operate by_lead last_180d: ${/** @type {Error} */ (e).message}`);
    }
    for (const lead of configLeads) {
      if (lead?.id) leadNames[String(lead.id)] = String(lead.name || lead.id);
    }
  } catch (e) {
    log.warn(`币安带单配置读取失败: ${/** @type {Error} */ (e).message}`);
  }
  let bloggersDone = 0;
  /** @type {Record<string, string>} */
  const rankSyncedAt = {};
  const allNames = new Set();
  let nightlyOpenSnapshots = 0;

  /** @type {unknown[]} */
  let mergedPool = [];
  /** @type {unknown[]} */
  const poolChunks = [];
  for (const apiRange of ["last_180d", "last_90d", "last_30d", "last_7d"]) {
    try {
      const data = await fetchJson(
        base,
        `/api/signals/cards?limit=4000&merge=1&source_mode=binance_copy_trading&range=${encodeURIComponent(apiRange)}`,
        25000,
      );
      const items = Array.isArray(data?.items) ? data.items : [];
      if (items.length) poolChunks.push(items);
    } catch (e) {
      log.warn(`Operate cards ${apiRange}: ${/** @type {Error} */ (e).message}`);
    }
  }
  const localOperatePool = loadOperateCopyCardsFromLocalDb();
  if (!poolChunks.length && !localOperatePool.length) {
    throw new Error(`Operate 带单卡片不可用 (${base})，且本地 cards.db 为空`);
  }
  mergedPool = mergeCopyCardPools(...poolChunks, localOperatePool);
  await saveBinanceCopySigCardsPool({
    count: mergedPool.length,
    local_db_count: localOperatePool.length,
    merged_at: new Date().toISOString(),
    sources: poolChunks.length
      ? ["operate:last_180d/90d/30d/7d", "local:cards.db"]
      : ["local:cards.db"],
  });
  if (localOperatePool.length) {
    log.info(`币安带单合并池 · Operate ${poolChunks.reduce((n, p) => n + p.length, 0)} + 本地 ${localOperatePool.length} → ${mergedPool.length}`);
  } else {
    log.warn("币安带单同步未读到本地 cards.db，明细可能少于 DB");
  }

  for (const range of ranges) {
    const cards = filterCopyCardsBySigRange(mergedPool, range);
    const apiRange = RANGE_TO_API[range] || "last_30d";
    /** @type {Record<string, Record<string, unknown>>} */
    let byLead = {};
    let byLeadFetchAborted = false;
    try {
      if (range === "7") {
        byLead = await fetchBinanceCopyByLead(base, "last_7d");
        if (!Object.keys(byLead).length) byLead = lastByLead7;
      } else if (range === "30") {
        byLead = await fetchBinanceCopyByLead(base, "last_30d");
        if (!Object.keys(byLead).length) byLead = lastByLead;
        lastByLead = byLead;
      } else if (range === "180") {
        byLead = await fetchBinanceCopyByLead(base, "last_180d");
        if (!Object.keys(byLead).length) byLead = lastByLead180;
        lastByLead180 = byLead;
      } else {
        byLead = await fetchBinanceCopyByLead(base, "last_30d");
        if (!Object.keys(byLead).length) byLead = lastByLead;
      }
      try {
        const cfg = await fetchJson(base, "/api/signals/binance-copy/config", 12000);
        if (Array.isArray(cfg?.config?.leads) && cfg.config.leads.length) {
          configLeads = cfg.config.leads;
          for (const lead of configLeads) {
            if (lead?.id) leadNames[String(lead.id)] = String(lead.name || lead.id);
          }
        }
      } catch {
        /* config optional this pass */
      }
    } catch (e) {
      byLeadFetchAborted = true;
      if (range === "7") {
        byLead = lastByLead7;
        log.warn(`Operate by_lead ${apiRange} 中断，7 天不用 30 天汇总: ${/** @type {Error} */ (e).message}`);
      } else {
        byLead = lastByLead;
        log.warn(`Operate by_lead ${apiRange}: ${/** @type {Error} */ (e).message}`);
      }
    }
    if (range === "7" && Object.keys(byLead).length) lastByLead7 = byLead;
    for (const c of cards) {
      const lid = leadIdFromCard(c);
      if (lid && c?.author && !leadNames[lid]) leadNames[lid] = String(c.author);
    }

    /** @type {Record<string, Record<string, unknown>>} */
    let overlays = {};
    let nightlyStatsForRank = null;
    {
      const openOnly = cards.filter((c) => isCopySettlementOpen(c));
      const snap = await enrichCopyCardsOpenSnapshots(openOnly, {
        snapshotAtMs,
        fetchPrice: opts.fetchPrice,
      });
      overlays = snap.overlays;
      nightlyOpenSnapshots += snap.enriched;
    }
    if (nightlySnapshot) {
      const nightlyRows = cards
        .filter((c) => isCopySettlementOpen(c))
        .map((c) => cardToHistoryRow(c, overlays[rowIdFromCard(c)] ?? null))
        .filter((r) => r.pnl_kind === "snapshot" && r.pnl_pct != null);
      nightlyStatsForRank = {
        timezone: COPY_SNAPSHOT_TZ,
        snapshot_at: new Date(snapshotAtMs).toISOString(),
        open_with_snapshot: nightlyRows.length,
        rows: nightlyRows,
      };
    }

    let payload = buildRankPayload(cards, leadNames, {
      nightlyStats: nightlyStatsForRank ?? undefined,
      sigRange: range,
    });
    const enabledLeads = configLeads.filter((l) => l?.enabled !== false);
    payload = {
      ...payload,
      list: mergeEnabledCopyLeadsIntoRankList(payload.list, enabledLeads, byLead, leadNames, {
        sigRange: range,
        byLead30: lastByLead,
        byLeadFetchAborted: range === "7" && byLeadFetchAborted,
      }),
    };
    await saveBinanceCopySigRank(range, payload);
    rankSyncedAt[range] = new Date().toISOString();
    for (const row of payload.list) {
      if (row?.name) allNames.add(row.name);
    }
    log.info(`币安带单 rank/${range} · ${payload.list.length} 位带单员 · ${cards.length} 张卡`);
    const bloggerMeta = nightlySnapshot
      ? { snapshotAt: new Date(snapshotAtMs).toISOString(), timezone: COPY_SNAPSHOT_TZ }
      : {};
    const namesToSave = new Set(collectBloggerNames(cards, leadNames));
    for (const lead of enabledLeads) {
      const n = String(lead?.name ?? leadNames[String(lead.id ?? "")] ?? "").trim();
      if (n) namesToSave.add(n);
    }
    const syncedAt = new Date().toISOString();
    for (const name of namesToSave) {
      const lidForName = Object.keys(leadNames).find((k) => leadNames[k] === name);
      const leadSummary = lidForName && byLead ? byLead[lidForName] : null;
      const leadConfig = configLeads.find(
        (l) =>
          String(l?.name ?? "").trim() === name ||
          (lidForName && String(l?.id ?? "") === lidForName),
      );
      const bloggerLeadId = String(leadConfig?.id ?? lidForName ?? "").trim();
      const bloggerCards = mergeBloggerCopyCardsForRange(
        mergedPool,
        localOperatePool,
        bloggerLeadId,
        range,
        snapshotAtMs,
      );
      const authorCards = bloggerCards.filter((c) => cardBelongsToCopyBlogger(c, name, bloggerLeadId));
      const blogger = buildBloggerPayload(
        name,
        bloggerCards,
        /** @type {Record<string, unknown>|null} */ (leadSummary ?? null),
        overlays,
        bloggerMeta,
        { sigRange: range, leadId: bloggerLeadId },
      );
      blogger.profile = buildCopyLeadProfile({
        name,
        sigRange: range,
        cards: authorCards,
        history: blogger.history,
        open: blogger.open,
        stat: blogger.stat,
        leadRow: /** @type {Record<string, unknown>|null} */ (leadSummary ?? null),
        leadRow30: /** @type {Record<string, unknown>|null} */ (
          range === "all" ? lastByLead?.[lidForName ?? ""] ?? null : null
        ),
        leadConfig: leadConfig ? sanitizeCopyLeadConfig(leadConfig) : null,
        syncedAt,
        window: blogger.window,
        allCardsPool: mergedPool,
        bloggerLeadId,
      });
      await saveBinanceCopySigBlogger(name, range, blogger);
      try {
        const { persistBloggerDisplayCache } = await import("./kolvip-sig-blogger-display-persist.js");
        await persistBloggerDisplayCache(name, range, "binance_copy", blogger, syncedAt);
      } catch {
        /* optional */
      }
      bloggersDone += 1;
      allNames.add(name);
    }
  }

  await saveBinanceCopyLeadsIndex({
    operateBase: base,
    leads: configLeads.map((l) => sanitizeCopyLeadConfig(l)).filter(Boolean),
    by_lead: lastByLead,
    by_lead_7: lastByLead7,
    by_lead_180: lastByLead180,
    enabled_count: configLeads.filter((l) => l?.enabled !== false).length,
  });

  const meta = await saveBinanceCopySigMeta({
    source: "python-ai-operate",
    operateBase: base,
    lastSyncAt: new Date().toISOString(),
    ranges: rankSyncedAt,
    bloggerCount: allNames.size,
    bloggersDone,
    nightlySnapshot,
    nightlyOpenSnapshots: nightlySnapshot ? nightlyOpenSnapshots : undefined,
    note: nightlySnapshot
      ? "币安带单 · 夜间统计含未平「当时结算盈亏」快照（价幅 %）"
      : "币安带单 bapi · 开平配对回合（Console enrich）",
  });

  /** @type {Record<string, unknown>} */
  let cardsArchive = { skipped: true, reason: "not_run" };
  try {
    const { syncOperateCopyCardsToArchive } = await import("./binance-copy-cards-archive-sync.js");
    cardsArchive = await syncOperateCopyCardsToArchive(mergedPool, {});
  } catch (e) {
    log.warn(`带单卡归档 /cards: ${/** @type {Error} */ (e).message}`);
    cardsArchive = { ok: false, error: /** @type {Error} */ (e).message };
  }

  /** @type {Record<string, unknown>} */
  let copyLeadProfiles = { skipped: true };
  try {
    const { refreshCopyLeadProfilesCatalog } = await import("./copy-lead-profiles-store.js");
    const cat = await refreshCopyLeadProfilesCatalog();
    copyLeadProfiles = {
      ok: true,
      count: Array.isArray(cat.leads) ? cat.leads.length : 0,
      nextReviewAt: cat.nextReviewAt,
    };
  } catch (e) {
    log.warn(`带单员画像归档: ${/** @type {Error} */ (e).message}`);
    copyLeadProfiles = { ok: false, error: /** @type {Error} */ (e).message };
  }

  return {
    ok: true,
    ...meta,
    bloggerCount: allNames.size,
    bloggersDone,
    nightlyOpenSnapshots,
    cardsArchive,
    copyLeadProfiles,
  };
}

/**
 * 读盘 blogger 时：用 Operate 卡片重补缺失币种（不重算盈亏）。
 * @param {string} name
 * @param {Record<string, unknown>} detail
 * @param {unknown[]|null} [cards]
 */
export function enrichCopyBloggerMissingCoins(name, detail, cards = null) {
  if (!detail || typeof detail !== "object") return detail;
  const bloggerName = String(name || "").trim();
  const profile =
    detail.profile && typeof detail.profile === "object"
      ? /** @type {Record<string, unknown>} */ (detail.profile)
      : {};
  const bloggerLeadId = String(profile.lead_id ?? profile.leadId ?? "").trim();
  let pool = cards;
  if (!pool) {
    pool = loadOperateCopyCardsFromLocalDb().filter((c) =>
      cardBelongsToCopyBlogger(c, bloggerName, bloggerLeadId),
    );
  }
  if (!Array.isArray(pool) || !pool.length) return hydrateCopyBloggerTradeCoins(detail);
  /** @type {Map<string, { coin: string, symbol: string }>} */
  const byId = new Map();
  /** @type {Map<string, Record<string, unknown>>} */
  const pathMetricsById = new Map();
  for (const c of pool) {
    const row = cardToHistoryRow(c);
    if (!row.id) continue;
    const id = String(row.id);
    if (shortCoinLabel(row) !== "–") {
      byId.set(id, { coin: String(row.coin), symbol: String(row.symbol) });
    }
    if (row.mfe_pct != null) {
      pathMetricsById.set(id, {
        mfe_pct: row.mfe_pct,
        mae_pct: row.mae_pct,
        giveback_pct: row.giveback_pct,
        capture_ratio: row.capture_ratio,
        path_accurate: row.path_accurate,
        mfe_before_mae: row.mfe_before_mae,
        path_mfe_mae_basis: row.path_mfe_mae_basis,
      });
    }
  }
  const patchRow = (row) => {
    if (!row || typeof row !== "object") return row;
    const r = /** @type {Record<string, unknown>} */ (row);
    const id = String(r.id ?? "").trim();
    const pathHit = id ? pathMetricsById.get(id) : null;
    let next = r;
    if (shortCoinLabel(r) === "–") {
      const hit = id ? byId.get(id) : null;
      if (hit) next = { ...next, coin: hit.coin, symbol: hit.symbol };
      else next = ensureRowCoinFields(next);
    } else {
      next = ensureRowCoinFields(next);
    }
    if (pathHit && next.mfe_pct == null) {
      next = { ...next, ...pathHit };
    }
    return next;
  };
  const patchList = (list) => (Array.isArray(list) ? list.map(patchRow) : list);
  /** @type {Record<string, unknown>} */
  const out = { ...detail };
  out.open = patchList(/** @type {unknown} */ (out.open));
  out.history = patchList(/** @type {unknown} */ (out.history));
  const snaps = out.pnl_snapshots;
  if (snaps && typeof snaps === "object") {
    const s = /** @type {Record<string, unknown>} */ ({ ...snaps });
    if (s.latest && typeof s.latest === "object") {
      const latest = /** @type {Record<string, unknown>} */ ({ ...s.latest });
      latest.rows = patchList(latest.rows);
      s.latest = latest;
    }
    if (Array.isArray(s.history)) {
      s.history = s.history.map((ent) => {
        if (!ent || typeof ent !== "object") return ent;
        const e = /** @type {Record<string, unknown>} */ ({ ...ent });
        e.rows = patchList(e.rows);
        return e;
      });
    }
    out.pnl_snapshots = s;
  }
  return hydrateCopyBloggerTradeCoins(out);
}