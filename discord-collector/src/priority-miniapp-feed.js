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
  replaceSourceItems,
} from "../telegram-priority-miniapp/vendor/priority-footer.js";

export { mergeAutoscriptFeedSnapshot };

/** 跟单等来源：bulk 每来源 cap（与线上一致，避免 copy 队列过大拖死 WebView） */
export const MINIAPP_QUEUE_CAP = 20;
/** Telegram 频道：按来源加深拉取（单频道约数 KB），避免最近 20 条闲聊挤掉信号卡 */
export const MINIAPP_TELEGRAM_SOURCE_LIMIT = 200;
/** session 缓存条目上限（大于 bulk cap，容纳多频道加深后的合并结果） */
export const MINIAPP_CACHE_ITEM_CAP = 500;
export const MINIAPP_FETCH_TIMEOUT_MS = 10000;
export const MINIAPP_BULK_TIMEOUT_MS = 25000;
export const MINIAPP_TELEGRAM_FETCH_TIMEOUT_MS = 15000;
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

function miniappBulkLimit(rangeKey) {
  const n = queueLimitForRange(rangeKey);
  return Math.min(n > 0 ? n : QUEUE_LIMIT, MINIAPP_QUEUE_CAP);
}

export function miniappTelegramQueueLimit(rangeKey) {
  const n = queueLimitForRange(rangeKey);
  return Math.min(n > 0 ? n : QUEUE_LIMIT, MINIAPP_TELEGRAM_SOURCE_LIMIT);
}

/** @param {Array<{id?: string}>} catalog */
export function telegramFeedSourceIdsFromCatalog(catalog) {
  const seen = new Set();
  const out = [];
  for (const row of catalog || []) {
    const id = row && row.id ? String(row.id) : "";
    if (!id.startsWith("tg_") || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * bulk 保留跟单等来源的浅窗口；Telegram 来源用加深队列覆盖（与 task-os 气泡逐来源拉取一致）。
 */
export function mergeMiniappBulkWithTelegramDepth(bulkItems, telegramGroups) {
  let merged = Array.isArray(bulkItems) ? bulkItems.slice() : [];
  for (const g of telegramGroups || []) {
    if (!g?.ok || !g.sourceId) continue;
    const rows = Array.isArray(g.items) ? g.items : [];
    merged = replaceSourceItems(merged, g.sourceId, rows);
  }
  return merged;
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
        items: Array.isArray(items) ? items.slice(0, MINIAPP_CACHE_ITEM_CAP) : [],
        cachedAt: Date.now(),
      }),
    );
  } catch {
    /* quota / private mode */
  }
}

/**
 * sources + bulk（跟单等 limit=20/来源）+ 并行加深 tg_*（limit 至 200/来源，体积小）。
 * onSources：catalog 先到时可渐进渲染频道列表。
 */
export async function pullAutoscriptFeedSnapshot(
  base,
  secret,
  rangeKey = "today",
  { onSources } = {},
) {
  const bulkLimit = miniappBulkLimit(rangeKey);
  const tgLimit = miniappTelegramQueueLimit(rangeKey);
  const sourcesUrl = autoscriptFeedSourcesUrl(base);
  const bulkUrl = autoscriptFeedQueueUrl(base, "", bulkLimit);
  if (!sourcesUrl || !bulkUrl) throw new Error("autoscript feed url empty");

  const catalog = await fetchPriorityJson(sourcesUrl, secret, {
    timeoutMs: MINIAPP_FETCH_TIMEOUT_MS,
  }).then((body) => {
    const built = buildAutoscriptCatalogSources(body);
    try {
      onSources?.(built);
    } catch {
      /* UI hook must not break fetch */
    }
    return built;
  });

  const tgSourceIds = telegramFeedSourceIdsFromCatalog(catalog);
  const bulkPromise = fetchPriorityJson(bulkUrl, secret, {
    timeoutMs: MINIAPP_BULK_TIMEOUT_MS,
  })
    .then((payload) => ({ ok: true, payload }))
    .catch((err) => ({ ok: false, err }));

  const tgPromises = tgSourceIds.map((sourceId) => {
    const url = autoscriptFeedQueueUrl(base, sourceId, tgLimit);
    return fetchPriorityJson(url, secret, { timeoutMs: MINIAPP_TELEGRAM_FETCH_TIMEOUT_MS })
      .then((payload) => ({
        sourceId,
        ok: true,
        items: parseQueueItems(payload).filter(
          (item) => item && isExtendedAutoscriptFeedSourceId(item.source),
        ),
      }))
      .catch(() => ({ sourceId, ok: false, items: [] }));
  });

  const [bulkResult, ...telegramGroups] = await Promise.all([bulkPromise, ...tgPromises]);

  let next = [];
  let partial = false;
  if (bulkResult?.ok) {
    next = parseQueueItems(bulkResult.payload).filter(
      (item) => item && isExtendedAutoscriptFeedSourceId(item.source),
    );
  } else {
    partial = true;
    const cached = readCachedSnapshot();
    if (cached?.items?.length) next = cached.items.slice();
  }

  const tgOk = telegramGroups.filter((g) => g?.ok);
  if (tgOk.length) {
    next = mergeMiniappBulkWithTelegramDepth(next, tgOk);
    if (bulkResult?.ok && tgOk.length < telegramGroups.length) partial = true;
  } else if (!bulkResult?.ok && !next.length) {
    partial = true;
  }

  writeCachedSnapshot(catalog, next);
  return { sources: catalog, items: next, groups: telegramGroups, partial };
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
