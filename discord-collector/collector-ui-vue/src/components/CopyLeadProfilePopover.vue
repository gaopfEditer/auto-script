<script setup>
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useCopyLeadProfile } from "../composables/useCopyLeadProfile.js";

defineOptions({ name: "CopyLeadProfilePopover" });

const props = defineProps({
  name: { type: String, default: "" },
  range: { type: String, default: "30" },
  visible: { type: Boolean, default: false },
  anchorRect: { type: Object, default: null },
});

const { profile, loading, error, load, clear } = useCopyLeadProfile(props.name, props.range);

watch(
  () => [props.visible, props.name, props.range],
  ([vis, name]) => {
    if (vis && name) void load();
    if (!vis) clear();
  },
  { immediate: true },
);

onBeforeUnmount(() => clear());

const posStyle = computed(() => {
  const r = props.anchorRect;
  if (!r) return { top: "40%", left: "50%" };
  const top = Math.min(r.bottom + 6, window.innerHeight - 320);
  const left = Math.min(Math.max(8, r.left), window.innerWidth - 300);
  return { top: `${top}px`, left: `${left}px` };
});

function fmtIsoShort(iso) {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtScale(scale) {
  if (!scale?.value) return null;
  const v = Number(scale.value);
  if (!Number.isFinite(v)) return null;
  const src = scale.source ? ` · ${scale.source}` : "";
  if (v >= 10000) return `${Math.round(v)} U${src}`;
  return `${Math.round(v * 10) / 10} U${src}`;
}

const coverageLine = computed(() => {
  const w = profile.value?.window;
  if (!w) return "";
  const from = fmtIsoShort(w.coverage_from);
  const to = fmtIsoShort(w.coverage_to);
  if (from === "–" && to === "–") {
    return `${w.label || "统计窗口"} · 本地无成交时间戳`;
  }
  const days = w.coverage_days != null ? `，覆盖约 ${w.coverage_days} 天` : "";
  const note =
    w.local_all || props.range === "all"
      ? " · 「全部」= 本地已同步数据（Operate last_90d + cards.db）"
      : w.api_note
        ? ` · ${w.api_note}`
        : "";
  return `数据覆盖 ${from} ～ ${to}${days} · ${w.label || "–"}${note}`;
});
</script>

<template>
  <Teleport to="body">
    <article
      v-if="visible && name"
      class="copy-lead-profile"
      :style="posStyle"
      role="tooltip"
      :aria-label="`${name} 带单画像`"
      @click.stop
    >
      <header class="copy-lead-profile-head">
        <b>带单员画像</b>
        <small>{{ name }}</small>
      </header>

      <p v-if="loading" class="copy-lead-profile-muted">加载画像…</p>
      <p v-else-if="error" class="copy-lead-profile-err">{{ error }}</p>
      <template v-else-if="profile">
        <p
          v-if="profile.portrait || profile.summary"
          class="copy-lead-profile-portrait"
        >
          {{ profile.portrait || profile.summary }}
        </p>
        <p
          v-else-if="profile.tip1"
          class="copy-lead-profile-tip"
        >
          备注：{{ profile.tip1 }}
        </p>

        <p class="copy-lead-profile-cover">{{ coverageLine }}</p>

        <div class="copy-lead-profile-grid">
          <div>
            <b :class="(profile.win_rate_pct ?? 0) >= 50 ? 'up' : profile.win_rate_pct == null ? '' : 'dn'">
              {{ profile.win_rate_label || "–" }}
            </b>
            <small>胜率</small>
          </div>
          <div>
            <b>{{ profile.trade_frequency?.per_week ?? "–" }}</b>
            <small>均每周信号</small>
          </div>
          <div>
            <b>{{ profile.trade_frequency?.per_day ?? "–" }}</b>
            <small>均每日信号</small>
          </div>
          <div>
            <b>{{ fmtScale(profile.scale) || "暂无规模字段" }}</b>
            <small>资产/开单规模</small>
          </div>
        </div>

        <ul class="copy-lead-profile-list">
          <li>
            已结算 <b>{{ profile.settled_trips ?? 0 }}</b> 回合 · 进行中
            <b>{{ profile.open_positions ?? 0 }}</b>
          </li>
          <li>
            累计 R <b :class="(profile.performance?.sum_r ?? 0) >= 0 ? 'up' : 'dn'">{{ profile.performance?.sum_r ?? "–" }}</b>
            · 均 R <b>{{ profile.performance?.avg_r ?? "–" }}</b>
          </li>
          <li v-if="profile.performance?.sum_net_u_5 != null">
            累计净 U（5x） <b>{{ profile.performance.sum_net_u_5 }}U</b>
          </li>
          <li>
            多空 <b>{{ profile.style?.long_short_ratio ?? "–" }}</b>
            <span v-if="profile.style?.avg_hold_hours != null">
              · 均持仓 <b>{{ profile.style.avg_hold_hours }}h</b>
            </span>
          </li>
          <li v-if="profile.style?.avg_open_notional_u != null">
            开仓名义 USDT 均值 <b>{{ profile.style.avg_open_notional_u }}</b>
            <span v-if="profile.style?.notional_sample_size">
              （{{ profile.style.notional_sample_size }} 笔可核对）
            </span>
          </li>
        </ul>
      </template>
    </article>
  </Teleport>
</template>

<style scoped>
.copy-lead-profile {
  position: fixed;
  z-index: 12000;
  width: min(288px, calc(100vw - 16px));
  background: #1e1f22;
  border: 1px solid #5865f2;
  border-radius: 10px;
  padding: 0.65rem 0.75rem 0.7rem;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
  pointer-events: none;
  font-size: 0.78rem;
  color: #dbdee1;
  line-height: 1.4;
}
.copy-lead-profile-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.35rem;
}
.copy-lead-profile-head b {
  font-size: 0.82rem;
}
.copy-lead-profile-head small {
  color: #949ba4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.copy-lead-profile-portrait {
  margin: 0 0 0.45rem;
  font-size: 0.74rem;
  color: #e3e5e8;
  line-height: 1.45;
}
.copy-lead-profile-tip {
  margin: 0 0 0.35rem;
  font-size: 0.7rem;
  color: #b5bac1;
}
.copy-lead-profile-cover {
  margin: 0 0 0.45rem;
  font-size: 0.68rem;
  color: #949ba4;
}
.copy-lead-profile-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0.35rem 0.5rem;
  margin-bottom: 0.45rem;
}
.copy-lead-profile-grid div {
  background: #2b2d31;
  border-radius: 6px;
  padding: 0.35rem 0.45rem;
}
.copy-lead-profile-grid b {
  display: block;
  font-size: 0.88rem;
  font-variant-numeric: tabular-nums;
}
.copy-lead-profile-grid small {
  color: #949ba4;
  font-size: 0.62rem;
}
.copy-lead-profile-list {
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: 0.72rem;
  color: #b5bac1;
}
.copy-lead-profile-list li {
  margin: 0.2rem 0;
}
.copy-lead-profile-list b {
  color: #dbdee1;
  font-variant-numeric: tabular-nums;
}
.up {
  color: #49e57a;
}
.dn {
  color: #f23f43;
}
.copy-lead-profile-muted {
  color: #949ba4;
  margin: 0;
}
.copy-lead-profile-err {
  color: #f23f43;
  margin: 0;
}
</style>