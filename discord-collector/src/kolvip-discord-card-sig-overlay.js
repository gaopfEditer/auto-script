/**
 * 巨鲸博主 / show/rank：映射 Discord 频道的本地信号卡，按卡片清算默认路径（/eval 同口径）出明细与 KPI，并补 MFE/MAE。
 */
import { resolveTelegramGroupEvalWindows } from "./card-eval-api.js";
import { kolvipLabelsMatch } from "./kolvip-eval-rank.js";
import { getKolvipChannelMappings } from "./kolvip-cdp-config.js";
import { config } from "./config.js";
import { telegramWindowKeyForSigRange } from "./kolvip-sig-sources.js";
import {
  buildBloggerPayloadFromCards,
  filterCardsForDiscordChannel,
} from "./telegram-sig-sync.js";
import { archiveCardToClient } from "./card-archive-service.js";
import { enrichBloggerDetailTimePrices } from "./kolvip-sig-blogger-time-prices.js";
import { enrichBloggerPayloadForClient } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import { LIQUIDATION_DEFAULT_TP_SL_PCT } from "./card-liquidation-engine.js";

export const KOLVIP_LOCAL_SETTLE_LABEL = `卡片清算默认（初始止损 ${LIQUIDATION_DEFAULT_TP_SL_PCT}% + 分批止盈，同 /eval）`;

/**
 * @param {string} name 博主名（巨鲸 logicName 或 Show 侧栏名）
 */
export function resolveKolvipBloggerDiscordChannelId(name) {
  const label = String(name ?? "").trim();
  if (!label) return "";
  for (const m of getKolvipChannelMappings()) {
    if (kolvipLabelsMatch(label, m.logicName)) return m.discordChannelId;
  }
  const namesByChannelId = config.discordShowSidebar?.namesByChannelId ?? {};
  for (const [discordId, showName] of Object.entries(namesByChannelId)) {
    if (kolvipLabelsMatch(label, showName)) return String(discordId);
  }
  return "";
}

export function isKolvipDiscordLocalCardTarget(name) {
  return Boolean(resolveKolvipBloggerDiscordChannelId(name));
}

/**
 * @param {unknown} raw
 */
function rowsToCards(raw) {
  if (!Array.isArray(raw)) return [];
  /** @type {ReturnType<typeof archiveCardToClient>[]} */
  const cards = [];
  for (const r of raw) {
    try {
      cards.push(archiveCardToClient(/** @type {Record<string, unknown>} */ (r)));
    } catch {
      /* ignore */
    }
  }
  return cards;
}

/**
 * @param {Record<string, unknown>} payload
 */
function avgPathPct(rows, field) {
  const vals = rows
    .map((h) => h?.[field])
    .filter((x) => x != null && Number.isFinite(Number(x)))
    .map(Number);
  if (!vals.length) return null;
  return Math.round((vals.reduce((s, x) => s + x, 0) / vals.length) * 100) / 100;
}

/**
 * @param {Record<string, unknown>|null|undefined} official 巨鲸官网镜像
 * @param {Record<string, unknown>} local 本地卡清算路径
 */
export function mergeKolvipSigWithLocalCardOverlay(official, local) {
  if (!local || typeof local !== "object") return official;
  const hist = Array.isArray(local.history) ? local.history : [];
  const open = Array.isArray(local.open) ? local.open : [];
  if (!hist.length && !open.length) return official;

  const offStat =
    official?.stat && typeof official.stat === "object"
      ? /** @type {Record<string, unknown>} */ (official.stat)
      : null;

  return {
    ...local,
    history: hist,
    open,
    stat: {
      ...(local.stat && typeof local.stat === "object" ? local.stat : {}),
      sourceTag: offStat?.sourceTag ?? "巨鲸",
      kolvip_official: offStat
        ? {
            count: offStat.count,
            win_rate: offStat.win_rate,
            r: offStat.r,
            pl: offStat.pl,
          }
        : null,
      local_card_overlay: true,
      settle_method_label: KOLVIP_LOCAL_SETTLE_LABEL,
      settled_count_note: offStat?.count
        ? `本地卡 ${hist.length + open.length} 笔（${KOLVIP_LOCAL_SETTLE_LABEL}）；官网 ${offStat.count} 笔`
        : `本地卡 ${hist.length + open.length} 笔（${KOLVIP_LOCAL_SETTLE_LABEL}）`,
    },
  };
}

