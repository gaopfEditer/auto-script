<script setup>
import { computed, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from "vue";
import { subscribeCollectorSocket } from "../composables/useCollectorSocket.js";
import {
  canToggleTelegramRealIdentity,
  disguiseChannel,
  disguiseMessage,
  getTelegramShowRealIdentity,
  setTelegramShowRealIdentity,
} from "../lib/telegramChannelPersona.js";
import {
  fetchTelegramGroupEval,
  fetchTelegramGroupEvalCards,
  formatTotalPnlLabel,
} from "../lib/telegramGroupEvalApi.js";
import { directionLabel, outcomeLabel } from "../lib/signalExecution.js";
import TelegramChannelInsightModal from "../components/TelegramChannelInsightModal.vue";
import TelegramEvalColoredMetrics from "../components/TelegramEvalColoredMetrics.vue";
import { useViewRouteActive } from "../composables/useViewRouteActive.js";

defineOptions({ name: "TelegramPromView" });

const viewRouteActive = useViewRouteActive();

/** @typedef {{ chatId: string, name: string, avatarUrl: string }} Channel */
/** @typedef {{
 *   id: string,
 *   chatId: string,
 *   chatName: string,
 *   avatarUrl: string,
 *   sender: string,
 *   text: string,
 *   messageId: number,
 *   at: string,
 *   receivedAt: number,
 *   pinned?: boolean,
 *   pinNote?: string,
 *   pinOrder?: number,
 *   imageUrls?: string[],
 * }} LiveMessage */

const EVAL_WINDOWS = [
  { key: "month", label: "近一个月" },
  { key: "week", label: "七天" },
  { key: "all", label: "总计" },
];


const TIME_OPTIONS = [
  { value: "1h", label: "近 1 小时" },
  { value: "6h", label: "近 6 小时" },
  { value: "today", label: "今天" },
  { value: "24h", label: "近 24 小时" },
  { value: "7d", label: "近 7 天" },
  { value: "all", label: "全部" },
];

const channels = ref(/** @type {Channel[]} */ ([]));
const messages = ref(/** @type {LiveMessage[]} */ ([]));
const activeChatId = ref("");
const timePeriod = ref("today");
const symbolQuery = ref("");
const loading = ref(false);
const error = ref("");
const status = ref("连接中…");
const showRealIdentity = ref(getTelegramShowRealIdentity());
const canToggleIdentity = canToggleTelegramRealIdentity();
const channelInsightOpen = ref(false);
const insightChatId = ref("");
const insightChannelName = ref("");

const groupEvalNote = ref("");
const groupEvalRows = ref(/** @type {import("../lib/telegramGroupEvalApi.js").TgGroupEvalRow[]} */ ([]));
const groupEvalLoading = ref(false);
const groupEvalError = ref("");

const detailOpen = ref(false);
const detailLoading = ref(false);
/** @type {import("vue").Ref<Record<string, unknown> | null>} */
const detailPayload = ref(null);
const detailChatId = ref("");
/** @type {import("vue").Ref<import("../lib/telegramGroupEvalApi.js").TgEvalWindowKey>} */
const detailWindowKey = ref("week");

const displayChannels = computed(() =>
  channels.value.map((c) => disguiseChannel(c, showRealIdentity.value)),
);

/** @type {import('vue').ComputedRef<Record<string, { name: string, avatarUrl?: string }>>} */
const channelById = computed(() => {
  /** @type {Record<string, { name: string, avatarUrl?: string }>} */
  const map = {};
  for (const c of displayChannels.value) {
    map[c.chatId] = { name: c.name, avatarUrl: c.avatarUrl };
    map[String(Number(c.chatId))] = { name: c.name, avatarUrl: c.avatarUrl };
  }
  return map;
});

const displayMessages = computed(() =>
  messages.value.map((m) => disguiseMessage(m, channelById.value, showRealIdentity.value)),
);

/** @type {import("vue").Ref<LiveMessage | null>} */
const editPin = ref(null);
const editNote = ref("");
const editText = ref("");
const editSaving = ref(false);

/** @type {import("vue").Ref<Record<string, HTMLElement | null>>} */
const colBodies = ref({});
/** 仅首屏定位到底部；之后页面在前台时不再抢滚动 */
let didInitialScroll = false;

function pageIsActive() {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden" && document.hasFocus();
}

/** @param {string} chatId @param {{ smooth?: boolean, force?: boolean }} [opts] */
function scrollColumnToBottom(chatId, { smooth = false, force = false } = {}) {
  if (!force && pageIsActive()) return;
  const el = colBodies.value[chatId];
  if (!el) return;
  el.scrollTo({
    top: el.scrollHeight,
    behavior: smooth ? "smooth" : "auto",
  });
}

function msgTime(m) {
  const t = Date.parse(String(m.at || ""));
  if (Number.isFinite(t)) return t;
  return Number(m.receivedAt) || 0;
}

function withinPeriod(m, period) {
  const t = msgTime(m);
  if (!t) return period === "all";
  const now = Date.now();
  if (period === "all") return true;
  if (period === "1h") return now - t <= 3600_000;
  if (period === "6h") return now - t <= 6 * 3600_000;
  if (period === "24h") return now - t <= 24 * 3600_000;
  if (period === "7d") return now - t <= 7 * 24 * 3600_000;
  if (period === "today") {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return t >= start.getTime();
  }
  return true;
}

function textHasSymbol(text, rawSym) {
  const q = String(rawSym || "")
    .trim()
    .replace(/^\$/, "")
    .replace(/[/\s_-]*(USDT|USDC|USD)$/i, "")
    .toUpperCase();
  if (!q) return true;
  const hay = String(text || "").toUpperCase();
  if (hay.includes(q)) return true;
  return hay.includes(`$${q}`) || hay.includes(`${q}USDT`) || hay.includes(`${q}/USDT`);
}

const filteredMessages = computed(() => {
  const id = activeChatId.value;
  const period = timePeriod.value;
  const sym = symbolQuery.value;
  return displayMessages.value
    .filter((m) => {
      if (id && m.chatId !== id && m.chatId !== String(Number(id))) return false;
      if (m.pinned) return true; // 置顶始终可见（再按币种筛）
      if (!withinPeriod(m, period)) return false;
      if (!textHasSymbol(m.text, sym) && !textHasSymbol(m.pinNote || "", sym)) return false;
      return true;
    })
    .filter((m) => {
      if (!sym.trim()) return true;
      return textHasSymbol(m.text, sym) || textHasSymbol(m.pinNote || "", sym);
    })
    .slice()
    .sort((a, b) => msgTime(a) - msgTime(b));
});

const visibleChannels = computed(() => {
  const id = activeChatId.value;
  if (!id) return displayChannels.value;
  return displayChannels.value.filter((c) => c.chatId === id);
});

const groupEvalMap = computed(() => {
  /** @type {Record<string, import("../lib/telegramGroupEvalApi.js").TgGroupEvalRow>} */
  const map = {};
  for (const g of groupEvalRows.value) {
    map[g.chatId] = g;
    const n = Number(g.chatId);
    if (Number.isFinite(n)) map[String(n)] = g;
  }
  return map;
});

/** @param {{ chatId: string, name?: string }} channel */
function openChannelInsight(channel) {
  insightChatId.value = channel.chatId;
  insightChannelName.value = String(channel.name || channel.chatId);
  channelInsightOpen.value = true;
}

/** @param {string} chatId @param {import("../lib/telegramGroupEvalApi.js").TgEvalWindowKey} key */
function windowMetrics(chatId, key) {
  const row =
    groupEvalMap.value[chatId] || groupEvalMap.value[String(Number(chatId))];
  if (!row) return null;
  return row[key];
}

/** @param {number|null|undefined} pnl */
function pnlToneClass(pnl) {
  const v = Number(pnl);
  if (!Number.isFinite(v) || v === 0) return "";
  return v > 0 ? "gain" : "loss";
}

/** @param {string} chatId @param {import("../lib/telegramGroupEvalApi.js").TgEvalWindowKey} key @param {string} label */
function windowPnlLabel(chatId, key, label) {
  const m = windowMetrics(chatId, key);
  if (!m && groupEvalLoading.value) return `${label} …`;
  return formatTotalPnlLabel(m?.totalPnlPct, m ?? undefined);
}

/** @param {Record<string, unknown>} card */
function cardPnlText(card) {
  const p = Number(card.pnlPct);
  if (Number.isFinite(p)) return `${p >= 0 ? "+" : ""}${p.toFixed(2)}%`;
  return "—";
}

/** @param {string|undefined} outcome */
function outcomeToneClass(outcome) {
  const o = String(outcome || "");
  if (o === "take_profit") return "outcome-win";
  if (o === "stop_loss") return "outcome-loss";
  return "outcome-pending";
}

/** @param {string} iso */
function formatSignalTime(iso) {
  if (!iso) return "—";
  return formatTime(iso);
}

function toggleRealIdentity() {
  showRealIdentity.value = !showRealIdentity.value;
  setTelegramShowRealIdentity(showRealIdentity.value);
}

const pinnedMessages = computed(() =>
  displayMessages.value
    .filter((m) => m.pinned)
    .filter((m) => {
      const id = activeChatId.value;
      if (id && m.chatId !== id && m.chatId !== String(Number(id))) return false;
      return true;
    })
    .slice()
    .sort((a, b) => (Number(b.pinOrder) || 0) - (Number(a.pinOrder) || 0)),
);

/** @param {string} chatId */
function messagesForChannel(chatId) {
  return filteredMessages.value.filter(
    (m) => !m.pinned && (m.chatId === chatId || m.chatId === String(Number(chatId))),
  );
}

function formatTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || "");
  return d.toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/** @param {string} chatId @param {HTMLElement | null} el */
