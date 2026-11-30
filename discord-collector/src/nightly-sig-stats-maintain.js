/**
 * 夜间维护（与 card-eval:settle-scheduled 同跑）：频道卡评估结算后刷新 sig 统计，含跟单信号快照盈亏。
 * 时区与 today-autotrade-pnl / 卡片库一致：Asia/Shanghai（UTC+8，等同 Asia/Hong_Kong 日界）。
 */
import { syncBinanceCopySigLocal } from "./binance-copy-sig-sync.js";
import { syncTelegramSigLocal } from "./telegram-sig-sync.js";
import { COPY_SNAPSHOT_TZ } from "./binance-copy-open-snapshot.js";
import { createLogger } from "./logger.js";

const log = createLogger("nightly-sig-stats");

/**
 * @param {ReturnType<typeof import("./store.js").openStore> extends Promise<infer S> ? S : never} store
 * @param {import("./logger.js").Logger} [parentLog]
 * @param {{ snapshotAtMs?: number, ranges?: string[] }} [opts]
 */
export async function runNightlySigStatsMaintain(store, parentLog = log, opts = {}) {
  const snapshotAtMs = Number(opts.snapshotAtMs) > 0 ? Number(opts.snapshotAtMs) : Date.now();
  /** @type {Record<string, unknown>} */
  const parts = { timezone: COPY_SNAPSHOT_TZ, snapshotAtMs, snapshotAt: new Date(snapshotAtMs).toISOString() };

  if (store?.listCardsForEval) {
    try {
      parts.telegram = await syncTelegramSigLocal(store, { ranges: opts.ranges });
      parentLog.info("夜间统计：Telegram 频道胜率已刷新");
    } catch (e) {
      const msg = String(/** @type {Error} */ (e).message ?? e);
      parentLog.warn(`夜间统计：Telegram 同步失败: ${msg}`);
      parts.telegramError = msg;
    }
  } else {
    parts.telegramSkipped = "MySQL 离线";
    parentLog.warn("夜间统计：跳过 Telegram（无卡片库）");
  }

  try {
    parts.binanceCopy = await syncBinanceCopySigLocal({
      ranges: opts.ranges,
      nightlySnapshot: true,
      snapshotAtMs,
    });
    parentLog.info(
      `夜间统计：跟单信号已同步（未平快照 ${parts.binanceCopy?.nightlyOpenSnapshots ?? 0} 笔）`,
    );
  } catch (e) {
    const msg = String(/** @type {Error} */ (e).message ?? e);
    parentLog.warn(`夜间统计：币安带单同步失败: ${msg}`);
    parts.binanceCopyError = msg;
  }

  return { ok: true, maintain: "nightly-sig-stats", ...parts };
}