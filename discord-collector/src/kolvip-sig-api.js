/**
 * 博主胜率本地 HTTP：巨鲸 + 币安带单 + Telegram，同步走 POST /sync。
 */
import { requireLocalRequest } from "./local-request.js";
import {
  loadKolvipSigBlogger,
  loadKolvipSigDetail,
  loadKolvipSigRank,
} from "./kolvip-sig-store.js";
import {
  loadBinanceCopyLeadsIndex,
  loadBinanceCopySigBlogger,
  loadBinanceCopySigRank,
} from "./binance-copy-sig-store.js";
import {
  buildCopyLeadProfile,
  mergeEnabledCopyLeadsIntoRankList,
  sanitizeCopyLeadConfig,
} from "./copy-lead-profile.js";
import { loadTelegramSigBlogger, loadTelegramSigRank } from "./telegram-sig-store.js";
import {
  loadCopyLeadProfilesCatalog,
  loadStoredCopyLeadProfile,
} from "./copy-lead-profiles-store.js";
import { kolvipSigLocalStatus, syncKolvipSigLocal } from "./kolvip-sig-sync.js";
import { bloggerCumulativeReturnPct } from "./kolvip-sig-blogger-display.js";
import { enrichCopyBloggerMissingCoins, syncBinanceCopySigLocal } from "./binance-copy-sig-sync.js";
import { hydrateCopyBloggerDetailExcursionPrices } from "./binance-copy-blogger-hydrate.js";
import { enrichBloggerPayloadForClient } from "./kolvip-sig-blogger-display.js";
import { fetchKolvipRealtimePrices } from "./kolvip-sig-realtime-prices.js";
import { enrichBloggerDetailTimePrices } from "./kolvip-sig-blogger-time-prices.js";
import { buildTelegramSigOverlayForChat } from "./telegram-backfill-sig-overlay.js";
import {
  applyChannelTpslPageRank,
  invalidateChannelTpslPageMemo,
  isChannelTpslPageName,
  loadChannelTpslPageBlogger,
} from "./telegram-channel-tpsl-page.js";
import {
  applyFixedSl10Tp20Blogger,
  applyFixedSl10Tp20Rank,
  isFixedSl10Tp20TelegramTarget,
} from "./telegram-fixed-sl10-tp20-page.js";
import {
  applyKolvipDiscordLocalCardRank,
  buildKolvipDiscordCardSigOverlay,
  mergeKolvipSigWithLocalCardOverlay,
} from "./kolvip-discord-card-sig-overlay.js";
import {
  findTelegramChannelProfileByBloggerName,
  normalizeTelegramChatIdKey,
  readTelegramChannelProfiles,
  telegramChannelEvalMessageTpslOnly,
} from "./telegram-channel-profiles.js";
import {
  applyBackfillOverlayToTelegramRank,
  ensureTelegramSigRange,
  syncTelegramSigLocal,
} from "./telegram-sig-sync.js";
import {
  countOpenPositionsFromBloggerData,
  isBloggerDisplayCacheFresh,
  loadBloggerDisplayCache,
  loadBloggerSourceSyncedAt,
  mergeFreshTimePricesCacheIntoDisplay,
  OPEN_POSITION_RECOMPUTE_MS,
  saveBloggerDisplayCache,
} from "./kolvip-sig-display-cache.js";
import { buildChannelReviewRow } from "./signal-channel-monthly-review.js";
import { createLogger } from "./logger.js";

const log = createLogger("kolvip-sig-api");
import {
  mergeSigRankPayloads,
  parseSigSourcesFromBody,
  parseSigSourcesFromQuery,
  sigSourcesQueryString,
  tagSigRankRows,
} from "./kolvip-sig-sources.js";
import {
  applySigBloggerAccess,
  applySigRankAccess,
  clampSigSourcesForAccess,
  isAoyingBloggerName,
  kolvipBloggerMemberAccess,
  kolvipTop10BloggerNames,
  isSigTradeDetailBlocked,
  resolveContentAccess,
} from "./community-content-access.js";

const RANGE_OK = new Set(["7", "30", "180", "all"]);

/** @param {Record<string, unknown>} r */
function isBinanceCopyRankRow(r) {
  return (
    r.sigSource === "binance_copy" ||
    r.sourceTag === "实时带单" ||
    r.sourceTag === "币安带单"
  );
}

/**
 * 仅从带单博主镜像 stat 读累计 %，不做全量 enrich（榜单路径须快）。
 * @param {Record<string, unknown>|null|undefined} blogger
 */
function copyBloggerStatTotalPnlPct(blogger) {
  if (!blogger || typeof blogger !== "object") return null;
  const stat = blogger.stat;
  if (stat && typeof stat === "object") {
    const cum = Number(stat.total_pnl_pct);
    if (Number.isFinite(cum)) return cum;
  }
  return null;
}