function setColBody(chatId, el) {
  if (el) colBodies.value[chatId] = el;
  else delete colBodies.value[chatId];
}

function scrollAllToBottom({ smooth = false, force = false } = {}) {
  for (const c of visibleChannels.value) {
    scrollColumnToBottom(c.chatId, { smooth, force });
  }
}

function upsertMessage(msg) {
  if (!msg?.id) return;
  const idx = messages.value.findIndex((m) => m.id === msg.id);
  if (idx >= 0) {
    const next = messages.value.slice();
    next[idx] = { ...next[idx], ...msg };
    messages.value = next;
  } else {
    messages.value = [...messages.value, msg].slice(-2000);
  }
}

/** @param {Response} r */
async function readJson(r) {
  const text = await r.text();
  if (!r.ok) {
    throw new Error(
      text
        ? `HTTP ${r.status}: ${text.slice(0, 160)}`
        : `HTTP ${r.status}（后端未响应，请运行 pnpm run dev:ui-vue）`,
    );
  }
  if (!text.trim()) {
    throw new Error("空响应：collect:ui 可能未启动或代理失败（pnpm run collect:ui）");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`非 JSON 响应: ${text.slice(0, 120)}`);
  }
}

async function loadChannels() {
  try {
    const r = await fetch("/api/telegram/live/channels");
    const j = await readJson(r);
    if (!j.ok) throw new Error(j.error || "channels failed");
    channels.value = Array.isArray(j.channels) ? j.channels : [];
    if (!j.profilesOk && j.error) {
      error.value = String(j.error);
    } else {
      error.value = "";
    }
  } catch (e) {
    error.value = String(/** @type {Error} */ (e).message ?? e);
  }
}

