<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import {
  fetchTodayAutotradePnl,
  markTodayPnlOpenCard,
  publishTodayPnlSelection,
} from "../lib/todayAutotradePnlApi.js";
import { formatCardTime } from "../lib/discordSignalApi.js";
import { resolveEvalLeverage } from "../lib/signalExecution.js";
import {
  applyTodayPnlLeverageBatch,
  parseTodayPnlLeverageInput,
  resolveTodayPnlDisplayLeverage,
  TODAY_PNL_LEVERAGE_MAX,
  TODAY_PNL_LEVERAGE_MIN,
} from "../../../src/today-autotrade-pnl-leverage.js";
import {
  buildMtmLockFromMarkResponse,
  isSaneMtmLockForTrade,
  parseMtmLocksFromCache,
  recomputeLockedMtmPnlPct,
  serializeMtmLocksForCache,
} from "../../../src/today-autotrade-pnl-mtm-lock.js";
import {
  buildTodayPnlChannelTopN,
  TODAY_PNL_CHANNEL_RANK_BY,
} from "../../../src/today-pnl-channel-stats.js";

defineOptions({ name: "TodayAutotradePnlView" });

const MARGIN_CACHE = "today-pnl-margin-v2";
const DISPLAY_CACHE = "today-pnl-display-v1";
const SOURCE_FILTER_CACHE = "today-pnl-sources-v1";
const CHANNEL_EXCLUDE_CACHE = "today-pnl-channels-exclude-v1";

/** @type {{ id: string, label: string }[]} */
const SOURCE_OPTIONS = [
  { id: "kolvip", label: "巨鲸" },
  { id: "copy_trading", label: "实时带单" },
  { id: "telegram", label: "telegram" },
];

const loading = ref(false);
const error = ref("");
/** @type {import('vue').Ref<Record<string, unknown>|null>} */
const data = ref(null);
let timer = 0;

/** @type {import('vue').Ref<Record<string, number>>} */
const marginOverrides = ref({});
const batchMarginInput = ref("");
/** @type {import('vue').Ref<Record<string, number>>} */
const leverageOverrides = ref({});
const batchLeverageInput = ref("");
const selectedIds = ref(/** @type {Set<number>} */ (new Set()));
const pickerOpen = ref(false);
const publishLoading = ref(false);
const publishMessage = ref("");
const hideSource = ref(false);
const hideChannel = ref(false);
/** @type {import('vue').Ref<Set<string>>} */
const selectedSourceBuckets = ref(new Set(["kolvip", "copy_trading", "telegram"]));
/** @type {import('vue').Ref<Set<string>>} 点击后从列表隐藏对应频道 */
const excludedChannelKeys = ref(new Set());
/** @type {import('vue').Ref<Record<number, { status: string, locked?: boolean, pnlPct?: number, markError?: string, markPrice?: number, entryPrice?: number, isShort?: boolean, settledAt?: string }>>} */
const mtmByCardId = ref({});
const mtmSweepActive = ref(false);
let mtmInFlight = 0;
/** 用户点「统一按现价结算」后置 true，并展示右侧频道榜 */
const channelRankVisible = ref(false);
/** @type {import('vue').Ref<ReturnType<typeof buildTodayPnlChannelTopN> | null>} */
const channelRankSnapshot = ref(null);

function shanghaiTodayYmd() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
  }).format(new Date());
}

/** 查询日 YYYY-MM-DD（上海）；默认今日 */
const selectedDayYmd = ref(shanghaiTodayYmd());

const isViewingToday = computed(
  () => data.value?.isQueryToday !== false && selectedDayYmd.value === shanghaiTodayYmd(),
);

function loadDisplayPrefs() {
  try {
    const raw = localStorage.getItem(DISPLAY_CACHE);
    if (!raw) return;
    const j = JSON.parse(raw);
    hideSource.value = Boolean(j?.hideSource);
    hideChannel.value = Boolean(j?.hideChannel);
  } catch {
    /* ignore */
  }
}

function loadSourceFilterPrefs() {
  try {
    const raw = localStorage.getItem(SOURCE_FILTER_CACHE);
    if (!raw) return;
    const j = JSON.parse(raw);
    const arr = Array.isArray(j?.buckets) ? j.buckets.map((x) => String(x)) : [];
    const valid = arr.filter((id) => SOURCE_OPTIONS.some((o) => o.id === id));
    if (valid.length) selectedSourceBuckets.value = new Set(valid);
  } catch {
    /* ignore */
  }
}

function persistSourceFilterPrefs() {
  try {
    localStorage.setItem(
      SOURCE_FILTER_CACHE,
      JSON.stringify({ buckets: [...selectedSourceBuckets.value] }),
    );
  } catch {
    /* ignore */
  }
}

function loadChannelExcludePrefs() {
  try {
    const raw = localStorage.getItem(CHANNEL_EXCLUDE_CACHE);
    if (!raw) return;
    const j = JSON.parse(raw);
    const arr = Array.isArray(j?.keys) ? j.keys.map((x) => String(x)) : [];
    if (arr.length) excludedChannelKeys.value = new Set(arr);
  } catch {
    /* ignore */
  }
}

function persistChannelExcludePrefs() {
  try {
    localStorage.setItem(
      CHANNEL_EXCLUDE_CACHE,
      JSON.stringify({ keys: [...excludedChannelKeys.value] }),
    );
  } catch {
    /* ignore */
  }
}

/** @param {string} bucketId */
function toggleSourceBucket(bucketId) {
  const next = new Set(selectedSourceBuckets.value);
  if (next.has(bucketId)) {
    if (next.size <= 1) return;
    next.delete(bucketId);
  } else {
    next.add(bucketId);
  }
  selectedSourceBuckets.value = next;
  persistSourceFilterPrefs();
  pruneSelectedIdsToVisibleRows();
}

/** @param {Record<string, unknown>} t */
function channelFilterKey(t) {
  const id = String(t.channelId ?? "").trim();
  if (id) return `id:${id}`;
  const name = String(t.channelName ?? "").trim();
  return name ? `name:${name}` : "";
}

/** @param {string} key */
function toggleChannelExclude(key) {
  const next = new Set(excludedChannelKeys.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  excludedChannelKeys.value = next;
  persistChannelExcludePrefs();
  pruneSelectedIdsToVisibleRows();
}

function pruneSelectedIdsToVisibleRows() {
  const visible = new Set(rows.value.map((t) => Number(t.cardId)));
  const next = new Set([...selectedIds.value].filter((id) => visible.has(id)));
  if (next.size !== selectedIds.value.size || [...next].some((id) => !selectedIds.value.has(id))) {
    selectedIds.value = next;
  }
}

/** @param {Record<string, unknown>} t */
function tradeSourceBucket(t) {
  const b = String(t.sourceBucket ?? "").trim();
  if (b) return b;
  const st = String(t.sourceType ?? "").toLowerCase();
  if (st === "telegram") return "telegram";
  if (st === "kolvip") return "kolvip";
  return "other";
}

/** @param {Record<string, unknown>} t */
function tradeInSourceFilter(t) {
  return selectedSourceBuckets.value.has(tradeSourceBucket(t));
}

function persistDisplayPrefs() {
  try {
    localStorage.setItem(
      DISPLAY_CACHE,
      JSON.stringify({
        hideSource: hideSource.value,
        hideChannel: hideChannel.value,
      }),
    );
  } catch {
    /* ignore */
  }
}

function toggleHideSource() {
  hideSource.value = !hideSource.value;
  persistDisplayPrefs();
}

function toggleHideChannel() {
  hideChannel.value = !hideChannel.value;
  persistDisplayPrefs();
}

function onDayInputChange(ev) {
  const v = String(/** @type {HTMLInputElement} */ (ev.target).value ?? "").trim();
  if (!v) return;
  selectedDayYmd.value = v;
  void load();
}

function pickToday() {
  selectedDayYmd.value = shanghaiTodayYmd();
  void load();
}

function pickYesterday() {
  const start = Date.parse(`${shanghaiTodayYmd()}T00:00:00+08:00`) - 86_400_000;
  selectedDayYmd.value = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
  }).format(new Date(start));
  void load();
}

