<script setup>
import { computed, inject, ref, watch } from "vue";
import { useHideKolName } from "../composables/useHideKolName.js";
defineOptions({ name: "KolvipSigBloggerDetailPanel" });

const props = defineProps({
  channelLabel: { type: String, default: "" },
  /** 营销快照：与登录后同模板，交互禁用 */
  previewMode: { type: Boolean, default: false },
});

/** @type {ReturnType<import('../composables/useKolvipSig.js').useKolvipSig>} */
const sig = inject("kolvipSig");
if (!sig) throw new Error("kolvipSig provide missing");

const { maskKolChannelLabel } = useHideKolName();

const displayBloggerName = computed(() => {
  const name = sig.stat?.name || sig.selectedName || "";
  return maskKolChannelLabel(name);
});

const displayChannelLabel = computed(() => {
  if (!props.channelLabel) return "";
  return maskKolChannelLabel(props.channelLabel);
});

const coverageLine = computed(() => sig.fmtCoverageLine());
const dedupeNote = computed(() => String(sig.blogger?.dedupe_note || sig.stat?.dedupe_note || ""));
const winsLossesNote = computed(() => String(sig.stat?.wins_losses_note || ""));
const copyTradeYieldNote = computed(
  () =>
    sig.selectedSigSource === "binance_copy" ||
    String(sig.stat?.sig_source || "") === "binance_copy",
);
/** 未平仓位：与快照 PnL 对齐后的 open 列表（单一数据源，避免与快照 rows 重复） */
const combinedOpenRows = computed(() =>
  Array.isArray(sig.openList) ? sig.openList : [],
);
const openFloatingSummary = computed(() => sig.openFloatingSummary);
const historyCountDisplay = computed(() => {
  const official = Number(sig.stat?.count);
  const local = sig.history.length;
  if (Number.isFinite(official) && official > 0) {
    const note = String(sig.stat?.settled_count_note || sig.blogger?.settled_count_note || "");
    if (note) return `${official} 笔 · ${note}`;
    if (official > local) return `${official} 笔 · 官方已结算 ${official}，本地明细 ${local}`;
    return `${official} 笔`;
  }
  return `${local} 笔`;
});

/** @param {Record<string, unknown>} r */
function rowMergeHint(r) {
  const tag = String(r?.merge_tag ?? "").trim();
  if (tag) return tag;
  const n = Number(r?.merged_leg_count);
  if (Number.isFinite(n) && n > 1) return `合并 ${n} 笔`;
  return "";
}

/** @param {Record<string, unknown>} r */
const meanInputDraft = ref("");

watch(
  () => [sig.selectedName, sig.selectedSigSource, sig.effectiveOpenNotionalMean],
  () => {
    const m = sig.effectiveOpenNotionalMean;
    meanInputDraft.value = m != null && Number.isFinite(Number(m)) ? String(m) : "";
  },
  { immediate: true },
);

function commitOpenNotionalMean() {
  const raw = String(meanInputDraft.value ?? "").trim();
  if (!raw) {
    sig.resetOpenNotionalMean();
    meanInputDraft.value = sig.defaultOpenNotionalMean != null ? String(sig.defaultOpenNotionalMean) : "";
    return;
  }
  sig.setOpenNotionalMean(raw);
  const eff = sig.effectiveOpenNotionalMean;
  if (eff != null) meanInputDraft.value = String(eff);
}

function openRowStatus(r) {
  const st = String(r?.status ?? "").trim();
  if (
    st === "open" ||
    r?.settlement_state === "unsettled" ||
    r?.pnl_kind === "snapshot"
  ) {
    return "未平";
  }
  return st || "进行中";
}

/** @param {unknown} v */
function fmtPathPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "–";
  const sign = n > 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}

/** @param {unknown} v */
function fmtCapture(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "–";
  return `${Math.round(n * 100)}%`;
}

/** @param {Record<string, unknown>} row */
function rowMfeBeforeMae(row) {
  if (typeof sig.rowMfeBeforeMae === "function") return sig.rowMfeBeforeMae(row);
  return row?.mfe_before_mae === true;
}

