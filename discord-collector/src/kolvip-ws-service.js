/**
 * 巨鲸 kolvip 实时 WebSocket（/api-v1/webu/ws?token=…）→ 与 HTTP 列表兜底分开。
 * 心跳与重连对齐官网 kolvip.vip/web 的 Live：每 25 秒发送 {"type":"ping"}，
 * 把服务端 hb/pong 只当保活（更新 lastRx）；假死 60 秒无下行则重连。
 * 断线失败退避 0.5s/2s/4s/8s/15s。短命连接不把失败计数清零。
 * 重连补拉由调用方走 /webu/messages_after 增量，而不是整表扫 8 路。
 */
import WebSocket from "ws";
import { config } from "./config.js";
import { resolveKolvipApiWtoken } from "./kolvip-api-auth.js";
import { kolvipApiRawToDomMessage } from "./kolvip-api-message.js";
import { getKolvipMappingByKolvipId } from "./kolvip-cdp-config.js";
import { ingestKolvipMessageBatch } from "./kolvip-ingest.js";
import { cacheKolvipMessageAuthorAvatars } from "./kolvip-avatar-cache.js";
import {
  isKolvipAuthPaused,
  kolvipTokenFingerprint,
  maybeResumeKolvipAuth,
  pauseKolvipAuth,
} from "./kolvip-auth-gate.js";
import { kolvipBrowserWsHeaders } from "./kolvip-browser-client.js";

/** 官网 Live：服务器约每 25 秒发心跳，客户端同样间隔发 ping */
export const KOLVIP_WS_PING_INTERVAL_MS = 25_000;
/** 官网前台：连续 60 秒没收到任何帧则重连 */
export const KOLVIP_WS_STALE_MS = 60_000;
/** 官网 failed()：第一次马上重连，之后 2/4/8/15 秒 */
export const KOLVIP_WS_RETRY_DELAYS_MS = [500, 2_000, 4_000, 8_000, 15_000];
/** 连接需稳定这么久才把失败计数清零（避免 61 秒 1006 后立刻按 0.5s 连打） */
export const KOLVIP_WS_STABLE_MS = 60_000;
/** 连续异常最多重试次数，达到后停止，隔一段时间再复查 */
export const KOLVIP_WS_RETRY_MAX_DEFAULT = 5;
export const KOLVIP_WS_RETRY_PAUSE_MIN_MS_DEFAULT = 10 * 60_000;
export const KOLVIP_WS_RETRY_PAUSE_MAX_MS_DEFAULT = 30 * 60_000;

export function kolvipWsRetryMax() {
  const n = Number(config.kolvipWsRetryMax);
  return Math.max(1, Number.isFinite(n) && n > 0 ? n : KOLVIP_WS_RETRY_MAX_DEFAULT);
}

export function kolvipWsShouldStopRetrying(failStreak, max = kolvipWsRetryMax()) {
  return Number(failStreak) >= max;
}

export function nextKolvipWsRetryPauseMs(random = Math.random) {
  const lo = Math.max(
    60_000,
    Number(config.kolvipWsRetryPauseMinMs) || KOLVIP_WS_RETRY_PAUSE_MIN_MS_DEFAULT
  );
  const hi = Math.max(
    lo,
    Number(config.kolvipWsRetryPauseMaxMs) || KOLVIP_WS_RETRY_PAUSE_MAX_MS_DEFAULT
  );
  return Math.round(lo + random() * (hi - lo));
}

export function kolvipWsClientPingPayload() {
  return '{"type":"ping"}';
}

/** @param {number} retry 从 1 起 */
export function kolvipWsRetryDelayMs(retry) {
  const i = Math.max(1, Number(retry) || 1) - 1;
  const last = KOLVIP_WS_RETRY_DELAYS_MS.length - 1;
  return KOLVIP_WS_RETRY_DELAYS_MS[Math.min(i, last)];
}

/**
 * @param {string} wtoken
 */
