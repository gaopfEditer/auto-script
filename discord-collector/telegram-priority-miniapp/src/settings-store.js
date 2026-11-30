import {
  DEFAULT_AUTOSCRIPT_FEED_BASE_URL,
  DEFAULT_BASE_URL,
  STORAGE_KEYS,
  normalizeBaseUrl,
  parseNotifyFlag,
  resolvePriorityConfig,
} from "../vendor/priority-footer.js";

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

export function loadSettings() {
  const baseUrl = read(MINIAPP_KEYS.baseUrl) || "";
  const secret = read(MINIAPP_KEYS.secret) || "";
  const autoscriptFeedBase =
    normalizeBaseUrl(read(MINIAPP_KEYS.autoscriptFeedBase) || "") ||
    DEFAULT_AUTOSCRIPT_FEED_BASE_URL;
  const notify = parseNotifyFlag(read(MINIAPP_KEYS.notify));
  const range = read(MINIAPP_KEYS.range) || "today";
  const footerTab = read(MINIAPP_KEYS.activeTab) || read(MINIAPP_KEYS.footerTab) || "main";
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
  write(MINIAPP_KEYS.range, next.range || "today");
  write(MINIAPP_KEYS.activeTab, next.footerTab || "main");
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