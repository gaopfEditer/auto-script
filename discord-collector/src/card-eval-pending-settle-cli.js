/**
 * 立即跑一轮评估待结算：node src/card-eval-pending-settle-cli.js [--scheduled] [--maintain-stats]
 * 默认 force=全量未决；--scheduled 仅 16h+ 常规口径。
 * --maintain-stats：结算扫后刷新 Telegram 频道胜率 + 跟单信号（未平写入「当时结算盈亏」快照，Asia/Shanghai）。
 * 外部约 23:00 cron 推荐：pnpm run card-eval:nightly-maintain
 */
import "./load-env.js";
import { config } from "./config.js";
import { createLogger } from "./logger.js";
import { tryOpenStore } from "./store.js";
import { runEvalPendingSettleSweep } from "./card-eval-pending-settle.js";
import { runNightlySigStatsMaintain } from "./nightly-sig-stats-maintain.js";

const log = createLogger("card-eval-settle");
const scheduled = process.argv.includes("--scheduled");
const maintainStats = process.argv.includes("--maintain-stats");
const limitArg = process.argv.find((a) => a.startsWith("--limit="));
const limit = limitArg ? Number(limitArg.split("=")[1]) : 2000;

async function main() {
  const { store, offline } = await tryOpenStore(config.mysql, log);
  if (offline) {
    console.error("MySQL 不可用，无法结算");
    process.exit(1);
  }
  /** @type {import("./card-eval-pending-settle.js").runEvalPendingSettleSweep extends (a: unknown, b: unknown, c?: infer O) => Promise<infer R> ? R : never} */
  let summary = { ok: false, settled: 0, closed: 0, failed: 0, skipped: 0, items: [] };
  const maxRounds = scheduled ? 1 : 4;
  for (let round = 1; round <= maxRounds; round += 1) {
    summary = await runEvalPendingSettleSweep(store, log, {
      force: !scheduled,
      nearMarketEntryPct: config.cardEvalNearMarketEntryPct,
      limit,
    });
    const touched = (summary.settled || 0) + (summary.closed || 0);
    log.info(
      `评估结算第 ${round} 轮: settled=${summary.settled} closed=${summary.closed} failed=${summary.failed} skipped=${summary.skipped}`
    );
    if (!summary.ok || touched === 0 || (summary.failed || 0) > 0) break;
  }
  /** @type {Record<string, unknown>} */
  const out = { settle: summary };
  if (maintainStats) {
    out.stats = await runNightlySigStatsMaintain(store, log);
  }
  console.log(JSON.stringify(maintainStats ? out : summary, null, 2));
  await store.close?.();
  const statsOk = !maintainStats || out.stats?.ok !== false;
  process.exit(summary.ok && statsOk ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
