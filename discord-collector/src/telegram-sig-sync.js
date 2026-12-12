/**
 * 从本地卡片库聚合 Telegram 频道胜率（channel_profiles + /eval 口径）。
 */
import { archiveCardToClient } from "./card-archive-service.js";
import {
  aggregateMetrics,
  buildEvalCardListItems,
  classifyCardEval,
  resolveTelegramGroupEvalWindows,
} from "./card-eval-api.js";
import {
  isCardEnteredForEval,
  isSignalCardActiveClient,
  resolveCardEvalOutcome,
} from "./card-eval-outcome.js";
import { parseProgressJson } from "./card-level-progress.js";
import { normalizeExecution } from "./discord-signal-execution.js";
import { createLogger } from "./logger.js";
import {
  normalizeTelegramChatIdKey,
  readTelegramChannelProfiles,
  telegramChatIdsMatch,
} from "./telegram-channel-profiles.js";
import { telegramWindowKeyForSigRange } from "./kolvip-sig-sources.js";
import {
  computeSignalBacktestOffsetMs,
  shiftBacktestInstantToSignalTimeline,
} from "./telegram-backfill-timeline.js";
import { resolveTelegramSigSideLabel } from "./telegram-sig-side.js";
import { reconcileBloggerRowYield } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import {
  TELEGRAM_SIG_RANGES,
  saveTelegramSigBlogger,
  saveTelegramSigMeta,
  saveTelegramSigRank,
} from "./telegram-sig-store.js";

const log = createLogger("telegram-sig-sync");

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
 * @param {ReturnType<typeof archiveCardToClient>[]} cards
 * @param {string} chatId
 */
function filterCardsForChat(cards, chatId) {
  const id = normalizeTelegramChatIdKey(chatId);
  if (!id) return [];
  return cards.filter((c) => telegramChatIdsMatch(c.channelId, id));
}

/**
 * @param {Record<string, unknown>|null|undefined} prog
 */
function telegramProgressClose(prog) {
  if (!prog || typeof prog !== "object") return { closeAt: "", exitPx: null };
  if (prog.slHitAt) {
    const px = Number(prog.slPrice ?? prog.lastPrice);
    return {
      closeAt: String(prog.slHitAt),
      exitPx: Number.isFinite(px) && px > 0 ? px : null,
    };
  }
  const hits = Array.isArray(prog.tpHits) ? prog.tpHits : [];
  if (hits.length) {
    let last = hits[0];
    for (const h of hits) {
      const t = Date.parse(String(h?.hitAt ?? ""));
      const lt = Date.parse(String(last?.hitAt ?? ""));
      if (Number.isFinite(t) && (!Number.isFinite(lt) || t >= lt)) last = h;
    }
    const px = Number(last?.price);
    return {
      closeAt: last?.hitAt ? String(last.hitAt) : "",
      exitPx: Number.isFinite(px) && px > 0 ? px : null,
    };
  }
  if (prog.lastPrice != null && Number.isFinite(Number(prog.lastPrice))) {
    return {
      closeAt: prog.lastCheckAt ? String(prog.lastCheckAt) : "",
      exitPx: Number(prog.lastPrice),
    };
  }
  return { closeAt: "", exitPx: null };
}

/**
 * @param {ReturnType<typeof buildEvalCardListItems>} items
 */
/**
 * @param {ReturnType<typeof buildEvalCardListItems>} items
 * @param {{ evalSideDefault?: string } | null | undefined} channelProfile
 */
function evalItemsToHistory(items, channelProfile) {
  return items.map((it) => {
    const prog =
      it.progress && typeof it.progress === "object"
        ? /** @type {Record<string, unknown>} */ (it.progress)
        : null;
    const signalAt = String(it.signalAt ?? "").trim();
    const openTime = signalAt || String(prog?.entryHitAt ?? "");
    const entryHitAt = prog?.entryHitAt ? String(prog.entryHitAt) : "";
    const offsetMs = computeSignalBacktestOffsetMs(signalAt, entryHitAt || signalAt);
    let { closeAt, exitPx } = telegramProgressClose(prog);
    if (closeAt && offsetMs > 0) {
      closeAt = shiftBacktestInstantToSignalTimeline(closeAt, offsetMs);
    }
    const periodicMark = prog?.periodicMark;
    if (
      exitPx == null &&
      periodicMark &&
      typeof periodicMark === "object" &&
      Number(/** @type {Record<string, unknown>} */ (periodicMark).price) > 0
    ) {
      exitPx = Number(/** @type {Record<string, unknown>} */ (periodicMark).price);
    }
    const done =
      it.outcome === "take_profit" || it.outcome === "stop_loss";
    const side = resolveTelegramSigSideLabel({
      direction: it.direction,
      evalSideDefault: channelProfile?.evalSideDefault,
    });
    /** @type {Record<string, unknown>} */
    const row = {
      id: String(it.id ?? ""),
      coin: String(it.symbol ?? "")
        .replace(/USDT.*$/i, "")
        .trim(),
      symbol: it.symbol,
      side,
      side_locked: true,
      status: done ? "done" : it.entered ? "open" : "signal",
      r: null,
      pnl_pct: it.pnlPct,
      at: it.signalAt,
      open_time: openTime ? String(openTime) : "",
      close_time: closeAt,
      text: "",
      entry_px: numericEntryPx(it.entry),
      exit_px: exitPx,
      settled: done,
    };
    return reconcileBloggerRowYield(row);
  });
}

