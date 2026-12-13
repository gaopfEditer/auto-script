/**
 * Seven VIP → 专用 WEEX 账户（WEEX_SEVEN_ENABLED=1 为实盘；否则 dry-run）。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeSymbol } from "./card-fields.js";
import { getTradeOrderSizeUsdt } from "./trade-platform-toggles.js";
import { resolveBitgetOrderSize, parseEntryPriceForOrder } from "./bitget-order-from-signal.js";
import { parseWeexContractMeta } from "./weex-api.js";
import { createWeexClient } from "./weex-api.js";
import {
  readWeexSevenDryRunFromEnv,
  readWeexSevenEnabledFromEnv,
  readWeexSevenLiveFromEnv,
  weexSevenCredentials,
} from "./weex-seven-config.js";
import { SEVEN_VIP_CHAT_ID, isSevenVipTelegramChannel } from "./seven-vip-constants.js";
import { enrichTelegramMarketEntry } from "./telegram-auto-trade.js";
import { normalizeExecution } from "./discord-signal-execution.js";
import {
  classifySevenVipMessage,
  parseSevenVipMarketEntry,
  parseSevenVipStopUpdate,
} from "./seven-vip-parse.js";
import {
  advanceSevenVipOnPrice,
  applySevenVipPlan,
  applySevenVipStopUpdate,
  createSevenVipCycle,
  sevenVipMarketOpenIntent,
} from "./seven-vip-engine.js";
import {
  createPersistedSevenVipCycleStore,
  createSevenVipCycleStore,
  sevenVipCycleSymbolKey,
} from "./seven-vip-cycle-store.js";
import { executeSevenVipIntent } from "./seven-vip-weex-execute.js";
import { syncSevenVipExchange } from "./seven-vip-exchange-sync.js";
import { readWeexHoldSizeResult, readSevenVipAlgoSnap, isWeexLimitOrderOpen } from "./seven-vip-position.js";
import { appendBitgetTradeAudit } from "./bitget-trade-audit-log.js";
import {
  canRetryMissedOpen,
  createMissedOpenRecord,
  missedOpenExpired,
} from "./seven-vip-missed-open.js";
import {
  createPersistedSevenVipMissedOpenStore,
  createSevenVipMissedOpenStore,
} from "./seven-vip-missed-open-store.js";
import {
  exchangeStopMissing,
  requiredExchangeStopPrice,
} from "./seven-vip-stop-guard.js";
import { fetchFuturesPrice } from "./card-price-fetch.js";

const _collectorRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_CYCLES_FILE = path.join(_collectorRoot, "data", "seven-vip-cycles.json");
const DEFAULT_MISSED_OPENS_FILE = path.join(_collectorRoot, "data", "seven-vip-missed-opens.json");

/** @param {ReturnType<typeof import("./store.js").openStore> extends Promise<infer S> ? S : never} store @param {ReturnType<typeof import("./logger.js").createLogger>} log @param {{ cycles?: ReturnType<typeof createSevenVipCycleStore>, cyclesFile?: string, fetchPrice?: (symbol: string) => Promise<{ price?: number }>, exitManagementReady?: boolean }} [deps] */
export function createSevenVipWeexOrderService(store, log, deps = {}) {
  const cycles =
    deps.cycles ??
    (deps.persistCycles === false
      ? createSevenVipCycleStore()
      : createPersistedSevenVipCycleStore(deps.cyclesFile ?? DEFAULT_CYCLES_FILE));
  const missedOpens =
    deps.missedOpens ??
    (deps.persistCycles === false
      ? createSevenVipMissedOpenStore()
      : createPersistedSevenVipMissedOpenStore(deps.missedOpensFile ?? DEFAULT_MISSED_OPENS_FILE));
  /** 价格监控未启动前禁止实盘开仓（出场依赖 mark price tick）。 */
  let exitManagementReady = deps.exitManagementReady === true;
  /** @type {(symbol: string) => Promise<{ price?: number }>} */
  const fetchMarkPrice = deps.fetchPrice ?? deps.fetchFuturesPrice ?? fetchFuturesPrice;

  /** Seven VIP 流程在 WEEX_SEVEN_* 凭证齐全时启用；ENABLED 只控制是否实盘。 */
  function serviceEnabled() {
    return Boolean(weexSevenCredentials());
  }

  function dryRun() {
    return readWeexSevenDryRunFromEnv();
  }

  function liveAllowed() {
    return exitManagementReady && readWeexSevenLiveFromEnv();
  }

  function weexClient() {
    const creds = weexSevenCredentials();
    return creds ? createWeexClient(creds) : null;
  }

  /**
   * @param {number} cardId
   * @param {Record<string, unknown>} parsed
   * @param {Record<string, unknown>} record
   */
  async function persist(cardId, parsed, record) {
    appendBitgetTradeAudit({
      exchange: "weex_seven",
      event: String(record.lastEvent ?? "seven_vip"),
      cardId,
      channelId: SEVEN_VIP_CHAT_ID,
      dryRun: dryRun(),
      symbol: String(parsed.symbol ?? ""),
      direction: String(parsed.direction ?? ""),
      bitgetOrder: record,
      meta: { liveSubmit: liveAllowed() },
    });
    if (!store?.updateSignalCard) return;
    try {
      const card = await store.getSignalCardById?.(cardId);
      let base = parsed;
      const raw = card?.parsed_json ?? card?.parsedJson;
      if (raw && typeof raw === "object") base = /** @type {Record<string, unknown>} */ (raw);
      else if (typeof raw === "string") {
        try {
          base = JSON.parse(raw);
        } catch {
          base = parsed;
        }
      }
      await store.updateSignalCard(cardId, {
        parsedJson: { ...base, weexSevenOrder: record, sevenVipCycle: record.cycle ?? base.sevenVipCycle },
      });
    } catch (e) {
      log.warn(`Seven VIP 写入卡片失败 #${cardId}: ${/** @type {Error} */ (e).message}`);
    }
  }

  /**
   * @param {string} symbol @param {number} refPrice @param {number} [leverage]
   */
  function resolveSize(symbol, refPrice, leverage = 20) {
    const meta = parseWeexContractMeta(null);
    const margin = getTradeOrderSizeUsdt();
    const r = resolveBitgetOrderSize(margin, refPrice, meta, { dryRun: dryRun(), leverage });
    return r.ok ? Number(r.size) : null;
  }

  /** @param {string} channelId @param {string} symbol */
  function hasOpenCycle(channelId, symbol) {
    const symKey = sevenVipCycleSymbolKey(symbol);
    return cycles.listOpen(channelId).some(
      (c) => sevenVipCycleSymbolKey(c.symbol) === symKey && c.leg !== "closed"
    );
  }

  /**
   * @param {{
   *   channelId: string,
   *   symbol: string,
   *   direction: string,
   *   cardId: number,
   *   refPrice: number,
   *   signalMs: number,
   *   reason: string,
   * }} row
   */
  function persistMissedOpen(row) {
    const existing = missedOpens.get(row.channelId, row.symbol);
    const rec = createMissedOpenRecord({
      channelId: row.channelId,
      symbol: row.symbol,
      direction: row.direction,
      cardId: row.cardId,
      entryTimingPrice: row.refPrice,
      signalMs: row.signalMs,
      reason: row.reason,
    });
    if (existing) {
      if (existing.pendingPlanText) {
        rec.pendingPlanText = existing.pendingPlanText;
        rec.pendingPlanCardId = existing.pendingPlanCardId ?? null;
      }
      if (existing.pendingStopPrice != null) rec.pendingStopPrice = existing.pendingStopPrice;
    }
    missedOpens.upsert(rec);
    log.info(
      `Seven VIP 漏单已记录 ${row.symbol} ${row.direction} @${row.refPrice} (${row.reason})`
    );
  }

  /** @param {Array<Record<string, unknown>>} results */
  function marketOpenSucceeded(results) {
    if (!results.length) return !readWeexSevenLiveFromEnv() || !liveAllowed();
    const row = results.find((r) => r.intent === "market_open");
    if (!row) return true;
    return row.ok !== false;
  }

  /**
   * @param {{
   *   channelId: string,
   *   cardId: number,
   *   symbol: string,
   *   direction: string,
   *   refPrice: number,
   *   signalMs: number,
   *   parsed?: Record<string, unknown>,
   * }} input
   */
  /**
   * @param {string} channelId
   * @param {import("./seven-vip-engine.js").SevenVipCycle} cycle
   * @param {import("./seven-vip-missed-open.js").SevenVipMissedOpen|null} pending
   */
  async function applyQueuedPlanAndStop(channelId, cycle, pending) {
    if (!pending) return cycle;
    let working = cycle;
    if (pending.pendingPlanText) {
      const applied = applySevenVipPlan(working, pending.pendingPlanText);
      if (applied.ok) {
        cycles.put(applied.cycle, channelId);
        const flushed = await flushIntents(applied.intents, applied.cycle, pending.pendingPlanCardId ?? 0);
        working = flushed.cycle;
        cycles.put(working, channelId);
      }
    }
    if (pending.pendingStopPrice != null && pending.pendingStopPrice > 0) {
      const stopPx = applySevenVipStopUpdate(working, pending.pendingStopPrice);
      cycles.put(stopPx.cycle, channelId);
      const flushed = await flushIntents(stopPx.intents, stopPx.cycle, 0);
      working = flushed.cycle;
      cycles.put(working, channelId);
    }
    return working;
  }

  async function executeMarketOpen(input) {
    const { channelId, cardId, symbol, direction, refPrice, signalMs } = input;
    const symKey = sevenVipCycleSymbolKey(symbol);
    const pendingMissed = missedOpens.get(channelId, symKey);
    const size = resolveSize(symbol, refPrice);
    if (!(size > 0)) return { ok: false, skipped: "invalid_order_size" };
    const intents = [];
    const cycle = createSevenVipCycle({
      cycleId: `sv-${cardId}-${signalMs}`,
      symbol: symKey,
      direction,
      entryPrice: refPrice,
      entryMs: signalMs,
      fullSize: size,
    });
    intents.push(sevenVipMarketOpenIntent(cycle, { cardId, dryRun: dryRun() }));
    cycles.put(cycle, channelId);
    let cycleAfter = cycle;
    /** @type {Array<Record<string, unknown>>} */
    let execResults = [];
    if (liveAllowed()) {
      const flushed = await flushIntents(intents, cycle, cardId);
      execResults = flushed.results;
      cycleAfter = flushed.cycle;
      if (!marketOpenSucceeded(execResults)) {
        cycles.clear(channelId, symKey);
        persistMissedOpen({
          channelId,
          symbol: symKey,
          direction,
          cardId,
          refPrice,
          signalMs,
          reason: "market_open_failed",
        });
        return { ok: false, skipped: "market_open_failed", execResults };
      }
      cycles.put(cycleAfter, channelId);
    }
    cycleAfter = await applyQueuedPlanAndStop(channelId, cycleAfter, pendingMissed);
    const record = {
      status: dryRun() ? "dry_run" : "open_placed",
      exchange: "weex_seven",
      liveSubmit: liveAllowed(),
      intents,
      execResults,
      cycle: cycleAfter,
      lastEvent: "market_open",
      at: new Date().toISOString(),
    };
    await persist(cardId, { ...(input.parsed ?? {}), symbol, direction }, record);
    missedOpens.remove(channelId, symKey);
    return { ok: true, dryRun: dryRun(), intents, record };
  }

  /**
   * @param {string} channelId @param {string} symbol
   * @returns {Promise<number>}
   */
  async function readLiveMarkForGate(channelId, symbol) {
    void channelId;
    try {
      const tick = await fetchMarkPrice(sevenVipCycleSymbolKey(symbol));
      return Number(tick?.price ?? 0);
    } catch {
      return 0;
    }
  }

  /**
   * @param {Array<Record<string, unknown>>} intents
   * @param {import("./seven-vip-engine.js").SevenVipCycle} cycle
   * @param {number} [cardId]
   */
  async function flushIntents(intents, cycle, cardId = 0) {
    if (!intents.length) return { results: [], cycle };
    if (!clientReadyForFlush()) {
      return {
        results: intents.map((i) => ({ dryRun: true, intent: i.type })),
        cycle,
      };
    }
    const client = weexClient();
    /** @type {Array<Record<string, unknown>>} */
    const results = [];
    let working = { ...cycle };
    const queue = [...intents];
    while (queue.length) {
      const intent = queue.shift();
      if (!intent) continue;
      try {
        const r = await executeSevenVipIntent(client, {
          intent,
          cycle: working,
          cardId,
          dryRun: false,
        });
        results.push({ intent: intent.type, ...r });
        working = applySevenVipExecPatch(working, intent, r);
        const follow = /** @type {Array<Record<string, unknown>>|undefined} */ (r.followUp);
        if (Array.isArray(follow) && follow.length) queue.push(...follow);
        if (r.cyclePatch && typeof r.cyclePatch === "object") {
          working = /** @type {import("./seven-vip-engine.js").SevenVipCycle} */ (r.cyclePatch);
        }
      } catch (e) {
        results.push({ intent: intent.type, ok: false, error: String(/** @type {Error} */ (e).message ?? e) });
        log.warn(`Seven VIP 执行意图失败 ${intent.type}: ${String(/** @type {Error} */ (e).message ?? e)}`);
      }
    }
    return { results, cycle: working };
  }

  function clientReadyForFlush() {
    const client = weexClient();
    return Boolean(client) && !dryRun();
  }

  /**
   * @param {import("./seven-vip-engine.js").SevenVipCycle} cycle
   * @param {Record<string, unknown>} intent
   * @param {Record<string, unknown>} result
   */
  function applySevenVipExecPatch(cycle, intent, result) {
    let next = cycle;
    if (intent.type === "attach_plan" && result.planPlaced) {
      const ex = /** @type {Record<string, unknown>} */ (result.exchangeOrders ?? {});
      next = {
        ...next,
        planPlaced: true,
        exchangeOrders: {
          slOrderId: ex.slOrderId != null ? String(ex.slOrderId) : next.exchangeOrders?.slOrderId ?? null,
          tp1OrderId: ex.tp1OrderId != null ? String(ex.tp1OrderId) : null,
          tp2OrderId: ex.tp2OrderId != null ? String(ex.tp2OrderId) : null,
        },
      };
    }
    if (result.slOrderId != null) {
      next = {
        ...next,
        exchangeOrders: {
          ...next.exchangeOrders,
          slOrderId: String(result.slOrderId),
        },
      };
    }
    if (intent.type === "limit_reentry" && result.reentryLimitOrderId) {
      next = { ...next, reentryLimitOrderId: String(result.reentryLimitOrderId) };
    }
    if (intent.type === "cancel_reentry_limit") {
      next = { ...next, reentryLimitOrderId: null };
    }
    if (intent.type === "move_stop" && result.replaceStop) {
      next = { ...next, stopMovedToEntry: Number(intent.stopLoss) === next.entryPrice };
    }
    if (intent.type === "ensure_flat_after_stop" && result.flat === true) {
      next = { ...next, remainingSize: 0, leg: "closed" };
    }
    if (intent.type === "attach_tp_all" && intent.reason?.toString().includes("reentry")) {
      next = { ...next, reentryExitsAttached: true };
    }
    return next;
  }

  /**
   * @param {import("./seven-vip-engine.js").SevenVipCycle} cycle
   */
  async function fetchExchangeSnap(cycle) {
    const client = weexClient();
    if (!client || dryRun()) {
      return { positionSize: cycle.remainingSize, positionReadOk: true, reentryLimitOpen: null };
    }
    const posResult = await readWeexHoldSizeResult(client, { symbol: cycle.symbol, direction: cycle.direction });
  if (!posResult.ok) {
      return { positionSize: 0, positionReadOk: false, reentryLimitOpen: null };
    }
    const algo = await readSevenVipAlgoSnap(client, cycle);
    const reentryLimitOpen =
      cycle.reentryLimitOrderId != null
        ? await isWeexLimitOrderOpen(client, cycle.reentryLimitOrderId)
        : null;
    return { positionSize: posResult.size, positionReadOk: true, reentryLimitOpen, algo };
  }

  /**
   * @param {{
   *   cardId: number,
   *   channelId: string,
   *   parsed: Record<string, unknown>,
   *   rawContent?: string,
   *   entryPrice?: number,
   *   executionJson?: unknown,
   * }} input
   */
  async function onTelegramCard(input) {
    const channelId = String(input.channelId ?? "").trim();
    if (!isSevenVipTelegramChannel(channelId)) return { skipped: "not_seven_vip_channel" };
    if (!serviceEnabled()) return { skipped: "weex_seven_not_configured" };

    const text = String(input.rawContent ?? input.parsed?.rawContent ?? input.parsed?.body ?? "").trim();
    const kind = classifySevenVipMessage(text);
    /** @type {Array<Record<string, unknown>>} */
    const intents = [];
    const sym = normalizeSymbol(input.parsed?.symbol ?? parseSevenVipMarketEntry(text)?.symbol ?? "");
    const nowMs = Date.now();
    /** @type {Record<string, unknown>} */
    let parsed = { ...(input.parsed ?? {}) };
    let execution = normalizeExecution(input.executionJson ?? {}, parsed);
    if (sym) {
      await enrichTelegramMarketEntry(parsed, execution, sym, { fetchPrice: fetchMarkPrice });
    }
    const refFromParsed =
      parseEntryPriceForOrder(String(parsed.entry ?? ""), String(parsed.direction ?? "")) ??
      Number(input.entryPrice ?? 0);

    if (kind === "open") {
      const entry = parseSevenVipMarketEntry(text);
      if (!entry?.symbol) return { skipped: "open_parse_failed" };
      const symKey = sevenVipCycleSymbolKey(entry.symbol);
      if (hasOpenCycle(channelId, symKey)) {
        return { skipped: "duplicate_open_same_symbol" };
      }
      let entryTimingPrice = refFromParsed;
      if (!(entryTimingPrice > 0)) {
        entryTimingPrice = await readLiveMarkForGate(channelId, symKey);
      }
      if (!(refFromParsed > 0)) {
        if (entryTimingPrice > 0) {
          persistMissedOpen({
            channelId,
            symbol: symKey,
            direction: entry.direction,
            cardId: input.cardId,
            refPrice: entryTimingPrice,
            signalMs: nowMs,
            reason: "missing_mark_price",
          });
        }
        return { skipped: "missing_mark_price", symbol: entry.symbol };
      }
      if (readWeexSevenLiveFromEnv() && !exitManagementReady) {
        persistMissedOpen({
          channelId,
          symbol: symKey,
          direction: entry.direction,
          cardId: input.cardId,
          refPrice: refFromParsed,
          signalMs: nowMs,
          reason: "exit_management_not_ready",
        });
        return { skipped: "exit_management_not_ready" };
      }
      return executeMarketOpen({
        channelId,
        cardId: input.cardId,
        symbol: symKey,
        direction: entry.direction,
        refPrice: refFromParsed,
        signalMs: nowMs,
        parsed: { ...input.parsed, symbol: entry.symbol, direction: entry.direction },
      });
    }

    if (kind === "plan") {
      const symKey = sym ? sevenVipCycleSymbolKey(sym) : "";
      let cycle = symKey ? cycles.get(channelId, symKey) : null;
      if (!cycle) {
        const openList = cycles
          .listOpen(channelId)
          .filter((c) => c.leg === "primary" && !c.planAttached);
        cycle = openList.at(-1) ?? null;
      }
      if (!cycle && symKey) {
        const missed = missedOpens.get(channelId, symKey);
        if (missed) {
          missedOpens.upsert({
            ...missed,
            pendingPlanText: text,
            pendingPlanCardId: input.cardId,
          });
          return { ok: true, deferred: "plan_queued_for_missed_open", dryRun: dryRun() };
        }
      }
      if (!cycle) return { skipped: "no_open_cycle_for_plan" };
      const applied = applySevenVipPlan(cycle, text);
      if (!applied.ok) return { skipped: applied.reason };
      intents.push(...applied.intents);
      cycles.put(applied.cycle, channelId);
      const flushed = await flushIntents(applied.intents, applied.cycle, input.cardId);
      cycles.put(flushed.cycle, channelId);
      const execResults = flushed.results;
      const record = {
        status: dryRun() ? "dry_run" : flushed.cycle.planPlaced ? "plan_attached" : "plan_attach_failed",
        exchange: "weex_seven",
        liveSubmit: liveAllowed(),
        intents: applied.intents,
        execResults,
        cycle: flushed.cycle,
        lastEvent: "plan_attach",
        at: new Date().toISOString(),
      };
      await persist(input.cardId, input.parsed, record);
      return { ok: true, dryRun: dryRun(), intents: applied.intents, record };
    }

    if (kind === "stop_update") {
      const symKey = sym ? sevenVipCycleSymbolKey(sym) : "";
      let cycle = symKey ? cycles.get(channelId, symKey) : cycles.listOpen(channelId).at(-1);
      if (!cycle && symKey) {
        const missed = missedOpens.get(channelId, symKey);
        const px = parseSevenVipStopUpdate(text);
        if (missed && px != null) {
          missedOpens.upsert({ ...missed, pendingStopPrice: px });
          return { ok: true, deferred: "stop_queued_for_missed_open", dryRun: dryRun() };
        }
      }
      if (!cycle) return { skipped: "no_cycle_for_stop" };
      const px = parseSevenVipStopUpdate(text);
      if (px == null) return { skipped: "stop_parse_failed" };
      const stopPx = applySevenVipStopUpdate(cycle, px);
      intents.push(...stopPx.intents);
      cycles.put(stopPx.cycle, channelId);
      const flushed = await flushIntents(stopPx.intents, stopPx.cycle, input.cardId);
      cycles.put(flushed.cycle, channelId);
      const execResults = flushed.results;
      const record = {
        status: dryRun() ? "dry_run" : "stop_updated",
        intents: stopPx.intents,
        execResults,
        cycle: flushed.cycle,
        lastEvent: "stop_update",
        at: new Date().toISOString(),
      };
      await persist(input.cardId, input.parsed, record);
      return { ok: true, dryRun: dryRun(), intents: stopPx.intents, record };
    }

    return { skipped: "seven_message_ignored" };
  }

  /**
   * @param {string} channelId @param {string} symbol @param {number} markPrice @param {number} [nowMs]
   */
  /**
   * @param {string} channelId @param {string} symbol @param {number} markPrice @param {number} [nowMs]
   * @param {import("./seven-vip-exchange-sync.js").SevenVipExchangeSnap} [exchangeSnap]
   */
  function onMarkPrice(channelId, symbol, markPrice, nowMs = Date.now(), exchangeSnap) {
    if (!isSevenVipTelegramChannel(channelId)) return { intents: [] };
    const cycle = cycles.get(channelId, sevenVipCycleSymbolKey(symbol));
    if (!cycle) return { intents: [] };
    const snap = exchangeSnap ?? { positionSize: cycle.remainingSize, positionReadOk: true, reentryLimitOpen: null };
    const out = advanceSevenVipOnPrice(cycle, nowMs, markPrice);
    const synced = syncSevenVipExchange(out.cycle, snap, markPrice, nowMs);
    const merged = {
      cycle: synced.cycle,
      intents: [...out.intents, ...synced.intents],
    };
    cycles.put(merged.cycle, channelId);
    return merged;
  }

  /**
   * @param {string} channelId @param {string} symbol @param {number} markPrice @param {number} [nowMs]
   */
  async function onMarkPriceAndExecute(channelId, symbol, markPrice, nowMs = Date.now()) {
    const cycle = cycles.get(channelId, sevenVipCycleSymbolKey(symbol));
    if (!cycle) return { intents: [] };
    const snap = await fetchExchangeSnap(cycle);
    const out = onMarkPrice(channelId, symbol, markPrice, nowMs, snap);
    let working = out.cycle ?? cycle;
    /** @type {Array<Record<string, unknown>>} */
    let allIntents = [...(out.intents ?? [])];
    if (out.intents?.length) {
      const flushed = await flushIntents(out.intents, working, 0);
      working = flushed.cycle;
      cycles.put(working, channelId);
      const guard = await buildStopGuardIntents(working, snap);
      if (guard.intents.length) {
        const gFlush = await flushIntents(guard.intents, working, 0);
        working = gFlush.cycle;
        cycles.put(working, channelId);
        allIntents = [...allIntents, ...guard.intents];
        return { ...out, cycle: working, intents: allIntents, execResults: gFlush.results };
      }
      return { ...out, cycle: working, execResults: flushed.results };
    }
    const guard = await buildStopGuardIntents(working, snap);
    if (guard.intents.length) {
      const gFlush = await flushIntents(guard.intents, working, 0);
      cycles.put(gFlush.cycle, channelId);
      return { cycle: gFlush.cycle, intents: guard.intents, execResults: gFlush.results };
    }
    return out;
  }

  /**
   * @param {import("./seven-vip-engine.js").SevenVipCycle} cycle
   * @param {import("./seven-vip-exchange-sync.js").SevenVipExchangeSnap} snap
   */
  async function buildStopGuardIntents(cycle, snap) {
    /** @type {Array<Record<string, unknown>>} */
    const intents = [];
    if (cycle.leg === "closed") return { intents };
    const pos = Number(snap.positionSize ?? cycle.remainingSize ?? 0);
    if (!(pos > 0) || snap.positionReadOk === false) return { intents };
    const algo = snap.algo ?? {};
    if (!exchangeStopMissing(cycle, algo)) return { intents };
    const stopPx = requiredExchangeStopPrice(cycle);
    if (!(stopPx > 0)) return { intents };
    intents.push({
      type: "attach_stop",
      stopLoss: stopPx,
      quantity: pos,
      reason: "stop_guard_missing",
    });
    return { intents };
  }

  /** @param {number} [nowMs] */
  async function runStopGuardChecks(nowMs = Date.now()) {
    if (!serviceEnabled()) return;
    const channelId = SEVEN_VIP_CHAT_ID;
    for (const cycle of cycles.listOpen(channelId)) {
      const snap = await fetchExchangeSnap(cycle);
      if (!(Number(snap.positionSize) > 0)) continue;
      const { intents } = await buildStopGuardIntents(cycle, snap);
      if (!intents.length) continue;
      const flushed = await flushIntents(intents, cycle, 0);
      cycles.put(flushed.cycle, channelId);
    }
    void nowMs;
  }

  /** @param {number} [nowMs] */
  async function runMissedOpenRetries(nowMs = Date.now()) {
    if (!serviceEnabled()) return { retried: 0 };
    const channelId = SEVEN_VIP_CHAT_ID;
    let retried = 0;
    for (const row of missedOpens.list()) {
      if (row.channelId !== channelId) continue;
      if (missedOpenExpired(row, nowMs)) {
        missedOpens.remove(channelId, row.symbol);
        continue;
      }
      if (hasOpenCycle(channelId, row.symbol)) {
        missedOpens.remove(channelId, row.symbol);
        continue;
      }
      if (readWeexSevenLiveFromEnv() && !exitManagementReady) continue;
      const mark = await readLiveMarkForGate(channelId, row.symbol);
      if (!(mark > 0)) continue;
      if (!canRetryMissedOpen(row.direction, row.entryTimingPrice, mark)) continue;
      const out = await executeMarketOpen({
        channelId,
        cardId: row.cardId,
        symbol: row.symbol,
        direction: row.direction,
        refPrice: mark,
        signalMs: row.signalMs,
      });
      if (out.ok) retried += 1;
    }
    return { retried };
  }

  return {
    onTelegramCard,
    onMarkPrice,
    onMarkPriceAndExecute,
    runMissedOpenRetries,
    runStopGuardChecks,
    cycles,
    missedOpens,
    serviceEnabled,
    dryRun,
    liveAllowed,
    setExitManagementReady(ready) {
      exitManagementReady = Boolean(ready);
    },
    exitManagementReady: () => exitManagementReady,
    readLiveSubmitEnabled: readWeexSevenEnabledFromEnv,
  };
}