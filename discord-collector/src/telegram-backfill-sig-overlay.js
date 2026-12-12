/**
 * Telegram 回溯 batch 回测 → /show/rank 镜像行（data/telegram-sig）。
 * 口径：方向以解析/回测为准（evalSideDefault 仅补缺方向）；开平仓时间与价成对；
 * 展示用 pnl_pct 为 1x 价格振幅，由纠正后的方向与价重算。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MS_HOUR,
  computeSignalBacktestOffsetMs,
  isTelegramCloseNoticeText,
  resolveInstantOnMessageTimeline,
  tryAlignCloseMsToOpenTimeline,
} from "./telegram-backfill-timeline.js";
import { attachMessageTextsToBacktestItems } from "./telegram-backfill-message-resolver.js";
import {
  entryMatchesTpLevelInMessage,
  isCloseNoticeMessage,
  isPlanStyleOpenMessage,
  isPrimaryOpenMessage,
  looksLikeSyntheticPercentBucket,
  parseSymbolFromTelegramMessage,
} from "./telegram-sig-message-classify.js";
import {
  fetchMessageTimeMarketPx,
  prefetchMessagePricesForBacktestItems,
  readCachedMessagePrice,
} from "./telegram-sig-message-price.js";
import { resolveTelegramSigSideLabel } from "./telegram-sig-side.js";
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
 * @param {Record<string, unknown>} item
 * @param {{ evalSideDefault?: string } | null | undefined} channelProfile
 * @param {{ inheritedSide?: string; preferCloseNotice?: boolean }} [ctx]
 */
/**
 * @param {Record<string, unknown>} item
 * @param {unknown} messageText
 */
export function resolveBacktestItemSymbol(item, messageText) {
  const fromMsg = parseSymbolFromTelegramMessage(messageText);
  if (fromMsg) return fromMsg;
  const liq = pickBacktestLiquidationProfile(item);
  return String(item.symbol ?? liq.symbol ?? "")
    .replace(/USDT.*$/i, "")
    .trim()
    .toUpperCase();
}

export function resolveTelegramBackfillItemSide(item, channelProfile, ctx = {}) {
  const liq = pickBacktestLiquidationProfile(item);
  const preview = item.messageText ?? item.preview ?? item.body ?? "";
  return resolveTelegramSigSideLabel({
    direction: item.direction,
    directionNorm: item.directionNorm,
    isShort: liq.isShort === true ? true : liq.isShort === false ? false : undefined,
    inheritedSide: ctx.inheritedSide,
    evalSideDefault: channelProfile?.evalSideDefault,
    preview: ctx.preview ?? preview,
    preferCloseNotice: ctx.preferCloseNotice,
  });
}

/**
 * @param {Record<string, unknown>} item
 * @param {unknown} messageText
 */
export function itemKeptDespiteBacktestInvalid(item, messageText) {
  if (!item?.backtestInvalid) return true;
  const sym = resolveBacktestItemSymbol(item, messageText);
  if (isCloseNoticeMessage(messageText)) return Boolean(parseSymbolFromTelegramMessage(messageText) || sym);
  return isPrimaryOpenMessage(messageText, sym);
}

/**
 * 平仓价：优先结算价与消息时刻市价，不用止盈挂单目标价充 exit。
 * @param {Record<string, unknown>} liq
 * @param {Record<string, unknown>} item
 * @param {{ closeSignalAt?: string; closeIso?: string; messageExitPx?: number|null }} ctx
 */