/** @param {Record<string, unknown>} t */
function displaySourceLabel(t) {
  if (hideSource.value) return "*****";
  return String(t.sourceLabel || t.sourceType || "—");
}

/** @param {Record<string, unknown>} t */
function displayChannelLabel(t) {
  if (hideChannel.value) return "*****";
  const s = String(t.channelName || t.channelId || "").trim();
  return s || "—";
}

async function refreshTradesOnly() {
  if (loading.value) return;
  try {
    data.value = await fetchTodayAutotradePnl(selectedDayYmd.value);
    if (data.value?.queryDay) selectedDayYmd.value = String(data.value.queryDay);
    restoreMarginCache();
    pruneMtmLocksForTrades();
  } catch {
    /* 保留上一轮数据，避免定时刷新打断已锁定结算 */
  }
}

async function load() {
  loading.value = true;
  error.value = "";
  try {
    mtmByCardId.value = {};
    data.value = await fetchTodayAutotradePnl(selectedDayYmd.value);
    if (data.value?.queryDay) selectedDayYmd.value = String(data.value.queryDay);
    restoreMarginCache();
    pruneMtmLocksForTrades();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    data.value = null;
  } finally {
    loading.value = false;
  }
}

function isMtmLocked(cardId) {
  const s = mtmByCardId.value[cardId];
  return s?.status === "ok" && s?.locked === true;
}

function pruneMtmLocksForTrades() {
  const openIds = new Set(
    trades.value.filter((t) => !t.closed).map((t) => Number(t.cardId)),
  );
  const next = { ...mtmByCardId.value };
  let changed = false;
  for (const id of Object.keys(next)) {
    if (!openIds.has(Number(id))) {
      delete next[id];
      changed = true;
    }
  }
  if (changed) mtmByCardId.value = next;
}

function cacheKey() {
  const fromMs = data.value?.fromMs;
  return fromMs != null ? `${MARGIN_CACHE}-${fromMs}` : null;
}

function restoreMarginCache() {
  const key = cacheKey();
  if (!key) return;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const j = JSON.parse(raw);
    if (j?.margins && typeof j.margins === "object") {
      marginOverrides.value = { ...j.margins };
    }
    if (j?.batchDefault != null && batchMarginInput.value === "") {
      batchMarginInput.value = String(j.batchDefault);
    }
    if (j?.leverages && typeof j.leverages === "object") {
      leverageOverrides.value = { ...j.leverages };
    }
    if (j?.batchLeverageDefault != null && batchLeverageInput.value === "") {
      batchLeverageInput.value = String(j.batchLeverageDefault);
    }
    const locks = parseMtmLocksFromCache(j);
    if (Object.keys(locks).length) {
      const tradeList = Array.isArray(data.value?.trades) ? data.value.trades : [];
      /** @type {Record<number, Record<string, unknown>>} */
      const sane = {};
      for (const [id, lock] of Object.entries(locks)) {
        const trade = tradeList.find((t) => Number(t.cardId) === Number(id));
        if (trade && isSaneMtmLockForTrade(trade, lock)) sane[Number(id)] = lock;
      }
      if (Object.keys(sane).length) {
        mtmByCardId.value = { ...mtmByCardId.value, ...sane };
      }
    }
  } catch {
    /* ignore */
  }
}

function persistMarginCache() {
  const key = cacheKey();
  if (!key) return;
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        margins: marginOverrides.value,
        batchDefault: batchMarginInput.value,
        leverages: leverageOverrides.value,
        batchLeverageDefault: batchLeverageInput.value,
        mtmLocks: serializeMtmLocksForCache(mtmByCardId.value),
      }),
    );
  } catch {
    /* ignore */
  }
}

watch(marginOverrides, () => persistMarginCache(), { deep: true });
watch(batchMarginInput, () => persistMarginCache());
watch(leverageOverrides, () => persistMarginCache(), { deep: true });
watch(batchLeverageInput, () => persistMarginCache());
watch(mtmByCardId, () => persistMarginCache(), { deep: true });

function hideChannelRankCard() {
  channelRankVisible.value = false;
  channelRankSnapshot.value = null;
}

watch([selectedSourceBuckets, selectedDayYmd], () => hideChannelRankCard());

function refreshChannelRankSnapshot() {
  const scenarioRows = rows.value.map((t) => ({
    ...t,
    channelName: displayChannelLabel(t),
  }));
  channelRankSnapshot.value = buildTodayPnlChannelTopN(scenarioRows, {
    channelLabel: (t) => String(t.channelName ?? "—"),
  });
  channelRankVisible.value = true;
}

const trades = computed(() => (Array.isArray(data.value?.trades) ? data.value.trades : []));

const tradesInSourceFilter = computed(() => trades.value.filter((t) => tradeInSourceFilter(t)));

const filteredTrades = computed(() =>
  tradesInSourceFilter.value.filter((t) => {
    const k = channelFilterKey(t);
    return !k || !excludedChannelKeys.value.has(k);
  }),
);

const channelOptions = computed(() => {
  /** @type {Map<string, string>} */
  const map = new Map();
  for (const t of tradesInSourceFilter.value) {
    const key = channelFilterKey(t);
    if (!key) continue;
    const label = String(t.channelName || t.channelId || key).trim() || key;
    if (!map.has(key)) map.set(key, label);
  }
  return [...map.entries()]
    .map(([key, label]) => ({ key, label }))
    .sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));
});

function marginFor(t) {
  const id = String(t.cardId);
  const ov = marginOverrides.value[id];
  if (ov != null && Number.isFinite(Number(ov)) && Number(ov) > 0) return Number(ov);
  return Number(t.defaultMarginUsdt ?? t.marginUsdt ?? 2);
}

/** @param {Record<string, unknown>} t */
function leverageFor(t) {
  return resolveTodayPnlDisplayLeverage(
    leverageOverrides.value,
    t,
    resolveEvalLeverage(t.symbol),
  );
}

/** @param {Record<string, unknown>} t */
function defaultLeverageFor(t) {
  const fromTrade = Number(t.leverage);
  if (Number.isFinite(fromTrade) && fromTrade > 0) return fromTrade;
  return resolveEvalLeverage(t.symbol);
}