/**
 * 旧 rank 镜像无 total_pnl_pct 时，从已存带单博主 stat 补齐（仅 binance_copy 行）。
 * @param {unknown[]} list
 * @param {string} range
 */
async function enrichCopyRankRowsCumulativeYield(list, range) {
  const rows = Array.isArray(list) ? list : [];
  /** @type {number[]} */
  const idxNeed = [];
  /** @type {string[]} */
  const namesNeed = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || typeof row !== "object") continue;
    const r = /** @type {Record<string, unknown>} */ (row);
    if (!isBinanceCopyRankRow(r)) continue;
    const tn = Number(r.total_pnl_pct);
    const rr = Number(r.r);
    const needsCum =
      !Number.isFinite(tn) ||
      (tn === 0 && Number.isFinite(rr) && Math.abs(rr) > 0.01) ||
      (Number.isFinite(rr) && Math.abs(tn - rr) < 0.01);
    if (!needsCum) continue;
    const name = String(r.name ?? "").trim();
    if (!name) continue;
    idxNeed.push(i);
    namesNeed.push(name);
  }
  if (!idxNeed.length) return rows;
  const cumPatches = await Promise.all(
    namesNeed.map(async (name) => {
      const blogger = await loadBinanceCopySigBlogger(name, range);
      return (
        bloggerCumulativeReturnPct(blogger) ?? copyBloggerStatTotalPnlPct(blogger)
      );
    }),
  );
  const out = [...rows];
  for (let j = 0; j < idxNeed.length; j++) {
    const cum = cumPatches[j];
    if (cum == null) continue;
    const i = idxNeed[j];
    const r = /** @type {Record<string, unknown>} */ (out[i]);
    out[i] = { ...r, total_pnl_pct: cum };
  }
  return out;
}

/**
 * @param {string} range
 * @param {import("./kolvip-sig-sources.js").SigSourceFlags} sources
 * @param {import("./community-content-access.js").ContentAccess | null} [access]
 */
async function loadMergedSigRank(range, sources, access = null, cardStore = null) {
  /** @type {Array<Record<string, unknown>|null|undefined>} */
  const chunks = [];
  if (sources.kolvip) {
    let raw = await loadKolvipSigRank(range);
    let tagged = tagSigRankRows(/** @type {Record<string, unknown>} */ (raw), "kolvip", "巨鲸");
    if (cardStore) {
      tagged = await applyKolvipDiscordLocalCardRank(
        /** @type {Record<string, unknown>|null} */ (tagged),
        cardStore,
        range,
      );
    }
    chunks.push(tagged);
  }
  if (sources.copy) {
    let raw = await loadBinanceCopySigRank(range);
    if (raw && typeof raw === "object") {
      const index = await loadBinanceCopyLeadsIndex();
      const leads = Array.isArray(index.leads) ? index.leads : [];
      const byLead30 =
        index.by_lead && typeof index.by_lead === "object"
          ? /** @type {Record<string, Record<string, unknown>>} */ (index.by_lead)
          : {};
      const byLead7 =
        index.by_lead_7 && typeof index.by_lead_7 === "object"
          ? /** @type {Record<string, Record<string, unknown>>} */ (index.by_lead_7)
          : {};
      const byLead180 =
        index.by_lead_180 && typeof index.by_lead_180 === "object"
          ? /** @type {Record<string, Record<string, unknown>>} */ (index.by_lead_180)
          : {};
      const byLead =
        range === "7" ? byLead7 : range === "180" ? byLead180 || byLead30 : byLead30;
      /** @type {Record<string, string>} */
      const idToName = {};
      for (const l of leads) {
        if (l?.id) idToName[String(l.id)] = String(l.name || l.id);
      }
      const list = Array.isArray(raw.list) ? raw.list : [];
      const mergedList = mergeEnabledCopyLeadsIntoRankList(list, leads, byLead, idToName, {
        sigRange: range,
        byLead30,
      });
      raw = {
        ...raw,
        list: await enrichCopyRankRowsCumulativeYield(mergedList, range),
      };
    }
    let tagged = tagSigRankRows(/** @type {Record<string, unknown>} */ (raw), "binance_copy", "实时带单");
    if (access?.limited && tagged && Array.isArray(tagged.list)) {
      tagged = {
        ...tagged,
        list: tagged.list.filter((r) => isAoyingBloggerName(String(r.name ?? ""))),
      };
    }
    chunks.push(tagged);
  }
  if (sources.telegram) {
    let raw = await loadTelegramSigRank(range);
    raw = applyBackfillOverlayToTelegramRank(
      /** @type {Record<string, unknown>|null} */ (raw),
      range,
    );
    // 核動力鈔級玩家：榜单按频道消息止盈止损核算
    raw = await applyChannelTpslPageRank(/** @type {Record<string, unknown>|null} */ (raw), range);
    // 其它 Telegram 频道：临时按固定 止损10% / 止盈20% 核算，并带 MFE/MAE
    raw = await applyFixedSl10Tp20Rank(
      /** @type {Record<string, unknown>|null} */ (raw),
      async (name) => (await loadMergedSigBlogger(name, range, sources, "telegram"))?.data ?? null,
    );
    chunks.push(tagSigRankRows(/** @type {Record<string, unknown>} */ (raw), "telegram", "Telegram"));
  }
  const merged = mergeSigRankPayloads(chunks);
  if (!merged.list.length) return null;
  return merged;
}

