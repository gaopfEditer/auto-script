import "./app.css";
import {
  applyTelegramChrome,
  bindBackButton,
  inAppNotify,
  safeInsets,
  setMainButton,
  showBackButton,
} from "./telegram.js";
import { loadSettings, saveSettings, loadSeenMap, saveSeenMap } from "./settings-store.js";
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
const titleEl = document.createElement("h1");
titleEl.className = "app-title";
header.appendChild(titleEl);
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

function onFeedUpdate(st) {
  const ids = Object.create(null);
  (st.items || []).forEach((it) => {
    if (it?.id) ids[it.id] = true;
  });
  const fresh = (st.items || []).filter((it) => it?.id && !lastKnownIds[it.id] && shouldNotifyPriorityItem(it));
  if (fresh.length) notifyNew(fresh);
  lastKnownIds = ids;
  if (st.error) {
    statusEl.textContent = st.refreshing ? "刷新中…" : st.error;
    statusEl.classList.toggle("is-error", !st.refreshing);
  } else {
    statusEl.textContent = st.refreshing
      ? "刷新中（保留上次列表）…"
      : st.autoscriptOk
        ? "已连接 auto-script 实时源"
        : st.relayOk
          ? "已连接中转"
          : "未连接";
    statusEl.classList.remove("is-error");
  }
  render();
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
    bodyHost.className = "source-list";
    tabsHost.hidden = false;
    rangeHost.hidden = false;
    const unseen = unseenByTab(st.items, seenMap);
    renderTabs(tabsHost, settings.footerTab, unseen, (tabId) => {
      settings = saveSettings({ footerTab: tabId });
      render();
    });
    renderRangeBar(rangeHost, settings.range, (rangeKey) => {
      settings = saveSettings({ range: rangeKey });
      render();
    });
    renderSourceList(bodyHost, {
      tabId: settings.footerTab,
      sources: st.sources,
      items: st.items,
      seenMap,
      configured: configured(),
      onOpenSource: (meta) => {
        listSource = meta;
        setScreen("list");
      },
    });
    return;
  }
  tabsHost.hidden = true;
  rangeHost.hidden = screen !== "list";
  if (screen === "list" && listSource) {
    bodyHost.className = "msg-list";
    if (!rangeHost.hidden) {
      renderRangeBar(rangeHost, settings.range, (rangeKey) => {
        settings = saveSettings({ range: rangeKey });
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

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") feed.refresh();
});