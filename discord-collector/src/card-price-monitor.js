/**
 * 卡片价格接近推送 + TP1/2/3 自动评价 + Bitget/WEEX TP1 保本移损。
 */
import { archiveCardToClient, resolveCardChannelName } from "./card-archive-service.js";
import {
  isBatchBacktestDue,
  runCardBatchBacktest,
  buildBatchBacktestPatch,
} from "./card-batch-backtest-engine.js";
import { runCardTpSettlement, isBacktestDue } from "./card-backtest-engine.js";
import {
  cardSignalStartMs,
  evaluateCardProgress,
  expireProgressIfStale,
  isCardVerifyStale,
  isProgressTerminal,
  mergeProgress,
  parseProgressJson,
  progressChanged,
} from "./card-level-progress.js";
import { fetchFuturesKlines, fetchFuturesPrice } from "./card-price-fetch.js";
import {
  collectProximityLevels,
  getCardProximityPolicy,
  getCardProximityCheckIntervalMs,
  isLevelNear,
  levelKindLabel,
  proximityDistanceLabel,
  shouldCheckCardProximity,
} from "./card-proximity-policy.js";
import {
  collectProfitTrailAlerts,
  formatProfitTrailTelegram,
  getProfitTrailLevels,
  isCardEligibleForProfitTrail,
} from "./card-profit-trail-policy.js";
import { isCardEligibleForProfitTrailTelegram } from "./telegram-push-guard.js";
import { getCardVerifyPlan } from "./card-verify-policy.js";
import { hasEvaluatedYield, normalizeExecution } from "./discord-signal-execution.js";
import { resolveCardSignalAt } from "./discord-signal-card-service.js";
import {
  isTp1Reached,
  needsTp1Breakeven,
  resolveStagedTp1Price,
} from "./discord-signal-staged-trade.js";
import {
  buildEvalPendingSettlePatch,
  isCardPendingSettleDue,
  settleEvalPendingCard,
} from "./card-eval-pending-settle.js";
import { config } from "./config.js";
import { isFixedLadderOrder } from "./fixed-ladder-exit.js";

/**
 * @param {ReturnType<typeof import("./store.js").openStore>} store
 * @param {ReturnType<typeof import("./logger.js").createLogger>} log
 * @param {ReturnType<typeof import("./discord-system-telegram.js").createSystemTelegramAlert>} systemTelegram
 * @param {(channel: string, payload: Record<string, unknown>) => void} [broadcast]
 * @param {{
 *   bitgetOrder?: ReturnType<typeof import("./bitget-order-service.js").createBitgetOrderService> | null;
 *   weexOrder?: ReturnType<typeof import("./weex-order-service.js").createWeexOrderService> | null;
 * }} [deps]
 */
/** 固定阶梯单是否还需要轮询（未完成成本价止损、且未结束）。 */
function needsFixedLadderStep(order) {
  if (!isFixedLadderOrder(order)) return false;
  const status = String(order.status ?? "");
  if (["failed", "closed", "reversed", "skipped"].includes(status)) return false;
  const fl = order.fixedLadder && typeof order.fixedLadder === "object" ? order.fixedLadder : {};
  return fl.breakevenDone !== true;
}

