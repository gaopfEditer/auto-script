/**

 * 信号卡片建卡后 → Bitget 自动下单（含分阶段市价策略）。

 */

import { config } from "./config.js";

import { createBitgetClient } from "./bitget-api.js";

import { buildBitgetOrderPlan } from "./bitget-order-from-signal.js";

import {

  getBitgetTradeStatus,

  loadBitgetTradeConfig,

  resolveChannelBitgetTrade,

} from "./bitget-trade-config.js";

import {

  executeStagedMarketOpen,

  executeStagedReverse,

  executeStagedTpslUpdate,

  executeBitgetMoveSlToEntry,

  hasBitgetSymbolExposure,

} from "./bitget-staged-order.js";

import { isStagedTradeSignal } from "./discord-signal-staged-trade.js";
import { normalizeExecution } from "./discord-signal-execution.js";
import {
  fillMissingAutoTradeTpslAtMark,
  prepareAutoTradeForOrder,
  telegramTradeRequiresStopLoss,
} from "./telegram-auto-trade.js";
import { normalizeSymbol } from "./card-fields.js";

import { isAutoTradeExcludedMajorSymbol } from "./trade-platform-toggles.js";
import { appendBitgetTradeAudit } from "./bitget-trade-audit-log.js";
import { leverageForKolvipSymbol, resolveKolvipBitgetPolicy } from "./kolvip-bitget-autotrade.js";
import { STAGED_TP_PARTIAL_RATIOS } from "./discord-signal-staged-trade.js";
import { isShortDirection } from "./card-direction.js";
import { applyKolvipRangeEntryGate } from "./range-entry-service.js";
import {
  ensureBitgetPositionTpslAfterOpen,
  enrichBitgetContractMeta,
  placeBitgetOpenWithPresets,
  placeBitgetPartialTakeProfits,
  resolveOpenTpslPrices,
} from "./bitget-tpsl-guard.js";
import { computeFixedLadderPrices } from "./fixed-ladder-exit.js";
import { attachFixedLadderAfterOpen, runFixedLadderStep } from "./fixed-ladder-exchange.js";



/**

 * @param {ReturnType<typeof import("./store.js").openStore> extends Promise<infer S> ? S : never} store

 * @param {ReturnType<typeof import("./logger.js").createLogger>} log

 */

