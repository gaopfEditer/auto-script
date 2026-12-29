<script setup>
import { computed, onMounted, ref } from "vue";
import {
  deleteHourlyDivergenceSignal,
  fetchHourlyDivergenceSignals,
  patchHourlyDivergenceSignal,
} from "../lib/hourlyDivergenceSignalsApi.js";

defineOptions({ name: "HourlyDivergenceBoardView" });

const loading = ref(false);
const error = ref("");
const dataPath = ref("");
/** @type {import('vue').Ref<Array<Record<string, unknown>>>} */
const rows = ref([]);
const filterSymbol = ref("");
const filterInterval = ref("");
const filterPushed = ref("");
const filterLifecycle = ref("");

const displaySymbol = computed(() => filterSymbol.value.trim().toUpperCase());

async function load() {
  loading.value = true;
  error.value = "";
  try {
    const data = await fetchHourlyDivergenceSignals({
      limit: 300,
      symbol: displaySymbol.value || undefined,
      interval: filterInterval.value.trim() || undefined,
      pushed: filterPushed.value || undefined,
      lifecycle: filterLifecycle.value || undefined,
    });
    dataPath.value = String(data.path ?? "");
    rows.value = Array.isArray(data.signals) ? data.signals : [];
  } catch (e) {
    error.value = String(e?.message ?? e);
    rows.value = [];
  } finally {
    loading.value = false;
  }
}

/**
 * @param {Record<string, unknown>} row
 */
function tagsLabel(row) {
  const tags = row.tags;
  if (Array.isArray(tags) && tags.length) return tags.join("、");
  return "—";
}

/**
 * @param {Record<string, unknown>} row
 */
function indicatorsLabel(row) {
  const ind = row.indicators;
  if (Array.isArray(ind) && ind.length) return ind.join("·");
  return "—";
}

/** @param {Record<string, unknown>} row */
function lifecycleLabel(row) {
  if (row.lifecycle_label) return String(row.lifecycle_label);
  const lc = String(row.lifecycle ?? "confirmed");
  if (lc === "candidate") return "伪-候选";
  if (lc === "invalidated") return "已失效";
  return "真-已确认";
}

/** @param {Record<string, unknown>} row */
function directionLabel(row) {
  if (row.direction_zh_display) return String(row.direction_zh_display);
  const lc = String(row.lifecycle ?? "confirmed");
  const bare = String(row.direction_zh ?? "").replace(/^(伪-|真-)/, "");
  if (lc === "candidate") return `伪-${bare}`;
  if (lc === "confirmed") return `真-${bare}`;
  return bare;
}

/** @param {Record<string, unknown>} row */
function lifecycleClass(row) {
  const lc = String(row.lifecycle ?? "confirmed");
  if (lc === "candidate") return "lc-candidate";
  if (lc === "invalidated") return "lc-invalid";
  return "lc-confirmed";
}

/** @param {Record<string, unknown>} row */
async function togglePushed(row) {
  const key = String(row.key ?? "");
  if (!key) return;
  try {
    const next = await patchHourlyDivergenceSignal(key, { pushed: !row.pushed });
    const idx = rows.value.findIndex((r) => r.key === key);
    if (idx >= 0) rows.value[idx] = { ...rows.value[idx], ...next };
  } catch (e) {
    error.value = String(e?.message ?? e);
  }
}

/** @param {Record<string, unknown>} row */
async function saveNote(row) {
  const key = String(row.key ?? "");
  const note = window.prompt("备注（留空清除）", String(row.note ?? ""));
  if (note === null) return;
  try {
    const next = await patchHourlyDivergenceSignal(key, {
      note: note.trim() ? note.trim() : null,
    });
    const idx = rows.value.findIndex((r) => r.key === key);
    if (idx >= 0) rows.value[idx] = { ...rows.value[idx], ...next };
  } catch (e) {
    error.value = String(e?.message ?? e);
  }
}

/** @param {Record<string, unknown>} row */
async function saveScreenshot(row) {
  const key = String(row.key ?? "");
  const cur = String(row.screenshot_path ?? "");
  const path = window.prompt("截图路径（本机绝对或相对路径，留空清除）", cur);
  if (path === null) return;
  try {
    const next = await patchHourlyDivergenceSignal(key, {
      screenshot_path: path.trim() ? path.trim() : null,
    });
    const idx = rows.value.findIndex((r) => r.key === key);
    if (idx >= 0) rows.value[idx] = { ...rows.value[idx], ...next };
  } catch (e) {
    error.value = String(e?.message ?? e);
  }
}