export function createCardPriceMonitor(store, log, systemTelegram, broadcast, deps = {}) {
  let timer = null;
  let beTimer = null;
  /** 档位进度上次完整跑批时间 */
  let lastLevelCheckAt = 0;
  /** 评估待结算上次跑批 */
  let lastPendingSettleAt = 0;
  /** @type {Set<number>} */
  const beInFlight = new Set();

  /** @param {string} msg */
  function logCardPullDetail(msg) {
    if (config.cardPullForwardLog) log.info(msg);
  }

  /**
   * @param {Record<string, unknown>} card
   */
  function collectLevels(card) {
    return collectProximityLevels(card).map((lv) => ({
      kind: lv.kind,
      price: lv.price,
      referencePrice: lv.referencePrice,
      entryRange: lv.entryRange,
      bandPct: lv.bandPct,
    }));
  }

  async function runProximityCheck() {
    const rows = await store.listActiveCardsForProximity({ limit: 200 });
    const now = Date.now();
    /** @type {Map<string, { assetClass: string, price: number }>} */
    const priceCache = new Map();

    for (const row of rows) {
      const card = archiveCardToClient(row);
      const policy = getCardProximityPolicy(card);
      const checkIntervalMs = getCardProximityCheckIntervalMs(card);
      let proximity =
        card.proximity && typeof card.proximity === "object" ? { ...card.proximity } : {};

      const sym = card.symbol;
      if (!sym) continue;

      const needProximity = shouldCheckCardProximity(proximity, now, checkIntervalMs);
      let needTrail =
        config.cardProfitTrailEnabled &&
        isCardEligibleForProfitTrail(card) &&
        isCardEligibleForProfitTrailTelegram(card, now);
      if (!needProximity && !needTrail) continue;

      let price = priceCache.get(sym)?.price;
      if (price == null) {
        try {
          const { assetClass } = getCardVerifyPlan(card);
          if (assetClass === "stock") {
            if (needProximity) {
              log.debug(`股票 ${sym} 现价源未配置，跳过接近检查`);
              proximity._meta = {
                ...(proximity._meta && typeof proximity._meta === "object" ? proximity._meta : {}),
                lastCheckAt: new Date().toISOString(),
                skipped: "stock_price_feed",
              };
              await store.updateSignalCard(card.id, { proximityJson: proximity });
            }
            continue;
          }
          const tick = await fetchFuturesPrice(sym);
          price = tick.price;
          priceCache.set(sym, { assetClass, price });
        } catch (e) {
          log.debug(`现价拉取失败 ${sym}: ${/** @type {Error} */ (e).message}`);
          continue;
        }
      }

      if (needProximity) {
        const levels = collectLevels(card);
        /** @type {Array<Record<string, unknown>>} */
        const alerts = [];

        for (const lv of levels) {
          const near = isLevelNear(price, lv.price, policy.assetClass, lv.referencePrice, lv);
          const key = `${lv.kind}_${lv.price}`;
          const prev = proximity[key];
          const distLabel = proximityDistanceLabel(price, lv.price, policy.assetClass, lv.referencePrice, lv);

          if (near) {
            const lastAlert = prev?.lastAlertAt ? new Date(String(prev.lastAlertAt)).getTime() : 0;
            if (now - lastAlert >= checkIntervalMs) {
              alerts.push({
                kind: lv.kind,
                kindLabel: levelKindLabel(lv.kind),
                level: lv.price,
                currentPrice: price,
                distanceLabel: distLabel,
                policy: policy.assetClass,
              });
              proximity[key] = {
                lastAlertAt: new Date().toISOString(),
                near: true,
                distanceLabel: distLabel,
                price,
              };
            }
          } else if (prev) {
            proximity[key] = { ...prev, near: false, distanceLabel: distLabel, price };
          }
        }

        proximity._meta = {
          ...(proximity._meta && typeof proximity._meta === "object" ? proximity._meta : {}),
          lastCheckAt: new Date().toISOString(),
          assetClass: policy.assetClass,
          checkIntervalMs,
        };

        await store.updateSignalCard(card.id, { proximityJson: proximity });

        if (alerts.length) {
          const rule =
            policy.assetClass === "stock"
              ? `股票 ${policy.checkLabel} · 落差 ${policy.gapLabel}`
              : `加密 ${policy.checkLabel} · 误差 ${policy.bandLabel}`;
          const lines = alerts.map(
            (a) => `· ${a.kindLabel} ${a.level} — ${a.distanceLabel}（现价 ${a.currentPrice}）`
          );
          const text = [
            `📍 价格接近警报 · ${sym}`,
            `卡片 #${card.id} · 来源 ${card.sourceType}`,
            `规则: ${rule}`,
            ...lines,
            card.cardFields?.title ? `标题: ${card.cardFields.title}` : "",
          ]
            .filter(Boolean)
            .join("\n");

          broadcast?.("meta", {
            kind: "card_price_proximity",
            cardId: card.id,
            symbol: sym,
            price,
            policy: policy.assetClass,
            alerts,
          });

          if (config.cardProximityTelegram) {
            await systemTelegram.notify(text, { kind: "card_proximity" });
          }
          logCardPullDetail(`接近推送 #${card.id} ${sym} [${policy.assetClass}] alerts=${alerts.length}`);
        }
      }

      if (needTrail) {
        const { alerts: trailAlerts, proximity: trailProximity } = collectProfitTrailAlerts(
          card,
          price,
          proximity,
          now
        );
        if (trailAlerts.length) {
          proximity = trailProximity;
          // 先落库标记，避免推送失败导致下一轮重复轰炸
          await store.updateSignalCard(card.id, { proximityJson: proximity });

          const ta = trailAlerts[0];
          broadcast?.("meta", {
            kind: "card_profit_trail",
            cardId: card.id,
            symbol: sym,
            price,
            alert: ta,
          });

          const text = formatProfitTrailTelegram(card, sym, ta);
          if (config.cardProfitTrailTelegram) {
            await systemTelegram.notify(text, { kind: `card_profit_trail_${ta.level}` });
          }
          log.info(
            `盈利移损提醒 #${card.id} ${sym} 阶梯${ta.level}% 涨跌=${ta.moveLabel ?? ta.trailPct}%`
          );
        }
      }
    }
  }

  /**
   * 已产生信号、尚未人工评价：按 K 线自动判定最佳 TP / SL 结算价。
   */
  async function runAutoEval() {
    if (!config.cardAutoEvalEnabled) return;
    if (!store.listCardsForBacktest) return;

    const rows = await store.listCardsForBacktest({ limit: 30 });
    const now = Date.now();
    for (const row of rows) {
      const card = archiveCardToClient(row);
      const ex = normalizeExecution(card.execution);
      if (hasEvaluatedYield(ex)) continue;
      if (ex.outcome && ex.outcome !== "pending") continue;

      const signalAt = resolveCardSignalAt(row) ?? card.signalAt ?? card.createdAt;
      const signalMs = signalAt ? Date.parse(String(signalAt)) : NaN;
      if (!Number.isFinite(signalMs)) continue;
      if (isCardVerifyStale(card, now)) continue;
      if (!isBacktestDue(card, signalMs, now)) continue;

      try {
        const result = await runCardTpSettlement(card, signalMs);
        if (result.skipped || result.error === "missing_entry") {
          continue;
        }

        /** @type {Record<string, unknown>} */
        const patch = { backtestJson: result };
        if (result.outcome === "take_profit" || result.outcome === "stop_loss") {
          const settlement = Number(result.settlementPrice ?? result.optimalExitPrice);
          const entry = Number(result.entry);
          if (Number.isFinite(settlement) && settlement > 0 && Number.isFinite(entry) && entry > 0) {
            const isShort = result.direction === "short";
            patch.executionJson = {
              ...ex,
              outcome: result.outcome,
              actual: {
                ...ex.actual,
                buyPrice: String(entry),
                sellPrice: String(settlement),
                takeProfitPrices: ex.actual?.takeProfitPrices ?? [],
                stopLossPrice: ex.actual?.stopLossPrice ?? "",
              },
              autoEval: {
                bestTp: result.bestTp ?? null,
                settlementPrice: settlement,
                at: result.optimalAt ?? null,
                source: "collector_auto_eval",
              },
            };
          }
        }

        await store.updateSignalCard(card.id, patch);
        broadcast?.("meta", {
          kind: "card_auto_eval",
          cardId: card.id,
          symbol: card.symbol,
          result,
        });
        log.info(
          `自动评价 #${card.id} ${card.symbol} outcome=${result.outcome} best=${result.bestTp ?? "-"} @ ${result.settlementPrice ?? result.optimalExitPrice ?? "-"}`
        );
      } catch (e) {
        log.debug(`自动评价失败 #${card.id}: ${/** @type {Error} */ (e).message}`);
      }
    }
  }

  /**
   * 卡片挂的 Bitget/WEEX 单：现价触及 TP1 → 止损移到开仓价。
   */
  async function runTp1Breakeven() {
    if (!config.cardTp1BreakevenEnabled) return;
    const bitgetOrder = deps.bitgetOrder ?? null;
    const weexOrder = deps.weexOrder ?? null;
    if (!bitgetOrder?.onTp1Breakeven && !weexOrder?.onTp1Breakeven) return;
    if (!store.listActiveCardsForProximity) return;

    const rows = await store.listActiveCardsForProximity({ limit: 200 });
    /** @type {Map<string, number>} */
    const priceCache = new Map();

    for (const row of rows) {
      const card = archiveCardToClient(row);
      const cardId = Number(card.id);
      if (!Number.isFinite(cardId) || beInFlight.has(cardId)) continue;

      const parsed =
        card.parsedJson && typeof card.parsedJson === "object"
          ? /** @type {Record<string, unknown>} */ (card.parsedJson)
          : null;
      if (!parsed) continue;

      const bitget =
        parsed.bitgetOrder && typeof parsed.bitgetOrder === "object"
          ? /** @type {Record<string, unknown>} */ (parsed.bitgetOrder)
          : null;
      const weex =
        parsed.weexOrder && typeof parsed.weexOrder === "object"
          ? /** @type {Record<string, unknown>} */ (parsed.weexOrder)
          : null;

      /** @type {Array<{ exchange: "bitget"|"weex"; order: Record<string, unknown> }>} */
      const targets = [];
      if (bitget && needsTp1Breakeven(bitget) && bitgetOrder?.onTp1Breakeven) {
        targets.push({ exchange: "bitget", order: bitget });
      }
      if (weex && needsTp1Breakeven(weex) && weexOrder?.onTp1Breakeven) {
        targets.push({ exchange: "weex", order: weex });
      }
      // 固定阶梯单：前一半 +10% 止盈成交后把剩余仓位止损移到成本价（每轮都检查，含补挂失败的止盈单）
      /** @type {Array<"bitget"|"weex">} */
      const ladderTargets = [];
      if (needsFixedLadderStep(bitget) && bitgetOrder?.onFixedLadderStep) ladderTargets.push("bitget");
      if (needsFixedLadderStep(weex) && weexOrder?.onFixedLadderStep) ladderTargets.push("weex");
      if (!targets.length && !ladderTargets.length) continue;

      const sym = String(
        card.symbol || targets[0]?.order.symbol || bitget?.symbol || weex?.symbol || ""
      ).toUpperCase();
      if (!sym) continue;

      let price = priceCache.get(sym);
      if (price == null) {
        try {
          const tick = await fetchFuturesPrice(sym);
          price = tick.price;
          priceCache.set(sym, price);
        } catch (e) {
          log.debug(`TP1保本取价失败 ${sym}: ${/** @type {Error} */ (e).message}`);
          continue;
        }
      }

      beInFlight.add(cardId);
      try {
        for (const ex of ladderTargets) {
          const svc = ex === "bitget" ? bitgetOrder : weexOrder;
          const result = await svc.onFixedLadderStep({ cardId, parsed, price });
          if (result?.ok && !result.skipped) {
            log.info(
              `固定阶梯 #${cardId} ${sym} ${ex} ${result.action ?? ""} price=${price} SL→${result.record?.stopLossPrice ?? ""}`
            );
          }
        }
        for (const t of targets) {
          if (isFixedLadderOrder(t.order)) continue;
          const tp1 = resolveStagedTp1Price(t.order, parsed);
          if (!tp1) continue;
          const holdSide = String(t.order.holdSide ?? (t.order.side === "buy" ? "long" : "short"));
          if (!isTp1Reached(price, tp1, holdSide)) continue;

          const svc = t.exchange === "bitget" ? bitgetOrder : weexOrder;
          const result = await svc.onTp1Breakeven({ cardId, parsed });
          if (result?.ok && !result.skipped) {
            broadcast?.("meta", {
              kind: "card_tp1_breakeven",
              cardId,
              symbol: sym,
              exchange: t.exchange,
              tp1,
              price,
              entry: result.record?.breakevenEntryPrice ?? null,
            });
            log.info(
              `TP1保本移损 #${cardId} ${sym} ${t.exchange} tp1=${tp1} price=${price} SL→${result.record?.breakevenEntryPrice ?? ""}`
            );
          }
        }
      } catch (e) {
        log.warn(`TP1保本异常 #${cardId}: ${/** @type {Error} */ (e).message}`);
      } finally {
        beInFlight.delete(cardId);
      }
    }
  }

  /**
   * 每小时档位进度：入场 / 分批 TP(1/N) / SL。
   * @param {{ force?: boolean }} [opts]
   */
  async function runLevelProgressCheck(opts = {}) {
    if (!config.cardLevelCheckEnabled) return;
    if (!store.listCardsForProgressCheck) return;
    const intervalMs = Math.max(60_000, Number(config.cardLevelCheckMs) || 3_600_000);
    const now = Date.now();
    if (!opts.force && lastLevelCheckAt > 0 && now - lastLevelCheckAt < intervalMs) {
      return;
    }
    lastLevelCheckAt = now;

    const rows = await store.listCardsForProgressCheck({ limit: 150 });
    /** @type {Map<string, number>} */
    const priceCache = new Map();
    /** @type {Map<string, Array<{ high: number, low: number, close: number, ts: number }>>} */
    const klineCache = new Map();

    for (const row of rows) {
      const card = archiveCardToClient(row);
      if (isProgressTerminal(card.progress)) continue;
      const sym = String(card.symbol ?? "").toUpperCase();
      if (!sym) continue;
      if (String(card.assetClass ?? "crypto").toLowerCase() === "stock") {
        const prev = parseProgressJson(card.progress) ?? {};
        await store.updateSignalCard(card.id, {
          progressJson: {
            ...prev,
            status: prev.status || "watching",
            lastCheckAt: new Date().toISOString(),
            note: "price_unavailable",
          },
        });
        continue;
      }

      const startMs = cardSignalStartMs(card);
      const expired = expireProgressIfStale(card, now);
      if (expired) {
        await store.updateSignalCard(card.id, { progressJson: expired });
        log.info(`档位过期 #${card.id} ${sym} 信号超过 ${Math.round((config.cardKlineVerifyMaxAgeMs || 0) / 3600000)}h，跳过 K 线核验`);
        continue;
      }
      if (isCardVerifyStale(card, now)) continue;
      let price = priceCache.get(sym);
      if (price == null) {
        try {
          const tickPx = await fetchFuturesPrice(sym);
          price = tickPx.price;
          priceCache.set(sym, price);
        } catch (e) {
          log.debug(`档位检查取价失败 ${sym}: ${/** @type {Error} */ (e).message}`);
          continue;
        }
      }

      const kKey = `${sym}:${startMs}`;
      let klines = klineCache.get(kKey);
      if (!klines) {
        try {
          klines = await fetchFuturesKlines(sym, startMs, Date.now(), "5m");
          klineCache.set(kKey, klines);
        } catch (e) {
          log.debug(`档位检查 K 线失败 ${sym}: ${/** @type {Error} */ (e).message}`);
          klines = [];
        }
      }

      const prev = parseProgressJson(card.progress);
      const computed = evaluateCardProgress(card, { price, klines });
      const merged = mergeProgress(prev, computed);
      if (!progressChanged(prev, merged) && prev) {
        // 仅刷新 lastCheckAt / lastPrice
        await store.updateSignalCard(card.id, {
          progressJson: { ...merged, lastCheckAt: new Date().toISOString(), lastPrice: price },
        });
        continue;
      }

      await store.updateSignalCard(card.id, { progressJson: merged });
      const meaningful =
        merged.status !== "watching" ||
        Boolean(merged.entryHitAt) ||
        (merged.tpHits?.length ?? 0) > 0 ||
        Boolean(merged.slHitAt);
      if (meaningful) {
        const channelId = String(card.channelId ?? "").trim();
        const channelName = resolveCardChannelName(channelId, card.channelName);
        broadcast?.("meta", {
          kind: "card_progress",
          card: { ...card, progress: merged },
        });
        log.info(
          `档位进度 #${card.id} ${sym} channel=${channelName || channelId || "-"} ` +
            `status=${merged.status} outcome=${merged.outcome} tpHits=${merged.tpHits?.length ?? 0} ` +
            `pnl=${merged.pnlPct}%`
        );
      }
    }
  }

  /** 已入场超过评估窗口仍未决 → 批量按末价结算（默认每 4h 扫一轮） */
  async function runPendingSettleCheck() {
    if (!config.cardEvalPendingSettleEnabled) return;
    if (!store.listCardsForProgressCheck) return;
    const intervalMs = Math.max(60_000, Number(config.cardEvalPendingSettleIntervalMs) || 4 * 3_600_000);
    const now = Date.now();
    if (lastPendingSettleAt > 0 && now - lastPendingSettleAt < intervalMs) return;
    lastPendingSettleAt = now;

    const rows = await store.listCardsForProgressCheck({ limit: 200 });
    let settled = 0;
    for (const row of rows) {
      const card = archiveCardToClient(row);
      if (!isCardPendingSettleDue(card, now)) continue;
      try {
        const doc = await settleEvalPendingCard(card);
        if (doc.skipped || doc.error || !doc.ok || !doc.result) continue;
        const patch = buildEvalPendingSettlePatch(card, doc.result);
        await store.updateSignalCard(card.id, patch);
        settled += 1;
        broadcast?.("meta", {
          kind: "card_eval_pending_settle",
          cardId: card.id,
          symbol: card.symbol,
          outcome: doc.result.outcome,
          pnlPct: doc.result.pnlPct,
        });
        log.info(
          `评估待结算 #${card.id} ${card.symbol} outcome=${doc.result.outcome} pnl=${doc.result.pnlPct ?? "-"}`
        );
      } catch (e) {
        log.debug(`评估待结算失败 #${card.id}: ${/** @type {Error} */ (e).message}`);
      }
    }
    if (settled > 0) {
      log.info(`评估待结算本轮完成 settled=${settled}`);
    }
  }

  async function runBatchBacktestCheck() {
    if (!config.cardBatchBacktestEnabled) return;
    if (!store.listCardsForProgressCheck) return;
    const rows = await store.listCardsForProgressCheck({ limit: 80 });
    const now = Date.now();
    for (const row of rows) {
      const card = archiveCardToClient(row);
      if (!isBatchBacktestDue(card, now)) continue;
      try {
        const result = await runCardBatchBacktest(card, {});
        if (result.skipped || result.error) continue;
        const patch = buildBatchBacktestPatch(card, result);
        await store.updateSignalCard(card.id, patch);
        log.info(
          `批量回溯续跑 #${card.id} ${card.symbol} outcome=${result.outcome} pnl=${result.pnlPct ?? "-"}`
        );
      } catch (e) {
        log.debug(`批量回溯续跑失败 #${card.id}: ${/** @type {Error} */ (e).message}`);
      }
    }
  }

  async function runStartupPendingSettleSweep() {
    if (!config.cardEvalPendingSettleEnabled) return;
    lastPendingSettleAt = 0;
    await runPendingSettleCheck();
  }

  async function tick() {
    await runProximityCheck();
    await runLevelProgressCheck();
    await runPendingSettleCheck();
    await runBatchBacktestCheck();
    await runAutoEval();
  }

  function start() {
    if (timer) return;
    const ms = config.cardPriceMonitorIntervalMs;
    timer = setInterval(() => {
      void tick().catch((e) => log.warn(`价格监控 tick: ${/** @type {Error} */ (e).message}`));
    }, ms);
    void tick().catch((e) => log.warn(`价格监控首次: ${/** @type {Error} */ (e).message}`));
    void runStartupPendingSettleSweep().catch((e) =>
      log.warn(`评估待结算启动扫: ${/** @type {Error} */ (e).message}`)
    );

    if (config.cardTp1BreakevenEnabled && (deps.bitgetOrder || deps.weexOrder)) {
      const beMs = Math.max(10_000, Number(config.cardTp1BreakevenIntervalMs) || 30_000);
      beTimer = setInterval(() => {
        void runTp1Breakeven().catch((e) =>
          log.warn(`TP1保本 tick: ${/** @type {Error} */ (e).message}`)
        );
      }, beMs);
      void runTp1Breakeven().catch((e) =>
        log.warn(`TP1保本首次: ${/** @type {Error} */ (e).message}`)
      );
    }

    log.info(
      `卡片监控已启动 tick=${config.cardPriceMonitorIntervalMs}ms | ` +
        `接近 每${Math.round(config.cardProximityCryptoCheckMs / 60000)}min±${config.cardProximityCryptoBandPct}% | ` +
        `档位检查=${config.cardLevelCheckEnabled ? `每${Math.round((config.cardLevelCheckMs || 3600000) / 60000)}min` : "off"} | ` +
        `评估待结算=${config.cardEvalPendingSettleEnabled ? `>${Math.round((config.cardEvalPendingMaxAgeMs || 0) / 3600000)}h 每${Math.round((config.cardEvalPendingSettleIntervalMs || 0) / 3600000)}h` : "off"} | ` +
        `自动评价=${config.cardAutoEvalEnabled ? "on" : "off"}` +
        (config.cardProfitTrailEnabled
          ? ` | 盈利移损提醒=${getProfitTrailLevels().join("/")}%`
          : " | 盈利移损=off") +
        (config.cardTp1BreakevenEnabled
          ? ` | TP1保本=${Math.round((config.cardTp1BreakevenIntervalMs || 30000) / 1000)}s`
          : " | TP1保本=off") +
        (config.binanceProxy ? ` | Binance 代理 ${config.binanceProxy}` : "")
    );
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (beTimer) {
      clearInterval(beTimer);
      beTimer = null;
    }
  }

  return {
    start,
    stop,
    tick,
    runProximityCheck,
    runLevelProgressCheck,
    runAutoEval,
    runTp1Breakeven,
  };
}