/**
 * @param {string} name
 * @param {string} range
 * @param {import("./kolvip-sig-sources.js").SigSourceFlags} sources
 * @param {string|undefined} sigSourceHint
 */
async function loadMergedSigBlogger(name, range, sources, sigSourceHint, cardStore = null) {
  const tryOrder =
    sigSourceHint === "binance_copy"
      ? ["copy", "kolvip", "telegram"]
      : sigSourceHint === "telegram"
        ? ["telegram", "kolvip", "copy"]
        : sigSourceHint === "kolvip"
          ? ["kolvip", "copy", "telegram"]
          : ["kolvip", "copy", "telegram"];
  for (const key of tryOrder) {
    if (key === "kolvip" && sources.kolvip) {
      let data = await loadKolvipSigBlogger(name, range);
      if (cardStore) {
        try {
          const local = await buildKolvipDiscordCardSigOverlay(cardStore, name, range);
          if (local) {
            data = mergeKolvipSigWithLocalCardOverlay(
              /** @type {Record<string, unknown>|null} */ (data),
              /** @type {Record<string, unknown>} */ (local),
            );
          }
        } catch (e) {
          log.warn(`kolvip 本地卡 overlay: ${/** @type {Error} */ (e).message}`);
        }
      }
      if (data) return { data, sigSource: "kolvip" };
    }
    if (key === "copy" && sources.copy) {
      const data = await loadBinanceCopySigBlogger(name, range);
      if (data) return { data, sigSource: "binance_copy" };
    }
    if (key === "telegram" && sources.telegram) {
      const ch = findTelegramChannelProfileByBloggerName(name);
      const chatId = normalizeTelegramChatIdKey(ch?.chatId);
      const overlay = chatId ? buildTelegramSigOverlayForChat(chatId, range) : null;
      const preferBackfillPath = chatId && telegramChannelEvalMessageTpslOnly(chatId);
      let data = await loadTelegramSigBlogger(name, range);
      if (preferBackfillPath && overlay?.stat?.count) {
        data = {
          stat: overlay.stat,
          history: overlay.history,
          open: overlay.open ?? [],
        };
      } else if (overlay?.stat?.count) {
        data = {
          stat: overlay.stat,
          history: overlay.history,
          open: Array.isArray(data?.open) && data.open.length ? data.open : overlay.open,
        };
      } else if (!data && overlay) {
        data = {
          stat: overlay.stat,
          history: overlay.history,
          open: overlay.open,
        };
      }
      if (isChannelTpslPageName(name)) {
        const tpsl = await loadChannelTpslPageBlogger(range);
        if (tpsl?.stat?.count) data = tpsl;
      } else if (data && isFixedSl10Tp20TelegramTarget(name, chatId)) {
        data = applyFixedSl10Tp20Blogger(/** @type {Record<string, unknown>} */ (data), name);
      }
      if (data) return { data, sigSource: "telegram" };
    }
  }
  return null;
}

const SIG_RANGE_LABELS = Object.freeze({
  7: "近 7 天",
  30: "近 30 天",
  180: "近半年",
  all: "全部（本地）",
});

/**
 * 与 /api/kolvip/sig/rank 同源榜单 + 各博主 history 画像评分。
 * @param {{ range: string, sources: import("./kolvip-sig-sources.js").SigSourceFlags, access?: import("./community-content-access.js").ContentAccess | null, nowMs?: number }} opts
 */
export async function buildSigRankChannelProfilesReport(opts) {
  const range = opts.range ?? "30";
  const sources = opts.sources;
  const access = opts.access ?? null;
  const nowMs = opts.nowMs ?? Date.now();
  const rank = await loadMergedSigRank(range, sources, access);
  const list = Array.isArray(rank?.list) ? rank.list : [];
  /** @type {Array<Record<string, unknown>>} */
  const rows = [];
  let order = 0;
  for (const row of list) {
    const name = String(row.name ?? "").trim();
    if (!name) continue;
    const sigSource = String(row.sigSource ?? "");
    const merged = await loadMergedSigBlogger(name, range, sources, sigSource, null);
    if (!merged?.data) continue;
    const kind =
      sigSource === "binance_copy" ? "copy" : sigSource === "telegram" ? "telegram" : "kolvip";
    const profile = buildChannelReviewRow(
      { kind, id: name, name, favorite: row.favorite === true },
      merged.data,
      { nowMs },
    );
    rows.push({
      ...profile,
      sigSource,
      sourceTag: row.sourceTag ?? null,
      ranked: row.ranked === true,
      rankOrder: order++,
      rankWinRate: row.win_rate ?? null,
      rankCount: row.count ?? null,
    });
  }
  return {
    version: 1,
    range,
    periodLabel: `${SIG_RANGE_LABELS[range] || range}历史镜像`,
    sources: sigSourcesQueryString(sources),
    generatedAt: new Date(nowMs).toISOString(),
    channelCount: rows.length,
    source: "rank_aligned",
    minCount: rank?.min_count ?? null,
    channels: rows,
  };
}

