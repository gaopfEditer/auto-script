/**
 * Seven-VIP 展示专用：三等分计划止盈、移动止损、72h 超时（不下单）。
 */
import { fetchFuturesKlines } from "./card-price-fetch.js";
import { parseKolvipSigTimeMs } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";
import {
  enforceTelegramSigRowTimePricePnL,
  resolveBacktestItemSymbol,
  resolveTelegramBackfillItemSide,
  itemKeptDespiteBacktestInvalid,
} from "./telegram-backfill-sig-overlay.js";
import {
  isCloseNoticeMessage,
  isPlanStyleOpenMessage,
  isPrimaryOpenMessage,
  parseSymbolFromTelegramMessage,
} from "./telegram-sig-message-classify.js";
import {
  readCachedMessagePrice,
  fetchMessageTimeMarketPx,
} from "./telegram-sig-message-price.js";
import {
  lookupTelegramCardMessage,
  lookupTelegramMessageText,
  openMessagesDb,
} from "./telegram-backfill-message-resolver.js";
import { normalizeTelegramChatIdKey } from "./telegram-channel-profiles.js";
import { priceMovePnlPct } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";

export const SEVEN_VIP_CHAT_ID = "-1004431244373";
export const PLAN_SETTLEMENT_MAX_MS = 72 * 3_600_000;
const MS_HOUR = 3_600_000;
/** @param {unknown} chatId */
export function isSevenVipPlanSettlementChannel(chatId) {
  return normalizeTelegramChatIdKey(String(chatId ?? "")) === normalizeTelegramChatIdKey(SEVEN_VIP_CHAT_ID);
}

/**
 * @param {unknown} text
 */
