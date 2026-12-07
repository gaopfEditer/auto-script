import "./app.css";
import {
  applyTelegramChrome,
  bindBackButton,
  inAppNotify,
  safeInsets,
  setMainButton,
  showBackButton,
} from "./telegram.js";
import {
  beginMiniappSession,
  loadSettings,
  saveSettings,
  loadSeenMap,
  saveSeenMap,
} from "./settings-store.js";
import { createFeedController } from "./feed-controller.js";
import {
  renderTabs,
  renderRangeBar,
  renderSourceList,
  renderMessageList,
  renderDetail,
  renderSettingsForm,
  unseenByTab,
  nextSeen,
} from "./render.js";
import {
  consolidatePriorityNotices,
  noticesForPriorityItems,
  shouldNotifyPriorityItem,
  seenSet,
} from "../vendor/priority-footer.js";

/** @typedef {"home"|"list"|"detail"|"settings"} Screen */

const app = document.getElementById("app");
const insets = safeInsets();
document.documentElement.style.setProperty("--safe-top", `${insets.top}px`);
document.documentElement.style.setProperty("--safe-bottom", `${insets.bottom}px`);
document.documentElement.style.setProperty("--safe-left", `${insets.left}px`);
document.documentElement.style.setProperty("--safe-right", `${insets.right}px`);

beginMiniappSession();
let settings = loadSettings();
let seenMap = loadSeenMap();
/** @type {Screen} */
let screen = "home";
let listSource = null;
let detailItem = null;
let lastKnownIds = Object.create(null);
let lastNotifyAt = Object.create(null);

const header = document.createElement("header");
header.className = "app-header";
const headerMain = document.createElement("div");
headerMain.className = "app-header-main";
const headerBackBtn = document.createElement("button");
headerBackBtn.type = "button";
headerBackBtn.className = "text-btn header-back";
headerBackBtn.textContent = "← 返回";
headerBackBtn.hidden = true;
headerBackBtn.addEventListener("click", () => goBack());
headerMain.appendChild(headerBackBtn);
const titleEl = document.createElement("h1");
titleEl.className = "app-title";
headerMain.appendChild(titleEl);
header.appendChild(headerMain);
const statusEl = document.createElement("p");
statusEl.className = "status-line";
header.appendChild(statusEl);
app.appendChild(header);

const tabsHost = document.createElement("div");
tabsHost.className = "tab-scroll";
tabsHost.setAttribute("role", "tablist");
app.appendChild(tabsHost);

const rangeHost = document.createElement("div");
rangeHost.className = "range-scroll";
app.appendChild(rangeHost);

const bodyHost = document.createElement("main");
bodyHost.className = "source-list";
app.appendChild(bodyHost);

const panelLoading = document.createElement("div");
panelLoading.className = "panel-loading";
panelLoading.hidden = true;
panelLoading.setAttribute("role", "status");
panelLoading.setAttribute("aria-live", "polite");
panelLoading.textContent = "加载列表…";
app.appendChild(panelLoading);

/** @type {number} */
let homeListRenderGen = 0;
let panelBusy = false;
/** @type {Record<string, number>} */
let cachedUnseenByTab = Object.create(null);

function bumpHomeListRender() {
  homeListRenderGen += 1;
}

function setPanelLoading(busy, { soft = false, label } = {}) {
  if (label) panelLoading.textContent = label;
  else if (!busy) panelLoading.textContent = "加载列表…";
  panelLoading.classList.toggle("is-soft", !!soft);
  panelLoading.hidden = !busy;
  if (soft) return;
  panelBusy = busy;
  tabsHost.querySelectorAll("button").forEach((btn) => {
    btn.disabled = busy;
  });
  rangeHost.querySelectorAll("button").forEach((btn) => {
    btn.disabled = busy;
  });
}

/**
 * @param {object} payload
 * @param {{ keepList?: boolean, soft?: boolean, label?: string }} [opts]
 */
