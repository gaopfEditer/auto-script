/** @typedef {import('vue-router').RouteLocationNormalizedLoaded} Route */

/** 与 App.vue KeepAlive :include 对齐 */
export const KEEP_ALIVE_VIEW_NAMES = [
  "OiMonitorView",
  "NewsHotView",
  "TelegramPromView",
  "ShowView",
  "CardArchiveView",
  "CardEvalView",
  "SignalChannelProfileView",
  "CommunityView",
];

const PERSIST_ROUTE_NAMES = new Set([
  "oi",
  "news",
  "telegram",
  "show-rank",
  "show-messages",
  "cards",
  "eval",
  "profiles",
  "community",
]);

/**
 * RouterView 组件 key：缓存页用稳定 key，避免切 tab 整页卸载；其余页仍受 viewEpoch 软刷新。
 * @param {Route} r
 * @param {number} viewEpoch
 */
export function collectorRouterViewKey(r, viewEpoch) {
  const name = String(r.name ?? "");
  if (name === "show-rank" || name === "show-messages") return "show-persist";
  if (PERSIST_ROUTE_NAMES.has(name)) return `${name}-persist`;
  return `${viewEpoch}:${r.fullPath}`;
}