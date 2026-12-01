<script setup>
import { computed, inject } from "vue";
import { useHideKolName } from "../composables/useHideKolName.js";

defineOptions({ name: "KolvipSigBloggerDetailPane" });

const props = defineProps({
  channelLabel: { type: String, default: "" },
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
const latestSnap = computed(() => sig.pnlSnapshots?.latest || null);
const snapHistory = computed(() =>
  Array.isArray(sig.pnlSnapshots?.history) ? sig.pnlSnapshots.history.slice(0, 6) : [],
);
const latestSnapRows = computed(() => {
  const rows = latestSnap.value?.rows;
  return Array.isArray(rows) ? rows : [];
});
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
function snapRowKey(r) {
  return `${r.id || ""}-${r.open_time || ""}-${r.symbol || r.coin || ""}`;
}
</script>

<template>
  <aside class="kolvip-sig-detail-panel" aria-label="博主胜率明细">
    <header class="kolvip-sig-detail-head">
      <span class="kolvip-sig-detail-title">博主明细</span>
      <span v-if="displayChannelLabel" class="kolvip-sig-detail-ch" :title="displayChannelLabel"># {{ displayChannelLabel }}</span>
    </header>

    <template v-if="!sig.selectedName">
      <p class="kolvip-sig-detail-muted">在榜单或左侧频道选一位博主</p>
    </template>
    <template v-else>
      <h2 class="kolvip-sig-detail-name">{{ displayBloggerName }}</h2>
      <p v-if="coverageLine" class="kolvip-sig-cover">{{ coverageLine }}</p>
      <p v-if="dedupeNote" class="kolvip-sig-dedupe">{{ dedupeNote }}</p>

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
          <b :class="sig.stat.r >= 0 ? 'up' : 'dn'">{{ sig.fmtR(sig.stat.r) }}</b>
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

      <section v-if="latestSnap" class="kv-snap-block">
        <h3>
          浮动盈亏快照
          <small
            class="kv-time"
            :title="sig.fmtOpenTimeTitle({ at: latestSnap.snapshot_at })"
          >{{ sig.fmtOpenTime({ at: latestSnap.snapshot_at }) }}</small>
        </h3>
        <p class="kolvip-sig-detail-muted kv-snap-sum">
          合计
          <span
            class="n"
            :class="Number(latestSnap.total_unrealized_pnl_pct) >= 0 ? 'up' : 'dn'"
          >
            {{ latestSnap.total_unrealized_pnl_pct != null ? `${latestSnap.total_unrealized_pnl_pct > 0 ? "+" : ""}${latestSnap.total_unrealized_pnl_pct}%` : "–" }}
          </span>
          · {{ latestSnap.open_count ?? 0 }} 笔未平
        </p>
        <ul v-if="latestSnapRows.length" class="kv-snap-open">
          <li v-for="r in latestSnapRows" :key="snapRowKey(r)">
            <span class="kv-snap-main">
              <b>{{ sig.rowCoin(r) }}</b>
              <span class="kv-dot" aria-hidden="true">·</span>
              <span class="kv-snap-side" :class="sig.rowSideUp(r) ? 'up' : 'dn'">{{ sig.sideLabel(r.side) }}</span>
              <span class="kv-dot" aria-hidden="true">·</span>
              <span
                class="kv-time kv-snap-when"
                :title="sig.fmtOpenTimeTitle(r)"
              >{{ sig.fmtOpenTime(r) }}</span>
            </span>
            <span class="kv-snap-tail">
              <span
                v-if="rowMergeHint(r)"
                class="kv-merge-tag"
                :class="r.merge_tag === '混合多空' ? 'mix' : ''"
              >{{ rowMergeHint(r) }}</span>
              <span
                v-if="r.pnl_pct != null"
                class="n"
                :class="Number(r.pnl_pct) >= 0 ? 'up' : 'dn'"
              >{{ Number(r.pnl_pct) > 0 ? "+" : "" }}{{ r.pnl_pct }}%</span>
            </span>
          </li>
        </ul>
        <ul v-if="snapHistory.length > 1" class="kv-snap-hist">
          <li v-for="(h, i) in snapHistory" :key="i">
            <span :title="sig.fmtOpenTimeTitle({ at: h.snapshot_at })">{{
              sig.fmtOpenTime({ at: h.snapshot_at })
            }}</span>
            <span :class="Number(h.total_unrealized_pnl_pct) >= 0 ? 'up' : 'dn'">
              {{ h.total_unrealized_pnl_pct }}%
            </span>
          </li>
        </ul>
      </section>

      <h3>进行中 <span v-if="sig.openList.length" class="kv-live">● {{ sig.openList.length }}</span></h3>
      <p v-if="!sig.openList.length" class="kolvip-sig-detail-muted">无进行中单子</p>
      <div v-else class="kv-open-list">
        <div v-for="s in sig.openList" :key="sig.rowKey(s)" class="kv-open-row">
          <span class="kv-open-main">
            <b>{{ sig.rowCoin(s) }}</b>
            <span class="kv-dot">·</span>
            <span :class="sig.rowSideUp(s) ? 'up' : 'dn'">{{ sig.sideLabel(s.side) }}</span>
            <span class="kv-dot">·</span>
            <span class="kv-time" :title="sig.fmtOpenTimeTitle(s)">{{ sig.fmtOpenTime(s) }}</span>
          </span>
          <span class="kv-open-tail">
            <span v-if="rowMergeHint(s)" class="kv-merge-tag" :class="s.merge_tag === '混合多空' ? 'mix' : ''">{{ rowMergeHint(s) }}</span>
            <span class="n kv-open-px">{{ sig.fmtPrice(s.entry_px ?? s.entry_price ?? s.mark_price) }}</span>
            <span
              class="n"
              :class="sig.rowYieldUp(s) ? 'up' : sig.rowYieldDn(s) ? 'dn' : ''"
            >
              {{ s.pnl_pct != null ? sig.fmtRowYield(s) : "–" }}
            </span>
          </span>
        </div>
      </div>

      <h3>历史单子 <small>{{ historyCountDisplay }}</small></h3>
      <div class="kv-hist-wrap">
        <table class="kv-tbl">
          <thead>
            <tr>
              <th>币种</th>
              <th>方向</th>
              <th>备注</th>
              <th>结果</th>
              <th>收益</th>
              <th>开单时间</th>
              <th>开仓价</th>
              <th>平仓时间</th>
              <th>平仓价</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in sig.history" :key="sig.rowKey(s)">
              <td><b>{{ sig.rowCoin(s) }}</b></td>
              <td :class="sig.rowSideUp(s) ? 'up' : 'dn'">{{ sig.sideLabel(s.side) }}</td>
              <td class="kv-merge-cell">
                <span v-if="rowMergeHint(s)" class="kv-merge-tag" :class="s.merge_tag === '混合多空' ? 'mix' : ''">{{ rowMergeHint(s) }}</span>
                <span v-else class="kv-muted">–</span>
              </td>
              <td>{{ s.status }}</td>
              <td
                class="n"
                :class="sig.rowYieldUp(s) ? 'up' : sig.rowYieldDn(s) ? 'dn' : ''"
              >
                {{ sig.fmtRowYield(s) }}
              </td>
              <td class="kv-time" :title="sig.fmtOpenTimeTitle(s)">{{ sig.fmtOpenTime(s) }}</td>
              <td class="n">{{ sig.fmtPrice(s.entry_px) }}</td>
              <td class="kv-time" :title="sig.fmtCloseTimeTitle(s)">{{ sig.fmtCloseTime(s) }}</td>
              <td class="n">{{ sig.fmtPrice(s.exit_px) }}</td>
            </tr>
          </tbody>
        </table>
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
.kolvip-sig-detail-head {
  padding: 0.55rem 0.65rem;
  border-bottom: 1px solid rgba(0, 0, 0, 0.35);
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  align-items: baseline;
  flex-shrink: 0;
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
.kolvip-sig-detail-name {
  margin: 0.55rem 0 0.35rem;
  font-size: 0.9rem;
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
.kv-snap-block {
  margin-bottom: 0.25rem;
}
.kv-snap-sum {
  padding: 0 !important;
  margin: 0 0 0.35rem;
}
.kv-snap-open {
  list-style: none;
  margin: 0 0 0.35rem;
  padding: 0;
  font-size: 0.68rem;
  max-height: none;
  overflow: visible;
}
.kv-snap-open li {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 0.5rem;
  align-items: baseline;
  justify-content: space-between;
  padding: 0.18rem 0;
  border-bottom: 1px solid rgba(64, 66, 73, 0.45);
}
.kv-snap-main,
.kv-open-main {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.2rem;
  min-width: 0;
}
.kv-snap-tail,
.kv-open-tail {
  display: inline-flex;
  align-items: baseline;
  gap: 0.35rem;
  flex-shrink: 0;
}
.kv-snap-side {
  font-size: 0.65rem;
}
.kv-snap-when {
  font-size: 0.65rem;
}
.kv-dot {
  color: #5c6068;
  user-select: none;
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
.kv-snap-hist {
  list-style: none;
  margin: 0 0 0.5rem;
  padding: 0;
  font-size: 0.68rem;
  color: #949ba4;
}
.kv-snap-hist li {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.12rem 0;
}
.kv-open-list {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  margin-bottom: 0.35rem;
  max-height: 240px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #404249 transparent;
}
.kv-open-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 0.5rem;
  justify-content: space-between;
  align-items: baseline;
  font-size: 0.72rem;
  padding: 0.22rem 0;
  border-bottom: 1px solid rgba(64, 66, 73, 0.45);
}
.kv-open-px {
  color: #949ba4;
  font-size: 0.68rem;
}
.kv-hist-wrap {
  flex: 1;
  overflow: auto;
  min-height: 0;
  padding-bottom: 0.75rem;
  margin-top: 0.25rem;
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
</style>