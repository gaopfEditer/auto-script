import {
  AUTOSCRIPT_FEED_WS_RECONNECT_MS,
  DEFAULT_SOURCES,
  QUEUE_LIMIT,
  queueLimitForRange,
  buildAutoscriptFeedBaseCandidates,
  isExtendedAutoscriptFeedSourceId,
  isTradeCard,
  mergeItems,
  queueUrl,
  replaceSourceItems,
  sourcesUrl,
  toWebSocketUrl,
  withOiReportSource,
  normalizeBaseUrl,
} from "../vendor/priority-footer.js";
import {
  mergeAutoscriptFeedSnapshot,
  pullAutoscriptFeedSnapshot,
  fetchPriorityJson,
  applyLivePriorityCard,
  sortedSources,
  autoscriptWsUrl,
  MINIAPP_QUEUE_CAP,
  readCachedSnapshot,
} from "../../src/priority-miniapp-feed.js";
import { parseQueueItems, parseSources } from "../vendor/priority-footer.js";

/** 后台拉取间隔：与猫头鹰约定约 5 分钟，避免小程序端频繁抖动 */
export const FEED_POLL_INTERVAL_MS = 5 * 60 * 1000;
/** WS 重连：指数退避，避免手机 WebView 断线后 2.5s 死循环把 Telegram 卡死 */
export const WS_RECONNECT_MIN_MS = Math.max(2500, AUTOSCRIPT_FEED_WS_RECONNECT_MS || 2500);
export const WS_RECONNECT_MAX_MS = 30000;

function pageIsLoopback() {
  try {
    const h = String(location.hostname || "");
    return h === "localhost" || h === "127.0.0.1" || h === "::1";
  } catch {
    return false;
  }
}

function isLoopbackBase(base) {
  try {
    const u = new URL(String(base || ""));
    return u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  } catch {
    return false;
  }
}