function scheduleHomeSourceList(payload, opts = {}) {
  const keepList = opts.keepList === true;
  const gen = ++homeListRenderGen;
  setPanelLoading(true, {
    soft: keepList || opts.soft === true,
    label: opts.label || (keepList ? "更新中…" : "正在整理频道…"),
  });
  if (!keepList && bodyHost.childElementCount === 0) {
    const placeholder = document.createElement("p");
    placeholder.className = "empty-hint";
    placeholder.textContent = "正在整理频道…";
    bodyHost.appendChild(placeholder);
  }
  const paint = () => {
    if (gen !== homeListRenderGen) return;
    try {
      cachedUnseenByTab = unseenByTab(payload.items, payload.seenMap, payload.rangeKey);
      renderSourceList(bodyHost, payload);
    } finally {
      if (gen === homeListRenderGen) setPanelLoading(false);
    }
  };
  if (typeof requestIdleCallback === "function") {
    requestIdleCallback(() => requestAnimationFrame(paint), { timeout: keepList ? 400 : 200 });
  } else {
    setTimeout(() => requestAnimationFrame(paint), keepList ? 32 : 16);
  }
}

const feed = createFeedController({
  getSettings: () => settings,
  onChange: onFeedUpdate,
});

let tgBindings = /** @type {ReturnType<typeof applyTelegramChrome>} */ ({ tg: null });

function configured() {
  const st = feed.getState();
  return st.autoscriptOk || st.relayOk || st.items.length > 0;
}

function setScreen(next) {
  screen = next;
  headerBackBtn.hidden = next === "home";
  if (next === "home") {
    showBackButton(tgBindings.tg, false);
    setMainButton(tgBindings.tg, { visible: false });
  } else if (next === "list") {
    showBackButton(tgBindings.tg, true);
    setMainButton(tgBindings.tg, { visible: false });
  } else if (next === "detail") {
    showBackButton(tgBindings.tg, true);
    setMainButton(tgBindings.tg, { visible: false });
  } else if (next === "settings") {
    showBackButton(tgBindings.tg, true);
    setMainButton(tgBindings.tg, {
      visible: true,
      text: "保存并连接",
      onClick: () => bodyHost.querySelector("form")?.requestSubmit(),
    });
  }
  render();
}

function goBack() {
  if (screen === "detail") {
    detailItem = null;
    setScreen("list");
    return;
  }
  if (screen === "list" || screen === "settings") {
    listSource = null;
    setScreen("home");
  }
}

function notifyNew(items) {
  if (settings.notify === false) return;
  const notes = noticesForPriorityItems("live", items, {
    notify: true,
    knownIds: lastKnownIds,
    seenFor: (item) => seenSet(seenMap, item?.source),
    sourceNameFor: (item) => item?.source || "",
  });
  const picked = consolidatePriorityNotices(notes, { lastBySource: lastNotifyAt });
  if (!picked.length) return;
  const first = picked[0];
  const extra = picked.length > 1 ? `（另有 ${picked.length - 1} 条）` : "";
  inAppNotify(tgBindings.tg, `${first.title}\n${first.body || ""}${extra}`);
  picked.forEach((n) => {
    if (n.sourceKey) lastNotifyAt[n.sourceKey] = Date.now();
  });
}

let homeRepaintTimer = 0;

function homeListPayloadFrom(st) {
  return {
    tabId: settings.footerTab,
    sources: st.sources,
    items: st.items,
    seenMap,
    rangeKey: settings.range,
    configured: configured(),
    onOpenSource: (meta) => {
      listSource = meta;
      bumpHomeListRender();
      setPanelLoading(false);
      setScreen("list");
    },
  };
}

function updateFeedStatusLine(st) {
  if (st.error) {
    statusEl.textContent = st.refreshing ? "刷新中…" : st.error;
    statusEl.classList.toggle("is-error", !st.refreshing);
  } else {
    statusEl.textContent = st.refreshing
      ? "刷新中（保留当前列表）…"
      : st.autoscriptOk
        ? "已连接 auto-script 实时源"
        : st.relayOk
          ? "已连接中转"
          : "未连接";
    statusEl.classList.remove("is-error");
  }
}

function renderHomeChrome(st) {
  bodyHost.className = "source-list";
  tabsHost.hidden = false;
  rangeHost.hidden = false;
  renderTabs(tabsHost, settings.footerTab, panelBusy ? {} : cachedUnseenByTab, (tabId) => {
    if (tabId === settings.footerTab || panelBusy) return;
    bumpHomeListRender();
    settings = saveSettings({ footerTab: tabId });
    scheduleHomeSourceList(homeListPayloadFrom(st), {
      keepList: true,
      label: "切换分区…",
    });
    renderHomeChrome(st);
  });
  renderRangeBar(rangeHost, settings.range, (rangeKey) => {
    if (rangeKey === settings.range || panelBusy) return;
    bumpHomeListRender();
    settings = saveSettings({ range: rangeKey });
    scheduleHomeSourceList(homeListPayloadFrom(st), {
      keepList: true,
      label: "切换时段…",
    });
    feed.refreshForRangeChange();
    renderHomeChrome(feed.getState());
  });
}

