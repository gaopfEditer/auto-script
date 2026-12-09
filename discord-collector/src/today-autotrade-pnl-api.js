/**
 * Local：当日自动跟单（Bitget / WEEX）盈亏一览，供发盈利图。
 */
import { archiveCardToClient } from "./card-archive-service.js";
import { resolveShanghaiDayRange, shanghaiCalendarDayStartMs } from "./card-archive-mysql-time.js";
import { parseProgressJson, isProgressTerminal } from "./card-level-progress.js";
import { requireLocalRequest } from "./local-request.js";
import { config } from "./config.js";
import { resolveCardSourcePostUrl } from "./card-source-post-url.js";
import {
  formatTodayPnlPublishText,
  formatPlazaEveningPnlText,
  postTodayPnlToOperatePublish,
} from "./today-autotrade-pnl-publish.js";
import { executionFromParsed, normalizeExecution } from "./discord-signal-execution.js";
import {
  computeTodayPnlCopyOpenMark,
  computeTodayPnlOpenMark,
} from "./today-autotrade-pnl-mark.js";
import {
  findTodayPnlCopyTradeByCardId,
  isCopySyntheticCardId,
  parseTodayPnlMarkCardId,
} from "./today-autotrade-pnl-copy.js";
import {
  dedupeTodayPnlTrades,
  filterTodayPnlListTrades,
  resolveCardAlignedDisplayOutcome,
  resolveCardAlignedDisplayPnl,
  resolveTodayPnlCloseDisplay,
  resolveTodayPnlEntryDisplay,
  resolveTodayPnlOpenAt,
  resolveTodayPnlMarkContext,
  sanitizeDisplayTpsl,
  TODAY_PNL_SIGNAL_DEDUPE_MS,
} from "./today-autotrade-pnl-display.js";
import { enrichTodayPnlTradesTimePrices } from "./today-autotrade-pnl-time-prices.js";
import {
  qualifiesTodayPnlSettlementCard,
  resolveTodayPnlSourceBucket,
  todayPnlSourceBucketLabel,
  TODAY_PNL_UI_SOURCES,
} from "./today-autotrade-pnl-sources.js";
import { appendTodayPnlCopyTrades } from "./today-autotrade-pnl-copy.js";
import { parseTodayPnlLeverageInput } from "./today-autotrade-pnl-leverage.js";
import { parseEntryPrice } from "./card-price-fetch.js";

const SETTLEMENT_SOURCE_TYPES = new Set(["kolvip", "telegram", "binance"]);

/** @param {string} st */
function sourceTypeLabel(st) {
  const t = String(st ?? "").toLowerCase();
  if (t === "kolvip") return "巨鲸";
  if (t === "telegram") return "Telegram";
  if (t === "binance") return "币安广场";
  return t || "—";
}

/**
 * @param {ReturnType<typeof archiveCardToClient>} card
 */
function defaultMarginFromCard(card) {
  const pj =
    card.parsedJson && typeof card.parsedJson === "object"
      ? /** @type {Record<string, unknown>} */ (card.parsedJson)
      : {};
  const n = Number(pj.kolvipOrderSizeUsdt);
  if (Number.isFinite(n) && n > 0) return n;
  return 2;
}

/**
 * @param {ReturnType<typeof archiveCardToClient>} card
 */
function qualifiesSettlementCard(card) {
  if (!qualifiesTodayPnlSettlementCard(card)) {
    const st = String(card.sourceType ?? "").toLowerCase();
    if (!SETTLEMENT_SOURCE_TYPES.has(st)) return false;
  }
  if (extractAutotradeRows(card).length) return true;
  if (!String(card.symbol ?? "").trim()) return false;
  const progress = parseProgressJson(card.progress);
  if (progress && (progress.pnlPct != null || progress.status)) return true;
  const pj = card.parsedJson;
  if (pj && typeof pj === "object") {
    const p = /** @type {Record<string, unknown>} */ (pj);
    if (p.direction || p.entry != null || p.stopLoss != null || p.takeProfit != null) return true;
  }
  return false;
}