export function recoverBacktestExitPrice(liq, item, ctx = {}) {
  const signalAt = String(item.signalAt ?? item.at ?? "");
  const offsetMs = computeSignalBacktestOffsetMs(signalAt, liq.entryHitAt ?? signalAt);
  const closeIso =
    String(ctx.closeIso ?? "").trim() ||
    resolveInstantOnMessageTimeline(
      signalAt,
      liq.settlementAt ?? liq.slHitAt ?? lastTpHit(liq)?.hitAt ?? "",
      offsetMs,
      liq.entryHitAt ?? signalAt,
    );
  const settlementPx = positive(liq.settlementPrice);
  const settlementRaw = String(liq.settlementAt ?? "").trim();
  const entryRef = positive(liq.entryPriceUsed);
  if (settlementPx != null && !looksLikeSyntheticPercentBucket(entryRef, settlementPx)) {
    if (settlementRaw && closeIso) {
      const stMs = parseKolvipSigTimeMs(settlementRaw);
      const clMs = parseKolvipSigTimeMs(closeIso);
      if (Number.isFinite(stMs) && Number.isFinite(clMs) && Math.abs(stMs - clMs) < 15 * 60_000) {
        return settlementPx;
      }
    }
    const openMs = parseKolvipSigTimeMs(ctx.closeSignalAt ?? signalAt);
    const stMs = parseKolvipSigTimeMs(settlementRaw || closeIso);
    if (Number.isFinite(openMs) && Number.isFinite(stMs) && stMs >= openMs - 2 * MS_HOUR) {
      return settlementPx;
    }
  }
  if (positive(ctx.messageExitPx) != null) return positive(ctx.messageExitPx);
  if (liq.slHitAt) {
    const px = positive(liq.slPrice ?? liq.progress?.slPrice);
    if (px != null) return px;
  }
  const periodicMark = liq.periodicMark;
  if (periodicMark && typeof periodicMark === "object") {
    const px = positive(/** @type {Record<string, unknown>} */ (periodicMark).price);
    if (px != null) return px;
  }
  const periodic = Array.isArray(liq.periodicSettlements) ? liq.periodicSettlements : [];
  if (periodic.length) {
    const last = periodic[periodic.length - 1];
    const px = positive(last?.price);
    if (px != null) return px;
  }
  return positive(liq.progress?.lastPrice);
}

/**
 * @param {Record<string, unknown>} item
 * @param {Record<string, unknown>} liq
 */
function itemLooksSettled(item, liq, exitPx) {
  if (!Boolean(item.entered ?? liq.entered)) return false;
  if (exitPx == null) return false;
  const out = String(item.outcome ?? liq.outcome ?? "");
  if (out === "take_profit" || out === "stop_loss") return true;
  const cardOut = String(liq.outcome ?? "");
  if (cardOut === "take_profit" || cardOut === "stop_loss") return true;
  const mt = item.messageText ?? item.preview ?? item.body;
  if (isTelegramCloseNoticeText(mt) && exitPx != null) return true;
  return Boolean(liq.settlementAt || liq.slHitAt || lastTpHit(liq));
}

/**
 * 开/平仓时刻与价格成对；纠正 open 时区误标；盈亏由价与方向重算。
 * @param {Record<string, unknown>} row
 */