function queueHomeListRepaint(st) {
  clearTimeout(homeRepaintTimer);
  homeRepaintTimer = setTimeout(() => {
    if (screen !== "home" || panelBusy) return;
    scheduleHomeSourceList(homeListPayloadFrom(st), { keepList: true, soft: true });
  }, 500);
}

function onFeedUpdate(st) {
  const ids = Object.create(null);
  (st.items || []).forEach((it) => {
    if (it?.id) ids[it.id] = true;
  });
  const fresh = (st.items || []).filter((it) => it?.id && !lastKnownIds[it.id] && shouldNotifyPriorityItem(it));
  if (fresh.length) notifyNew(fresh);
  lastKnownIds = ids;
  updateFeedStatusLine(st);
  if (screen === "home") {
    if (st.refreshing && !panelBusy) {
      setPanelLoading(true, { soft: true, label: "同步中…" });
    }
    renderHomeChrome(st);
    if (!panelBusy) queueHomeListRepaint(st);
    return;
  }
  render();
}

function renderHome(st) {
  renderHomeChrome(st);
  scheduleHomeSourceList(homeListPayloadFrom(st), { keepList: bodyHost.childElementCount > 0 });
}

function render() {
  titleEl.textContent =
    screen === "home"
      ? "信号关注"
      : screen === "list"
        ? listSource?.name || "消息列表"
        : screen === "detail"
          ? "消息详情"
          : "连接设置";
  const st = feed.getState();
  if (screen === "home") {
    renderHome(st);
    return;
  }
  tabsHost.hidden = true;
  rangeHost.hidden = screen !== "list";
  if (screen === "list" && listSource) {
    bodyHost.className = "msg-list";
    if (!rangeHost.hidden) {
      renderRangeBar(rangeHost, settings.range, (rangeKey) => {
        if (rangeKey === settings.range || panelBusy) return;
        settings = saveSettings({ range: rangeKey });
        feed.refreshForRangeChange();
        render();
      });
    }
    renderMessageList(bodyHost, {
      sourceId: listSource.sourceId,
      sourceName: listSource.name,
      items: st.items,
      rangeKey: settings.range,
      seenMap,
      onOpen: (item) => {
        detailItem = item;
        setScreen("detail");
      },
      onMarkRead: (sourceId, itemId) => {
        seenMap = nextSeen(seenMap, sourceId, itemId);
        saveSeenMap(seenMap);
        render();
      },
    });
    return;
  }
  if (screen === "detail" && detailItem) {
    bodyHost.className = "detail-wrap";
    renderDetail(bodyHost, detailItem, listSource?.name || "");
    return;
  }
  if (screen === "settings") {
    bodyHost.className = "settings-wrap";
    renderSettingsForm(bodyHost, settings, (patch) => {
      settings = saveSettings(patch);
      feed.start();
      statusEl.textContent = "已保存，正在连接…";
      statusEl.classList.remove("is-error");
      setScreen("home");
      inAppNotify(tgBindings.tg, "已保存，正在连接…");
    });
  }
}

tgBindings = applyTelegramChrome(() => setScreen("settings"));
bindBackButton(tgBindings.tg, goBack);
render();
feed.start().catch(() => {
  statusEl.textContent = "连接失败，请在设置中检查地址与密钥";
  statusEl.classList.add("is-error");
});

/** 手机 Telegram WebView 切前后台会连打 visibility；防抖 + 最短间隔，避免刷新风暴卡死 */
let lastVisibilityRefreshAt = 0;
let visibilityRefreshTimer = null;
const VISIBILITY_REFRESH_DEBOUNCE_MS = 1500;
const VISIBILITY_REFRESH_MIN_GAP_MS = 30000;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (visibilityRefreshTimer) clearTimeout(visibilityRefreshTimer);
  visibilityRefreshTimer = setTimeout(() => {
    visibilityRefreshTimer = null;
    const now = Date.now();
    if (now - lastVisibilityRefreshAt < VISIBILITY_REFRESH_MIN_GAP_MS) return;
    lastVisibilityRefreshAt = now;
    feed.refresh();
  }, VISIBILITY_REFRESH_DEBOUNCE_MS);
});