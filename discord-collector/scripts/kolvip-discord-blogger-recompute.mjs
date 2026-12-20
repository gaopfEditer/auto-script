#!/usr/bin/env node
/**
 * 巨鲸映射 Discord 频道：清 progress → 批量路径清算 → 博主明细（含 5m MFE/MAE）→ 写 display 缓存摘要。
 *
 *   node scripts/kolvip-discord-blogger-recompute.mjs 胖猫社区 30
 */
import "../src/load-env.js";
import { config } from "../src/config.js";
import { openStore } from "../src/store.js";
import { createLogger } from "../src/logger.js";
import { runBatchClearLiquidation, runBatchLiquidation } from "../src/card-liquidation-engine.js";
import {
  buildKolvipDiscordCardSigOverlay,
  mergeKolvipSigWithLocalCardOverlay,
  resolveKolvipBloggerDiscordChannelId,
} from "../src/kolvip-discord-card-sig-overlay.js";
import { loadKolvipSigBlogger } from "../src/kolvip-sig-store.js";
import { enrichBloggerPayloadForClient } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import { telegramWindowKeyForSigRange } from "../src/kolvip-sig-sources.js";
import { resolveTelegramGroupEvalWindows } from "../src/card-eval-api.js";

const name = String(process.argv[2] ?? "胖猫社区").trim();
const days = Math.max(1, Number(process.argv[3] ?? 30) || 30);
const range = days <= 8 ? "7" : days <= 35 ? "30" : "180";

const log = createLogger("kolvip-discord-recompute");
const discordId = resolveKolvipBloggerDiscordChannelId(name);
if (!discordId) {
  console.error(`未找到博主「${name}」的 Discord 映射`);
  process.exit(1);
}

const store = await openStore(config.mysql, log);
const win = resolveTelegramGroupEvalWindows()[
  /** @type {"month"|"week"|"halfYear"|"all"} */ (telegramWindowKeyForSigRange(range))
];
const fromMs = win?.fromMs && win.key !== "all" ? win.fromMs : Date.now() - days * 86_400_000;
const toMs = win?.toMs ?? Date.now();

const rows = (await store.listCardsForEval({ channelId: discordId, fromMs, toMs, limit: 2500 })) ?? [];
const ids = rows.map((r) => Number(r.id ?? r.ID)).filter((n) => Number.isFinite(n) && n > 0);

log.info(`${name} · channel ${discordId} · ${ids.length} 张卡 · 清算重跑…`);

if (ids.length) {
  for (const id of ids) {
    const row = await store.getSignalCardById(id);
    if (!row) continue;
    let ex = row.execution_json ?? row.executionJson;
    if (typeof ex === "string") {
      try {
        ex = JSON.parse(ex);
      } catch {
        ex = null;
      }
    }
    const nextEx = {
      ...(ex && typeof ex === "object" ? ex : {}),
      outcome: "pending",
      outcomeNote: "",
      actual: null,
    };
    delete /** @type {Record<string, unknown>} */ (nextEx).autoEval;
    await store.updateSignalCard(id, {
      executionJson: nextEx,
      progressJson: null,
      backtestJson: null,
    });
  }
  await runBatchClearLiquidation(store, log, { cardIds: ids });
  const liq = await runBatchLiquidation(store, log, { cardIds: ids, limit: ids.length });
  log.info(`清算完成: ${JSON.stringify(liq?.summary ?? liq)}`);
}

let local = await buildKolvipDiscordCardSigOverlay(store, name, range, {
  withPathExcursion: true,
  pathExcursionFull: true,
});
if (!local) {
  console.error("overlay 为空");
  process.exit(1);
}

const official = await loadKolvipSigBlogger(name, range);
const merged = mergeKolvipSigWithLocalCardOverlay(official, local);
const display = enrichBloggerPayloadForClient(
  /** @type {Record<string, unknown>} */ ({ ...merged, name, range, sigSource: "kolvip" }),
);

try {
  const { persistBloggerDisplayCache } = await import("../src/kolvip-sig-blogger-display-persist.js");
  await persistBloggerDisplayCache(name, range, "kolvip", {
    ...display,
    displayReady: true,
    time_prices_enriched: true,
  });
} catch (e) {
  log.warn(`display cache: ${/** @type {Error} */ (e).message}`);
}

const hist = Array.isArray(display.history) ? display.history : [];
const mfeN = hist.filter((r) => r.mfe_pct != null).length;
const missExit = hist.filter((r) => r.yield_missing_exit || (!r.exit_px && r.status === "done")).length;

console.log(
  JSON.stringify(
    {
      name,
      range,
      discordId,
      cards: ids.length,
      decided: hist.length,
      stat: display.stat,
      mfe_rows: mfeN,
      missing_exit: missExit,
    },
    null,
    2,
  ),
);

try {
  await store.close?.();
} catch {
  /* ignore */
}