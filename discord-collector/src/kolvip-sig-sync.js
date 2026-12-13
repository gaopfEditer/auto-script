/**
 * 从巨鲸 /webu/sig/* 拉取博主胜率并写入 data/kolvip-sig/。
 */
import { buildKolvipApiClient } from "./kolvip-api-fetch.js";
import {
  kolvipApiSigBlogger,
  kolvipApiSigDetail,
  kolvipApiSigRank,
} from "./kolvip-api-client.js";
import { createLogger } from "./logger.js";
import { config } from "./config.js";
import {
  kolvipChannelSpacingMs,
  startKolvipRandomHourlyTimer,
  isKolvipHttpQuietHours,
  applyKolvipHttpQuietToDelayMs,
  msUntilKolvipHttpQuietEnd,
  kolvipHttpQuietOptsFromConfig,
} from "./kolvip-schedule.js";
import { isKolvipAuthPaused } from "./kolvip-auth-gate.js";
import {
  KOLVIP_SIG_RANGES,
  loadKolvipSigMeta,
  loadKolvipSigBloggerSyncedAtMs,
  saveKolvipSigBlogger,
  saveKolvipSigDetail,
  saveKolvipSigMeta,
  saveKolvipSigRank,
} from "./kolvip-sig-store.js";

const log = createLogger("kolvip-sig-sync");

/** 限流后一段时间内不再全量扫博主（仍允许手动 POST sync） */
let kolvipSigRateLimitUntilMs = 0;
const KOLVIP_SIG_RATE_LIMIT_COOLDOWN_MS = 20 * 60 * 1000;

/** @param {string} msg */
export function isKolvipSigRateLimitMessage(msg) {
  return /太频繁|请求频繁|rate\s*limit|too many/i.test(String(msg ?? ""));
}

/** 巨鲸返回的业务空窗（7 天无单），不是错误 */
export function isKolvipSigEmptyBloggerMessage(msg) {
  return /还没有单子|暂无单子|无单子/i.test(String(msg ?? ""));
}

/** @type {Promise<unknown> | null} */
let kolvipSigSyncInFlight = null;

function noteKolvipSigRateLimitCooldown() {
  kolvipSigRateLimitUntilMs = Date.now() + KOLVIP_SIG_RATE_LIMIT_COOLDOWN_MS;
}

/** 测试用 */
export function resetKolvipSigRateLimitCooldownForTest() {
  kolvipSigRateLimitUntilMs = 0;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * @param {unknown} rankPayload
 * @returns {string[]}
 */
function namesFromRank(rankPayload) {
  if (!rankPayload || typeof rankPayload !== "object") return [];
  const list = /** @type {{ list?: unknown[] }} */ (rankPayload).list;
  if (!Array.isArray(list)) return [];
  /** @type {string[]} */
  const names = [];
  const seen = new Set();
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const n = String(/** @type {{ name?: string }} */ (row).name ?? "").trim();
    if (!n || seen.has(n)) continue;
    seen.add(n);
    names.push(n);
  }
  return names;
}

/**
 * @param {{
 *   bloggerDelayMs?: number,
 *   detailLimit?: number,
 *   ranges?: string[],
 *   skipFreshMs?: number,
 *   ignoreRateLimitCooldown?: boolean,
 * }} [opts]
 */
export async function syncKolvipSigLocal(opts = {}) {
  if (kolvipSigSyncInFlight) {
    log.info("巨鲸胜率同步跳过：上一轮仍在进行");
    const meta = await loadKolvipSigMeta();
    return { ok: true, skipped: true, reason: "sync_in_flight", ...meta };
  }
  const run = runSyncKolvipSigLocal(opts);
  kolvipSigSyncInFlight = run;
  try {
    return await run;
  } finally {
    kolvipSigSyncInFlight = null;
  }
}

/**
 * @param {{
 *   bloggerDelayMs?: number,
 *   detailLimit?: number,
 *   ranges?: string[],
 *   skipFreshMs?: number,
 *   ignoreRateLimitCooldown?: boolean,
 * }} [opts]
 */
