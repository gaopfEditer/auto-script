import {
  AUTOSCRIPT_FEED_WS_RECONNECT_MS,
  DEFAULT_SOURCES,
  QUEUE_LIMIT,
  buildAutoscriptFeedBaseCandidates,
  isExtendedAutoscriptFeedSourceId,
  isTradeCard,
  mergeItems,
  queueUrl,
  replaceSourceItems,
  sourcesUrl,
  toWebSocketUrl,
  withOiReportSource,
} from "../vendor/priority-footer.js";
import {
  mergeAutoscriptFeedSnapshot,
  pullAutoscriptFeedSnapshot,
  fetchPriorityJson,
  applyLivePriorityCard,
  sortedSources,
  autoscriptWsUrl,
} from "../../src/priority-miniapp-feed.js";
import { parseQueueItems, parseSources } from "../vendor/priority-footer.js";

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

  function emit() {
    onChange?.({ ...state, sources: state.sources.slice(), items: state.items.slice() });
  }

  function stop() {
    generation += 1;
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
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
  }

  async function tryAutoscriptBases(secret) {
    const settings = getSettings();
    const candidates = buildAutoscriptFeedBaseCandidates(settings.autoscriptFeedBase);
    let lastErr = null;
    for (const base of candidates) {
      try {
        const snap = await pullAutoscriptFeedSnapshot(base, secret);
        autoscriptBase = base;
        state.autoscriptOk = true;
        state.sources = sortedSources(withOiReportSource(snap.sources));
        state.items = mergeAutoscriptFeedSnapshot(state.items, snap.items, { refreshing: state.refreshing });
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

  function openAutoscriptSocket() {
    const gen = generation;
    const { secret } = getSettings();
    const url = autoscriptWsUrl(autoscriptBase, secret);
    if (!url) return;
    try {
      autoscriptWs = new WebSocket(url);
    } catch {
      return;
    }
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
      setTimeout(() => {
        if (gen !== generation) return;
        if (autoscriptBase) openAutoscriptSocket();
      }, AUTOSCRIPT_FEED_WS_RECONNECT_MS);
    };
  }

  async function syncRelay() {
    const settings = getSettings();
    const cfg = settings.relayConfig;
    if (!cfg.connect || !cfg.base) return;
    try {
      const body = await fetchPriorityJson(sourcesUrl(cfg.base), cfg.secret);
      const sources = parseSources(body);
      const list = sources.length ? sources : DEFAULT_SOURCES;
      let nextItems = state.items.slice();
      await Promise.all(
        list.map(async (source) => {
          const payload = await fetchPriorityJson(
            queueUrl(cfg.base, source.id, QUEUE_LIMIT),
            cfg.secret,
          );
          const items = parseQueueItems(payload).filter((it) => it.source === source.id);
          nextItems = replaceSourceItems(nextItems, source.id, items);
        }),
      );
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

  function openRelaySocket() {
    const settings = getSettings();
    const cfg = settings.relayConfig;
    if (!cfg.connect) return;
    const gen = generation;
    const url = toWebSocketUrl(cfg.base, cfg.secret);
    if (!url) return;
    try {
      relayWs = new WebSocket(url);
    } catch {
      return;
    }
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
      setTimeout(() => {
        if (gen !== generation) return;
        openRelaySocket();
      }, AUTOSCRIPT_FEED_WS_RECONNECT_MS);
    };
  }

  async function start() {
    stop();
    const gen = generation;
    await syncAutoscript({ refreshing: false });
    if (gen !== generation) return;
    openAutoscriptSocket();
    await syncRelay();
    if (gen !== generation) return;
    openRelaySocket();
    pollTimer = setInterval(() => {
      syncAutoscript({ refreshing: true });
      syncRelay();
    }, 10000);
  }

  return {
    getState: () => state,
    start,
    stop,
    refresh: () => syncAutoscript({ refreshing: true }).then(() => syncRelay()),
    isTradeCard,
  };
}