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
  telegramChannelEvalSideDefault,
  telegramChannelEvalMessageTpslOnly,
} from "./telegram-channel-profiles.js";
import { sumPartialExitPriceMovePct } from "./card-liquidation-engine.js";
import { telegramWindowKeyForSigRange } from "./kolvip-sig-sources.js";
import { buildTelegramSigOverlayForChat } from "./telegram-backfill-sig-overlay.js";
import { isTelegramShowRankHoldExpired } from "./telegram-show-rank-hold.js";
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
 * @param {unknown} side
 * @param {number} entry
 * @param {number} exit
 */
function evalPriceMovePct(side, entry, exit) {
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(exit) || exit <= 0) {
    return null;
  }
  const raw = String(side ?? "").toLowerCase();
  const isShort = raw === "short" || raw === "空" || raw === "sell" || raw === "-1";
  const isLong = raw === "long" || raw === "多" || raw === "buy" || raw === "1";
  let pct;
  if (isShort) pct = ((entry - exit) / entry) * 100;
  else if (isLong) pct = ((exit - entry) / entry) * 100;
  else return null;
  return Math.round(pct * 100) / 100;
}

/**
 * @param {ReturnType<typeof buildEvalCardListItems>} items
 */
function evalItemsToHistory(items, chatId = "") {
  const sideDefault = chatId ? telegramChannelEvalSideDefault(chatId) : null;
  return items.map((it) => {
    const prog =
      it.progress && typeof it.progress === "object"
        ? /** @type {Record<string, unknown>} */ (it.progress)
        : null;
    const openTime = prog?.entryHitAt ?? it.signalAt ?? "";
    let { closeAt, exitPx } = telegramProgressClose(prog);
    const entryPx =
      numericEntryPx(it.entry) ??
      (prog?.entryPriceUsed != null && Number.isFinite(Number(prog.entryPriceUsed))
        ? Number(prog.entryPriceUsed)
        : null);
    const openMs = openTime ? Date.parse(String(openTime)) : NaN;
    const closeMs = closeAt ? Date.parse(String(closeAt)) : NaN;
    if (
      Number.isFinite(openMs) &&
      Number.isFinite(closeMs) &&
      closeMs < openMs - 60_000
    ) {
      closeAt = "";
      exitPx = null;
    }
    const done =
      it.outcome === "take_profit" || it.outcome === "stop_loss";
    let side = it.direction;
    const rawDir = String(it.direction ?? "").trim();
    if (!rawDir && sideDefault) side = sideDefault;
    const tpHits = Array.isArray(prog?.tpHits) ? prog.tpHits : [];
    const slHitAt = prog?.slHitAt ?? null;
    const slPx = prog?.slPrice ?? prog?.stopLoss ?? null;
    const isShort = String(side ?? "").includes("空");
    const isLong = String(side ?? "").includes("多");
    let priceMove = null;
    if (entryPx != null && (tpHits.length > 0 || slHitAt) && (isShort || isLong)) {
      priceMove = sumPartialExitPriceMovePct(
        /** @type {Array<{ sizePct: number, price: number }>} */ (tpHits),
        slPx != null ? Number(slPx) : null,
        slHitAt ? String(slHitAt) : null,
        entryPx,
        isShort,
      );
    } else if (entryPx != null && exitPx != null) {
      priceMove = evalPriceMovePct(side, entryPx, exitPx);
    }
    const levPnl =
      it.pnlPct != null && Number.isFinite(Number(it.pnlPct))
        ? Number(it.pnlPct)
        : null;
    /** @type {Record<string, unknown>} */
    const row = {
      id: String(it.id ?? ""),
      coin: String(it.symbol ?? "")
        .replace(/USDT.*$/i, "")
        .trim(),
      symbol: it.symbol,
      side,
      outcome: it.outcome,
      status: done ? "done" : it.entered ? "open" : "signal",
      r: null,
      pnl_pct: priceMove != null ? priceMove : levPnl,
      pnl_pct_leveraged: levPnl,
      at: it.signalAt,
      open_time: openTime ? String(openTime) : "",
      close_time: closeAt,
      text: "",
      entry_px: entryPx,
      exit_px: exitPx,
      settled: done,
      yield_basis: priceMove != null ? "price_move_1x" : "progress_leveraged",
    };
    return row;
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
  const anchorMs = Date.parse(String(openTime));
  if (Number.isFinite(anchorMs) && isTelegramShowRankHoldExpired(anchorMs)) {
    return null;
  }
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
    const openMs = Date.parse(String(r?.open_time || r?.at || ""));
    if (Number.isFinite(openMs) && isTelegramShowRankHoldExpired(openMs)) continue;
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
/** @param {ReturnType<typeof archiveCardToClient>[]} cards @param {string} channelId */
export function filterCardsForDiscordChannel(cards, channelId) {
  const id = String(channelId ?? "").trim();
  if (!id) return [];
  return cards.filter((c) => String(c.channelId ?? "").trim() === id);
}

export function buildBloggerPayloadFromCards(cards, name, chatId = "") {
  const metrics = aggregateMetrics(cards);
  const items = buildEvalCardListItems(cards);
  const history = evalItemsToHistory(items, chatId);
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
  const win = windows[/** @type {"month"|"week"|"halfYear"|"all"} */ (winKey)];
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
    let rankRow = metricsToRankRow(m, name);
    let blogger = buildBloggerPayloadFromCards(cards, name, chatId);
    const decided = (m.winCount || 0) + (m.lossCount || 0);
    const overlay = buildTelegramSigOverlayForChat(chatId, range);
    const preferBackfill =
      telegramChannelEvalMessageTpslOnly(chatId) && overlay?.stat?.count;
    if ((!decided || preferBackfill) && overlay) {
      rankRow = { ...rankRow, ...overlay.rankRow };
      blogger = {
        stat: overlay.stat,
        history: overlay.history,
        open: overlay.open,
      };
    }
    list.push({
      ...rankRow,
      chatId,
    });
    allNames.add(name);
    for (const card of cards) {
      const c = classifyCardEval(card);
      if (c.entered && c.outcome !== "take_profit" && c.outcome !== "stop_loss") open += 1;
    }
    await saveTelegramSigBlogger(name, range, blogger);
    try {
      const { persistBloggerDisplayCache } = await import("./kolvip-sig-blogger-display-persist.js");
      await persistBloggerDisplayCache(name, range, "telegram", blogger);
    } catch {
      /* optional */
    }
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
 * 读盘榜单时补上回填回测（MySQL 无卡或 rank-180 等旧镜像缺频道）。
 * @param {Record<string, unknown>|null} data
 * @param {string} range
 */
export function applyBackfillOverlayToTelegramRank(data, range) {
  if (!data || typeof data !== "object") return data;
  const profiles = readTelegramChannelProfiles();
  const channels = profiles.channels || [];
  const list = Array.isArray(data.list) ? [.../** @type {Record<string, unknown>[]} */ (data.list)] : [];
  let touched = false;
  for (const ch of channels) {
    const chatId = normalizeTelegramChatIdKey(ch.chatId);
    const name = String(ch.name || chatId).trim() || chatId;
    if (!chatId) continue;
    const overlay = buildTelegramSigOverlayForChat(chatId, range);
    if (!overlay?.stat?.count) continue;
    const idx = list.findIndex((x) => normalizeTelegramChatIdKey(x.chatId) === chatId);
    const row = {
      sigSource: "telegram",
      sourceTag: "Telegram",
      name,
      chatId,
      ...overlay.rankRow,
    };
    const preferBackfill = telegramChannelEvalMessageTpslOnly(chatId);
    if (idx >= 0) {
      const prev = list[idx];
      list[idx] = { ...prev, ...row };
      touched = true;
    } else {
      list.push(row);
      touched = true;
    }
  }
  if (!touched) return data;
  list.sort((a, b) => (Number(b.r) || 0) - (Number(a.r) || 0));
  return { ...data, list, backfillOverlayMergedAt: new Date().toISOString() };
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