async function runSyncKolvipSigLocal(opts = {}) {
  const ignoreCooldown = opts.ignoreRateLimitCooldown === true;
  if (!ignoreCooldown && Date.now() < kolvipSigRateLimitUntilMs) {
    const left = Math.ceil((kolvipSigRateLimitUntilMs - Date.now()) / 1000);
    log.info(`巨鲸胜率同步跳过：限流冷却中（约 ${left}s），本地缓存仍可用`);
    const meta = await loadKolvipSigMeta();
    return { ok: true, skipped: true, reason: "rate_limit_cooldown", ...meta };
  }

  const ranges = opts.ranges?.length ? opts.ranges : [...KOLVIP_SIG_RANGES];
  const bloggerDelayMs = Math.max(0, Number(opts.bloggerDelayMs) || 0);
  const spacing = () =>
    bloggerDelayMs > 0
      ? kolvipChannelSpacingMs(Math.max(1000, bloggerDelayMs))
      : kolvipChannelSpacingMs(1000);
  const detailLimit = Math.max(0, Number(opts.detailLimit) || 0);
  const skipFreshMs = Math.max(0, Number(opts.skipFreshMs) || 0);

  const { client, tokenSource } = await buildKolvipApiClient(log);
  /** @type {Record<string, string>} */
  const rankSyncedAt = {};
  /** @type {Set<string>} */
  const allNames = new Set();

  for (const range of ranges) {
    const data = await kolvipApiSigRank(client, range);
    await saveKolvipSigRank(range, data);
    rankSyncedAt[range] = new Date().toISOString();
    for (const n of namesFromRank(data)) allNames.add(n);
    log.info(`博主胜率 rank/${range} 已缓存 ${namesFromRank(data).length} 位博主`);
  }

  let bloggersDone = 0;
  let bloggersSkippedFresh = 0;
  let bloggersSkippedEmpty = 0;
  let rateLimitAbort = false;
  let rateLimitWarned = false;
  const names = [...allNames].sort((a, b) => a.localeCompare(b, "zh"));

  /**
   * @param {string} name
   * @param {string} range
   */
  async function fetchAndSaveBlogger(name, range) {
    const data = await kolvipApiSigBlogger(client, name, range);
    await saveKolvipSigBlogger(name, range, data);
    try {
      const { persistBloggerDisplayCache } = await import("./kolvip-sig-blogger-display-persist.js");
      await persistBloggerDisplayCache(name, range, "kolvip", data);
    } catch {
      /* optional */
    }
    bloggersDone += 1;
  }

  for (const name of names) {
    if (rateLimitAbort) break;
    for (const range of ranges) {
      if (rateLimitAbort) break;
      if (skipFreshMs > 0) {
        const syncedAt = await loadKolvipSigBloggerSyncedAtMs(name, range);
        if (syncedAt > 0 && Date.now() - syncedAt < skipFreshMs) {
          bloggersSkippedFresh += 1;
          continue;
        }
      }
      await sleep(spacing());
      if (isKolvipAuthPaused()) {
        log.warn("登录已失效，中止博主胜率同步");
        return { ok: false, error: "登录已失效，请更新 wtoken" };
      }
      try {
        await fetchAndSaveBlogger(name, range);
      } catch (e) {
        const err = /** @type {Error & { kind?: string }} */ (e);
        const msg = err.message || String(e);
        if (err.kind === "auth") {
          return { ok: false, error: msg };
        }
        if (isKolvipSigRateLimitMessage(msg)) {
          noteKolvipSigRateLimitCooldown();
          rateLimitAbort = true;
          if (!rateLimitWarned) {
            rateLimitWarned = true;
            log.warn(
              `巨鲸 API 限流，本轮博主明细同步已中止（榜单 rank 已写入本地；约 ${KOLVIP_SIG_RATE_LIMIT_COOLDOWN_MS / 60_000} 分钟内自动同步会跳过明细拉取）`,
            );
          }
          break;
        }
        if (isKolvipSigEmptyBloggerMessage(msg)) {
          bloggersSkippedEmpty += 1;
          continue;
        }
        log.warn(`博主 ${name} range=${range} 同步失败: ${msg}`);
      }
    }
  }
  if (bloggersSkippedFresh > 0) {
    log.info(`博主快照跳过未过期缓存 ${bloggersSkippedFresh} 次（skipFreshMs=${skipFreshMs}）`);
  }
  if (bloggersSkippedEmpty > 0) {
    log.debug(`博主窗口无单子跳过 ${bloggersSkippedEmpty} 次`);
  }

  let detailsDone = 0;
  if (detailLimit > 0) {
    const ref = await kolvipApiSigRank(client, "30");
    const ranked = namesFromRank(ref).slice(0, 3);
    for (const name of ranked) {
      await sleep(spacing());
      let blogger;
      try {
        blogger = await kolvipApiSigBlogger(client, name, "30");
      } catch {
        continue;
      }
      const hist = Array.isArray(blogger?.history) ? blogger.history : [];
      for (const s of hist.slice(0, detailLimit)) {
        const id = s?.id;
        if (id == null) continue;
        await sleep(spacing());
        try {
          const d = await kolvipApiSigDetail(client, id);
          await saveKolvipSigDetail(id, d);
          detailsDone += 1;
        } catch (e) {
          log.warn(`单子 detail ${id} 失败: ${/** @type {Error} */ (e).message}`);
        }
      }
    }
  }

  const meta = await saveKolvipSigMeta({
    source: "kolvip.vip /webu/sig/*",
    tokenSource,
    lastSyncAt: new Date().toISOString(),
    ranges: rankSyncedAt,
    bloggerSnapshots: bloggersDone,
    detailSnapshots: detailsDone,
    bloggerCount: names.length,
    note: "读取走本地 data/kolvip-sig；与线上面板同 API 口径（AI 喊单 + K 线结算）",
  });

  try {
    const { ensureKolvipEvalRankFromSig } = await import("./kolvip-eval-rank.js");
    await ensureKolvipEvalRankFromSig();
  } catch {
    /* /eval 榜仍可用 fallback */
  }

  return {
    ok: true,
    ...meta,
    bloggerCount: names.length,
    bloggersDone,
    detailsDone,
  };
}