/** HTTPS 公网小程序禁止本机 :3852，也禁止 http:// 候选（mixed-content 会白等再失败） */
export function miniappFeedCandidates(savedBase) {
  const raw = buildAutoscriptFeedBaseCandidates(savedBase || "", { preferRemote: true });
  if (pageIsLoopback()) return raw;
  const pageHttps = (() => {
    try {
      return location.protocol === "https:";
    } catch {
      return true;
    }
  })();
  return raw.filter((base) => {
    if (isLoopbackBase(base)) return false;
    try {
      const u = new URL(String(base));
      if (pageHttps && u.protocol === "http:") return false;
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  });
}

function miniappLimit(rangeKey) {
  const n = queueLimitForRange(rangeKey);
  return Math.min(n > 0 ? n : QUEUE_LIMIT, MINIAPP_QUEUE_CAP);
}

export function createFeedController({ getSettings, onChange }) {
  /** @type {{ sources: object[], items: object[], error: string, refreshing: boolean, autoscriptOk: boolean, relayOk: boolean }} */
  let state = {
    sources: sortedSources(DEFAULT_SOURCES),
    items: [],
    error: "",
    refreshing: false,
    autoscriptOk: false,
    relayOk: false,
  };
  let autoscriptWs = null;
  let relayWs = null;
  let pollTimer = null;
  let autoscriptBase = "";
  let generation = 0;
  let autoscriptWsBackoff = WS_RECONNECT_MIN_MS;
  let relayWsBackoff = WS_RECONNECT_MIN_MS;
  let autoscriptWsTimer = null;
  let relayWsTimer = null;

  function emit() {
    onChange?.({ ...state, sources: state.sources.slice(), items: state.items.slice() });
  }

  function clearWsTimers() {
    if (autoscriptWsTimer) clearTimeout(autoscriptWsTimer);
    if (relayWsTimer) clearTimeout(relayWsTimer);
    autoscriptWsTimer = null;
    relayWsTimer = null;
  }

  function stop() {
    generation += 1;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    clearWsTimers();
    try {
      autoscriptWs?.close();
    } catch {
      /* noop */
    }
    try {
      relayWs?.close();
    } catch {
      /* noop */
    }
    autoscriptWs = null;
    relayWs = null;
    autoscriptWsBackoff = WS_RECONNECT_MIN_MS;
    relayWsBackoff = WS_RECONNECT_MIN_MS;
  }

  async function tryAutoscriptBases(secret) {
    const settings = getSettings();
    const candidates = miniappFeedCandidates(settings.autoscriptFeedBase);
    let lastErr = null;
    if (!candidates.length) {
      state.error = "无可用实时源（默认应为 https://op.c.ezcoin.ink，请检查网络或密钥）";
      return false;
    }
    for (const base of candidates) {
      try {
        const snap = await pullAutoscriptFeedSnapshot(base, secret, getSettings().range, {
          onSources: (catalog) => {
            // sources 先到：先画出频道骨架，避免「半天没数据」
            state.sources = sortedSources(withOiReportSource(catalog));
            state.error = "";
            emit();
          },
        });
        autoscriptBase = base;
        state.autoscriptOk = true;
        state.sources = sortedSources(withOiReportSource(snap.sources));
        state.items = mergeAutoscriptFeedSnapshot(state.items, snap.items, {
          refreshing: state.refreshing,
        });
        state.error = "";
        emit();
        return true;
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr) state.error = String(lastErr.message || lastErr);
    return false;
  }

  async function syncAutoscript({ refreshing = true } = {}) {
    const gen = generation;
    state.refreshing = refreshing;
    const { secret } = getSettings();
    const ok = await tryAutoscriptBases(secret);
    if (gen !== generation) return;
    state.refreshing = false;
    if (!ok && state.items.length === 0) emit();
    else emit();
  }

  function scheduleAutoscriptSocket(gen) {
    if (autoscriptWsTimer) clearTimeout(autoscriptWsTimer);
    autoscriptWsTimer = setTimeout(() => {
      autoscriptWsTimer = null;
      if (gen !== generation) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        scheduleAutoscriptSocket(gen);
        return;
      }
      openAutoscriptSocket();
    }, autoscriptWsBackoff);
  }

  function openAutoscriptSocket() {
    const gen = generation;
    const { secret } = getSettings();
    if (!autoscriptBase || isLoopbackBase(autoscriptBase) && !pageIsLoopback()) return;
    const url = autoscriptWsUrl(autoscriptBase, secret);
    if (!url) return;
    try {
      autoscriptWs = new WebSocket(url);
    } catch {
      scheduleAutoscriptSocket(gen);
      return;
    }
    autoscriptWs.onopen = () => {
      autoscriptWsBackoff = WS_RECONNECT_MIN_MS;
    };
    autoscriptWs.onmessage = (ev) => {
      if (gen !== generation) return;
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!data || data.type !== "priority_card") return;
      if (!isExtendedAutoscriptFeedSourceId(data.source)) return;
      state.items = applyLivePriorityCard(state.items, data);
      state.autoscriptOk = true;
      emit();
    };
    autoscriptWs.onclose = () => {
      if (gen !== generation) return;
      autoscriptWsBackoff = Math.min(
        WS_RECONNECT_MAX_MS,
        Math.max(WS_RECONNECT_MIN_MS, Math.floor(autoscriptWsBackoff * 1.7)),
      );
      scheduleAutoscriptSocket(gen);
    };
  }

  /** 仅当用户显式填写了中转地址时才拉中转；禁止用默认 op.g + 密钥去扇出 */
  async function syncRelay() {
    const settings = getSettings();
    const cfg = settings.relayConfig;
    const explicitRelay = normalizeBaseUrl(settings.relayBase || settings.baseUrl || "");
    if (!cfg.connect || !cfg.base || !explicitRelay || cfg.usedDefault) return;
    try {
      const body = await fetchPriorityJson(sourcesUrl(cfg.base), cfg.secret);
      const sources = parseSources(body);
      const list = sources.length ? sources : DEFAULT_SOURCES;
      const limit = miniappLimit(getSettings().range);
      // 一次 bulk，禁止按来源 Promise.all
      const payload = await fetchPriorityJson(queueUrl(cfg.base, "", limit), cfg.secret);
      const items = parseQueueItems(payload);
      let nextItems = state.items.slice();
      const bySource = Object.create(null);
      items.forEach((it) => {
        if (!it?.source) return;
        if (!bySource[it.source]) bySource[it.source] = [];
        bySource[it.source].push(it);
      });
      list.forEach((source) => {
        nextItems = replaceSourceItems(nextItems, source.id, bySource[source.id] || []);
      });
      state.relayOk = true;
      state.sources = sortedSources(withOiReportSource(mergeItems(state.sources, list)));
      state.items = nextItems;
      state.error = "";
      emit();
    } catch (err) {
      state.error = String(err?.message || err);
      emit();
    }
  }

  function scheduleRelaySocket(gen) {
    if (relayWsTimer) clearTimeout(relayWsTimer);
    relayWsTimer = setTimeout(() => {
      relayWsTimer = null;
      if (gen !== generation) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        scheduleRelaySocket(gen);
        return;
      }
      openRelaySocket();
    }, relayWsBackoff);
  }

  function openRelaySocket() {
    const settings = getSettings();
    const cfg = settings.relayConfig;
    const explicitRelay = normalizeBaseUrl(settings.relayBase || settings.baseUrl || "");
    if (!cfg.connect || !explicitRelay || cfg.usedDefault) return;
    const gen = generation;
    const url = toWebSocketUrl(cfg.base, cfg.secret);
    if (!url) return;
    try {
      relayWs = new WebSocket(url);
    } catch {
      scheduleRelaySocket(gen);
      return;
    }
    relayWs.onopen = () => {
      relayWsBackoff = WS_RECONNECT_MIN_MS;
    };
    relayWs.onmessage = (ev) => {
      if (gen !== generation) return;
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!data || data.type !== "priority_card") return;
      state.items = applyLivePriorityCard(state.items, data);
      state.relayOk = true;
      emit();
    };
    relayWs.onclose = () => {
      if (gen !== generation) return;
      relayWsBackoff = Math.min(
        WS_RECONNECT_MAX_MS,
        Math.max(WS_RECONNECT_MIN_MS, Math.floor(relayWsBackoff * 1.7)),
      );
      scheduleRelaySocket(gen);
    };
  }

  async function start() {
    stop();
    const gen = generation;
    // 先用 session 缓存铺底，公网 FRP 慢时不至于白屏干等
    const cached = readCachedSnapshot();
    if (cached && (cached.sources.length || cached.items.length)) {
      state.sources = sortedSources(withOiReportSource(cached.sources));
      state.items = mergeAutoscriptFeedSnapshot([], cached.items, { refreshing: false });
      state.refreshing = true;
      state.error = "";
      emit();
    }
    await syncAutoscript({ refreshing: !!cached });
    if (gen !== generation) return;
    openAutoscriptSocket();
    await syncRelay();
    if (gen !== generation) return;
    openRelaySocket();
    pollTimer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      syncAutoscript({ refreshing: true });
      syncRelay();
    }, FEED_POLL_INTERVAL_MS);
  }

  /** 切换 today / 24h 等与桌面气泡相同：按新 limit 重拉，避免合并残留导致计数错位 */
  async function refreshForRangeChange() {
    const gen = generation;
    state.refreshing = true;
    emit();
    const ok = await tryAutoscriptBases(getSettings().secret);
    if (gen !== generation) return;
    state.refreshing = false;
    if (ok) await syncRelay();
    emit();
  }

  return {
    getState: () => state,
    start,
    stop,
    refresh: () => syncAutoscript({ refreshing: true }).then(() => syncRelay()),
    refreshForRangeChange,
    isTradeCard,
  };
}