/**
 * @param {ReturnType<typeof archiveCardToClient>} card
 */
function extractAutotradeRows(card) {
  const pj =
    card.parsedJson && typeof card.parsedJson === "object"
      ? /** @type {Record<string, unknown>} */ (card.parsedJson)
      : {};
  const bitget =
    pj.bitgetOrder && typeof pj.bitgetOrder === "object"
      ? /** @type {Record<string, unknown>} */ (pj.bitgetOrder)
      : null;
  const weex =
    pj.weexOrder && typeof pj.weexOrder === "object"
      ? /** @type {Record<string, unknown>} */ (pj.weexOrder)
      : null;
  /** @type {Record<string, unknown>[]} */
  const rows = [];
  const marginDefault = Number(pj.kolvipOrderSizeUsdt ?? 2);
  const progress = parseProgressJson(card.progress);
  const pnlPct =
    progress?.pnlPct != null && Number.isFinite(Number(progress.pnlPct))
      ? Number(progress.pnlPct)
      : null;

  /**
   * @param {"bitget"|"weex"} exchange
   * @param {Record<string, unknown>} rec
   */
  function pushRow(exchange, rec) {
    const plan =
      rec.plan && typeof rec.plan === "object"
        ? /** @type {Record<string, unknown>} */ (rec.plan)
        : {};
    const margin = Number(rec.orderSizeUsdt ?? plan.orderSizeUsdt ?? marginDefault);
    const m = Number.isFinite(margin) && margin > 0 ? margin : marginDefault;
    const at = String(rec.at ?? card.signalAt ?? "");
    const pnlUsdt =
      pnlPct != null && Number.isFinite(pnlPct) ? Math.round((m * pnlPct) / 100 * 100) / 100 : null;
    rows.push({
      exchange,
      status: String(rec.status ?? ""),
      orderId: String(rec.orderId ?? rec.openOrderId ?? ""),
      at,
      orderSizeUsdt: m,
      symbol: String(rec.symbol ?? rec.plan?.symbol ?? card.symbol ?? ""),
      channelId: String(rec.channelId ?? card.channelId ?? ""),
      channelName: String(rec.channelName ?? card.channelName ?? ""),
      pnlPct,
      pnlUsdt,
      progressStatus: progress?.status ? String(progress.status) : "",
      progressOutcome: progress?.outcome ? String(progress.outcome) : "",
      closed: isProgressTerminal(card.progress),
    });
  }

  if (bitget?.orderId && String(bitget.status ?? "") !== "skipped") {
    pushRow("bitget", bitget);
  }
  if (weex?.openOrderId || String(weex?.status ?? "").includes("placed")) {
    if (weex) pushRow("weex", weex);
  }
  return rows;
}

/**
 * @param {ReturnType<typeof archiveCardToClient>} card
 * @param {number} marginDefault
 */
/**
 * @param {ReturnType<typeof archiveCardToClient>} card
 * @param {Record<string, unknown>} trade
 */
function attachSourcePostUrl(card, trade) {
  const sourcePostUrl = resolveCardSourcePostUrl(card);
  if (sourcePostUrl) trade.sourcePostUrl = sourcePostUrl;
  return trade;
}

/** @param {string[]} prices */
function takeProfitPricesText(prices) {
  if (!Array.isArray(prices) || !prices.length) return "";
  return prices
    .map((x) => String(x ?? "").trim())
    .filter(Boolean)
    .join(", ");
}

/**
 * 卡片原文中的止盈/止损价（execution_json + parsedJson 回填）。
 * @param {ReturnType<typeof archiveCardToClient>} card
 */
function rawTpslFromExecution(ex) {
  const stopLossPrice = String(ex.planned?.stopLossPrice ?? "").trim();
  const takeProfitPrices = Array.isArray(ex.planned?.takeProfitPrices)
    ? ex.planned.takeProfitPrices.map((x) => String(x ?? "").trim()).filter(Boolean)
    : [];
  const takeProfitText = takeProfitPricesText(takeProfitPrices);
  return {
    stopLossPrice: stopLossPrice || null,
    takeProfitPrices,
    takeProfitText: takeProfitText || null,
  };
}

