<script setup>
import { computed, inject, ref, watch } from "vue";
import { sigSourcesParam } from "../lib/kolvipSigApi.js";
import { fetchSignalChannelProfilesLive } from "../lib/signalChannelProfileApi.js";
import { useHideKolName } from "../composables/useHideKolName.js";

defineOptions({ name: "SignalChannelProfilePane" });

/** @type {ReturnType<import('../composables/useKolvipSig.js').useKolvipSig>} */
const sig = inject("kolvipSig");
if (!sig) throw new Error("kolvipSig provide missing");

const { maskKolName, maskKolChannelLabel } = useHideKolName();

const loading = ref(false);
const error = ref("");
const report = ref(/** @type {Record<string, unknown>|null} */ (null));
const selectedKey = ref("");

let fetchGen = 0;

const channels = computed(() => {
  const list = report.value?.channels;
  return Array.isArray(list) ? list : [];
});

const orderedChannels = computed(() =>
  [...channels.value].sort(
    (a, b) => Number(a.rankOrder ?? 9999) - Number(b.rankOrder ?? 9999),
  ),
);

const selected = computed(() => {
  const key = selectedKey.value;
  if (!key) return orderedChannels.value[0] ?? null;
  return (
    orderedChannels.value.find((c) => channelKey(c) === key) ?? orderedChannels.value[0] ?? null
  );
});

/** @param {Record<string, unknown>} ch */
function channelKey(ch) {
  return `${ch.sigSource || ch.kind}:${ch.id || ch.name}`;
}

function kindLabel(ch) {
  const tag = ch.sourceTag;
  if (tag) return String(tag);
  if (ch.kind === "telegram") return "Telegram";
  if (ch.kind === "copy") return "跟单";
  if (ch.kind === "kolvip") return "巨鲸";
  return String(ch.kind ?? "");
}

function fmtScore(v) {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  return String(Math.round(Number(v)));
}

function fmtPct(v, signed = false) {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  const n = Number(v);
  const sign = signed && n > 0 ? "+" : "";
  return `${sign}${n}%`;
}

function riskClass(level) {
  const s = String(level ?? "");
  if (s.includes("较低")) return "risk-low";
  if (s.includes("较高")) return "risk-high";
  return "risk-mid";
}

async function loadProfiles() {
  const gen = ++fetchGen;
  loading.value = true;
  error.value = "";
  try {
    const range = String(sig.range || "30");
    const sources = sigSourcesParam(sig.sourceFlags);
    const j = await fetchSignalChannelProfilesLive(range, sources);
    if (gen !== fetchGen) return;
    if (!j?.ok) throw new Error(j?.error || "加载失败");
    report.value = j.report ?? null;
    const list = Array.isArray(j.report?.channels) ? j.report.channels : [];
    if (list.length && !selectedKey.value) {
      selectedKey.value = channelKey(list[0]);
    }
  } catch (e) {
    if (gen !== fetchGen) return;
    error.value = e instanceof Error ? e.message : String(e);
    report.value = null;
  } finally {
    if (gen === fetchGen) loading.value = false;
  }
}

watch(
  () => [sig.range, sig.sourceFlags.kolvip, sig.sourceFlags.copy, sig.sourceFlags.telegram, sig.rank?.list?.length],
  () => {
    void loadProfiles();
  },
  { immediate: true },
);

/** @param {Record<string, unknown>} row */
function pickRow(row) {
  selectedKey.value = channelKey(row);
}
</script>

<template>
  <div class="scp-pane">
    <p class="scp-pane-hint">
      与上方榜单同一窗口与数据来源；综合评分由各频道<strong>本地 history</strong>已结算回合计算（胜率、回撤、期望等），便于对照进场时机。
    </p>
    <p v-if="error" class="scp-err">{{ error }}</p>
    <p v-else-if="loading && !report" class="scp-muted">按榜单筛选计算画像…</p>

    <div v-else-if="report" class="scp-grid">
      <aside class="scp-rail card">
        <h2>榜单频道 <small>{{ orderedChannels.length }} 个</small></h2>
        <p v-if="report.periodLabel" class="scp-meta">{{ report.periodLabel }}</p>
        <ul class="scp-list">
          <li
            v-for="(row, i) in orderedChannels"
            :key="channelKey(row)"
            class="scp-row"
            :class="{ on: selected && channelKey(selected) === channelKey(row), dim: row.ranked === false }"
            @click="pickRow(row)"
          >
            <span class="scp-row-rk">{{
              row.ranked === false
                ? "–"
                : orderedChannels.slice(0, i + 1).filter((r) => r.ranked !== false).length
            }}</span>
            <span class="scp-row-score">{{ fmtScore(row.score) }}</span>
            <div class="t">
              <b>{{ maskKolChannelLabel(String(row.name ?? "—"), i) }}</b>
              <small>{{ kindLabel(row) }} · 样本 {{ row.sampleSize ?? "—" }}</small>
            </div>
          </li>
        </ul>
      </aside>

      <section v-if="selected" class="scp-detail card">
        <header class="scp-detail-head">
          <div>
            <p class="scp-kicker">频道评估</p>
            <h2>{{ maskKolName(String(selected.name ?? "—")) }}</h2>
            <p class="scp-kind">{{ kindLabel(selected) }}</p>
          </div>
          <div class="scp-score-block">
            <span class="scp-big-score">{{ fmtScore(selected.score) }}</span>
            <span class="scp-score-unit">/ 100</span>
            <p class="scp-risk" :class="riskClass(selected.riskLevel)">
              风险等级 {{ selected.riskLevel ?? "—" }}
            </p>
          </div>
        </header>

        <h3>核心指标</h3>
        <table class="scp-table">
          <tbody>
            <tr><th>窗口胜率</th><td>{{ fmtPct(selected.winRatePct) }}</td></tr>
            <tr><th>盈利因子</th><td>{{ selected.profitFactor ?? "—" }}</td></tr>
            <tr><th>最大回撤</th><td>{{ fmtPct(selected.maxDrawdownPct) }}</td></tr>
            <tr><th>单笔期望</th><td>{{ fmtPct(selected.expectancyPct, true) }}</td></tr>
            <tr><th>窗口累计</th><td>{{ fmtPct(selected.cumulativePct, true) }}</td></tr>
            <tr>
              <th>平均持仓</th>
              <td>{{ selected.avgHoldHours != null ? `${selected.avgHoldHours} 小时` : "—" }}</td>
            </tr>
            <tr><th>样本笔数</th><td>{{ selected.sampleSize ?? "—" }}</td></tr>
          </tbody>
        </table>

        <h3>交易行为</h3>
        <ul class="scp-bullets">
          <li>多空偏好：{{ selected.longShortBias ?? "—" }}</li>
          <li>交易风格：{{ selected.tradingStyle ?? "—" }}</li>
          <li>
            主要币种：{{
              Array.isArray(selected.topSymbols) && selected.topSymbols.length
                ? selected.topSymbols.join("、")
                : "—"
            }}
          </li>
          <li>加仓习惯：{{ selected.addonHabit ?? "—" }}</li>
          <li>风险特征：{{ selected.riskTail ?? "—" }}</li>
        </ul>

        <h3>系统评估 · {{ selected.verdict ?? "—" }}</h3>
        <ul class="scp-bullets">
          <li v-for="(b, idx) in selected.assessment || []" :key="idx">{{ b }}</li>
        </ul>
      </section>
    </div>
  </div>
