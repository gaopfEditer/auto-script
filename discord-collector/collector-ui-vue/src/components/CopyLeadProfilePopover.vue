<script setup>
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import {
  onPortraitCacheUpdate,
  prioritizePortraitStats,
  readPortraitCache,
} from "../lib/copyLeadPortraitCache.js";

defineOptions({ name: "CopyLeadProfilePopover" });

const props = defineProps({
  name: { type: String, default: "" },
  range: { type: String, default: "30" },
  visible: { type: Boolean, default: false },
  anchorRect: { type: Object, default: null },
});

const profile = ref(/** @type {Record<string, any>|null} */ (null));
const loading = ref(false);
const error = ref("");
const cachedStats = ref(/** @type {Record<string, any>|null} */ (null));
const trades = ref(/** @type {Record<string, any>[]} */ ([]));
const tradesLoading = ref(false);
let stopCacheListen = () => {};

function applyCached(entry) {
  if (!entry?.profile) return false;
  profile.value = entry.profile;
  cachedStats.value = entry;
  loading.value = false;
  tradesLoading.value = false;
  error.value = "";
  return true;
}

function showFromCache() {
  const name = String(props.name ?? "").trim();
  if (!props.visible || !name) {
    profile.value = null;
    cachedStats.value = null;
    loading.value = false;
    tradesLoading.value = false;
    error.value = "";
    return;
  }
  const hit = readPortraitCache(name, String(props.range || "30"));
  if (applyCached(hit)) return;
  profile.value = null;
  cachedStats.value = null;
  error.value = "";
  loading.value = true;
  tradesLoading.value = true;
  void prioritizePortraitStats(name, String(props.range || "30")).then((entry) => {
    if (!props.visible || String(props.name ?? "").trim() !== name) return;
    if (applyCached(entry || readPortraitCache(name, String(props.range || "30")))) return;
    loading.value = false;
    tradesLoading.value = false;
    error.value = "暂无画像";
  });
}

watch(
  () => [props.visible, props.name, props.range],
  () => showFromCache(),
  { immediate: true },
);

stopCacheListen = onPortraitCacheUpdate(() => {
  if (props.visible && props.name) showFromCache();
});

onBeforeUnmount(() => stopCacheListen());

const cardEl = ref(/** @type {HTMLElement|null} */ (null));
const posStyle = ref(/** @type {Record<string, string>} */ ({ top: "40%", left: "50%" }));

function placeCard() {
  const r = props.anchorRect;
  const el = cardEl.value;
  if (!r || !el) return;
  const h = el.offsetHeight;
  const w = el.offsetWidth;
  const gap = 8;
  let left = r.right + gap;
  if (left + w > window.innerWidth - gap) left = r.left - w - gap;
  if (left < gap) left = Math.max(gap, window.innerWidth - w - gap);
  let top = r.top;
  if (top + h > window.innerHeight - gap) top = window.innerHeight - h - gap;
  if (top < gap) top = gap;
  posStyle.value = { top: `${Math.round(top)}px`, left: `${Math.round(left)}px` };
}

watch(
  () => [props.visible, props.name, props.range, props.anchorRect, profile.value, loading.value, error.value, cachedStats.value, tradesLoading.value],
  async () => {
    if (!props.visible || !props.name) return;
    await nextTick();
    placeCard();
  },
);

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

const coinPreference = computed(() => {
  if (cachedStats.value?.coinPreference) return cachedStats.value.coinPreference;
  return tradesLoading.value ? "—" : "暂无";
});

const winRateText = computed(() => {
  const p = profile.value;
  if (!p) return "暂无";
  const label = p.win_rate_label || (p.win_rate_pct != null ? `${p.win_rate_pct}%` : "暂无");
  const wins = p.performance?.wins;
  const losses = p.performance?.losses;
  if (wins == null && losses == null) return label;
  return `${label}（${wins ?? "–"} 盈 · ${losses ?? "–"} 亏）`;
});