export function enforceTelegramSigRowTimePricePnL(row) {
  /** @type {Record<string, unknown>} */
  const next = { ...row };
  const openTime = String(next.open_time ?? next.at ?? "").trim();
  let closeTime = String(next.close_time ?? "").trim();
  const entryPx = positive(next.entry_px ?? next.entry_price);
  let exitPx = positive(next.exit_px ?? next.exit_price);

  const openMs = parseKolvipSigTimeMs(openTime);
  let closeMs = closeTime ? parseKolvipSigTimeMs(closeTime, { refMs: openMs }) : NaN;

  const offsetMs = Number(next._backtest_offset_ms) > 0 ? Number(next._backtest_offset_ms) : 0;
  const refSignal = String(next.at ?? openTime).trim();
  const entryHitAt = String(next._backtest_entry_hit_at ?? "").trim() || refSignal;
  if (
    closeTime &&
    Number.isFinite(closeMs) &&
    Number.isFinite(openMs) &&
    closeMs < openMs - 60_000 &&
    offsetMs > 0
  ) {
    const shifted = resolveInstantOnMessageTimeline(refSignal, closeTime, offsetMs, entryHitAt);
    const shiftedMs = parseKolvipSigTimeMs(shifted, { refMs: openMs });
    if (Number.isFinite(shiftedMs) && shiftedMs >= openMs - 60_000) {
      closeTime = shifted;
      closeMs = shiftedMs;
      next.close_time = closeTime;
    }
  }

  if (Number.isFinite(openMs) && entryPx == null) {
    return null;
  }

  const isDone = String(next.status ?? "") === "done" || next.settled === true;
  if (isDone && exitPx == null) {
    return null;
  }
  if (isDone && exitPx != null && !Number.isFinite(closeMs)) {
    closeTime = openTime;
    closeMs = openMs;
    next.close_time = closeTime;
  }
  if (isDone && Number.isFinite(closeMs) && Number.isFinite(openMs) && closeMs < openMs - 60_000) {
    if (exitPx != null) {
      const aligned = tryAlignCloseMsToOpenTimeline(openMs, closeMs);
      if (aligned >= openMs - 60_000) {
        closeTime = new Date(aligned).toISOString();
        closeMs = aligned;
        next.close_time = closeTime;
      } else {
        return null;
      }
    } else {
      return null;
    }
  }
  if (!isDone) {
    next.close_time = "";
    next.exit_px = null;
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

  delete next._backtest_offset_ms;
  delete next._backtest_entry_hit_at;
  next.side_locked = true;
  return reconcileBloggerRowYield(next);
}

/**
 * @typedef {{
 *   signalAt: string,
 *   symbol: string,
 *   entryPx: number,
 *   side: string,
 *   digest: string,
 *   offsetMs: number,
 *   openMs: number,
 *   fullyClosed?: boolean,
 *   closedAtMs?: number,
 * }} TelegramOpenLeg
 */

/**
 * @param {Record<string, unknown>} item
 * @param {Record<string, unknown>} liq
 * @param {unknown} messageText
 * @param {unknown} sym
 */
function effectiveBacktestEntered(item, liq, messageText, sym) {
  if (Boolean(item.entered ?? liq.entered)) return true;
  return isPrimaryOpenMessage(messageText, sym);
}

/**
 * @param {Map<string, TelegramOpenLeg[]>} openLegsBySym
 * @param {string} sym
 * @param {string} side
 * @param {number} signalMs
 */
function hasRecentSameSideOpen(openLegsBySym, sym, side, signalMs) {
  const legs = openLegsBySym.get(sym) || [];
  for (let i = legs.length - 1; i >= 0; i--) {
    const leg = legs[i];
    if (leg.side !== side) continue;
    const oms = leg.openMs;
    if (!Number.isFinite(oms)) continue;
    if (signalMs >= oms && signalMs - oms <= 6 * MS_HOUR) return true;
  }
  return false;
}

/**
 * @param {Map<string, TelegramOpenLeg[]>} openLegsBySym
 * @param {string} sym
 * @param {number} closeMs
 */
function findOpenLegForClose(openLegsBySym, sym, closeMs) {
  const legs = openLegsBySym.get(sym) || [];
  let best = null;
  let bestMs = -1;
  for (const leg of legs) {
    if (leg.fullyClosed) continue;
    const oms = leg.openMs;
    if (!Number.isFinite(oms) || oms > closeMs) continue;
    if (oms > bestMs) {
      bestMs = oms;
      best = leg;
    }
  }
  return best;
}

/**
 * @param {string} sym
 * @param {unknown} openTimeRaw
 * @param {Record<string, unknown>} liq
 * @param {Record<string, unknown>} item
 * @param {unknown} messageText
 * @param {Map<string, number>} cache
 * @param {boolean} skipNetwork
 */
async function resolveRowEntryPx(sym, openTimeRaw, liq, item, messageText, cache, skipNetwork) {
  let px = readCachedMessagePrice(cache, sym, openTimeRaw);
  if (px == null && !skipNetwork) {
    px = await fetchMessageTimeMarketPx(sym, openTimeRaw, cache);
  }
  if (px != null) return px;
  const used = positive(liq.entryPriceUsed ?? item.entryPriceUsed) ?? parsePositiveEntryPx(item.entry);
  if (used == null) return null;
  if (entryMatchesTpLevelInMessage(used, messageText)) return null;
  if (looksLikeSyntheticPercentBucket(used, liq.settlementPrice)) return null;
  return used;
}

/**
 * @param {string} sym
 * @param {unknown} at
 * @param {Record<string, unknown>} liq
 * @param {Record<string, unknown>} item
 * @param {number|null} entryPx
 * @param {Map<string, number>} cache
 * @param {boolean} skipNetwork
 */
async function resolveRowExitPx(sym, at, liq, item, entryPx, cache, skipNetwork, opts = {}) {
  let px = readCachedMessagePrice(cache, sym, at);
  if (px == null && !skipNetwork) {
    px = await fetchMessageTimeMarketPx(sym, at, cache);
  }
  if (px != null) return px;
  if (opts.allowBacktestRecovery === true) {
    const raw = recoverBacktestExitPrice(liq, item, {
      closeSignalAt: at,
      closeIso: String(at),
      messageExitPx: null,
    });
    if (raw != null && entryPx != null && looksLikeSyntheticPercentBucket(entryPx, raw)) return null;
    return raw;
  }
  return null;
}

/**
 * @param {Record<string, unknown>} liq
 * @param {Record<string, unknown>} item
 * @param {string} signalAt
 * @param {number} offsetMs
 * @param {string} entryHitAt
 */
function resolveBacktestSettlementCloseIso(liq, item, signalAt, offsetMs, entryHitAt) {
  const out = String(item.outcome ?? liq.outcome ?? "").toLowerCase();
  if (out !== "stop_loss" && out !== "take_profit") return "";
  const settlementRaw = String(liq.settlementAt ?? liq.slHitAt ?? "").trim();
  if (!settlementRaw) return "";
  return resolveInstantOnMessageTimeline(signalAt, settlementRaw, offsetMs, entryHitAt);
}

function closeMessageFullyClosesLeg(messageText) {
  const t = String(messageText ?? "");
  return /TP\s*3|止损平仓|止損平倉|止损平倉|SL\s*觸|全部平仓|全部平倉/i.test(t);
}

/**
 * @param {Record<string, unknown>} item
 * @param {TelegramOpenLeg|null|undefined} openLeg
 * @param {{ evalSideDefault?: string } | null | undefined} channelProfile
 * @param {{ cacheLabel?: string, priceCache?: Map<string, number>, skipNetwork?: boolean }} opts
 * @param {{ openLeg?: TelegramOpenLeg, exitPx?: number|null, closeTime?: string, forceDone?: boolean }} pairing
 */
export async function backtestItemToTelegramSigHistoryRow(
  item,
  channelProfile,
  opts = {},
  pairing = {},
) {
  if (!item || typeof item !== "object") return null;

  const liq = pickBacktestLiquidationProfile(item);
  const messageText = String(item.messageText ?? item.preview ?? item.body ?? "").trim();
  if (!itemKeptDespiteBacktestInvalid(item, messageText)) return null;

  const digest = String(item.digest ?? "").trim();
  const sym = resolveBacktestItemSymbol(item, messageText);
  const signalAt = String(item.signalAt ?? item.at ?? "").trim();
  const cache = opts.priceCache instanceof Map ? opts.priceCache : new Map();
  const skipNetwork = opts.skipNetwork === true;

  const openLeg = pairing.openLeg ?? null;
  const priceSym = String(openLeg?.symbol ?? sym).toUpperCase();
  const closeNotice = isCloseNoticeMessage(messageText);
  const inheritedSide = openLeg?.side;

  const side = resolveTelegramBackfillItemSide(item, channelProfile, {
    inheritedSide,
    preferCloseNotice: closeNotice && Boolean(inheritedSide),
    preview: messageText,
  });
  const entered = effectiveBacktestEntered(item, liq, messageText, sym);

  const entryHitAt = String(liq.entryHitAt ?? signalAt).trim();
  const offsetMs =
    openLeg?.offsetMs ?? computeSignalBacktestOffsetMs(signalAt, entryHitAt);

  const openTimeRaw = openLeg?.signalAt || signalAt;

  let entryPx =
    openLeg?.entryPx ??
    (await resolveRowEntryPx(priceSym, openTimeRaw, liq, item, messageText, cache, skipNetwork));

  let closeTimeRaw = String(pairing.closeTime ?? "").trim();
  let done = pairing.forceDone === true;
  let exitPx = positive(pairing.exitPx);

  if (openLeg) {
    closeTimeRaw = signalAt;
    done = true;
    if (exitPx == null) {
      exitPx = await resolveRowExitPx(priceSym, signalAt, liq, item, entryPx, cache, skipNetwork);
    }
  } else if (closeNotice) {
    return null;
  } else if (isPrimaryOpenMessage(messageText, sym)) {
    done = false;
    closeTimeRaw = "";
    exitPx = null;
    const settleIso = resolveBacktestSettlementCloseIso(liq, item, signalAt, offsetMs, entryHitAt);
    if (settleIso) {
      const openMs = parseKolvipSigTimeMs(signalAt);
      const closeMs = parseKolvipSigTimeMs(settleIso);
      if (Number.isFinite(openMs) && Number.isFinite(closeMs) && closeMs >= openMs - 60_000) {
        const exitCandidate = await resolveRowExitPx(
          priceSym,
          settleIso,
          liq,
          item,
          entryPx,
          cache,
          skipNetwork,
          { allowBacktestRecovery: true },
        );
        if (exitCandidate != null) {
          done = true;
          closeTimeRaw = settleIso;
          exitPx = exitCandidate;
        }
      }
    }
  } else {
    return null;
  }

  if (!entered) return null;
  if (!side) return null;
  if (!openTimeRaw || entryPx == null) return null;

  const levPnl = Number(item.pnlPct ?? liq.pnlPct);
  const reportedLev = parseReportedLeveragedYieldPct(messageText);

  const rowId =
    openLeg && closeNotice ? `${openLeg.digest || "open"}-${digest || signalAt}` : digest || String(item.id ?? "");

  /** @type {Record<string, unknown>} */
  const row = {
    id: rowId,
    coin: priceSym || sym || "–",
    symbol: priceSym || sym || "–",
    side,
    side_locked: true,
    status: done ? "done" : "open",
    outcome: done
      ? String(item.outcome ?? liq.outcome ?? "take_profit")
      : "pending",
    settled: done,
    open_time: openTimeRaw,
    close_time: done ? closeTimeRaw : "",
    at: signalAt || openTimeRaw,
    entry_px: entryPx,
    exit_px: done ? exitPx : null,
    text: messageText.slice(0, 400),
    source: opts.cacheLabel ? `backfill-cache/${opts.cacheLabel}` : "backfill-cache",
    pnl_pct_leveraged: Number.isFinite(levPnl) ? levPnl : reportedLev,
    yield_basis: "price_move_1x",
    r: null,
    pnl_pct: null,
    _backtest_offset_ms: offsetMs,
    _backtest_entry_hit_at: entryHitAt,
  };

  return enforceTelegramSigRowTimePricePnL(row);
}

/**
 * @param {Array<Record<string, unknown>>} items
 * @param {{ evalSideDefault?: string } | null | undefined} channelProfile
 * @param {{ cacheLabel?: string, priceCache?: Map<string, number>, skipNetwork?: boolean }} [opts]
 */
export async function buildRowsFromBacktestItems(items, channelProfile, opts = {}) {
  const chatId = String(channelProfile?.chatId ?? opts.chatId ?? "").trim();
  attachMessageTextsToBacktestItems(Array.isArray(items) ? items : [], chatId);

  /** @type {Map<string, number>} */
  const cache = opts.priceCache instanceof Map ? opts.priceCache : new Map();
  const net = opts.skipNetwork !== true;
  if (net) {
    await prefetchMessagePricesForBacktestItems(items, cache);
  }
  const rowOpts = { ...opts, priceCache: cache, skipNetwork: !net };

  const list = (Array.isArray(items) ? items : [])
    .filter((it) => it && typeof it === "object")
    .sort(
      (a, b) =>
        (parseKolvipSigTimeMs(a.signalAt ?? a.at) || 0) -
        (parseKolvipSigTimeMs(b.signalAt ?? b.at) || 0),
    );

  /** @type {Map<string, TelegramOpenLeg[]>} */
  const openLegsBySym = new Map();
  /** @type {Array<Record<string, unknown>>} */
  const rows = [];
  /** @type {Set<string>} */
  const fullyClosedOpenDigests = new Set();

  for (const item of list) {
    const liq = pickBacktestLiquidationProfile(item);
    const messageText = String(item.messageText ?? item.preview ?? item.body ?? "").trim();
    if (!itemKeptDespiteBacktestInvalid(item, messageText)) continue;
    const sym = resolveBacktestItemSymbol(item, messageText);
    const signalAt = String(item.signalAt ?? item.at ?? "").trim();
    const signalMs = parseKolvipSigTimeMs(signalAt);

    if (isCloseNoticeMessage(messageText)) {
      const closeSym = parseSymbolFromTelegramMessage(messageText) || sym;
      if (!closeSym || !Number.isFinite(signalMs)) continue;
      const leg = findOpenLegForClose(openLegsBySym, closeSym, signalMs);
      if (!leg) continue;
      const paired = await backtestItemToTelegramSigHistoryRow(item, channelProfile, rowOpts, {
        openLeg: leg,
      });
      if (paired) {
        rows.push(paired);
        if (closeMessageFullyClosesLeg(messageText)) {
          leg.fullyClosed = true;
          leg.closedAtMs = signalMs;
          if (leg.digest) fullyClosedOpenDigests.add(leg.digest);
        }
      }
      continue;
    }

    if (!isPrimaryOpenMessage(messageText, sym)) continue;
    if (!effectiveBacktestEntered(item, liq, messageText, sym)) continue;

    const side = resolveTelegramBackfillItemSide(item, channelProfile, {
      preview: messageText,
    });
    const tradeSym = parseSymbolFromTelegramMessage(messageText) || sym;
    if (isPlanStyleOpenMessage(messageText) && hasRecentSameSideOpen(openLegsBySym, tradeSym, side, signalMs)) {
      continue;
    }

    const row = await backtestItemToTelegramSigHistoryRow(item, channelProfile, rowOpts);
    if (!row) continue;

    const entryPx = positive(row.entry_px);
    const rowSide = String(row.side ?? "");
    const offsetMs = computeSignalBacktestOffsetMs(signalAt, liq.entryHitAt ?? signalAt);
    const openDigest = String(item.digest ?? row.id ?? "");
    if (tradeSym && signalAt && entryPx != null && rowSide) {
      const leg = {
        signalAt,
        symbol: tradeSym,
        entryPx,
        side: rowSide,
        digest: openDigest,
        offsetMs,
        openMs: signalMs,
        fullyClosed: false,
      };
      const bucket = openLegsBySym.get(tradeSym) || [];
      bucket.push(leg);
      openLegsBySym.set(tradeSym, bucket);
    }
    rows.push(row);
    if (String(row.status ?? "") === "done" && openDigest) {
      fullyClosedOpenDigests.add(openDigest);
    }
  }

  return rows.filter((r) => {
    if (String(r.status ?? "") !== "open") return true;
    const id = String(r.id ?? "");
    return !fullyClosedOpenDigests.has(id);
  });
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
export async function buildTelegramBackfillSigBloggerPayload(group, channelProfile, opts = {}) {
  const items = Array.isArray(group.backtestItems) ? group.backtestItems : [];
  const name = String(channelProfile?.name ?? group.name ?? "").trim() || "Telegram";
  const mapped = await buildRowsFromBacktestItems(items, channelProfile, {
    cacheLabel: opts.cacheLabel,
    priceCache: opts.priceCache,
    skipNetwork: opts.skipNetwork,
  });
  const windowed = filterSigRowsByWindow(
    mapped,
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
    /** @type {Map<string, number>} */
    const priceCache = new Map();

    for (const range of TELEGRAM_SIG_RANGES) {
      const winKey = telegramWindowKeyForSigRange(range);
      const win = windows[/** @type {"month"|"week"|"all"} */ (winKey)];
      if (!win) continue;
      const blogger = await buildTelegramBackfillSigBloggerPayload(
        /** @type {Record<string, unknown>} */ (g),
        channelMeta,
        {
          cacheLabel,
          fromMs: win.allTime ? 0 : win.fromMs,
          toMs: win.toMs,
          priceCache,
        },
      );
      await saveTelegramSigBlogger(name, range, blogger);
    }
    bloggersDone += 1;

    const monthPayload = await buildTelegramBackfillSigBloggerPayload(
      /** @type {Record<string, unknown>} */ (g),
      channelMeta,
      { cacheLabel, fromMs: windows.month.fromMs, toMs: windows.month.toMs, priceCache },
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
    /** @type {Array<Record<string, unknown>>} */
    const list = [];
    for (const r of rankRows) {
      const g = groups.find(
        (gg) => normalizeTelegramChatIdKey(String(gg?.chatId)) === normalizeTelegramChatIdKey(String(r.chatId)),
      );
      if (!g) {
        list.push(r);
        continue;
      }
      const profile = readTelegramChannelProfileByChatId(String(r.chatId));
      const blogger = await buildTelegramBackfillSigBloggerPayload(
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
      list.push({
        ...r,
        count: blogger.stat.count,
        win_rate: blogger.stat.win_rate,
        r: blogger.stat.r,
        pl: blogger.stat.pl,
        ranked: Number(blogger.stat.count) >= 5,
      });
    }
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