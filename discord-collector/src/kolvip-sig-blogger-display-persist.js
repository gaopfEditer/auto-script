/**
 * 同步/现算后固化展示层（避免每次 GET 重复 merge）。
 */
import { enrichBloggerDetailForDisplay } from "./kolvip-sig-blogger-display.js";
import {
  countOpenPositionsFromBloggerData,
  loadBloggerSourceSyncedAt,
  saveBloggerDisplayCache,
} from "./kolvip-sig-display-cache.js";

/**
 * @param {string} name
 * @param {string} range
 * @param {string} sigSource kolvip | binance_copy | telegram
 * @param {Record<string, unknown>} rawBlogger
 * @param {string} [sourceSyncedAt]
 */
export async function persistBloggerDisplayCache(name, range, sigSource, rawBlogger, sourceSyncedAt) {
  const display = enrichBloggerDetailForDisplay(rawBlogger);
  const syncedAt =
    sourceSyncedAt ?? (await loadBloggerSourceSyncedAt(sigSource, name, range)) ?? null;
  await saveBloggerDisplayCache({
    name,
    range,
    sigSource,
    light: true,
    timePrices: false,
    sourceSyncedAt: syncedAt,
    openCount: countOpenPositionsFromBloggerData(display),
    payload: { ...display, displayReady: true },
  });
}