function rowMaeBeforeMfe(row) {
  if (typeof sig.rowMaeBeforeMfe === "function") return sig.rowMaeBeforeMfe(row);
  return row?.mfe_before_mae === false;
}

</script>

<template>
  <aside
    class="kolvip-sig-detail-panel"
    :class="{ 'marketing-frozen-panel': previewMode }"
    :aria-label="previewMode ? undefined : '博主胜率明细'"
    :aria-hidden="previewMode ? 'true' : undefined"
  >
    <header class="kolvip-sig-detail-head">
      <div class="kolvip-sig-detail-head-left">
        <span class="kolvip-sig-detail-title">博主明细</span>
        <span v-if="displayChannelLabel" class="kolvip-sig-detail-ch" :title="displayChannelLabel"># {{ displayChannelLabel }}</span>
      </div>
      <div v-if="sig.selectedName" class="kolvip-sig-realtime-settle">
        <button
          type="button"
          class="kv-btn-realtime kv-btn-recompute"
          :disabled="previewMode || sig.bloggerLoading || sig.bloggerRevalidating"
          title="轻量 K 线补价：最近约 20 笔已结（约 30s）；更早单子可能无 MFE"
          @click="previewMode ? undefined : sig.onRecomputeDetail()"
        >
          {{ sig.bloggerRevalidating ? "重算中…" : "重算明细" }}
        </button>
        <button
          type="button"
          class="kv-btn-realtime"
          :disabled="previewMode || !sig.canRealtimeSettle || sig.realtimeSettling"
          :title="
            sig.canRealtimeSettle
              ? '按当前市价锁定未平浮动收益（仅本页展示；带单未平行仍会显示 Operate ROE 时可再点刷新锁价）'
              : '当前无未平仓位'
          "
          @click="previewMode ? undefined : sig.onRealtimeSettle()"
        >
          {{ sig.realtimeSettling ? "结算中…" : "实时结算" }}
        </button>
        <span
          class="kv-realtime-at"
          :title="sig.realtimeSettledAt || ''"
        >上次：{{ sig.fmtRealtimeSettledAt() }}</span>
        <span v-if="sig.realtimeSettleError" class="kv-realtime-err">{{ sig.realtimeSettleError }}</span>
      </div>
    </header>

    <template v-if="!sig.selectedName">
      <p class="kolvip-sig-detail-muted">在榜单或左侧频道选一位博主</p>
    </template>
    <template v-else>
      <div class="kolvip-sig-detail-body" :class="{ 'is-switching': sig.bloggerSwitching }">
        <div v-if="sig.bloggerSwitching" class="kolvip-sig-detail-loading" aria-live="polite">
          <span class="kv-sig-spinner" aria-hidden="true" />
          加载明细…
        </div>
      <h2 class="kolvip-sig-detail-name">{{ displayBloggerName }}</h2>
      <template v-if="!sig.bloggerSwitching">
      <p v-if="sig.rangeLabels[sig.range]" class="kolvip-sig-win-label">{{ sig.rangeLabels[sig.range] }} · 榜单与明细联动</p>
      <p v-if="sig.bloggerDetailNote" class="kolvip-sig-cover kolvip-sig-cache-note">{{ sig.bloggerDetailNote }}</p>
      <p v-if="coverageLine" class="kolvip-sig-cover">{{ coverageLine }}</p>
      <p v-if="dedupeNote" class="kolvip-sig-dedupe">{{ dedupeNote }}</p>
      <p v-if="copyTradeYieldNote" class="kolvip-sig-dedupe">
        实时带单：明细「收益」为币安跟单保证金 ROE（含杠杆）。顶部「累计收益」= 历史区合计 + 未平区合计（与榜单 % 同口径）。开/平仓价为占位时显示「–」，点「重算明细」用 K 线补真实价。
      </p>

      <div v-if="sig.stat" class="kolvip-sig-kpis">
        <div>
          <b :class="sig.stat.win_rate >= 50 ? 'up' : 'dn'">{{ sig.stat.count ? sig.stat.win_rate + "%" : "–" }}</b>
          <small>胜率</small>
        </div>
        <div>
          <b>{{ sig.stat.pl ?? "–" }}</b>
          <small>盈亏比</small>
        </div>
        <div>
          <b>{{ sig.stat.count ?? 0 }}</b>
          <small>已结算（单）</small>
        </div>
        <div>
          <b
            :class="
              Number(sig.stat.total_pnl_pct) >= 0 ? 'up' : 'dn'
            "
          >{{ sig.fmtPct(sig.stat.total_pnl_pct) }}</b>
          <small>累计收益</small>
        </div>
        <div>
          <b>{{ sig.stat.wins }} / {{ sig.stat.losses }}</b>
          <small>赢 / 亏</small>
          <span v-if="winsLossesNote" class="kv-wl-note" :title="winsLossesNote">*</span>
        </div>
        <div>
          <b class="dn">{{ sig.stat.max_lose ?? "–" }}</b>
          <small>最大连亏</small>
        </div>
      </div>
      <p v-if="winsLossesNote" class="kolvip-sig-wl-note">{{ winsLossesNote }}</p>

      <div
        v-if="sig.windowOpenNotionalTotalU != null"
        class="kv-open-notional-window"
        aria-label="当前窗口开单总规模"
      >
        <span>开单总规模</span>
        <b class="n">{{ sig.fmtOpenNotionalAmount(sig.windowOpenNotionalTotalU) }}</b>
        <small>（当前窗口可识别开仓价值合计，含未平）</small>
      </div>

      <div
        v-else-if="sig.openNotionalMeanSample"
        class="kolvip-sig-notional-band"
        aria-label="开单规模汇总"
      >
        <div>
          <b>{{ sig.fmtOpenNotionalAmount(sig.openNotionalTotalU) }}</b>
          <small>开单总规模</small>
        </div>
        <div>
          <b>{{ sig.fmtOpenNotionalAmount(sig.openNotionalAvgU) }}</b>
          <small>平均开仓价值（{{ sig.openNotionalMeanBasisLabel }}）</small>
        </div>
      </div>

      <div class="kv-open-notional-mean" aria-label="开仓价值均值设定">
        <label class="kv-mean-label">
          <span>平均开仓价值（USDT）</span>
          <input
            v-model="meanInputDraft"
            class="kv-mean-inp"
            type="number"
            min="0"
            step="0.1"
            placeholder="–"
            title="开仓腿名义 USDT；倍数 = 单笔开仓价值 ÷ 均值"
            :readonly="previewMode"
            @change="previewMode ? undefined : commitOpenNotionalMean()"
            @keydown.enter.prevent="previewMode ? undefined : commitOpenNotionalMean()"
          />
        </label>
        <button
          v-if="sig.openNotionalMeanIsOverride"
          type="button"
          class="kv-mean-reset"
          @click="sig.resetOpenNotionalMean(); meanInputDraft = sig.defaultOpenNotionalMean != null ? String(sig.defaultOpenNotionalMean) : ''"
        >
          恢复推算
        </button>
        <p class="kv-mean-hint">
          <template v-if="sig.openNotionalMeanSample && sig.defaultOpenNotionalMean != null">
            默认 {{ sig.openNotionalMeanBasisLabel }} {{ sig.openNotionalMeanSample }} 笔均值
            {{ sig.defaultOpenNotionalMean }} USDT
          </template>
          <template v-else-if="sig.defaultOpenNotionalMean != null">
            画像默认 {{ sig.defaultOpenNotionalMean }} USDT
          </template>
          <template v-else>本地无开仓名义时可手动填入均值</template>
          · 倍数 = 单笔开仓价值 ÷ 均值（非 R、非 %）
        </p>
      </div>

      <div class="kv-detail-stack">
        <section class="kv-open-col" aria-label="浮动盈亏与未平仓位">
          <div class="kv-snap-block">
            <h3 class="kv-section-head">
              <span class="kv-section-head-main">浮动盈亏 · 未平</span>
              <span v-if="openFloatingSummary.count" class="kv-live">● {{ openFloatingSummary.count }} 笔</span>
              <small
                v-if="openFloatingSummary.snapshotAt"
                class="kv-time"
                :title="sig.fmtSnapshotAtTitle(openFloatingSummary.snapshotAt)"
              >{{ sig.fmtSnapshotAt(openFloatingSummary.snapshotAt) }}</small>
            </h3>
            <p v-if="openFloatingSummary.count" class="kolvip-sig-detail-muted kv-snap-sum">
              合计
              <span
                class="n"
                :class="Number(openFloatingSummary.total) >= 0 ? 'up' : 'dn'"
              >
                {{
                  openFloatingSummary.total != null
                    ? `${openFloatingSummary.total > 0 ? "+" : ""}${openFloatingSummary.total}%`
                    : "–"
                }}
              </span>
              · {{ openFloatingSummary.count }} 笔未平
            </p>
            <p v-else class="kolvip-sig-detail-muted kv-snap-sum">无进行中单子</p>
            <div v-if="combinedOpenRows.length" class="kv-tbl-wrap">
              <table class="kv-tbl">
                <thead>
                  <tr>
                    <th>币种</th>
                    <th>方向</th>
                    <th>备注</th>
                    <th>结果</th>
                    <th>收益</th>
                    <th>开仓价值</th>
                    <th>倍数</th>
                    <th>开单时间</th>
                    <th>开仓价</th>
                    <th>平仓时间</th>
                    <th>{{ sig.openExitColumnLabel }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="s in combinedOpenRows" :key="sig.rowKey(s)">
                    <td><b>{{ sig.rowCoin(s) }}</b></td>
                    <td :class="sig.rowSideUp(s) ? 'up' : 'dn'">{{ sig.sideLabel(s) }}</td>
                    <td class="kv-merge-cell">
                      <span
                        v-if="rowMergeHint(s)"
                        class="kv-merge-tag"
                        :class="s.merge_tag === '混合多空' ? 'mix' : ''"
                      >{{ rowMergeHint(s) }}</span>
                      <span v-else class="kv-muted">–</span>
                    </td>
                    <td>{{ openRowStatus(s) }}</td>
                    <td
                      class="n"
                      :class="sig.rowYieldUp(s) ? 'up' : sig.rowYieldDn(s) ? 'dn' : ''"
                    >
                      {{ sig.isRealtimeLockedRow(s) ? sig.fmtRowYieldRealtime(s) : sig.fmtRowYield(s) }}
                    </td>
                    <td class="n">{{ sig.fmtOpenNotionalU(s) }}</td>
                    <td class="n">{{ sig.fmtOpenNotionalMultiple(s) }}</td>
                    <td class="kv-time" :title="sig.fmtOpenTimeTitle(s)">{{ sig.fmtOpenTime(s) }}</td>
                    <td class="n">{{ sig.fmtEntryPx(s) }}</td>
                    <td class="kv-muted">–</td>
                    <td class="n">
                      {{ sig.isRealtimeLockedRow(s) ? sig.fmtOpenRowExitPrice(s) : "–" }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section class="kv-hist-col" aria-label="历史单子">
          <h3 class="kv-section-head">
            历史单子 <small>{{ historyCountDisplay }}</small>
            <button
              v-if="sig.historyAnomalyCount > 0"
              type="button"
              class="kv-btn-anomaly"
              :class="{ on: sig.historyAnomalyOnly }"
              :title="sig.historyAnomalyOnly ? '显示全部历史' : '仅看价量/收益异常行'"
              :disabled="previewMode"
              @click="previewMode ? undefined : (sig.historyAnomalyOnly = !sig.historyAnomalyOnly)"
            >
              异常 {{ sig.historyAnomalyCount }}
            </button>
          </h3>
          <p v-if="sig.historyYieldSummary.count" class="kolvip-sig-detail-muted kv-snap-sum">
            合计
            <span
              class="n"
              :class="Number(sig.historyYieldSummary.total) >= 0 ? 'up' : 'dn'"
            >{{
              sig.historyYieldSummary.total != null
                ? `${sig.historyYieldSummary.total > 0 ? "+" : ""}${sig.historyYieldSummary.total}%`
                : "–"
            }}</span>
            · {{ sig.historyYieldSummary.count }} 笔已结
          </p>
          <p v-if="sig.stat?.yield_anomaly_note" class="kolvip-sig-dedupe">{{ sig.stat.yield_anomaly_note }}</p>
          <p class="kolvip-sig-detail-muted kv-path-first-hint">
            浅绿格：5m 路径上先触 0.05% 的一侧（MFE 或 MAE 单元格）
          </p>
          <div class="kv-tbl-wrap">
            <table class="kv-tbl">
              <thead>
                <tr>
                  <th>币种</th>
                  <th>方向</th>
                  <th>备注</th>
                  <th>结果</th>
                  <th>收益</th>
                  <th>开仓价值</th>
                  <th>倍数</th>
                  <th title="持仓内最有利波动 %">MFE</th>
                  <th title="持仓内最不利波动 %">MAE</th>
                  <th title="平仓盈亏÷MFE">捕获</th>
                  <th>开单时间</th>
                  <th>开仓价</th>
                  <th>平仓时间</th>
                  <th>平仓价</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="s in sig.historyForTable"
                  :key="sig.rowKey(s)"
                  :class="{ 'kv-row-anomaly': s.yield_anomaly }"
                >
                  <td><b>{{ sig.rowCoin(s) }}</b></td>
                  <td :class="sig.rowSideUp(s) ? 'up' : 'dn'">{{ sig.sideLabel(s) }}</td>
                  <td class="kv-merge-cell">
                    <span
                      v-if="rowMergeHint(s)"
                      class="kv-merge-tag"
                      :class="s.merge_tag === '混合多空' ? 'mix' : ''"
                    >{{ rowMergeHint(s) }}</span>
                    <span v-else class="kv-muted">–</span>
                  </td>
                  <td>{{ s.status }}</td>
                  <td
                    class="n"
                    :class="sig.rowYieldUp(s) ? 'up' : sig.rowYieldDn(s) ? 'dn' : ''"
                  >
                    {{ sig.fmtRowYield(s) }}
                  </td>
                  <td class="n">{{ sig.fmtOpenNotionalU(s) }}</td>
                  <td class="n">{{ sig.fmtOpenNotionalMultiple(s) }}</td>
                  <td
                    class="n"
                    :class="[s.mfe_pct > 0 ? 'up' : '', rowMfeBeforeMae(s) ? 'kv-cell-path-first' : '']"
                  >
                    {{ fmtPathPct(s.mfe_pct) }}
                  </td>
                  <td
                    class="n"
                    :class="[s.mae_pct < 0 ? 'dn' : '', rowMaeBeforeMfe(s) ? 'kv-cell-path-first' : '']"
                  >
                    {{ fmtPathPct(s.mae_pct) }}
                  </td>
                  <td class="n">{{ fmtCapture(s.capture_ratio) }}</td>
                  <td class="kv-time" :title="sig.fmtOpenTimeTitle(s)">{{ sig.fmtOpenTime(s) }}</td>
                  <td class="n">{{ sig.fmtEntryPx(s) }}</td>
                  <td class="kv-time" :title="sig.fmtCloseTimeTitle(s)">{{ sig.fmtCloseTime(s) }}</td>
                  <td class="n">{{ sig.fmtExitPx(s) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
      </template>
      </div>
    </template>
  </aside>
</template>

<style scoped>
.kolvip-sig-detail-panel {
  background: #1e1f22;
  border-left: 1px solid #000;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  color: #dbdee1;
  font-size: 0.8rem;
}
.kolvip-sig-detail-body {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.kolvip-sig-detail-body.is-switching > :not(.kolvip-sig-detail-loading) {
  opacity: 0.45;
  pointer-events: none;
  user-select: none;
}
.kolvip-sig-detail-loading {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 3rem;
  gap: 0.5rem;
  font-size: 0.82rem;
  font-weight: 600;
  pointer-events: none;
}
.kv-sig-spinner {
  width: 1rem;
  height: 1rem;
  border: 2px solid #5865f266;
  border-top-color: #5865f2;
  border-radius: 50%;
  animation: kv-sig-spin 0.65s linear infinite;
  flex-shrink: 0;
  margin-top: 0.1rem;
}
@keyframes kv-sig-spin {
  to {
    transform: rotate(360deg);
  }
}
.kolvip-sig-detail-head {
  padding: 0.55rem 0.65rem;
  border-bottom: 1px solid rgba(0, 0, 0, 0.35);
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}
.kolvip-sig-detail-head-left {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  align-items: baseline;
  min-width: 0;
}
.kolvip-sig-realtime-settle {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  align-items: center;
  margin-left: auto;
  justify-content: flex-end;
}
.kv-btn-realtime {
  font-size: 0.68rem;
  padding: 0.2rem 0.45rem;
  border-radius: 4px;
  background: rgba(88, 101, 242, 0.25);
  color: #e3e5fc;
  border: 1px solid rgba(88, 101, 242, 0.45);
}
.kv-btn-realtime:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.kv-realtime-at {
  font-size: 0.62rem;
  color: #949ba4;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.kv-realtime-err {
  font-size: 0.62rem;
  color: #f23f43;
  max-width: 8rem;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kolvip-sig-detail-title {
  font-weight: 700;
  color: #f2f3f5;
}
.kolvip-sig-detail-ch {
  font-size: 0.72rem;
  color: #949ba4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
.kolvip-sig-detail-panel > *:not(.kolvip-sig-detail-head) {
  padding-left: 0.65rem;
  padding-right: 0.65rem;
}
.kolvip-sig-detail-panel > .kv-detail-stack {
  padding-left: 0.65rem;
  padding-right: 0.65rem;
}
.kolvip-sig-detail-name {
  margin: 0.55rem 0 0.35rem;
  font-size: 0.9rem;
}
.kolvip-sig-win-label {
  margin: 0 0 0.25rem;
  font-size: 0.68rem;
  color: #aeb4ff;
  font-weight: 600;
}
.kolvip-sig-notional-band {
  display: flex;
  flex-wrap: wrap;
  gap: 0.65rem 1.1rem;
  align-items: flex-end;
  margin: 0.5rem 0 0.65rem;
  padding: 0.5rem 0.6rem;
  border-radius: 8px;
  border: 1px solid #404249;
  background: rgba(88, 101, 242, 0.06);
}
.kolvip-sig-notional-band b {
  display: block;
  font-size: 0.95rem;
  font-variant-numeric: tabular-nums;
}
.kolvip-sig-notional-band small {
  color: #949ba4;
  font-size: 0.62rem;
}
.kolvip-sig-notional-band-note {
  flex: 1 1 100%;
  margin: 0;
  font-size: 0.65rem;
  color: #72767d;
  line-height: 1.35;
}
.kolvip-sig-cover {
  margin: 0 0 0.35rem;
  font-size: 0.68rem;
  color: #949ba4;
  line-height: 1.35;
}
.kolvip-sig-dedupe,
.kolvip-sig-wl-note {
  margin: 0 0 0.35rem;
  font-size: 0.65rem;
  color: #72767d;
  line-height: 1.35;
}
.kolvip-sig-detail-muted {
  color: #949ba4;
  padding: 0.75rem 0.65rem;
}
.kolvip-sig-kpis {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 0.4rem;
  margin-bottom: 0.5rem;
}
.kolvip-sig-kpis b {
  display: block;
  font-size: 0.95rem;
}
.kolvip-sig-kpis small {
  color: #949ba4;
  font-size: 0.62rem;
}
.kv-wl-note {
  color: #f0b232;
  margin-left: 0.15rem;
}
.kv-open-notional-window {
  margin: 0.35rem 0 0.5rem;
  font-size: 0.9rem;
  color: #9aa0a6;
}
.kv-open-notional-window b {
  margin: 0 0.35rem;
  color: #e8eaed;
}
.kv-open-notional-mean {
  margin: 0 0 0.5rem;
  font-size: 0.68rem;
}
.kv-mean-label {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  color: #b5bac1;
}
.kv-mean-inp {
  width: 4.5rem;
  background: #111214;
  border: 1px solid #404249;
  border-radius: 4px;
  color: #f2f3f5;
  font-size: 0.72rem;
  padding: 0.15rem 0.3rem;
}
.kv-mean-reset {
  margin-left: 0.35rem;
  font-size: 0.62rem;
  padding: 0.12rem 0.35rem;
  border-radius: 4px;
  border: 1px solid #404249;
  background: #2b2d31;
  color: #b5bac1;
  cursor: pointer;
}
.kv-mean-hint {
  margin: 0.25rem 0 0;
  color: #72767d;
  line-height: 1.35;
  padding: 0 !important;
}
h3 {
  margin: 0.65rem 0 0.35rem;
  font-size: 0.78rem;
  color: #b5bac1;
  font-weight: 600;
}
h3 small {
  font-weight: 400;
  color: #949ba4;
}
.kv-live {
  color: #49e57a;
}
.kv-detail-stack {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.45rem;
  min-height: 0;
  margin-top: 0.35rem;
  padding-bottom: 0.65rem;
}
.kv-open-col,
.kv-hist-col {
  flex: 1 1 50%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.kv-open-col {
  border-bottom: 1px solid rgba(64, 66, 73, 0.55);
  padding-bottom: 0.35rem;
}
.kv-section-head {
  flex-shrink: 0;
  margin-top: 0;
}
.kv-snap-block {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  margin-bottom: 0;
}
.kv-snap-sum {
  flex-shrink: 0;
  padding: 0 !important;
  margin: 0 0 0.35rem;
}
.kv-merge-tag {
  font-size: 0.6rem;
  color: #b5bac1;
  background: rgba(88, 101, 242, 0.15);
  border-radius: 3px;
  padding: 0.05rem 0.28rem;
  white-space: nowrap;
}
.kv-merge-tag.mix {
  background: rgba(240, 178, 50, 0.15);
  color: #f0b232;
}
.kv-tbl-wrap {
  flex: 1 1 auto;
  overflow: auto;
  min-height: 0;
  margin-top: 0.2rem;
  scrollbar-width: thin;
  scrollbar-color: #404249 transparent;
}
.kv-tbl {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.72rem;
}
.kv-tbl th,
.kv-tbl td {
  padding: 0.3rem 0.25rem;
  border-bottom: 1px solid #404249;
  text-align: left;
}
.kv-tbl-wrap .kv-tbl thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  background: #1e1f22;
  box-shadow: 0 1px 0 #404249;
}
.kv-tbl .kv-time {
  color: #949ba4;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  font-size: 0.68rem;
}
.kv-merge-cell {
  max-width: 4.5rem;
}
.kv-muted {
  color: #5c6068;
}
.up {
  color: #49e57a;
}
.dn {
  color: #f23f43;
}
.kv-btn-anomaly {
  margin-left: 0.45rem;
  font-size: 0.62rem;
  padding: 0.12rem 0.4rem;
  border-radius: 4px;
  border: 1px solid #f23f43;
  background: transparent;
  color: #f23f43;
  cursor: pointer;
}
.kv-btn-anomaly.on {
  background: rgba(242, 63, 67, 0.2);
}
.kv-path-first-hint {
  margin: 0 0 0.35rem;
  font-size: 0.72rem;
}
.kv-cell-path-first {
  background: rgba(76, 175, 80, 0.2);
  box-shadow: inset 0 0 0 1px rgba(76, 175, 80, 0.35);
}
.kv-row-anomaly {
  background: rgba(242, 63, 67, 0.08);
}
.kv-row-anomaly td:first-child::after {
  content: " ⚠";
  color: #f23f43;
  font-size: 0.65rem;
}
/* 营销快照：布局与登录后一致（未平/历史各列表独立滚动），仅禁用交互 */
.marketing-frozen-panel {
  user-select: none;
}
.marketing-frozen-panel .kv-btn-realtime,
.marketing-frozen-panel .kv-btn-anomaly,
.marketing-frozen-panel .kv-mean-reset,
.marketing-frozen-panel .kv-mean-inp {
  pointer-events: none;
}
</style>
