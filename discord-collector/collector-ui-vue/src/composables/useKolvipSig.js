import { ref, computed, watch, reactive } from "vue";
import {
  fetchKolvipSigBlogger,
  fetchKolvipSigMeta,
  fetchKolvipSigRank,
  fetchKolvipSigRealtimePrices,
  sigSourcesParam,
  syncKolvipSigLocal,
} from "../lib/kolvipSigApi.js";
import {
  formatKolvipSigCloseTime,
  formatKolvipSigOpenTime,
  formatKolvipSigTimeMs,
  parseKolvipSigTimeMs,
} from "../lib/kolvipSigTimeFmt.js";
import {
  computeHistoryYieldSummary,
  copyYieldStatOpts,
  enrichBloggerDetailForDisplay,
  enrichBloggerPayloadForClient,
  isCopyLeadDetail,
  formatBloggerEntryPx,
  formatBloggerExitPx,
  formatBloggerSideLabel,
  formatBloggerYieldPct,
  isBloggerSideLong,
  rowDisplayYieldPct,
} from "../lib/kolvipSigBloggerRows.js";
import {
  formatOpenNotionalDisplay,
  formatOpenNotionalMultiple,
} from "../lib/kolvipSigOpenNotional.js";
import {
  applyRealtimeSettlementToOpenRows,
  bloggerRealtimeSettleStorageKey,
  buildRealtimeSettlementState,
  collectOpenRowSymbols,
  computeOpenFloatingSummary,
  formatRealtimeSettledAtDisplay,
  isOpenUnsettledRow,
  isRealtimeLockedRow,
  loadRealtimeSettlementState,
  openTableExitColumnLabel,
  pruneRealtimeSettlementState,
  rowRealtimeSettlementPrice,
  saveRealtimeSettlementState,
} from "../lib/kolvipSigRealtimeSettle.js";

const LS_SOURCES = "kolvip.sig.sources.v1";
const LS_OPEN_NOTIONAL_MEAN = "kolvip.sig.openNotionalMean.v1";
/** 博主明细重算后的榜单 KPI（胜率/笔数/累计收益），刷新 show/rank 后仍与右侧明细一致 */
const LS_RANK_ROW_STAT = "kolvip.sig.rankRowStat.v2";