async function loadGroupEval() {
  groupEvalLoading.value = true;
  try {
    const data = await fetchTelegramGroupEval();
    groupEvalRows.value = data.groups;
    groupEvalNote.value = data.note || "";
    groupEvalError.value = "";
  } catch (e) {
    groupEvalError.value = String(/** @type {Error} */ (e).message ?? e);
  } finally {
    groupEvalLoading.value = false;
  }
}

/** @param {string} chatId @param {import("../lib/telegramGroupEvalApi.js").TgEvalWindowKey} windowKey */
async function openGroupEvalDetail(chatId, windowKey) {
  detailChatId.value = chatId;
  detailWindowKey.value = windowKey;
  detailOpen.value = true;
  detailLoading.value = true;
  detailPayload.value = null;
  try {
    detailPayload.value = await fetchTelegramGroupEvalCards(chatId, windowKey);
    groupEvalError.value = "";
  } catch (e) {
    groupEvalError.value = String(/** @type {Error} */ (e).message ?? e);
  } finally {
    detailLoading.value = false;
  }
}

function closeGroupDetail() {
  detailOpen.value = false;
  detailPayload.value = null;
}

const detailWindowLabel = computed(() => {
  const hit = EVAL_WINDOWS.find((w) => w.key === detailWindowKey.value);
  return hit?.label ?? detailWindowKey.value;
});

async function loadMessages() {
  loading.value = true;
  try {
    const r = await fetch("/api/telegram/live/messages?limit=800");
    const j = await readJson(r);
    if (!j.ok) throw new Error(j.error || "messages failed");
    const rows = Array.isArray(j.messages) ? j.messages : [];
    messages.value = rows.slice().sort((a, b) => msgTime(a) - msgTime(b));
    status.value = `库内 ${j.total ?? rows.length} 条 · 置顶 ${j.pinnedCount ?? 0} · ${channels.value.length} 群`;
    error.value = "";
    await nextTick();
    if (!didInitialScroll) {
      scrollAllToBottom({ force: true });
      didInitialScroll = true;
    } else if (!pageIsActive()) {
      scrollAllToBottom();
    }
  } catch (e) {
    error.value = String(/** @type {Error} */ (e).message ?? e);
  } finally {
    loading.value = false;
  }
}

function selectChannel(id) {
  activeChatId.value = activeChatId.value === id ? "" : id;
}

function clearFilters() {
  timePeriod.value = "today";
  symbolQuery.value = "";
  activeChatId.value = "";
}

/** @param {LiveMessage} m */
async function togglePin(m) {
  try {
    const r = await fetch("/api/telegram/live/pin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: m.id, pinned: !m.pinned }),
    });
    const j = await readJson(r);
    if (!j.ok) throw new Error(j.error || "pin failed");
    if (j.message) upsertMessage(j.message);
    error.value = "";
  } catch (e) {
    error.value = String(/** @type {Error} */ (e).message ?? e);
  }
}

/** @param {LiveMessage} m */
function openEditPin(m) {
  editPin.value = m;
  editNote.value = m.pinNote || "";
  editText.value = m.text || "";
}

function closeEditPin() {
  editPin.value = null;
}