</template>

<style scoped>
.scp-pane {
  padding: 0 0.25rem 1rem;
}
.scp-pane-hint {
  font-size: 0.84rem;
  color: #949ba4;
  margin: 0 0 0.75rem;
  line-height: 1.45;
}
.scp-err {
  color: #f23f42;
  font-size: 0.88rem;
}
.scp-muted {
  color: #949ba4;
  font-size: 0.88rem;
}
.scp-grid {
  display: grid;
  grid-template-columns: minmax(240px, 300px) 1fr;
  gap: 1rem;
  align-items: start;
}
@media (max-width: 900px) {
  .scp-grid {
    grid-template-columns: 1fr;
  }
}
.card {
  background: #2b2d31;
  border: 1px solid #404249;
  border-radius: 10px;
  padding: 0.85rem 1rem;
}
.scp-rail h2 {
  margin: 0 0 0.35rem;
  font-size: 1rem;
  color: #dbdee1;
}
.scp-rail h2 small {
  color: #949ba4;
  font-weight: 500;
}
.scp-meta {
  margin: 0 0 0.5rem;
  font-size: 0.75rem;
  color: #949ba4;
}
.scp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 55vh;
  overflow-y: auto;
}
.scp-row {
  display: flex;
  gap: 0.45rem;
  align-items: center;
  padding: 0.5rem 0.4rem;
  border-radius: 8px;
  cursor: pointer;
  border: 1px solid transparent;
}
.scp-row.dim .scp-row-rk {
  opacity: 0.5;
}
.scp-row:hover {
  background: #1e1f22;
}
.scp-row.on {
  border-color: #5865f2;
  background: #1e1f22;
}
.scp-row-rk {
  min-width: 1.25rem;
  text-align: center;
  font-size: 0.8rem;
  color: #949ba4;
}
.scp-row-score {
  min-width: 1.75rem;
  text-align: center;
  font-weight: 700;
  font-size: 0.9rem;
  color: #57f287;
}
.scp-row .t b {
  display: block;
  font-size: 0.88rem;
  color: #dbdee1;
}
.scp-row .t small {
  color: #949ba4;
  font-size: 0.76rem;
}
.scp-detail-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 0.75rem;
}
.scp-kicker {
  margin: 0;
  font-size: 0.78rem;
  color: #949ba4;
}
.scp-detail h2 {
  margin: 0.15rem 0;
  font-size: 1.2rem;
  color: #dbdee1;
}
.scp-kind {
  margin: 0;
  font-size: 0.8rem;
  color: #949ba4;
}
.scp-score-block {
  text-align: right;
}
.scp-big-score {
  font-size: 2.2rem;
  font-weight: 800;
  line-height: 1;
  color: #57f287;
}
.scp-score-unit {
  font-size: 0.9rem;
  color: #949ba4;
}
.scp-risk {
  margin: 0.35rem 0 0;
  font-size: 0.86rem;
  font-weight: 600;
}
.scp-risk.risk-low {
  color: #57f287;
}
.scp-risk.risk-mid {
  color: #f0b232;
}
.scp-risk.risk-high {
  color: #f23f42;
}
.scp-detail h3 {
  margin: 1rem 0 0.45rem;
  font-size: 0.92rem;
  color: #b5bac1;
}
.scp-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.88rem;
}
.scp-table th {
  text-align: left;
  padding: 0.35rem 0.5rem 0.35rem 0;
  color: #949ba4;
  font-weight: 500;
  width: 40%;
}
.scp-table td {
  padding: 0.35rem 0;
  font-weight: 600;
  color: #dbdee1;
}
.scp-bullets {
  margin: 0;
  padding-left: 1.1rem;
  font-size: 0.88rem;
  line-height: 1.55;
  color: #dbdee1;
}
</style>