/** @returns {Record<string, { range: string, count?: number, win_rate?: number, total_pnl_pct?: number }>} */
function loadRankRowStatOverrides() {
  try {
    const raw = localStorage.getItem(LS_RANK_ROW_STAT);
    if (!raw) return {};
    const j = JSON.parse(raw);
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
}

/** @param {Record<string, { range: string, count?: number, win_rate?: number, total_pnl_pct?: number }>} map */
function saveRankRowStatOverrides(map) {
  try {
    localStorage.setItem(LS_RANK_ROW_STAT, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

function rankRowStatStorageKey(name, rng, sigSource) {
  return `${String(name || "").trim()}\0${String(rng || "")}\0${String(sigSource || "").trim()}`;
}

/** @param {string} name @param {string} sigSource @param {string} rng @param {Record<string, unknown>} stat */
function statPatchFromDetailStat(stat) {
  if (!stat || typeof stat !== "object") return null;
  const patch = /** @type {{ count?: number, win_rate?: number, total_pnl_pct?: number }} */ ({});
  if (stat.count != null && Number.isFinite(Number(stat.count))) patch.count = Number(stat.count);
  if (stat.win_rate != null && Number.isFinite(Number(stat.win_rate))) {
    patch.win_rate = Number(stat.win_rate);
  }
  const cum = stat.total_pnl_pct ?? stat.r;
  if (cum != null && Number.isFinite(Number(cum))) {
    const n = Number(cum);
    if (Math.abs(n) <= 50_000) patch.total_pnl_pct = n;
  }
  if (patch.count == null && patch.win_rate == null && patch.total_pnl_pct == null) return null;
  return patch;
}

/** @returns {Record<string, number>} */
function loadOpenNotionalMeanOverrides() {
  try {
    const raw = localStorage.getItem(LS_OPEN_NOTIONAL_MEAN);
    if (raw) {
      const j = JSON.parse(raw);
      return j && typeof j === "object" ? j : {};
    }
  } catch {
    /* ignore */
  }
  return {};
}

/** @param {string} name @param {string} sigSource */
function bloggerOpenNotionalKey(name, sigSource) {
  const src = String(sigSource || "_").trim() || "_";
  return `${src}::${String(name || "").trim()}`;
}

/** @returns {{ kolvip: boolean, copy: boolean, telegram: boolean }} */
function loadSourceFlags() {
  try {
    const raw = localStorage.getItem(LS_SOURCES);
    if (raw) {
      const j = JSON.parse(raw);
      return {
        kolvip: j.kolvip !== false,
        copy: j.copy !== false,
        telegram: j.telegram !== false,
      };
    }
  } catch {
    /* ignore */
  }
  return { kolvip: true, copy: true, telegram: true };
}

/** 去掉 Show 侧栏「名称（91.7%）」后缀，用于对上 kolvip 博主名 */
export function normalizeBloggerLabel(name) {
  return String(name ?? "")
    .trim()
    .replace(/（\s*[\d.]+%\s*）$/u, "")
    .trim();
}

/**
 * @param {string} label
 * @param {Array<{ name?: string }>} list
 */
export function resolveBloggerName(label, list) {
  const raw = normalizeBloggerLabel(label);
  if (!raw) return "";
  const names = list.map((x) => String(x.name ?? ""));
  if (names.includes(raw)) return raw;
  const low = raw.toLowerCase();
  const hit = names.find((n) => n.toLowerCase() === low);
  if (hit) return hit;
  return names.find((n) => n.includes(raw) || raw.includes(n)) || raw;
}

export function useKolvipSig() {
  /** @type {import('vue').Ref<'7'|'30'|'180'|'all'>} */
  const range = ref("30");
  const loading = ref(false);
  /** 已成功展示的榜单窗口（与 range 不一致时表示切换中或响应未到） */
  const rankLoadedRange = ref(/** @type {string|null} */ (null));
  const bloggerLoading = ref(false);
  const bloggerRevalidating = ref(false);
  const recomputeInFlight = ref(false);
  const bloggerDetailNote = ref("");
  const bloggerLoadedKey = ref("");
  /** @type {Map<string, Record<string, unknown>>} 切频道时保留已加载/已重算明细，避免回到空预览 */
  const bloggerDetailMemory = new Map();
  const BLOGGER_DETAIL_MEMORY_MAX = 24;

  function rememberBloggerDetail(key, payload) {
    if (!key || !payload || typeof payload !== "object" || payload._preview) return;
    bloggerDetailMemory.set(key, payload);
    if (bloggerDetailMemory.size <= BLOGGER_DETAIL_MEMORY_MAX) return;
    const drop = bloggerDetailMemory.keys().next().value;
    if (drop) bloggerDetailMemory.delete(drop);
  }
  let rankFetchGen = 0;
  let bloggerFetchGen = 0;
  const syncing = ref(false);
  const error = ref("");
  const meta = ref(/** @type {Record<string, unknown>|null} */ (null));
  /** @type {import('vue').Ref<Record<string, unknown>|null>} */
  const rank = ref(null);
  /** @type {import('vue').Ref<Record<string, unknown>|null>} */
  const blogger = ref(null);
  const selectedName = ref("");
  const selectedSigSource = ref("");
  const sourceFlags = ref(loadSourceFlags());
  const openNotionalMeanOverrides = ref(loadOpenNotionalMeanOverrides());
  const rankRowStatOverrides = ref(loadRankRowStatOverrides());
  const realtimeSettling = ref(false);
  const realtimeSettleError = ref("");
  const realtimeSettledAt = ref(/** @type {string|null} */ (null));

  const rangeLabels = {
    7: "近 7 天",
    30: "近 30 天",
    180: "近半年",
    all: "全部（本地）",
  };
  const sourceLabels = { kolvip: "巨鲸", copy: "实时带单", telegram: "Telegram" };

  function persistSourceFlags() {
    try {
      localStorage.setItem(LS_SOURCES, JSON.stringify(sourceFlags.value));
    } catch {
      /* ignore */
    }
  }

  function sourcesQuery() {
    return sigSourcesParam(sourceFlags.value);
  }

  const SEVEN_VIP_RANK_NAME = "Seven-加密貨幣社區-VIP";
  /** Seven VIP 明细 KPI，按窗口缓存。切到别的频道后榜单行仍用这份，避免退回错误的 rank 摘要。 */
  const sevenVipRankStat = ref(/** @type {{ range: string, count?: number, win_rate?: number, total_pnl_pct?: number } | null} */ (null));
  let sevenVipRankStatGen = 0;

  function rememberSevenVipRankStat(detail, rng) {
    if (!detail || typeof detail !== "object" || detail._preview) return;
    const stat = detail.stat && typeof detail.stat === "object" ? detail.stat : null;
    if (!stat) return;
    const next = { range: String(rng) };
    if (stat.count != null && Number.isFinite(Number(stat.count))) next.count = Number(stat.count);
    if (stat.win_rate != null && Number.isFinite(Number(stat.win_rate))) next.win_rate = Number(stat.win_rate);
    const cum = stat.total_pnl_pct ?? stat.r;
    if (cum != null && Number.isFinite(Number(cum))) next.total_pnl_pct = Number(cum);
    if (next.count == null && next.win_rate == null && next.total_pnl_pct == null) return;
    sevenVipRankStat.value = next;
    rememberRankRowStat(SEVEN_VIP_RANK_NAME, "telegram", rng, stat);
  }

  function rememberRankRowStat(name, sigSource, rng, stat) {
    const n = String(name ?? "").trim();
    if (!n) return;
    const patch = statPatchFromDetailStat(stat);
    if (!patch) return;
    const key = rankRowStatStorageKey(n, rng, sigSource);
    const next = { ...rankRowStatOverrides.value, [key]: { range: String(rng), ...patch } };
    const keys = Object.keys(next);
    if (keys.length > 120) {
      for (const drop of keys.slice(0, keys.length - 120)) delete next[drop];
    }
    rankRowStatOverrides.value = next;
    saveRankRowStatOverrides(next);
  }

  /** 刷新后从 localStorage 恢复榜单行 KPI（与曾重算的明细一致） */
  function overlayRememberedRankRowStat(row) {
    if (!row || typeof row !== "object") return row;
    const name = String(row.name ?? "").trim();
    if (!name) return row;
    const sigSource = String(row.sigSource ?? "");
    const key = rankRowStatStorageKey(name, range.value, sigSource);
    const mem = rankRowStatOverrides.value[key];
    if (!mem || mem.range !== String(range.value)) return row;
    const next = { ...row };
    if (mem.count != null && Number.isFinite(Number(mem.count))) next.count = Number(mem.count);
    if (mem.win_rate != null && Number.isFinite(Number(mem.win_rate))) {
      next.win_rate = Number(mem.win_rate);
    }
    if (mem.total_pnl_pct != null && Number.isFinite(Number(mem.total_pnl_pct))) {
      next.total_pnl_pct = Number(mem.total_pnl_pct);
    }
    return next;
  }

  function getRankRowStatOverride(name, sigSource, rng) {
    const key = rankRowStatStorageKey(String(name ?? "").trim(), rng, sigSource);
    const mem = rankRowStatOverrides.value[key];
    if (!mem || mem.range !== String(rng)) return null;
    return mem;
  }

  /**
   * 已重算并缓存的 KPI 不被榜单/后台 light 拉取的旧摘要覆盖。
   * @param {Record<string, unknown>} stat
   * @param {{ force?: boolean }} [opts]
   */
  function effectiveStatForRankRow(name, sigSource, rng, stat, opts = {}) {
    if (!stat || typeof stat !== "object") return stat;
    const mem = getRankRowStatOverride(name, sigSource, rng);
    if (!mem || opts.force) return stat;
    const merged = { ...stat };
    const w = Number(stat.wins);
    const l = Number(stat.losses);
    const localWl = Number.isFinite(w) && Number.isFinite(l) && w + l > 0 ? w + l : null;
    if (mem.count != null && Number.isFinite(Number(mem.count))) {
      const memCount = Number(mem.count);
      const statCount = Number(stat.count);
      const memStale =
        localWl != null &&
        memCount > localWl + 2 &&
        Number.isFinite(statCount) &&
        statCount <= localWl + 2;
      if (!memStale) merged.count = memCount;
    }
    if (mem.win_rate != null && Number.isFinite(Number(mem.win_rate))) {
      merged.win_rate = Number(mem.win_rate);
    }
    if (mem.total_pnl_pct != null && Number.isFinite(Number(mem.total_pnl_pct))) {
      const memCum = Number(mem.total_pnl_pct);
      const statCum = Number(stat.total_pnl_pct ?? stat.r);
      const detailEnriched =
        stat.total_pnl_pct != null ||
        String(stat.settle_basis_note ?? "").includes("累计收益");
      const memStale =
        detailEnriched &&
        Number.isFinite(statCum) &&
        memCum * statCum < 0 &&
        Math.abs(memCum - statCum) > 25;
      if (!memStale) merged.total_pnl_pct = memCum;
    }
    return merged;
  }

  /** 后台刷新若回退 KPI（常见 stale 缓存），保留内存中已 enrich 的明细 */
  function backgroundLoadWouldRegressRankKpi(curDetail, nextDetail) {
    if (!curDetail || curDetail._preview || !nextDetail) return false;
    const curStat = curDetail.stat && typeof curDetail.stat === "object" ? curDetail.stat : null;
    const newStat = nextDetail.stat && typeof nextDetail.stat === "object" ? nextDetail.stat : null;
    if (!curStat || !newStat) return false;
    const curCum = Number(curStat.total_pnl_pct ?? curStat.r);
    const newCum = Number(newStat.total_pnl_pct ?? newStat.r);
    if (!Number.isFinite(curCum) || !Number.isFinite(newCum)) return false;
    if (Math.abs(newCum - curCum) < 1) return false;
    const curH = Array.isArray(curDetail.history) ? curDetail.history.length : 0;
    const newH = Array.isArray(nextDetail.history) ? nextDetail.history.length : 0;
    if (newH > curH) return false;
    return Math.abs(newCum) + 1 < Math.abs(curCum) * 0.85;
  }

  async function loadSevenVipRankStat() {
    const reqRange = String(range.value);
    const gen = ++sevenVipRankStatGen;
    try {
      const j = await fetchKolvipSigBlogger(SEVEN_VIP_RANK_NAME, reqRange, "telegram", "telegram", {
        light: true,
        timePrices: "skip",
      });
      if (gen !== sevenVipRankStatGen || reqRange !== String(range.value)) return;
      if (!j?.ok) return;
      rememberSevenVipRankStat(j, reqRange);
    } catch {
      /* 榜单仍显示原摘要 */
    }
  }

  /** 当前选中博主：明细 KPI 胜率/笔数/累计收益覆盖榜单行（subtitle 与 kv-sig-yield 同明细）。 */
  function syncSelectedBloggerRankRow(row) {
    if (!row || typeof row !== "object") return row;
    const name = String(row.name ?? "");
    if (name !== String(selectedName.value ?? "")) return row;
    if (!bloggerDetailReady.value) return row;
    const stat = blogger.value?.stat;
    if (!stat || typeof stat !== "object") return row;
    const src = String(selectedSigSource.value ?? "");
    if (src && row.sigSource && String(row.sigSource) !== src) return row;
    const next = { ...row };
    if (stat.count != null && Number.isFinite(Number(stat.count))) next.count = Number(stat.count);
    if (stat.win_rate != null && Number.isFinite(Number(stat.win_rate))) {
      next.win_rate = Number(stat.win_rate);
    }
    const cum = stat.total_pnl_pct ?? stat.r;
    if (cum != null && Number.isFinite(Number(cum))) next.total_pnl_pct = Number(cum);
    return next;
  }

  function overlayRankListRow(row) {
    return syncSelectedBloggerRankRow(
      syncSelectedSevenRankRow(overlayRememberedRankRowStat(row)),
    );
  }

  /** Seven VIP 榜单行始终与该频道明细 KPI 使用同一套累计收益和胜率，不随当前选中频道切换。 */
  function syncSelectedSevenRankRow(row) {
    if (!row || typeof row !== "object") return row;
    const name = String(row.name ?? "");
    if (name !== SEVEN_VIP_RANK_NAME) return row;
    let stat = null;
    const selectedIsSeven = String(selectedName.value ?? "") === SEVEN_VIP_RANK_NAME;
    const detail = blogger.value;
    if (selectedIsSeven && detail && !detail._preview && detail.stat && typeof detail.stat === "object") {
      stat = detail.stat;
    } else if (sevenVipRankStat.value && sevenVipRankStat.value.range === String(range.value)) {
      stat = sevenVipRankStat.value;
    }
    if (!stat) return row;
    const next = { ...row };
    if (stat.count != null && Number.isFinite(Number(stat.count))) next.count = Number(stat.count);
    if (stat.win_rate != null && Number.isFinite(Number(stat.win_rate))) next.win_rate = Number(stat.win_rate);
    const cum = stat.total_pnl_pct ?? stat.r;
    if (cum != null && Number.isFinite(Number(cum))) next.total_pnl_pct = Number(cum);
    return next;
  }

  const rankedList = computed(() => {
    const list = Array.isArray(rank.value?.list) ? rank.value.list : [];
    return list
      .filter((x) => x.ranked)
      .map((x) => overlayRankListRow(x))
      .slice()
      .sort((a, b) => rankYieldSortKey(b) - rankYieldSortKey(a));
  });

  const moreList = computed(() => {
    const list = Array.isArray(rank.value?.list) ? rank.value.list : [];
    return list
      .filter((x) => !x.ranked)
      .map((x) => overlayRankListRow(x))
      .slice()
      .sort((a, b) => rankYieldSortKey(b) - rankYieldSortKey(a))
      .slice(0, 30);
  });

  function rankYieldSortKey(row) {
    const explicit = row?.total_pnl_pct ?? row?.pnl_pct_sum;
    const n = Number(explicit);
    if (Number.isFinite(n)) return n;
    return Number(row?.r) || -Infinity;
  }

  const rankSwitching = computed(
    () => loading.value || (rankLoadedRange.value != null && rankLoadedRange.value !== range.value),
  );

  function currentBloggerRequestKey() {
    return bloggerRequestKey(
      selectedName.value,
      range.value,
      selectedSigSource.value,
      sourcesQuery(),
    );
  }

  /** 当前选中博主的完整明细已就绪（非榜单摘要、key 已对齐） */
  const bloggerDetailReady = computed(() => {
    if (!selectedName.value) return false;
    const key = currentBloggerRequestKey();
    if (bloggerLoadedKey.value !== key) return false;
    if (blogger.value?._preview) return false;
    return Boolean(blogger.value);
  });

  const bloggerSwitching = computed(() => {
    if (!selectedName.value) return false;
    return !bloggerDetailReady.value;
  });

  const stat = computed(() => blogger.value?.stat || null);
  const history = computed(() => (Array.isArray(blogger.value?.history) ? blogger.value.history : []));
  const historyAnomalyOnly = ref(false);
  const historyAnomalyCount = computed(() =>
    history.value.filter((r) => r?.yield_anomaly).length,
  );
  const historyForTable = computed(() => {
    const list = history.value;
    if (!historyAnomalyOnly.value) return list;
    return list.filter((r) => r?.yield_anomaly);
  });
  const openList = computed(() => (Array.isArray(blogger.value?.open) ? blogger.value.open : []));
  const coverageMeta = computed(() => {
    const w = blogger.value?.window || blogger.value?.stat?.window || blogger.value?.profile?.window;
    return w && typeof w === "object" ? w : null;
  });
  const pnlSnapshots = computed(() =>
    blogger.value?.pnl_snapshots && typeof blogger.value.pnl_snapshots === "object"
      ? blogger.value.pnl_snapshots
      : null,
  );
  const openNotionalMeta = computed(() =>
    blogger.value?.open_notional_meta && typeof blogger.value.open_notional_meta === "object"
      ? blogger.value.open_notional_meta
      : null,
  );
  const defaultOpenNotionalMean = computed(() => {
    const meta = openNotionalMeta.value;
    const fromRows = Number(meta?.default_open_notional_u);
    if (Number.isFinite(fromRows) && fromRows > 0) return fromRows;
    const fromProfile = Number(meta?.profile_open_notional_u);
    if (Number.isFinite(fromProfile) && fromProfile > 0) return fromProfile;
    return null;
  });
  const openNotionalMeanSample = computed(
    () => Number(openNotionalMeta.value?.default_open_notional_sample) || 0,
  );
  const openNotionalMeanBasisLabel = computed(() =>
    String(openNotionalMeta.value?.default_open_notional_basis_label || "上月日历月").trim(),
  );
  const windowOpenNotionalTotalU = computed(() => {
    const n = Number(openNotionalMeta.value?.window_open_notional_total_u);
    return Number.isFinite(n) && n > 0 ? n : null;
  });
  const openNotionalWindowSample = computed(
    () => Number(openNotionalMeta.value?.window_open_notional_row_count) || 0,
  );
  const openNotionalTotalU = computed(() => windowOpenNotionalTotalU.value);
  const openNotionalAvgU = computed(() => defaultOpenNotionalMean.value);
  const openNotionalMeanKey = computed(() =>
    bloggerOpenNotionalKey(selectedName.value, selectedSigSource.value),
  );
  const openNotionalMeanIsOverride = computed(() => {
    const ov = Number(openNotionalMeanOverrides.value[openNotionalMeanKey.value]);
    return Number.isFinite(ov) && ov > 0;
  });
  const effectiveOpenNotionalMean = computed(() => {
    const ov = Number(openNotionalMeanOverrides.value[openNotionalMeanKey.value]);
    if (Number.isFinite(ov) && ov > 0) return ov;
    return defaultOpenNotionalMean.value;
  });

  /** @param {number|string|null|undefined} value */
  function setOpenNotionalMean(value) {
    if (!selectedName.value) return;
    const key = openNotionalMeanKey.value;
    const next = { ...openNotionalMeanOverrides.value };
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) next[key] = Math.round(n * 10) / 10;
    else delete next[key];
    openNotionalMeanOverrides.value = next;
    try {
      localStorage.setItem(LS_OPEN_NOTIONAL_MEAN, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }

  function resetOpenNotionalMean() {
    setOpenNotionalMean(null);
  }

  /** @param {Record<string, unknown>} row */
  function fmtOpenNotionalMultiple(row) {
    return formatOpenNotionalMultiple(row, effectiveOpenNotionalMean.value);
  }

  const realtimeSettleStorageKey = computed(() =>
    bloggerRealtimeSettleStorageKey({
      name: selectedName.value,
      sigSource: selectedSigSource.value,
      range: range.value,
    }),
  );

  const isCopyLead = computed(() =>
    isCopyLeadDetail(blogger.value, selectedSigSource.value),
  );

  const copyYieldOpts = computed(() =>
    copyYieldStatOpts(isCopyLead.value, effectiveOpenNotionalMean.value),
  );

  const openFloatingSummary = computed(() => {
    const rows = openList.value;
    const snap = pnlSnapshots.value?.latest;
    return computeOpenFloatingSummary(rows, {
      ...copyYieldOpts.value,
      snapshotTotal: snap?.total_unrealized_pnl_pct,
      snapshotAt: snap?.snapshot_at,
      openCount: snap?.open_count,
    });
  });

  const historyYieldSummary = computed(() =>
    computeHistoryYieldSummary(history.value, copyYieldOpts.value),
  );

  const openExitColumnLabel = computed(() => openTableExitColumnLabel(openList.value));

  const canRealtimeSettle = computed(() => openList.value.length > 0);

  function persistRealtimeSettlementState(state) {
    saveRealtimeSettlementState(realtimeSettleStorageKey.value, state);
    realtimeSettledAt.value =
      state?.settledAt && Object.keys(state.rows || {}).length ? String(state.settledAt) : null;
  }

  function reloadRealtimeSettlementMeta() {
    const state = loadRealtimeSettlementState(realtimeSettleStorageKey.value);
    realtimeSettledAt.value =
      state?.settledAt && state?.rows && Object.keys(state.rows).length
        ? String(state.settledAt)
        : null;
    return state;
  }

  function applyStoredRealtimeSettlement() {
    if (!blogger.value) return;
    let state = loadRealtimeSettlementState(realtimeSettleStorageKey.value);
    const openRaw = Array.isArray(blogger.value.open) ? blogger.value.open : [];
    if (state) {
      state = pruneRealtimeSettlementState(state, openRaw);
      if (state?.rows && Object.keys(state.rows).length) {
        persistRealtimeSettlementState(state);
      } else {
        persistRealtimeSettlementState(null);
        state = null;
      }
    } else {
      realtimeSettledAt.value = null;
    }
    const open = applyRealtimeSettlementToOpenRows(openRaw, state);
    blogger.value = { ...blogger.value, open };
    realtimeSettledAt.value =
      state?.settledAt && state?.rows && Object.keys(state.rows).length
        ? String(state.settledAt)
        : null;
  }

  async function onRealtimeSettle() {
    if (realtimeSettling.value || !canRealtimeSettle.value) return;
    const openRaw = openList.value;
    if (!openRaw.length) return;
    realtimeSettling.value = true;
    realtimeSettleError.value = "";
    try {
      const symbols = collectOpenRowSymbols(openRaw);
      const j = await fetchKolvipSigRealtimePrices(symbols);
      if (!j?.ok) throw new Error(j?.error || "现价获取失败");
      const prices = j.prices && typeof j.prices === "object" ? j.prices : {};
      const settledAtIso = new Date().toISOString();
      const built = buildRealtimeSettlementState(openRaw, prices, settledAtIso);
      const state = {
        version: 1,
        settledAt: built.settledAt,
        rows: built.rows,
      };
      persistRealtimeSettlementState(state);
      if (blogger.value) {
        const enriched = enrichBloggerDetailForDisplay({
          ...blogger.value,
          open: built.open,
        });
        blogger.value = enriched;
        rememberBloggerDetail(bloggerLoadedKey.value, enriched);
        syncRankRowFromBloggerDetail(enriched, selectedSigSource.value, { force: true });
      }
    } catch (e) {
      realtimeSettleError.value = e instanceof Error ? e.message : String(e);
    } finally {
      realtimeSettling.value = false;
    }
  }

  function fmtRealtimeSettledAt() {
    return formatRealtimeSettledAtDisplay(realtimeSettledAt.value);
  }

  function fmtOpenRowExitPrice(row) {
    const px = rowRealtimeSettlementPrice(row);
    if (px == null) return "–";
    return fmtPrice(px);
  }

  function fmtRowYieldRealtime(row) {
    if (!isRealtimeLockedRow(row)) return fmtRowYield(row);
    const p = Number(row?.pnl_pct);
    if (!Number.isFinite(p)) return "–";
    return `${p > 0 ? "+" : ""}${Math.round(p * 100) / 100}%`;
  }

  function bloggerRequestKey(name, r, sigSource, sources) {
    return `${name}\0${r}\0${sigSource}\0${sources}`;
  }

  /** @param {unknown[]} list @param {string} reqRange */
  function isCopyRankRow(row) {
    if (!row || typeof row !== "object") return false;
    const r = /** @type {Record<string, unknown>} */ (row);
    return (
      r.sigSource === "binance_copy" ||
      r.sourceTag === "实时带单" ||
      r.sourceTag === "币安带单"
    );
  }

  /** 榜单行累计 % 缺省或仍为官方 R 时后台拉 light 明细对齐 KPI */
  function copyRankYieldNeedsHydrate(row) {
    if (!isCopyRankRow(row)) return false;
    const t = row.total_pnl_pct;
    const r = Number(row.r);
    if (t == null || !Number.isFinite(Number(t))) return true;
    const tn = Number(t);
    if (tn === 0 && Number.isFinite(r) && Math.abs(r) > 0.01) return true;
    if (Number.isFinite(r) && Math.abs(tn - r) < 0.01) return true;
    return false;
  }

  /** 明细 KPI 回写榜单：胜率（subtitle）、累计收益（kv-sig-yield） */
  function patchRankRowFromDetailStat(name, sigSource, stat, opts = {}) {
    if (!rank.value?.list || !name || !stat || typeof stat !== "object") return;
    const rng = range.value;
    const effective = effectiveStatForRankRow(name, sigSource, rng, stat, opts);
    const cur = rank.value.list;
    let changed = false;
    const list = cur.map((row) => {
      if (String(row?.name ?? "") !== String(name)) return row;
      if (sigSource && row.sigSource && String(row.sigSource) !== String(sigSource)) return row;
      const next = { ...row };
      let rowChanged = false;
      if (effective.win_rate != null && Number.isFinite(Number(effective.win_rate))) {
        const wr = Number(effective.win_rate);
        if (Number(next.win_rate) !== wr) {
          next.win_rate = wr;
          rowChanged = true;
        }
      }
      if (effective.count != null && Number.isFinite(Number(effective.count))) {
        const c = Number(effective.count);
        if (Number(next.count) !== c) {
          next.count = c;
          rowChanged = true;
        }
      }
      const cum = effective.total_pnl_pct;
      if (cum != null && Number.isFinite(Number(cum))) {
        const t = Number(cum);
        if (Number(next.total_pnl_pct) !== t) {
          next.total_pnl_pct = t;
          rowChanged = true;
        }
      }
      if (!rowChanged) return row;
      changed = true;
      return next;
    });
    if (changed) rank.value = { ...rank.value, list };
    if (opts.force || !getRankRowStatOverride(name, sigSource, rng)) {
      rememberRankRowStat(name, sigSource, rng, effective);
    }
  }

  function syncRankRowFromBloggerDetail(payload, sigSource = "", opts = {}) {
    const name = String(payload?.stat?.name ?? selectedName.value ?? "").trim();
    const stat = payload?.stat;
    if (!name || !stat || typeof stat !== "object") return;
    const src = sigSource || String(stat.sigSource ?? selectedSigSource.value ?? "");
    patchRankRowFromDetailStat(name, src, stat, opts);
  }

  function scheduleHydrateCopyRankYields(list, reqRange, gen) {
    if (!sourceFlags.value.copy || !Array.isArray(list)) return;
    const need = list.some((row) => copyRankYieldNeedsHydrate(row));
    if (!need) return;
    void (async () => {
      /** @type {Map<string, { total_pnl_pct?: number, win_rate?: number, count?: number }>} */
      const byName = new Map();
      const targets = list.filter((row) => copyRankYieldNeedsHydrate(row));
      await Promise.all(
        targets.map(async (row) => {
          const name = String(row?.name ?? "").trim();
          if (!name || byName.has(name)) return;
          try {
            const j = await fetchKolvipSigBlogger(name, reqRange, "copy", "binance_copy", {
              light: true,
              timePrices: "skip",
            });
            const enriched = enrichBloggerPayloadForClient(j);
            const st = enriched?.stat;
            if (!st || typeof st !== "object") return;
            const patch = /** @type {{ total_pnl_pct?: number, win_rate?: number, count?: number }} */ ({});
            const cum = st.total_pnl_pct ?? st.r;
            if (cum != null && Number.isFinite(Number(cum))) patch.total_pnl_pct = Number(cum);
            if (st.win_rate != null && Number.isFinite(Number(st.win_rate))) {
              patch.win_rate = Number(st.win_rate);
            }
            if (st.count != null && Number.isFinite(Number(st.count))) patch.count = Number(st.count);
            if (Object.keys(patch).length) byName.set(name, patch);
          } catch {
            /* 非会员仅熬鹰等会 403 */
          }
        }),
      );
      if (gen !== rankFetchGen || !byName.size || !rank.value) return;
      const cur = Array.isArray(rank.value.list) ? rank.value.list : [];
      rank.value = {
        ...rank.value,
        list: cur.map((row) => {
          const name = String(row?.name ?? "").trim();
          const patch = byName.get(name);
          if (!patch) return row;
          const sigSource = String(row?.sigSource ?? "");
          if (getRankRowStatOverride(name, sigSource, reqRange)) return row;
          return { ...row, ...patch };
        }),
      };
    })();
  }

  /**
   * @param {{ refresh?: boolean }} [opts]
   */
  async function loadRank(opts = {}) {
    const gen = ++rankFetchGen;
    const reqRange = range.value;
    const reqSources = sourcesQuery();
    loading.value = true;
    error.value = "";
    try {
      const j = await fetchKolvipSigRank(reqRange, reqSources, { refresh: Boolean(opts.refresh) });
      if (gen !== rankFetchGen) return;
      if (!j?.ok) throw new Error(j?.error || "加载失败");
      if (String(j.range ?? reqRange) !== String(reqRange)) return;
      const list = Array.isArray(j.list) ? j.list : [];
      rank.value = { ...j, list };
      for (const row of list) {
        const name = String(row?.name ?? "").trim();
        if (!name) continue;
        const key = rankRowStatStorageKey(name, reqRange, String(row.sigSource ?? ""));
        const mem = rankRowStatOverrides.value[key];
        if (!mem || mem.range !== String(reqRange)) continue;
        patchRankRowFromDetailStat(name, String(row.sigSource ?? ""), mem);
      }
      scheduleHydrateCopyRankYields(list, reqRange, gen);
      void loadSevenVipRankStat();
      rankLoadedRange.value = reqRange;
      const ranked = list.filter((x) => x.ranked);
      const resolved = resolveBloggerName(selectedName.value, list);
      const pick = ranked[0] || list[0] || {};
      if (!resolved || !list.some((x) => x.name === resolved)) {
        selectedName.value = pick.name || "";
        selectedSigSource.value = String(pick.sigSource || "");
      } else {
        selectedName.value = resolved;
        const hit = list.find((x) => x.name === resolved);
        selectedSigSource.value = String(hit?.sigSource || "");
      }
    } catch (e) {
      if (gen !== rankFetchGen) return;
      error.value = e instanceof Error ? e.message : String(e);
      rank.value = null;
      rankLoadedRange.value = null;
    } finally {
      if (gen === rankFetchGen) loading.value = false;
    }
  }

  /** @param {Record<string, unknown>|undefined} row */
  function applyRankRowPreview(row) {
    if (!row || typeof row !== "object") return;
    blogger.value = {
      _preview: true,
      stat: {
        name: row.name,
        win_rate: row.win_rate,
        count: row.count,
        r: row.r,
        pl: row.pl,
        total_pnl_pct: row.total_pnl_pct ?? row.pnl_pct_sum,
      },
      history: [],
      open: [],
    };
    bloggerLoadedKey.value = "";
    bloggerDetailNote.value = "榜单摘要已显示，明细加载中…";
  }

  /**
   * @param {{ refresh?: boolean, background?: boolean }} [opts]
   */
  async function loadBlogger(opts = {}) {
    const gen = ++bloggerFetchGen;
    const reqName = selectedName.value;
    const reqRange = range.value;
    const reqSigSource = selectedSigSource.value;
    const reqSources = sourcesQuery();
    const reqKey = bloggerRequestKey(reqName, reqRange, reqSigSource, reqSources);
    if (!reqName) {
      if (gen === bloggerFetchGen) {
        blogger.value = null;
        bloggerLoadedKey.value = "";
        bloggerLoading.value = false;
        bloggerDetailNote.value = "";
      }
      return;
    }
    const hasPreview = Boolean(blogger.value?._preview);
    const keyMismatch = bloggerLoadedKey.value !== reqKey;
    if (opts.background) bloggerRevalidating.value = true;
    else if (keyMismatch || !hasPreview) bloggerLoading.value = true;
    try {
      const j = await fetchKolvipSigBlogger(reqName, reqRange, reqSources, reqSigSource, {
        light: true,
        timePrices: "skip",
        refresh: Boolean(opts.refresh),
      });
      if (gen !== bloggerFetchGen) return;
      if (!j?.ok) throw new Error(j?.error || "加载博主失败");
      if (
        reqName !== selectedName.value ||
        String(reqRange) !== String(range.value) ||
        reqSigSource !== selectedSigSource.value ||
        reqSources !== sourcesQuery()
      ) {
        return;
      }
      let next = enrichBloggerPayloadForClient(j);
      delete next._preview;
      if (opts.background && bloggerLoadedKey.value === reqKey && blogger.value) {
        const cur = blogger.value;
        const curH = Array.isArray(cur.history) ? cur.history.length : 0;
        const newH = Array.isArray(next.history) ? next.history.length : 0;
        const curMfe = (cur.history ?? []).some((r) => r?.mfe_pct != null);
        const newMfe = (next.history ?? []).some((r) => r?.mfe_pct != null);
        const localOverlay = Boolean(next.stat?.local_card_overlay);
        const shrinkOk =
          (reqSigSource === "telegram" || localOverlay) && newH > 0 && newH < curH;
        if (
          (!shrinkOk && newH < curH) ||
          (curMfe && !newMfe) ||
          (cur.time_prices_enriched && !next.time_prices_enriched) ||
          backgroundLoadWouldRegressRankKpi(cur, next)
        ) {
          return;
        }
      }
      blogger.value = next;
      bloggerLoadedKey.value = reqKey;
      rememberBloggerDetail(reqKey, next);
      syncRankRowFromBloggerDetail(next, reqSigSource, { force: Boolean(opts.refresh) });
      if (reqName === SEVEN_VIP_RANK_NAME) rememberSevenVipRankStat(next, reqRange);
      if (j.cacheStatus === "stale") {
        bloggerDetailNote.value =
          j.staleReason === "open_ttl"
            ? "未平仓超过 4 小时，已先展示缓存，后台重算中…"
            : "源数据有更新，已先展示缓存，后台重算中…";
        if (!opts.refresh) void loadBlogger({ refresh: true, background: true });
      } else if (opts.refresh) {
        bloggerDetailNote.value = "已按最新数据重算";
      } else {
        bloggerDetailNote.value = "";
      }
      applyStoredRealtimeSettlement();
    } catch {
      if (gen !== bloggerFetchGen) return;
      if (!blogger.value?._preview) {
        blogger.value = null;
        bloggerLoadedKey.value = "";
      }
    } finally {
      if (gen === bloggerFetchGen) {
        bloggerLoading.value = false;
        bloggerRevalidating.value = false;
      }
    }
  }

  async function onRecomputeDetail() {
    ++bloggerFetchGen;
    recomputeInFlight.value = true;
    const reqSigSource = selectedSigSource.value;
    bloggerDetailNote.value =
      reqSigSource === "telegram" || reqSigSource === "binance_copy"
        ? "正在补价/MFE（最近约 20 笔，约 30s）…"
        : "正在按 K 线重算明细…";
    bloggerRevalidating.value = true;
    try {
      const reqName = selectedName.value;
      const reqRange = range.value;
      const reqSources = sourcesQuery();
      const j = await fetchKolvipSigBlogger(reqName, reqRange, reqSources, reqSigSource, {
        light: true,
        timePrices: "full",
        refresh: reqSigSource === "binance_copy",
      });
      if (!j?.ok) throw new Error(j?.error || "重算失败");
      const next = enrichBloggerPayloadForClient(j);
      const doneKey = bloggerRequestKey(reqName, reqRange, reqSigSource, reqSources);
      blogger.value = next;
      bloggerLoadedKey.value = doneKey;
      rememberBloggerDetail(doneKey, next);
      syncRankRowFromBloggerDetail(next, reqSigSource, { force: true });
      if (reqName === SEVEN_VIP_RANK_NAME) rememberSevenVipRankStat(next, reqRange);
      const nAnom = Array.isArray(next.history)
        ? next.history.filter((r) => r?.yield_anomaly).length
        : 0;
      const copyLead = reqSigSource === "binance_copy";
      bloggerDetailNote.value = copyLead
        ? "已刷新：收益用 Operate ROE；开平仓价按 K 线时刻补全（仅展示）"
        : nAnom > 0
          ? `已按 K 线重算；${nAnom} 笔仍标为异常（不计入累计收益）`
          : "已按 K 线重算明细";
      applyStoredRealtimeSettlement();
    } catch (e) {
      bloggerDetailNote.value = e instanceof Error ? e.message : String(e);
    } finally {
      recomputeInFlight.value = false;
      bloggerRevalidating.value = false;
    }
  }

  /** 榜单窗口切换：先榜单再明细，避免明细仍停留在上一窗口 */
  async function loadRankAndDetail() {
    await loadRank();
    await loadBlogger();
  }

  /**
   * @param {'7'|'30'|'180'|'all'} key
   */
  async function setRange(key) {
    range.value = key;
    await loadRankAndDetail();
  }

  function fmtOpenNotionalAmount(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return "–";
    if (v >= 1_000_000) return `${(Math.round((v / 1_000_000) * 100) / 100).toLocaleString("en-US")}M`;
    if (v >= 10_000) return `${Math.round(v).toLocaleString("en-US")} USDT`;
    return `${Math.round(v * 10) / 10} USDT`;
  }

  /** @param {Record<string, unknown>} row */
  function fmtOpenNotionalU(row) {
    return formatOpenNotionalDisplay(row);
  }

  async function loadMeta() {
    try {
      meta.value = await fetchKolvipSigMeta();
    } catch {
      meta.value = null;
    }
  }

  async function onSync() {
    syncing.value = true;
    error.value = "";
    try {
      const j = await syncKolvipSigLocal({ sources: { ...sourceFlags.value } });
      if (j?.ok === false) throw new Error(j.error || "同步失败");
      await loadMeta();
      await loadRank({ refresh: true });
      await loadBlogger({ refresh: true });
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      syncing.value = false;
    }
  }

  function pickBlogger(name, sigSource = "") {
    const list = Array.isArray(rank.value?.list) ? rank.value.list : [];
    const resolved = resolveBloggerName(name, list);
    if (resolved) {
      const hit = list.find((x) => x.name === resolved);
      if (hit?.memberAccess === "hidden") {
        error.value = "非会员不可查看该博主（实时带单仅熬鹰）";
        return;
      }
      const nextSource = sigSource || String(hit?.sigSource || "");
      const nextKey = bloggerRequestKey(
        resolved,
        range.value,
        nextSource,
        sourcesQuery(),
      );
      historyAnomalyOnly.value = false;
      selectedName.value = resolved;
      selectedSigSource.value = nextSource;
      const remembered = bloggerDetailMemory.get(nextKey);
      if (remembered) {
        let fromMem = enrichBloggerPayloadForClient(remembered);
        if (fromMem.stat && typeof fromMem.stat === "object") {
          const eff = effectiveStatForRankRow(
            resolved,
            nextSource,
            range.value,
            fromMem.stat,
            {},
          );
          if (eff !== fromMem.stat) fromMem = { ...fromMem, stat: { ...fromMem.stat, ...eff } };
        }
        blogger.value = fromMem;
        bloggerLoadedKey.value = nextKey;
        bloggerLoading.value = false;
        bloggerDetailNote.value = "";
        applyStoredRealtimeSettlement();
        syncRankRowFromBloggerDetail(fromMem, nextSource);
        void loadBlogger({ background: true });
        return;
      }
      if (bloggerLoadedKey.value !== nextKey) bloggerLoading.value = true;
      applyRankRowPreview(overlayRankListRow(hit ?? {}));
    }
  }

  async function toggleSource(key) {
    const nextOn = !sourceFlags.value[key];
    sourceFlags.value = { ...sourceFlags.value, [key]: nextOn };
    if (!sourceFlags.value.kolvip && !sourceFlags.value.copy && !sourceFlags.value.telegram) {
      sourceFlags.value = { ...sourceFlags.value, [key]: true };
    }
    persistSourceFlags();
    await loadRankAndDetail();
    if (nextOn && key === "telegram") {
      try {
        await syncKolvipSigLocal({ sources: { kolvip: false, copy: false, telegram: true } });
        await loadMeta();
        await loadRankAndDetail();
      } catch {
        /* GET 侧会自动现算；同步失败时保留已加载结果 */
      }
    }
  }

  /** 榜单行末尾 %：与明细 KPI「累计收益」同口径（total_pnl_pct），勿把累计 R 当 % */
  function fmtRankYield(row) {
    const isCopy =
      row?.sigSource === "binance_copy" ||
      row?.sourceTag === "实时带单" ||
      row?.sourceTag === "币安带单";
    const explicit = row?.total_pnl_pct ?? row?.pnl_pct_sum;
    const t = Number(explicit);
    const r = Number(row?.r);
    if (explicit != null && Number.isFinite(t)) return fmtPct(t);
    if (isCopy && Number.isFinite(r) && (!Number.isFinite(t) || (t === 0 && Math.abs(r) > 0.01))) {
      return fmtPct(r);
    }
    const pl = String(row?.pl ?? "").trim();
    if (pl && pl !== "–" && /%/.test(pl)) return pl;
    if (isCopy) return "–";
    if (Number.isFinite(r)) return fmtPct(r);
    return "–";
  }

  function fmtPct(p) {
    const n = Number(p);
    if (!Number.isFinite(n)) return "–";
    return `${n > 0 ? "+" : ""}${Math.round(n * 100) / 100}%`;
  }

  /** @param {Record<string, unknown>} row */
  function fmtRankSubtitle(row) {
    const count = row?.count ?? 0;
    const wr = row?.win_rate;
    const hasWr = wr != null && Number.isFinite(Number(wr));
  const parts = [`${count} 单`];
    if (hasWr) parts.push(`胜率 ${wr}%`);
    return parts.join(" · ");
  }

  /** @param {Record<string, unknown>} row */
  function rankYieldTone(row) {
    const isCopy =
      row?.sigSource === "binance_copy" ||
      row?.sourceTag === "实时带单" ||
      row?.sourceTag === "币安带单";
    const explicit = row?.total_pnl_pct ?? row?.pnl_pct_sum;
    let n = Number(explicit);
    const r = Number(row?.r);
    if (isCopy && Number.isFinite(r) && (!Number.isFinite(n) || (n === 0 && Math.abs(r) > 0.01))) {
      n = r;
    }
    if (Number.isFinite(n)) return n >= 0 ? "up" : "dn";
    if (Number.isFinite(r)) return r >= 0 ? "up" : "dn";
    return "muted";
  }

  /** @deprecated 榜单等仍可能含 R 源字段；博主明细请用 fmtPct / fmtRowYield */
  function fmtR(r) {
    return fmtPct(r);
  }

  /** 价格振幅 %（统一口径，不用 R） */
  function fmtRowYield(row) {
    return formatBloggerYieldPct(row);
  }

  /** @param {Record<string, unknown>} row */
  function fmtEntryPx(row) {
    return formatBloggerEntryPx(row, fmtPrice);
  }
  function fmtExitPx(row) {
    return formatBloggerExitPx(row, fmtPrice);
  }

  function rowYieldUp(row) {
    const y = rowDisplayYieldPct(row);
    return y != null && Number.isFinite(y) && y > 0.01;
  }

  function rowYieldDn(row) {
    const y = rowDisplayYieldPct(row);
    return y != null && Number.isFinite(y) && y < -0.01;
  }

  function sideLabel(rowOrSide) {
    if (rowOrSide && typeof rowOrSide === "object") {
      const disp = rowOrSide.side_display;
      if (disp != null && String(disp).trim()) return String(disp).trim();
      return formatBloggerSideLabel(rowOrSide.side);
    }
    return formatBloggerSideLabel(rowOrSide);
  }

  /** @param {{ coin?: string, symbol?: string, pair?: string, instId?: string }} row */
  function rowCoin(row) {
    const raw = String(row?.coin ?? row?.symbol ?? row?.pair ?? row?.instId ?? "").trim();
    if (!raw) return "–";
    const short = raw
      .replace(/USDT.*$/i, "")
      .replace(/USD$/i, "")
      .replace(/永续.*$/u, "")
      .replace(/-SWAP$/i, "")
      .trim();
    return short || raw;
  }

  /** @param {{ side?: unknown }} row */
  function rowSideUp(row) {
    return isBloggerSideLong(row?.side);
  }

  /** 5m 路径上 MFE 先于 MAE 触阈 — MFE 单元格浅绿 */
  function rowMfeBeforeMae(row) {
    return row?.mfe_before_mae === true;
  }

  /** 5m 路径上 MAE 先于 MFE 触阈 — MAE 单元格浅绿 */
  function rowMaeBeforeMfe(row) {
    return row?.mfe_before_mae === false;
  }

  /** @param {{ entry_time?: number, call_time?: number, at?: string }} row */
  function fmtPrice(px) {
    const n = Number(px);
    if (!Number.isFinite(n) || n <= 0) return "–";
    if (n >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
    if (n >= 1) return String(Math.round(n * 1000) / 1000);
    return String(Math.round(n * 1e6) / 1e6);
  }

  function fmtCoverageLine() {
    const w = coverageMeta.value;
    if (!w) return "";
    const from = fmtOpenTime({ at: w.coverage_from });
    const to = fmtOpenTime({ at: w.coverage_to });
    const label = String(w.label || rangeLabels[range.value] || "");
    if (from === "–" && to === "–") {
      return `${label} · 暂无可解析的开平时间`;
    }
    const days = w.coverage_days != null ? `（约 ${w.coverage_days} 天）` : "";
    const note =
      w.local_all || range.value === "all"
        ? "「全部」= 本地 Operate + cards.db 已同步回合，非官方 180 天接口"
        : "";
    return `覆盖 ${from} ～ ${to}${days} · ${label}${note ? ` · ${note}` : ""}`;
  }

  /** @param {{ close_time?: string, at?: string }} row */
  function fmtCloseTime(row) {
    return formatKolvipSigCloseTime(row).display;
  }

  function fmtCloseTimeTitle(row) {
    return formatKolvipSigCloseTime(row).title;
  }

  function rowKey(row) {
    const id = String(row?.id ?? "").trim();
    if (id) return id;
    return `${row?.coin || ""}-${row?.open_time || ""}-${row?.entry_px || ""}`;
  }

  function fmtOpenTime(row) {
    return formatKolvipSigOpenTime(row).display;
  }

  function fmtOpenTimeTitle(row) {
    return formatKolvipSigOpenTime(row).title;
  }

  /** 快照时间（ISO），不与行内 id/时间字段混用 */
  function fmtSnapshotAt(raw) {
    const ms = parseKolvipSigTimeMs(raw);
    if (!Number.isFinite(ms)) return "–";
    return formatKolvipSigTimeMs(ms, { withSeconds: false });
  }

  function fmtSnapshotAtTitle(raw) {
    const ms = parseKolvipSigTimeMs(raw);
    if (!Number.isFinite(ms)) return "";
    const s = String(raw ?? "").trim();
    return s && /[Tt]/.test(s) ? s : new Date(ms).toISOString();
  }

  watch([selectedName, selectedSigSource], () => {
    reloadRealtimeSettlementMeta();
    if (recomputeInFlight.value) return;
    if (rankLoadedRange.value !== range.value) return;
    const key = currentBloggerRequestKey();
    const histLen = Array.isArray(blogger.value?.history) ? blogger.value.history.length : 0;
    if (
      bloggerLoadedKey.value === key &&
      blogger.value &&
      !blogger.value._preview &&
      histLen > 0
    ) {
      void loadBlogger({ background: true });
      return;
    }
    void loadBlogger();
  });

  async function init() {
    reloadRealtimeSettlementMeta();
    await loadMeta();
    await loadRank();
    await loadBlogger();
  }

  return reactive({
    range,
    loading,
    rankLoadedRange,
    rankSwitching,
    bloggerLoading,
    bloggerRevalidating,
    bloggerDetailNote,
    bloggerSwitching,
    bloggerDetailReady,
    syncing,
    error,
    meta,
    rank,
    blogger,
    selectedName,
    selectedSigSource,
    sourceFlags,
    sourceLabels,
    rangeLabels,
    rankedList,
    moreList,
    stat,
    history,
    historyForTable,
    historyAnomalyOnly,
    historyAnomalyCount,
    openList,
    coverageMeta,
    pnlSnapshots,
    openNotionalMeta,
    defaultOpenNotionalMean,
    openNotionalMeanSample,
    openNotionalMeanBasisLabel,
    windowOpenNotionalTotalU,
    openNotionalWindowSample,
    openNotionalTotalU,
    openNotionalAvgU,
    effectiveOpenNotionalMean,
    openNotionalMeanIsOverride,
    fmtOpenNotionalAmount,
    fmtOpenNotionalU,
    setOpenNotionalMean,
    resetOpenNotionalMean,
    fmtOpenNotionalMultiple,
    openFloatingSummary,
    historyYieldSummary,
    openExitColumnLabel,
    realtimeSettling,
    realtimeSettleError,
    realtimeSettledAt,
    canRealtimeSettle,
    isCopyLead,
    onRealtimeSettle,
    fmtRealtimeSettledAt,
    fmtOpenRowExitPrice,
    fmtRowYieldRealtime,
    isRealtimeLockedRow,
    loadRank,
    loadRankAndDetail,
    setRange,
    loadBlogger,
    loadMeta,
    onSync,
    onRecomputeDetail,
    pickBlogger,
    toggleSource,
    fmtRankYield,
    fmtRankSubtitle,
    rankYieldTone,
    fmtR,
    fmtPct,
    fmtRowYield,
    fmtEntryPx,
    fmtExitPx,
    rowYieldUp,
    rowYieldDn,
    sideLabel,
    rowCoin,
    rowSideUp,
    rowMfeBeforeMae,
    rowMaeBeforeMfe,
    fmtOpenTime,
    fmtOpenTimeTitle,
    fmtSnapshotAt,
    fmtSnapshotAtTitle,
    fmtCloseTime,
    fmtCloseTimeTitle,
    fmtPrice,
    fmtCoverageLine,
    rowKey,
    init,
  });
}