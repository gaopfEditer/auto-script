/**
 * 博主明细展示层固化缓存：已结算合并结果落盘，未平仓按 TTL 失效。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DISPLAY_CACHE_DIR = path.join(__dirname, "..", "data", "kolvip-sig-display-cache");

/** 有未平仓时，超过该时长视为需重算（默认 4h） */
export const OPEN_POSITION_RECOMPUTE_MS = 4 * 60 * 60 * 1000;

/** 展示层语义版本；带单 ROE/平仓占位等变更后递增，旧缓存视为失效 */
export const DISPLAY_PAYLOAD_SCHEMA = 10;

/**
 * @param {string} name
 * @param {string} range
 * @param {string} sigSource
 * @param {{ light?: boolean, timePrices?: boolean }} variant
 */
function cacheFilePath(name, range, sigSource, variant) {
  const key = encodeURIComponent(String(name || "").trim() || "_");
  const light = variant.light !== false ? "light" : "full";
  const tp = variant.timePrices ? "tp" : "notp";
  return path.join(DISPLAY_CACHE_DIR, "blogger", key, `${range}_${sigSource}_${light}_${tp}.json`);
}

/**
 * @param {unknown} data
 */
export function countOpenPositionsFromBloggerData(data) {
  if (!data || typeof data !== "object") return 0;
  const open = Array.isArray(data.open) ? data.open : [];
  if (!open.length) return 0;
  let n = 0;
  for (const row of open) {
    if (!row || typeof row !== "object") continue;
    const st = String(row.status ?? "").toLowerCase();
    if (!st || st === "open") n += 1;
  }
  return n || open.length;
}

/**
 * @param {Record<string, unknown>} entry
 * @param {{ sourceSyncedAt?: string|null, openCount?: number, nowMs?: number }} ctx
 */
export function isBloggerDisplayCacheFresh(entry, ctx = {}) {
  if (!entry || typeof entry !== "object") return false;
  const nowMs = ctx.nowMs ?? Date.now();
  const computedAt = Date.parse(String(entry.computedAt ?? ""));
  if (!Number.isFinite(computedAt)) return false;
  const src = String(ctx.sourceSyncedAt ?? "").trim();
  const cachedSrc = String(entry.sourceSyncedAt ?? "").trim();
  if (src && cachedSrc && src !== cachedSrc) return false;
  const openCount = Number(ctx.openCount ?? entry.openCount ?? 0);
  if (openCount > 0 && nowMs - computedAt > OPEN_POSITION_RECOMPUTE_MS) return false;
  const schema = Number(entry.schemaVersion ?? 0);
  if (schema < DISPLAY_PAYLOAD_SCHEMA) return false;
  return true;
}

/**
 * @param {string} sigSource
 * @param {string} name
 * @param {string} range
 */
async function readSyncedAtFromFile(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const j = JSON.parse(raw);
    return String(j.syncedAt ?? "") || null;
  } catch {
    return null;
  }
}

/**
 * @param {string} sigSource
 * @param {string} name
 * @param {string} range
 */
export async function loadBloggerSourceSyncedAt(sigSource, name, range) {
  const key = encodeURIComponent(String(name || "").trim() || "_");
  if (sigSource === "telegram") {
    const { TELEGRAM_SIG_DATA_DIR } = await import("./telegram-sig-store.js");
    return readSyncedAtFromFile(
      path.join(TELEGRAM_SIG_DATA_DIR, "blogger", key, `${range}.json`),
    );
  }
  if (sigSource === "binance_copy") {
    const { BINANCE_COPY_SIG_DATA_DIR } = await import("./binance-copy-sig-store.js");
    return readSyncedAtFromFile(
      path.join(BINANCE_COPY_SIG_DATA_DIR, "blogger", key, `${range}.json`),
    );
  }
  if (sigSource === "kolvip") {
    const { KOLVIP_SIG_DATA_DIR, kolvipSigBloggerKey } = await import("./kolvip-sig-store.js");
    return readSyncedAtFromFile(
      path.join(KOLVIP_SIG_DATA_DIR, "blogger", kolvipSigBloggerKey(name), `${range}.json`),
    );
  }
  return null;
}

/**
 * @param {{
 *   name: string,
 *   range: string,
 *   sigSource: string,
 *   light?: boolean,
 *   timePrices?: boolean,
 * }} key
 */