function tpslMissing(tpsl) {
  return !tpsl.stopLossPrice && !(tpsl.takeProfitPrices?.length);
}

export function signalTpslFromCard(card) {
  const ex = normalizeExecution(card.execution, card.parsedJson);
  let tpsl = sanitizeDisplayTpsl(card, rawTpslFromExecution(ex));
  if (tpslMissing(tpsl) && card.parsedJson && typeof card.parsedJson === "object") {
    const fromParsed = executionFromParsed(card.parsedJson);
    tpsl = sanitizeDisplayTpsl(card, rawTpslFromExecution(fromParsed));
  }
  return tpsl;
}

/**
 * @param {ReturnType<typeof archiveCardToClient>} card
 * @param {Record<string, unknown>} trade
 */
export function attachSignalPlanFields(card, trade) {
  const tpsl = signalTpslFromCard(card);
  trade.stopLossPrice = tpsl.stopLossPrice;
  trade.takeProfitPrices = tpsl.takeProfitPrices;
  trade.takeProfitText = tpsl.takeProfitText;
  const displayPnl = resolveCardAlignedDisplayPnl(
    card,
    trade.pnlPct != null ? Number(trade.pnlPct) : null
  );
  trade.pnlPct = displayPnl;
  trade.pnlUsdt =
    displayPnl != null && Number.isFinite(Number(displayPnl))
      ? Math.round(((Number(trade.marginUsdt) || 2) * Number(displayPnl)) / 100 * 100) / 100
      : null;
  attachDisplayOutcome(card, trade, displayPnl);
  const entry = resolveTodayPnlEntryDisplay(card);
  trade.entryPrice = entry.entryPrice;
  trade.entryPriceKind = entry.entryPriceKind;
  trade.entryPriceDisplay = entry.entryPriceDisplay;
  trade.openAt = resolveTodayPnlOpenAt(card, trade);
  const close = resolveTodayPnlCloseDisplay(card);
  trade.closeAt = close.closeAt;
  trade.exitPriceDisplay = close.exitPriceDisplay;
  if ("rawPnlPct" in trade) delete trade.rawPnlPct;
  if ("slPrice" in trade) delete trade.slPrice;
  const { execution, isShort, leverage } = resolveTodayPnlMarkContext(card);
  const dir = String(execution?.direction ?? "").trim();
  trade.direction = dir || (isShort ? "做空" : "做多");
  if (Number.isFinite(leverage) && leverage > 0) trade.leverage = leverage;
  return trade;
}

/**
 * @param {Record<string, unknown>} trade
 * @param {number | null | undefined} pnlPct
 */
function attachDisplayOutcome(card, trade, pnlPct) {
  trade.displayOutcome = resolveCardAlignedDisplayOutcome(card, trade.progressOutcome);
  if (!trade.displayOutcome && pnlPct != null) {
    trade.displayOutcome = pnlPct >= 0 ? "take_profit" : "stop_loss";
  }
  return trade;
}

function settlementRowWithoutLiveOrder(card, marginDefault) {
  const progress = parseProgressJson(card.progress);
  const pnlPct =
    progress?.pnlPct != null && Number.isFinite(Number(progress.pnlPct))
      ? Number(progress.pnlPct)
      : null;
  const m = marginDefault;
  const pnlUsdt =
    pnlPct != null && Number.isFinite(pnlPct) ? Math.round((m * pnlPct) / 100 * 100) / 100 : null;
  const st = String(card.sourceType ?? "").toLowerCase();
  const bucket = resolveTodayPnlSourceBucket(card);
  return {
    cardId: card.id,
    uid: card.uid ?? (card.id != null ? `SC-${card.id}` : ""),
    symbol: card.symbol,
    channelId: card.channelId,
    channelName: card.channelName,
    sourceType: st,
    sourceLabel: todayPnlSourceBucketLabel(bucket) || sourceTypeLabel(st),
    sourceBucket: bucket,
    signalAt: card.signalAt,
    orderAt: card.signalAt,
    marginUsdt: m,
    defaultMarginUsdt: m,
    hasLiveAutotrade: false,
    pnlPct,
    pnlUsdt,
    closed: isProgressTerminal(card.progress),
    progressStatus: progress?.status ? String(progress.status) : "",
    progressOutcome: progress?.outcome ? String(progress.outcome) : "",
    exchanges: [],
    brief:
      card.cardsByStyle?.cn_brief ??
      card.cardsByStyle?.brief ??
      String(card.rawContent ?? "").slice(0, 120),
  };
}