export function kolvipWebSocketUrl(wtoken) {
  const base = String(config.kolvipApiBaseUrl ?? "https://kolvip.vip/api-v1").replace(/\/$/, "");
  const wsBase = base.replace(/^http/i, "ws");
  return `${wsBase}/webu/ws?token=${encodeURIComponent(String(wtoken ?? "").trim())}`;
}

/**
 * @param {string} wtoken
 */
export function kolvipWsConnectOptions(wtoken) {
  return {
    url: kolvipWebSocketUrl(wtoken),
    headers: kolvipBrowserWsHeaders(),
  };
}

/**
 * @param {unknown} raw
 */
export function parseKolvipWsFrame(raw) {
  if (!raw || typeof raw !== "object") return { kind: "ignore" };
  const o = /** @type {{ type?: string, data?: unknown }} */ (raw);
  const type = String(o.type ?? "").trim().toLowerCase();
  // 官网：服务器 hb/pong 只用来确认连接还活着；客户端发送 type=ping
  if (type === "hb" || type === "pong" || type === "ping") return { kind: "heartbeat" };
  if (type === "msgs" && Array.isArray(o.data)) {
    /** @type {{ kolvipChannelId: string, message: import("./kolvip-cdp-message.js").KolvipDomMessage }[]} */
    const messages = [];
    for (const item of o.data) {
      if (!item || typeof item !== "object") continue;
      const dom = kolvipApiRawToDomMessage(/** @type {Record<string, unknown>} */ (item));
      const kid = String(/** @type {{ channel_id?: unknown }} */ (item).channel_id ?? "").trim();
      if (dom.dataId && kid) messages.push({ kolvipChannelId: kid, message: dom });
    }
    return messages.length ? { kind: "messages", messages } : { kind: "ignore" };
  }
  if (type !== "msg" || !o.data || typeof o.data !== "object") return { kind: "ignore" };
  const dom = kolvipApiRawToDomMessage(/** @type {Record<string, unknown>} */ (o.data));
  if (!dom.dataId) return { kind: "ignore" };
  const kid = String(/** @type {{ channel_id?: unknown }} */ (o.data).channel_id ?? "").trim();
  if (!kid) return { kind: "ignore" };
  return { kind: "message", kolvipChannelId: kid, message: dom };
}

/**
 * @param {{
 *   store: ReturnType<typeof import("./store.js").openStore>,
 *   log: ReturnType<typeof import("./logger.js").createLogger>,
 *   broadcast?: (channel: string, payload: Record<string, unknown>) => void,
 *   signalCards: NonNullable<Parameters<typeof ingestKolvipMessageBatch>[0]["signalCards"]>,
 *   getSeen: () => Promise<Record<string, unknown>>,
 *   saveSeen: (seen: Record<string, unknown>) => Promise<void>,
 *   onReconnect?: (info: { downForMs: number }) => void,
 * }} deps
 */
