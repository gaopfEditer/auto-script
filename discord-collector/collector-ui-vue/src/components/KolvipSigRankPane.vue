<script setup>
import { computed, inject, onBeforeUnmount, ref, watch } from "vue";
import { scheduleIdlePortraitStats } from "../lib/copyLeadPortraitCache.js";
import { useHideKolName } from "../composables/useHideKolName.js";
import CopyLeadProfilePopover from "./CopyLeadProfilePopover.vue";
import { useDeployLoginGate } from "../composables/useDeployLoginGate.js";

defineOptions({ name: "KolvipSigRankPane" });

/** @type {ReturnType<import('../composables/useKolvipSig.js').useKolvipSig>} */
const sig = inject("kolvipSig");
if (!sig) throw new Error("kolvipSig provide missing");

const { hideKolControlVisible, hideKolName, toggleHideKol, maskKolChannelLabel } = useHideKolName();

/** @param {{ name?: string, sigSource?: string }} row */
const deployLoginGate = useDeployLoginGate();

function pickRow(row) {
  if (!deployLoginGate.requireLogin("查看频道详情需要先登录")) return;
  if (row?.name) sig.pickBlogger(row.name, row.sigSource || "");
}

/** @param {{ sigSource?: string, sourceTag?: string }} row */
function isCopyLeadRow(row) {
  return row?.sigSource === "binance_copy" || row?.sourceTag === "实时带单" || row?.sourceTag === "币安带单";
}

const hoverName = ref("");
const hoverVisible = ref(false);
const hoverRect = ref(/** @type {DOMRect|null} */ (null));
let hoverHideTimer = 0;

/** @param {{ name?: string }} row @param {MouseEvent} ev */
function onRowEnter(row, ev) {
  if (!isCopyLeadRow(row) || !row?.name) return;
  clearTimeout(hoverHideTimer);
  hoverName.value = row.name;
  const li = /** @type {HTMLElement} */ (ev.currentTarget);
  hoverRect.value = li.getBoundingClientRect();
  hoverVisible.value = true;
}

function onRowLeave() {
  clearTimeout(hoverHideTimer);
  hoverHideTimer = window.setTimeout(() => {
    hoverVisible.value = false;
  }, 120);
}


const copyLeadNames = computed(() =>
  [...(sig.rankedList || []), ...(sig.moreList || [])]
    .filter((row) => isCopyLeadRow(row))
    .map((row) => String(row?.name || "").trim())
    .filter(Boolean),
);

let idlePortraitTimer = 0;
watch(
  [copyLeadNames, () => sig.range],
  () => {
    clearTimeout(idlePortraitTimer);
    idlePortraitTimer = window.setTimeout(() => {
      scheduleIdlePortraitStats(copyLeadNames.value, String(sig.range || "30"));
    }, 400);
  },
  { immediate: true },
);

onBeforeUnmount(() => clearTimeout(idlePortraitTimer));

</script>

