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
  enrichBloggerDetailForDisplay,
  formatBloggerEntryPx,
  formatBloggerYieldPct,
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
  const bloggerLoadedKey = ref("");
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

  const rankedList = computed(() => {
    const list = Array.isArray(rank.value?.list) ? rank.value.list : [];
    return list.filter((x) => x.ranked);
  });

  const moreList = computed(() => {
    const list = Array.isArray(rank.value?.list) ? rank.value.list : [];
    return list.filter((x) => !x.ranked).slice(0, 30);
  });

  const rankSwitching = computed(
    () => loading.value || (rankLoadedRange.value != null && rankLoadedRange.value !== range.value),
  );

  const bloggerSwitching = computed(() => {
    if (bloggerLoading.value) return true;
    if (!selectedName.value) return false;
    const key = bloggerRequestKey(
      selectedName.value,
      range.value,
      selectedSigSource.value,
      sourcesQuery(),
    );
    return Boolean(bloggerLoadedKey.value) && bloggerLoadedKey.value !== key;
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
      await loadBlogger();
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

  /** 榜单行补 total_pnl_pct（与右侧累计收益一致）；不依赖 rank 磁盘字段 */
  async function hydrateCopyRankYields(list, reqRange) {
    if (!sourceFlags.value.copy || !Array.isArray(list)) return list;
    const need = list.filter(
      (row) =>
        isCopyRankRow(row) &&
        (row.total_pnl_pct == null || !Number.isFinite(Number(row.total_pnl_pct))),
    );
    if (!need.length) return list;
    /** @type {Map<string, number>} */
    const byName = new Map();
    await Promise.all(
      need.map(async (row) => {
        const name = String(row?.name ?? "").trim();
        if (!name) return;
        try {
          const j = await fetchKolvipSigBlogger(name, reqRange, "copy", "binance_copy");
          const cum = j?.stat?.total_pnl_pct;
          if (cum != null && Number.isFinite(Number(cum))) byName.set(name, Number(cum));
        } catch {
          /* 非会员仅熬鹰等会 403 */
        }
      }),
    );
    if (!byName.size) return list;
    return list.map((row) => {
      const name = String(row?.name ?? "").trim();
      const cum = byName.get(name);
      return cum != null ? { ...row, total_pnl_pct: cum } : row;
    });
  }

  async function loadRank() {
    const gen = ++rankFetchGen;
    const reqRange = range.value;
    const reqSources = sourcesQuery();
    loading.value = true;
    error.value = "";
    try {
      const j = await fetchKolvipSigRank(reqRange, reqSources);
      if (gen !== rankFetchGen) return;
      if (!j?.ok) throw new Error(j?.error || "加载失败");
      if (String(j.range ?? reqRange) !== String(reqRange)) return;
      let list = Array.isArray(j.list) ? j.list : [];
      list = await hydrateCopyRankYields(list, reqRange);
      if (gen !== rankFetchGen) return;
      rank.value = { ...j, list };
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

  async function loadBlogger() {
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
      }
      return;
    }
    bloggerLoading.value = true;
    try {
      const j = await fetchKolvipSigBlogger(reqName, reqRange, reqSources, reqSigSource);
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
      blogger.value = enrichBloggerDetailForDisplay(j);
      bloggerLoadedKey.value = reqKey;
      applyStoredRealtimeSettlement();
    } catch {
      if (gen !== bloggerFetchGen) return;
      blogger.value = null;
      bloggerLoadedKey.value = "";
    } finally {
      if (gen === bloggerFetchGen) bloggerLoading.value = false;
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
      await loadRankAndDetail();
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
    const explicit = row?.total_pnl_pct ?? row?.pnl_pct_sum;
    if (explicit != null && Number.isFinite(Number(explicit))) return fmtPct(explicit);
    const pl = String(row?.pl ?? "").trim();
    if (pl && pl !== "–" && /%/.test(pl)) return pl;
    const isCopy =
      row?.sigSource === "binance_copy" ||
      row?.sourceTag === "实时带单" ||
      row?.sourceTag === "币安带单";
    if (isCopy) return "–";
    const r = Number(row?.r);
    if (Number.isFinite(r)) return fmtPct(r);
    return "–";
  }

  function fmtPct(p) {
    const n = Number(p);
    if (!Number.isFinite(n)) return "–";
    return `${n > 0 ? "+" : ""}${Math.round(n * 100) / 100}%`;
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

  function rowYieldUp(row) {
    const y = rowDisplayYieldPct(row);
    return y != null && Number.isFinite(y) && y > 0.01;
  }

  function rowYieldDn(row) {
    const y = rowDisplayYieldPct(row);
    return y != null && Number.isFinite(y) && y < -0.01;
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
    if (rankLoadedRange.value === range.value) void loadBlogger();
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
    bloggerSwitching,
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
    loadRankAndDetail,
    setRange,
    loadBlogger,
    loadMeta,
    onSync,
    pickBlogger,
    toggleSource,
    fmtRankYield,
    fmtR,
    fmtPct,
    fmtRowYield,
    fmtEntryPx,
    rowYieldUp,
    rowYieldDn,
    sideLabel,
    rowCoin,
    rowSideUp,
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