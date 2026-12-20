import { ref, computed, reactive } from "vue";
import marketingPayload from "../lib/marketingDetailPreviewAlpha2026.json";
import {
  formatKolvipSigCloseTime,
  formatKolvipSigOpenTime,
  formatKolvipSigTimeMs,
  parseKolvipSigTimeMs,
} from "../lib/kolvipSigTimeFmt.js";
import {
  computeHistoryYieldSummary,
  copyYieldStatOpts,
  enrichBloggerPayloadForClient,
  formatBloggerEntryPx,
  formatBloggerExitPx,
  formatBloggerSideLabel,
  formatBloggerYieldPct,
  isBloggerSideLong,
  isCopyLeadDetail,
  rowDisplayYieldPct,
} from "../lib/kolvipSigBloggerRows.js";
import {
  formatOpenNotionalDisplay,
  formatOpenNotionalMultiple,
} from "../lib/kolvipSigOpenNotional.js";
import {
  computeOpenFloatingSummary,
  formatRealtimeSettledAtDisplay,
  isRealtimeLockedRow,
  openTableExitColumnLabel,
  rowRealtimeSettlementPrice,
} from "../lib/kolvipSigRealtimeSettle.js";

const rangeLabels = {
  "7": "近 7 天",
  "30": "近 30 天",
  "180": "近 180 天",
  all: "全部",
};

let singleton = null;

/** 营销快照：与 useKolvipSig 同一套字段/格式化，数据来自固化 JSON */
export function useKolvipSigMarketingFrozen() {
  if (singleton) return singleton;

  const blogger = ref(
    enrichBloggerPayloadForClient({
      ok: true,
      ...marketingPayload,
    }),
  );

  const range = ref(String(marketingPayload.range || "30"));
  const selectedName = ref(String(marketingPayload.name || "Alpha猎手2026"));
  const selectedSigSource = ref(String(marketingPayload.sigSource || "binance_copy"));
  const historyAnomalyOnly = ref(false);
  const bloggerDetailNote = ref("");
  const bloggerSwitching = ref(false);
  const bloggerLoading = ref(false);
  const bloggerRevalidating = ref(false);
  const realtimeSettling = ref(false);
  const realtimeSettleError = ref("");
  const realtimeSettledAt = ref(null);

  const stat = computed(() => blogger.value?.stat || null);
  const history = computed(() =>
    Array.isArray(blogger.value?.history) ? blogger.value.history : [],
  );
  const historyAnomalyCount = computed(() =>
    history.value.filter((r) => r?.yield_anomaly).length,
  );
  const historyForTable = computed(() => {
    const list = history.value;
    if (!historyAnomalyOnly.value) return list;
    return list.filter((r) => r?.yield_anomaly);
  });
  const openList = computed(() =>
    Array.isArray(blogger.value?.open) ? blogger.value.open : [],
  );
  const coverageMeta = computed(() => {
    const w = blogger.value?.window || blogger.value?.stat?.window;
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
  const openNotionalTotalU = computed(() => windowOpenNotionalTotalU.value);
  const openNotionalAvgU = computed(() => defaultOpenNotionalMean.value);
  const openNotionalMeanIsOverride = computed(() => false);
  const effectiveOpenNotionalMean = computed(() => defaultOpenNotionalMean.value);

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
  const canRealtimeSettle = computed(() => true);

  function fmtOpenNotionalAmount(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return "–";
    if (v >= 1_000_000) {
      return `${(Math.round((v / 1_000_000) * 100) / 100).toLocaleString("en-US")}M`;
    }
    if (v >= 10_000) return `${Math.round(v).toLocaleString("en-US")} USDT`;
    return `${Math.round(v * 10) / 10} USDT`;
  }

  function fmtOpenNotionalU(row) {
    return formatOpenNotionalDisplay(row);
  }

  function fmtOpenNotionalMultiple(row) {
    return formatOpenNotionalMultiple(row, effectiveOpenNotionalMean.value);
  }

  function fmtPct(p) {
    const n = Number(p);
    if (!Number.isFinite(n)) return "–";
    return `${n > 0 ? "+" : ""}${Math.round(n * 100) / 100}%`;
  }

  function fmtRowYield(row) {
    return formatBloggerYieldPct(row);
  }

  function fmtPrice(px) {
    const n = Number(px);
    if (!Number.isFinite(n) || n <= 0) return "–";
    if (n >= 1000) return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
    if (n >= 1) return String(Math.round(n * 1000) / 1000);
    return String(Math.round(n * 1e6) / 1e6);
  }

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

  function rowSideUp(row) {
    return isBloggerSideLong(row?.side);
  }

  function rowMfeBeforeMae(row) {
    return row?.mfe_before_mae === true;
  }

  function rowMaeBeforeMfe(row) {
    return row?.mfe_before_mae === false;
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
    return `覆盖 ${from} ～ ${to}${days} · ${label}`;
  }

  function fmtOpenTime(row) {
    return formatKolvipSigOpenTime(row).display;
  }

  function fmtOpenTimeTitle(row) {
    return formatKolvipSigOpenTime(row).title;
  }

  function fmtCloseTime(row) {
    return formatKolvipSigCloseTime(row).display;
  }

  function fmtCloseTimeTitle(row) {
    return formatKolvipSigCloseTime(row).title;
  }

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

  function rowKey(row) {
    const id = String(row?.id ?? "").trim();
    if (id) return id;
    return `${row?.coin || ""}-${row?.open_time || ""}-${row?.entry_px || ""}`;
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

  function noop() {}

  singleton = reactive({
    range,
    rangeLabels,
    selectedName,
    selectedSigSource,
    bloggerSwitching,
    bloggerLoading,
    bloggerRevalidating,
    bloggerDetailNote,
    stat,
    history,
    historyForTable,
    historyAnomalyOnly,
    historyAnomalyCount,
    openList,
    openFloatingSummary,
    historyYieldSummary,
    openExitColumnLabel,
    windowOpenNotionalTotalU,
    openNotionalMeanSample,
    openNotionalMeanBasisLabel,
    defaultOpenNotionalMean,
    effectiveOpenNotionalMean,
    openNotionalMeanIsOverride,
    openNotionalTotalU,
    openNotionalAvgU,
    isCopyLead,
    canRealtimeSettle,
    realtimeSettling,
    realtimeSettleError,
    realtimeSettledAt,
    fmtOpenNotionalAmount,
    fmtOpenNotionalU,
    fmtOpenNotionalMultiple,
    setOpenNotionalMean: noop,
    resetOpenNotionalMean: noop,
    onRecomputeDetail: noop,
    onRealtimeSettle: noop,
    fmtRealtimeSettledAt,
    fmtOpenRowExitPrice,
    fmtRowYieldRealtime,
    isRealtimeLockedRow,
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
    fmtCloseTime,
    fmtCloseTimeTitle,
    fmtSnapshotAt,
    fmtSnapshotAtTitle,
    fmtCoverageLine,
    rowKey,
    fmtPrice,
  });

  return singleton;
}