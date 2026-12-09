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
import { kolvipSigLocalStatus, syncKolvipSigLocal } from "./kolvip-sig-sync.js";
import { enrichCopyBloggerMissingCoins, syncBinanceCopySigLocal } from "./binance-copy-sig-sync.js";
import {
  bloggerCumulativeReturnPct,
  enrichBloggerDetailForDisplay,
} from "./kolvip-sig-blogger-display.js";
import { fetchKolvipRealtimePrices } from "./kolvip-sig-realtime-prices.js";
import { enrichBloggerDetailTimePrices } from "./kolvip-sig-blogger-time-prices.js";
import { ensureTelegramSigRange, syncTelegramSigLocal } from "./telegram-sig-sync.js";
import { createLogger } from "./logger.js";

const log = createLogger("kolvip-sig-api");
import {
  mergeSigRankPayloads,
  parseSigSourcesFromBody,
  parseSigSourcesFromQuery,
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

/**
 * 旧 rank 镜像无 total_pnl_pct 时，从已存 blogger 明细按展示层重算（与右侧累计收益一致）。
 * @param {unknown[]} list
 * @param {string} range
 */
async function enrichCopyRankRowsCumulativeYield(list, range) {
  const rows = Array.isArray(list) ? list : [];
  /** @type {unknown[]} */
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") {
      out.push(row);
      continue;
    }
    const r = /** @type {Record<string, unknown>} */ (row);
    if (r.total_pnl_pct != null && Number.isFinite(Number(r.total_pnl_pct))) {
      out.push(row);
      continue;
    }
    const name = String(r.name ?? "").trim();
    if (!name) {
      out.push(row);
      continue;
    }
    const blogger = await loadBinanceCopySigBlogger(name, range);
    const cum = bloggerCumulativeReturnPct(blogger);
    if (cum != null) {
      out.push({ ...r, total_pnl_pct: cum });
    } else {
      out.push(row);
    }
  }
  return out;
}

/**
 * @param {string} range
 * @param {import("./kolvip-sig-sources.js").SigSourceFlags} sources
 * @param {import("./community-content-access.js").ContentAccess | null} [access]
 */
async function loadMergedSigRank(range, sources, access = null) {
  /** @type {Array<Record<string, unknown>|null|undefined>} */
  const chunks = [];
  if (sources.kolvip) {
    const raw = await loadKolvipSigRank(range);
    chunks.push(tagSigRankRows(/** @type {Record<string, unknown>} */ (raw), "kolvip", "巨鲸"));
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
    const raw = await loadTelegramSigRank(range);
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
async function loadMergedSigBlogger(name, range, sources, sigSourceHint) {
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
      const data = await loadKolvipSigBlogger(name, range);
      if (data) return { data, sigSource: "kolvip" };
    }
    if (key === "copy" && sources.copy) {
      const data = await loadBinanceCopySigBlogger(name, range);
      if (data) return { data, sigSource: "binance_copy" };
    }
    if (key === "telegram" && sources.telegram) {
      const data = await loadTelegramSigBlogger(name, range);
      if (data) return { data, sigSource: "telegram" };
    }
  }
  return null;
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
        res.status(400).json({ ok: false, error: "range 须为 7 | 30 | all" });
        return;
      }
      const access = await resolveContentAccess(req, cardStore);
      const sources = clampSigSourcesForAccess(parseSigSourcesFromQuery(req), access);
      const refresh = String(req.query.refresh ?? "") === "1";
      if (sources.telegram && cardStore) {
        try {
          await ensureTelegramSigRange(cardStore, range, { force: refresh });
        } catch (e) {
          log.warn(`Telegram 榜单现算失败: ${/** @type {Error} */ (e).message}`);
        }
      }
      let data = await loadMergedSigRank(range, sources, access);
      if (!data && sources.telegram && !sources.kolvip && !sources.copy && cardStore) {
        try {
          await ensureTelegramSigRange(cardStore, range, { force: true });
          data = await loadMergedSigRank(range, sources, access);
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

  app.get("/api/kolvip/sig/copy-profile", async (req, res) => {
    try {
      const name = String(req.query.name ?? "").trim();
      const range = String(req.query.range ?? "30").trim();
      if (!name) {
        res.status(400).json({ ok: false, error: "缺少 name" });
        return;
      }
      if (!RANGE_OK.has(range)) {
        res.status(400).json({ ok: false, error: "range 须为 7 | 30 | all" });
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
      const blogger = await loadBinanceCopySigBlogger(name, range);
      if (!blogger) {
        res.status(404).json({
          ok: false,
          error: `本地尚无带单员「${name}」窗口 ${range} 画像，请先同步「实时带单」`,
        });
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
        res.status(400).json({ ok: false, error: "range 须为 7 | 30 | all" });
        return;
      }
      const access = await resolveContentAccess(req, cardStore);
      const sources = clampSigSourcesForAccess(parseSigSourcesFromQuery(req), access);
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
        try {
          await ensureTelegramSigRange(cardStore, range);
        } catch (e) {
          log.warn(`Telegram 博主现算失败: ${/** @type {Error} */ (e).message}`);
        }
      }
      let hit = await loadMergedSigBlogger(name, range, sources, sigSource);
      if (!hit && wantsTg && cardStore) {
        try {
          await ensureTelegramSigRange(cardStore, range, { force: true });
          hit = await loadMergedSigBlogger(name, range, sources, sigSource);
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
      const detail = applySigBloggerAccess(hit.data, access, {
        name,
        sigSource: hit.sigSource,
        memberAccess,
      });
      if (hit.sigSource === "binance_copy") {
        try {
          const { loadCopyPnlSnapshotHistoryForLead } = await import("./binance-copy-pnl-snapshot.js");
          const snaps = await loadCopyPnlSnapshotHistoryForLead(name, 8);
          if (snaps.latest) detail.pnl_snapshots = snaps;
        } catch {
          /* optional */
        }
        Object.assign(
          detail,
          enrichCopyBloggerMissingCoins(name, /** @type {Record<string, unknown>} */ (detail)),
        );
      }
      let displayReady = enrichBloggerDetailForDisplay(
        /** @type {Record<string, unknown>} */ (detail),
      );
      const skipTimePrices = String(req.query.timePrices ?? "").toLowerCase() === "skip";
      if (!skipTimePrices) {
        try {
          displayReady = await enrichBloggerDetailTimePrices(
            /** @type {Record<string, unknown>} */ (displayReady),
            { maxRows: 80 },
          );
          displayReady = enrichBloggerDetailForDisplay(
            /** @type {Record<string, unknown>} */ (displayReady),
          );
        } catch (e) {
          log.warn(`time-prices enrich: ${/** @type {Error} */ (e).message}`);
        }
      }
      res.json({ ok: true, name, range, local: true, sigSource: hit.sigSource, ...displayReady });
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
      const bloggerDelayMs = Math.min(3000, Math.max(0, Number(req.body?.bloggerDelayMs) || 350));
      const sources = parseSigSourcesFromBody(req.body);
      /** @type {Record<string, unknown>} */
      const parts = { sources };
      if (sources.kolvip) {
        parts.kolvip = await syncKolvipSigLocal({ bloggerDelayMs, detailLimit });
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