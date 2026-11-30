/**
 * Telegram 优先队列 Mini App 数据层：与桌面 footer 相同的合并规则，刷新时保留 last-good 列表。
 */
import {
  AUTOSCRIPT_FEED_SOURCES,
  KOLVIP_AUTOTRADE_SOURCES,
  KOLVIP_STRATEGY_SOURCES,
  QUEUE_LIMIT,
  arrangePrioritySources,
  autoscriptFeedQueueUrl,
  autoscriptFeedSourcesUrl,
  autoscriptFeedWebSocketUrl,
  ingestPriorityFrame,
  isExtendedAutoscriptFeedSourceId,
  itemBelongsToFeedSource,
  mergeFeedCatalogSources,
  mergeItems,
  mergeRelayQueueWithLocalItems,
  parseQueueItems,
  parseSources,
  replaceSourceItems,
} from "../telegram-priority-miniapp/vendor/priority-footer.js";

/** 拉取进行中且新快照为空时，继续展示上一份列表（避免闪烁空白）。 */
export function keepLastGoodItems(currentItems, incomingItems, { refreshing = false } = {}) {
  const cur = Array.isArray(currentItems) ? currentItems : [];
  const inc = Array.isArray(incomingItems) ? incomingItems : [];
  if (refreshing && inc.length === 0 && cur.length > 0) return cur.slice();
  return inc.slice();
}

/**
 * 与桌面 applyAutoscriptItems 相同：替换扩展 feed 来源条目，刷新时空结果不抹掉旧数据。
 */
export function mergeAutoscriptFeedSnapshot(currentItems, nextItems, { refreshing = false } = {}) {
  const cur = Array.isArray(currentItems) ? currentItems : [];
  let incoming = Array.isArray(nextItems) ? nextItems : [];
  if (refreshing && incoming.length === 0 && cur.some((it) => it && isExtendedAutoscriptFeedSourceId(it.source))) {
    return cur.slice();
  }
  const sourceIds = Object.create(null);
  incoming.forEach((item) => {
    if (item && item.source) sourceIds[item.source] = true;
  });
  let merged = cur.filter((item) => item && !isExtendedAutoscriptFeedSourceId(item.source));
  Object.keys(sourceIds).forEach((sid) => {
    merged = replaceSourceItems(
      merged,
      sid,
      incoming.filter((item) => itemBelongsToFeedSource(item, sid)),
    );
  });
  return merged;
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

export async function fetchPriorityJson(url, secret) {
  if (!url) throw new Error("url empty");
  const headers = { Accept: "application/json" };
  if (secret) {
    headers.Authorization = `Bearer ${secret}`;
    headers["X-Relay-Secret"] = secret;
  }
  const res = await fetch(url, { headers, cache: "no-store", credentials: "omit" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * 拉取 auto-script live-feed 全量快照（与桌面 pullAutoscriptFeed 对齐）。
 * @returns {Promise<{ sources: Array<{id:string,name:string}>, items: object[] }>}
 */
export async function pullAutoscriptFeedSnapshot(base, secret) {
  const sourcesUrl = autoscriptFeedSourcesUrl(base);
  if (!sourcesUrl) throw new Error("autoscript feed url empty");
  const body = await fetchPriorityJson(sourcesUrl, secret);
  const catalog = buildAutoscriptCatalogSources(body);
  const groups = await Promise.all(
    catalog.map(async (source) => {
      try {
        const payload = await fetchPriorityJson(
          autoscriptFeedQueueUrl(base, source.id, QUEUE_LIMIT),
          secret,
        );
        return parseQueueItems(payload).filter((item) => itemBelongsToFeedSource(item, source.id));
      } catch {
        return [];
      }
    }),
  );
  let next = [];
  groups.forEach((g) => {
    next = next.concat(g);
  });
  try {
    const bulkPayload = await fetchPriorityJson(autoscriptFeedQueueUrl(base, "", QUEUE_LIMIT), secret);
    const bulk = parseQueueItems(bulkPayload).filter(
      (item) => item && isExtendedAutoscriptFeedSourceId(item.source),
    );
    next = mergeItems(next, bulk);
  } catch {
    /* optional bulk */
  }
  return { sources: catalog, items: next };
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