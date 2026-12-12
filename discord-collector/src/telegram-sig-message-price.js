import { fetchFuturesKlines } from "./card-price-fetch.js";
import { parseKolvipSigTimeMs } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";
import { toUsdtSymbol } from "./symbol-aliases.js";
import { parseSymbolFromTelegramMessage } from "./telegram-sig-message-classify.js";

const MS_MIN = 60_000;

/**
 * @param {string} symbol
 * @param {number} ms
 */
export function messagePriceCacheKey(symbol, ms) {
  const sym = String(symbol ?? "")
    .replace(/USDT.*$/i, "")
    .trim()
    .toUpperCase();
  if (!sym || !Number.isFinite(ms)) return "";
  return `${sym}|${Math.floor(ms / MS_MIN)}`;
}

/**
 * @param {Map<string, number>} cache
 * @param {string} symbol
 * @param {unknown} signalAt
 */
export function readCachedMessagePrice(cache, symbol, signalAt) {
  if (!cache || typeof cache.get !== "function") return null;
  const ms = parseKolvipSigTimeMs(signalAt);
  const key = messagePriceCacheKey(symbol, ms);
  if (!key) return null;
  const v = cache.get(key);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * 取 Telegram 消息时刻附近 1m K 线 open（Binance/兜底）。
 * @param {string} symbol
 * @param {unknown} signalAt
 * @param {Map<string, number>} [cache]
 */
export async function fetchMessageTimeMarketPx(symbol, signalAt, cache = new Map()) {
  const ms = parseKolvipSigTimeMs(signalAt);
  const key = messagePriceCacheKey(symbol, ms);
  if (!key) return null;
  const hit = cache.get(key);
  if (Number.isFinite(hit) && hit > 0) return hit;

  const sym = toUsdtSymbol(String(symbol ?? "").replace(/USDT.*$/i, "").trim());
  if (!sym) return null;
  try {
    const rows = await fetchFuturesKlines(sym, ms - MS_MIN * 2, ms + MS_MIN * 3, "1m");
    if (!rows.length) return null;
    let pick = rows[0];
    for (const c of rows) {
      if (c.ts <= ms && c.ts + MS_MIN > ms) {
        pick = c;
        break;
      }
      if (c.ts <= ms) pick = c;
    }
    const px = Number(pick?.open ?? pick?.close);
    if (Number.isFinite(px) && px > 0) {
      cache.set(key, px);
      return px;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * @param {Array<Record<string, unknown>>} items
 * @param {Map<string, number>} [cache]
 */
export async function prefetchMessagePricesForBacktestItems(items, cache = new Map()) {
  const list = Array.isArray(items) ? items : [];
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {Array<{ sym: string, ms: number, at: string }>} */
  const jobs = [];
  for (const item of list) {
    const text = String(item.messageText ?? item.preview ?? item.body ?? "");
    const sym =
      parseSymbolFromTelegramMessage(text) ||
      String(item.symbol ?? "")
        .replace(/USDT.*$/i, "")
        .trim();
    const at = String(item.signalAt ?? item.at ?? "").trim();
    const ms = parseKolvipSigTimeMs(at);
    const key = messagePriceCacheKey(sym, ms);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    jobs.push({ sym, ms, at });
  }
  for (const j of jobs) {
    await fetchMessageTimeMarketPx(j.sym, j.at, cache);
  }
  return cache;
}