/**
 * Telegram 卡片 execution.planned.entryPrice：「市价」或空 → null，数字 → 数字。
 * @param {unknown} raw
 */
function numericEntryPx(raw) {
  const m = String(raw ?? "").trim().match(/^([0-9][0-9,]*(?:\.[0-9]+)?)/);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * @param {ReturnType<typeof aggregateMetrics>} m
 * @param {string} name
 */
/**
 * /cards 有效 TG 卡：有方向+入场价且未结案 → 计入 show/rank 未平（与 eval 已入场行去重）。
 * @param {ReturnType<typeof archiveCardToClient>} card
 */
export function cardToShowRankOpenRow(card) {
  if (!isSignalCardActiveClient(card)) return null;
  const progress = parseProgressJson(card.progress);
  if (String(progress?.status ?? "") === "not_entered") return null;
  if (isCardEnteredForEval(card)) return null;

  const outcome = resolveCardEvalOutcome(card);
  if (outcome === "take_profit" || outcome === "stop_loss" || outcome === "cancelled") {
    return null;
  }

  const ex = normalizeExecution(card.execution, card.parsedJson);
  if (ex.outcome === "cancelled") return null;
  const parsed =
    card.parsedJson && typeof card.parsedJson === "object"
      ? /** @type {Record<string, unknown>} */ (card.parsedJson)
      : null;
  const entry =
    numericEntryPx(ex.planned?.entryPrice) ??
    numericEntryPx(parsed?.entryPrice) ??
    numericEntryPx(parsed?.entry);
  const side = String(ex.direction ?? parsed?.direction ?? "").trim();
  const sym = String(card.symbol ?? parsed?.symbol ?? "").trim();
  if (!entry || !side || !sym) return null;

  const openTime = card.signalAt ?? card.createdAt ?? "";
  return {
    id: String(card.id ?? ""),
    coin: sym.replace(/USDT.*$/i, "").trim() || sym,
    symbol: sym.endsWith("USDT") ? sym : `${sym.replace(/USDT$/i, "")}USDT`,
    side,
    status: "open",
    settlement_state: "unsettled",
    pnl_kind: "snapshot",
    r: null,
    pnl_pct: null,
    at: openTime,
    open_time: openTime ? String(openTime) : "",
    close_time: "",
    text: String(card.body ?? "").slice(0, 200),
    entry_px: entry,
    exit_px: null,
    settled: false,
    source: "card-store/active",
  };
}

/**
 * @param {Array<Record<string, unknown>>} evalOpen
 * @param {ReturnType<typeof archiveCardToClient>[]} cards
 */
function mergeShowRankOpenRows(evalOpen, cards) {
  /** @type {Map<string, Record<string, unknown>>} */
  const byId = new Map();
  for (const r of evalOpen) {
    const id = String(r?.id ?? "").trim();
    if (id) byId.set(id, r);
  }
  for (const card of cards) {
    const row = cardToShowRankOpenRow(card);
    if (!row) continue;
    const id = String(row.id);
    if (!byId.has(id)) byId.set(id, row);
  }
  return [...byId.values()];
}

function metricsToRankRow(m, name) {
  const decided = (m.winCount || 0) + (m.lossCount || 0);
  const count = decided || m.cardCount || 0;
  const minCount = 5;
  return {
    name,
    sigSource: "telegram",
    sourceTag: "Telegram",
    count,
    win_rate: m.winRate ?? (decided ? Math.round(((m.winCount || 0) / decided) * 1000) / 10 : 0),
    r: Math.round((Number(m.totalPnlPct) || 0) * 100) / 100,
    pl: `${Math.round((Number(m.totalPnlPct) || 0) * 10) / 10}%`,
    ranked: decided >= minCount,
  };
}

/**
 * @param {ReturnType<typeof archiveCardToClient>[]} cards
 * @param {string} name
 */
function buildBloggerPayload(cards, name, channelProfile) {
  const metrics = aggregateMetrics(cards);
  const items = buildEvalCardListItems(cards);
  const history = evalItemsToHistory(items, channelProfile);
  const decided = history.filter((h) => h.status === "done");
  const open = mergeShowRankOpenRows(
    history.filter((h) => h.status === "open"),
    cards,
  );
  const wins = decided.filter((h) => (Number(h.pnl_pct) || 0) > 0.01).length;
  const count = decided.length;
  return {
    stat: {
      count,
      win_rate: count ? Math.round((wins / count) * 1000) / 10 : metrics.winRate,
      r: Math.round((Number(metrics.totalPnlPct) || 0) * 100) / 100,
      pl: `${Math.round((Number(metrics.totalPnlPct) || 0) * 10) / 10}%`,
      sourceTag: "Telegram",
    },
    history: decided,
    open,
  };
}

/**
 * @param {ReturnType<typeof import("./store.js").openStore>} cardStore
 * @param {string} range
 */
export async function syncTelegramSigRange(cardStore, range) {
  if (!cardStore?.listCardsForEval) {
    throw new Error("卡片库离线（MySQL），无法同步 Telegram 胜率");
  }
  const windows = resolveTelegramGroupEvalWindows();
  const profiles = readTelegramChannelProfiles();
  const channels = profiles.channels || [];
  const winKey = telegramWindowKeyForSigRange(range);
  const win = windows[/** @type {"month"|"week"|"all"} */ (winKey)];
  if (!win) {
    throw new Error(`无效窗口 ${range}`);
  }
  const listOpts = {
    toMs: win.toMs,
    sourceTypes: ["telegram"],
    limit: 2500,
  };
  if (win.key !== "all" && Number(win.fromMs) > 0) {
    listOpts.fromMs = win.fromMs;
  }
  const rows = await cardStore.listCardsForEval(listOpts);
  const allCards = rowsToCards(rows);
  /** @type {Array<Record<string, unknown>>} */
  const list = [];
  let open = 0;
  let bloggersDone = 0;
  const allNames = new Set();
  for (const ch of channels) {
    const chatId = normalizeTelegramChatIdKey(ch.chatId);
    const name = String(ch.name || chatId).trim() || chatId;
    const cards = filterCardsForChat(allCards, chatId);
    const m = aggregateMetrics(cards);
    list.push({
      ...metricsToRankRow(m, name),
      chatId,
    });
    allNames.add(name);
    for (const card of cards) {
      const c = classifyCardEval(card);
      if (c.entered && c.outcome !== "take_profit" && c.outcome !== "stop_loss") open += 1;
    }
    const blogger = buildBloggerPayload(cards, name, ch);
    await saveTelegramSigBlogger(name, range, blogger);
    bloggersDone += 1;
  }
  list.sort((a, b) => (Number(b.r) || 0) - (Number(a.r) || 0));
  const payload = {
    list,
    open,
    min_count: 5,
    source: "card-store/telegram-eval",
    channelCount: channels.length,
    cardRows: allCards.length,
  };
  await saveTelegramSigRank(range, payload);
  log.info(`Telegram rank/${range} · ${list.length} 频道 · ${allCards.length} 张 TG 卡`);
  return { payload, bloggersDone, channelCount: channels.length, allNames };
}

/**
 * 本地无镜像时从卡片库现算并写入 data/telegram-sig。
 * @param {ReturnType<typeof import("./store.js").openStore>} cardStore
 * @param {string} range
 * @param {{ force?: boolean }} [opts]
 */
export async function ensureTelegramSigRange(cardStore, range, opts = {}) {
  const { loadTelegramSigRank } = await import("./telegram-sig-store.js");
  if (!opts.force) {
    const cached = await loadTelegramSigRank(range);
    if (cached && Array.isArray(cached.list) && cached.list.length) {
      return { ok: true, cached: true, range };
    }
  }
  await syncTelegramSigRange(cardStore, range);
  return { ok: true, cached: false, range };
}

/**
 * @param {ReturnType<typeof import("./store.js").openStore>} cardStore
 * @param {{ ranges?: string[] }} [opts]
 */
export async function syncTelegramSigLocal(cardStore, opts = {}) {
  if (!cardStore?.listCardsForEval) {
    throw new Error("卡片库离线（MySQL），无法同步 Telegram 胜率");
  }
  const ranges = opts.ranges?.length ? opts.ranges : [...TELEGRAM_SIG_RANGES];
  /** @type {Record<string, string>} */
  const rankSyncedAt = {};
  let bloggersDone = 0;
  const allNames = new Set();
  let channelCount = 0;

  for (const range of ranges) {
    const { bloggersDone: n, channelCount: cc, allNames: names } = await syncTelegramSigRange(
      cardStore,
      range,
    );
    bloggersDone += n;
    channelCount = cc;
    for (const nm of names) allNames.add(nm);
    rankSyncedAt[range] = new Date().toISOString();
  }

  const meta = await saveTelegramSigMeta({
    source: "telegram/channel_profiles + card eval",
    lastSyncAt: new Date().toISOString(),
    ranges: rankSyncedAt,
    channelCount,
    bloggersDone,
    note: "总盈利率为窗口内已入场且已决卡 pnlPct 累加（与群组页 /eval 一致）",
  });

  return { ok: true, ...meta, bloggerCount: allNames.size, bloggersDone };
}