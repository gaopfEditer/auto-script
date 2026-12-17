import {
  PUBLIC_AUTOSCRIPT_FEED_BASE_URL,
  DEFAULT_BASE_URL,
  DEFAULT_FOOTER_TAB,
  DEFAULT_ITEM_RANGE,
  STORAGE_KEYS,
  normalizeBaseUrl,
  parseFooterTabKey,
  parseNotifyFlag,
  parseRangeKey,
  resolvePriorityConfig,
} from "../vendor/priority-footer.js";

/** TG WebView 里 localStorage 偶发不写回；内存值保证本次会话内「今天/近24h」切换与 Task OS 气泡一致 */
let activeRangeKey = "";
/** 小程序每次打开默认「主要关注」；会话内切换只改内存，不跟桌面 footerTab 共用 */
let activeFooterTab = DEFAULT_FOOTER_TAB;

const MINIAPP_KEYS = Object.freeze({
  ...STORAGE_KEYS,
  /** Mini App 专用：上次选中的关注分区 */
  activeTab: "taskos.tgmini.priority.footerTab",
});

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    if (value == null || value === "") localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* noop */
  }
}

/** 每次打开 Mini App：默认「主要关注」，不沿用桌面或旧版存的 footerTab */
export function beginMiniappSession() {
  activeFooterTab = DEFAULT_FOOTER_TAB;
  try {
    localStorage.removeItem(MINIAPP_KEYS.activeTab);
    localStorage.removeItem(MINIAPP_KEYS.footerTab);
  } catch {
    /* noop */
  }
}

export function loadSettings() {
  const baseUrl = read(MINIAPP_KEYS.baseUrl) || "";
  const secret = read(MINIAPP_KEYS.secret) || "";
  const autoscriptFeedBase =
    normalizeBaseUrl(read(MINIAPP_KEYS.autoscriptFeedBase) || "") ||
    PUBLIC_AUTOSCRIPT_FEED_BASE_URL;
  const notify = parseNotifyFlag(read(MINIAPP_KEYS.notify));
  const range =
    activeRangeKey ||
    parseRangeKey(read(MINIAPP_KEYS.range) || DEFAULT_ITEM_RANGE);
  const footerTab = parseFooterTabKey(activeFooterTab || DEFAULT_FOOTER_TAB);
  return {
    baseUrl,
    relayBase: baseUrl,
    secret: String(secret).trim(),
    autoscriptFeedBase,
    notify,
    range,
    footerTab,
    relayConfig: resolvePriorityConfig(baseUrl, secret),
    defaultRelay: DEFAULT_BASE_URL,
    defaultAutoscriptFeed: PUBLIC_AUTOSCRIPT_FEED_BASE_URL,
  };
}

export function saveSettings(patch) {
  const prev = loadSettings();
  const next = { ...prev, ...patch };
  write(MINIAPP_KEYS.baseUrl, next.baseUrl || "");
  write(MINIAPP_KEYS.secret, next.secret || "");
  write(
    MINIAPP_KEYS.autoscriptFeedBase,
    normalizeBaseUrl(next.autoscriptFeedBase || "") || "",
  );
  write(MINIAPP_KEYS.notify, next.notify === false ? "0" : "1");
  const nextRange = parseRangeKey(next.range || DEFAULT_ITEM_RANGE);
  activeRangeKey = nextRange;
  write(MINIAPP_KEYS.range, nextRange);
  if (next.footerTab != null) {
    activeFooterTab = parseFooterTabKey(next.footerTab);
  }
  return loadSettings();
}

export function loadSeenMap() {
  try {
    const raw = read(MINIAPP_KEYS.seen);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function saveSeenMap(map) {
  write(MINIAPP_KEYS.seen, JSON.stringify(map || {}));
}

export { MINIAPP_KEYS };