export async function loadBloggerDisplayCache(key) {
  const variant = { light: key.light !== false, timePrices: Boolean(key.timePrices) };
  const p = cacheFilePath(key.name, key.range, key.sigSource, variant);
  try {
    const raw = await fs.readFile(p, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   name: string,
 *   range: string,
 *   sigSource: string,
 *   light?: boolean,
 *   timePrices?: boolean,
 *   sourceSyncedAt?: string|null,
 *   openCount?: number,
 *   payload: Record<string, unknown>,
 * }} input
 */
export async function saveBloggerDisplayCache(input) {
  const variant = { light: input.light !== false, timePrices: Boolean(input.timePrices) };
  const p = cacheFilePath(input.name, input.range, input.sigSource, variant);
  await fs.mkdir(path.dirname(p), { recursive: true });
  const entry = {
    schemaVersion: DISPLAY_PAYLOAD_SCHEMA,
    name: input.name,
    range: input.range,
    sigSource: input.sigSource,
    light: variant.light,
    timePrices: variant.timePrices,
    computedAt: new Date().toISOString(),
    sourceSyncedAt: input.sourceSyncedAt ?? null,
    openCount: Number(input.openCount) || 0,
    payload: input.payload,
  };
  await fs.writeFile(p, `${JSON.stringify(entry, null, 2)}\n`, "utf8");
  return entry;
}

const TIME_PRICE_FIELDS = [
  "mfe_pct",
  "mae_pct",
  "capture_ratio",
  "path_accurate",
  "mfe_before_mae",
  "path_mfe_mae_basis",
  "entry_px",
  "entry_price",
  "exit_px",
  "exit_price",
  "open_px",
  "close_px",
  "settlement_px",
  "time_price_open",
  "time_price_close",
];

/**
 * @param {Record<string, unknown>} base
 * @param {Record<string, unknown>} tpRow
 */
function mergeTimePriceFieldsOntoRow(base, tpRow) {
  if (!base || !tpRow || typeof base !== "object" || typeof tpRow !== "object") return base;
  if (tpRow.mfe_pct == null && tpRow.mae_pct == null && tpRow.exit_px == null) return base;
  const next = { ...base };
  for (const k of TIME_PRICE_FIELDS) {
    if (tpRow[k] != null && tpRow[k] !== "") next[k] = tpRow[k];
  }
  if (tpRow.pnl_pct != null && base.yield_anomaly !== true) {
    next.pnl_pct = tpRow.pnl_pct;
  }
  return next;
}

/**
 * @param {Record<string, unknown>|null|undefined} row
 */
function historyRowMergeKey(row) {
  if (!row || typeof row !== "object") return "";
  const id = String(row.id ?? "").trim();
  if (id) return `id:${id}`;
  const coin = String(row.coin ?? "").trim();
  const t = row.open_at ?? row.open_time ?? row.time ?? row.signal_at ?? "";
  return `k:${coin}|${String(t)}`;
}

/**
 * @param {Record<string, unknown>} target 当前展示层
 * @param {Record<string, unknown>} tpPayload 已重算落盘的 timePrices 缓存
 */
export function mergeTimePricesFromCachedPayload(target, tpPayload) {
  if (!target || !tpPayload || typeof target !== "object") return target;
  const tpHist = Array.isArray(tpPayload.history) ? tpPayload.history : [];
  const tpOpen = Array.isArray(tpPayload.open) ? tpPayload.open : [];
  if (!tpHist.length && !tpOpen.length) return target;

  const baseHist = Array.isArray(target.history) ? target.history : [];
  if (
    tpPayload.time_prices_enriched &&
    tpHist.length > baseHist.length &&
    tpHist.length >= (Number(target.stat?.count) || 0)
  ) {
    return {
      ...target,
      ...tpPayload,
      stat: target.stat?.count != null &&
        Number(target.stat.count) >= Number(tpPayload.stat?.count ?? 0)
        ? target.stat
        : (tpPayload.stat ?? target.stat),
      history: tpHist,
      open: tpOpen.length ? tpOpen : target.open,
      time_prices_enriched: true,
    };
  }

  /** @type {Map<string, Record<string, unknown>>} */
  const tpByKey = new Map();
  for (const row of [...tpHist, ...tpOpen]) {
    if (!row || typeof row !== "object") continue;
    const k = historyRowMergeKey(row);
    if (k) tpByKey.set(k, row);
    const id = String(row.id ?? "").trim();
    if (id) tpByKey.set(`id:${id}`, row);
  }

  const mergeList = (list) => {
    if (!Array.isArray(list)) return list;
    let touched = false;
    const out = list.map((r) => {
      const k = historyRowMergeKey(r);
      const tp = (k && tpByKey.get(k)) || (r?.id && tpByKey.get(`id:${String(r.id)}`));
      if (!tp) return r;
      const next = mergeTimePriceFieldsOntoRow(
        /** @type {Record<string, unknown>} */ (r),
        tp,
      );
      if (next !== r) touched = true;
      return next;
    });
    return touched ? out : list;
  };

  const history = mergeList(target.history);
  const open = mergeList(target.open);
  const anyMfe = [...(history ?? []), ...(open ?? [])].some(
    (r) => r && typeof r === "object" && r.mfe_pct != null,
  );
  return {
    ...target,
    history,
    open,
    time_prices_enriched: Boolean(target.time_prices_enriched || tpPayload.time_prices_enriched || anyMfe),
  };
}

/**
 * @param {{
 *   name: string,
 *   range: string,
 *   sigSource: string,
 *   sourceSyncedAt?: string|null,
 *   openCount?: number,
 * }} key
 * @param {Record<string, unknown>} display
 */
export async function mergeFreshTimePricesCacheIntoDisplay(key, display) {
  const { enrichBloggerPayloadForClient } = await import("./kolvip-sig-blogger-display.js");
  const cachedTp = await loadBloggerDisplayCache({
    name: key.name,
    range: key.range,
    sigSource: key.sigSource,
    light: true,
    timePrices: true,
  });
  if (!cachedTp?.payload || typeof cachedTp.payload !== "object") {
    return enrichBloggerPayloadForClient(
      /** @type {Record<string, unknown>} */ (display),
    );
  }
  const fresh = isBloggerDisplayCacheFresh(cachedTp, {
    sourceSyncedAt: key.sourceSyncedAt,
    openCount: key.openCount,
  });
  if (!fresh) {
    return enrichBloggerPayloadForClient(
      /** @type {Record<string, unknown>} */ (display),
    );
  }
  const merged = mergeTimePricesFromCachedPayload(
    /** @type {Record<string, unknown>} */ (display),
    /** @type {Record<string, unknown>} */ (cachedTp.payload),
  );
  return enrichBloggerPayloadForClient(merged);
}