export function createBitgetOrderService(store, log, deps = {}) {

  let tradeCfg = loadBitgetTradeConfig();



  function reloadConfig() {

    tradeCfg = loadBitgetTradeConfig();

    return tradeCfg;

  }



  /** @returns {import("./bitget-api.js").BitgetCredentials | null} */

  function credentials() {

    const key = config.bitgetApiKey;

    const secret = config.bitgetApiSecret;

    const passphrase = config.bitgetPassphrase;

    if (!key || !secret || !passphrase) return null;

    return {

      apiKey: key,

      apiSecret: secret,

      passphrase,

      baseUrl: config.bitgetBaseUrl,

      timeoutMs: config.bitgetRequestTimeoutMs,

    };

  }



  /**

   * @param {number} cardId

   * @param {Record<string, unknown>} parsed

   * @param {Record<string, unknown>} bitgetOrder

   */

  /**
   * @param {number} cardId
   * @param {Record<string, unknown>} parsed
   * @param {Record<string, unknown>} bitgetOrder
   * @param {{ channelId?: string; channelName?: string; event?: string; dryRun?: boolean }} [audit]
   */
  async function persistOrderResult(cardId, parsed, bitgetOrder, audit = {}) {
    const executionTemplate = String(
      parsed.kolvipBitgetTemplate ?? parsed.executionTemplate ?? audit.event ?? ""
    );
    const enriched = { ...parsed, bitgetOrder };
    if (executionTemplate) enriched.kolvipBitgetTemplate = executionTemplate;

    appendBitgetTradeAudit({
      exchange: "bitget",
      event: audit.event ?? "order_persist",
      cardId,
      channelId: audit.channelId,
      channelName: audit.channelName,
      dryRun: audit.dryRun,
      executionTemplate: String(parsed.kolvipBitgetTemplate ?? ""),
      orderSizeUsdt: Number(parsed.kolvipOrderSizeUsdt ?? bitgetOrder.orderSizeUsdt ?? 0) || undefined,
      leverage: Number(bitgetOrder.leverage ?? 0) || undefined,
      symbol: String(parsed.symbol ?? ""),
      direction: String(parsed.direction ?? ""),
      bitgetOrder,
      meta: {
        status: bitgetOrder.status,
        orderId: bitgetOrder.orderId,
        kolvipPolicyKey: parsed.kolvipPolicyKey,
      },
    });

    if (!store?.updateSignalCard) return;

    const next = enriched;

    try {
      await store.updateSignalCard(cardId, { parsedJson: next });
    } catch (e) {
      log.warn(`Bitget 下单结果写入卡片失败 #${cardId}: ${/** @type {Error} */ (e).message}`);
    }
  }



  /**

   * @param {{

   *   cardId: number;

   *   channelId: string;

   *   parsed: Record<string, unknown>;

   *   channelName?: string;

   *   resolved: NonNullable<ReturnType<typeof resolveChannelBitgetTrade>>;

   *   prevBitgetOrder?: Record<string, unknown> | null;

   *   isReverse?: boolean;

   *   executionJson?: unknown;

   * }} input

   */

  async function runStagedTrade(input) {

    const creds = credentials();

    if (!creds) {

      log.warn(`Bitget 未配置 API 密钥，跳过 card=#${input.cardId}`);

      return { skipped: "credentials_missing" };

    }



    const client = createBitgetClient(creds);

    const channelTrade = /** @type {Record<string, unknown>} */ ({ ...input.resolved.channel });

    const dryRun = input.resolved.dryRun;



    let result;

    if (input.isReverse && input.prevBitgetOrder) {

      result = await executeStagedReverse(client, {

        prevOrder: input.prevBitgetOrder,

        parsed: input.parsed,

        channelTrade,

        cardId: input.cardId,

        dryRun,

        log,

      });

    } else if (input.parsed.signalPhase === "open" || input.parsed.awaitingTpsl) {

      result = await executeStagedMarketOpen(client, {

        parsed: input.parsed,

        channelTrade,

        cardId: input.cardId,

        dryRun,

        log,

        executionJson: input.executionJson,

      });

    } else if (
      (input.parsed.signalPhase === "full" || input.parsed.signalPhase === "tpsl") &&
      input.prevBitgetOrder
    ) {
      result = await executeStagedTpslUpdate(client, {
        prevOrder: input.prevBitgetOrder,
        parsed: input.parsed,
        channelTrade,
        cardId: input.cardId,
        dryRun,
      });
    } else if (input.parsed.signalPhase === "full") {

      result = await executeStagedMarketOpen(client, {

        parsed: input.parsed,

        channelTrade,

        cardId: input.cardId,

        dryRun,

        log,

        executionJson: input.executionJson,

      });

      if (result.ok && result.record) {

        const tpsl = await executeStagedTpslUpdate(client, {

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



    if (!result.ok) {

      log.warn(

        `Bitget 分阶段失败 card=#${input.cardId} reason=${result.reason} attempts=${result.attempts ?? "-"} err=${result.error ?? "-"}`

      );

      await persistOrderResult(input.cardId, input.parsed, {

        status: "failed",

        reason: result.reason,

        error: result.error ?? null,

        attempts: result.attempts ?? null,

        staged: true,

        at: new Date().toISOString(),

      });

      return { failed: true, reason: result.reason, error: result.error, attempts: result.attempts };

    }



    const record = {

      ...result.record,

      channelId: input.channelId,

      channelName: input.channelName ?? input.resolved.channel.name,

    };

    await persistOrderResult(input.cardId, input.parsed, record);

    log.info(

      `Bitget 分阶段 ${record.status} card=#${input.cardId} ${record.symbol ?? ""} ${input.isReverse ? "(反手)" : ""}${record.leverage ? ` lev=${record.leverage}x` : ""}${record.openAttempts ? ` attempts=${record.openAttempts}` : ""}`

    );

    if (record.status === "tpsl_partial" && record.tpslErrors) {

      log.warn(`Bitget TP/SL 部分失败 card=#${input.cardId}: ${JSON.stringify(record.tpslErrors)}`);

    }

    return { staged: true, record };

  }



  /**

   * @param {{

   *   cardId: number;

   *   channelId: string;

   *   parsed: Record<string, unknown>;

   *   executionJson: unknown;

   *   symbol?: string;

   *   channelName?: string;

   *   isReverse?: boolean;

   *   prevBitgetOrder?: Record<string, unknown> | null;

   *   linkedCardId?: number;

   * }} input

   */

  async function onSignalCardCreated(input) {

    reloadConfig();

    const resolved = resolveChannelBitgetTrade(
      input.channelId,
      tradeCfg,
      undefined,
      input.channelName
    );

    if (!resolved) return { skipped: "channel_not_configured" };

    const autoTradeSym = String(input.symbol ?? input.parsed?.symbol ?? "").trim();
    const kolvipPolicy = resolveKolvipBitgetPolicy(input.channelId, input.channelName);
    if (kolvipPolicy) {
      resolved.channel.leverage = leverageForKolvipSymbol(autoTradeSym, kolvipPolicy);
      resolved.channel.orderSizeUsdt = kolvipPolicy.orderSizeUsdt;
    }

    let parsed = { ...(input.parsed ?? {}) };
    if (resolved.channel.executionTemplate) {
      parsed.kolvipBitgetTemplate = resolved.channel.executionTemplate;
      parsed.kolvipOrderSizeUsdt = resolved.channel.orderSizeUsdt;
      parsed.kolvipPolicyKey = resolved.channel.kolvipPolicyKey;
    }
    let executionJson = input.executionJson;
    const ex0 = normalizeExecution(executionJson, parsed);
    const prepared = await prepareAutoTradeForOrder(parsed, ex0, autoTradeSym);
    parsed = prepared.parsed;
    executionJson = prepared.execution;
    input = { ...input, parsed, executionJson };

    if (isAutoTradeExcludedMajorSymbol(autoTradeSym)) {

      log.info(`Bitget 跳过主流币自动交易 symbol=${autoTradeSym} card=#${input.cardId}`);

      return { skipped: "major_symbol_excluded", symbol: autoTradeSym };

    }

    const isStaged = isStagedTradeSignal(parsed) || resolved.channel.stagedTrade;
    let exAfterPrepare = normalizeExecution(executionJson, parsed);
    if (!telegramTradeRequiresStopLoss(exAfterPrepare)) {
      const credsForMark = credentials();
      if (credsForMark) {
        const sym = normalizeSymbol(autoTradeSym || String(parsed.symbol ?? ""));
        const productType = String(resolved.channel.productType ?? "USDT-FUTURES");
        if (sym) {
          try {
            const markClient = createBitgetClient(credsForMark);
            const ticker = await markClient.getMixTicker({ symbol: sym, productType });
            const mark = Number(ticker?.markPrice ?? ticker?.lastPr ?? 0);
            if (mark > 0) {
              const filled = fillMissingAutoTradeTpslAtMark(parsed, exAfterPrepare, mark);
              parsed = filled.parsed;
              executionJson = filled.execution;
              exAfterPrepare = normalizeExecution(executionJson, parsed);
              input = { ...input, parsed, executionJson };
            }
          } catch (e) {
            log.warn(
              `Bitget 拉标记价补止盈止损失败 card=#${input.cardId}: ${/** @type {Error} */ (e).message}`
            );
          }
        }
      }
    }
    if (!telegramTradeRequiresStopLoss(exAfterPrepare) && !isStaged) {
      log.warn(
        `Bitget 跳过 card=#${input.cardId}：无法计算止损（默认 5%），未发送市价单`
      );
      await persistOrderResult(input.cardId, parsed, {
        status: "skipped",
        reason: "missing_stop_loss",
        at: new Date().toISOString(),
      });
      return { skipped: "missing_stop_loss" };
    }

    if (kolvipPolicy && deps.rangeEntry && !input.isReverse && input.skipRangeEntry !== true) {
      const gate = await applyKolvipRangeEntryGate(
        deps.rangeEntry,
        {
          exchange: "bitget",
          cardId: input.cardId,
          channelId: input.channelId,
          channelName: input.channelName,
          parsed,
          executionJson,
          channelTrade: resolved.channel,
          dryRun: resolved.dryRun === true,
        },
        async (record) => {
          await persistOrderResult(
            input.cardId,
            parsed,
            { ...record, exchange: "bitget" },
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
          `Bitget 区间入场等待 card=#${input.cardId} ${autoTradeSym} ${gate.range ? `${gate.range.low}-${gate.range.high}` : ""} mark=${gate.mark ?? "n/a"}`
        );
        return { skipped: "range_waiting", range: gate.range, mark: gate.mark };
      }
      if (gate.action === "skipped") {
        log.info(`Bitget 区间入场跳过 card=#${input.cardId} ${autoTradeSym} reason=${gate.reason}`);
        return { skipped: gate.reason ?? "range_skipped" };
      }
    }

    if (isStaged) {

      return runStagedTrade({

        cardId: input.cardId,

        channelId: input.channelId,

        parsed,

        channelName: input.channelName,

        resolved,

        isReverse: input.isReverse,

        prevBitgetOrder: input.prevBitgetOrder ?? null,

        executionJson,

      });

    }



    const creds = credentials();

    if (!creds) {

      log.warn(`Bitget 未配置 API 密钥，跳过下单 card=#${input.cardId}`);

      return { skipped: "credentials_missing" };

    }



    const built = buildBitgetOrderPlan({

      parsed,

      executionJson,

      channelTrade: resolved.channel,

      cardId: input.cardId,

    });



    if (!built.ok) {

      log.info(

        `Bitget 跳过 card=#${input.cardId} channel=${input.channelId} reason=${built.reason} symbol=${input.symbol ?? ""}`

      );

      await persistOrderResult(input.cardId, parsed, {

        status: "skipped",

        reason: built.reason,

        at: new Date().toISOString(),

      });

      return { skipped: built.reason };

    }



    const { plan } = built;

    /** @type {Record<string, unknown>} */

    const orderRecord = {

      status: resolved.dryRun ? "dry_run" : "pending",

      channelId: input.channelId,

      channelName: input.channelName ?? resolved.channel.name,

      plan: {

        symbol: plan.symbol,

        side: plan.side,

        orderType: plan.orderType,

        price: plan.price,

        size: plan.size,

        leverage: plan.leverage,

        takeProfitPrice: plan.takeProfitPrice,

        stopLossPrice: plan.stopLossPrice,

        orderSizeUsdt: plan.orderSizeUsdt,

      },

      at: new Date().toISOString(),

    };



    if (resolved.dryRun) {

      log.info(

        `[dry-run] Bitget 下单 card=#${input.cardId} ${plan.symbol} ${plan.side} size=${plan.size} price=${plan.price ?? "market"} lev=${plan.leverage}x`

      );

      orderRecord.status = "dry_run";

      await attachFixedLadderAfterOpen(
        "bitget",
        null,
        Object.assign(orderRecord, {
          fillPrice: Number(plan.refPrice ?? 0),
          holdSide: plan.side === "buy" ? "long" : "short",
          size: plan.size,
          symbol: plan.symbol,
        }),
        { cardId: input.cardId, dryRun: true }
      );

      await persistOrderResult(input.cardId, input.parsed, orderRecord);

      return { dryRun: true, plan };

    }



    const client = createBitgetClient(creds);

    try {

      await client.ensureLeverage({

        symbol: plan.symbol,

        productType: plan.productType,

        marginCoin: plan.marginCoin,

        leverage: plan.leverage,

        holdSide: plan.side === "buy" ? "long" : "short",

        marginMode: plan.marginMode,

      });

    } catch (e) {

      const errMsg = String(/** @type {Error} */ (e).message ?? e);

      log.warn(`Bitget 设置杠杆失败，取消下单: ${errMsg}`);

      await persistOrderResult(input.cardId, input.parsed, {

        status: "failed",

        reason: "set_leverage_failed",

        error: errMsg,

        at: new Date().toISOString(),

      });

      return { failed: true, reason: "set_leverage_failed", error: errMsg };

    }



    try {

      const holdSide = plan.side === "buy" ? "long" : "short";

      try {
        if (
          await hasBitgetSymbolExposure(client, {
            symbol: plan.symbol,
            productType: plan.productType,
            holdSide,
            marginCoin: plan.marginCoin,
          })
        ) {
          log.info(`Bitget 跳过重复仓位 card=#${input.cardId} ${plan.symbol} ${holdSide}`);
          await persistOrderResult(input.cardId, input.parsed, {
            status: "skipped",
            reason: "duplicate_position",
            at: new Date().toISOString(),
          });
          return { skipped: "duplicate_position" };
        }
      } catch {
        /* 查仓失败则继续 */
      }

      const maxAttempts = 3;

      /** @type {string[]} */

      const attemptErrors = [];

      let placedOk = false;

      let orderId = null;

      let lastResp = null;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {

        if (attempt > 1) {

          try {

            if (

              await hasBitgetSymbolExposure(client, {

                symbol: plan.symbol,

                productType: plan.productType,

                holdSide,

                marginCoin: plan.marginCoin,

              })

            ) {

              placedOk = true;

              orderRecord.openRecoveredFromQuery = true;

              break;

            }

          } catch {

            /* continue */

          }

          await new Promise((r) => setTimeout(r, 400 * attempt));

        }

        try {

          const clientOid = `${String(plan.clientOid)}-r${attempt}`.slice(0, 50);

          const openBase = {

            symbol: plan.symbol,

            productType: plan.productType,

            marginMode: plan.marginMode,

            marginCoin: plan.marginCoin,

            size: plan.size,

            side: plan.side,

            tradeSide: plan.tradeSide,

            orderType: plan.orderType,

            price: plan.price != null ? String(plan.price) : undefined,

            clientOid,

          };

          let refForTpsl = Number(plan.price ?? 0);
          if (!Number.isFinite(refForTpsl) || refForTpsl <= 0) {
            const ticker = await client.getMixTicker({ symbol: plan.symbol, productType: plan.productType });
            refForTpsl = Number(ticker?.markPrice ?? ticker?.lastPr ?? 0);
          }

          // 固定规则：按开仓参考价 ∓10% 止损，忽略信号自带止损；不预设整仓止盈
          const ladderAtOpen = computeFixedLadderPrices(
            refForTpsl,
            String(plan.direction ?? input.parsed?.direction ?? "") || holdSide
          );
          const tpslResolved = {
            stopLossStr: ladderAtOpen ? ladderAtOpen.stopLoss : "",
            stopLossPrice: ladderAtOpen ? Number(ladderAtOpen.stopLoss) : 0,
            takeProfitStr: "",
            takeProfits: [],
          };

          const presetResult = await placeBitgetOpenWithPresets(client, {

            openBase,

            symbol: plan.symbol,

            productType: plan.productType,

            marginCoin: plan.marginCoin,

            holdSide,

            direction: String(plan.direction ?? input.parsed?.direction ?? ""),

            size: plan.size,

            initialSlPct: Number(resolved.channel.initialSlPct ?? 5),

            stopLossStr: tpslResolved.stopLossStr || plan.stopLossPrice,

            takeProfitStr: plan.takeProfitPrice ?? tpslResolved.takeProfitStr,

            parsed: input.parsed,

            executionJson,

            fetchMark: async () => {

              const ticker = await client.getMixTicker({ symbol: plan.symbol, productType: plan.productType });

              const p = Number(ticker?.markPrice ?? ticker?.lastPr ?? 0);

              return Number.isFinite(p) && p > 0 ? p : null;

            },

          });

          if (!presetResult.ok) {

            attemptErrors.push(

              `attempt ${attempt}: ${presetResult.reason} ${(presetResult.presetErrors ?? []).join("; ")}`

            );

            continue;

          }

          const resp = presetResult.openResp;

          const data = resp && typeof resp === "object" && "data" in resp ? /** @type {Record<string, unknown>} */ (resp.data) : {};

          orderId = data.orderId ?? data.order_id ?? null;

          lastResp = resp;

          orderRecord.presetStopLossPrice = presetResult.presetStopLossPrice;

          orderRecord.presetStopSurplusPrice = presetResult.presetStopSurplusPrice;

          orderRecord.takeProfits = [];
          orderRecord.fillPrice = refForTpsl;
          orderRecord.holdSide = holdSide;
          orderRecord.size = plan.size;
          orderRecord.symbol = plan.symbol;
          orderRecord.marginMode = plan.marginMode;
          orderRecord.productType = plan.productType;

          await new Promise((r) => setTimeout(r, 500 * attempt));

          const exposed = await hasBitgetSymbolExposure(client, {

            symbol: plan.symbol,

            productType: plan.productType,

            holdSide,

            marginCoin: plan.marginCoin,

          });

          if (exposed) {

            placedOk = true;

            orderRecord.status = "placed";

            orderRecord.orderId = orderId;

            orderRecord.clientOid = clientOid;

            orderRecord.response = resp;

            orderRecord.openAttempts = attempt;

            break;

          }

          attemptErrors.push(`attempt ${attempt}: api ok but no position/pending`);

        } catch (e) {

          attemptErrors.push(`attempt ${attempt}: ${String(/** @type {Error} */ (e).message ?? e)}`);

        }

      }

      if (!placedOk) {

        const errMsg = attemptErrors.join(" | ") || "place failed after retries";

        log.warn(`Bitget 下单失败（已重试 ${maxAttempts} 次） card=#${input.cardId}: ${errMsg}`);

        orderRecord.status = "failed";

        orderRecord.reason = "place_failed";

        orderRecord.error = errMsg;

        orderRecord.attempts = maxAttempts;

        await persistOrderResult(input.cardId, input.parsed, orderRecord);

        return { failed: true, reason: "place_failed", error: errMsg };

      }

      if (!orderRecord.status) {

        orderRecord.status = "placed";

        orderRecord.orderId = orderId;

        orderRecord.response = lastResp;

      }

      const verify = await ensureBitgetPositionTpslAfterOpen(

        client,

        log,

        {

          symbol: plan.symbol,

          productType: plan.productType,

          marginCoin: plan.marginCoin,

          holdSide,

          size: plan.size,

          stopLossStr: String(orderRecord.presetStopLossPrice ?? plan.stopLossPrice),

          takeProfitStr: String(orderRecord.presetStopSurplusPrice ?? plan.takeProfitPrice),

          cardId: input.cardId,

          direction: String(plan.direction ?? input.parsed?.direction ?? ""),

          initialSlPct: Number(resolved.channel.initialSlPct ?? 5),

          parsed: input.parsed,

          executionJson,

          fetchMark: async () => {

            const ticker = await client.getMixTicker({ symbol: plan.symbol, productType: plan.productType });

            const p = Number(ticker?.markPrice ?? ticker?.lastPr ?? 0);

            return Number.isFinite(p) && p > 0 ? p : null;

          },

        },

        orderRecord

      );

      if (!verify.ok) {

        await persistOrderResult(input.cardId, input.parsed, verify.record ?? orderRecord);

        return {

          failed: true,

          reason: verify.reason ?? "tpsl_verify_failed",

          error: String(verify.record?.nakedPositionCloseError ?? "TP/SL 校验失败"),

        };

      }

      Object.assign(orderRecord, verify.record ?? {});

      // 固定阶梯：预挂 +10% 减半止盈与 +20% 剩余全平止盈
      await attachFixedLadderAfterOpen("bitget", client, orderRecord, {
        cardId: input.cardId,
        dryRun: false,
        log,
      });

      log.info(

        `Bitget 已下单 card=#${input.cardId} ${plan.symbol} ${plan.side} orderId=${orderRecord.orderId ?? "-"} attempts=${orderRecord.openAttempts ?? 1}`

      );

      await persistOrderResult(input.cardId, input.parsed, orderRecord, {
        channelId: input.channelId,
        channelName: input.channelName,
        event: "open_placed",
        dryRun: resolved.dryRun,
      });

      return { placed: true, orderId: orderRecord.orderId, plan };

    } catch (e) {

      const errMsg = String(/** @type {Error} */ (e).message ?? e);

      orderRecord.status = "failed";

      orderRecord.error = errMsg;

      log.warn(`Bitget 下单失败 card=#${input.cardId}: ${errMsg}`);

      await persistOrderResult(input.cardId, input.parsed, orderRecord);

      return { failed: true, error: errMsg };

    }

  }



  /**

   * @param {{

   *   cardId: number;

   *   channelId: string;

   *   parsed: Record<string, unknown>;

   *   channelName?: string;

   *   prevBitgetOrder?: Record<string, unknown> | null;

   * }} input

   */

  async function onTpslUpdate(input) {

    reloadConfig();

    const resolved = resolveChannelBitgetTrade(
      input.channelId,
      tradeCfg,
      undefined,
      input.channelName
    );

    if (!resolved) return { skipped: "channel_not_configured" };

    let prevBitget = input.prevBitgetOrder ?? null;

    if (!prevBitget || typeof prevBitget !== "object") {

      const card = await store.getSignalCardById?.(input.cardId);

      const prevParsed = card?.parsed_json ?? card?.parsedJson;

      if (prevParsed && typeof prevParsed === "object") {

        prevBitget = /** @type {Record<string, unknown>} */ (prevParsed).bitgetOrder ?? null;

      } else if (typeof prevParsed === "string") {

        try {

          prevBitget = JSON.parse(prevParsed)?.bitgetOrder ?? null;

        } catch {

          prevBitget = null;

        }

      }

    }



    if (!prevBitget || typeof prevBitget !== "object") {

      log.info(`Bitget TP/SL 更新跳过 card=#${input.cardId}：无开仓记录`);

      return { skipped: "no_open_order" };

    }



    return runStagedTrade({

      cardId: input.cardId,

      channelId: input.channelId,

      parsed: input.parsed,

      channelName: input.channelName,

      resolved,

      prevBitgetOrder: /** @type {Record<string, unknown>} */ (prevBitget),

    });

  }



  async function testConnection() {

    const creds = credentials();

    if (!creds) return { ok: false, error: "credentials_missing" };

    try {

      const client = createBitgetClient(creds);

      const resp = await client.ping();

      return { ok: true, response: resp };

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
      input.parsed?.bitgetOrder && typeof input.parsed.bitgetOrder === "object"
        ? /** @type {Record<string, unknown>} */ (input.parsed.bitgetOrder)
        : null;
    if (!prev) return { skipped: "no_bitget_order" };
    const dryRun =
      input.dryRun === true || String(prev.status) === "dry_run" || loadBitgetTradeConfig().dryRun === true;
    const creds = credentials();
    if (!creds && !dryRun) return { skipped: "credentials_missing" };
    const client = creds ? createBitgetClient(creds) : null;
    const result = await runFixedLadderStep("bitget", client, {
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
        `Bitget 固定阶梯 ${result.action} card=#${input.cardId} ${result.record?.symbol ?? ""} SL→${result.record?.stopLossPrice ?? ""}`
      );
    } else if (!result.ok) {
      log.warn(`Bitget 固定阶梯处理失败 card=#${input.cardId}: ${result.error ?? result.reason}`);
    }
    return result;
  }

  async function onTp1Breakeven(input) {
    const prev =
      input.parsed?.bitgetOrder && typeof input.parsed.bitgetOrder === "object"
        ? /** @type {Record<string, unknown>} */ (input.parsed.bitgetOrder)
        : null;
    if (!prev) return { skipped: "no_bitget_order" };

    const creds = credentials();
    if (!creds) return { skipped: "credentials_missing" };

    const dryRun =
      input.dryRun === true ||
      String(prev.status) === "dry_run" ||
      loadBitgetTradeConfig().dryRun === true;

    const client = createBitgetClient(creds);
    const result = await executeBitgetMoveSlToEntry(client, {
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
        `Bitget TP1保本 card=#${input.cardId} ${result.record?.symbol ?? ""} SL→${result.record?.breakevenEntryPrice ?? ""}`
      );
    } else if (!result.ok) {
      log.warn(
        `Bitget TP1保本失败 card=#${input.cardId}: ${result.error ?? result.reason}`
      );
    }
    return result;
  }

  /**
   * 币安带单平仓镜像：按方向平掉本所同 symbol 持仓。
   * @param {{ cardId: number; channelId?: string; channelName?: string; symbol: string; direction?: string; parsed?: Record<string, unknown> }} input
   */
  async function closeCopyLeadMirror(input) {
    reloadConfig();
    const resolved = resolveChannelBitgetTrade(
      input.channelId,
      tradeCfg,
      undefined,
      input.channelName,
    );
    if (!resolved) return { skipped: "channel_not_configured" };
    const sym = normalizeSymbol(String(input.symbol ?? ""));
    if (!sym) return { skipped: "symbol_missing" };
    const direction = String(input.direction ?? input.parsed?.direction ?? "");
    const holdSide = isShortDirection(direction) ? "short" : "long";
    const productType = String(resolved.channel.productType ?? "USDT-FUTURES");
    const parsed = input.parsed && typeof input.parsed === "object" ? input.parsed : {};
    if (resolved.dryRun) {
      await persistOrderResult(
        input.cardId,
        parsed,
        { status: "dry_run_close", symbol: sym, holdSide, at: new Date().toISOString() },
        { channelId: input.channelId, channelName: input.channelName, event: "copy_close" },
      );
      return { closed: true, dryRun: true };
    }
    const creds = credentials();
    if (!creds) return { skipped: "credentials_missing" };
    const client = createBitgetClient(creds);
    try {
      const has = await hasBitgetSymbolExposure(client, {
        symbol: sym,
        productType,
        holdSide,
        marginCoin: "USDT",
      });
      if (!has) {
        return { skipped: "no_position_to_close", symbol: sym, holdSide };
      }
      const closeResp = await client.closePositions({ symbol: sym, productType, holdSide });
      await persistOrderResult(
        input.cardId,
        parsed,
        {
          status: "copy_close_placed",
          phase: "close",
          symbol: sym,
          holdSide,
          closeResponse: closeResp,
          at: new Date().toISOString(),
        },
        { channelId: input.channelId, channelName: input.channelName, event: "copy_close" },
      );
      log.info(`Bitget 跟单平仓 ${sym} ${holdSide} card=#${input.cardId}`);
      return { closed: true, response: closeResp };
    } catch (e) {
      const errMsg = String(/** @type {Error} */ (e).message ?? e);
      await persistOrderResult(
        input.cardId,
        parsed,
        { status: "failed", reason: "close_failed", error: errMsg, at: new Date().toISOString() },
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
    deps.rangeEntry.registerExchange("bitget", {
      hasExposure: async (symbol, direction) => {
        const creds = credentials();
        if (!creds || !symbol) return false;
        const client = createBitgetClient(creds);
        return hasBitgetSymbolExposure(client, {
          symbol,
          productType: "USDT-FUTURES",
          holdSide: isShortDirection(direction) ? "short" : "long",
          marginCoin: "USDT",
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

    getStatus: getBitgetTradeStatus,

    testConnection,

    get tradeConfig() {

      return tradeCfg;

    },

  };

}

