/**
 * 巨鲸 kolvip.vip 官方 HTTP API（/api-v1，x-wtoken）。
 * 端点来自 SPA 内嵌脚本（webu/*）。
 */

import {
  kolvipTokenFingerprint,
  noteKolvipAuthSuccess,
  pauseKolvipAuth,
} from "./kolvip-auth-gate.js";
import { kolvipBrowserHttpHeaders } from "./kolvip-browser-client.js";

export const KOLVIP_API_SUCCESS = 20000;
export const KOLVIP_API_AUTH_CODE = 50008;

export class KolvipApiError extends Error {
  /** @param {string} message @param {'auth'|'net'|'biz'} kind */
  constructor(message, kind = "biz") {
    super(message);
    this.name = "KolvipApiError";
    this.kind = kind;
  }
}

/**
 * @typedef {{
 *   baseUrl: string,
 *   wtoken: string,
 *   timeoutMs?: number,
 * }} KolvipApiClientOpts
 */

/**
 * @param {KolvipApiClientOpts} client
 * @param {string} path
 * @param {{ method?: string, body?: unknown, auth?: boolean, timeoutMs?: number }} [req]
 */
export async function kolvipApiRequest(client, path, req = {}) {
  const method = req.method || "GET";
  const auth = req.auth !== false;
  const timeoutMs = req.timeoutMs ?? client.timeoutMs ?? 15_000;
  /** @type {Record<string, string>} */
  const headers = kolvipBrowserHttpHeaders();
  if (req.body !== undefined && method !== "GET") {
    headers["Content-Type"] = "application/json";
  }
  if (auth && client.wtoken) {
    headers["x-wtoken"] = client.wtoken;
  }
  const base = String(client.baseUrl ?? "").replace(/\/$/, "");
  const url = `${base}${path.startsWith("/") ? path : `/${path}`}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: req.body !== undefined ? JSON.stringify(req.body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new KolvipApiError(
      `kolvip API 网络失败: ${/** @type {Error} */ (e).message}`,
      "net"
    );
  }
  const ct = res.headers.get("content-type") || "";
  if (!ct.includes("json")) {
    throw new KolvipApiError(`kolvip API 非 JSON 响应 (${res.status})`, "net");
  }
  const j = await res.json();
  if (j?.code === KOLVIP_API_SUCCESS) {
    if (auth && client.wtoken) {
      noteKolvipAuthSuccess(kolvipTokenFingerprint(client.wtoken));
    }
    return j.data;
  }
  const msg = String(j?.message ?? "请求失败");
  if (j?.code === KOLVIP_API_AUTH_CODE) {
    const reason = msg.includes("封禁") ? msg : "登录已失效，请更新 wtoken";
    if (auth && client.wtoken) {
      pauseKolvipAuth(reason, kolvipTokenFingerprint(client.wtoken));
    } else {
      pauseKolvipAuth(reason);
    }
    throw new KolvipApiError(reason, "auth");
  }
  throw new KolvipApiError(msg, "biz");
}

/** @param {KolvipApiClientOpts} client */
export async function kolvipApiPing(client) {
  return kolvipApiRequest(client, "/webu/ping", { auth: false, timeoutMs: 5000 });
}

/**
 * @param {KolvipApiClientOpts} client
 * @param {{ markRead?: boolean }} [opts]
 */
export async function kolvipApiListChannels(client, opts = {}) {
  return kolvipApiRequest(client, "/webu/channels", {
    method: "POST",
    body: { read: !!opts.markRead },
  });
}

/**
 * @param {KolvipApiClientOpts} client
 * @param {string|number} channelId
 * @param {{ beforeId?: number, limit?: number }} [opts]
 */
export async function kolvipApiFetchChannelMessages(client, channelId, opts = {}) {
  const ch = encodeURIComponent(String(channelId).trim());
  const before = Math.max(0, Number(opts.beforeId) || 0);
  const limit = Math.min(150, Math.max(1, Number(opts.limit) || 40));
  const data = await kolvipApiRequest(
    client,
    `/webu/messages?channel_id=${ch}&before_id=${before}&limit=${limit}`,
    { method: "GET" }
  );
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.messages)) return data.messages;
  return [];
}

/**
 * 官网 Live.catchUp：GET /webu/messages_after?after_id=&limit=（按全局最大消息 id 增量补拉，不是 8 路整表）。
 * @param {KolvipApiClientOpts} client
 * @param {string|number} afterId
 * @param {{ limit?: number }} [opts]
 */
export async function kolvipApiFetchMessagesAfter(client, afterId, opts = {}) {
  const after = Math.max(0, Number(afterId) || 0);
  const limit = Math.min(500, Math.max(1, Number(opts.limit) || 500));
  const data = await kolvipApiRequest(
    client,
    `/webu/messages_after?after_id=${after}&limit=${limit}`,
    { method: "GET" }
  );
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.messages)) return data.messages;
  return [];
}

/** @typedef {'7' | '30' | 'all'} KolvipSigRange */

/**
 * @param {KolvipApiClientOpts} client
 * @param {KolvipSigRange | string} [range]
 */
export async function kolvipApiSigRank(client, range = "30") {
  const r = String(range || "30").trim();
  return kolvipApiRequest(client, `/webu/sig/rank?range=${encodeURIComponent(r)}`);
}

/**
 * @param {KolvipApiClientOpts} client
 * @param {string} name
 * @param {KolvipSigRange | string} [range]
 */
export async function kolvipApiSigBlogger(client, name, range = "30") {
  const q = new URLSearchParams({ name: String(name || "").trim(), range: String(range || "30") });
  return kolvipApiRequest(client, `/webu/sig/blogger?${q}`);
}

/**
 * @param {KolvipApiClientOpts} client
 * @param {string|number} id
 */
export async function kolvipApiSigDetail(client, id) {
  return kolvipApiRequest(client, `/webu/sig/detail?id=${encodeURIComponent(String(id))}`);
}