async function saveEditPin() {
  if (!editPin.value) return;
  editSaving.value = true;
  try {
    const id = encodeURIComponent(editPin.value.id);
    const r = await fetch(`/api/telegram/live/pins/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinNote: editNote.value, text: editText.value }),
    });
    const j = await readJson(r);
    if (!j.ok) throw new Error(j.error || "save failed");
    if (j.message) upsertMessage(j.message);
    error.value = "";
    closeEditPin();
  } catch (e) {
    error.value = String(/** @type {Error} */ (e).message ?? e);
  } finally {
    editSaving.value = false;
  }
}

/** @param {Record<string, unknown>} msg */
function onWs(msg) {
  if (!viewRouteActive.value) return;
  if (msg.channel !== "telegram_live") return;
  const kind = String(msg.kind ?? "");
  if (kind === "telegram_cleared") {
    messages.value = messages.value.filter((m) => m.pinned);
    status.value = "未置顶消息已清空（库仍保留置顶）";
    return;
  }
  if (
    (kind === "telegram_message" || kind === "telegram_pin") &&
    msg.message &&
    typeof msg.message === "object"
  ) {
    const m = /** @type {LiveMessage} */ (msg.message);
    upsertMessage(m);
    status.value = `实时 · ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`;
    if (kind === "telegram_message" && !pageIsActive()) {
      void nextTick(() => scrollColumnToBottom(m.chatId, { smooth: true }));
    }
  }
}

watch([timePeriod, symbolQuery, activeChatId], async () => {
  await nextTick();
  if (!pageIsActive()) scrollAllToBottom();
});

let unsub = /** @type {null | (() => void)} */ (null);
let pollTimer = /** @type {ReturnType<typeof setInterval> | null} */ (null);

async function loadListenStatus() {
  try {
    const r = await fetch("/api/telegram/live/status");
    const j = await readJson(r);
    if (!j.ok || !j.listen) return;
    const st = j.listen;
    if (st.running) {
      const tag = st.managed ? "后台监听中" : "外部 listen.py";
      status.value = `${tag} · pid ${st.pid ?? "?"}`;
    } else if (st.error) {
      status.value = `监听未启动：${st.error}`;
    } else {
      status.value = "listen.py 未运行（请确认 collect:ui 已启动）";
    }
  } catch {
    /* 忽略，loadMessages 会更新 status */
  }
}

function startPollTimer() {
  stopPollTimer();
  pollTimer = setInterval(() => {
    if (!viewRouteActive.value) return;
    void loadMessages();
    void loadGroupEval();
    void loadListenStatus();
  }, 20_000);
}

function stopPollTimer() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

onMounted(() => {
  void (async () => {
    await loadChannels();
    await Promise.all([loadMessages(), loadGroupEval()]);
    await loadListenStatus();
  })();
  unsub = subscribeCollectorSocket(onWs);
  startPollTimer();
});

onActivated(() => {
  startPollTimer();
  void loadMessages();
});

onDeactivated(() => {
  stopPollTimer();
});

onUnmounted(() => {
  unsub?.();
  stopPollTimer();
});
</script>

<template>
  <div class="tg-live">
    <header class="tg-live-head">
      <div>
        <h1>Telegram 实时</h1>
        <p class="muted">
          消息落库 <code>data/telegram-live.sqlite</code> ·
          <code>listen.py</code> 由 collect:ui 后台守护（关页面仍监听）· 支持置顶编辑
        </p>
      </div>
      <div class="tg-live-meta">
        <span class="status">{{ status }}</span>
        <button
          v-if="canToggleIdentity"
          type="button"
          class="ghost identity-toggle"
          :title="showRealIdentity ? '当前：真实群名与头像' : '当前：别名与公网头像'"
          @click="toggleRealIdentity"
        >
          {{ showRealIdentity ? "显示别名" : "显示真实" }}
        </button>
        <button type="button" :disabled="loading" @click="loadMessages">
          {{ loading ? "刷新中…" : "刷新" }}
        </button>
      </div>
    </header>

    <TelegramChannelInsightModal
      v-model:open="channelInsightOpen"
      :chat-id="insightChatId"
      :channel-name="insightChannelName"
      :metrics-for="(key) => windowMetrics(insightChatId, key)"
      @open-detail="(key) => openGroupEvalDetail(insightChatId, key)"
    />

    <p v-if="error" class="err">{{ error }}</p>
    <p v-if="groupEvalError" class="err subtle">{{ groupEvalError }}</p>
    <p v-else-if="groupEvalNote" class="eval-note muted">{{ groupEvalNote }}</p>

    <section class="filters" aria-label="筛选">
      <label class="field">
        <span>时间</span>
        <select v-model="timePeriod">
          <option v-for="o in TIME_OPTIONS" :key="o.value" :value="o.value">
            {{ o.label }}
          </option>
        </select>
      </label>
      <label class="field grow">
        <span>币种</span>
        <input
          v-model="symbolQuery"
          type="search"
          placeholder="BTC / ETH / SOL…（匹配正文包含）"
          autocomplete="off"
          spellcheck="false"
        />
      </label>
      <button type="button" class="ghost" @click="clearFilters">重置</button>
    </section>

    <section class="channels" aria-label="群组">
      <button
        type="button"
        class="chip"
        :class="{ on: !activeChatId }"
        @click="selectChannel('')"
      >
        全部
      </button>
      <button
        v-for="c in displayChannels"
        :key="c.chatId"
        type="button"
        class="chip"
        :class="{ on: activeChatId === c.chatId }"
        :title="(showRealIdentity ? c.chatId : `${c.name} · ${c.chatId}`) + ' · 双击打开统计'"
        @click="selectChannel(c.chatId)"
        @dblclick.stop="openChannelInsight(c)"
      >
        <img v-if="c.avatarUrl" class="chip-av" :src="c.avatarUrl" alt="" />
        <span>{{ c.name }}</span>
      </button>
    </section>

    <section v-if="pinnedMessages.length" class="pins" aria-label="置顶">
      <header class="pins-head">置顶 · {{ pinnedMessages.length }}</header>
      <div class="pins-list">
        <article v-for="m in pinnedMessages" :key="'pin-' + m.id" class="pin-card">
          <div class="pin-meta">
            <strong>{{ m.chatName }}</strong>
            <span>{{ m.sender }}</span>
            <time>{{ formatTime(m.at) }}</time>
          </div>
          <p v-if="m.pinNote" class="pin-note">{{ m.pinNote }}</p>
          <p v-if="m.text" class="text">{{ m.text }}</p>
          <div v-if="m.imageUrls?.length" class="msg-media">
            <a
              v-for="(u, i) in m.imageUrls"
              :key="m.id + '-pin-img-' + i"
              :href="u"
              target="_blank"
              rel="noopener"
            >
              <img :src="u" alt="" loading="lazy" />
            </a>
          </div>
          <div class="pin-actions">
            <button type="button" class="ghost" @click="openEditPin(m)">编辑</button>
            <button type="button" class="ghost" @click="togglePin(m)">取消置顶</button>
          </div>
        </article>
      </div>
    </section>

    <section
      class="board"
      :class="{ single: visibleChannels.length === 1 }"
      aria-live="polite"
    >
      <div v-for="c in visibleChannels" :key="c.chatId" class="col">
        <header class="col-head">
          <img v-if="c.avatarUrl" class="col-av" :src="c.avatarUrl" alt="" />
          <div v-else class="col-av fallback">{{ (c.name || "?").slice(0, 1) }}</div>
          <div class="col-head-main">
            <div class="col-title">
              <strong
                class="col-name"
                title="双击打开：近一个月 / 七天 / 总计 + 跟单加成"
                @dblclick.stop="openChannelInsight(c)"
              >{{ c.name }}</strong>
              <span class="col-sub">{{ messagesForChannel(c.chatId).length }} 条 · 双击群名看统计</span>
            </div>
          </div>
        </header>
        <div
          class="col-body"
          :ref="(el) => setColBody(c.chatId, /** @type {HTMLElement | null} */ (el))"
        >
          <article
            v-for="m in messagesForChannel(c.chatId)"
            :key="m.id"
            class="bubble"
          >
            <div class="meta">
              <span class="sender">{{ m.sender }}</span>
              <time>{{ formatTime(m.at) }}</time>
              <button type="button" class="pin-btn" title="置顶" @click="togglePin(m)">
                置顶
              </button>
            </div>
            <p v-if="m.text" class="text">{{ m.text }}</p>
            <div v-if="m.imageUrls?.length" class="msg-media">
              <a
                v-for="(u, i) in m.imageUrls"
                :key="m.id + '-img-' + i"
                :href="u"
                target="_blank"
                rel="noopener"
              >
                <img :src="u" alt="" loading="lazy" />
              </a>
            </div>
          </article>
          <p v-if="!messagesForChannel(c.chatId).length" class="col-empty">
            {{ symbolQuery.trim() || timePeriod !== "all" ? "无匹配消息" : "暂无消息" }}
          </p>
        </div>
      </div>
      <p v-if="!visibleChannels.length" class="empty">
        暂无频道。请确认 collect:ui + listen.py + channel_profiles.json
      </p>
    </section>

    <div
      v-if="detailOpen"
      class="modal group-eval-modal"
      role="dialog"
      aria-modal="true"
      @click.self="closeGroupDetail"
    >
      <div class="modal-card wide group-eval-card">
        <header>
          <div>
            <strong class="group-eval-title"
              >{{ detailPayload?.name || detailChatId }} · {{ detailWindowLabel }}</strong
            >
            <p class="muted tiny group-eval-sub">信号卡单子详情</p>
            <p v-if="detailPayload?.note" class="muted tiny">{{ detailPayload.note }}</p>
          </div>
          <button type="button" class="ghost" @click="closeGroupDetail">关闭</button>
        </header>
        <p v-if="detailLoading" class="muted detail-loading">加载中…</p>
        <template v-else-if="detailPayload">
          <div v-if="detailPayload.metrics" class="detail-kpi-row">
            <div class="detail-kpi">
              <span class="detail-kpi-label">盈亏</span>
              <span class="detail-kpi-value">
                <TelegramEvalColoredMetrics :metrics="detailPayload.metrics" kind="winloss" />
              </span>
            </div>
            <div class="detail-kpi">
              <span class="detail-kpi-label">胜率</span>
              <span class="detail-kpi-value">
                <TelegramEvalColoredMetrics :metrics="detailPayload.metrics" kind="winrate" />
              </span>
            </div>
            <div class="detail-kpi detail-kpi-pnl">
              <span class="detail-kpi-label">盈利率</span>
              <span class="detail-kpi-value">
                <TelegramEvalColoredMetrics :metrics="detailPayload.metrics" kind="pnl" />
                <span
                  v-if="detailPayload.metrics?.pendingCount > 0"
                  class="tiny pending-hint"
                >
                  · {{ detailPayload.metrics.pendingCount }}待定
                </span>
              </span>
            </div>
          </div>
          <div class="detail-table-wrap">
            <table class="detail-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>币种</th>
                  <th>方向</th>
                  <th>入场</th>
                  <th>结果</th>
                  <th>盈亏</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="card in detailPayload.cards" :key="String(card.id ?? card.signalAt)">
                  <td class="tiny">{{ formatSignalTime(String(card.signalAt || "")) }}</td>
                  <td class="mono">{{ card.symbol || "—" }}</td>
                  <td>{{ directionLabel(card.direction) }}</td>
                  <td class="mono tiny">{{ card.entry ?? "—" }}</td>
                  <td :class="outcomeToneClass(String(card.outcome))">
                    {{ outcomeLabel(card.outcome) }}
                  </td>
                  <td class="mono" :class="pnlToneClass(Number(card.pnlPct))">
                    {{ cardPnlText(card) }}
                  </td>
                </tr>
                <tr v-if="!detailPayload.cards?.length">
                  <td colspan="6" class="empty-cell">该窗口暂无已入库信号卡</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </div>
    </div>

    <div v-if="editPin" class="modal" role="dialog" aria-modal="true">
      <div class="modal-card">
        <header>
          <strong>编辑置顶</strong>
          <button type="button" class="ghost" @click="closeEditPin">关闭</button>
        </header>
        <p class="muted">{{ editPin.chatName }} · {{ editPin.sender }}</p>
        <label class="field grow">
          <span>备注（操作提示）</span>
          <textarea v-model="editNote" rows="3" placeholder="例如：等回踩 / 已下单…" />
        </label>
        <label class="field grow">
          <span>正文</span>
          <textarea v-model="editText" rows="6" />
        </label>
        <div class="modal-actions">
          <button type="button" class="ghost" @click="closeEditPin">取消</button>
          <button type="button" :disabled="editSaving" @click="saveEditPin">
            {{ editSaving ? "保存中…" : "保存" }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tg-live {
  height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 1rem 1.25rem 1.25rem;
  color: #dbdee1;
  background:
    radial-gradient(720px 320px at 8% -10%, #2a3140 0%, transparent 55%),
    #1e1f22;
}
.tg-live-head {
  display: flex;
  justify-content: space-between;
  gap: 1rem;
  align-items: flex-start;
  flex-shrink: 0;
}
.tg-live-head h1 {
  margin: 0 0 0.3rem;
  font-size: 1.2rem;
}
.muted {
  margin: 0;
  color: #949ba4;
  font-size: 0.82rem;
  line-height: 1.45;
}
.tg-live-meta {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  flex-shrink: 0;
}
.status {
  font-size: 0.75rem;
  color: #949ba4;
}
button {
  border: 1px solid #4e5058;
  background: #383a40;
  color: #e8eaed;
  border-radius: 6px;
  padding: 0.35rem 0.7rem;
  font-size: 0.8rem;
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
button.ghost {
  background: transparent;
}
.err {
  color: #f23f43;
  font-size: 0.85rem;
  margin: 0.6rem 0 0;
}
.filters {
  display: flex;
  flex-wrap: wrap;
  gap: 0.55rem 0.75rem;
  align-items: flex-end;
  margin-top: 0.85rem;
  flex-shrink: 0;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 9rem;
  font-size: 0.72rem;
  color: #949ba4;
}
.field.grow {
  flex: 1;
  min-width: 12rem;
}
.field select,
.field input,
.field textarea {
  border: 1px solid #4e5058;
  background: #2b2d31;
  color: #e8eaed;
  border-radius: 6px;
  padding: 0.4rem 0.55rem;
  font-size: 0.82rem;
  font-family: inherit;
}
.field textarea {
  resize: vertical;
}
.channels {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  margin-top: 0.7rem;
  flex-shrink: 0;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  border: 1px solid #4e5058;
  background: #2b2d31;
  border-radius: 999px;
  padding: 0.28rem 0.7rem 0.28rem 0.35rem;
  font-size: 0.78rem;
  color: #b5bac1;
}
.chip.on {
  border-color: #5865f2;
  background: rgba(88, 101, 242, 0.18);
  color: #e8eaed;
}
.chip-av {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  object-fit: cover;
}
.pins {
  margin-top: 0.75rem;
  flex-shrink: 0;
  border: 1px solid #4a3f1f;
  border-radius: 10px;
  background: rgba(240, 185, 11, 0.08);
  max-height: 28vh;
  overflow: auto;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: rgba(109, 113, 120, 0.7) transparent;
}
.pins::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.pins::-webkit-scrollbar-track {
  background: transparent;
}
.pins::-webkit-scrollbar-thumb {
  background: rgba(109, 113, 120, 0.45);
  border-radius: 999px;
}
.pins::-webkit-scrollbar-thumb:hover {
  background: rgba(109, 113, 120, 0.78);
}
.pins-head {
  padding: 0.45rem 0.7rem;
  font-size: 0.75rem;
  color: #f0b90b;
  border-bottom: 1px solid #4a3f1f;
}
.pins-list {
  display: grid;
  gap: 0.5rem;
  padding: 0.55rem 0.65rem 0.7rem;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
}
.pin-card {
  border: 1px solid #5a4a20;
  border-radius: 8px;
  background: #232018;
  padding: 0.5rem 0.6rem;
}
.pin-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 0.55rem;
  font-size: 0.72rem;
  color: #949ba4;
  margin-bottom: 0.25rem;
}
.pin-meta strong {
  color: #f0d78c;
}
.pin-note {
  margin: 0 0 0.3rem;
  font-size: 0.8rem;
  color: #f0b90b;
  white-space: pre-wrap;
}
.pin-actions {
  display: flex;
  gap: 0.4rem;
  margin-top: 0.4rem;
}
.board {
  flex: 1;
  min-height: 0;
  margin-top: 0.85rem;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 0.65rem;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: rgba(109, 113, 120, 0.7) transparent;
}
.board::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.board::-webkit-scrollbar-track {
  background: transparent;
}
.board::-webkit-scrollbar-thumb {
  background: rgba(109, 113, 120, 0.45);
  border-radius: 999px;
}
.board::-webkit-scrollbar-thumb:hover {
  background: rgba(109, 113, 120, 0.78);
}
.board.single {
  grid-template-columns: minmax(280px, 560px);
}
.col {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  border-radius: 10px;
  background: #2b2d31;
  overflow: hidden;
}
.eval-note {
  margin: 0.25rem 0 0;
  font-size: 0.72rem;
}
.err.subtle {
  opacity: 0.9;
  font-size: 0.78rem;
}
.col-head {
  display: flex;
  align-items: flex-start;
  gap: 0.55rem;
  padding: 0.55rem 0.7rem;
  background: #232428;
  flex-shrink: 0;
}
.col-head-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.55rem;
}
.col-eval-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.35rem 0.5rem;
  margin-bottom: 0.2rem;
}
.col-eval-toolbar-compact {
  margin-bottom: 0;
  justify-content: flex-end;
}
.col-eval-hint {
  display: block;
  font-size: 0.65rem;
  color: #848990;
}
.eval-sticky-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.62rem;
  color: #949ba4;
  cursor: pointer;
  user-select: none;
}
.eval-sticky-toggle input {
  accent-color: #5865f2;
  cursor: pointer;
}
.col-eval-floating {
  position: sticky;
  top: 0;
  z-index: 4;
  margin: -0.55rem -0.65rem 0.5rem;
  padding: 0.45rem 0.65rem 0.5rem;
  background: #232428;
  border-bottom: 1px solid #383a40;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.35);
}
.col-eval-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.eval-pill {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 0.35rem;
  border: 1px solid #404249;
  background: #1e1f22;
  border-radius: 8px;
  padding: 0.22rem 0.45rem;
  font-size: 0.68rem;
  color: #b5bac1;
  cursor: pointer;
  text-align: left;
}
.eval-pill-rich {
  flex-direction: column;
  align-items: stretch;
  min-width: 7.5rem;
  padding: 0.35rem 0.5rem 0.4rem;
  gap: 0.2rem;
}
.eval-pill-metrics {
  display: flex;
  flex-direction: column;
  gap: 0.08rem;
  font-size: 0.64rem;
  color: #b5bac1;
}
.eval-pill-row {
  line-height: 1.35;
}
.eval-pill:hover {
  border-color: #5865f2;
  background: rgba(88, 101, 242, 0.12);
}
.eval-pill-label {
  color: #949ba4;
}
.eval-pill-pnl {
  font-family: ui-monospace, monospace;
  font-weight: 600;
  color: #e8eaed;
}
.eval-pill-pnl.gain {
  color: #3ba55d;
}
.eval-pill-pnl.loss {
  color: #ed4245;
}
.eval-pill-more {
  color: #5865f2;
  font-size: 0.62rem;
}
.gain {
  color: #3ba55d;
}
.loss {
  color: #ed4245;
}
.mono {
  font-family: ui-monospace, monospace;
}
.tiny {
  font-size: 0.72rem;
}
.modal-card.wide {
  width: min(920px, 96vw);
  max-height: 86vh;
  overflow: auto;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: #5c5f66 #2b2d31;
}
.modal-card.wide::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}
.modal-card.wide::-webkit-scrollbar-track {
  background: #2b2d31;
  border-radius: 8px;
}
.modal-card.wide::-webkit-scrollbar-thumb {
  background: #5c5f66;
  border-radius: 8px;
  border: 2px solid #2b2d31;
}
.modal-card.wide::-webkit-scrollbar-thumb:hover {
  background: #6d7178;
}
.group-eval-card {
  gap: 0.85rem;
}
.group-eval-title {
  font-size: 1.05rem;
}
.group-eval-sub {
  margin: 0.15rem 0 0;
}
.detail-loading {
  margin: 0.5rem 0;
}
.detail-kpi-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.55rem;
}
@media (max-width: 640px) {
  .detail-kpi-row {
    grid-template-columns: 1fr;
  }
}
.detail-kpi {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.55rem 0.65rem;
  border-radius: 8px;
  border: 1px solid #404249;
  background: #1e1f22;
}
.detail-kpi-label {
  font-size: 0.68rem;
  color: #848990;
}
.detail-kpi-value {
  font-size: 0.88rem;
  font-weight: 600;
  color: #e8eaed;
}
.detail-kpi-pnl .detail-kpi-value {
  font-size: 1rem;
}
.pending-hint {
  color: #949ba4;
  font-weight: 400;
  margin-left: 0.25rem;
}
.outcome-win {
  color: #3ba55d;
  font-weight: 600;
}
.outcome-loss {
  color: #ed4245;
  font-weight: 600;
}
.outcome-pending {
  color: #f0b90b;
}
.board.single :deep(.eval-stat-row) {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  overflow: visible;
}
.board.single :deep(.eval-stat-card) {
  flex: auto;
  min-width: 0;
}
.detail-table-wrap {
  overflow: auto;
  max-height: 58vh;
  border: 1px solid #383a40;
  border-radius: 8px;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: #5c5f66 #1e1f22;
}
.detail-table-wrap::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}
.detail-table-wrap::-webkit-scrollbar-track {
  background: #1e1f22;
  border-radius: 8px;
}
.detail-table-wrap::-webkit-scrollbar-thumb {
  background: #5c5f66;
  border-radius: 8px;
  border: 2px solid #1e1f22;
}
.detail-table-wrap::-webkit-scrollbar-thumb:hover {
  background: #6d7178;
}
.detail-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.78rem;
}
.detail-table th,
.detail-table td {
  padding: 0.4rem 0.55rem;
  border-bottom: 1px solid #383a40;
  text-align: left;
}
.detail-table th {
  position: sticky;
  top: 0;
  background: #2b2d31;
  color: #949ba4;
  font-weight: 600;
}
.empty-cell {
  text-align: center;
  color: #949ba4;
  padding: 1rem;
}
.col-av {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
  background: #1e1f22;
}
.col-av.fallback {
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 0.75rem;
  color: #c9cdfb;
  background: #383a40;
}
.col-title {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}
.col-title strong.col-name {
  font-size: 0.82rem;
  color: #e8eaed;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  border-radius: 4px;
  padding: 0.05rem 0.15rem;
  margin: -0.05rem -0.15rem;
}
.col-title strong.col-name:hover {
  color: #dee0fc;
  background: rgba(88, 101, 242, 0.12);
}
.col-title .col-sub {
  font-size: 0.68rem;
  color: #848990;
}
.col-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 0.55rem 0.65rem 0.75rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: rgba(109, 113, 120, 0.75) transparent;
}
.col-body::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}
.col-body::-webkit-scrollbar-track {
  background: transparent;
  margin: 2px 0;
}
.col-body::-webkit-scrollbar-thumb {
  background: rgba(109, 113, 120, 0.42);
  border-radius: 999px;
  border: 1px solid transparent;
  background-clip: padding-box;
}
.col-body::-webkit-scrollbar-thumb:hover {
  background: rgba(148, 155, 164, 0.82);
  background-clip: padding-box;
}
.bubble {
  padding: 0.5rem 0.6rem;
  border-radius: 8px;
  background: #1e1f22;
  border: 1px solid #383a40;
}
.meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem 0.55rem;
  align-items: baseline;
  font-size: 0.72rem;
  color: #949ba4;
  margin-bottom: 0.25rem;
}
.sender {
  color: #b5bac1;
  font-weight: 600;
}
.pin-btn {
  margin-left: auto;
  padding: 0.1rem 0.4rem;
  font-size: 0.68rem;
  border-radius: 4px;
  border-color: #5a4a20;
  color: #f0b90b;
  background: transparent;
}
.text {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 0.84rem;
  line-height: 1.45;
  color: #dbdee1;
}
.msg-media {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-top: 0.4rem;
}
.msg-media a {
  display: block;
  max-width: 100%;
  border-radius: 8px;
  overflow: hidden;
  background: #1e1f22;
}
.msg-media img {
  display: block;
  max-width: min(100%, 320px);
  max-height: 280px;
  width: auto;
  height: auto;
  object-fit: contain;
}
.col-empty,
.empty {
  margin: 1.5rem auto;
  text-align: center;
  color: #949ba4;
  font-size: 0.82rem;
  line-height: 1.7;
}
.modal {
  position: fixed;
  inset: 0;
  z-index: 80;
  background: rgba(0, 0, 0, 0.55);
  display: grid;
  place-items: center;
  padding: 1rem;
}
.modal-card {
  width: min(520px, 100%);
  background: #2b2d31;
  border: 1px solid #4e5058;
  border-radius: 10px;
  padding: 0.85rem 1rem 1rem;
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
}
.modal-card header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.modal-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}
code {
  font-size: 0.85em;
  color: #c9cdfb;
}
</style>
