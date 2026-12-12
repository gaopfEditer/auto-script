/**
 * Telegram 回溯 batch 回测 → /show/rank 镜像行（data/telegram-sig）。
 * 口径：方向以解析/回测为准（evalSideDefault 仅补缺方向）；开平仓时间与价成对；
 * 展示用 pnl_pct 为 1x 价格振幅，由纠正后的方向与价重算。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeBackfillDirection } from "./backfill-direction.js";
import { resolveTelegramGroupEvalWindows } from "./telegram-eval-windows.js";
import { summarizeBacktestItems } from "./telegram-backfill-market-entry.js";
import { parseKolvipSigTimeMs } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";
import {
  priceMovePnlPct,
  reconcileBloggerRowYield,
  rowSideKind,
} from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import { createLogger } from "./logger.js";
import {
  readTelegramChannelProfileByChatId,
  readTelegramChannelProfiles,
  normalizeTelegramChatIdKey,
} from "./telegram-channel-profiles.js";
import { telegramWindowKeyForSigRange } from "./kolvip-sig-sources.js";
import {
  saveTelegramSigBlogger,
  saveTelegramSigMeta,
  saveTelegramSigRank,
  TELEGRAM_SIG_RANGES,
} from "./telegram-sig-store.js";

const log = createLogger("telegram-backfill-sig");
const TELEGRAM_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../telegram");
export const TELEGRAM_BACKFILL_CACHE_DIR = path.join(TELEGRAM_DIR, ".backfill_cache");

/** @param {unknown} v */
function positive(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** @param {unknown} raw */
function parsePositiveEntryPx(raw) {
  const s = String(raw ?? "").trim();
  const m = s.match(/^([0-9][0-9,]*(?:\.[0-9]+)?)/);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * @param {Record<string, unknown>} item
 */
export function pickBacktestLiquidationProfile(item) {
  const flat = item.flat ?? item.backtest ?? item;
  if (!flat || typeof flat !== "object") return /** @type {Record<string, unknown>} */ ({});
  const profiles = flat.profiles;
  if (profiles && typeof profiles === "object") {
    const card = /** @type {Record<string, unknown>} */ (profiles).card;
    if (card && typeof card === "object") return /** @type {Record<string, unknown>} */ (card);
    const fixed = /** @type {Record<string, unknown>} */ (profiles).fixed;
    if (fixed && typeof fixed === "object") return fixed;
  }
  return /** @type {Record<string, unknown>} */ (flat);
}

/**
 * @param {Record<string, unknown>} profile
 */
function lastTpHit(profile) {
  const hits = Array.isArray(profile.tpHits) ? profile.tpHits : [];
  if (!hits.length) return null;
  let last = hits[0];
  for (const h of hits) {
    const t = Date.parse(String(h?.hitAt ?? ""));
    const lt = Date.parse(String(last?.hitAt ?? ""));
    if (Number.isFinite(t) && (!Number.isFinite(lt) || t >= lt)) last = h;
  }
  return last;
}

/**
 * @param {unknown} label
 */
export function parseLeverageFromPnlLabel(label) {
  const m = String(label ?? "").match(/@\s*(\d+(?:\.\d+)?)\s*x/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * @param {unknown} text
 */
export function parseLeverageFromSignalText(text) {
  const s = String(text ?? "");
  const m = s.match(/槓桿[：:]\s*(\d+(?:\.\d+)?)\s*x/i) || s.match(/杠杆[：:]\s*(\d+(?:\.\d+)?)\s*x/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * @param {unknown} text
 */
export function parseReportedLeveragedYieldPct(text) {
  const s = String(text ?? "");
  const m =
    s.match(/收益率[：:]\s*\+?\s*([\d.]+)/) ||
    s.match(/收益率[：:]\s*([\d.]+)\s*🛍/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/**
 * 解析方向；已有方向时绝不使用 evalSideDefault（避免 Seven-VIP 等频道全盘做空）。
 * @param {Record<string, unknown>} item
 * @param {{ evalSideDefault?: string } | null | undefined} channelProfile
 */
export function resolveTelegramBackfillItemSide(item, channelProfile) {
  const liq = pickBacktestLiquidationProfile(item);
  if (liq.isShort === true) return "空";
  if (liq.isShort === false) return "多";

  const norm =
    normalizeBackfillDirection(item.directionNorm) ||
    normalizeBackfillDirection(item.direction) ||
    normalizeBackfillDirection(
      item.cardPayload && typeof item.cardPayload === "object"
        ? /** @type {Record<string, unknown>} */ (item.cardPayload).direction
        : "",
    );
  if (norm === "long") return "多";
  if (norm === "short") return "空";

  const def = String(channelProfile?.evalSideDefault ?? "").trim().toLowerCase();
  if (def === "long") return "多";
  if (def === "short") return "空";
  return "";
}

/**
 * @param {string} iso
 */
function retagUtcAsShanghaiIfNeeded(iso, openMs, closeMs) {
  const raw = String(iso ?? "").trim();
  if (!raw || !Number.isFinite(openMs) || !Number.isFinite(closeMs) || closeMs >= openMs) {
    return raw;
  }
  if (!/(?:\+00:00|Z)$/i.test(raw)) return raw;
  const sh = raw.replace(/\+00:00$/i, "+08:00").replace(/Z$/i, "+08:00");
  const ms2 = parseKolvipSigTimeMs(sh);
  if (Number.isFinite(ms2) && closeMs >= ms2) return sh;
  return raw;
}

/**
 * 开/平仓时刻与价格成对；纠正 open 时区误标；盈亏由价与方向重算。
 * @param {Record<string, unknown>} row
 */
export function enforceTelegramSigRowTimePricePnL(row) {
  /** @type {Record<string, unknown>} */
  const next = { ...row };
  let openTime = String(next.open_time ?? next.at ?? "").trim();
  let closeTime = String(next.close_time ?? "").trim();
  let entryPx = positive(next.entry_px ?? next.entry_price);
  let exitPx = positive(next.exit_px ?? next.exit_price);

  let openMs = parseKolvipSigTimeMs(openTime);
  let closeMs = closeTime ? parseKolvipSigTimeMs(closeTime, { refMs: openMs }) : NaN;

  if (openTime && closeTime && Number.isFinite(openMs) && Number.isFinite(closeMs) && closeMs < openMs) {
    const fixedOpen = retagUtcAsShanghaiIfNeeded(openTime, openMs, closeMs);
    if (fixedOpen !== openTime) {
      openTime = fixedOpen;
      openMs = parseKolvipSigTimeMs(openTime);
      closeMs = parseKolvipSigTimeMs(closeTime, { refMs: openMs });
      next.open_time = openTime;
    }
  }

  if (Number.isFinite(closeMs) && exitPx == null) {
    next.close_time = "";
    closeMs = NaN;
  }

  if (Number.isFinite(openMs) && entryPx == null) {
    return null;
  }

  if (!Number.isFinite(closeMs)) {
    next.close_time = "";
  }

  const isDone = String(next.status ?? "") === "done" || next.settled === true;
  if (isDone && (exitPx == null || !Number.isFinite(closeMs))) {
    return null;
  }

  const side = next.side;
  const fromPrices = priceMovePnlPct({
    side,
    entry_px: entryPx,
    exit_px: exitPx,
  });

  if (fromPrices != null) {
    next.pnl_pct = fromPrices;
    if (String(next.status ?? "") === "done" || next.settled === true) {
      next.r = fromPrices;
    }
    const kind = rowSideKind(side);
    if (kind !== "unknown") {
      const levRaw = Number(next.pnl_pct_leveraged);
      if (Number.isFinite(levRaw) && levRaw !== 0) {
        const sign = fromPrices >= 0 ? 1 : -1;
        if (Math.sign(levRaw) !== sign) {
          next.pnl_pct_leveraged = Math.abs(levRaw) * sign;
        }
      }
    }
    next.yield_basis = "price_move_1x";
  }

  if (fromPrices != null && String(next.outcome ?? "") === "pending") {
    if (fromPrices > 0.02) next.outcome = "take_profit";
    else if (fromPrices < -0.02) next.outcome = "stop_loss";
  }

  return reconcileBloggerRowYield(next);
}

/**
 * @param {Record<string, unknown>} item
 * @param {{ evalSideDefault?: string, chatId?: string, name?: string }} [channelProfile]
 * @param {{ cacheLabel?: string }} [opts]
 */
export function backtestItemToTelegramSigHistoryRow(item, channelProfile, opts = {}) {
  if (!item || typeof item !== "object") return null;
  if (item.backtestInvalid) return null;
  const liq = pickBacktestLiquidationProfile(item);
  const preview = String(item.preview ?? item.body ?? "").trim();
  const digest = String(item.digest ?? "").trim();
  const sym = String(item.symbol ?? liq.symbol ?? "")
    .replace(/USDT.*$/i, "")
    .trim();

  const side = resolveTelegramBackfillItemSide(item, channelProfile);
  const entered = Boolean(item.entered ?? liq.entered);
  const outcome = String(item.outcome ?? liq.outcome ?? "pending");
  const done = entered && (outcome === "take_profit" || outcome === "stop_loss");

  let entryPx =
    positive(liq.entryPriceUsed ?? item.entryPriceUsed) ??
    parsePositiveEntryPx(item.entry);
  const tpLast = lastTpHit(liq);
  let exitPx = positive(liq.settlementPrice);
  if (!exitPx && liq.slHitAt) {
    exitPx = positive(liq.slPrice ?? liq.progress?.slPrice);
  }
  if (!exitPx && tpLast?.price != null) {
    exitPx = positive(tpLast.price);
  }

  const openTimeRaw = String(liq.entryHitAt ?? item.signalAt ?? item.at ?? "").trim();
  const closeTimeRaw = done && exitPx != null
    ? String(liq.settlementAt ?? liq.slHitAt ?? tpLast?.hitAt ?? "").trim()
    : "";

  if (!entered || !side) return null;
  if (!openTimeRaw || entryPx == null) return null;
  if (done && (exitPx == null || !closeTimeRaw)) return null;

  const leverage =
    positive(liq.leverage) ??
    parseLeverageFromPnlLabel(item.pnlLabel ?? liq.pnlLabel) ??
    parseLeverageFromSignalText(preview) ??
    1;
  const levPnl = Number(item.pnlPct ?? liq.pnlPct);
  const reportedLev = parseReportedLeveragedYieldPct(preview);

  /** @type {Record<string, unknown>} */
  const row = {
    id: digest || String(item.id ?? ""),
    coin: sym || "–",
    symbol: sym || "–",
    side,
    status: done ? "done" : entered ? "open" : "signal",
    outcome,
    settled: done,
    open_time: openTimeRaw,
    close_time: done ? closeTimeRaw : "",
    at: String(item.signalAt ?? item.at ?? openTimeRaw),
    entry_px: entryPx,
    exit_px: done ? exitPx : null,
    text: preview.slice(0, 400),
    source: opts.cacheLabel ? `backfill-cache/${opts.cacheLabel}` : "backfill-cache",
    pnl_pct_leveraged: null,
    yield_basis: "price_move_1x",
    r: null,
    pnl_pct: null,
  };

  if (Number.isFinite(levPnl)) {
    row.pnl_pct_leveraged = levPnl;
  } else if (reportedLev != null) {
    row.pnl_pct_leveraged = reportedLev;
  }

  const finalized = enforceTelegramSigRowTimePricePnL(row);
  return finalized;
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {number} fromMs
 * @param {number} toMs
 */
export function filterSigRowsByWindow(rows, fromMs, toMs) {
  const list = Array.isArray(rows) ? rows : [];
  return list.filter((r) => {
    const ms = parseKolvipSigTimeMs(r.open_time ?? r.at);
    if (!Number.isFinite(ms)) return false;
    if (fromMs > 0 && ms < fromMs) return false;
    if (Number.isFinite(toMs) && ms > toMs) return false;
    return true;
  });
}

/**
 * @param {Record<string, unknown>} group
 * @param {{ name?: string, chatId?: string, evalSideDefault?: string }} channelProfile
 * @param {{ cacheLabel?: string, fromMs?: number, toMs?: number }} opts
 */
export function buildTelegramBackfillSigBloggerPayload(group, channelProfile, opts = {}) {
  const items = Array.isArray(group.backtestItems) ? group.backtestItems : [];
  const name = String(channelProfile?.name ?? group.name ?? "").trim() || "Telegram";
  /** @type {Array<Record<string, unknown>>} */
  const history = [];
  for (const it of items) {
    const row = backtestItemToTelegramSigHistoryRow(
      /** @type {Record<string, unknown>} */ (it),
      channelProfile,
      { cacheLabel: opts.cacheLabel },
    );
    if (row) history.push(row);
  }
  const windowed = filterSigRowsByWindow(
    history,
    Number(opts.fromMs) || 0,
    Number(opts.toMs) || Date.now(),
  );
  const decided = windowed.filter((h) => h.status === "done");
  const open = windowed.filter((h) => h.status === "open");
  const stats = summarizeBacktestItems(
    items.filter((it) => {
      const id = String(/** @type {Record<string, unknown>} */ (it).digest ?? "");
      return windowed.some((w) => String(w.id) === id);
    }),
  );
  const wins = decided.filter((h) => (Number(h.pnl_pct) || 0) > 0.01).length;
  const losses = decided.filter((h) => (Number(h.pnl_pct) || 0) < -0.01).length;
  const count = decided.length;
  const sumPct = decided.reduce((s, h) => s + (Number(h.pnl_pct) || 0), 0);
  const winRate = count ? Math.round((wins / count) * 1000) / 10 : stats.winRate != null ? stats.winRate * 100 : 0;
  return {
    stat: {
      count,
      wins,
      losses,
      win_rate: winRate,
      r: Math.round(sumPct * 100) / 100,
      pl: `${Math.round(sumPct * 10) / 10}%`,
      sourceTag: "Telegram",
      name,
    },
    history: decided.sort(
      (a, b) =>
        (parseKolvipSigTimeMs(b.open_time ?? b.at) || 0) -
        (parseKolvipSigTimeMs(a.open_time ?? a.at) || 0),
    ),
    open,
    channelId: channelProfile?.chatId ?? group.chatId,
  };
}

/**
 * @param {Record<string, unknown>} payload
 * @param {{ period?: string, cacheFile?: string, chatIds?: string[], favoriteOnly?: boolean }} [opts]
 */
export async function publishTelegramBackfillSig(payload, opts = {}) {
  if (!payload || typeof payload !== "object") {
    throw new Error("无效的 backfill payload");
  }
  const period = String(opts.period ?? payload.period ?? "month2").trim();
  const cacheLabel = period;
  const favoriteOnly = opts.favoriteOnly !== false;
  const groups = Array.isArray(payload.groups) ? payload.groups : [];
  const windows = resolveTelegramGroupEvalWindows();
  /** @type {Array<Record<string, unknown>>} */
  const rankRows = [];
  let bloggersDone = 0;

  for (const g of groups) {
    if (!g || typeof g !== "object") continue;
    const chatId = normalizeTelegramChatIdKey(String(g.chatId ?? ""));
    if (!chatId) continue;
    if (opts.chatIds?.length && !opts.chatIds.some((id) => normalizeTelegramChatIdKey(id) === chatId)) {
      continue;
    }
    const profile = readTelegramChannelProfileByChatId(chatId);
    const name = String(profile?.name ?? g.name ?? chatId).trim();
    if (favoriteOnly && !profile?.favorite) continue;
    if (!Array.isArray(g.backtestItems) || !g.backtestItems.length) continue;

    const channelMeta = {
      chatId,
      name,
      evalSideDefault: profile?.evalSideDefault ?? "",
    };

    for (const range of TELEGRAM_SIG_RANGES) {
      const winKey = telegramWindowKeyForSigRange(range);
      const win = windows[/** @type {"month"|"week"|"all"} */ (winKey)];
      if (!win) continue;
      const blogger = buildTelegramBackfillSigBloggerPayload(
        /** @type {Record<string, unknown>} */ (g),
        channelMeta,
        {
          cacheLabel,
          fromMs: win.allTime ? 0 : win.fromMs,
          toMs: win.toMs,
        },
      );
      await saveTelegramSigBlogger(name, range, blogger);
    }
    bloggersDone += 1;

    const monthPayload = buildTelegramBackfillSigBloggerPayload(
      /** @type {Record<string, unknown>} */ (g),
      channelMeta,
      { cacheLabel, fromMs: windows.month.fromMs, toMs: windows.month.toMs },
    );
    const decided = monthPayload.history.length;
    rankRows.push({
      name,
      chatId,
      sigSource: "telegram",
      sourceTag: "Telegram",
      count: decided,
      win_rate: monthPayload.stat.win_rate,
      r: monthPayload.stat.r,
      pl: monthPayload.stat.pl,
      ranked: decided >= 5,
    });
  }

  rankRows.sort((a, b) => (Number(b.r) || 0) - (Number(a.r) || 0));
  for (const range of TELEGRAM_SIG_RANGES) {
    const winKey = telegramWindowKeyForSigRange(range);
    const win = windows[/** @type {"month"|"week"|"all"} */ (winKey)];
    const list = rankRows.map((r) => {
      const g = groups.find(
        (gg) => normalizeTelegramChatIdKey(String(gg?.chatId)) === normalizeTelegramChatIdKey(String(r.chatId)),
      );
      if (!g) return r;
      const profile = readTelegramChannelProfileByChatId(String(r.chatId));
      const blogger = buildTelegramBackfillSigBloggerPayload(
        /** @type {Record<string, unknown>} */ (g),
        {
          chatId: String(r.chatId),
          name: String(r.name),
          evalSideDefault: profile?.evalSideDefault ?? "",
        },
        {
          cacheLabel,
          fromMs: win.allTime ? 0 : win.fromMs,
          toMs: win.toMs,
        },
      );
      return {
        ...r,
        count: blogger.stat.count,
        win_rate: blogger.stat.win_rate,
        r: blogger.stat.r,
        pl: blogger.stat.pl,
        ranked: Number(blogger.stat.count) >= 5,
      };
    });
    await saveTelegramSigRank(range, {
      list,
      open: 0,
      min_count: 5,
      source: `backfill-cache/${cacheLabel}`,
      channelCount: list.length,
    });
  }

  await saveTelegramSigMeta({
    source: `telegram backfill → sig (${cacheLabel})`,
    lastBackfillPublishAt: new Date().toISOString(),
    backfillPeriod: period,
    backfillFile: opts.cacheFile ?? null,
    bloggersDone,
  });

  log.info(`Telegram 回溯已发布 sig · 频道 ${bloggersDone} · period=${period}`);
  return { ok: true, bloggersDone, period, rankRows: rankRows.length };
}

/**
 * @param {string} filePath
 * @param {Parameters<typeof publishTelegramBackfillSig>[1]} [opts]
 */
export async function publishTelegramBackfillSigFile(filePath, opts = {}) {
  const p = path.resolve(filePath);
  if (!fs.existsSync(p)) throw new Error(`文件不存在: ${p}`);
  const payload = JSON.parse(fs.readFileSync(p, "utf8"));
  return publishTelegramBackfillSig(payload, { ...opts, cacheFile: p });
}

/**
 * 列出 channel_profiles 中 favorite 且回溯 payload 含 backtestItems 的群。
 * @param {Record<string, unknown>} payload
 */
export function listPublishableBackfillGroups(payload) {
  const groups = Array.isArray(payload?.groups) ? payload.groups : [];
  const { channels } = readTelegramChannelProfiles();
  /** @type {Array<{ chatId: string, name: string }>} */
  const out = [];
  for (const g of groups) {
    const chatId = normalizeTelegramChatIdKey(String(g?.chatId ?? ""));
    if (!chatId || !Array.isArray(g.backtestItems) || !g.backtestItems.length) continue;
    const profile = readTelegramChannelProfileByChatId(chatId);
    if (!profile?.favorite) continue;
    out.push({ chatId, name: profile.name });
  }
  for (const ch of channels) {
    if (out.some((o) => o.chatId === ch.chatId)) continue;
    const profile = readTelegramChannelProfileByChatId(ch.chatId);
    if (!profile?.favorite) continue;
  }
  return out;
}