/**
 * @param {ReturnType<typeof import("./store.js").openStore>} store
 */
/**
 * @param {unknown} [queryDay] `YYYY-MM-DD` Asia/Shanghai
 * @param {number} [nowMs]
 */
export function resolveTodayAutotradePnlDayRange(queryDay, nowMs) {
  return resolveShanghaiDayRange({ day: queryDay, nowMs });
}

export function registerTodayAutotradePnlRoutes(app, { store }) {
  app.get("/api/local/today-autotrade-pnl", requireLocalRequest, async (req, res) => {
    try {
      if (!store?.listSignalCards) {
        res.status(503).json({ ok: false, error: "store_unavailable" });
        return;
      }
      const queryDay = String(req.query?.day ?? "").trim();
      const { fromMs, toMs, dayYmd, isToday } = resolveTodayAutotradePnlDayRange(queryDay);
      const rows = await store.listSignalCards({ fromMs, toMs, limit: 800, status: "active" });
      /** @type {Record<string, unknown>[]} */
      const trades = [];
      /** @type {Array<{ card: ReturnType<typeof archiveCardToClient> }>} */
      const mysqlCopyCards = [];
      for (const row of rows ?? []) {
        const card = archiveCardToClient(row);
        if (!qualifiesSettlementCard(card)) continue;

        const slices = extractAutotradeRows(card);
        const orderTimes = slices
          .map((s) => Date.parse(String(s.at ?? "")))
          .filter((t) => Number.isFinite(t));
        const signalMs = Date.parse(String(card.signalAt ?? ""));
        const anchorMs = orderTimes.length
          ? Math.min(...orderTimes)
          : Number.isFinite(signalMs)
            ? signalMs
            : NaN;
        if (Number.isFinite(anchorMs) && (anchorMs < fromMs || anchorMs > toMs)) continue;

        const st = String(card.sourceType ?? "").toLowerCase();
        const bucket = resolveTodayPnlSourceBucket(card);
        const bucketLabel = todayPnlSourceBucketLabel(bucket);
        if (bucket === "copy_trading") mysqlCopyCards.push({ card });

        if (slices.length) {
          const margin = Math.max(...slices.map((s) => Number(s.orderSizeUsdt) || 2));
          const pnlPct = slices[0]?.pnlPct ?? null;
          const pnlUsdt = slices[0]?.pnlUsdt ?? null;

          trades.push(
            attachSignalPlanFields(
              card,
              attachSourcePostUrl(card, {
              cardId: card.id,
              uid: card.uid ?? (card.id != null ? `SC-${card.id}` : ""),
              symbol: card.symbol ?? slices[0]?.symbol,
              channelId: card.channelId,
              channelName: card.channelName,
              sourceType: st,
              sourceLabel: bucketLabel || sourceTypeLabel(st),
              sourceBucket: bucket,
              signalAt: card.signalAt,
              orderAt: slices.map((s) => s.at).filter(Boolean).sort()[0] ?? card.signalAt,
              marginUsdt: margin,
              defaultMarginUsdt: margin,
              hasLiveAutotrade: true,
              pnlPct,
              pnlUsdt,
              closed: slices.some((s) => s.closed),
              progressStatus: slices[0]?.progressStatus,
              progressOutcome: slices[0]?.progressOutcome,
              exchanges: slices.map((s) => ({
                exchange: s.exchange,
                status: s.status,
                orderId: s.orderId,
                at: s.at,
              })),
              brief:
                card.cardsByStyle?.cn_brief ??
                card.cardsByStyle?.brief ??
                String(card.rawContent ?? "").slice(0, 120),
            }),
            ),
          );
        } else {
          trades.push(
            attachSignalPlanFields(
              card,
              attachSourcePostUrl(
                card,
                settlementRowWithoutLiveOrder(card, defaultMarginFromCard(card))
              )
            )
          );
        }
      }

      const copyJoin = appendTodayPnlCopyTrades(trades, { fromMs, toMs }, mysqlCopyCards);
      if (copyJoin.trades.length) {
        trades.push(...copyJoin.trades);
      }

      const deduped = filterTodayPnlListTrades(dedupeTodayPnlTrades(trades));
      const skipTimePrices =
        String(req.query?.timePrices ?? "").trim().toLowerCase() === "skip";
      if (!skipTimePrices) {
        await enrichTodayPnlTradesTimePrices(deduped);
      }

      let sumPnlUsdt = 0;
      let closedPnl = 0;
      let openCount = 0;
      let closedCount = 0;
      for (const t of deduped) {
        if (t.closed) closedCount += 1;
        else openCount += 1;
        if (t.pnlUsdt != null && Number.isFinite(Number(t.pnlUsdt))) {
          sumPnlUsdt += Number(t.pnlUsdt);
          if (t.closed) closedPnl += Number(t.pnlUsdt);
        }
      }
      sumPnlUsdt = Math.round(sumPnlUsdt * 100) / 100;
      closedPnl = Math.round(closedPnl * 100) / 100;

      const dayLabel = new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        dateStyle: "full",
      }).format(new Date(fromMs));

      res.json({
        ok: true,
        publishEnabled: config.tradeSignalAiPublishEnabled,
        queryDay: dayYmd,
        isQueryToday: isToday,
        dayLabel,
        fromMs,
        toMs,
        summary: {
          tradeCards: deduped.length,
          openCount,
          closedCount,
          sumPnlUsdt,
          closedPnlUsdt: closedPnl,
          dedupeWindowMs: TODAY_PNL_SIGNAL_DEDUPE_MS,
          copyTradingSource: copyJoin.source,
          copyTradingDayCards: copyJoin.dayCount,
          copyTradingAppended: copyJoin.appended,
          note:
            `pnlUsdt = 自定义保证金 × progress.pnlPct / 100；含巨鲸/实时带单/Telegram/币安广场当日可结算卡；实时带单另从 ${copyJoin.source} 只读并入（1h 同 lead+币合并展示）；路径进度非交易所账单；同源同币种信号 ${TODAY_PNL_SIGNAL_DEDUPE_MS / 60_000} 分钟内去重（仅列表展示）`,
        },
        sourceTypes: [...SETTLEMENT_SOURCE_TYPES],
        sourceBuckets: Object.values(TODAY_PNL_UI_SOURCES).map((s) => ({
          id: s.id,
          label: s.label,
        })),
        trades: deduped,
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(/** @type {Error} */ (e).message ?? e) });
    }
  });

  app.post("/api/local/today-autotrade-pnl/mark-open", requireLocalRequest, async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const cardId = parseTodayPnlMarkCardId(body.cardId ?? req.query?.cardId);
      if (cardId == null) {
        res.status(400).json({ ok: false, error: "cardId 无效" });
        return;
      }

      let leverageOverride;
      if (body.leverage != null && body.leverage !== "") {
        const levParsed = parseTodayPnlLeverageInput(body.leverage);
        if (!levParsed.ok) {
          res.status(400).json({ ok: false, error: levParsed.error });
          return;
        }
        leverageOverride = levParsed.value;
      }
      let entryPriceOverride;
      if (body.entryPrice != null && body.entryPrice !== "") {
        const ep = parseEntryPrice(body.entryPrice);
        if (ep != null && Number.isFinite(ep) && ep > 0) entryPriceOverride = ep;
      }
      const markOpts = {
        ...(leverageOverride != null ? { leverageOverride } : {}),
        ...(entryPriceOverride != null ? { entryPriceOverride } : {}),
      };

      /** @type {Awaited<ReturnType<typeof computeTodayPnlOpenMark>>} */
      let result;
      if (isCopySyntheticCardId(cardId)) {
        const queryDay = String(body.day ?? req.query?.day ?? "").trim();
        const range = queryDay
          ? resolveTodayAutotradePnlDayRange(queryDay)
          : { fromMs: 0, toMs: Number.MAX_SAFE_INTEGER };
        const trade = findTodayPnlCopyTradeByCardId(cardId, {
          fromMs: range.fromMs,
          toMs: range.toMs,
        });
        if (!trade) {
          res.status(404).json({ ok: false, error: "copy_trade_not_found", cardId });
          return;
        }
        result = await computeTodayPnlCopyOpenMark(trade, markOpts);
      } else {
        if (!store?.getSignalCardById) {
          res.status(503).json({ ok: false, error: "store_unavailable" });
          return;
        }
        const row = await store.getSignalCardById(cardId);
        if (!row) {
          res.status(404).json({ ok: false, error: "card_not_found" });
          return;
        }
        const card = archiveCardToClient(row);
        result = await computeTodayPnlOpenMark(card, markOpts);
      }
      if (result.skip) {
        res.json({ ok: false, cardId, skipped: true, reason: result.reason ?? "closed" });
        return;
      }
      if (!result.ok) {
        res.json({
          ok: false,
          cardId,
          error: result.error,
          markError: result.markError ?? result.error,
        });
        return;
      }
      res.json({
        ok: true,
        cardId,
        pnlPct: result.pnlPct,
        markPrice: result.markPrice ?? null,
        entryPrice: result.entryPrice ?? null,
        isShort: result.isShort ?? null,
        mode: result.mode ?? "",
        markAt: new Date().toISOString(),
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(/** @type {Error} */ (e).message ?? e) });
    }
  });

  app.post("/api/local/today-autotrade-pnl/publish", requireLocalRequest, async (req, res) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const rows = Array.isArray(body.rows) ? body.rows : [];
      if (!rows.length) {
        res.status(400).json({ ok: false, error: "rows 为空" });
        return;
      }
      const sumPnlUsdt = Number(body.sumPnlUsdt);
      const plazaStyle =
        body.style === "plaza" ||
        String(body.format ?? "").toLowerCase() === "plaza";
      const text = plazaStyle
        ? formatPlazaEveningPnlText({
            rows,
            moodLine: body.moodLine,
            highlight: body.highlight !== false,
            maxRows: body.maxRows,
            minPnlPct: body.minPnlPct,
            internalOrder:
              body.internalOrder && typeof body.internalOrder === "object"
                ? body.internalOrder
                : undefined,
          })
        : formatTodayPnlPublishText({
            dayLabel: body.dayLabel,
            sumPnlUsdt: Number.isFinite(sumPnlUsdt) ? sumPnlUsdt : undefined,
            tradeCount: rows.length,
            rows,
          });
      const title = String(body.title ?? "").trim() || `今日跟单结算 · ${String(body.dayLabel ?? "").trim() || "今日"}`;
      const platforms = Array.isArray(body.platforms)
        ? body.platforms.map((x) => String(x ?? "").trim()).filter(Boolean)
        : undefined;
      const result = await postTodayPnlToOperatePublish({
        title,
        text,
        platforms,
        rows,
        dayLabel: body.dayLabel,
      });
      if (!result.ok) {
        res.status(result.error?.includes("TRADE_SIGNAL") ? 503 : 502).json({ ok: false, ...result });
        return;
      }
      res.json({
        ok: true,
        textPreview: text.slice(0, 400),
        ...result,
      });
    } catch (e) {
      res.status(500).json({ ok: false, error: String(/** @type {Error} */ (e).message ?? e) });
    }
  });
}