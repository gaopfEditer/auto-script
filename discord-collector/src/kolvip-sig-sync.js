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
  saveKolvipSigBlogger,
  saveKolvipSigDetail,
  saveKolvipSigMeta,
  saveKolvipSigRank,
} from "./kolvip-sig-store.js";

const log = createLogger("kolvip-sig-sync");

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
 * @param {{ bloggerDelayMs?: number, detailLimit?: number, ranges?: string[] }} [opts]
 */
export async function syncKolvipSigLocal(opts = {}) {
  const ranges = opts.ranges?.length ? opts.ranges : [...KOLVIP_SIG_RANGES];
  const bloggerDelayMs = Math.max(0, Number(opts.bloggerDelayMs) || 0);
  const spacing = () =>
    bloggerDelayMs > 0
      ? kolvipChannelSpacingMs(Math.max(1000, bloggerDelayMs))
      : kolvipChannelSpacingMs(1000);
  const detailLimit = Math.max(0, Number(opts.detailLimit) || 0);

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
  const names = [...allNames].sort((a, b) => a.localeCompare(b, "zh"));
  for (const name of names) {
    for (const range of ranges) {
      await sleep(spacing());
      if (isKolvipAuthPaused()) {
        log.warn("登录已失效，中止博主胜率同步");
        return { ok: false, error: "登录已失效，请更新 wtoken" };
      }
      try {
        const data = await kolvipApiSigBlogger(client, name, range);
        await saveKolvipSigBlogger(name, range, data);
        bloggersDone += 1;
      } catch (e) {
        log.warn(`博主 ${name} range=${range} 同步失败: ${/** @type {Error} */ (e).message}`);
        if (/** @type {{ kind?: string }} */ (e).kind === "auth") {
          return { ok: false, error: /** @type {Error} */ (e).message };
        }
      }
    }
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
      const sync = await syncKolvipSigLocal({ bloggerDelayMs: 1000, detailLimit: 0 });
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