/** @param {Record<string, unknown>} t */
function mtmStateFor(t) {
  const id = Number(t.cardId);
  return mtmByCardId.value[id] ?? null;
}

/** @param {Record<string, unknown>} t */
function displayPnlPct(t) {
  if (!t.closed) {
    const mtm = mtmStateFor(t);
    if (mtm?.status === "ok") {
      if (mtm.locked) {
        const pct = recomputeLockedMtmPnlPct(mtm, leverageFor(t));
        if (pct != null && Number.isFinite(pct)) return pct;
      } else if (mtm.pnlPct != null && Number.isFinite(Number(mtm.pnlPct))) {
        return Number(mtm.pnlPct);
      }
    }
  }
  if (t.pnlPct == null || !Number.isFinite(Number(t.pnlPct))) return null;
  return Number(t.pnlPct);
}

function pnlUsdtFor(t, pnlPct) {
  const pct = pnlPct != null ? pnlPct : displayPnlPct(t);
  if (pct == null || !Number.isFinite(Number(pct))) return null;
  return Math.round((marginFor(t) * Number(pct)) / 100 * 100) / 100;
}

/** @param {Record<string, unknown>} t */
function enrichTrade(t) {
  const pnlPct = displayPnlPct(t);
  const mtm = mtmStateFor(t);
  return {
    ...t,
    effectiveMarginUsdt: marginFor(t),
    effectiveLeverage: leverageFor(t),
    effectivePnlPct: pnlPct,
    effectivePnlUsdt: pnlUsdtFor(t, pnlPct),
    mtmStatus: mtm?.status ?? "",
    mtmError: mtm?.markError ?? "",
    mtmMarkPrice: mtm?.markPrice,
    mtmLocked: Boolean(mtm?.locked),
    mtmSettledAt: mtm?.settledAt,
  };
}

const rows = computed(() => filteredTrades.value.map((t) => enrichTrade(t)));

watch(rows, () => pruneSelectedIdsToVisibleRows());

const summary = computed(() => {
  let sumPnlUsdt = 0;
  let closedPnl = 0;
  let openPnl = 0;
  let openCount = 0;
  let closedCount = 0;
  for (const t of rows.value) {
    if (t.closed) closedCount += 1;
    else openCount += 1;
    const p = t.effectivePnlUsdt;
    if (p != null && Number.isFinite(Number(p))) {
      sumPnlUsdt += Number(p);
      if (t.closed) closedPnl += Number(p);
      else openPnl += Number(p);
    }
  }
  return {
    tradeCards: rows.value.length,
    openCount,
    closedCount,
    sumPnlUsdt: Math.round(sumPnlUsdt * 100) / 100,
    closedPnlUsdt: Math.round(closedPnl * 100) / 100,
    openPnlUsdt: Math.round(openPnl * 100) / 100,
    unifiedTotalUsdt: Math.round(sumPnlUsdt * 100) / 100,
    note: data.value?.summary?.note ?? "",
  };
});

const unifiedTotal = computed(() => Number(summary.value.unifiedTotalUsdt ?? summary.value.sumPnlUsdt ?? 0));
const unifiedTotalClass = computed(() => (unifiedTotal.value >= 0 ? "up" : "down"));

const dayLabel = computed(() => String(data.value?.dayLabel ?? ""));
const publishEnabled = computed(() => data.value?.publishEnabled !== false);
const filteredOpenCount = computed(() => rows.value.filter((t) => !t.closed).length);

const allSelected = computed(
  () => rows.value.length > 0 && selectedIds.value.size === rows.value.length,
);
const someSelected = computed(() => selectedIds.value.size > 0);

const selectedRows = computed(() =>
  rows.value.filter((t) => selectedIds.value.has(Number(t.cardId))),
);

const pickerSumPnl = computed(() => {
  let s = 0;
  for (const t of selectedRows.value) {
    const p = t.effectivePnlUsdt;
    if (p != null && Number.isFinite(Number(p))) s += Number(p);
  }
  return Math.round(s * 100) / 100;
});

/** @param {Event} ev */
function onSelectAllChange(ev) {
  const checked = /** @type {HTMLInputElement} */ (ev.target).checked;
  selectedIds.value = checked
    ? new Set(rows.value.map((t) => Number(t.cardId)))
    : new Set();
}

/** @param {number} cardId @param {Event} ev */
function onRowCheckChange(cardId, ev) {
  const checked = /** @type {HTMLInputElement} */ (ev.target).checked;
  const next = new Set(selectedIds.value);
  if (checked) next.add(cardId);
  else next.delete(cardId);
  selectedIds.value = next;
}

/** 批量改保证金/杠杆：当前来源下全部行（含频道隐藏、含实时带单），不受频道筛选影响 */
const tradesForBatchOverrides = computed(() => tradesInSourceFilter.value);

function applyBatchMargin() {
  const m = Number(batchMarginInput.value);
  if (!Number.isFinite(m) || m <= 0) {
    error.value = "批量保证金须为正数";
    return;
  }
  error.value = "";
  const next = { ...marginOverrides.value };
  for (const t of tradesForBatchOverrides.value) {
    next[String(t.cardId)] = m;
  }
  marginOverrides.value = next;
}

function applyBatchLeverage() {
  const parsed = parseTodayPnlLeverageInput(batchLeverageInput.value);
  if (!parsed.ok) {
    error.value = parsed.error;
    return;
  }
  error.value = "";
  leverageOverrides.value = applyTodayPnlLeverageBatch(
    tradesForBatchOverrides.value,
    leverageOverrides.value,
    parsed.value,
  );
}

/** @param {number} cardId @param {string|number} v */
function setRowLeverage(cardId, v) {
  const parsed = parseTodayPnlLeverageInput(v);
  if (!parsed.ok) return;
  leverageOverrides.value = {
    ...leverageOverrides.value,
    [String(cardId)]: parsed.value,
  };
}

function resetRowLeverage(cardId) {
  const next = { ...leverageOverrides.value };
  delete next[String(cardId)];
  leverageOverrides.value = next;
}

function resetAllLeverages() {
  leverageOverrides.value = {};
}

/** @param {number} cardId @param {string|number} v */
function setRowMargin(cardId, v) {
  const m = Number(v);
  if (!Number.isFinite(m) || m <= 0) return;
  marginOverrides.value = { ...marginOverrides.value, [String(cardId)]: m };
}

function resetRowMargin(cardId) {
  const next = { ...marginOverrides.value };
  delete next[String(cardId)];
  marginOverrides.value = next;
}

function resetAllMargins() {
  marginOverrides.value = {};
}

function openPicker() {
  if (!selectedRows.value.length) {
    error.value = "请先勾选至少一行";
    return;
  }
  error.value = "";
  pickerOpen.value = true;
}

function closePicker() {
  pickerOpen.value = false;
  publishMessage.value = "";
}

function buildPublishRows() {
  return selectedRows.value.map((t) => ({
    sourceLabel: displaySourceLabel(t),
    channelName: displayChannelLabel(t),
    symbol: t.symbol,
    marginUsdt: t.effectiveMarginUsdt,
    leverage: t.effectiveLeverage,
    pnlPct: t.effectivePnlPct,
    pnlUsdt: t.effectivePnlUsdt,
    statusLabel: outcomeLabel(t),
    uid: t.uid,
  }));
}

