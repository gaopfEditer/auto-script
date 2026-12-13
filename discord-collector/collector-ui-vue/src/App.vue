<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import { SHOW_RESET_HOME_EVENT } from "./lib/showNav.js";
import NewCardToastStack from "./components/NewCardToastStack.vue";
import OnboardingGuide from "./components/OnboardingGuide.vue";
import "./composables/useNewCardNotifications.js";
import { useOnboardingGuide, isOnboardingCompleted, onboardingState } from "./composables/useOnboardingGuide.js";
import { useDebugMode } from "./composables/useDebugMode.js";
import {
  COLLECTOR_WS_REFRESH_EVENT,
  WS_DISCONNECT_WARN_MS,
  ensureCollectorSocket,
  useCollectorSocket,
} from "./composables/useCollectorSocket.js";
import {
  getDefaultDeployPath,
  getModuleFromPath,
  getNavPages,
  getUiMode,
  isDeployUi,
  isLocalModuleEnabled,
  isOiModuleEnabled,
  isNewsModuleEnabled,
  isTelegramModuleEnabled,
  UI_MODULES,
} from "./lib/uiMode.js";
import MemberLockOverlay from "./components/MemberLockOverlay.vue";
import MembershipContactModal from "./components/MembershipContactModal.vue";
import { isMemberLockedPath, useMembership } from "./composables/useMembership.js";
import {
  KEEP_ALIVE_VIEW_NAMES,
  collectorRouterViewKey,
} from "./lib/routerViewCache.js";

const route = useRoute();
const router = useRouter();
const { open: openOnboarding } = useOnboardingGuide();
const { debugMode, setDebugMode } = useDebugMode();

const uiMode = getUiMode();
const brandTo = isDeployUi() ? getDefaultDeployPath() : "/";
const showOiModule = isOiModuleEnabled();
const showNewsModule = isNewsModuleEnabled();
const showLocalModule = isLocalModuleEnabled();
const showTelegramModule = isTelegramModuleEnabled();

const activeModule = computed(() => getModuleFromPath(route.path));
const isOi = computed(() => activeModule.value === "oi");
const isNews = computed(() => activeModule.value === "news");
const isTelegram = computed(() => activeModule.value === "telegram");
const isLocal = computed(() => activeModule.value === "local");
/** Discord / Local 二级导航；OI / 平台热点 / Telegram 顶栏模块用 spacer */
const showSubNav = computed(() => !isOi.value && !isNews.value && !isTelegram.value);
const showAreaNav = computed(() => {
  const p = route.path;
  return p === "/show" || p.startsWith("/show/");
});
const navPages = computed(() => {
  const discordRest = getNavPages("discord").filter((p) => p.name !== "show");
  if (showAreaNav.value) {
    return [
      { path: "/show/rank", name: "show-rank", label: "博主胜率" },
      { path: "/show/messages", name: "show-messages", label: "频道消息" },
      ...discordRest,
    ];
  }
  if (isLocal.value) {
    // Local 模块本机免登：用户管理页始终进导航；写操作仍由 loopback 管理员旁路或真实登录鉴权
    return getNavPages("local");
  }
  return [{ path: "/show/rank", name: "show-rank", label: "博主胜率" }, ...discordRest];
});
const showDebugToggle = computed(
  () => !isOi.value && !isNews.value && !isTelegram.value && !isDeployUi(),
);
/** /content 独立全屏，不共用 Discord/OI 顶栏 */
const isContentStandalone = computed(() => activeModule.value === "content");

const {
  isMember,
  canViewMemberContent,
  contentLimited,
  accountInTrial,
  serverTrialEndsAt,
  setMember,
  openContact,
  messages,
} = useMembership();
const showMemberToggle = computed(() => !isContentStandalone.value && !isDeployUi());
const showMemberLock = computed(() => {
  if (canViewMemberContent.value || isContentStandalone.value || isDeployUi()) return false;
  return isMemberLockedPath(route.path);
});
const memberInboxCount = computed(() => messages.value.length);

const { status: wsStatus, error: wsError, disconnectedSince, reconnect: reconnectWs } =
  useCollectorSocket();

/** 断线时长 tick，便于 >5min 提示 */
const nowTick = ref(Date.now());
/** @type {ReturnType<typeof setInterval> | null} */
let wsWarnTimer = null;
const wsDownMs = computed(() => {
  const since = disconnectedSince.value;
  if (!since || wsStatus.value === "open") return 0;
  return Math.max(0, nowTick.value - since);
});