/**
 * @param {Record<string, unknown>|null} data 巨鲸榜单
 * @param {ReturnType<typeof import("./store.js").openStore>} cardStore
 * @param {string} range
 */
export async function applyKolvipDiscordLocalCardRank(data, cardStore, range) {
  if (!data || typeof data !== "object" || !Array.isArray(data.list) || !cardStore) return data;
  const list = [];
  for (const row of data.list) {
    const name = String(row?.name ?? "").trim();
    if (!name || row.sigSource !== "kolvip" || !isKolvipDiscordLocalCardTarget(name)) {
      list.push(row);
      continue;
    }
    try {
      const local = await buildKolvipDiscordCardSigOverlay(cardStore, name, range, {
        withPathExcursion: false,
      });
      const stat = local?.stat && typeof local.stat === "object" ? local.stat : null;
      if (!stat || !(Number(stat.count) > 0)) {
        list.push(row);
        continue;
      }
      const count = Number(stat.count) || 0;
      list.push({
        ...row,
        count,
        win_rate: stat.win_rate,
        r: stat.r,
        pl: stat.pl,
        total_pnl_pct: stat.total_pnl_pct ?? stat.r,
        ranked: count >= (Number(data.min_count) || 5),
        local_card_overlay: true,
        settle_method_label: KOLVIP_LOCAL_SETTLE_LABEL,
      });
    } catch {
      list.push(row);
    }
  }
  list.sort((a, b) => (Number(b.r) || 0) - (Number(a.r) || 0));
  return { ...data, list };
}

/**
 * @param {ReturnType<typeof import("./store.js").openStore>} cardStore
 * @param {string} name
 * @param {string} range
 * @param {{ withPathExcursion?: boolean, pathExcursionFull?: boolean }} [opts]
 */
export async function buildKolvipDiscordCardSigOverlay(cardStore, name, range, opts = {}) {
  if (!cardStore?.listCardsForEval) return null;
  const discordId = resolveKolvipBloggerDiscordChannelId(name);
  if (!discordId) return null;

  const windows = resolveTelegramGroupEvalWindows();
  const winKey = telegramWindowKeyForSigRange(String(range ?? "30"));
  const win = windows[/** @type {"month"|"week"|"halfYear"|"all"} */ (winKey)];
  if (!win) return null;

  const listOpts = {
    toMs: win.toMs,
    channelId: discordId,
    limit: 2500,
  };
  if (win.key !== "all" && Number(win.fromMs) > 0) {
    listOpts.fromMs = win.fromMs;
  }

  const rows = await cardStore.listCardsForEval(listOpts);
  const cards = filterCardsForDiscordChannel(rowsToCards(rows), discordId);
  if (!cards.length) return null;

  const mapping = getKolvipChannelMappings().find((m) =>
    kolvipLabelsMatch(name, m.logicName),
  );
  const displayName = mapping?.logicName ?? String(name).trim();

  let payload = buildBloggerPayloadFromCards(cards, displayName, "");
  if (opts.withPathExcursion !== false) {
    const full = opts.pathExcursionFull === true;
    try {
      payload = await enrichBloggerDetailTimePrices(
        /** @type {Record<string, unknown>} */ (payload),
        {
          maxRows: full ? 120 : 60,
          pathExcursionMaxRows: full ? 80 : 40,
          pathExcursion: true,
          liteKlines: !full,
        },
      );
      payload = enrichBloggerPayloadForClient(
        /** @type {Record<string, unknown>} */ (payload),
      );
    } catch {
      /* 无 K 线时仍保留清算路径收益 */
    }
  }
  const decided = Array.isArray(payload.history) ? payload.history : [];
  const stat = {
    ...(payload.stat && typeof payload.stat === "object" ? payload.stat : {}),
    sourceTag: "巨鲸",
    discord_channel_id: discordId,
    local_card_rows: cards.length,
    settle_method: "card_liquidation_default",
    settle_method_label: KOLVIP_LOCAL_SETTLE_LABEL,
    total_pnl_pct: payload.stat?.r,
    avg_mfe_pct: avgPathPct(decided, "mfe_pct"),
    avg_mae_pct: avgPathPct(decided, "mae_pct"),
  };
  return { ...payload, stat };
}