/** @param {Record<string, unknown>} t */
function fmtRowPct(t) {
  if (!t.closed && t.mtmStatus === "pending") return "结算中…";
  if (!t.closed && t.mtmStatus === "error") return "—";
  return fmtPct(t.effectivePnlPct);
}

/** @param {Record<string, unknown>} t */
function fmtRowPnl(t) {
  if (!t.closed && t.mtmStatus === "pending") return "…";
  if (!t.closed && t.mtmStatus === "error") return "—";
  return fmtPnl(t.effectivePnlUsdt);
}

/** @param {number} cardId @param {{ force?: boolean }} [opts] */
async function markOneOpenRow(cardId, opts = {}) {
  const existing = mtmByCardId.value[cardId];
  if (!opts.force && (isMtmLocked(cardId) || existing?.status === "pending")) return;
  if (opts.force) {
    const next = { ...mtmByCardId.value };
    delete next[cardId];
    mtmByCardId.value = next;
  }
  mtmInFlight += 1;
  mtmSweepActive.value = true;
  mtmByCardId.value = {
    ...mtmByCardId.value,
    [cardId]: { status: "pending" },
  };
  try {
    const row =
      filteredTrades.value.find((t) => Number(t.cardId) === cardId) ??
      trades.value.find((t) => Number(t.cardId) === cardId);
    const markLev = row ? leverageFor(row) : undefined;
    const entryHint = row
      ? row.entryPrice ?? row.entryPriceDisplay
      : undefined;
    const j = await markTodayPnlOpenCard(cardId, {
      day: selectedDayYmd.value,
      leverage: markLev,
      entryPrice: entryHint,
    });
    if (j?.skipped) {
      const next = { ...mtmByCardId.value };
      delete next[cardId];
      mtmByCardId.value = next;
      return;
    }
    if (j?.ok) {
      const locked = buildMtmLockFromMarkResponse(j, row ?? {});
      if (locked.status === "error") {
        mtmByCardId.value = {
          ...mtmByCardId.value,
          [cardId]: locked,
        };
        return;
      }
      mtmByCardId.value = {
        ...mtmByCardId.value,
        [cardId]: locked,
      };
      return;
    }
    mtmByCardId.value = {
      ...mtmByCardId.value,
      [cardId]: {
        status: "error",
        markError: String(j?.markError ?? j?.error ?? "现价获取失败"),
      },
    };
  } catch (e) {
    mtmByCardId.value = {
      ...mtmByCardId.value,
      [cardId]: {
        status: "error",
        markError: e instanceof Error ? e.message : String(e),
      },
    };
  } finally {
    mtmInFlight = Math.max(0, mtmInFlight - 1);
    mtmSweepActive.value = mtmInFlight > 0;
  }
}

const MTM_MARK_CONCURRENCY = 4;