/** @param {Record<string, unknown>} row */
async function removeRow(row) {
  const key = String(row.key ?? "");
  if (!key) return;
  if (!window.confirm(`删除记录 ${key}？`)) return;
  try {
    await deleteHourlyDivergenceSignal(key);
    rows.value = rows.value.filter((r) => r.key !== key);
  } catch (e) {
    error.value = String(e?.message ?? e);
  }
}

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="page hourly-div-board" :class="{ loading }">
    <header class="head">
      <div>
        <h1>整点背离信号</h1>
        <p class="hint">
          候选与已确认背离分开维护：候选在拐点 K 线收盘后即可出现（左 4，未经右侧 3 根确认）；
          已确认仍按左 4 右 3 口径。数据来自本机
          <code>{{ dataPath || "~/.grokbot/hourly-divergence/signals.json" }}</code>。
        </p>
      </div>
      <div class="actions">
        <button type="button" class="btn" :disabled="loading" @click="load">刷新</button>
      </div>
    </header>

    <div class="filters">
      <label>
        币种
        <input v-model="filterSymbol" type="text" placeholder="如 BTC" @keyup.enter="load" />
      </label>
      <label>
        周期
        <select v-model="filterInterval" @change="load">
          <option value="">全部</option>
          <option value="15m">15m</option>
          <option value="1h">1h</option>
          <option value="4h">4h</option>
          <option value="1d">1d</option>
        </select>
      </label>
      <label>
        状态
        <select v-model="filterLifecycle" @change="load">
          <option value="">全部</option>
          <option value="candidate">候选</option>
          <option value="confirmed">已确认</option>
          <option value="invalidated">已失效</option>
        </select>
      </label>
      <label>
        推送
        <select v-model="filterPushed" @change="load">
          <option value="">全部</option>
          <option value="1">已推送</option>
          <option value="0">未推送</option>
        </select>
      </label>
      <button type="button" class="btn secondary" @click="load">应用筛选</button>
    </div>

    <p v-if="error" class="err">{{ error }}</p>

    <div v-if="!loading && rows.length === 0 && !error" class="empty">
      暂无背离信号记录。整点推送任务确认新信号后会写入此处；也可先用
      <code>python3 -m oi_mornitor.scripts.hourly_divergence_signal_push --dry-run</code>
      验证扫描。
    </div>

    <div v-else class="table-wrap thin-scroll">
      <table>
        <thead>
          <tr>
            <th>状态</th>
            <th>拐点（北京）</th>
            <th>候选出现</th>
            <th>确认时间</th>
            <th>失效时间</th>
            <th>币种</th>
            <th>周期</th>
            <th>方向</th>
            <th>标签</th>
            <th>指标</th>
            <th>推送</th>
            <th>截图</th>
            <th>备注</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="String(row.key)">
            <td>
              <span class="lc-pill" :class="lifecycleClass(row)">{{ lifecycleLabel(row) }}</span>
            </td>
            <td class="mono">{{ row.pivot_time_bj || "—" }}</td>
            <td class="mono">{{ row.candidate_time_bj || "—" }}</td>
            <td class="mono" :class="{ dim: row.lifecycle === 'candidate' }">
              {{ row.confirm_time_display ?? (row.lifecycle === 'candidate' ? '尚未确认' : row.confirm_time_bj || '—') }}
            </td>
            <td class="mono">{{ row.invalidated_time_bj || "—" }}</td>
            <td>{{ row.symbol }}</td>
            <td>{{ row.interval }}</td>
            <td>
              <span :class="row.side === 'top' ? 'dir-top' : 'dir-bottom'">{{ directionLabel(row) }}</span>
            </td>
            <td>{{ tagsLabel(row) }}</td>
            <td class="dim">{{ indicatorsLabel(row) }}</td>
            <td>
              <button type="button" class="pill" :class="row.pushed ? 'ok' : 'pending'" @click="togglePushed(row)">
                {{ row.pushed ? "已推" : "未推" }}
              </button>
              <div v-if="row.pushed_at_bj" class="sub">{{ row.pushed_at_bj }}</div>
            </td>
            <td class="shot">
              <span v-if="row.screenshot_path" :title="String(row.screenshot_path)">有</span>
              <span v-else class="dim">—</span>
              <button type="button" class="linkish" @click="saveScreenshot(row)">编辑</button>
            </td>
            <td class="note">
              <span class="dim ellipsis" :title="String(row.note ?? '')">{{ row.note || "—" }}</span>
              <button type="button" class="linkish" @click="saveNote(row)">编辑</button>
            </td>
            <td>
              <button type="button" class="linkish danger" @click="removeRow(row)">删</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.hourly-div-board {
  padding: 1.25rem 1.5rem 2rem;
  color: #e8eaed;
  min-height: 100%;
  box-sizing: border-box;
}
.hourly-div-board.loading {
  opacity: 0.92;
}
.head {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
  align-items: flex-start;
  margin-bottom: 1rem;
}
h1 {
  font-size: 1.35rem;
  font-weight: 600;
  margin: 0 0 0.35rem;
}
.hint {
  margin: 0;
  font-size: 0.85rem;
  color: #9aa0a6;
  max-width: 52rem;
  line-height: 1.45;
}
code {
  font-size: 0.8rem;
  color: #c4c7c5;
}
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem 1rem;
  align-items: flex-end;
  margin-bottom: 1rem;
}
.filters label {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.75rem;
  color: #9aa0a6;
}
.filters input,
.filters select {
  background: #25282c;
  border: 1px solid #3c4043;
  color: #e8eaed;
  border-radius: 6px;
  padding: 0.35rem 0.5rem;
  min-width: 6rem;
}
.btn {
  background: #8ab4f8;
  color: #202124;
  border: none;
  border-radius: 6px;
  padding: 0.45rem 0.85rem;
  font-weight: 600;
  cursor: pointer;
}
.btn.secondary {
  background: #3c4043;
  color: #e8eaed;
}
.btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
.err {
  color: #f28b82;
  margin: 0 0 0.75rem;
}
.empty {
  padding: 2rem 1rem;
  text-align: center;
  color: #9aa0a6;
  background: #1a1c20;
  border-radius: 8px;
  border: 1px dashed #3c4043;
}
.table-wrap {
  overflow: auto;
  border: 1px solid #3c4043;
  border-radius: 8px;
  background: #1a1c20;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.82rem;
}
th,
td {
  padding: 0.5rem 0.65rem;
  border-bottom: 1px solid #2d3135;
  text-align: left;
  vertical-align: top;
}
th {
  color: #9aa0a6;
  font-weight: 500;
  position: sticky;
  top: 0;
  background: #1f2226;
}
.mono {
  font-family: ui-monospace, monospace;
  white-space: nowrap;
}
.dim {
  color: #9aa0a6;
}
.dir-top {
  color: #f28b82;
}
.dir-bottom {
  color: #81c995;
}
.pill {
  border: none;
  border-radius: 999px;
  padding: 0.15rem 0.55rem;
  font-size: 0.75rem;
  cursor: pointer;
}
.pill.ok {
  background: rgba(129, 201, 149, 0.2);
  color: #81c995;
}
.pill.pending {
  background: rgba(138, 180, 248, 0.15);
  color: #8ab4f8;
}
.sub {
  font-size: 0.7rem;
  color: #9aa0a6;
  margin-top: 0.15rem;
}
.linkish {
  background: none;
  border: none;
  color: #8ab4f8;
  cursor: pointer;
  font-size: 0.75rem;
  margin-left: 0.35rem;
  padding: 0;
}
.linkish.danger {
  color: #f28b82;
}
.shot,
.note {
  max-width: 8rem;
}
.ellipsis {
  display: inline-block;
  max-width: 5rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
}
.lc-pill {
  display: inline-block;
  border-radius: 4px;
  padding: 0.1rem 0.4rem;
  font-size: 0.72rem;
  font-weight: 600;
}
.lc-candidate {
  background: rgba(253, 214, 99, 0.18);
  color: #fdd663;
}
.lc-confirmed {
  background: rgba(129, 201, 149, 0.18);
  color: #81c995;
}
.lc-invalid {
  background: rgba(154, 160, 166, 0.2);
  color: #9aa0a6;
}
</style>