/**
 * 巨鲸 kolvip 官网 API/WS 会拒绝无 Origin 的 Node 默认 fetch（code 50000「请使用网页或 App 访问」）
 * 与 WS 403。此处对齐浏览器 /web 页的请求头。
 */
import { kolvipWebUrl } from "./kolvip-cdp-config.js";

/** @type {string} */
export const KOLVIP_BROWSER_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** @returns {string} */
export function kolvipBrowserOrigin() {
  try {
    return new URL(kolvipWebUrl()).origin;
  } catch {
    return "https://kolvip.vip";
  }
}

/**
 * HTTP API 用头（可与 Accept / Content-Type / x-wtoken 合并）。
 * @param {Record<string, string>} [extra]
 */
export function kolvipBrowserHttpHeaders(extra = {}) {
  return {
    Accept: "application/json",
    Origin: kolvipBrowserOrigin(),
    Referer: kolvipWebUrl(),
    "User-Agent": KOLVIP_BROWSER_USER_AGENT,
    ...extra,
  };
}

/** WebSocket 握手用头（ws 库第二参数 options.headers）。 */
export function kolvipBrowserWsHeaders() {
  return {
    Origin: kolvipBrowserOrigin(),
    "User-Agent": KOLVIP_BROWSER_USER_AGENT,
  };
}