/**
 * @param {number} intervalMs
 */
/**
 * 定时把 Operate 币安带单 → data/binance-copy-sig（/show/rank 实时带单）。
 * 与巨鲸 HTTP 同步独立，不依赖 wtoken。
 * @param {number} intervalMs 0=关闭
 */
export function startBinanceCopySigPeriodicSync(intervalMs) {
  if (intervalMs === 0) return () => {};
  let busy = false;
  const base = Math.max(60_000, Number(intervalMs) || 900_000);
  let timer = null;
  let stopped = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const { syncBinanceCopySigLocal } = await import("./binance-copy-sig-sync.js");
      await syncBinanceCopySigLocal();
      log.info("定时：币安带单 → binance-copy-sig 已刷新（show/rank 实时带单）");
    } catch (e) {
      log.warn(`定时币安带单同步失败: ${/** @type {Error} */ (e).message}`);
    } finally {
      busy = false;
    }
  };
  const loop = () => {
    if (stopped) return;
    const jitter = Math.round(base * 0.1 * Math.random());
    timer = setTimeout(() => {
      void tick().finally(loop);
    }, base - jitter);
  };
  void tick().finally(loop);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

export function startKolvipSigPeriodicSync(intervalMs) {
  if (intervalMs === 0) return () => {};
  let busy = false;
  const quietOpts = () => kolvipHttpQuietOptsFromConfig(config);
  const tick = async () => {
    if (busy) return;
    if (isKolvipHttpQuietHours(new Date(), quietOpts())) {
      const ms = msUntilKolvipHttpQuietEnd(new Date(), quietOpts());
      log.info(
        `夜间静默窗口停止胜率同步（${config.kolvipHttpQuietStartHour}:00–${config.kolvipHttpQuietEndHour}:00 ${config.kolvipHttpQuietTimezone}），仅保留 WS，约 ${Math.round(ms / 1000)}s 后恢复`
      );
      return;
    }
    if (isKolvipAuthPaused()) {
      log.warn("登录已失效，跳过博主胜率定时同步");
      return;
    }
    busy = true;
    try {
      const sync = await syncKolvipSigLocal({
        bloggerDelayMs: 2800,
        detailLimit: 0,
        skipFreshMs: 50 * 60 * 1000,
      });
      if (sync?.ok !== false) {
        const { ensureKolvipEvalRankFromSig } = await import("./kolvip-eval-rank.js");
        await ensureKolvipEvalRankFromSig();
      }
    } catch (e) {
      log.warn(`定时同步失败: ${/** @type {Error} */ (e).message}`);
    } finally {
      busy = false;
    }
  };
  const minH = config.kolvipListFetchPerHourMin;
  const maxH = Math.max(minH, config.kolvipListFetchPerHourMax);
  if (Number(intervalMs) > 0) {
    const base = Math.max(60_000, Number(intervalMs));
    let timer = null;
    let stopped = false;
    const loop = () => {
      if (stopped) return;
      const jitter = Math.round(base * 0.15 * Math.random());
      const raw = Math.max(60_000, base - jitter + Math.round(base * 0.15 * Math.random()));
      const ms = applyKolvipHttpQuietToDelayMs(raw, new Date(), quietOpts());
      timer = setTimeout(() => {
        void tick().finally(loop);
      }, ms);
    };
    loop();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }
  return startKolvipRandomHourlyTimer(tick, { minPerHour: minH, maxPerHour: maxH, quiet: quietOpts() });
}

export async function kolvipSigLocalStatus() {
  const meta = await loadKolvipSigMeta();
  const { loadBinanceCopySigMeta } = await import("./binance-copy-sig-store.js");
  const { loadTelegramSigMeta } = await import("./telegram-sig-store.js");
  const binanceCopy = await loadBinanceCopySigMeta();
  const telegram = await loadTelegramSigMeta();
  const stamps = [meta?.lastSyncAt, binanceCopy?.lastSyncAt, telegram?.lastSyncAt].filter(Boolean);
  return {
    ok: true,
    local: true,
    dataDir: "data/kolvip-sig",
    ...meta,
    kolvip: meta,
    binanceCopy,
    telegram,
    operateBase: binanceCopy?.operateBase ?? null,
    lastSyncAt: stamps.sort().pop() ?? meta?.lastSyncAt,
  };
}