const wsLongDisconnect = computed(() => wsDownMs.value >= WS_DISCONNECT_WARN_MS);

const wsDownLabel = computed(() => {
  const sec = Math.floor(wsDownMs.value / 1000);
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}分${s}秒` : `${m}分钟`;
});

watch(
  isContentStandalone,
  (standalone) => {
    if (!standalone) ensureCollectorSocket();
  },
  { immediate: true },
);

/** 静默刷新：重挂载路由视图，避免 location.reload */
const viewEpoch = ref(0);
function onWsSilentRefresh() {
  if (isContentStandalone.value) return;
  viewEpoch.value += 1;
}
onMounted(() => {
  window.addEventListener(COLLECTOR_WS_REFRESH_EVENT, onWsSilentRefresh);
  wsWarnTimer = setInterval(() => {
    nowTick.value = Date.now();
  }, 5_000);
  if (!isContentStandalone.value && !isOnboardingCompleted()) {
    window.setTimeout(() => openOnboarding(0), 800);
  }
});
onUnmounted(() => {
  window.removeEventListener(COLLECTOR_WS_REFRESH_EVENT, onWsSilentRefresh);
  if (wsWarnTimer) {
    clearInterval(wsWarnTimer);
    wsWarnTimer = null;
  }
});

const moduleLinks = computed(() => {
  let list = UI_MODULES;
  if (!showOiModule) list = list.filter((m) => m.id !== "oi");
  if (!showNewsModule) list = list.filter((m) => m.id !== "news");
  if (!showTelegramModule) list = list.filter((m) => m.id !== "telegram");
  if (!showLocalModule) list = list.filter((m) => m.id !== "local");
  return list.map((m) => {
    if (m.id === "discord") {
      return {
        ...m,
        to: isDeployUi() ? getDefaultDeployPath() : brandTo === "/" ? "/show/rank" : brandTo,
      };
    }
    return m;
  });
});

const wsStatusLabel = computed(() => {
  switch (wsStatus.value) {
    case "open":
      return "WS 已连接";
    case "connecting":
      return "WS 连接中…";
    case "error":
      return "WS 失败";
    default:
      return "WS 未连接";
  }
});

async function toggleDebug() {
  await setDebugMode(!debugMode.value);
}

/** @param {{ id: string, to: string }} m @param {MouseEvent} ev */
function onModuleNav(m, ev) {
  if (m.id !== "discord") return;
  if (!route.path.startsWith("/show")) return;
  ev.preventDefault();
  window.dispatchEvent(new CustomEvent(SHOW_RESET_HOME_EVENT));
  if (route.name !== "show-rank") {
    void router.push({ name: "show-rank" });
  }
}
</script>

<template>
  <!-- 内容板：独立页，无 Discord/OI 壳 -->
  <div v-if="isContentStandalone" class="content-standalone">
    <RouterView />
  </div>

  <div v-else class="app-shell" :data-ui-mode="uiMode" :data-module="activeModule">
    <header class="top-nav">
      <RouterLink :to="brandTo" class="brand">ezcoin</RouterLink>
      <nav class="module-switch" aria-label="模块">
        <RouterLink
          v-for="m in moduleLinks"
          :key="m.id"
          :to="m.to"
          class="module-link"
          :class="{ on: activeModule === m.id }"
          @click="onModuleNav(m, $event)"
        >
          {{ m.label }}
        </RouterLink>
      </nav>
      <nav v-if="showSubNav" class="nav-links">
        <RouterLink v-for="p in navPages" :key="p.name" :to="p.path">{{ p.label }}</RouterLink>
      </nav>
      <div v-else class="oi-nav-spacer">
        {{
          isOi
            ? "OI Monitor · 形态 / 雷达"
            : isNews
              ? "平台热点 · 金十/PANews · 多源热榜"
              : "Telegram · 频道监听 / 置顶"
        }}
      </div>
      <div v-if="showMemberToggle" class="member-switch" title="本地会员体验切换">
        <button
          type="button"
          class="member-switch-btn"
          :class="{ on: isMember }"
          @click="setMember(true)"
        >
          会员
        </button>
        <button
          type="button"
          class="member-switch-btn guest"
          :class="{ on: !isMember }"
          @click="setMember(false)"
        >
          非会员
        </button>
      </div>
      <button
        v-if="showMemberToggle && isMember"
        type="button"
        class="member-inbox-btn"
        title="查看本机客服留言"
        @click="openContact({ preset: false })"
      >
        客服留言<span v-if="memberInboxCount" class="member-inbox-count">{{ memberInboxCount }}</span>
      </button>
      <button
        type="button"
        class="guide-btn"
        title="新手操作指引"
        @click="openOnboarding(0)"
      >
        新手指引
      </button>
      <button
        v-if="!isOi && !isNews"
        type="button"
        class="ws-status"
        :class="[wsStatus, { warn: wsLongDisconnect }]"
        :title="wsError || '点击重连 WebSocket'"
        @click="reconnectWs"
      >
        {{ wsLongDisconnect ? `WS 断线 ${wsDownLabel}` : wsStatusLabel }}
      </button>
      <button
        v-if="showDebugToggle"
        class="debug-toggle"
        :class="{ on: debugMode }"
        @click="toggleDebug"
      >
        {{ debugMode ? "Debug 开" : "精简模式" }}
      </button>
    </header>
    <div v-if="showMemberToggle && !isMember" class="member-tipbar">
      <span class="member-tip-lock" aria-hidden="true">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
          <rect x="5" y="11" width="14" height="10" rx="2" stroke="currentColor" stroke-width="2" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
        </svg>
      </span>
      <span>开通会员后可以查看会员频道</span>
      <RouterLink class="member-tip-link" to="/local/membership">会员中心</RouterLink>
      <button type="button" class="member-contact-btn" @click="openContact()">联系开通</button>
    </div>
    <div
      v-if="!isOi && !isNews && wsLongDisconnect"
      class="ws-down-banner"
      role="alert"
    >
      <span>实时通道已断开超过 {{ wsDownLabel }}，新消息可能收不到。已在自动重连。</span>
      <button type="button" class="ws-down-btn" @click="reconnectWs">立即重连</button>
    </div>
    <main class="main-outlet">
      <!-- OI / 平台热点 iframe 用 KeepAlive 保住 -->
      <RouterView v-slot="{ Component, route: r }">
        <KeepAlive :include="KEEP_ALIVE_VIEW_NAMES" :max="16">
          <component :is="Component" :key="collectorRouterViewKey(r, viewEpoch)" />
        </KeepAlive>
      </RouterView>
      <MemberLockOverlay v-if="showMemberLock" />
      <p v-if="contentLimited && route.path.startsWith('/show')" class="guest-access-banner">
        非会员模式：巨鲸前10频道近24h模糊；实时带单仅熬鹰；Telegram 全开。开通 VIP 或等待体验期结束后按此规则浏览。
      </p>
      <p v-else-if="accountInTrial && route.path.startsWith('/show')" class="guest-access-banner trial">
        体验期中，可完整浏览 Show/胜率（约至
        {{
          serverTrialEndsAt
            ? new Date(serverTrialEndsAt).toLocaleString("zh-CN", { hour12: false })
            : "—"
        }}）。
      </p>
    </main>
    <OnboardingGuide v-if="(!isOi && !isNews && !isTelegram) || onboardingState.open" />
    <NewCardToastStack v-if="!isOi && !isNews && !isTelegram" />
    <MembershipContactModal v-if="showMemberToggle" />
  </div>
</template>

<style scoped>
.content-standalone {
  height: 100vh;
  min-height: 0;
  overflow: hidden;
  background: #0e0f12;
}
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
  min-height: 0;
}
.top-nav {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.55rem 1.1rem;
  background: #111214;
  border-bottom: 1px solid #000;
  flex-shrink: 0;
}
.brand {
  font-weight: 800;
  font-size: 0.95rem;
  color: #fff;
  text-decoration: none;
  flex-shrink: 0;
}
.module-switch {
  display: inline-flex;
  gap: 0.2rem;
  padding: 0.15rem;
  border-radius: 8px;
  background: #1e1f22;
  flex-shrink: 0;
}
.module-link {
  color: #949ba4;
  text-decoration: none;
  font-size: 0.78rem;
  font-weight: 700;
  padding: 0.28rem 0.65rem;
  border-radius: 6px;
  white-space: nowrap;
}
.module-link.on {
  background: #5865f2;
  color: #fff;
}
.nav-links {
  display: flex;
  gap: 1rem;
  flex: 1;
  min-width: 0;
}
.nav-links a {
  color: #b5bac1;
  text-decoration: none;
  font-size: 0.88rem;
  font-weight: 600;
}
.nav-links a.router-link-active {
  color: #5865f2;
}
.oi-nav-spacer {
  flex: 1;
  color: #949ba4;
  font-size: 0.82rem;
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws-status {
  background: #2b2d31;
  color: #949ba4;
  padding: 0.3rem 0.55rem;
  border-radius: 6px;
  font-size: 0.72rem;
  cursor: pointer;
  white-space: nowrap;
}
.ws-status.open {
  border-color: #248046;
  background: rgba(36, 128, 70, 0.2);
  color: #57f287;
}
.ws-status.connecting {
  border-color: #5865f2;
  color: #aeb4ff;
}
.ws-status.error,
.ws-status.closed {
  border-color: #ed4245;
  background: rgba(237, 66, 69, 0.15);
  color: #f38688;
}
.ws-status.warn {
  border-color: #faa81a;
  background: rgba(250, 168, 26, 0.18);
  color: #faa81a;
  animation: ws-warn-pulse 1.6s ease-in-out infinite;
}
@keyframes ws-warn-pulse {
  50% {
    opacity: 0.72;
  }
}
.guest-access-banner {
  margin: 0;
  padding: 0.4rem 0.75rem;
  font-size: 0.78rem;
  color: #faa61a;
  background: #faa61a14;
  border-bottom: 1px solid #faa61a33;
  flex-shrink: 0;
}
.guest-access-banner.trial {
  color: #57f287;
  background: #57f28712;
  border-bottom-color: #57f28733;
}
.ws-down-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
  padding: 0.45rem 1.1rem;
  background: #3d1f21;
  border-bottom: 1px solid #ed4245;
  color: #f2c0c2;
  font-size: 0.82rem;
  font-weight: 600;
  flex-shrink: 0;
}
.ws-down-btn {
  border: 1px solid #ed4245;
  background: rgba(237, 66, 69, 0.25);
  color: #fff;
  padding: 0.28rem 0.7rem;
  border-radius: 6px;
  font-size: 0.78rem;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}
.ws-down-btn:hover {
  background: rgba(237, 66, 69, 0.45);
}
.guide-btn {
  border: 1px solid #4e5058;
  background: #2b2d31;
  color: #dbdee1;
  padding: 0.3rem 0.65rem;
  border-radius: 6px;
  font-size: 0.78rem;
  cursor: pointer;
  white-space: nowrap;
}
.guide-btn:hover {
  border-color: #5865f2;
  color: #fff;
}
.debug-toggle {
  background: #2b2d31;
  color: #b5bac1;
  padding: 0.3rem 0.65rem;
  border-radius: 6px;
  font-size: 0.78rem;
  cursor: pointer;
}
.debug-toggle.on {
  background: #5865f2;
  border-color: #5865f2;
  color: #fff;
}
.main-outlet {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  position: relative;
}
.member-switch {
  display: inline-flex;
  padding: 0.12rem;
  border-radius: 8px;
  background: #1e1f22;
  border: 1px solid #3a3c41;
  flex-shrink: 0;
}
.member-switch-btn {
  border: none;
  background: transparent;
  color: #949ba4;
  padding: 0.22rem 0.55rem;
  border-radius: 6px;
  font-size: 0.75rem;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}
.member-switch-btn.on {
  background: linear-gradient(180deg, #f3d394, #c9953d);
  color: #3a2a10;
}
.member-switch-btn.guest.on {
  background: #c4483a;
  color: #fff;
}
.member-inbox-btn {
  border: 1px solid rgba(212, 175, 99, 0.4);
  background: #2b2d31;
  color: #e8c57a;
  padding: 0.3rem 0.6rem;
  border-radius: 6px;
  font-size: 0.75rem;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
}
.member-inbox-btn:hover {
  background: #332e24;
}
.member-inbox-count {
  min-width: 1.1rem;
  padding: 0 0.28rem;
  border-radius: 999px;
  background: #c4483a;
  color: #fff;
  font-size: 0.68rem;
  line-height: 1.2rem;
  text-align: center;
}
.member-tipbar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.38rem 1.1rem;
  background: #2a1c14;
  border-bottom: 1px solid #5a3a28;
  color: #e8a070;
  font-size: 0.8rem;
  font-weight: 700;
  flex-shrink: 0;
}
.member-tip-lock {
  display: inline-flex;
  color: #e8a070;
}
.member-tip-link {
  margin-left: auto;
  color: #f3d394;
  text-decoration: none;
  font-size: 0.76rem;
}
.member-tip-link:hover {
  text-decoration: underline;
}
.member-contact-btn {
  border: none;
  background: #e2454a;
  color: #fff;
  padding: 0.22rem 0.7rem;
  border-radius: 999px;
  font-size: 0.75rem;
  font-weight: 800;
  cursor: pointer;
  white-space: nowrap;
}
.member-contact-btn:hover {
  filter: brightness(1.06);
}
</style>
