/**
 * 信号卡片 → WEEX 自动下单（分阶段市价策略，参数与 Bitget 一致）。
 */
import { createWeexClient } from "./weex-api.js";
import { getWeexTradeStatus, loadWeexTradeConfig, resolveChannelWeexTrade } from "./weex-trade-config.js";
import { loadWeexAccount, weexClientCredentialsFromAccount } from "./weex-accounts.js";
import {
  executeWeexStagedMarketOpen,
  executeWeexStagedReverse,
  executeWeexStagedTpslUpdate,
  executeWeexMoveSlToEntry,
} from "./weex-staged-order.js";
import { isStagedTradeSignal } from "./discord-signal-staged-trade.js";
import { isAutoTradeExcludedMajorSymbol } from "./trade-platform-toggles.js";
import { appendBitgetTradeAudit } from "./bitget-trade-audit-log.js";
import {
  leverageForKolvipSymbol,
  resolveKolvipBitgetPolicy,
  resolveKolvipMarginUsdt,
} from "./kolvip-bitget-autotrade.js";
import { normalizeExecution } from "./discord-signal-execution.js";
import { prepareAutoTradeForOrder } from "./telegram-auto-trade.js";
import { isShortDirection } from "./card-direction.js";
import { hasWeexSymbolExposure } from "./trade-position-guard.js";
import { applyKolvipRangeEntryGate } from "./range-entry-service.js";
import { runFixedLadderStep } from "./fixed-ladder-exchange.js";