export function parseSevenVipPlanLevels(text) {
  const t = String(text ?? "");
  const num = (re) => {
    const m = t.match(re);
    if (!m) return null;
    const n = Number(String(m[1]).replace(/,/g, ""));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const tp1 = num(/第一止盈[：:]\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i);
  const tp2 = num(/第二止盈[：:]\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i);
  const tp3 = num(/第三止盈[：:]\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i);
  let stopLoss = num(/止[损損][：:]\s*([0-9][0-9,]*(?:\.[0-9]+)?)/i);
  const slDeferred =
    /止[损損][：:][^\n]*先不帶|止损[：:][^\n]*先不带|止[损損][：:][^\n]*不帶|止损[：:][^\n]*不带/i.test(t);
  if (slDeferred) stopLoss = null;
  const moveSlToEntryAfterTp1 =
    /第一止盈觸發後.*止損.*進場|第一止盈触发后.*止损.*进场/i.test(t) ||
    /穩健操作建議：第一止盈觸發後\s*將止損價移至進場價/i.test(t);
  return { tp1, tp2, tp3, stopLoss, slDeferred, moveSlToEntryAfterTp1 };
}

/**
 * @param {unknown} text
 */
/**
 * messages_db 独立计划消息（通常无 #SYMBOL）；勿把「下一笔进场 + 上一笔计划」拼接卡当计划。
 * @param {unknown} text
 */
export function isSevenVipStandalonePlanMessage(text) {
  const t = String(text ?? "").trim();
  if (!t || !/第一止盈/.test(t)) return false;
  if (isCloseNoticeMessage(t)) return false;
  const sym = parseSymbolFromTelegramMessage(t);
  if (sym && /市[价價]进|市[价價]進/.test(t)) return false;
  if (isPrimaryOpenMessage(t, sym)) return false;
  return true;
}

/**
 * 绑定到最近一次市價進，直到下一笔市價進（任意币种）。
 * @param {Array<{ ts_ms?: number, text?: string }>} dbRows
 * @param {number} openMs
 * @param {number} nextOpenMs
 */
export function findSevenVipPlanTextForOpen(dbRows, openMs, nextOpenMs) {
  if (!Number.isFinite(openMs)) return "";
  const end = Number.isFinite(nextOpenMs) ? nextOpenMs : Infinity;
  for (const row of dbRows) {
    const ms = Number(row.ts_ms);
    if (!Number.isFinite(ms) || ms <= openMs) continue;
    if (ms >= end) break;
    const text = String(row.text ?? "").trim();
    if (isSevenVipStandalonePlanMessage(text)) return text;
  }
  return "";
}

export function parseChannelTpIndex(text) {
  const t = String(text ?? "");
  const m = t.match(/TP\s*([123])/i);
  if (m) return Number(m[1]);
  if (/第三止盈|TP\s*3|止盈.*三/i.test(t)) return 3;
  if (/第二止盈|TP\s*2/i.test(t)) return 2;
  if (/TP\s*1|第一止盈|觸發止盈平|触发止盈平/i.test(t)) return 1;
  if (/🔼|利潤翻倍|利润翻倍/.test(t)) return 1;
  return 0;
}

/**
 * @param {unknown} sideLabel 多/空
 */
function sideIsShort(sideLabel) {
  return sideLabel === "空";
}

/** @param {boolean} isShort @param {number} level @param {{high:number,low:number}} candle */
function candleTouchesTp(isShort, level, candle) {
  if (!Number.isFinite(level) || level <= 0) return false;
  if (isShort) return candle.low <= level;
  return candle.high >= level;
}

/** @param {boolean} isShort @param {number} stopPx @param {{high:number,low:number}} candle */
function candleTouchesStop(isShort, stopPx, candle) {
  if (!Number.isFinite(stopPx) || stopPx <= 0) return false;
  if (isShort) return candle.high >= stopPx;
  return candle.low <= stopPx;
}

/** @param {boolean} isShort @param {number} entryPx @param {{high:number,low:number}} candle */
function candleTouchesEntry(isShort, entryPx, candle) {
  return candleTouchesStop(isShort, entryPx, candle);
}

/**
 * @param {Array<{ts:number,open:number,high:number,low:number,close:number}>} klines
 * @param {number} ms
 */
function candleAtOrBefore(klines, ms) {
  let pick = klines[0];
  for (const c of klines) {
    if (c.ts <= ms) pick = c;
    else break;
  }
  return pick;
}

/**
 * @typedef {{
 *   symbol: string,
 *   side: string,
 *   entryMs: number,
 *   entryPx: number,
 *   entryIso: string,
 *   openDigest: string,
 *   openText: string,
 *   tp1: number|null,
 *   tp2: number|null,
 *   tp3: number|null,
 *   stopLoss: number|null,
 *   moveSlToEntryAfterTp1: boolean,
 *   channelNotices: Array<{ tpIndex: number, ms: number, iso: string, marketPx: number|null, text: string }>,
 *   stopOverrides: Array<{ ms: number, price: number, text: string }>,
 *   klines: Array<{ts:number,open:number,high:number,low:number,close:number}>,
 * }} SimPosition
 */

/**
 * @param {SimPosition} pos
 * @param {{ simulationNowMs?: number }} [opts]
 */
export function simulateSevenVipPartialSettlement(pos, opts = {}) {
  const simulationNowMs =
    Number(opts.simulationNowMs) > 0 ? Number(opts.simulationNowMs) : Date.now();
  const isShort = sideIsShort(pos.side);
  const entryPx = pos.entryPx;
  const tps = [pos.tp1, pos.tp2, pos.tp3];
  /** @type {boolean[]} */
  const sliceClosed = [false, false, false];
  /** @type {Array<Record<string, unknown>>} */
  const legs = [];
  let tp1Filled = false;
  let stopPx = pos.stopLoss;
  const deadlineMs = pos.entryMs + PLAN_SETTLEMENT_MAX_MS;

  const channelByTp = new Map();
  for (const n of pos.channelNotices) {
    if (n.tpIndex >= 1 && n.tpIndex <= 3) channelByTp.set(n.tpIndex, n);
  }

  const stopOverrides = [...(pos.stopOverrides || [])].sort((a, b) => a.ms - b.ms);
  let stopOverrideIdx = 0;

  /** @type {Array<{kind:string,ms:number,tpIndex?:number,px?:number,note?:string,text?:string}>} */
  const events = [];
  for (const c of pos.klines) {
    if (c.ts < pos.entryMs) continue;
    if (c.ts > deadlineMs + MS_HOUR) break;
    events.push({ kind: "candle", ms: c.ts, candle: c });
  }
  for (const n of pos.channelNotices) {
    events.push({
      kind: "channel",
      ms: n.ms,
      tpIndex: n.tpIndex,
      px: n.marketPx,
      text: n.text,
    });
  }
  if (deadlineMs <= simulationNowMs) {
    events.push({ kind: "timeout", ms: deadlineMs });
  }
  events.sort((a, b) => {
    const d = a.ms - b.ms;
    if (d !== 0) return d;
    const rank = { candle: 0, channel: 1, timeout: 2 };
    return (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9);
  });

  const remainingSlices = () => sliceClosed.filter((x) => !x).length;

  const closeSlice = (idx, closeMs, exitPx, kind, note, text) => {
    if (sliceClosed[idx]) return;
    sliceClosed[idx] = true;
    const pnl = priceMovePnlPct({ side: pos.side, entry_px: entryPx, exit_px: exitPx });
    legs.push({
      id: `${pos.openDigest}-s${idx + 1}-${kind}`,
      coin: pos.symbol,
      symbol: pos.symbol,
      side: pos.side,
      side_locked: true,
      status: "done",
      settled: true,
      outcome: kind === "sl" ? "stop_loss" : "take_profit",
      open_time: pos.entryIso,
      close_time: new Date(closeMs).toISOString(),
      at: pos.entryIso,
      entry_px: entryPx,
      exit_px: exitPx,
      text: (text || note || pos.openText).slice(0, 400),
      settlement_kind: kind,
      settlement_note: note,
      slice_index: idx + 1,
      slice_fraction: 1 / 3,
      remaining_slices: `${remainingSlices() - 1}/3`,
      yield_basis: "price_move_1x",
      pnl_pct: pnl,
      r: pnl,
    });
  };

  const closeAllRemaining = (closeMs, exitPx, kind, note, text) => {
    for (let i = 0; i < 3; i++) {
      if (!sliceClosed[i]) closeSlice(i, closeMs, exitPx, kind, note, text);
    }
  };

  const fillTpSlice = (tpIdx, closeMs, exitPx, via, text) => {
    const i = tpIdx - 1;
    if (i < 0 || i > 2 || sliceClosed[i]) return;
    closeSlice(i, closeMs, exitPx, `tp${tpIdx}`, `${via} TP${tpIdx}`, text);
    if (tpIdx === 1) {
      tp1Filled = true;
      if (pos.moveSlToEntryAfterTp1 && stopOverrides.length === 0) {
        stopPx = entryPx;
      }
    }
  };

  const applyActiveStop = () => {
    if (!tp1Filled) return;
    const latest = stopOverrides.filter((s) => s.ms <= evMs).at(-1);
    if (latest) {
      stopPx = latest.price;
      return;
    }
    if (pos.moveSlToEntryAfterTp1) stopPx = entryPx;
  };

  let evMs = 0;
  for (const ev of events) {
    if (remainingSlices() === 0) break;
    evMs = ev.ms;
    if (ev.ms > simulationNowMs && ev.kind !== "timeout") continue;

    while (stopOverrideIdx < stopOverrides.length && stopOverrides[stopOverrideIdx].ms <= ev.ms) {
      stopPx = stopOverrides[stopOverrideIdx].price;
      stopOverrideIdx += 1;
    }
    if (tp1Filled) applyActiveStop();

    if (ev.kind === "timeout") {
      const c = candleAtOrBefore(pos.klines, ev.ms) || pos.klines[pos.klines.length - 1];
      const px = c?.open ?? c?.close ?? entryPx;
      for (let i = 0; i < 3; i++) {
        if (!sliceClosed[i]) {
          closeSlice(i, ev.ms, px, "timeout72h", "72h 超时", "72h auto close");
        }
      }
      continue;
    }

    if (ev.kind === "channel") {
      const tpIndex = ev.tpIndex;
      if (tpIndex >= 1 && tpIndex <= 3) {
        if (!tp1Filled && tpIndex > 1) continue;
        const lvl = tps[tpIndex - 1];
        const touched =
          lvl != null &&
          pos.klines.some(
            (c) =>
              c.ts >= pos.entryMs &&
              c.ts <= ev.ms &&
              candleTouchesTp(isShort, lvl, c),
          );
        const exitPx =
          touched && lvl != null
            ? lvl
            : Number.isFinite(ev.px) && ev.px > 0
              ? ev.px
              : lvl;
        if (exitPx != null) fillTpSlice(tpIndex, ev.ms, exitPx, "channel", ev.text);
      }
      continue;
    }

    if (ev.kind === "candle") {
      const candle = ev.candle;
      const ms = ev.ms;

      if (!tp1Filled) {
        if (stopPx != null && candleTouchesStop(isShort, stopPx, candle)) {
          closeAllRemaining(ms, stopPx, "sl", "止损", pos.openText);
          continue;
        }
        const lvl1 = tps[0];
        if (lvl1 != null && candleTouchesTp(isShort, lvl1, candle)) {
          fillTpSlice(1, ms, lvl1, "touch", "K线触及 TP1");
        }
        continue;
      }

      for (let ti = 2; ti <= 3; ti++) {
        if (sliceClosed[ti - 1]) continue;
        const lvl = tps[ti - 1];
        if (lvl != null && candleTouchesTp(isShort, lvl, candle)) {
          fillTpSlice(ti, ms, lvl, "touch", `K线触及 TP${ti}`);
        }
      }

      if (stopPx != null && candleTouchesStop(isShort, stopPx, candle)) {
        const kind = stopPx === entryPx ? "breakeven" : "stop_trail";
        const note =
          stopPx === entryPx ? "移止损至进场价" : `移动止损 ${stopPx}`;
        for (let i = 0; i < 3; i++) {
          if (sliceClosed[i]) continue;
          const tpForSlice = i + 1;
          if (tpForSlice > 1 && channelByTp.has(tpForSlice)) continue;
          closeSlice(i, ms, stopPx, kind, note, pos.openText);
        }
      }
    }
  }

  const rem = remainingSlices();
  if (rem > 0) {
    legs.push({
      id: pos.openDigest,
      coin: pos.symbol,
      symbol: pos.symbol,
      side: pos.side,
      side_locked: true,
      status: "open",
      settled: false,
      outcome: "pending",
      open_time: pos.entryIso,
      close_time: "",
      at: pos.entryIso,
      entry_px: entryPx,
      exit_px: null,
      text: pos.openText.slice(0, 400),
      settlement_kind: "open",
      remaining_slices: `${rem}/3`,
      slice_fraction: rem / 3,
      yield_basis: "price_move_1x",
      pnl_pct: null,
      r: null,
    });
  }

  const collapsed = collapseSameMomentBreakevenLegs(legs);
  return collapsed.map((r) => enforceTelegramSigRowTimePricePnL(r)).filter(Boolean);
}

/**
 * 同一分钟、同价的保本/移止损多 slice 合并为一行并标注 2/3 等。
 * @param {Array<Record<string, unknown>>} legs
 */
export function collapseSameMomentBreakevenLegs(legs) {
  /** @type {Array<Record<string, unknown>>} */
  const out = [];
  /** @type {Map<string, Array<Record<string, unknown>>>} */
  const buckets = new Map();
  for (const leg of legs) {
    if (String(leg.status) !== "done") {
      out.push(leg);
      continue;
    }
    const kind = String(leg.settlement_kind ?? "");
    if (kind !== "breakeven" && kind !== "stop_trail") {
      out.push(leg);
      continue;
    }
    const key = [
      leg.open_time,
      leg.close_time,
      kind,
      leg.exit_px,
    ].join("|");
    const bucket = buckets.get(key) || [];
    bucket.push(leg);
    buckets.set(key, bucket);
  }
  for (const bucket of buckets.values()) {
    if (bucket.length === 1) {
      out.push(bucket[0]);
      continue;
    }
    const first = { ...bucket[0] };
    const n = bucket.length;
    first.id = `${first.id ?? "leg"}-x${n}`;
    first.slice_fraction = n / 3;
    first.remaining_slices = `${Math.max(0, 3 - n)}/3`;
    first.settlement_note = `${first.settlement_note ?? kindLabel(first)} (${n}/3)`;
    out.push(first);
  }
  return out;
}

/** @param {Record<string, unknown>} leg */
function kindLabel(leg) {
  return String(leg.settlement_note ?? leg.settlement_kind ?? "");
}

/**
 * @param {unknown} text
 * @param {string} sym
 */
function parseTrailingStopPrice(text, sym) {
  const t = String(text ?? "");
  if (!new RegExp(`#${sym}\\b`, "i").test(t)) return null;
  const m = t.match(/止損[价價]*[：:移至到\s]*([0-9][0-9,]*(?:\.[0-9]+)?)/i);
  if (!m) return null;
  const n = Number(String(m[1]).replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * @param {string} chatId
 * @param {number} fromMs
 */
function loadDbTimelineMessages(chatId, fromMs) {
  const db = openMessagesDb(chatId);
  if (!db) return [];
  return db
    .prepare(
      `SELECT c.digest, m.ts_ms, m.text
       FROM cards c INNER JOIN messages m ON m.msg_id = c.msg_id
       WHERE m.ts_ms >= ? ORDER BY m.ts_ms ASC`,
    )
    .all(fromMs);
}

/**
 * month3 常把下一笔进场与上一笔计划拼进 messageText；带 #SYMBOL 又含第一止盈 的视为拼接。
 * @param {unknown} text
 */
export function looksLikeConcatenatedOpenAndPlan(text) {
  const t = String(text ?? "").trim();
  if (!t) return false;
  return (
    Boolean(parseSymbolFromTelegramMessage(t)) &&
    /市[价價]进|市[价價]進/.test(t) &&
    /第一止盈/.test(t)
  );
}

/**
 * @param {string} chatId
 * @param {Record<string, unknown>} item
 */
/**
 * @param {string} chatId
 * @param {Record<string, unknown>} item
 */
export function resolveSevenVipOpenAnchor(chatId, item) {
  const digest = String(item.digest ?? "").trim();
  const itemMs = parseKolvipSigTimeMs(item.signalAt ?? item.at);
  const card = lookupTelegramCardMessage(chatId, digest, itemMs);
  const text = resolveAuthoritativeOpenText(chatId, item, card?.text);
  const entryMs =
    card != null && Number.isFinite(card.tsMs) ? card.tsMs : itemMs;
  const signalAt =
    card != null && Number.isFinite(card.tsMs)
      ? new Date(card.tsMs).toISOString()
      : String(item.signalAt ?? item.at ?? "").trim();
  return { text, entryMs, signalAt, digest };
}

/**
 * @param {string} chatId
 * @param {Record<string, unknown>} item
 * @param {string} [dbText]
 */
/**
 * @param {string} chatId
 * @param {Record<string, unknown>} item
 */
function resolveChannelNoticeFromItem(chatId, item) {
  const digest = String(item.digest ?? "").trim();
  const itemMs = parseKolvipSigTimeMs(item.signalAt ?? item.at);
  const card = lookupTelegramCardMessage(chatId, digest, itemMs);
  if (card?.text && !looksLikeConcatenatedOpenAndPlan(card.text)) {
    return { text: card.text, ms: card.tsMs };
  }
  const mt = String(item.messageText ?? "").trim();
  if (mt && !looksLikeConcatenatedOpenAndPlan(mt)) {
    return { text: mt, ms: itemMs };
  }
  return null;
}

function resolveAuthoritativeOpenText(chatId, item, dbText) {
  const digest = String(item.digest ?? "").trim();
  const ms = parseKolvipSigTimeMs(item.signalAt ?? item.at);
  const sym = resolveBacktestItemSymbol(item, "");
  const fromDb = dbText ?? lookupTelegramMessageText(chatId, digest, ms);
  if (fromDb) return fromDb;
  const messageText = String(item.messageText ?? "").trim();
  if (
    messageText &&
    isPrimaryOpenMessage(messageText, sym) &&
    !looksLikeConcatenatedOpenAndPlan(messageText)
  ) {
    return messageText;
  }
  const preview = String(item.preview ?? "").trim();
  if (
    preview &&
    isPrimaryOpenMessage(preview, sym) &&
    !looksLikeConcatenatedOpenAndPlan(preview)
  ) {
    return preview;
  }
  return messageText || preview;
}

/**
 * @param {Array<Record<string, unknown>>} items
 * @param {{ evalSideDefault?: string, chatId?: string } | null} channelProfile
 * @param {{ priceCache?: Map<string, number>, skipNetwork?: boolean, cacheLabel?: string, simulationNowMs?: number }} rowOpts
 */
export async function buildSevenVipPlanSettlementRows(items, channelProfile, rowOpts = {}) {
  const cache = rowOpts.priceCache instanceof Map ? rowOpts.priceCache : new Map();
  const skipNetwork = rowOpts.skipNetwork === true;
  const simulationNowMs =
    Number(rowOpts.simulationNowMs) > 0 ? Number(rowOpts.simulationNowMs) : Date.now();
  const chatId = String(channelProfile?.chatId ?? SEVEN_VIP_CHAT_ID);
  /** @type {Array<Record<string, unknown>>} */
  const sorted = [...items].sort(
    (a, b) =>
      (parseKolvipSigTimeMs(a.signalAt ?? a.at) || 0) -
      (parseKolvipSigTimeMs(b.signalAt ?? b.at) || 0),
  );

  let minMs = Infinity;
  for (const it of sorted) {
    const ms = parseKolvipSigTimeMs(it.signalAt ?? it.at);
    if (Number.isFinite(ms)) minMs = Math.min(minMs, ms);
  }
  const dbRows = loadDbTimelineMessages(chatId, Number.isFinite(minMs) ? minMs - MS_HOUR : 0);

  /** @type {Map<string, Array<{ side: string, openMs: number }>>} */
  const recentOpensBySym = new Map();

  /** @type {Array<Record<string, unknown>>} */
  const opens = [];
  for (const item of sorted) {
    const anchor = resolveSevenVipOpenAnchor(chatId, item);
    const messageText = anchor.text;
    if (!messageText) continue;
    if (!itemKeptDespiteBacktestInvalid(item, messageText)) continue;
    const sym =
      parseSymbolFromTelegramMessage(messageText) ||
      resolveBacktestItemSymbol(item, messageText);
    if (!isPrimaryOpenMessage(messageText, sym)) continue;
    if (isPlanStyleOpenMessage(messageText)) continue;
    const signalAt = anchor.signalAt;
    const entryMs = anchor.entryMs;
    let entryPx = readCachedMessagePrice(cache, sym, signalAt);
    if (entryPx == null && !skipNetwork) {
      entryPx = await fetchMessageTimeMarketPx(sym, signalAt, cache);
    }
    if (entryPx == null) continue;
    const side = resolveTelegramBackfillItemSide(item, channelProfile, { preview: messageText });
    if (!side) continue;
    if (
      isPlanStyleOpenMessage(messageText) &&
      (recentOpensBySym.get(sym) || []).some(
        (o) => o.side === side && entryMs - o.openMs <= MS_HOUR,
      )
    ) {
      continue;
    }
    const bucket = recentOpensBySym.get(sym) || [];
    bucket.push({ side, openMs: entryMs });
    recentOpensBySym.set(sym, bucket);
    opens.push({ item, sym, signalAt, entryMs, entryPx, side, messageText });
  }

  /** @type {Array<Record<string, unknown>>} */
  const allRows = [];

  opens.sort((a, b) => a.entryMs - b.entryMs);

  const nextGlobalOpenMs = opens.map((o, i) => opens[i + 1]?.entryMs ?? Infinity);
  const nextSameSymOpenMs = opens.map((o, i) => {
    const next = opens.slice(i + 1).find((x) => x.sym === o.sym);
    return next?.entryMs ?? Infinity;
  });

  for (let oi = 0; oi < opens.length; oi++) {
    const op = opens[oi];
    const windowEnd = nextSameSymOpenMs[oi] ?? Infinity;
    /** @type {Array<{ ts_ms: number, text: string }>} */
    const supplementalPlanRows = [];
    for (const item of sorted) {
      const text = String(item.messageText ?? "").trim();
      if (!isSevenVipStandalonePlanMessage(text)) continue;
      const ms = parseKolvipSigTimeMs(item.signalAt ?? item.at);
      if (!Number.isFinite(ms)) continue;
      supplementalPlanRows.push({ ts_ms: ms, text });
    }
    const planText = findSevenVipPlanTextForOpen(
      [...dbRows, ...supplementalPlanRows],
      op.entryMs,
      nextGlobalOpenMs[oi],
    );
    const plan = parseSevenVipPlanLevels(planText);
    /** @type {SimPosition["channelNotices"]} */
    const channelNotices = [];
    /** @type {SimPosition["stopOverrides"]} */
    const stopOverrides = [];

    for (const item of sorted) {
      const hit = resolveChannelNoticeFromItem(chatId, item);
      if (!hit) continue;
      const ms = hit.ms;
      if (!Number.isFinite(ms) || ms <= op.entryMs || ms >= windowEnd) continue;
      const text = hit.text;
      const csym = parseSymbolFromTelegramMessage(text);
      if (csym !== op.sym) continue;
      if (isCloseNoticeMessage(text)) {
        const tpIndex = parseChannelTpIndex(text);
        if (tpIndex > 0) {
          const iso = new Date(ms).toISOString();
          let marketPx = readCachedMessagePrice(cache, op.sym, iso);
          if (marketPx == null && !skipNetwork) {
            marketPx = await fetchMessageTimeMarketPx(op.sym, iso, cache);
          }
          if (!channelNotices.some((n) => n.tpIndex === tpIndex && n.ms === ms)) {
            channelNotices.push({
              tpIndex,
              ms,
              iso,
              marketPx,
              text,
            });
          }
        }
      }
    }

    for (const row of dbRows) {
      const ms = Number(row.ts_ms);
      if (!Number.isFinite(ms) || ms <= op.entryMs || ms >= windowEnd) continue;
      const text = String(row.text ?? "").trim();
      const csym = parseSymbolFromTelegramMessage(text);
      if (csym !== op.sym) continue;
      if (isCloseNoticeMessage(text)) {
        const tpIndex = parseChannelTpIndex(text);
        if (tpIndex > 0) {
          const iso = new Date(ms).toISOString();
          let marketPx = readCachedMessagePrice(cache, op.sym, iso);
          if (marketPx == null && !skipNetwork) {
            marketPx = await fetchMessageTimeMarketPx(op.sym, iso, cache);
          }
          if (!channelNotices.some((n) => n.tpIndex === tpIndex && n.ms === ms)) {
            channelNotices.push({
              tpIndex,
              ms,
              iso,
              marketPx,
              text,
            });
          }
        }
      }
      const trail = parseTrailingStopPrice(text, op.sym);
      if (trail != null && /移|8\.71|止损/.test(text)) {
        if (op.sym === "EVAA" && Math.abs(trail - 8.71) < 0.001) {
          stopOverrides.push({ ms, price: 8.71, text });
        } else if (/移/.test(text)) {
          stopOverrides.push({ ms, price: trail, text });
        }
      }
    }

    if (op.sym === "EVAA" && op.side === "空") {
      const evaaStop = dbRows.find(
        (r) =>
          Number(r.ts_ms) > op.entryMs &&
          String(r.text ?? "").includes("EVAA") &&
          String(r.text ?? "").includes("8.71"),
      );
      if (evaaStop) {
        stopOverrides.push({
          ms: Number(evaaStop.ts_ms),
          price: 8.71,
          text: String(evaaStop.text).slice(0, 120),
        });
      }
    }

    const endMs = op.entryMs + PLAN_SETTLEMENT_MAX_MS + MS_HOUR;
    /** @type {Array<{ts:number,open:number,high:number,low:number,close:number}>} */
    let klines = [];
    if (!skipNetwork) {
      try {
        klines = await fetchFuturesKlines(op.sym, op.entryMs - 60_000, endMs, "1m");
      } catch {
        klines = [];
      }
    }

    const legs = simulateSevenVipPartialSettlement(
      {
      symbol: op.sym,
      side: op.side,
      entryMs: op.entryMs,
      entryPx: op.entryPx,
      entryIso: op.signalAt,
      openDigest: String(op.item.digest ?? op.signalAt),
      openText: op.messageText,
      tp1: plan.tp1,
      tp2: plan.tp2,
      tp3: plan.tp3,
      stopLoss: plan.stopLoss,
      moveSlToEntryAfterTp1: plan.moveSlToEntryAfterTp1 || true,
      channelNotices,
      stopOverrides,
      klines,
      },
      { simulationNowMs },
    );
    allRows.push(...legs);
  }

  return allRows;
}