<template>
  <div class="kv-sig-rank-pane">
    <div class="kv-sig-seg">
      <button
        v-for="(label, key) in sig.rangeLabels"
        :key="key"
        type="button"
        class="kv-sig-seg-btn"
        :class="{ on: sig.range === key }"
        @click="sig.setRange(key)"
      >
        {{ label }}
      </button>
      <button type="button" class="kv-sig-sync" :disabled="sig.syncing" @click="sig.onSync()">
        {{ sig.syncing ? "同步中…" : "同步选中源" }}
      </button>
      <button
        v-if="hideKolControlVisible"
        type="button"
        class="kv-hide-kol-btn"
        :class="{ on: hideKolName }"
        :title="hideKolName ? '显示 KOL 频道名称' : '隐藏 KOL 频道名称，便于本地截图调试'"
        @click="toggleHideKol"
      >
        {{ hideKolName ? "显示频道名称" : "隐藏频道名称" }}
      </button>
      <span v-if="sig.rank?.open != null" class="kv-sig-live">● {{ sig.rank.open }} 单进行中</span>
      <span v-if="sig.meta?.lastSyncAt" class="kv-sig-meta">同步 {{ sig.meta.lastSyncAt }}</span>
    </div>

    <div class="kv-sig-sources" role="group" aria-label="数据来源">
      <span class="kv-sig-sources-label">来源</span>
      <label
        v-for="(label, key) in sig.sourceLabels"
        :key="key"
        class="kv-sig-src"
        :class="{ on: sig.sourceFlags[key] }"
      >
        <input
          type="checkbox"
          :checked="sig.sourceFlags[key]"
          @change="sig.toggleSource(key)"
        />
        {{ label }}
      </label>
      <span v-if="sig.meta?.operateBase" class="kv-sig-operate" :title="String(sig.meta.operateBase)">
        Operate {{ String(sig.meta.operateBase).replace(/^https?:\/\//, "") }}
      </span>
    </div>

    <p v-if="sig.error" class="kv-sig-err">{{ sig.error }}</p>

    <p v-else-if="sig.loading && !sig.rank" class="kv-sig-muted">加载中…</p>

    <div v-else class="kv-sig-rank-body" :class="{ 'is-switching': sig.rankSwitching }">
      <div v-if="sig.rankSwitching" class="kv-sig-rank-loading" aria-live="polite">
        <span class="kv-sig-spinner" aria-hidden="true" />
        加载 {{ sig.rangeLabels[sig.range] }}…
      </div>
      <p class="kv-sig-hint">
        巨鲸口径与 kolvip「博主胜率分析」一致；实时带单来自本地 python-ai-operate（开平回合）；「全部」=
        本地 Operate + cards.db 已同步回合（覆盖见明细/画像）。Telegram 为 channel_profiles /eval 汇总。实时带单行悬停可查看带单员画像。
      </p>
      <section class="card">
        <h2>榜单 <small>上榜需 ≥ {{ sig.rank?.min_count ?? 5 }} 单有结果</small></h2>
        <ul>
          <li
            v-for="(row, i) in sig.rankedList"
            :key="`${row.sigSource || ''}-${row.name}`"
            class="kv-sig-row"
            :class="{ on: row.name === sig.selectedName, 'kv-copy-lead': isCopyLeadRow(row) }"
            @click="pickRow(row)"
            @mouseenter="onRowEnter(row, $event)"
            @mouseleave="onRowLeave"
            @focusin="onRowEnter(row, $event)"
            @focusout="onRowLeave"
          >
            <span class="rk">{{ ["🥇", "🥈", "🥉"][i] || i + 1 }}</span>
            <div class="t">
              <b
                >{{ maskKolChannelLabel(row.name, i)
                }}<span v-if="row.sourceTag" class="kv-sig-tag">{{
                  row.sourceTag === "币安带单" ? "实时带单" : row.sourceTag
                }}</span></b
              >
              <small>{{ sig.fmtRankSubtitle(row) }}</small>
            </div>
            <span class="wr kv-sig-yield" :class="sig.rankYieldTone(row)">
              {{ sig.fmtRankYield(row) }}
            </span>
            <span v-if="row.memberAccess === 'history'" class="kv-sig-lock" title="前10：近24h模糊"
              >部分</span
            >
          </li>
        </ul>
        <template v-if="sig.moreList.length">
          <h3>样本不足</h3>
          <ul>
            <li
              v-for="(row, j) in sig.moreList"
              :key="'m-' + (row.sigSource || '') + row.name"
              class="kv-sig-row alt"
              :class="{ on: row.name === sig.selectedName, 'kv-copy-lead': isCopyLeadRow(row) }"
              @click="pickRow(row)"
              @mouseenter="onRowEnter(row, $event)"
              @mouseleave="onRowLeave"
              @focusin="onRowEnter(row, $event)"
              @focusout="onRowLeave"
            >
              <span class="rk">–</span>
              <div class="t">
                <b
                  >{{ maskKolChannelLabel(row.name, sig.rankedList.length + j)
                  }}<span v-if="row.sourceTag" class="kv-sig-tag">{{
                    row.sourceTag === "币安带单" ? "实时带单" : row.sourceTag
                  }}</span></b
                >
                <small>{{ sig.fmtRankSubtitle(row) }}</small>
              </div>
              <span class="wr kv-sig-yield" :class="sig.rankYieldTone(row)">{{ sig.fmtRankYield(row) }}</span>
            </li>
          </ul>
        </template>
      </section>
    </div>

    <CopyLeadProfilePopover
      :name="hoverName"
      :range="sig.range"
      :visible="hoverVisible"
      :anchor-rect="hoverRect"
    />
  </div>
</template>

<style scoped>
.kv-sig-rank-pane {
  padding: 0.75rem 1rem 1.25rem;
  color: #dbdee1;
  max-width: 720px;
}
.kv-sig-rank-body {
  position: relative;
}
.kv-sig-rank-body.is-switching .card {
  opacity: 0.45;
  pointer-events: none;
  user-select: none;
}
.kv-sig-rank-loading {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 2.5rem;
  gap: 0.5rem;
  font-size: 0.82rem;
  color: #dbdee1;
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
.kv-sig-seg {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-wrap: wrap;
  margin-bottom: 0.45rem;
}
.kv-sig-sources {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.45rem;
  margin-bottom: 0.75rem;
  font-size: 0.78rem;
}
.kv-sig-sources-label {
  color: #949ba4;
  font-weight: 600;
}
.kv-sig-src {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.2rem 0.45rem;
  border-radius: 6px;
  border: 1px solid #404249;
  background: #2b2d31;
  color: #b5bac1;
  cursor: pointer;
  user-select: none;
}
.kv-sig-src.on {
  border-color: #5865f2;
  background: rgba(88, 101, 242, 0.12);
  color: #dbdee1;
}
.kv-sig-src input {
  accent-color: #5865f2;
}
.kv-sig-operate {
  font-size: 0.7rem;
  color: #72767d;
  margin-left: 0.15rem;
}
.kv-sig-tag {
  margin-left: 0.35rem;
  font-size: 0.62rem;
  font-weight: 600;
  color: #949ba4;
  vertical-align: middle;
}
.kv-sig-seg-btn {
  padding: 0.35rem 0.75rem;
  border-radius: 8px;
  border: 1px solid #404249;
  background: #2b2d31;
  color: #949ba4;
  cursor: pointer;
  font-weight: 600;
  font-size: 0.82rem;
}
.kv-sig-seg-btn.on {
  background: #5865f2;
  border-color: #5865f2;
  color: #fff;
}
.kv-sig-sync {
  margin-left: 0.25rem;
  padding: 0.35rem 0.65rem;
  border-radius: 8px;
  border: none;
  background: #404249;
  color: #dbdee1;
  font-size: 0.78rem;
  cursor: pointer;
}
.kv-sig-sync:disabled {
  opacity: 0.55;
  cursor: default;
}
.kv-sig-live {
  font-size: 0.75rem;
  color: #49e57a;
}
.kv-sig-meta {
  font-size: 0.72rem;
  color: #949ba4;
}
.kv-sig-hint {
  font-size: 0.78rem;
  color: #949ba4;
  margin: 0 0 0.75rem;
  line-height: 1.45;
}
.kv-sig-lock {
  font-size: 0.65rem;
  color: #faa61a;
  border: 1px solid #faa61a55;
  border-radius: 4px;
  padding: 0 0.25rem;
  margin-left: 0.25rem;
}
.card {
  background: #2b2d31;
  border: 1px solid #404249;
  border-radius: 10px;
  padding: 0.85rem 1rem;
}
.card h2,
.card h3 {
  margin: 0 0 0.65rem;
  font-size: 0.95rem;
}
.card h3 {
  margin-top: 1rem;
  font-size: 0.85rem;
  color: #b5bac1;
}
.kv-sig-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 0.35rem;
  border-radius: 6px;
  cursor: pointer;
  list-style: none;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
}
.kv-sig-row:hover,
.kv-sig-row.on {
  background: rgba(88, 101, 242, 0.15);
}
.kv-sig-row.kv-copy-lead {
  position: relative;
}
.kv-sig-row .rk {
  width: 1.5rem;
  text-align: center;
  flex-shrink: 0;
}
.kv-sig-row .t {
  flex: 1;
  min-width: 0;
}
.kv-sig-row .t b {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kv-sig-row .t small {
  color: #949ba4;
  font-size: 0.68rem;
}
.kv-sig-row .wr {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.up {
  color: #49e57a;
}
.dn {
  color: #f23f43;
}
.muted {
  color: #949ba4;
}
.kv-sig-err {
  color: #f23f43;
}
.kv-sig-muted {
  color: #949ba4;
}

.kv-hide-kol-btn {
  margin-left: 0.25rem;
  padding: 0.35rem 0.65rem;
  border-radius: 8px;
  border: 1px solid #404249;
  background: #2b2d31;
  color: #b5bac1;
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
}
.kv-hide-kol-btn.on {
  border-color: #5865f2;
  background: rgba(88, 101, 242, 0.18);
  color: #aeb4ff;
}
</style>