const styleText = computed(() => {
  const p = profile.value;
  const st = p?.style || {};
  const lc = Number(st.long_count);
  const sc = Number(st.short_count);
  const parts = [];
  if (Number.isFinite(lc) && Number.isFinite(sc) && lc + sc > 0) {
    const longShare = lc / (lc + sc);
    const bias = longShare >= 0.65 ? "偏多" : longShare <= 0.35 ? "偏空" : "多空兼顾";
    parts.push(`${bias}（多空 ${st.long_short_ratio || `${lc}:${sc}`}）`);
  } else if (st.long_short_ratio && st.long_short_ratio !== "–") {
    parts.push(`多空 ${st.long_short_ratio}`);
  }
  const perDay = Number(p?.trade_frequency?.per_day);
  if (Number.isFinite(perDay)) {
    const pace = perDay >= 8 ? "高频" : perDay >= 2 ? "中频" : "低频";
    parts.push(`${pace}（${perDay} 单/天）`);
  }
  return parts.join(" · ") || "暂无";
});

const horizonText = computed(() => {
  const h = Number(profile.value?.style?.avg_hold_hours);
  if (!Number.isFinite(h)) return "暂无";
  const kind = h < 24 ? "短线" : h < 24 * 7 ? "中线" : "长线";
  const hold = h >= 48 ? `${Math.round((h / 24) * 10) / 10} 天` : `${h} 小时`;
  return `${kind} · 均持仓 ${hold}`;
});

const exitSizeText = computed(() => {
  const hit = cachedStats.value;
  if (hit && (hit.tp || hit.sl)) return { tp: hit.tp || "暂无盈利样本", sl: hit.sl || "暂无亏损样本", note: hit.note || "" };
  if (tradesLoading.value) return { tp: "—", sl: "—", note: "" };
  return { tp: "暂无盈利样本", sl: "暂无亏损样本", note: "" };
});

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
      ref="cardEl"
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

      <p v-if="loading" class="copy-lead-profile-muted">—</p>
      <p v-else-if="error" class="copy-lead-profile-err">{{ error }}</p>
      <template v-else-if="profile">
        <p v-if="coverageLine" class="copy-lead-profile-cover">{{ coverageLine }}</p>
        <dl class="copy-lead-profile-focus">
          <div>
            <dt>币种偏好</dt>
            <dd>{{ coinPreference }}</dd>
          </div>
          <div>
            <dt>胜率</dt>
            <dd :class="(profile.win_rate_pct ?? 0) >= 50 ? 'up' : profile.win_rate_pct == null ? '' : 'dn'">{{ winRateText }}</dd>
          </div>
          <div>
            <dt>操作风格</dt>
            <dd>{{ styleText }}</dd>
          </div>
          <div>
            <dt>长线短线</dt>
            <dd>{{ horizonText }}</dd>
          </div>
          <div>
            <dt>止盈大小</dt>
            <dd class="up">{{ exitSizeText.tp }}</dd>
          </div>
          <div>
            <dt>止损大小</dt>
            <dd class="dn">{{ exitSizeText.sl }}</dd>
          </div>
        </dl>
        <p v-if="exitSizeText.note" class="copy-lead-profile-note">{{ exitSizeText.note }}</p>
      </template>
    </article>
  </Teleport>
</template>

<style scoped>
.copy-lead-profile {
  position: fixed;
  z-index: 12000;
  width: min(380px, calc(100vw - 16px));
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
  white-space: nowrap;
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

.copy-lead-profile-focus {
  margin: 0;
  display: grid;
  gap: 0.38rem;
}
.copy-lead-profile-focus div {
  display: grid;
  grid-template-columns: 4.6rem 1fr;
  gap: 0.45rem;
  align-items: baseline;
}
.copy-lead-profile-focus dt {
  color: #949ba4;
  font-size: 0.7rem;
}
.copy-lead-profile-focus dd {
  margin: 0;
  color: #f2f3f5;
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
}
.copy-lead-profile-note {
  margin: 0.45rem 0 0;
  color: #949ba4;
  font-size: 0.64rem;
  line-height: 1.4;
}
</style>