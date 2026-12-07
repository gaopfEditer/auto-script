/**
 * Telegram 优先队列 Mini App 数据层：与桌面 footer 相同的合并规则，刷新时保留 last-good 列表。
 */
import {
  AUTOSCRIPT_FEED_SOURCES,
  KOLVIP_AUTOTRADE_SOURCES,
  KOLVIP_STRATEGY_SOURCES,
  QUEUE_LIMIT,
  queueLimitForRange,
  arrangePrioritySources,
  autoscriptFeedQueueUrl,
  autoscriptFeedSourcesUrl,
  autoscriptFeedWebSocketUrl,
  ingestPriorityFrame,
  isExtendedAutoscriptFeedSourceId,
  mergeFeedCatalogSources,
  mergeAutoscriptFeedSnapshot,
  mergeRelayQueueWithLocalItems,
  parseQueueItems,
  parseSources,
} from "../telegram-priority-miniapp/vendor/priority-footer.js";

export { mergeAutoscriptFeedSnapshot };

/** Mini App bulk 上限：手机 WebView 解析过大 JSON 会卡死 Telegram；并缩短首屏等待 */
export const MINIAPP_QUEUE_CAP = 20;
export const MINIAPP_FETCH_TIMEOUT_MS = 10000;
export const MINIAPP_BULK_TIMEOUT_MS = 25000;
export const MINIAPP_CACHE_KEY = "taskos.tgmini.priority.lastSnapshot.v1";

/** 拉取进行中且新快照为空时，继续展示上一份列表（避免闪烁空白）。 */
export function keepLastGoodItems(currentItems, incomingItems, { refreshing = false } = {}) {
  const cur = Array.isArray(currentItems) ? currentItems : [];
  const inc = Array.isArray(incomingItems) ? incomingItems : [];
  if (refreshing && inc.length === 0 && cur.length > 0) return cur.slice();
  return inc.slice();
}

export function buildAutoscriptCatalogSources(body) {
  const listed = parseSources(body);
  if (!listed.length) {
    return mergeFeedCatalogSources(
      AUTOSCRIPT_FEED_SOURCES.concat(KOLVIP_AUTOTRADE_SOURCES).concat(KOLVIP_STRATEGY_SOURCES),
    );
  }
  return mergeFeedCatalogSources(listed);
}

export async function fetchPriorityJson(url, secret, { timeoutMs = MINIAPP_FETCH_TIMEOUT_MS } = {}) {
  if (!url) throw new Error("url empty");
  const headers = { Accept: "application/json" };
  if (secret) {
    headers.Authorization = `Bearer ${secret}`;
    headers["X-Relay-Secret"] = secret;
  }
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer =
    ctrl && timeoutMs > 0
      ? setTimeout(() => {
          try {
            ctrl.abort();
          } catch {
            /* noop */
          }
        }, timeoutMs)
      : null;
  try {
    const res = await fetch(url, {
      headers,
      cache: "no-store",
      credentials: "omit",
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  } catch (err) {
    if (err && (err.name === "AbortError" || /abort/i.test(String(err.message || err)))) {
      throw new Error(`timeout ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function miniappQueueLimit(rangeKey) {
  const n = queueLimitForRange(rangeKey);
  return Math.min(n > 0 ? n : QUEUE_LIMIT, MINIAPP_QUEUE_CAP);
}

export function readCachedSnapshot() {
  try {
    const raw = sessionStorage.getItem(MINIAPP_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const sources = Array.isArray(parsed.sources) ? parsed.sources : [];
    const items = Array.isArray(parsed.items) ? parsed.items : [];
    if (!sources.length && !items.length) return null;
    return { sources, items, cachedAt: Number(parsed.cachedAt) || 0 };
  } catch {
    return null;
  }
}

export function writeCachedSnapshot(sources, items) {
  try {
    sessionStorage.setItem(
      MINIAPP_CACHE_KEY,
      JSON.stringify({
        sources: Array.isArray(sources) ? sources.slice(0, 80) : [],
        items: Array.isArray(items) ? items.slice(0, MINIAPP_QUEUE_CAP) : [],
        cachedAt: Date.now(),
      }),
    );
  } catch {
    /* quota / private mode */
  }
}

/**
 * 并行拉取 sources + 一次 bulk（禁止按来源扇出）。
 * onSources：sources 先到时可渐进渲染频道列表，缩短「半天没数据」体感。
 */
export async function pullAutoscriptFeedSnapshot(
  base,
  secret,
  rangeKey = "today",
  { onSources } = {},
) {
  const limit = miniappQueueLimit(rangeKey);
  const sourcesUrl = autoscriptFeedSourcesUrl(base);
  const bulkUrl = autoscriptFeedQueueUrl(base, "", limit);
  if (!sourcesUrl || !bulkUrl) throw new Error("autoscript feed url empty");

  const sourcesPromise = fetchPriorityJson(sourcesUrl, secret, {
    timeoutMs: MINIAPP_FETCH_TIMEOUT_MS,
  }).then((body) => {
    const catalog = buildAutoscriptCatalogSources(body);
    try {
      onSources?.(catalog);
    } catch {
      /* UI hook must not break fetch */
    }
    return catalog;
  });
  const bulkPromise = fetchPriorityJson(bulkUrl, secret, {
    timeoutMs: MINIAPP_BULK_TIMEOUT_MS,
  })
    .then((payload) => ({ ok: true, payload }))
    .catch((err) => ({ ok: false, err }));

  const [catalog, bulkResult] = await Promise.all([sourcesPromise, bulkPromise]);
  let next = [];
  let partial = false;
  if (bulkResult && bulkResult.ok) {
    next = parseQueueItems(bulkResult.payload).filter(
      (item) => item && isExtendedAutoscriptFeedSourceId(item.source),
    );
  } else {
    // FRP 慢时 bulk 可能超时；保留频道列表 + 缓存条目，避免整页失败空白
    partial = true;
    const cached = readCachedSnapshot();
    if (cached?.items?.length) next = cached.items.slice();
  }
  writeCachedSnapshot(catalog, next);
  return { sources: catalog, items: next, groups: [], partial };
}

export function applyLivePriorityCard(items, frame) {
  return ingestPriorityFrame(Array.isArray(items) ? items : [], frame);
}

export function autoscriptWsUrl(base, secret) {
  return autoscriptFeedWebSocketUrl(base, secret || "");
}

export function sortedSources(sources) {
  return arrangePrioritySources(sources || []);
}

export function mergeRelayWithAutoscript(items, localRows, autoscriptConfigured) {
  return mergeRelayQueueWithLocalItems(items, localRows || [], !!autoscriptConfigured);
}
