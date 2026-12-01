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
} from "../lib/kolvipSigTimeFmt.js";
import { enrichBloggerDetailForDisplay } from "../lib/kolvipSigBloggerRows.js";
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
  /** @type {import('vue').Ref<'7'|'30'|'all'>} */
  const range = ref("30");
  const loading = ref(false);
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
  const realtimeSettling = ref(false);
  const realtimeSettleError = ref("");
  const realtimeSettledAt = ref(/** @type {string|null} */ (null));

  const rangeLabels = {
    7: "近 7 天",
    30: "近 30 天",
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

  const rankedList = computed(() => {
    const list = Array.isArray(rank.value?.list) ? rank.value.list : [];
    return list.filter((x) => x.ranked);
  });

  const moreList = computed(() => {
    const list = Array.isArray(rank.value?.list) ? rank.value.list : [];
    return list.filter((x) => !x.ranked).slice(0, 30);
  });

  const stat = computed(() => blogger.value?.stat || null);
  const history = computed(() => (Array.isArray(blogger.value?.history) ? blogger.value.history : []));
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

  const realtimeSettleStorageKey = computed(() =>
    bloggerRealtimeSettleStorageKey({
      name: selectedName.value,
      sigSource: selectedSigSource.value,
      range: range.value,
    }),
  );

  const openFloatingSummary = computed(() => {
    const rows = openList.value;
    const snap = pnlSnapshots.value?.latest;
    return computeOpenFloatingSummary(rows, {
      snapshotTotal: snap?.total_unrealized_pnl_pct,
      snapshotAt: snap?.snapshot_at,
      openCount: snap?.open_count,
    });
  });

  const openExitColumnLabel = computed(() => openTableExitColumnLabel(openList.value));

  const canRealtimeSettle = computed(() => {
    const rows = openList.value;
    return rows.some((r) => isOpenUnsettledRow(r) || String(r?.status ?? "") === "open");
  });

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
        blogger.value = { ...blogger.value, open: built.open };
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

  async function loadRank() {
    loading.value = true;
    error.value = "";
    try {
      const j = await fetchKolvipSigRank(range.value, sourcesQuery());
      if (!j?.ok) throw new Error(j?.error || "加载失败");
      rank.value = j;
      const list = Array.isArray(j.list) ? j.list : [];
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
      error.value = e instanceof Error ? e.message : String(e);
      rank.value = null;
    } finally {
      loading.value = false;
    }
  }

  async function loadBlogger() {
    if (!selectedName.value) {
      blogger.value = null;
      return;
    }
    try {
      const j = await fetchKolvipSigBlogger(
        selectedName.value,
        range.value,
        sourcesQuery(),
        selectedSigSource.value,
      );
      if (!j?.ok) throw new Error(j?.error || "加载博主失败");
      blogger.value = enrichBloggerDetailForDisplay(j);
      applyStoredRealtimeSettlement();
    } catch {
      blogger.value = null;
    }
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
      await loadRank();
      await loadBlogger();
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
    } finally {
      syncing.value = false;
    }
  }

  /** @param {string} name */
  /**
   * @param {string} name
   * @param {string} [sigSource]
   */
  function pickBlogger(name, sigSource = "") {
    const list = Array.isArray(rank.value?.list) ? rank.value.list : [];
    const resolved = resolveBloggerName(name, list);
    if (resolved) {
      const hit = list.find((x) => x.name === resolved);
      if (hit?.memberAccess === "hidden") {
        error.value = "非会员不可查看该博主（实时带单仅熬鹰）";
        return;
      }
      selectedName.value = resolved;
      selectedSigSource.value = sigSource || String(hit?.sigSource || "");
    }
  }

  async function toggleSource(key) {
    const nextOn = !sourceFlags.value[key];
    sourceFlags.value = { ...sourceFlags.value, [key]: nextOn };
    if (!sourceFlags.value.kolvip && !sourceFlags.value.copy && !sourceFlags.value.telegram) {
      sourceFlags.value = { ...sourceFlags.value, [key]: true };
    }
    persistSourceFlags();
    await loadRank();
    if (nextOn && key === "telegram") {
      try {
        await syncKolvipSigLocal({ sources: { kolvip: false, copy: false, telegram: true } });
        await loadMeta();
        await loadRank();
        await loadBlogger();
      } catch {
        /* GET 侧会自动现算；同步失败时保留已加载结果 */
      }
    }
  }

  /** 榜单行收益：Telegram 为累计 %，巨鲸/带单为 R */
  function fmtRankYield(row) {
    if (row?.sigSource === "telegram" || row?.sourceTag === "Telegram") {
      const pl = String(row?.pl ?? "").trim();
      if (pl && pl !== "–") return pl.startsWith("+") || pl.startsWith("-") ? pl : pl;
      const r = Number(row?.r);
      if (Number.isFinite(r)) return `${r > 0 ? "+" : ""}${Math.round(r * 10) / 10}%`;
      return "–";
    }
    return fmtR(row?.r);
  }

  function fmtR(r) {
    const n = Number(r);
    if (!Number.isFinite(n)) return "–";
    return `${n > 0 ? "+" : ""}${Math.round(n * 100) / 100}R`;
  }

  /** 巨鲸用 R；币安带单无 R 时回落盈亏% */
  function fmtRowYield(row) {
    const p = Number(row?.pnl_pct);
    const r = Number(row?.r);
    const openLike =
      String(row?.status ?? "") === "open" ||
      row?.pnl_kind === "snapshot" ||
      row?.settlement_state === "unsettled";
    if (
      Number.isFinite(p) &&
      Math.abs(p) > 0.0001 &&
      openLike &&
      (!Number.isFinite(r) || Math.abs(r) < 0.0001)
    ) {
      return `${p > 0 ? "+" : ""}${Math.round(p * 100) / 100}%`;
    }
    if (Number.isFinite(r) && !(Math.abs(r) < 0.0001 && Number.isFinite(p) && Math.abs(p) > 0.02)) {
      return fmtR(r);
    }
    if (Number.isFinite(p)) {
      const base = `${p > 0 ? "+" : ""}${Math.round(p * 100) / 100}%`;
      if (row?.pnl_kind === "snapshot" || row?.settlement_state === "unsettled") {
        return `${base}（当时结算盈亏·未平）`;
      }
      return base;
    }
    return "–";
  }

  /** @param {number|string|null|undefined} r */
  function rowYieldUp(row) {
    const p = Number(row?.pnl_pct);
    const r = Number(row?.r);
    if (Number.isFinite(p) && Math.abs(p) > 0.0001 && (!Number.isFinite(r) || Math.abs(r) < 0.0001)) {
      return p > 0.01;
    }
    if (Number.isFinite(r)) return r > 0;
    if (Number.isFinite(p)) return p > 0.01;
    return false;
  }

  function rowYieldDn(row) {
    const p = Number(row?.pnl_pct);
    const r = Number(row?.r);
    if (Number.isFinite(p) && Math.abs(p) > 0.0001 && (!Number.isFinite(r) || Math.abs(r) < 0.0001)) {
      return p < -0.01;
    }
    if (Number.isFinite(r)) return r < 0;
    if (Number.isFinite(p)) return p < -0.01;
    return false;
  }

  function sideLabel(s) {
    const raw = String(s ?? "").toLowerCase();
    if (raw === "mixed") return "多/空";
    if (raw === "long" || raw === "1" || raw === "buy") return "多";
    if (raw === "short" || raw === "-1" || raw === "sell") return "空";
    return Number(s) > 0 ? "多" : "空";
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
    const s = row?.side;
    const raw = String(s ?? "").toLowerCase();
    if (raw === "mixed") return true;
    if (raw === "long" || raw === "1" || raw === "buy") return true;
    if (raw === "short" || raw === "-1" || raw === "sell") return false;
    return Number(s) > 0;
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

  watch([range, selectedName, selectedSigSource], () => {
    reloadRealtimeSettlementMeta();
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
    openList,
    coverageMeta,
    pnlSnapshots,
    openFloatingSummary,
    openExitColumnLabel,
    realtimeSettling,
    realtimeSettleError,
    realtimeSettledAt,
    canRealtimeSettle,
    onRealtimeSettle,
    fmtRealtimeSettledAt,
    fmtOpenRowExitPrice,
    fmtRowYieldRealtime,
    isRealtimeLockedRow,
    loadRank,
    loadBlogger,
    loadMeta,
    onSync,
    pickBlogger,
    toggleSource,
    fmtRankYield,
    fmtR,
    fmtRowYield,
    rowYieldUp,
    rowYieldDn,
    sideLabel,
    rowCoin,
    rowSideUp,
    fmtOpenTime,
    fmtOpenTimeTitle,
    fmtCloseTime,
    fmtCloseTimeTitle,
    fmtPrice,
    fmtCoverageLine,
    rowKey,
    init,
  });
}