/** @param {ReturnType<typeof import("./store.js").openStore> extends Promise<infer S> ? S : never} store @param {ReturnType<typeof import("./logger.js").createLogger>} log */
export function createWeexOrderService(store, log, deps = {}) {
  let tradeCfg = loadWeexTradeConfig();

  function reloadConfig() {
    tradeCfg = loadWeexTradeConfig();
    return tradeCfg;
  }

  /** @param {{ weexAccount?: ReturnType<typeof loadWeexAccount>; weexAccountKey?: string } | null | undefined} resolved @param {Record<string, unknown> | null | undefined} [prevOrder] */
  function credentials(resolved, prevOrder) {
    const fromPrev = String(prevOrder?.weexAccount ?? "").trim();
    const key =
      resolved?.weexAccount?.key ??
      (resolved?.weexAccountKey && String(resolved.weexAccountKey)) ??
      (fromPrev === "seven" || fromPrev === "hexin" ? fromPrev : "default");
    const account = resolved?.weexAccount ?? loadWeexAccount(/** @type {"default"|"seven"|"hexin"} */ (key));
    return weexClientCredentialsFromAccount(account);
  }

  /**
   * @param {number} cardId
   * @param {Record<string, unknown>} parsed
   * @param {Record<string, unknown>} weexOrder
   * @param {{ channelId?: string; channelName?: string; event?: string; dryRun?: boolean }} [audit]
   */
  async function persistOrderResult(cardId, parsed, weexOrder, audit = {}) {
    appendBitgetTradeAudit({
      exchange: "weex",
      event: audit.event ?? "order_persist",
      cardId,
      channelId: audit.channelId,
      channelName: audit.channelName,
      dryRun: audit.dryRun,
      executionTemplate: String(parsed.kolvipBitgetTemplate ?? ""),
      orderSizeUsdt: Number(parsed.kolvipOrderSizeUsdt ?? weexOrder.orderSizeUsdt ?? 0) || undefined,
      leverage: Number(weexOrder.leverage ?? 0) || undefined,
      symbol: String(parsed.symbol ?? weexOrder.symbol ?? ""),
      direction: String(parsed.direction ?? ""),
      bitgetOrder: weexOrder,
      meta: { status: weexOrder.status, orderId: weexOrder.orderId, kolvipPolicyKey: parsed.kolvipPolicyKey },
    });
    if (!store?.updateSignalCard) return;
    let base = parsed;
    try {
      const card = await store.getSignalCardById?.(cardId);
      const raw = card?.parsed_json ?? card?.parsedJson;
      if (raw && typeof raw === "object") base = /** @type {Record<string, unknown>} */ (raw);
      else if (typeof raw === "string") {
        try {
          base = JSON.parse(raw);
        } catch {
          base = parsed;
        }
      }
    } catch {
      base = parsed;
    }
    const next = { ...base, weexOrder };
    try {
      await store.updateSignalCard(cardId, { parsedJson: next });
    } catch (e) {
      log.warn(`WEEX 下单结果写入卡片失败 #${cardId}: ${/** @type {Error} */ (e).message}`);
    }
  }

  async function runStagedTrade(input) {
    const creds = credentials(input.resolved, input.prevWeexOrder ?? null);
    if (!creds) {
      const acc = input.resolved?.weexAccountKey ?? "default";
      log.warn(`WEEX 未配置 API 密钥（账户 ${acc}），跳过 card=#${input.cardId}`);
      return { skipped: "credentials_missing" };
    }

    const client = createWeexClient(creds);
    const channelTrade = /** @type {Record<string, unknown>} */ ({ ...input.resolved.channel });
    const dryRun = input.resolved.dryRun;

    /** @type {Awaited<ReturnType<typeof executeWeexStagedMarketOpen>>} */
    let result;
    try {
      if (input.isReverse && input.prevWeexOrder) {
        result = await executeWeexStagedReverse(client, {
          prevOrder: input.prevWeexOrder,
          parsed: input.parsed,
          channelTrade,
          cardId: input.cardId,
          dryRun,
        });
      } else if (input.parsed.signalPhase === "open" || input.parsed.awaitingTpsl) {
        result = await executeWeexStagedMarketOpen(client, {
          parsed: input.parsed,
          channelTrade,
          cardId: input.cardId,
          dryRun,
          log,
        });
      } else if (
        (input.parsed.signalPhase === "full" || input.parsed.signalPhase === "tpsl") &&
        input.prevWeexOrder
      ) {
        result = await executeWeexStagedTpslUpdate(client, {
          prevOrder: input.prevWeexOrder,
          parsed: input.parsed,
          channelTrade,
          cardId: input.cardId,
          dryRun,
        });
      } else if (input.parsed.signalPhase === "full") {
        result = await executeWeexStagedMarketOpen(client, {
          parsed: input.parsed,
          channelTrade,
          cardId: input.cardId,
          dryRun,
          log,
        });
        if (result.ok && result.record) {
          const tpsl = await executeWeexStagedTpslUpdate(client, {
            prevOrder: result.record,
            parsed: input.parsed,
            channelTrade,
            cardId: input.cardId,
            dryRun,
          });
          if (tpsl.ok && tpsl.record) result.record = tpsl.record;
        }
      } else {
        return { skipped: "staged_phase_unknown" };
      }
    } catch (e) {
      const error = String(/** @type {Error} */ (e).message ?? e);
      log.warn(`WEEX 分阶段下单异常 card=#${input.cardId}: ${error}`);
      await persistOrderResult(input.cardId, input.parsed, {
        status: "failed",
        reason: "exception",
        error,
        staged: true,
        exchange: "weex",
        symbol: String(input.parsed?.symbol ?? ""),
        at: new Date().toISOString(),
      });
      return { failed: true, reason: "exception", error };
    }

    if (!result.ok) {
      await persistOrderResult(input.cardId, input.parsed, {
        status: "failed",
        reason: result.reason,
        error: result.error ?? null,
        staged: true,
        exchange: "weex",
        at: new Date().toISOString(),
      });
      return { failed: true, reason: result.reason, error: result.error };
    }

    const record = {
      ...result.record,
      channelId: input.channelId,
      channelName: input.channelName ?? input.resolved.channel.name,
      weexAccount: input.resolved.weexAccountKey ?? input.resolved.weexAccount?.key ?? "default",
    };
    await persistOrderResult(input.cardId, input.parsed, record);
    log.info(
      `WEEX 分阶段 ${record.status} card=#${input.cardId} ${record.symbol ?? ""} ${input.isReverse ? "(反手)" : ""}${record.leverage ? ` lev=${record.leverage}x` : ""}`
    );
    if (record.status === "tpsl_partial" && record.tpslErrors) {
      log.warn(`WEEX TP/SL 部分失败 card=#${input.cardId}: ${JSON.stringify(record.tpslErrors)}`);
    }
    return { staged: true, record };
  }

  async function onSignalCardCreated(input) {
    reloadConfig();
    const resolved = resolveChannelWeexTrade(input.channelId, tradeCfg, input.channelName);
    if (!resolved) return { skipped: "channel_not_configured" };

    const kolvipPolicy = resolveKolvipBitgetPolicy(input.channelId, input.channelName);
    const autoTradeSym = String(input.symbol ?? input.parsed?.symbol ?? "").trim();
    let parsed = { ...(input.parsed ?? {}) };
    let executionJson = input.executionJson ?? parsed.execution ?? null;
    if (kolvipPolicy) {
      resolved.channel.leverage = leverageForKolvipSymbol(autoTradeSym, kolvipPolicy);
      resolved.channel.orderSizeUsdt = kolvipPolicy.orderSizeUsdt;
      parsed.kolvipBitgetTemplate = resolved.channel.executionTemplate;
      parsed.kolvipOrderSizeUsdt = resolveKolvipMarginUsdt(parsed, resolved.channel);
      parsed.kolvipPolicyKey = resolved.channel.kolvipPolicyKey;
      const ex0 = normalizeExecution(executionJson, parsed);
      const prepared = await prepareAutoTradeForOrder(parsed, ex0, autoTradeSym);
      parsed = prepared.parsed;
      executionJson = prepared.execution;
      input = { ...input, parsed, executionJson };
    }

    if (isAutoTradeExcludedMajorSymbol(autoTradeSym)) {
      log.info(`WEEX 跳过主流币自动交易 symbol=${autoTradeSym} card=#${input.cardId}`);
      return { skipped: "major_symbol_excluded", symbol: autoTradeSym };
    }
    const kolvipFull =
      Boolean(kolvipPolicy) && !isStagedTradeSignal(parsed) && resolved.channel.stagedTrade !== true;
    if (!isStagedTradeSignal(parsed) && !resolved.channel.stagedTrade && !kolvipPolicy) {
      return { skipped: "not_staged_signal" };
    }
    if (kolvipFull) {
      parsed = { ...parsed, signalPhase: "full", orderMode: "market" };
      input = { ...input, parsed };
    }
    if (kolvipPolicy && deps.rangeEntry && !input.isReverse && input.skipRangeEntry !== true) {
      const gate = await applyKolvipRangeEntryGate(
        deps.rangeEntry,
        {
          exchange: "weex",
          cardId: input.cardId,
          channelId: input.channelId,
          channelName: input.channelName,
          parsed: input.parsed,
          executionJson: input.executionJson,
          channelTrade: resolved.channel,
          dryRun: resolved.dryRun === true,
        },
        async (record) => {
          await persistOrderResult(
            input.cardId,
            input.parsed,
            { ...record, exchange: "weex" },
            {
              channelId: input.channelId,
              channelName: input.channelName,
              event: "range_entry",
              dryRun: resolved.dryRun === true,
            }
          );
        }
      );
      if (gate.action === "waiting") {
        log.info(
          `WEEX 区间入场等待 card=#${input.cardId} ${autoTradeSym} ${gate.range ? `${gate.range.low}-${gate.range.high}` : ""} mark=${gate.mark ?? "n/a"}`
        );
        return { skipped: "range_waiting", range: gate.range, mark: gate.mark };
      }
      if (gate.action === "skipped") {
        log.info(`WEEX 区间入场跳过 card=#${input.cardId} ${autoTradeSym} reason=${gate.reason}`);
        return { skipped: gate.reason ?? "range_skipped" };
      }
    }
    return runStagedTrade({
      cardId: input.cardId,
      channelId: input.channelId,
      parsed: input.parsed,
      channelName: input.channelName,
      resolved,
      isReverse: input.isReverse,
      prevWeexOrder: input.prevWeexOrder ?? null,
    });
  }

  async function onTpslUpdate(input) {
    reloadConfig();
    const resolved = resolveChannelWeexTrade(input.channelId, tradeCfg, input.channelName);
    if (!resolved) return { skipped: "channel_not_configured" };

    let prevWeex = input.prevWeexOrder ?? null;
    if (!prevWeex || typeof prevWeex !== "object") {
      const card = await store.getSignalCardById?.(input.cardId);
      const prevParsed = card?.parsed_json ?? card?.parsedJson;
      if (prevParsed && typeof prevParsed === "object") {
        prevWeex = /** @type {Record<string, unknown>} */ (prevParsed).weexOrder ?? null;
      } else if (typeof prevParsed === "string") {
        try {
          prevWeex = JSON.parse(prevParsed)?.weexOrder ?? null;
        } catch {
          prevWeex = null;
        }
      }
    }

    if (!prevWeex || typeof prevWeex !== "object") {
      log.info(`WEEX TP/SL 更新跳过 card=#${input.cardId}：无开仓记录`);
      return { skipped: "no_open_order" };
    }

    return runStagedTrade({
      cardId: input.cardId,
      channelId: input.channelId,
      parsed: input.parsed,
      channelName: input.channelName,
      resolved,
      prevWeexOrder: /** @type {Record<string, unknown>} */ (prevWeex),
    });
  }

  async function testConnection(accountKey = "default") {
    const creds = credentials({ weexAccountKey: accountKey }, null);
    if (!creds) return { ok: false, error: "credentials_missing" };
    try {
      const client = createWeexClient(creds);
      return { ok: true, response: await client.ping() };
    } catch (e) {
      return { ok: false, error: String(/** @type {Error} */ (e).message ?? e) };
    }
  }

  /**
   * TP1 触达 → 止损移至开仓价（保本）。
   * @param {{ cardId: number; parsed: Record<string, unknown>; dryRun?: boolean }} input
   */
  /**
   * 固定阶梯：前一半 +10% 止盈单成交后，把剩余仓位止损移到成本价。
   * @param {{ cardId: number; parsed: Record<string, unknown>; price: number; dryRun?: boolean }} input
   */
  async function onFixedLadderStep(input) {
    const prev =
      input.parsed?.weexOrder && typeof input.parsed.weexOrder === "object"
        ? /** @type {Record<string, unknown>} */ (input.parsed.weexOrder)
        : null;
    if (!prev) return { skipped: "no_weex_order" };
    const accKey = String(prev.weexAccount ?? "default");
    const accountCfg = loadWeexAccount(
      accKey === "seven" || accKey === "hexin" ? accKey : "default"
    );
    const dryRun =
      input.dryRun === true || String(prev.status) === "dry_run" || accountCfg.dryRun === true;
    const creds = credentials({ weexAccountKey: accKey }, prev);
    if (!creds && !dryRun) return { skipped: "credentials_missing" };
    const client = creds ? createWeexClient(creds) : null;
    const result = await runFixedLadderStep("weex", client, {
      prevOrder: prev,
      cardId: input.cardId,
      price: input.price,
      dryRun,
      log,
    });
    if (result.record) {
      await persistOrderResult(input.cardId, input.parsed, result.record);
    }
    if (result.ok && !result.skipped) {
      log.info(
        `WEEX 固定阶梯 ${result.action} card=#${input.cardId} ${result.record?.symbol ?? ""} SL→${result.record?.stopLossPrice ?? ""}`
      );
    } else if (!result.ok) {
      log.warn(`WEEX 固定阶梯处理失败 card=#${input.cardId}: ${result.error ?? result.reason}`);
    }
    return result;
  }

  async function onTp1Breakeven(input) {
    const prev =
      input.parsed?.weexOrder && typeof input.parsed.weexOrder === "object"
        ? /** @type {Record<string, unknown>} */ (input.parsed.weexOrder)
        : null;
    if (!prev) return { skipped: "no_weex_order" };

    const accKey = String(prev.weexAccount ?? "default");
    const creds = credentials({ weexAccountKey: accKey }, prev);
    if (!creds) return { skipped: "credentials_missing" };

    const accountCfg = loadWeexAccount(
      accKey === "seven" || accKey === "hexin" ? accKey : "default"
    );
    const dryRun =
      input.dryRun === true ||
      String(prev.status) === "dry_run" ||
      accountCfg.dryRun === true;

    const client = createWeexClient(creds);
    const result = await executeWeexMoveSlToEntry(client, {
      prevOrder: prev,
      parsed: input.parsed,
      cardId: input.cardId,
      dryRun,
    });

    if (result.record) {
      await persistOrderResult(input.cardId, input.parsed, result.record);
    }
    if (result.ok && !result.skipped) {
      log.info(
        `WEEX TP1保本 card=#${input.cardId} ${result.record?.symbol ?? ""} SL→${result.record?.breakevenEntryPrice ?? ""}`
      );
    } else if (!result.ok) {
      log.warn(`WEEX TP1保本失败 card=#${input.cardId}: ${result.error ?? result.reason}`);
    }
    return result;
  }

  /**
   * @param {{ cardId: number; channelId?: string; channelName?: string; symbol: string; direction?: string; parsed?: Record<string, unknown> }} input
   */
  async function closeCopyLeadMirror(input) {
    reloadConfig();
    const resolved = resolveChannelWeexTrade(input.channelId, tradeCfg, input.channelName);
    if (!resolved) return { skipped: "channel_not_configured" };
    const sym = String(input.symbol ?? input.parsed?.symbol ?? "").trim();
    if (!sym) return { skipped: "symbol_missing" };
    const direction = String(input.direction ?? input.parsed?.direction ?? "");
    const holdSide = isShortDirection(direction) ? "short" : "long";
    const parsed = input.parsed && typeof input.parsed === "object" ? input.parsed : {};
    if (resolved.dryRun) {
      await persistOrderResult(
        input.cardId,
        parsed,
        { status: "dry_run_close", symbol: sym, holdSide, exchange: "weex", at: new Date().toISOString() },
        { channelId: input.channelId, channelName: input.channelName, event: "copy_close", dryRun: true },
      );
      return { closed: true, dryRun: true };
    }
    const creds = credentials(resolved, null);
    if (!creds) return { skipped: "credentials_missing" };
    const client = createWeexClient(creds);
    try {
      const has = await hasWeexSymbolExposure(client, { symbol: sym, holdSide });
      if (!has) {
        return { skipped: "no_position_to_close", symbol: sym, holdSide };
      }
      const closeResp = await client.closePositions({ symbol: sym });
      await persistOrderResult(
        input.cardId,
        parsed,
        {
          status: "copy_close_placed",
          phase: "close",
          symbol: sym,
          holdSide,
          exchange: "weex",
          closeResponse: closeResp,
          at: new Date().toISOString(),
        },
        { channelId: input.channelId, channelName: input.channelName, event: "copy_close" },
      );
      log.info(`WEEX 跟单平仓 ${sym} ${holdSide} card=#${input.cardId}`);
      return { closed: true, response: closeResp };
    } catch (e) {
      const errMsg = String(/** @type {Error} */ (e).message ?? e);
      await persistOrderResult(
        input.cardId,
        parsed,
        {
          status: "failed",
          reason: "close_failed",
          error: errMsg,
          exchange: "weex",
          at: new Date().toISOString(),
        },
        { channelId: input.channelId, channelName: input.channelName, event: "copy_close" },
      );
      return { failed: true, reason: "close_failed", error: errMsg };
    }
  }

  async function openPendingRangeEntry(item) {
    return onSignalCardCreated({
      cardId: Number(item.cardId),
      channelId: String(item.channelId ?? ""),
      channelName: String(item.channelName ?? ""),
      parsed: item.parsed && typeof item.parsed === "object"
        ? /** @type {Record<string, unknown>} */ (item.parsed)
        : {},
      executionJson: item.executionJson ?? null,
      symbol: String(item.symbol ?? ""),
      skipRangeEntry: true,
    });
  }

  if (deps.rangeEntry && typeof deps.rangeEntry.registerExchange === "function") {
    deps.rangeEntry.registerExchange("weex", {
      hasExposure: async (symbol, direction) => {
        const creds = credentials({ weexAccountKey: "default" }, null);
        if (!creds || !symbol) return false;
        const client = createWeexClient(creds);
        return hasWeexSymbolExposure(client, {
          symbol,
          holdSide: isShortDirection(direction) ? "short" : "long",
        });
      },
      openPending: openPendingRangeEntry,
    });
  }

  return {
    onSignalCardCreated,
    closeCopyLeadMirror,
    onTpslUpdate,
    onTp1Breakeven,
    onFixedLadderStep,
    reloadConfig,
    getStatus: getWeexTradeStatus,
    testConnection,
    get tradeConfig() {
      return tradeCfg;
    },
  };
}