export function createKolvipWsService(deps) {
  const log = deps.log;

  /** @type {WebSocket | null} */
  let socket = null;
  let connecting = false;
  let stopped = false;
  let failStreak = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let reconnectTimer = null;
  /** @type {ReturnType<typeof setInterval> | null} */
  let pingTimer = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let stableTimer = null;
  let connected = false;
  let lastRxAt = 0;
  let lastMessageAt = 0;
  let openedAt = 0;
  let downSince = 0;
  let messagesIngested = 0;
  let lastError = "";
  let hadConnectedOnce = false;

  function clearReconnect() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function clearPing() {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (stableTimer) {
      clearTimeout(stableTimer);
      stableTimer = null;
    }
  }

  function startPingLoop(ws) {
    clearPing();
    pingTimer = setInterval(() => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (lastRxAt && Date.now() - lastRxAt > KOLVIP_WS_STALE_MS) {
        log.warn("巨鲸 WS 已超过 60 秒无下行，按官网逻辑重连");
        dropAndReconnect("stale");
        return;
      }
      try {
        ws.send(kolvipWsClientPingPayload());
      } catch {
        /* close 路径会重连 */
      }
    }, KOLVIP_WS_PING_INTERVAL_MS);
    stableTimer = setTimeout(() => {
      if (connected && socket === ws) failStreak = 0;
    }, KOLVIP_WS_STABLE_MS);
  }

  function scheduleReconnect(reason = "") {
    if (stopped || reconnectTimer) return;
    if (isKolvipAuthPaused()) {
      log.warn(`巨鲸 WS 已暂停重连（登录失效）${reason ? `：${reason}` : ""}`);
      return;
    }
    failStreak += 1;
    const max = kolvipWsRetryMax();
    if (kolvipWsShouldStopRetrying(failStreak, max)) {
      const pauseMs = nextKolvipWsRetryPauseMs();
      log.warn(
        `巨鲸 WS 异常重试 ${failStreak}/${max}（${reason || "unknown"}）已达上限，停止重连，将在 ${Math.round(pauseMs / 1000)}s 后复查`
      );
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        failStreak = 0;
        log.info("巨鲸 WS 暂停结束，开始复查连接");
        void connect();
      }, pauseMs);
      return;
    }
    const delay = kolvipWsRetryDelayMs(failStreak);
    log.warn(
      `巨鲸 WS 异常重试 ${failStreak}/${max}（${reason || "unknown"}），${delay}ms 后重连`
    );
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, delay);
  }

  /**
   * 官网 reconnect()：丢掉假死连接并马上再建；补齐走 catchUp，不在这里扫 8 路列表。
   * @param {string} reason
   */
  function dropAndReconnect(reason) {
    if (stopped) return;
    const old = socket;
    socket = null;
    connected = false;
    connecting = false;
    clearPing();
    clearReconnect();
    if (!downSince) downSince = lastRxAt || Date.now();
    if (old) {
      try {
        old.removeAllListeners();
        old.close();
      } catch {
        /* ignore */
      }
    }
    // 假死重连：立即再连，不把这轮算进失败退避
    void connect();
    if (reason) log.warn(`巨鲸 WS 丢弃旧连接并重连（${reason}）`);
  }

  /**
   * @param {{ kolvipChannelId: string, message: import("./kolvip-cdp-message.js").KolvipDomMessage }[]} items
   */
  async function ingestFrames(items) {
    if (!items.length) return;
    const seen = await deps.getSeen();
    try {
      const byCh = new Map();
      for (const it of items) {
        const list = byCh.get(it.kolvipChannelId) || [];
        list.push(it.message);
        byCh.set(it.kolvipChannelId, list);
      }
      for (const [kid, messages] of byCh) {
        const mapping = getKolvipMappingByKolvipId(kid);
        await cacheKolvipMessageAuthorAvatars(messages, log);
        const result = await ingestKolvipMessageBatch({
          kolvipChannelId: kid,
          channelName: mapping?.logicName ?? kid,
          messages,
          mode: "live",
          curated: Boolean(mapping),
          seen,
          signalCards: deps.signalCards,
          store: deps.store,
          log,
          broadcast: deps.broadcast,
        });
        lastMessageAt = Date.now();
        if (result.cardsCreated > 0 || result.messagesUpserted > 0) {
          messagesIngested += 1;
          deps.broadcast?.("meta", {
            kind: "kolvip_ws_message",
            kolvipChannelId: kid,
            cardsCreated: result.cardsCreated,
            messagesUpserted: result.messagesUpserted,
          });
        }
      }
      await deps.saveSeen(seen);
    } catch (e) {
      log.warn(`巨鲸 WS ingest: ${/** @type {Error} */ (e).message}`);
    }
  }

  async function onWsMessage(text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    lastRxAt = Date.now();
    const frame = parseKolvipWsFrame(parsed);
    if (frame.kind === "heartbeat") return;
    if (frame.kind === "messages") {
      await ingestFrames(frame.messages);
      return;
    }
    if (frame.kind !== "message") return;
    await ingestFrames([{ kolvipChannelId: frame.kolvipChannelId, message: frame.message }]);
  }

  async function connect() {
    if (stopped || connecting) return;
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (isKolvipAuthPaused()) {
      const { wtoken } = await resolveKolvipApiWtoken(log).catch(() => ({ wtoken: "" }));
      maybeResumeKolvipAuth(kolvipTokenFingerprint(wtoken));
      if (isKolvipAuthPaused()) {
        lastError = "登录已失效，请更新 wtoken";
        return;
      }
    }
    connecting = true;
    clearReconnect();
    try {
      const { wtoken, source } = await resolveKolvipApiWtoken(log);
      if (!wtoken) {
        lastError = "无 wtoken";
        connecting = false;
        scheduleReconnect("未配置 wtoken");
        return;
      }
      maybeResumeKolvipAuth(kolvipTokenFingerprint(wtoken));
      if (isKolvipAuthPaused()) {
        lastError = "登录已失效，请更新 wtoken";
        connecting = false;
        return;
      }
      const { url, headers } = kolvipWsConnectOptions(wtoken);
      const ws = new WebSocket(url, { headers });
      socket = ws;
      ws.on("open", () => {
        connecting = false;
        connected = true;
        lastError = "";
        lastRxAt = Date.now();
        openedAt = Date.now();
        const downForMs = downSince ? Date.now() - downSince : 0;
        downSince = 0;
        log.info(`巨鲸 WS 已连接（token=${source}）`);
        startPingLoop(ws);
        // 短命连接不在 open 当下清零 failStreak；稳定 60 秒后再清
        if (hadConnectedOnce) {
          try {
            deps.onReconnect?.({ downForMs });
          } catch {
            /* ignore */
          }
        }
        hadConnectedOnce = true;
      });
      ws.on("message", (data) => {
        void onWsMessage(data.toString());
      });
      ws.on("close", (code) => {
        connecting = false;
        connected = false;
        clearPing();
        if (socket === ws) socket = null;
        if (!downSince) downSince = lastRxAt || Date.now();
        if (code === 4003) {
          pauseKolvipAuth("账号已被封禁", "");
          lastError = "账号已被封禁";
          log.warn("巨鲸 WS 关闭 4003：账号封禁，暂停重连");
          return;
        }
        if (code === 4001) {
          pauseKolvipAuth("登录已失效，请更新 wtoken", "");
          lastError = "登录已失效，请更新 wtoken";
          log.warn("巨鲸 WS 关闭 4001：登录失效，暂停重连");
          return;
        }
        const lived = openedAt ? Date.now() - openedAt : 0;
        if (lived >= KOLVIP_WS_STABLE_MS) failStreak = 0;
        if (!stopped) scheduleReconnect(`close ${code}`);
      });
      ws.on("error", (err) => {
        lastError = String(/** @type {Error} */ (err).message ?? err);
        log.warn(`巨鲸 WS 错误: ${lastError}`);
      });
    } catch (e) {
      connecting = false;
      socket = null;
      lastError = /** @type {Error} */ (e).message;
      scheduleReconnect(lastError);
    }
  }

  function start() {
    if (!config.kolvipWsEnabled) return;
    stopped = false;
    void connect();
  }

  function stop() {
    stopped = true;
    clearReconnect();
    clearPing();
    connected = false;
    try {
      socket?.close();
    } catch {
      /* ignore */
    }
    socket = null;
  }

  function isConnected() {
    return connected && socket?.readyState === WebSocket.OPEN;
  }

  function status() {
    return {
      enabled: config.kolvipWsEnabled,
      connected: isConnected(),
      connecting,
      lastMessageAt: lastMessageAt || null,
      lastRxAt: lastRxAt || null,
      messagesIngested,
      lastError: lastError || null,
      url: config.kolvipApiBaseUrl.replace(/\/$/, "") + "/webu/ws",
    };
  }

  return { start, stop, connect, isConnected, status };
}