/** @param {boolean} [force] 手动「统一按现价结算」为 true，会覆盖已锁定结果 */
async function settleOpenPositions(force = false) {
  const open = filteredTrades.value.filter((t) => !t.closed);
  if (!open.length) return { total: 0, ok: 0, fail: 0 };
  let idx = 0;
  async function worker() {
    while (idx < open.length) {
      const t = open[idx++];
      await markOneOpenRow(Number(t.cardId), { force });
    }
  }
  const workers = Math.min(MTM_MARK_CONCURRENCY, open.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  let ok = 0;
  for (const t of open) {
    const s = mtmByCardId.value[Number(t.cardId)];
    if (s?.status === "ok" && s?.locked) ok += 1;
  }
  return { total: open.length, ok, fail: open.length - ok };
}

/** 一次性市价结算完成后刷新右侧频道 TOP5 */
async function onSettleOnceClick() {
  error.value = "";
  const open = filteredTrades.value.filter((t) => !t.closed);
  if (!open.length) {
    error.value =
      "当前来源/频道筛选下没有未平仓行，无法按现价结算。请勾选「实时带单」或「telegram」等来源。";
    return;
  }
  const sum = await settleOpenPositions(true);
  if (sum.fail > 0) {
    error.value = `现价结算：${sum.ok}/${sum.total} 笔已锁定；${sum.fail} 笔失败（无入场价、币种「待补充」或拉价失败，可看各行盈亏列）。`;
  }
  refreshChannelRankSnapshot();
}

/** @param {{ symbol: string, direction: string, pnlUsdt: number } | null | undefined} w */
function fmtBestWinLine(w) {
  if (!w) return "—";
  const sym = String(w.symbol ?? "").trim() || "—";
  const dir = String(w.direction ?? "").trim() || "—";
  const pnl = Number(w.pnlUsdt);
  const pnlStr = Number.isFinite(pnl) ? `${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} U` : "—";
  return `${sym} ${dir} · ${pnlStr}`;
}

const channelRankRankLabel = computed(() => {
  if (channelRankSnapshot.value?.rankBy === TODAY_PNL_CHANNEL_RANK_BY) {
    return "按频道合计盈亏 U 排序";
  }
  return "按频道合计盈亏排序";
});

async function publishPickerToOperate() {
  if (!selectedRows.value.length) {
    publishMessage.value = "没有可发布的行";
    return;
  }
  publishLoading.value = true;
  publishMessage.value = "";
  error.value = "";
  try {
    const j = await publishTodayPnlSelection({
      dayLabel: dayLabel.value,
      sumPnlUsdt: pickerSumPnl.value,
      rows: buildPublishRows(),
    });
    const job = j?.jobId ? `任务 ${j.jobId}` : "已排队";
    publishMessage.value = `CDP 发布已提交（${job}）`;
  } catch (e) {
    publishMessage.value = e instanceof Error ? e.message : String(e);
  } finally {
    publishLoading.value = false;
  }
}

function fmtPnl(v) {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  const n = Number(v);
  const sign = n >= 0 ? "+" : "";
  return `${sign}${n.toFixed(2)} U`;
}

function fmtPct(v) {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  const n = Number(v);
  const sign = n >= 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

function outcomeLabel(t) {
  const outcome =
    String(t?.displayOutcome ?? t?.progressOutcome ?? "").trim() ||
    (t?.effectivePnlPct != null && Number.isFinite(Number(t.effectivePnlPct))
      ? Number(t.effectivePnlPct) >= 0
        ? "take_profit"
        : "stop_loss"
      : "");
  if (outcome === "take_profit") return "止盈";
  if (outcome === "stop_loss") return "止损";
  if (t?.closed) return "已结算";
  if (t?.mtmLocked) return "持仓中（市价结算）";
  return "持仓中";
}

/** @param {Record<string, unknown>} t */
function fmtMtmSettlePrice(t) {
  if (t.mtmMarkPrice == null) return "—";
  const p = Number(t.mtmMarkPrice);
  if (!Number.isFinite(p)) return "—";
  return String(p);
}

/** @param {Record<string, unknown>} t */
function fmtSettlePrice(t) {
  if (t.mtmLocked && t.mtmMarkPrice != null) return fmtMtmSettlePrice(t);
  if (!t.closed && t.mtmMarkPrice != null && t.mtmStatus === "ok") return fmtMtmSettlePrice(t);
  if (t.closed) return fmtPlanPrice(t.exitPriceDisplay);
  return "—";
}

/** @param {Record<string, unknown>} t */
function settlePriceIsMtm(t) {
  return Boolean(
    (t.mtmLocked || (!t.closed && t.mtmMarkPrice != null && t.mtmStatus === "ok")) &&
      t.mtmMarkPrice != null,
  );
}

/** @param {string | null | undefined} v */
function fmtPlanPrice(v) {
  const s = String(v ?? "").trim();
  return s || "—";
}

/** @param {Record<string, unknown>} t */
function fmtTakeProfit(t) {
  const text = String(t.takeProfitText ?? "").trim();
  if (text) return text;
  const arr = Array.isArray(t.takeProfitPrices) ? t.takeProfitPrices : [];
  const joined = arr.map((x) => String(x ?? "").trim()).filter(Boolean).join(", ");
  return joined || "—";
}

/** @param {Record<string, unknown>} t */
function fmtSignalTime(t) {
  const raw = t.signalAt;
  if (!raw) return "—";
  const s = formatCardTime({ signalAt: raw });
  return s || "—";
}

/** @param {unknown} raw */
function fmtTradeTimeShanghai(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "—";
  const formatted = formatCardTime({ signalAt: s });
  return formatted || "—";
}

/** @param {Record<string, unknown>} t */
function fmtOpenTime(t) {
  return fmtTradeTimeShanghai(t.openAt ?? t.orderAt ?? t.signalAt);
}

/** @param {Record<string, unknown>} t */
function fmtCloseTime(t) {
  if (t.mtmLocked && t.mtmSettledAt) return fmtTradeTimeShanghai(t.mtmSettledAt);
  if (!t.closed && !t.mtmLocked) return "—";
  return fmtTradeTimeShanghai(t.closeAt);
}

/** @param {Record<string, unknown>} t */
function fmtPickerExitPrice(t) {
  return fmtSettlePrice(t);
}

function restartAutoRefresh() {
  if (timer) clearInterval(timer);
  timer = 0;
  if (isViewingToday.value) {
    timer = window.setInterval(() => void refreshTradesOnly(), 60_000);
  }
}

watch(isViewingToday, () => restartAutoRefresh());

onMounted(() => {
  loadDisplayPrefs();
  loadSourceFilterPrefs();
  loadChannelExcludePrefs();
  void load();
  restartAutoRefresh();
});
onUnmounted(() => {
  if (timer) clearInterval(timer);
});
</script>

<template>
  <div class="page today-pnl-page" :class="{ loading }">
    <header class="hero" aria-label="今日跟单盈亏摘要">
      <p class="hero-kicker">巨鲸 / 实时带单 / Telegram · 路径结算（只读）</p>
      <h1 class="hero-date">{{ dayLabel || "今日（上海）" }}</h1>
      <div class="hero-day-pick">
        <label class="day-label" for="today-pnl-day">查询日</label>
        <input
          id="today-pnl-day"
          type="date"
          class="day-inp"
          :value="selectedDayYmd"
          :max="shanghaiTodayYmd()"
          @change="onDayInputChange"
        />
        <button type="button" class="btn-secondary day-btn" @click="pickYesterday">昨天</button>
        <button type="button" class="btn-secondary day-btn" @click="pickToday">今天</button>
      </div>
      <p class="hero-unified-label">今日汇总结算总额</p>
      <p class="hero-pnl" :class="unifiedTotalClass">{{ fmtPnl(unifiedTotal) }}</p>
      <p class="hero-unified-detail">
        已结 {{ fmtPnl(summary.closedPnlUsdt) }} · 未结（锁定市价结算）
        {{ fmtPnl(summary.openPnlUsdt) }}
      </p>
      <p class="hero-sub">
        有效卡 <strong>{{ summary.tradeCards ?? 0 }}</strong> 张 · 已结
        <strong>{{ summary.closedCount ?? 0 }}</strong> · 持仓
        <strong>{{ summary.openCount ?? 0 }}</strong>
        <template v-if="someSelected">
          · 已勾选 <strong>{{ selectedIds.size }}</strong> 张
        </template>
      </p>
      <p class="hero-note">{{ summary.note }}</p>
      <button type="button" class="btn-refresh" :disabled="loading" @click="load">刷新</button>
    </header>

    <section class="toolbar">
      <div class="toolbar-row source-filter-row" role="group" aria-label="来源筛选">
        <span class="batch-label">来源</span>
        <button
          v-for="opt in SOURCE_OPTIONS"
          :key="opt.id"
          type="button"
          class="btn-secondary source-chip"
          :class="{ on: selectedSourceBuckets.has(opt.id) }"
          @click="toggleSourceBucket(opt.id)"
        >
          {{ opt.label }}
        </button>
      </div>
      <div
        v-if="channelOptions.length"
        class="toolbar-row channel-filter-row"
        role="group"
        aria-label="频道筛选"
      >
        <span class="batch-label">频道</span>
        <span class="channel-filter-hint">点亮=展示；点灭=从列表隐藏</span>
        <button
          v-for="ch in channelOptions"
          :key="ch.key"
          type="button"
          class="btn-secondary channel-chip"
          :class="{ on: !excludedChannelKeys.has(ch.key), off: excludedChannelKeys.has(ch.key) }"
          :title="excludedChannelKeys.has(ch.key) ? '点击恢复展示' : '点击从列表隐藏该频道全部行'"
          @click="toggleChannelExclude(ch.key)"
        >
          {{ ch.label }}
        </button>
      </div>
      <div class="toolbar-row batch-tools-row">
        <div class="batch-field-group">
          <label class="batch-label">批量保证金 (U)</label>
          <input
            v-model="batchMarginInput"
            type="number"
            min="0.01"
            step="0.01"
            class="margin-inp batch"
            placeholder="如 100"
          />
          <button type="button" class="btn-secondary" @click="applyBatchMargin">应用到全部</button>
          <button type="button" class="btn-secondary" @click="resetAllMargins">恢复默认基数</button>
        </div>
        <div class="batch-field-group">
          <label class="batch-label">批量杠杆 (x)</label>
          <input
            v-model="batchLeverageInput"
            type="number"
            :min="TODAY_PNL_LEVERAGE_MIN"
            :max="TODAY_PNL_LEVERAGE_MAX"
            step="1"
            class="margin-inp batch"
            placeholder="如 20"
          />
          <button
            type="button"
            class="btn-secondary"
            title="当前来源下全部行（含频道隐藏与实时带单）"
            @click="applyBatchLeverage"
          >
            应用到全部
          </button>
          <button type="button" class="btn-secondary" @click="resetAllLeverages">恢复默认杠杆</button>
        </div>
        <button
          type="button"
          class="btn-secondary"
          :disabled="mtmSweepActive || !filteredOpenCount"
          :title="
            filteredOpenCount
              ? `按现价统一结算当前筛选下未平仓（${selectedDayYmd}）`
              : '当前筛选下无未平仓'
          "
          @click="onSettleOnceClick"
        >
          {{ mtmSweepActive ? "现价结算中…" : "统一按现价结算" }}
        </button>
      </div>
      <div class="toolbar-row">
        <button type="button" class="btn-primary" :disabled="!someSelected" @click="openPicker">
          生成勾选弹窗表（{{ selectedIds.size }}）
        </button>
        <button
          type="button"
          class="btn-secondary hide-toggle"
          :class="{ on: hideSource }"
          :title="hideSource ? '显示来源列' : '隐藏来源（截图用 *****）'"
          @click="toggleHideSource"
        >
          {{ hideSource ? "显示来源" : "隐藏来源" }}
        </button>
        <button
          type="button"
          class="btn-secondary hide-toggle"
          :class="{ on: hideChannel }"
          :title="hideChannel ? '显示频道名称' : '隐藏频道名称（截图用 *****）'"
          @click="toggleHideChannel"
        >
          {{ hideChannel ? "显示频道" : "隐藏频道" }}
        </button>
      </div>
    </section>

    <p v-if="error" class="err">{{ error }}</p>

    <div class="pnl-body">
      <div class="pnl-body-main">
    <section v-if="rows.length" class="table-wrap">
      <table class="tbl">
        <thead>
          <tr>
            <th class="col-check">
              <input
                type="checkbox"
                :checked="allSelected"
                :indeterminate="someSelected && !allSelected"
                aria-label="全选"
                @change="onSelectAllChange"
              />
            </th>
            <th>来源</th>
            <th>原帖</th>
            <th>卡片</th>
            <th>频道</th>
            <th>币种</th>
            <th>保证金 (U)</th>
            <th>杠杆 (x)</th>
            <th>盈亏%</th>
            <th>盈亏U</th>
            <th>状态</th>
            <th>信号时间</th>
            <th>入场</th>
            <th>止损</th>
            <th>止盈</th>
            <th>结算价</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in rows" :key="t.cardId" :class="{ selected: selectedIds.has(Number(t.cardId)) }">
            <td class="col-check">
              <input
                type="checkbox"
                :checked="selectedIds.has(Number(t.cardId))"
                :aria-label="`选择 ${t.uid}`"
                @change="onRowCheckChange(Number(t.cardId), $event)"
              />
            </td>
            <td>
              <span class="src-tag">{{ displaySourceLabel(t) }}</span>
              <span v-if="!hideSource && t.hasLiveAutotrade" class="live-dot" title="有实盘跟单">跟</span>
            </td>
            <td class="post-cell">
              <a
                v-if="t.sourcePostUrl"
                class="post-link"
                :href="t.sourcePostUrl"
                target="_blank"
                rel="noopener noreferrer"
                title="打开原帖"
              >
                打开
              </a>
              <span v-else class="muted">—</span>
            </td>
            <td class="mono">{{ t.uid }}</td>
            <td>{{ displayChannelLabel(t) }}</td>
            <td class="mono">{{ t.symbol }}</td>
            <td class="margin-cell">
              <input
                type="number"
                min="0.01"
                step="0.01"
                class="margin-inp"
                :value="t.effectiveMarginUsdt"
                @change="setRowMargin(Number(t.cardId), ($event.target).value)"
              />
              <button
                v-if="marginOverrides[String(t.cardId)] != null"
                type="button"
                class="btn-link"
                title="恢复默认"
                @click="resetRowMargin(Number(t.cardId))"
              >
                默认{{ t.defaultMarginUsdt ?? t.marginUsdt }}U
              </button>
            </td>
            <td class="margin-cell">
              <input
                type="number"
                :min="TODAY_PNL_LEVERAGE_MIN"
                :max="TODAY_PNL_LEVERAGE_MAX"
                step="1"
                class="margin-inp"
                :value="t.effectiveLeverage"
                @change="setRowLeverage(Number(t.cardId), ($event.target).value)"
              />
              <button
                v-if="leverageOverrides[String(t.cardId)] != null"
                type="button"
                class="btn-link"
                title="恢复默认杠杆"
                @click="resetRowLeverage(Number(t.cardId))"
              >
                默认{{ defaultLeverageFor(t) }}x
              </button>
            </td>
            <td
              :class="
                t.mtmStatus === 'error'
                  ? 'mtm-err'
                  : Number(t.effectivePnlPct) >= 0
                    ? 'up'
                    : 'down'
              "
              :title="
                t.mtmLocked && t.mtmMarkPrice != null
                  ? `市价结算 ${t.mtmMarkPrice}${t.mtmSettledAt ? ` @ ${t.mtmSettledAt}` : ''}`
                  : t.mtmError || undefined
              "
            >
              {{ fmtRowPct(t) }}
            </td>
            <td :class="Number(t.effectivePnlUsdt) >= 0 ? 'up' : 'down'">
              {{ fmtRowPnl(t) }}
            </td>
            <td>{{ outcomeLabel(t) }}</td>
            <td class="time" :title="'Asia/Shanghai (UTC+8)'">{{ fmtSignalTime(t) }}</td>
            <td
              class="mono tpsl entry-col"
              :title="t.entryPriceKind === 'market_at_signal' ? '发单当时的市价（非现价）' : undefined"
            >
              {{ fmtPlanPrice(t.entryPriceDisplay) }}
            </td>
            <td class="mono tpsl">{{ fmtPlanPrice(t.stopLossPrice) }}</td>
            <td class="mono tpsl">{{ fmtTakeProfit(t) }}</td>
            <td
              class="mono tpsl settle-col"
              :title="
                t.mtmLocked && t.mtmSettledAt ? `锁定于 ${t.mtmSettledAt}` : undefined
              "
            >
              <template v-if="fmtSettlePrice(t) !== '—'">
                {{ fmtSettlePrice(t) }}
                <span v-if="settlePriceIsMtm(t)" class="mtm-settle-tag">（市价结算）</span>
              </template>
              <span v-else class="muted">—</span>
            </td>
          </tr>
        </tbody>
      </table>
    </section>
    <p v-else-if="!loading && tradesInSourceFilter.length" class="empty">
      当前筛选下无可展示卡（可恢复上方「频道」或勾选其它「来源」）。
    </p>
    <p v-else-if="!loading && trades.length" class="empty">
      当前来源筛选下无可展示卡，可勾选「实时带单」或「telegram」。
    </p>
    <p v-else-if="!loading" class="empty">今日暂无可结算卡（collect:ui 需加载最新 API）。</p>
      </div>

      <aside
        v-if="channelRankVisible && channelRankSnapshot"
        class="channel-rank-card thin-scroll"
        aria-label="频道盈亏排行"
      >
        <header class="channel-rank-head">
          <h2 class="channel-rank-title">频道 TOP5</h2>
          <p class="channel-rank-sub">
            当前筛选 · 已纳入 {{ channelRankSnapshot.settledCount }} 笔（路径已结 + 市价锁定）
          </p>
          <p class="channel-rank-rule muted">{{ channelRankRankLabel }}</p>
        </header>
        <ol class="channel-rank-list">
          <li
            v-for="(ch, idx) in channelRankSnapshot.channels"
            :key="ch.channelKey"
            class="channel-rank-item"
          >
            <span class="channel-rank-idx">{{ idx + 1 }}</span>
            <div class="channel-rank-detail">
              <p class="channel-rank-name">{{ ch.channelName }}</p>
              <p class="channel-rank-meta">
                盈利 <strong>{{ ch.winCount }}</strong> 笔 · 胜率
                <strong>{{ ch.winRatePct }}%</strong>
                <span class="muted">（{{ ch.tradeCount }} 笔纳入）</span>
              </p>
              <p class="channel-rank-total" :class="ch.totalPnlUsdt >= 0 ? 'up' : 'down'">
                合计 {{ ch.totalPnlUsdt >= 0 ? "+" : "" }}{{ ch.totalPnlUsdt.toFixed(2) }} U
              </p>
              <p class="channel-rank-best">
                最大盈利：
                <span :class="ch.bestWin ? 'up' : 'muted'">{{ fmtBestWinLine(ch.bestWin) }}</span>
              </p>
            </div>
          </li>
        </ol>
        <p v-if="!channelRankSnapshot.channels.length" class="channel-rank-empty muted">
          当前场景下无可统计频道
        </p>
      </aside>
    </div>

    <div v-if="pickerOpen" class="modal-backdrop" @click.self="closePicker">
      <div class="modal-panel" role="dialog" aria-modal="true">
        <header class="modal-head">
          <div>
            <h2>勾选结算表</h2>
            <p class="modal-sub">
              {{ selectedRows.length }} 笔 · 合计
              <strong :class="pickerSumPnl >= 0 ? 'up' : 'down'">{{ fmtPnl(pickerSumPnl) }}</strong>
            </p>
          </div>
          <div class="modal-actions">
            <button
              type="button"
              class="btn-publish"
              :disabled="publishLoading || !selectedRows.length || !publishEnabled"
              :title="
                publishEnabled
                  ? '经 python-ai-operate CDP 发到已配置平台（需 :8787）'
                  : 'TRADE_SIGNAL_AI_PUBLISH 未开启，请在 .env 打开后重启 collect:ui'
              "
              @click="publishPickerToOperate"
            >
              {{ publishLoading ? "发布中…" : "发布" }}
            </button>
            <button type="button" class="modal-close" aria-label="关闭" @click="closePicker">×</button>
          </div>
        </header>
        <p v-if="publishMessage" class="modal-publish-msg">{{ publishMessage }}</p>
        <div class="modal-body thin-scroll">
          <table class="tbl modal-tbl">
            <thead>
              <tr>
                <th>博主/频道</th>
                <th>币种</th>
                <th>开单时间</th>
                <th>开仓价</th>
                <th>平仓时间</th>
                <th>平仓价</th>
                <th>保证金</th>
                <th>盈亏%</th>
                <th>盈亏U</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="t in selectedRows" :key="'pick-' + t.cardId">
                <td>{{ displayChannelLabel(t) }}</td>
                <td class="mono">{{ t.symbol }}</td>
                <td class="time" :title="'Asia/Shanghai (UTC+8)'">{{ fmtOpenTime(t) }}</td>
                <td
                  class="mono"
                  :title="t.entryPriceKind === 'market_at_signal' ? '发单当时的市价（非现价）' : undefined"
                >
                  {{ fmtPlanPrice(t.entryPriceDisplay) }}
                </td>
                <td class="time" :title="'Asia/Shanghai (UTC+8)'">{{ fmtCloseTime(t) }}</td>
                <td class="mono">
                  {{ fmtPickerExitPrice(t) }}
                  <span v-if="t.mtmLocked" class="mtm-settle-tag">（市价结算）</span>
                </td>
                <td>{{ t.effectiveMarginUsdt }}U</td>
                <td
                  :class="
                    t.effectivePnlPct == null
                      ? ''
                      : Number(t.effectivePnlPct) >= 0
                        ? 'up'
                        : 'down'
                  "
                >
                  {{ fmtPct(t.effectivePnlPct) }}
                </td>
                <td
                  :class="
                    t.effectivePnlUsdt == null
                      ? ''
                      : Number(t.effectivePnlUsdt) >= 0
                        ? 'up'
                        : 'down'
                  "
                >
                  {{ fmtPnl(t.effectivePnlUsdt) }}
                </td>
                <td>{{ outcomeLabel(t) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.today-pnl-page {
  box-sizing: border-box;
  max-width: 100%;
  margin: 0 auto;
  padding: 1rem 1.5rem 2.5rem;
  min-height: min-content;
}
.pnl-body {
  display: flex;
  align-items: flex-start;
  gap: 1rem;
  max-width: 1520px;
  margin: 0 auto;
}
.pnl-body-main {
  flex: 1;
  min-width: 0;
}
.channel-rank-card {
  width: 288px;
  flex-shrink: 0;
  position: sticky;
  top: 0.75rem;
  max-height: min(78vh, 640px);
  overflow-y: auto;
  background: #2b2d31;
  border: 1px solid #404249;
  border-radius: 14px;
  padding: 1rem 1rem 1.1rem;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.25);
}
.channel-rank-head {
  margin-bottom: 0.65rem;
  padding-bottom: 0.65rem;
  border-bottom: 1px solid #404249;
}
.channel-rank-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 700;
  color: #f2f3f5;
}
.channel-rank-sub {
  margin: 0.35rem 0 0;
  font-size: 0.78rem;
  color: #b5bac1;
  line-height: 1.35;
}
.channel-rank-rule {
  margin: 0.35rem 0 0;
  font-size: 0.72rem;
}
.channel-rank-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}
.channel-rank-item {
  display: flex;
  gap: 0.55rem;
  align-items: flex-start;
  padding: 0.55rem 0.45rem;
  border-radius: 10px;
  background: #1e1f22;
  border: 1px solid #36373d;
}
.channel-rank-idx {
  flex-shrink: 0;
  width: 1.35rem;
  height: 1.35rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 0.75rem;
  font-weight: 700;
  color: #dbdee1;
  background: #404249;
  border-radius: 6px;
}
.channel-rank-detail {
  flex: 1;
  min-width: 0;
}
.channel-rank-name {
  margin: 0;
  font-size: 0.86rem;
  font-weight: 600;
  color: #f2f3f5;
  word-break: break-word;
}
.channel-rank-meta {
  margin: 0.25rem 0 0;
  font-size: 0.78rem;
  color: #b5bac1;
  line-height: 1.35;
}
.channel-rank-total {
  margin: 0.3rem 0 0;
  font-size: 0.82rem;
  font-weight: 600;
}
.channel-rank-best {
  margin: 0.25rem 0 0;
  font-size: 0.76rem;
  color: #949ba4;
  line-height: 1.35;
  word-break: break-word;
}
.channel-rank-empty {
  margin: 0.5rem 0 0;
  font-size: 0.82rem;
  text-align: center;
}
@media (max-width: 1100px) {
  .pnl-body {
    flex-direction: column;
  }
  .channel-rank-card {
    width: 100%;
    position: static;
    max-height: none;
  }
}
.hero {
  background: linear-gradient(145deg, #1e1f22 0%, #2b2d31 55%, #1a3d2e 100%);
  border: 1px solid #404249;
  border-radius: 16px;
  padding: 1.5rem 1.75rem 1.35rem;
  margin-bottom: 1rem;
  text-align: center;
}
.hero-kicker {
  margin: 0;
  font-size: 0.85rem;
  color: #b5bac1;
  letter-spacing: 0.06em;
}
.hero-date {
  margin: 0.35rem 0 0.5rem;
  font-size: 1.05rem;
  font-weight: 600;
  color: #f2f3f5;
}
.hero-day-pick {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin: 0.25rem 0 0.5rem;
}
.day-label {
  font-size: 0.85rem;
  color: #b5bac1;
}
.day-inp {
  font: inherit;
  padding: 0.25rem 0.4rem;
  border-radius: 6px;
  border: 1px solid #404249;
  background: #2b2d31;
  color: #f2f3f5;
}
.day-btn {
  padding: 0.25rem 0.65rem;
  font-size: 0.85rem;
}
.hero-unified-label {
  margin: 0.75rem 0 0;
  font-size: 0.95rem;
  font-weight: 700;
  color: #f2f3f5;
  letter-spacing: 0.04em;
}
.hero-unified-detail {
  margin: 0.35rem 0 0;
  font-size: 0.82rem;
  color: #949ba4;
}
.hero-pnl {
  margin: 0.15rem 0 0;
  font-size: 2.75rem;
  font-weight: 800;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}
.hero-pnl.up {
  color: #3ba55c;
}
.hero-pnl.down {
  color: #ed4245;
}
.hero-sub {
  margin: 0.65rem 0 0;
  color: #dbdee1;
  font-size: 0.92rem;
}
.hero-note {
  margin: 0.75rem 0 0;
  font-size: 0.78rem;
  color: #949ba4;
  line-height: 1.45;
}
.btn-refresh {
  margin-top: 1rem;
  padding: 0.45rem 1.1rem;
  border-radius: 8px;
  border: 1px solid #5865f2;
  background: #5865f2;
  color: #fff;
  font-weight: 600;
  cursor: pointer;
}
.btn-refresh:disabled {
  opacity: 0.55;
  cursor: default;
}
.toolbar {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  margin-bottom: 1rem;
  padding: 0.85rem 1rem;
  background: #2b2d31;
  border: 1px solid #404249;
  border-radius: 12px;
}
.toolbar-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.batch-tools-row {
  align-items: flex-end;
  gap: 1rem 1.25rem;
}
.batch-field-group {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem 0.5rem;
  padding: 0.35rem 0.55rem;
  border-radius: 10px;
  background: #232428;
  border: 1px solid #3d3f45;
}
.batch-label {
  font-size: 0.85rem;
  color: #b5bac1;
}
.btn-secondary,
.btn-primary {
  padding: 0.4rem 0.85rem;
  border-radius: 8px;
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
  border: 1px solid #4e5058;
  background: #383a40;
  color: #f2f3f5;
}
.btn-primary {
  border-color: #5865f2;
  background: #5865f2;
}
.btn-primary:disabled {
  opacity: 0.45;
  cursor: default;
}
.hide-toggle.on,
.source-chip.on,
.channel-chip.on {
  background: rgba(88, 101, 242, 0.22);
  border-color: rgba(88, 101, 242, 0.55);
  color: #c7ceff;
}
.channel-chip.off {
  opacity: 0.45;
  text-decoration: line-through;
}
.channel-filter-row {
  flex-wrap: wrap;
  gap: 0.35rem 0.5rem;
  align-items: center;
}
.channel-filter-hint {
  font-size: 0.75rem;
  color: #72767d;
  margin-right: 0.25rem;
}
.source-filter-row {
  margin-bottom: 0.15rem;
}
.post-cell {
  white-space: nowrap;
}
.post-link {
  color: #00a8fc;
  text-decoration: none;
  font-size: 0.85rem;
  font-weight: 600;
}
.post-link:hover {
  text-decoration: underline;
}
.muted {
  color: #72767d;
}
.btn-link {
  display: block;
  margin-top: 0.2rem;
  padding: 0;
  border: none;
  background: none;
  color: #5865f2;
  font-size: 0.72rem;
  cursor: pointer;
  text-decoration: underline;
}
.err {
  color: #ed4245;
  margin-bottom: 0.75rem;
}
.table-wrap {
  overflow-x: auto;
  border: 1px solid #404249;
  border-radius: 12px;
  background: #2b2d31;
}
.tbl {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.86rem;
}
.tbl th,
.tbl td {
  padding: 0.55rem 0.65rem;
  border-bottom: 1px solid #383a40;
  text-align: left;
}
.tbl th {
  color: #b5bac1;
  font-weight: 600;
  background: #232428;
}
.tbl tr.selected td {
  background: rgba(88, 101, 242, 0.08);
}
.col-check {
  width: 2.5rem;
  text-align: center;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.time {
  font-size: 0.78rem;
  color: #949ba4;
  white-space: nowrap;
}
.mtm-err {
  color: #faa81a;
  font-size: 0.8rem;
}
.mtm-settle-tag {
  display: block;
  margin-top: 0.15rem;
  font-size: 0.68rem;
  color: #949ba4;
  white-space: nowrap;
}
.settle-col {
  max-width: 7rem;
}
.tpsl {
  font-size: 0.8rem;
  max-width: 9rem;
  word-break: break-all;
}
.margin-cell {
  min-width: 6.5rem;
}
.margin-inp {
  width: 4.5rem;
  padding: 0.25rem 0.35rem;
  border-radius: 6px;
  border: 1px solid #4e5058;
  background: #1e1f22;
  color: #f2f3f5;
  font-variant-numeric: tabular-nums;
}
.margin-inp.batch {
  width: 5.5rem;
}
.src-tag {
  font-size: 0.78rem;
  color: #dbdee1;
}
.live-dot {
  margin-left: 0.25rem;
  font-size: 0.7rem;
  padding: 0.05rem 0.3rem;
  border-radius: 4px;
  background: #3ba55c33;
  color: #3ba55c;
}
.up {
  color: #3ba55c;
}
.down {
  color: #ed4245;
}
.empty {
  color: #949ba4;
  text-align: center;
  padding: 2rem;
}
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 200;
  background: rgba(0, 0, 0, 0.65);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
}
.modal-panel {
  width: min(1160px, 100%);
  max-height: 88vh;
  background: #2b2d31;
  border: 1px solid #404249;
  border-radius: 14px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.modal-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  padding: 1rem 1.15rem;
  border-bottom: 1px solid #404249;
}
.modal-head h2 {
  margin: 0;
  font-size: 1.1rem;
}
.modal-sub {
  margin: 0.35rem 0 0;
  font-size: 0.88rem;
  color: #b5bac1;
}
.modal-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-shrink: 0;
}
.btn-publish {
  padding: 0.35rem 0.85rem;
  border-radius: 8px;
  border: 1px solid #5865f2;
  background: #5865f2;
  color: #fff;
  font-size: 0.85rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}
.btn-publish:disabled {
  opacity: 0.45;
  cursor: default;
}
.modal-publish-msg {
  margin: 0;
  padding: 0.5rem 1.15rem;
  font-size: 0.82rem;
  color: #b5bac1;
  border-bottom: 1px solid #404249;
  background: #2b2d31;
}
.modal-close {
  border: none;
  background: transparent;
  color: #b5bac1;
  font-size: 1.5rem;
  line-height: 1;
  cursor: pointer;
}
.modal-body {
  overflow: auto;
  padding: 0.75rem 1rem 1.25rem;
}
.modal-tbl {
  font-size: 0.84rem;
}
</style>