/**
 * @param {import("express").Express} app
 * @param {ReturnType<typeof import("./store.js").openStore>} [cardStore]
 */
export function registerKolvipSigRoutes(app, cardStore) {
  app.get("/api/kolvip/sig/meta", async (_req, res) => {
    try {
      res.json(await kolvipSigLocalStatus());
    } catch (e) {
      res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });

  app.get("/api/kolvip/sig/rank", async (req, res) => {
    try {
      const range = String(req.query.range ?? "30").trim();
      if (!RANGE_OK.has(range)) {
        res.status(400).json({ ok: false, error: "range 须为 7 | 30 | 180 | all" });
        return;
      }
      const access = await resolveContentAccess(req, cardStore);
      const sources = clampSigSourcesForAccess(parseSigSourcesFromQuery(req), access);
      const refresh = String(req.query.refresh ?? "") === "1";
      if (refresh) invalidateChannelTpslPageMemo(range);
      if (sources.telegram && cardStore && refresh) {
        try {
          await ensureTelegramSigRange(cardStore, range, { force: true });
        } catch (e) {
          log.warn(`Telegram 榜单现算失败: ${/** @type {Error} */ (e).message}`);
        }
      }
      let data = await loadMergedSigRank(range, sources, access, cardStore);
      if (!data && sources.telegram && !sources.kolvip && !sources.copy && cardStore) {
        try {
          await ensureTelegramSigRange(cardStore, range, { force: true });
          data = await loadMergedSigRank(range, sources, access, cardStore);
        } catch {
          /* ignore */
        }
      }
      if (!data) {
        res.status(404).json({
          ok: false,
          error: sources.telegram
            ? "Telegram 无数据：请确认 MySQL 卡片库在线且 channel_profiles 频道有已评估卡"
            : "本地尚无该窗口数据，请先勾选数据源并 POST /api/kolvip/sig/sync",
          sources,
        });
        return;
      }
      const payload = applySigRankAccess({ ...data }, access);
      res.json({ ok: true, range, local: true, sources, ...payload });
    } catch (e) {
      res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });

  app.get("/api/kolvip/sig/copy-lead-profiles", async (_req, res) => {
    try {
      const catalog = await loadCopyLeadProfilesCatalog();
      res.json({ ok: true, local: true, catalog });
    } catch (e) {
      res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });

  app.get("/api/kolvip/sig/copy-profile", async (req, res) => {
    try {
      const name = String(req.query.name ?? "").trim();
      const range = String(req.query.range ?? "30").trim();
      if (!name) {
        res.status(400).json({ ok: false, error: "缺少 name" });
        return;
      }
      if (!RANGE_OK.has(range)) {
        res.status(400).json({ ok: false, error: "range 须为 7 | 30 | 180 | all" });
        return;
      }
      const access = await resolveContentAccess(req, cardStore);
      if (access.limited && !isAoyingBloggerName(name)) {
        res.status(403).json({
          ok: false,
          error: "非会员实时带单仅开放「熬鹰」博主",
          contentAccess: "limited",
        });
        return;
      }
      const stored = await loadStoredCopyLeadProfile(name, range);
      if (stored) {
        res.json({
          ok: true,
          name,
          range,
          local: true,
          sigSource: stored.sigSource || "binance_copy",
          profile: stored,
          profileSource: "stored_catalog",
        });
        return;
      }
      const blogger = await loadBinanceCopySigBlogger(name, range);
      if (!blogger) {
        const tg = await loadTelegramSigBlogger(name, range).catch(() => null);
        if (!tg) {
          res.status(404).json({
            ok: false,
            error: `本地尚无带单员「${name}」窗口 ${range} 画像，请先同步「实时带单」或 Telegram`,
          });
          return;
        }
        const profile = buildCopyLeadProfile({
          name,
          sigRange: range,
          history: tg.history,
          open: tg.open,
          stat: tg.stat,
          leadRow: null,
          leadConfig: null,
          syncedAt: String(tg.syncedAt ?? ""),
          window: tg.window,
        });
        res.json({ ok: true, name, range, local: true, sigSource: "telegram", profile });
        return;
      }
      const index = await loadBinanceCopyLeadsIndex();
      const leads = Array.isArray(index.leads) ? index.leads : [];
      const byLead30 =
        index.by_lead && typeof index.by_lead === "object"
          ? /** @type {Record<string, Record<string, unknown>>} */ (index.by_lead)
          : {};
      const byLead7 =
        index.by_lead_7 && typeof index.by_lead_7 === "object"
          ? /** @type {Record<string, Record<string, unknown>>} */ (index.by_lead_7)
          : {};
      const byLead180 =
        index.by_lead_180 && typeof index.by_lead_180 === "object"
          ? /** @type {Record<string, Record<string, unknown>>} */ (index.by_lead_180)
          : {};
      const byLead =
        range === "7" ? byLead7 : range === "180" ? byLead180 || byLead30 : byLead30;
      const leadConfig = leads.find((l) => String(l?.name ?? "").trim() === name) || null;
      const lid = leadConfig?.id != null ? String(leadConfig.id) : "";
      const leadRow = lid && byLead[lid] ? byLead[lid] : null;
      let profile =
        blogger.profile && typeof blogger.profile === "object" ? blogger.profile : null;
      const portraitMissing = !String(profile?.portrait ?? profile?.summary ?? "").trim();
      if (!profile || portraitMissing) {
        profile = buildCopyLeadProfile({
          name,
          sigRange: range,
          history: blogger.history,
          open: blogger.open,
          stat: blogger.stat,
          leadRow,
          leadRow30: range === "all" && lid ? byLead30[lid] ?? null : null,
          leadConfig: leadConfig ? sanitizeCopyLeadConfig(leadConfig) : null,
          syncedAt: String(index.updatedAt || blogger.syncedAt || ""),
          window: blogger.window,
        });
      }
      res.json({ ok: true, name, range, local: true, sigSource: "binance_copy", profile });
    } catch (e) {
      res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });

  app.get("/api/kolvip/sig/blogger", async (req, res) => {
    try {
      const name = String(req.query.name ?? "").trim();
      const range = String(req.query.range ?? "30").trim();
      const sigSource = String(req.query.sigSource ?? "").trim() || undefined;
      if (!name) {
        res.status(400).json({ ok: false, error: "缺少 name" });
        return;
      }
      if (!RANGE_OK.has(range)) {
        res.status(400).json({ ok: false, error: "range 须为 7 | 30 | 180 | all" });
        return;
      }
      const refreshEarly = String(req.query.refresh ?? "") === "1";
      if (refreshEarly && isChannelTpslPageName(name)) invalidateChannelTpslPageMemo(range);
      const access = await resolveContentAccess(req, cardStore);
      const sources = clampSigSourcesForAccess(parseSigSourcesFromQuery(req), access);
      if (sigSource === "binance_copy") sources.copy = true;
      else if (sigSource === "kolvip") sources.kolvip = true;
      else if (sigSource === "telegram" || sigSource === "tg") sources.telegram = true;
      if (access.limited && sources.copy && !sources.kolvip && !sources.telegram) {
        if (!isAoyingBloggerName(name)) {
          res.status(403).json({
            ok: false,
            error: "非会员实时带单仅开放「熬鹰」博主",
            contentAccess: "limited",
          });
          return;
        }
      }
      const wantsTg =
        sources.telegram && (sigSource === "telegram" || !sigSource || sigSource === "tg");
      if (wantsTg && cardStore) {
        const tgCached = await loadTelegramSigBlogger(name, range);
        const hasLocalTg =
          Array.isArray(tgCached?.history) && tgCached.history.length > 0;
        if (!hasLocalTg) {
          try {
            await ensureTelegramSigRange(cardStore, range);
          } catch (e) {
            log.warn(`Telegram 博主现算失败: ${/** @type {Error} */ (e).message}`);
          }
        }
      }
      let hit = await loadMergedSigBlogger(name, range, sources, sigSource, cardStore);
      if (!hit && wantsTg && cardStore) {
        try {
          await ensureTelegramSigRange(cardStore, range, { force: true });
          hit = await loadMergedSigBlogger(name, range, sources, sigSource, cardStore);
        } catch {
          /* ignore */
        }
      }
      if (!hit) {
        res.status(404).json({
          ok: false,
          error: `本地尚无博主「${name}」窗口 ${range}，请先同步对应数据源`,
        });
        return;
      }
      const refresh = String(req.query.refresh ?? "") === "1";
      const light = String(req.query.light ?? "") === "1";
      const wantTimePrices =
        String(req.query.timePrices ?? "").toLowerCase() === "1" ||
        String(req.query.timePrices ?? "").toLowerCase() === "full";
      const sourceSyncedAt = await loadBloggerSourceSyncedAt(hit.sigSource, name, range);
      const openCount = countOpenPositionsFromBloggerData(hit.data);
      const hasFixedSl10Rows =
        hit.data?.stat?.settle_method === "fixed_sl10_tp20" ||
        (Array.isArray(hit.data?.history) &&
          hit.data.history.some((r) => r?.settle_method === "fixed_sl10_tp20")) ||
        (Array.isArray(hit.data?.open) &&
          hit.data.open.some((r) => r?.settle_method === "fixed_sl10_tp20"));
      const hasLocalCardPathRows =
        hit.data?.stat?.local_card_overlay === true &&
        (Array.isArray(hit.data?.history)
          ? hit.data.history.some((r) => r?.mfe_pct != null)
          : false);
      const channelTpslPage =
        isChannelTpslPageName(name) ||
        (hit.sigSource === "telegram" &&
          isFixedSl10Tp20TelegramTarget(name) &&
          hasFixedSl10Rows) ||
        (hit.sigSource === "kolvip" && hasLocalCardPathRows);
      if (light && wantTimePrices && !refresh && !channelTpslPage) {
        const cachedTp = await loadBloggerDisplayCache({
          name,
          range,
          sigSource: hit.sigSource,
          light: true,
          timePrices: true,
        });
        if (cachedTp?.payload && typeof cachedTp.payload === "object") {
          const freshTp = isBloggerDisplayCacheFresh(cachedTp, { sourceSyncedAt, openCount });
          if (freshTp) {
            let memberAccessTp = "full";
            if (access.limited && hit.sigSource === "kolvip") {
              const kolvipOnly = await loadMergedSigRank(
                range,
                { kolvip: true, copy: false, telegram: false },
                access,
              );
              const top10 = kolvipTop10BloggerNames(
                Array.isArray(kolvipOnly?.list) ? kolvipOnly.list : [],
              );
              memberAccessTp = kolvipBloggerMemberAccess(name, "kolvip", top10);
            }
            if (access.limited && hit.sigSource === "binance_copy" && !isAoyingBloggerName(name)) {
              res.status(403).json({
                ok: false,
                error: "非会员实时带单仅开放「熬鹰」博主",
                contentAccess: "limited",
              });
              return;
            }
            const cachedDisplay = enrichBloggerPayloadForClient(
              /** @type {Record<string, unknown>} */ ({ ...cachedTp.payload }),
            );
            const fromCache = applySigBloggerAccess(
              /** @type {Record<string, unknown>} */ (cachedDisplay),
              access,
              { name, sigSource: hit.sigSource, memberAccess: memberAccessTp },
            );
            res.json({
              ok: true,
              name,
              range,
              local: true,
              sigSource: hit.sigSource,
              displayReady: true,
              cacheStatus: "hit",
              timePricesCache: true,
              computedAt: cachedTp.computedAt ?? null,
              sourceSyncedAt,
              ...fromCache,
            });
            return;
          }
        }
      }
      if (light && !wantTimePrices && !refresh && !channelTpslPage) {
        const cached = await loadBloggerDisplayCache({
          name,
          range,
          sigSource: hit.sigSource,
          light: true,
          timePrices: false,
        });
        if (cached?.payload && typeof cached.payload === "object") {
          const liveHist = Array.isArray(hit.data?.history) ? hit.data.history.length : 0;
          const cachedHist = Array.isArray(cached.payload?.history)
            ? cached.payload.history.length
            : 0;
          const cacheTooShort = liveHist > 0 && cachedHist !== liveHist;
          const fresh =
            !cacheTooShort && isBloggerDisplayCacheFresh(cached, { sourceSyncedAt, openCount });
          if (cacheTooShort) {
            const cachedTp = await loadBloggerDisplayCache({
              name,
              range,
              sigSource: hit.sigSource,
              light: true,
              timePrices: true,
            });
            const tpHist = Array.isArray(cachedTp?.payload?.history)
              ? cachedTp.payload.history.length
              : 0;
            if (
              cachedTp?.payload &&
              isBloggerDisplayCacheFresh(cachedTp, { sourceSyncedAt, openCount }) &&
              tpHist >= liveHist
            ) {
              let memberAccessEarly = "full";
              if (access.limited && hit.sigSource === "kolvip") {
                const kolvipOnly = await loadMergedSigRank(
                  range,
                  { kolvip: true, copy: false, telegram: false },
                  access,
                );
                const top10 = kolvipTop10BloggerNames(
                  Array.isArray(kolvipOnly?.list) ? kolvipOnly.list : [],
                );
                memberAccessEarly = kolvipBloggerMemberAccess(name, "kolvip", top10);
              }
              const cachedDisplay = enrichBloggerPayloadForClient(
                /** @type {Record<string, unknown>} */ ({ ...cachedTp.payload }),
              );
              const fromCache = applySigBloggerAccess(
                /** @type {Record<string, unknown>} */ (cachedDisplay),
                access,
                { name, sigSource: hit.sigSource, memberAccess: memberAccessEarly },
              );
              res.json({
                ok: true,
                name,
                range,
                local: true,
                sigSource: hit.sigSource,
                displayReady: true,
                cacheStatus: "hit",
                timePricesCache: true,
                computedAt: cachedTp.computedAt ?? null,
                sourceSyncedAt,
                ...fromCache,
              });
              return;
            }
          }
          const staleReason = cacheTooShort
            ? "source_newer"
            : !fresh
            ? openCount > 0 &&
              Date.now() - Date.parse(String(cached.computedAt ?? "")) > OPEN_POSITION_RECOMPUTE_MS
              ? "open_ttl"
              : "source_newer"
            : undefined;
          if (!fresh && cacheTooShort) {
            /* 旧缓存条数不足且无完整 tp 缓存：走下方现算 */
          } else if (cached?.payload) {
          let memberAccessEarly = "full";
          if (access.limited && hit.sigSource === "kolvip") {
            const kolvipOnly = await loadMergedSigRank(
              range,
              { kolvip: true, copy: false, telegram: false },
              access,
            );
            const top10 = kolvipTop10BloggerNames(
              Array.isArray(kolvipOnly?.list) ? kolvipOnly.list : [],
            );
            memberAccessEarly = kolvipBloggerMemberAccess(name, "kolvip", top10);
          }
          if (access.limited && hit.sigSource === "binance_copy" && !isAoyingBloggerName(name)) {
            res.status(403).json({
              ok: false,
              error: "非会员实时带单仅开放「熬鹰」博主",
              contentAccess: "limited",
            });
            return;
          }
          let cachedDisplay = enrichBloggerPayloadForClient(
            /** @type {Record<string, unknown>} */ ({ ...cached.payload }),
          );
          cachedDisplay = await mergeFreshTimePricesCacheIntoDisplay(
            { name, range, sigSource: hit.sigSource, sourceSyncedAt, openCount },
            cachedDisplay,
          );
          const fromCache = applySigBloggerAccess(
            /** @type {Record<string, unknown>} */ (cachedDisplay),
            access,
            { name, sigSource: hit.sigSource, memberAccess: memberAccessEarly },
          );
          res.json({
            ok: true,
            name,
            range,
            local: true,
            sigSource: hit.sigSource,
            displayReady: true,
            cacheStatus: fresh ? "hit" : "stale",
            staleReason,
            computedAt: cached.computedAt ?? null,
            sourceSyncedAt,
            ...fromCache,
          });
          return;
          }
        }
      }
      let memberAccess = "full";
      if (access.limited && hit.sigSource === "kolvip") {
        const kolvipOnly = await loadMergedSigRank(
          range,
          {
            kolvip: true,
            copy: false,
            telegram: false,
          },
          access,
        );
        const top10 = kolvipTop10BloggerNames(
          Array.isArray(kolvipOnly?.list) ? kolvipOnly.list : [],
        );
        memberAccess = kolvipBloggerMemberAccess(name, "kolvip", top10);
      }
      if (access.limited && hit.sigSource === "binance_copy" && !isAoyingBloggerName(name)) {
        res.status(403).json({
          ok: false,
          error: "非会员实时带单仅开放「熬鹰」博主",
          contentAccess: "limited",
        });
        return;
      }
      let detailBody = applySigBloggerAccess(hit.data, access, {
        name,
        sigSource: hit.sigSource,
        memberAccess,
      });
      if (hit.sigSource === "binance_copy") {
        try {
          detailBody = hydrateCopyBloggerDetailExcursionPrices(
            /** @type {Record<string, unknown>} */ (detailBody),
          );
        } catch (e) {
          log.warn(`copy excursion hydrate: ${/** @type {Error} */ (e).message}`);
        }
      }
      const detail = detailBody;
      if (hit.sigSource === "binance_copy") {
        try {
          const { loadCopyPnlSnapshotHistoryForLead } = await import("./binance-copy-pnl-snapshot.js");
          const snaps = await loadCopyPnlSnapshotHistoryForLead(name, 8);
          if (snaps.latest) detail.pnl_snapshots = snaps;
        } catch {
          /* optional */
        }
        const rows = [
          ...(Array.isArray(detail.history) ? detail.history : []),
          ...(Array.isArray(detail.open) ? detail.open : []),
        ];
        const needsCoinHydrate = rows.some(
          (r) => r && typeof r === "object" && (!r.coin || String(r.coin).trim() === "–"),
        );
        if (needsCoinHydrate && (!light || refresh)) {
          Object.assign(
            detail,
            enrichCopyBloggerMissingCoins(name, /** @type {Record<string, unknown>} */ (detail)),
          );
        }
      }
      let displayReady = enrichBloggerPayloadForClient(
        /** @type {Record<string, unknown>} */ (detail),
      );
      const skipTimePrices = !wantTimePrices;
      const isCopyLead = hit.sigSource === "binance_copy";
      const isTelegram = hit.sigSource === "telegram";
      const tgCh = findTelegramChannelProfileByBloggerName(name);
      const tgChatId = normalizeTelegramChatIdKey(tgCh?.chatId);
      const tgTpslPathOnly = tgChatId && telegramChannelEvalMessageTpslOnly(tgChatId);
      const fillCopyExitPrices =
        isCopyLead && (!light || refresh || wantTimePrices);
      const recomputeLite = wantTimePrices && light;
      if ((!skipTimePrices || fillCopyExitPrices) && !tgTpslPathOnly && !channelTpslPage) {
        try {
          displayReady = await enrichBloggerDetailTimePrices(
            /** @type {Record<string, unknown>} */ (displayReady),
            {
              maxRows:
                wantTimePrices || refresh
                  ? recomputeLite
                    ? 24
                    : isTelegram
                      ? 60
                      : 200
                  : isCopyLead
                    ? 120
                    : 80,
              pathExcursionMaxRows: recomputeLite || isTelegram ? 20 : undefined,
              liteKlines: recomputeLite && (isTelegram || isCopyLead),
              staleOnly: (recomputeLite && isCopyLead) || (!wantTimePrices && isCopyLead),
              pathExcursion: Boolean(wantTimePrices),
            },
          );
          displayReady = enrichBloggerPayloadForClient(
            /** @type {Record<string, unknown>} */ (displayReady),
          );
        } catch (e) {
          log.warn(`time-prices enrich: ${/** @type {Error} */ (e).message}`);
        }
      }
      if (light && wantTimePrices) {
        try {
          await saveBloggerDisplayCache({
            name,
            range,
            sigSource: hit.sigSource,
            light: true,
            timePrices: true,
            sourceSyncedAt,
            openCount: countOpenPositionsFromBloggerData(displayReady),
            payload: { ...displayReady, displayReady: true },
          });
        } catch (e) {
          log.warn(`display-cache tp save: ${/** @type {Error} */ (e).message}`);
        }
      } else if (light && !wantTimePrices && !channelTpslPage) {
        try {
          displayReady = await mergeFreshTimePricesCacheIntoDisplay(
            { name, range, sigSource: hit.sigSource, sourceSyncedAt, openCount },
            displayReady,
          );
          await saveBloggerDisplayCache({
            name,
            range,
            sigSource: hit.sigSource,
            light: true,
            timePrices: false,
            sourceSyncedAt,
            openCount: countOpenPositionsFromBloggerData(displayReady),
            payload: { ...displayReady, displayReady: true },
          });
        } catch (e) {
          log.warn(`display-cache save: ${/** @type {Error} */ (e).message}`);
        }
      }
      res.json({
        ok: true,
        name,
        range,
        local: true,
        sigSource: hit.sigSource,
        displayReady: true,
        cacheStatus: refresh ? "refreshed" : "computed",
        computedAt: new Date().toISOString(),
        sourceSyncedAt,
        ...displayReady,
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });

  app.get("/api/kolvip/sig/detail", async (req, res) => {
    try {
      const access = await resolveContentAccess(req, cardStore);
      if (isSigTradeDetailBlocked(access)) {
        res.status(403).json({
          ok: false,
          error: "非会员不可查看巨鲸单笔详情",
          contentAccess: "limited",
        });
        return;
      }
      const id = String(req.query.id ?? "").trim();
      if (!id) {
        res.status(400).json({ ok: false, error: "缺少 id" });
        return;
      }
      const data = await loadKolvipSigDetail(id);
      if (!data) {
        res.status(404).json({ ok: false, error: "本地无该单子详情（同步时 detailLimit=0 默认不拉）" });
        return;
      }
      res.json({ ok: true, id, local: true, ...data });
    } catch (e) {
      res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });

  app.post("/api/kolvip/sig/realtime-prices", async (req, res) => {
    try {
      const symbols = Array.isArray(req.body?.symbols) ? req.body.symbols : [];
      if (!symbols.length) {
        res.status(400).json({ ok: false, error: "缺少 symbols" });
        return;
      }
      const capped = symbols
        .map((s) => String(s ?? "").trim())
        .filter(Boolean)
        .slice(0, 64);
      const { prices, errors } = await fetchKolvipRealtimePrices(capped);
      res.json({ ok: true, prices, errors });
    } catch (e) {
      res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });

  app.post("/api/kolvip/sig/sync", requireLocalRequest, async (req, res) => {
    try {
      const detailLimit = Math.min(50, Math.max(0, Number(req.body?.detailLimit) || 0));
      const bloggerDelayMs = Math.min(5000, Math.max(1200, Number(req.body?.bloggerDelayMs) || 2200));
      const sources = parseSigSourcesFromBody(req.body);
      /** @type {Record<string, unknown>} */
      const parts = { sources };
      if (sources.kolvip) {
        const force = req.body?.force === true || String(req.body?.force ?? "") === "1";
        parts.kolvip = await syncKolvipSigLocal({
          bloggerDelayMs,
          detailLimit,
          ignoreRateLimitCooldown: force,
        });
      }
      if (sources.copy) {
        parts.binanceCopy = await syncBinanceCopySigLocal();
      }
      if (sources.telegram) {
        parts.telegram = await syncTelegramSigLocal(cardStore);
      }
      res.json({ ok: true, ...(await kolvipSigLocalStatus()), sync: parts });
    } catch (e) {
      res.status(400).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });
}